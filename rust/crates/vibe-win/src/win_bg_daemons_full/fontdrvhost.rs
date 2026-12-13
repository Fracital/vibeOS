//! `fontdrvhost.exe` - Usermode Font Driver Host.
//!
//! Sandboxed parser for TrueType, OpenType (CFF), and PostScript Type 1 fonts
//! plus a bounded glyph cache registry isolating font parsing from `win32k.sys`.

use std::collections::{BTreeMap, VecDeque};

/// Supported font container formats parsed by `fontdrvhost.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontFormat {
    TrueType,
    OpenType,
    Type1,
}

/// Error returned when parsing untrusted font data in the sandbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FontDriverError {
    TooSmall,
    PayloadTooLarge,
    UnsupportedMagic,
    FontNotLoaded(u32),
}

/// Parsed metadata for a loaded font face.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedFont {
    pub font_id: u32,
    pub family_name: String,
    pub format: FontFormat,
    pub num_tables: u16,
    pub byte_len: usize,
    pub content_checksum: u32,
}

/// Cached rasterized glyph metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CachedGlyph {
    pub font_id: u32,
    pub glyph_id: u16,
    pub ppem: u16,
    pub advance_width: u16,
    pub bitmap_width: u16,
    pub bitmap_height: u16,
    pub bitmap_hash: u64,
}

/// Usermode Font Driver Host (`fontdrvhost.exe`).
#[derive(Debug, Clone)]
pub struct FontdrvhostDaemon {
    pub max_font_bytes: usize,
    pub max_cached_glyphs: usize,
    pub fonts: BTreeMap<u32, LoadedFont>,
    pub glyph_cache: BTreeMap<(u32, u16, u16), CachedGlyph>,
    cache_order: VecDeque<(u32, u16, u16)>,
    pub cache_hits: u64,
    pub cache_misses: u64,
    next_font_id: u32,
}

impl Default for FontdrvhostDaemon {
    fn default() -> Self {
        Self::new(16 * 1024 * 1024, 256)
    }
}

impl FontdrvhostDaemon {
    pub fn new(max_font_bytes: usize, max_cached_glyphs: usize) -> Self {
        Self {
            max_font_bytes,
            max_cached_glyphs: max_cached_glyphs.max(1),
            fonts: BTreeMap::new(),
            glyph_cache: BTreeMap::new(),
            cache_order: VecDeque::new(),
            cache_hits: 0,
            cache_misses: 0,
            next_font_id: 1,
        }
    }

    /// Validates and loads a TrueType, OpenType, or Type 1 font in the sandbox.
    pub fn load_font(
        &mut self,
        family_name: impl Into<String>,
        bytes: &[u8],
    ) -> Result<LoadedFont, FontDriverError> {
        if bytes.len() < 12 {
            return Err(FontDriverError::TooSmall);
        }
        if bytes.len() > self.max_font_bytes {
            return Err(FontDriverError::PayloadTooLarge);
        }

        let (format, num_tables) = if &bytes[0..4] == b"\x00\x01\x00\x00" || &bytes[0..4] == b"true" {
            let tables = u16::from_be_bytes([bytes[4], bytes[5]]);
            (FontFormat::TrueType, tables)
        } else if &bytes[0..4] == b"OTTO" {
            let tables = u16::from_be_bytes([bytes[4], bytes[5]]);
            (FontFormat::OpenType, tables)
        } else if bytes.starts_with(b"%!PS-AdobeFont")
            || (bytes[0] == 0x80 && bytes[1] == 0x01)
        {
            (FontFormat::Type1, 0)
        } else {
            return Err(FontDriverError::UnsupportedMagic);
        };

        let mut checksum: u32 = 0;
        for chunk in bytes.chunks(4) {
            let mut buf = [0u8; 4];
            buf[..chunk.len()].copy_from_slice(chunk);
            checksum = checksum.wrapping_add(u32::from_be_bytes(buf));
        }

        let font_id = self.next_font_id;
        self.next_font_id += 1;
        let loaded = LoadedFont {
            font_id,
            family_name: family_name.into(),
            format,
            num_tables,
            byte_len: bytes.len(),
            content_checksum: checksum,
        };
        self.fonts.insert(font_id, loaded.clone());
        Ok(loaded)
    }

    /// Looks up or rasterizes a glyph into the bounded glyph cache.
    pub fn rasterize_glyph(
        &mut self,
        font_id: u32,
        glyph_id: u16,
        ppem: u16,
    ) -> Result<CachedGlyph, FontDriverError> {
        let font = self
            .fonts
            .get(&font_id)
            .ok_or(FontDriverError::FontNotLoaded(font_id))?;
        let key = (font_id, glyph_id, ppem);
        if let Some(&cached) = self.glyph_cache.get(&key) {
            self.cache_hits += 1;
            return Ok(cached);
        }

        self.cache_misses += 1;
        let clamped_ppem = ppem.max(6);
        let bitmap_hash = u64::from(font.content_checksum)
            ^ (u64::from(glyph_id) << 32)
            ^ (u64::from(clamped_ppem) << 16);
        let glyph = CachedGlyph {
            font_id,
            glyph_id,
            ppem: clamped_ppem,
            advance_width: (clamped_ppem * 6) / 10,
            bitmap_width: (clamped_ppem / 2).max(1),
            bitmap_height: clamped_ppem,
            bitmap_hash,
        };

        if self.glyph_cache.len() >= self.max_cached_glyphs {
            if let Some(evict_key) = self.cache_order.pop_front() {
                self.glyph_cache.remove(&evict_key);
            }
        }
        self.glyph_cache.insert(key, glyph);
        self.cache_order.push_back(key);
        Ok(glyph)
    }

    pub fn unload_font(&mut self, font_id: u32) -> bool {
        if self.fonts.remove(&font_id).is_none() {
            return false;
        }
        self.glyph_cache.retain(|&(fid, _, _), _| fid != font_id);
        self.cache_order.retain(|&(fid, _, _)| fid != font_id);
        true
    }
}
