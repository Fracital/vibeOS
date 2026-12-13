//! Pure `no_std` + `alloc` PE `.rsrc` parser for Windows XP `luna.msstyles`.
//!
//! Parses PE32 / PE32+ resource directories (`IMAGE_DIRECTORY_ENTRY_RESOURCE`),
//! extracts `RT_BITMAP` (type 2) DIB bitmaps (24-bit BGR and 32-bit BGRA,
//! top-down and bottom-up, `#FF00FF` magenta or custom chroma-key transparency),
//! and parses UTF-16LE `TEXTFILE` visual style `.ini` resources
//! (`NORMALBLUE_INI`, `HOMESTEAD_INI`, `METALLIC_INI`).

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::luna_metrics::{LunaColorScheme, Margins, Rgb};

/// Win32 `RT_BITMAP` resource type ID.
pub const RT_BITMAP: u32 = 2;

/// Default XP visual style chroma-key magenta (`#FF00FF`).
pub const LUNA_MAGENTA_KEY: Rgb = Rgb::new(255, 0, 255);

/// Errors returned while parsing a `.msstyles` PE binary or its resources.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MsstylesError {
    Truncated,
    InvalidDosHeader,
    InvalidPeSignature,
    UnsupportedOptionalHeader(u16),
    MissingResourceDirectory,
    InvalidRva(u32),
    ResourceNotFound(String),
    InvalidBitmapHeader,
    UnsupportedBitDepth(u16),
    UnsupportedCompression(u32),
    MissingIniProperty(String),
}

/// Resource directory key (either an integer ID or an uppercase UTF-16LE name).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ResourceKey {
    Id(u32),
    Name(String),
}

/// Decoded RGBA32 bitmap extracted from an `RT_BITMAP` resource.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedBitmap {
    pub width: u32,
    pub height: u32,
    /// Row-major RGBA32 pixels (`width * height * 4` bytes).
    pub pixels: Vec<u8>,
}

/// Parsed `.msstyles` visual style `.ini` file (`NORMALBLUE_INI`, etc.).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MsstylesIni {
    /// Section name (lowercased) -> (key lowercased -> trimmed value).
    sections: BTreeMap<String, BTreeMap<String, String>>,
}

impl MsstylesIni {
    /// Parse a visual style `.ini` text (UTF-8, already decoded from UTF-16LE).
    pub fn parse(text: &str) -> Self {
        let mut sections: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
        let mut current = String::new();

        for raw_line in text.lines() {
            let line = strip_ini_comment(raw_line).trim();
            if line.is_empty() {
                continue;
            }
            if line.starts_with('[') {
                if let Some(end) = line.find(']') {
                    current = line[1..end].trim().to_ascii_lowercase();
                    sections.entry(current.clone()).or_default();
                }
                continue;
            }
            if let Some(eq_idx) = line.find('=') {
                let key = line[..eq_idx].trim().to_ascii_lowercase();
                let val = line[eq_idx + 1..].trim().to_string();
                if !key.is_empty() && !current.is_empty() {
                    sections.entry(current.clone()).or_default().insert(key, val);
                }
            }
        }

        Self { sections }
    }

    /// Look up a raw string value in `section` (case-insensitive).
    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        let sec = self.sections.get(&section.to_ascii_lowercase())?;
        sec.get(&key.to_ascii_lowercase()).map(String::as_str)
    }

    /// Number of parsed sections.
    pub fn section_count(&self) -> usize {
        self.sections.len()
    }

    /// Parse a 4-integer `MARGINS` property (`left, right, top, bottom` or space-separated).
    pub fn get_margins(&self, section: &str, key: &str) -> Option<Margins> {
        let raw = self.get(section, key)?;
        let nums = parse_u32_list(raw);
        if nums.len() >= 4 {
            Some(Margins::new(nums[0], nums[1], nums[2], nums[3]))
        } else {
            None
        }
    }

    /// Parse a 3-byte RGB property (`R G B` or `R, G, B`).
    pub fn get_rgb(&self, section: &str, key: &str) -> Option<Rgb> {
        let raw = self.get(section, key)?;
        let nums = parse_u32_list(raw);
        if nums.len() >= 3 && nums[0] <= 255 && nums[1] <= 255 && nums[2] <= 255 {
            Some(Rgb::new(nums[0] as u8, nums[1] as u8, nums[2] as u8))
        } else {
            None
        }
    }

    /// Parse a `u32` property.
    pub fn get_u32(&self, section: &str, key: &str) -> Option<u32> {
        self.get(section, key)?.trim().parse::<u32>().ok()
    }

    /// Parse a boolean property (`true` / `false` / `1` / `0`).
    pub fn get_bool(&self, section: &str, key: &str) -> Option<bool> {
        let v = self.get(section, key)?.trim().to_ascii_lowercase();
        match v.as_str() {
            "true" | "1" | "yes" => Some(true),
            "false" | "0" | "no" => Some(false),
            _ => None,
        }
    }
}

/// A sprite loaded from a real `luna.msstyles` archive together with its INI margins.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedMsstylesSprite {
    pub resource_name: String,
    pub bitmap: DecodedBitmap,
    pub sizing_margins: Margins,
    pub content_margins: Margins,
    pub image_count: u32,
}

#[derive(Debug, Clone, Copy)]
struct PeSection {
    virtual_address: u32,
    virtual_size: u32,
    raw_offset: u32,
    raw_size: u32,
}

/// Parsed `.rsrc` archive from a Windows XP `luna.msstyles` PE binary.
#[derive(Debug, Clone)]
pub struct MsstylesArchive {
    /// Named `RT_BITMAP` resources (uppercase name -> raw DIB bytes).
    bitmaps: BTreeMap<String, Vec<u8>>,
    /// Integer-ID `RT_BITMAP` resources.
    bitmap_ids: BTreeMap<u32, Vec<u8>>,
    /// Named `TEXTFILE` resources (uppercase name -> raw bytes).
    textfiles: BTreeMap<String, Vec<u8>>,
}

impl MsstylesArchive {
    /// Parse a PE32 or PE32+ `.msstyles` file and index all `RT_BITMAP` and
    /// `TEXTFILE` resources from its `.rsrc` directory tree.
    pub fn parse(pe: &[u8]) -> Result<Self, MsstylesError> {
        if pe.len() < 0x40 {
            return Err(MsstylesError::Truncated);
        }
        if pe[0] != b'M' || pe[1] != b'Z' {
            return Err(MsstylesError::InvalidDosHeader);
        }
        let e_lfanew = read_u32(pe, 0x3C)? as usize;
        if e_lfanew + 24 > pe.len() {
            return Err(MsstylesError::Truncated);
        }
        if &pe[e_lfanew..e_lfanew + 4] != b"PE\0\0" {
            return Err(MsstylesError::InvalidPeSignature);
        }

        let coff = e_lfanew + 4;
        let num_sections = read_u16(pe, coff + 2)? as usize;
        let opt_size = read_u16(pe, coff + 16)? as usize;
        let opt_off = coff + 20;
        if opt_off + opt_size > pe.len() || opt_size < 2 {
            return Err(MsstylesError::Truncated);
        }

        let opt_magic = read_u16(pe, opt_off)?;
        let data_dir_off = match opt_magic {
            0x010B => opt_off + 96,  // PE32
            0x020B => opt_off + 112, // PE32+
            other => return Err(MsstylesError::UnsupportedOptionalHeader(other)),
        };
        let num_rva_off = data_dir_off - 4;
        let num_rva_and_sizes = read_u32(pe, num_rva_off)?;
        if num_rva_and_sizes <= 2 {
            return Err(MsstylesError::MissingResourceDirectory);
        }

        // DataDirectory[2] = IMAGE_DIRECTORY_ENTRY_RESOURCE
        let rsrc_rva = read_u32(pe, data_dir_off + 2 * 8)?;
        let rsrc_size = read_u32(pe, data_dir_off + 2 * 8 + 4)?;
        if rsrc_rva == 0 || rsrc_size == 0 {
            return Err(MsstylesError::MissingResourceDirectory);
        }

        let sec_table_off = opt_off + opt_size;
        let mut sections = Vec::with_capacity(num_sections);
        for i in 0..num_sections {
            let s = sec_table_off + i * 40;
            if s + 40 > pe.len() {
                return Err(MsstylesError::Truncated);
            }
            sections.push(PeSection {
                virtual_size: read_u32(pe, s + 8)?,
                virtual_address: read_u32(pe, s + 12)?,
                raw_size: read_u32(pe, s + 16)?,
                raw_offset: read_u32(pe, s + 20)?,
            });
        }

        let rsrc_base = rva_to_offset(&sections, rsrc_rva)
            .ok_or(MsstylesError::InvalidRva(rsrc_rva))?;

        let mut bitmaps = BTreeMap::new();
        let mut bitmap_ids = BTreeMap::new();
        let mut textfiles = BTreeMap::new();

        // Level 1: Resource Type
        for (type_key, type_sub) in read_rsrc_dir_entries(pe, rsrc_base, 0)? {
            let Some(type_dir_off) = type_sub.as_subdir() else {
                continue;
            };
            let is_bitmap = matches!(type_key, ResourceKey::Id(RT_BITMAP));
            let is_textfile = matches!(&type_key, ResourceKey::Name(n) if n == "TEXTFILE");
            if !is_bitmap && !is_textfile {
                continue;
            }

            // Level 2: Resource Name / ID
            for (name_key, name_sub) in read_rsrc_dir_entries(pe, rsrc_base, type_dir_off)? {
                let Some(lang_dir_off) = name_sub.as_subdir() else {
                    continue;
                };
                // Level 3: Language (take first leaf data entry)
                let lang_entries = read_rsrc_dir_entries(pe, rsrc_base, lang_dir_off)?;
                for (_lang_key, lang_sub) in lang_entries {
                    let Some(data_entry_off) = lang_sub.as_data() else {
                        continue;
                    };
                    let data_off = rsrc_base + data_entry_off;
                    if data_off + 16 > pe.len() {
                        return Err(MsstylesError::Truncated);
                    }
                    let leaf_rva = read_u32(pe, data_off)?;
                    let leaf_size = read_u32(pe, data_off + 4)? as usize;
                    let leaf_file_off = rva_to_offset(&sections, leaf_rva)
                        .ok_or(MsstylesError::InvalidRva(leaf_rva))?;
                    if leaf_file_off + leaf_size > pe.len() {
                        return Err(MsstylesError::Truncated);
                    }
                    let payload = pe[leaf_file_off..leaf_file_off + leaf_size].to_vec();

                    if is_bitmap {
                        match name_key.clone() {
                            ResourceKey::Name(n) => {
                                bitmaps.insert(n, payload);
                            }
                            ResourceKey::Id(id) => {
                                bitmap_ids.insert(id, payload);
                            }
                        }
                    } else if is_textfile {
                        if let ResourceKey::Name(n) = name_key.clone() {
                            textfiles.insert(n, payload);
                        }
                    }
                    break;
                }
            }
        }

        Ok(Self {
            bitmaps,
            bitmap_ids,
            textfiles,
        })
    }

    /// List all named `RT_BITMAP` resources present in the archive.
    pub fn bitmap_names(&self) -> Vec<&str> {
        self.bitmaps.keys().map(String::as_str).collect()
    }

    /// List all named `TEXTFILE` resources present in the archive.
    pub fn textfile_names(&self) -> Vec<&str> {
        self.textfiles.keys().map(String::as_str).collect()
    }

    /// Raw bytes of a named `RT_BITMAP` resource (case-insensitive).
    pub fn raw_bitmap(&self, name: &str) -> Option<&[u8]> {
        self.bitmaps.get(&name.to_ascii_uppercase()).map(Vec::as_slice)
    }

    /// Raw bytes of an integer-ID `RT_BITMAP` resource.
    pub fn raw_bitmap_by_id(&self, id: u32) -> Option<&[u8]> {
        self.bitmap_ids.get(&id).map(Vec::as_slice)
    }

    /// Raw bytes of a named `TEXTFILE` resource (case-insensitive).
    pub fn raw_textfile(&self, name: &str) -> Option<&[u8]> {
        self.textfiles
            .get(&name.to_ascii_uppercase())
            .map(Vec::as_slice)
    }

    /// Load and decode a named `RT_BITMAP` resource to RGBA32.
    pub fn load_bitmap(
        &self,
        name: &str,
        chroma_key: Option<Rgb>,
    ) -> Result<DecodedBitmap, MsstylesError> {
        let raw = self
            .raw_bitmap(name)
            .ok_or_else(|| MsstylesError::ResourceNotFound(name.to_string()))?;
        decode_dib_bitmap(raw, chroma_key)
    }

    /// Load and parse the `TEXTFILE` `.ini` resource for `scheme`.
    pub fn load_ini(&self, scheme: LunaColorScheme) -> Result<MsstylesIni, MsstylesError> {
        let res_name = scheme.ini_resource_name();
        let raw = self
            .raw_textfile(res_name)
            .ok_or_else(|| MsstylesError::ResourceNotFound(res_name.to_string()))?;
        let text = decode_utf16le_text(raw);
        Ok(MsstylesIni::parse(&text))
    }

    /// Load a visual style section (for example `"Window.Caption"` or
    /// `"TaskBar.BackgroundBottom"`) using the scheme's `.ini` and `RT_BITMAP`.
    pub fn load_sprite(
        &self,
        scheme: LunaColorScheme,
        section: &str,
    ) -> Result<LoadedMsstylesSprite, MsstylesError> {
        let ini = self.load_ini(scheme)?;
        let image_file = ini
            .get(section, "ImageFile")
            .ok_or_else(|| MsstylesError::MissingIniProperty(String::from("ImageFile")))?;
        let res_name = image_file_to_resource_name(image_file);
        let transparent = ini.get_bool(section, "Transparent").unwrap_or(false);
        let chroma_key = if transparent {
            Some(
                ini.get_rgb(section, "TransparentColor")
                    .unwrap_or(LUNA_MAGENTA_KEY),
            )
        } else {
            None
        };
        let bitmap = self.load_bitmap(&res_name, chroma_key)?;
        let sizing_margins = ini
            .get_margins(section, "SizingMargins")
            .unwrap_or(Margins::new(0, 0, 0, 0));
        let content_margins = ini
            .get_margins(section, "ContentMargins")
            .unwrap_or(Margins::new(0, 0, 0, 0));
        let image_count = ini.get_u32(section, "ImageCount").unwrap_or(1);

        Ok(LoadedMsstylesSprite {
            resource_name: res_name,
            bitmap,
            sizing_margins,
            content_margins,
            image_count,
        })
    }
}

/// Convert an INI `ImageFile` path like `"Blue\\FrameCaption.bmp"` into its
/// `luna.msstyles` PE resource name `"BLUE_FRAMECAPTION_BMP"`.
pub fn image_file_to_resource_name(image_file: &str) -> String {
    let mut out = String::with_capacity(image_file.len());
    for ch in image_file.chars() {
        match ch {
            '\\' | '/' | '.' => out.push('_'),
            c => out.push(c.to_ascii_uppercase()),
        }
    }
    out
}

/// Decode a Windows DIB (`BITMAPINFOHEADER` + pixel data) as stored in PE
/// `RT_BITMAP` resources (or a full `.bmp` starting with `"BM"`).
///
/// Supports:
/// - 24-bit BGR (`biBitCount == 24`, 4-byte padded rows)
/// - 32-bit BGRA (`biBitCount == 32`)
/// - Bottom-up (`biHeight > 0`) and top-down (`biHeight < 0`) scanline order
/// - Optional chroma-key transparency (`#FF00FF` magenta or custom `TransparentColor`)
pub fn decode_dib_bitmap(
    data: &[u8],
    chroma_key: Option<Rgb>,
) -> Result<DecodedBitmap, MsstylesError> {
    if data.len() < 40 {
        return Err(MsstylesError::InvalidBitmapHeader);
    }

    // Allow full .bmp buffers that start with the 14-byte BITMAPFILEHEADER.
    let (dib, explicit_pixel_offset) = if data.len() >= 54 && data[0] == b'B' && data[1] == b'M' {
        let bf_off_bits = read_u32(data, 10)? as usize;
        if bf_off_bits < 14 || bf_off_bits > data.len() {
            return Err(MsstylesError::InvalidBitmapHeader);
        }
        (&data[14..], Some(bf_off_bits - 14))
    } else {
        (data, None)
    };

    if dib.len() < 40 {
        return Err(MsstylesError::InvalidBitmapHeader);
    }
    let header_size = read_u32(dib, 0)? as usize;
    if header_size < 40 || header_size > dib.len() {
        return Err(MsstylesError::InvalidBitmapHeader);
    }
    let width_i32 = read_i32(dib, 4)?;
    let height_i32 = read_i32(dib, 8)?;
    let planes = read_u16(dib, 12)?;
    let bit_count = read_u16(dib, 14)?;
    let compression = read_u32(dib, 16)?;

    if width_i32 <= 0 || height_i32 == 0 || planes != 1 {
        return Err(MsstylesError::InvalidBitmapHeader);
    }
    // BI_RGB = 0, BI_BITFIELDS = 3
    if compression != 0 && compression != 3 {
        return Err(MsstylesError::UnsupportedCompression(compression));
    }

    let width = width_i32 as u32;
    let top_down = height_i32 < 0;
    let height = height_i32.unsigned_abs();
    let pixel_offset = explicit_pixel_offset.unwrap_or_else(|| {
        if compression == 3 && header_size == 40 {
            header_size + 12
        } else {
            header_size
        }
    });
    if pixel_offset > dib.len() {
        return Err(MsstylesError::Truncated);
    }

    let src = &dib[pixel_offset..];
    let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];

    match bit_count {
        24 => {
            let row_stride = ((width as usize) * 3 + 3) & !3;
            if row_stride * (height as usize) > src.len() {
                return Err(MsstylesError::Truncated);
            }
            for y in 0..height as usize {
                let src_y = if top_down {
                    y
                } else {
                    (height as usize) - 1 - y
                };
                let row = &src[src_y * row_stride..];
                for x in 0..width as usize {
                    let b = row[x * 3];
                    let g = row[x * 3 + 1];
                    let r = row[x * 3 + 2];
                    let a = match chroma_key {
                        Some(k) if r == k.r && g == k.g && b == k.b => 0,
                        _ => 255,
                    };
                    let dst_idx = (y * (width as usize) + x) * 4;
                    pixels[dst_idx] = r;
                    pixels[dst_idx + 1] = g;
                    pixels[dst_idx + 2] = b;
                    pixels[dst_idx + 3] = a;
                }
            }
        }
        32 => {
            let row_stride = (width as usize) * 4;
            if row_stride * (height as usize) > src.len() {
                return Err(MsstylesError::Truncated);
            }
            // Check whether alpha channel is populated; some 32-bit XP BMPs store 0 in alpha.
            let mut any_nonzero_alpha = false;
            for y in 0..height as usize {
                let row = &src[y * row_stride..];
                for x in 0..width as usize {
                    if row[x * 4 + 3] != 0 {
                        any_nonzero_alpha = true;
                        break;
                    }
                }
                if any_nonzero_alpha {
                    break;
                }
            }

            for y in 0..height as usize {
                let src_y = if top_down {
                    y
                } else {
                    (height as usize) - 1 - y
                };
                let row = &src[src_y * row_stride..];
                for x in 0..width as usize {
                    let b = row[x * 4];
                    let g = row[x * 4 + 1];
                    let r = row[x * 4 + 2];
                    let raw_a = row[x * 4 + 3];
                    let a = match chroma_key {
                        Some(k) if r == k.r && g == k.g && b == k.b => 0,
                        _ => {
                            if any_nonzero_alpha {
                                raw_a
                            } else {
                                255
                            }
                        }
                    };
                    let dst_idx = (y * (width as usize) + x) * 4;
                    pixels[dst_idx] = r;
                    pixels[dst_idx + 1] = g;
                    pixels[dst_idx + 2] = b;
                    pixels[dst_idx + 3] = a;
                }
            }
        }
        other => return Err(MsstylesError::UnsupportedBitDepth(other)),
    }

    Ok(DecodedBitmap {
        width,
        height,
        pixels,
    })
}

/// Decode a UTF-16LE `TEXTFILE` buffer (with or without `0xFF 0xFE` BOM) to `String`.
pub fn decode_utf16le_text(bytes: &[u8]) -> String {
    let slice = if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        &bytes[2..]
    } else {
        bytes
    };

    // Heuristic: if the buffer has odd length or no NUL high bytes in the first
    // 16 bytes and no BOM, treat as UTF-8 / ASCII.
    let had_bom = bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE;
    if !had_bom {
        let probe_len = slice.len().min(32);
        let odd_zeros = slice[..probe_len]
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|&&b| b == 0)
            .count();
        if slice.len() % 2 != 0 || odd_zeros == 0 {
            return String::from_utf8_lossy(slice).into_owned();
        }
    }

    let mut units = Vec::with_capacity(slice.len() / 2);
    let mut i = 0;
    while i + 1 < slice.len() {
        units.push(u16::from_le_bytes([slice[i], slice[i + 1]]));
        i += 2;
    }
    String::from_utf16_lossy(&units)
}

#[derive(Debug, Clone, Copy)]
enum DirTarget {
    Subdir(usize),
    Data(usize),
}

impl DirTarget {
    fn as_subdir(self) -> Option<usize> {
        match self {
            DirTarget::Subdir(off) => Some(off),
            DirTarget::Data(_) => None,
        }
    }

    fn as_data(self) -> Option<usize> {
        match self {
            DirTarget::Data(off) => Some(off),
            DirTarget::Subdir(_) => None,
        }
    }
}

fn read_rsrc_dir_entries(
    pe: &[u8],
    rsrc_base: usize,
    dir_rel_off: usize,
) -> Result<Vec<(ResourceKey, DirTarget)>, MsstylesError> {
    let dir_off = rsrc_base + dir_rel_off;
    if dir_off + 16 > pe.len() {
        return Err(MsstylesError::Truncated);
    }
    let num_named = read_u16(pe, dir_off + 12)? as usize;
    let num_id = read_u16(pe, dir_off + 14)? as usize;
    let total = num_named + num_id;
    let entries_off = dir_off + 16;
    if entries_off + total * 8 > pe.len() {
        return Err(MsstylesError::Truncated);
    }

    let mut out = Vec::with_capacity(total);
    for i in 0..total {
        let e = entries_off + i * 8;
        let name_or_id = read_u32(pe, e)?;
        let offset_to_data = read_u32(pe, e + 4)?;

        let key = if (name_or_id & 0x8000_0000) != 0 {
            let str_rel = (name_or_id & 0x7FFF_FFFF) as usize;
            let str_off = rsrc_base + str_rel;
            if str_off + 2 > pe.len() {
                return Err(MsstylesError::Truncated);
            }
            let char_len = read_u16(pe, str_off)? as usize;
            let byte_end = str_off + 2 + char_len * 2;
            if byte_end > pe.len() {
                return Err(MsstylesError::Truncated);
            }
            let mut units = Vec::with_capacity(char_len);
            for j in 0..char_len {
                units.push(read_u16(pe, str_off + 2 + j * 2)?);
            }
            ResourceKey::Name(String::from_utf16_lossy(&units).to_ascii_uppercase())
        } else {
            ResourceKey::Id(name_or_id)
        };

        let target = if (offset_to_data & 0x8000_0000) != 0 {
            DirTarget::Subdir((offset_to_data & 0x7FFF_FFFF) as usize)
        } else {
            DirTarget::Data(offset_to_data as usize)
        };

        out.push((key, target));
    }
    Ok(out)
}

fn rva_to_offset(sections: &[PeSection], rva: u32) -> Option<usize> {
    for sec in sections {
        let span = sec.virtual_size.max(sec.raw_size);
        if rva >= sec.virtual_address && rva < sec.virtual_address.saturating_add(span) {
            let delta = rva - sec.virtual_address;
            if delta < sec.raw_size {
                return Some((sec.raw_offset + delta) as usize);
            }
        }
    }
    None
}

fn strip_ini_comment(line: &str) -> &str {
    match line.find(';') {
        Some(idx) => &line[..idx],
        None => line,
    }
}

fn parse_u32_list(raw: &str) -> Vec<u32> {
    raw.split(|c: char| c == ',' || c.is_ascii_whitespace())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<u32>().ok())
        .collect()
}

fn read_u16(buf: &[u8], off: usize) -> Result<u16, MsstylesError> {
    if off + 2 > buf.len() {
        return Err(MsstylesError::Truncated);
    }
    Ok(u16::from_le_bytes([buf[off], buf[off + 1]]))
}

fn read_u32(buf: &[u8], off: usize) -> Result<u32, MsstylesError> {
    if off + 4 > buf.len() {
        return Err(MsstylesError::Truncated);
    }
    Ok(u32::from_le_bytes([
        buf[off],
        buf[off + 1],
        buf[off + 2],
        buf[off + 3],
    ]))
}

fn read_i32(buf: &[u8], off: usize) -> Result<i32, MsstylesError> {
    Ok(read_u32(buf, off)? as i32)
}

/// Encode a 24-bit BGR DIB (`BITMAPINFOHEADER` + padded rows) for tests and tooling.
pub fn encode_dib_24bpp(width: u32, height: u32, top_down: bool, rgb_pixels: &[Rgb]) -> Vec<u8> {
    let row_stride = ((width as usize) * 3 + 3) & !3;
    let img_size = row_stride * (height as usize);
    let mut out = Vec::with_capacity(40 + img_size);
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    let h_field = if top_down {
        -(height as i32)
    } else {
        height as i32
    };
    out.extend_from_slice(&h_field.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&24u16.to_le_bytes()); // bpp
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&(img_size as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    for row_idx in 0..height as usize {
        let y = if top_down {
            row_idx
        } else {
            (height as usize) - 1 - row_idx
        };
        let mut written = 0usize;
        for x in 0..width as usize {
            let c = rgb_pixels[y * (width as usize) + x];
            out.push(c.b);
            out.push(c.g);
            out.push(c.r);
            written += 3;
        }
        while written < row_stride {
            out.push(0);
            written += 1;
        }
    }
    out
}

/// Encode a 32-bit BGRA DIB (`BITMAPINFOHEADER` + rows) for tests and tooling.
pub fn encode_dib_32bpp(
    width: u32,
    height: u32,
    top_down: bool,
    rgba_pixels: &[[u8; 4]],
) -> Vec<u8> {
    let img_size = (width as usize) * (height as usize) * 4;
    let mut out = Vec::with_capacity(40 + img_size);
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    let h_field = if top_down {
        -(height as i32)
    } else {
        height as i32
    };
    out.extend_from_slice(&h_field.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(img_size as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    for row_idx in 0..height as usize {
        let y = if top_down {
            row_idx
        } else {
            (height as usize) - 1 - row_idx
        };
        for x in 0..width as usize {
            let p = rgba_pixels[y * (width as usize) + x];
            out.push(p[2]); // B
            out.push(p[1]); // G
            out.push(p[0]); // R
            out.push(p[3]); // A
        }
    }
    out
}

/// Encode a UTF-8 string into UTF-16LE with `0xFF 0xFE` BOM.
pub fn encode_utf16le_with_bom(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + text.len() * 2);
    out.push(0xFF);
    out.push(0xFE);
    for unit in text.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

/// Build a valid PE32 `.msstyles` binary containing named `RT_BITMAP` and
/// `TEXTFILE` resources inside a `.rsrc` section.
pub fn build_synthetic_msstyles_pe(
    bitmaps: &[(&str, &[u8])],
    textfiles: &[(&str, &[u8])],
) -> Vec<u8> {
    const RSRC_RVA: u32 = 0x1000;
    const RSRC_RAW_OFF: u32 = 0x200;

    // Build .rsrc section content.
    let mut rsrc = Vec::new();
    let has_text = !textfiles.is_empty();
    let has_bmp = !bitmaps.is_empty();
    let root_named = usize::from(has_text);
    let root_id = usize::from(has_bmp);

    // Reserve root directory (16 + (root_named + root_id) * 8)
    let root_dir_size = 16 + (root_named + root_id) * 8;
    rsrc.resize(root_dir_size, 0);
    write_u16(&mut rsrc, 12, root_named as u16);
    write_u16(&mut rsrc, 14, root_id as u16);

    let mut root_entry_idx = 0usize;

    // Helper to append IMAGE_RESOURCE_DIR_STRING_U and return its offset relative to rsrc.
    let append_dir_string = |buf: &mut Vec<u8>, s: &str| -> u32 {
        while buf.len() % 2 != 0 {
            buf.push(0);
        }
        let off = buf.len() as u32;
        let units: Vec<u16> = s.encode_utf16().collect();
        buf.extend_from_slice(&(units.len() as u16).to_le_bytes());
        for u in units {
            buf.extend_from_slice(&u.to_le_bytes());
        }
        off
    };

    // Helper to write a Level 2 (named entries) -> Level 3 (lang 0x0409) -> DataEntry -> payload.
    let write_named_group = |buf: &mut Vec<u8>, items: &[(&str, &[u8])]| -> u32 {
        while buf.len() % 4 != 0 {
            buf.push(0);
        }
        let lvl2_off = buf.len();
        let lvl2_size = 16 + items.len() * 8;
        buf.resize(lvl2_off + lvl2_size, 0);
        write_u16(buf, lvl2_off + 12, items.len() as u16);

        for (idx, (name, payload)) in items.iter().enumerate() {
            let name_str_off = append_dir_string(buf, name);

            while buf.len() % 4 != 0 {
                buf.push(0);
            }
            let lvl3_off = buf.len();
            // 1 language entry (ID 0x0409)
            buf.resize(lvl3_off + 24, 0);
            write_u16(buf, lvl3_off + 14, 1);

            let data_entry_off = buf.len();
            buf.resize(data_entry_off + 16, 0);

            let payload_off = buf.len();
            buf.extend_from_slice(payload);

            // Fill DataEntry
            write_u32(buf, data_entry_off, RSRC_RVA + payload_off as u32);
            write_u32(buf, data_entry_off + 4, payload.len() as u32);

            // Fill Level 3 entry
            write_u32(buf, lvl3_off + 16, 0x0409);
            write_u32(buf, lvl3_off + 20, data_entry_off as u32);

            // Fill Level 2 entry
            let e = lvl2_off + 16 + idx * 8;
            write_u32(buf, e, 0x8000_0000 | name_str_off);
            write_u32(buf, e + 4, 0x8000_0000 | (lvl3_off as u32));
        }

        lvl2_off as u32
    };

    if has_text {
        let type_name_off = append_dir_string(&mut rsrc, "TEXTFILE");
        let lvl2_off = write_named_group(&mut rsrc, textfiles);
        let e = 16 + root_entry_idx * 8;
        write_u32(&mut rsrc, e, 0x8000_0000 | type_name_off);
        write_u32(&mut rsrc, e + 4, 0x8000_0000 | lvl2_off);
        root_entry_idx += 1;
    }

    if has_bmp {
        let lvl2_off = write_named_group(&mut rsrc, bitmaps);
        let e = 16 + root_entry_idx * 8;
        write_u32(&mut rsrc, e, RT_BITMAP);
        write_u32(&mut rsrc, e + 4, 0x8000_0000 | lvl2_off);
    }

    let rsrc_size = rsrc.len() as u32;
    let total_size = RSRC_RAW_OFF as usize + rsrc.len();
    let mut pe = vec![0u8; total_size];

    // DOS header
    pe[0] = b'M';
    pe[1] = b'Z';
    let e_lfanew: usize = 0x80;
    write_u32(&mut pe, 0x3C, e_lfanew as u32);

    // PE signature + COFF header
    pe[e_lfanew..e_lfanew + 4].copy_from_slice(b"PE\0\0");
    let coff = e_lfanew + 4;
    write_u16(&mut pe, coff, 0x014C); // IMAGE_FILE_MACHINE_I386
    write_u16(&mut pe, coff + 2, 1); // NumberOfSections = 1
    let opt_size: usize = 224;
    write_u16(&mut pe, coff + 16, opt_size as u16);
    write_u16(&mut pe, coff + 18, 0x2102); // DLL | 32-bit | Executable

    // Optional Header (PE32)
    let opt = coff + 20;
    write_u16(&mut pe, opt, 0x010B); // PE32 magic
    write_u32(&mut pe, opt + 92, 16); // NumberOfRvaAndSizes
    // DataDirectory[2] = Resource
    write_u32(&mut pe, opt + 96 + 2 * 8, RSRC_RVA);
    write_u32(&mut pe, opt + 96 + 2 * 8 + 4, rsrc_size);

    // Section table (.rsrc)
    let sec = opt + opt_size;
    pe[sec..sec + 5].copy_from_slice(b".rsrc");
    write_u32(&mut pe, sec + 8, rsrc_size);
    write_u32(&mut pe, sec + 12, RSRC_RVA);
    write_u32(&mut pe, sec + 16, rsrc_size);
    write_u32(&mut pe, sec + 20, RSRC_RAW_OFF);

    pe[RSRC_RAW_OFF as usize..].copy_from_slice(&rsrc);
    pe
}

fn write_u16(buf: &mut [u8], off: usize, val: u16) {
    let b = val.to_le_bytes();
    buf[off] = b[0];
    buf[off + 1] = b[1];
}

fn write_u32(buf: &mut [u8], off: usize, val: u32) {
    let b = val.to_le_bytes();
    buf[off] = b[0];
    buf[off + 1] = b[1];
    buf[off + 2] = b[2];
    buf[off + 3] = b[3];
}
