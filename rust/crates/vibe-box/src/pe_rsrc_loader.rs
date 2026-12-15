//! PE32 / PE32+ `.rsrc` resource loader and real Windows sprite/icon/wallpaper cache.
//!
//! Parses standard Windows PE resource directories (`RT_BITMAP`, `RT_ICON`, `RT_GROUP_ICON`,
//! and custom `IMAGE`/`PNG` resources used by `luna.msstyles`, `aero.msstyles`, `shell32.dll`,
//! `imageres.dll`, and `explorer.exe`), caches extracted sprites under
//! `~/.cache/vibebox/rsrc/<edition>/`, and loads pre-extracted real Windows icons, Aero chrome,
//! and wallpapers from `public/icons/windows-real/` when present.

use std::collections::HashMap;
use std::ffi::{c_int, c_void};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use vibe_win::native_win_host::WindowsEdition;

use crate::native::ffi::{stbi_image_free, stbi_load_from_memory};

#[allow(dead_code)]
pub const RT_BITMAP: u32 = 2;
pub const RT_ICON: u32 = 3;
pub const RT_GROUP_ICON: u32 = 14;

/// Decoded RGBA8 sprite with straight alpha.
#[derive(Clone, Debug)]
pub struct RgbaSprite {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl RgbaSprite {
    pub fn new(width: u32, height: u32, pixels: Vec<u8>) -> Option<Self> {
        let expected = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        if width == 0 || height == 0 || pixels.len() != expected {
            return None;
        }
        Some(Self { width, height, pixels })
    }

    /// Decodes PNG, JPEG, BMP, GIF, or TGA bytes into RGBA8 via `stb_image`.
    pub fn decode_image_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.is_empty() || bytes.len() > c_int::MAX as usize {
            return None;
        }
        let (mut w, mut h, mut comp) = (0 as c_int, 0 as c_int, 0 as c_int);
        let ptr = unsafe {
            stbi_load_from_memory(bytes.as_ptr(), bytes.len() as c_int, &mut w, &mut h, &mut comp, 4)
        };
        if ptr.is_null() || w <= 0 || h <= 0 {
            if !ptr.is_null() {
                unsafe { stbi_image_free(ptr as *mut c_void) };
            }
            return None;
        }
        let len = (w as usize) * (h as usize) * 4;
        let pixels = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
        unsafe { stbi_image_free(ptr as *mut c_void) };
        Some(Self { width: w as u32, height: h as u32, pixels })
    }

    pub fn load_file(path: &Path) -> Option<Self> {
        let bytes = fs::read(path).ok()?;
        Self::decode_image_bytes(&bytes)
    }

    #[allow(dead_code)]
    pub fn save_png(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create_dir_all {}: {e}", parent.display()))?;
        }
        let file = fs::File::create(path).map_err(|e| format!("create {}: {e}", path.display()))?;
        let mut enc = png::Encoder::new(file, self.width, self.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().map_err(|e| format!("png header: {e}"))?;
        writer.write_image_data(&self.pixels).map_err(|e| format!("png data: {e}"))
    }

    /// Bilinear resize in premultiplied alpha space to avoid dark fringes around transparent icons.
    pub fn resize_bilinear(&self, dst_w: u32, dst_h: u32) -> Self {
        if dst_w == self.width && dst_h == self.height {
            return self.clone();
        }
        let dst_w = dst_w.max(1);
        let dst_h = dst_h.max(1);
        let mut out = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
        let sx_scale = self.width as f32 / dst_w as f32;
        let sy_scale = self.height as f32 / dst_h as f32;

        for dy in 0..dst_h {
            let fy = ((dy as f32 + 0.5) * sy_scale - 0.5).clamp(0.0, (self.height - 1) as f32);
            let y0 = fy.floor() as u32;
            let y1 = (y0 + 1).min(self.height - 1);
            let ty = fy - y0 as f32;

            for dx in 0..dst_w {
                let fx = ((dx as f32 + 0.5) * sx_scale - 0.5).clamp(0.0, (self.width - 1) as f32);
                let x0 = fx.floor() as u32;
                let x1 = (x0 + 1).min(self.width - 1);
                let tx = fx - x0 as f32;

                let p00 = self.pixel_premul(x0, y0);
                let p10 = self.pixel_premul(x1, y0);
                let p01 = self.pixel_premul(x0, y1);
                let p11 = self.pixel_premul(x1, y1);

                let w00 = (1.0 - tx) * (1.0 - ty);
                let w10 = tx * (1.0 - ty);
                let w01 = (1.0 - tx) * ty;
                let w11 = tx * ty;

                let pr = p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11;
                let pg = p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11;
                let pb = p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11;
                let pa = p00[3] * w00 + p10[3] * w10 + p01[3] * w01 + p11[3] * w11;

                let off = ((dy * dst_w + dx) * 4) as usize;
                if pa > 1e-4 {
                    out[off] = (pr / pa * 255.0).clamp(0.0, 255.0).round() as u8;
                    out[off + 1] = (pg / pa * 255.0).clamp(0.0, 255.0).round() as u8;
                    out[off + 2] = (pb / pa * 255.0).clamp(0.0, 255.0).round() as u8;
                    out[off + 3] = (pa * 255.0).clamp(0.0, 255.0).round() as u8;
                }
            }
        }
        Self { width: dst_w, height: dst_h, pixels: out }
    }

    /// Aspect-preserving center-crop ("cover") resize for wallpapers.
    pub fn resize_cover(&self, dst_w: u32, dst_h: u32) -> Self {
        let dst_w = dst_w.max(1);
        let dst_h = dst_h.max(1);
        if dst_w == self.width && dst_h == self.height {
            return self.clone();
        }
        let src_aspect = self.width as f32 / self.height as f32;
        let dst_aspect = dst_w as f32 / dst_h as f32;
        let (crop_x, crop_y, crop_w, crop_h) = if src_aspect > dst_aspect {
            let cw = (self.height as f32 * dst_aspect).min(self.width as f32);
            ((self.width as f32 - cw) * 0.5, 0.0, cw, self.height as f32)
        } else {
            let ch = (self.width as f32 / dst_aspect).min(self.height as f32);
            (0.0, (self.height as f32 - ch) * 0.5, self.width as f32, ch)
        };

        let mut out = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
        let sx_scale = crop_w / dst_w as f32;
        let sy_scale = crop_h / dst_h as f32;

        for dy in 0..dst_h {
            let fy = (crop_y + (dy as f32 + 0.5) * sy_scale - 0.5).clamp(0.0, (self.height - 1) as f32);
            let y0 = fy.floor() as u32;
            let y1 = (y0 + 1).min(self.height - 1);
            let ty = fy - y0 as f32;

            for dx in 0..dst_w {
                let fx = (crop_x + (dx as f32 + 0.5) * sx_scale - 0.5).clamp(0.0, (self.width - 1) as f32);
                let x0 = fx.floor() as u32;
                let x1 = (x0 + 1).min(self.width - 1);
                let tx = fx - x0 as f32;

                let o00 = ((y0 * self.width + x0) * 4) as usize;
                let o10 = ((y0 * self.width + x1) * 4) as usize;
                let o01 = ((y1 * self.width + x0) * 4) as usize;
                let o11 = ((y1 * self.width + x1) * 4) as usize;

                let w00 = (1.0 - tx) * (1.0 - ty);
                let w10 = tx * (1.0 - ty);
                let w01 = (1.0 - tx) * ty;
                let w11 = tx * ty;

                let off = ((dy * dst_w + dx) * 4) as usize;
                for c in 0..3 {
                    let v = self.pixels[o00 + c] as f32 * w00
                        + self.pixels[o10 + c] as f32 * w10
                        + self.pixels[o01 + c] as f32 * w01
                        + self.pixels[o11 + c] as f32 * w11;
                    out[off + c] = v.clamp(0.0, 255.0).round() as u8;
                }
                out[off + 3] = 255;
            }
        }
        Self { width: dst_w, height: dst_h, pixels: out }
    }

    #[inline]
    fn pixel_premul(&self, x: u32, y: u32) -> [f32; 4] {
        let off = ((y * self.width + x) * 4) as usize;
        let a = self.pixels[off + 3] as f32 / 255.0;
        [
            (self.pixels[off] as f32 / 255.0) * a,
            (self.pixels[off + 1] as f32 / 255.0) * a,
            (self.pixels[off + 2] as f32 / 255.0) * a,
            a,
        ]
    }

    /// Crops a sub-rectangle `(x, y, w, h)` from this sprite.
    #[allow(dead_code)]
    pub fn crop(&self, x: u32, y: u32, w: u32, h: u32) -> Option<Self> {
        if w == 0 || h == 0 {
            return None;
        }
        let x2 = x.checked_add(w)?;
        let y2 = y.checked_add(h)?;
        if x2 > self.width || y2 > self.height {
            return None;
        }
        let mut out = vec![0u8; (w as usize) * (h as usize) * 4];
        let row_bytes = (w as usize) * 4;
        for row in 0..h {
            let src_off = (((y + row) * self.width + x) as usize) * 4;
            let dst_off = (row as usize) * row_bytes;
            out[dst_off..dst_off + row_bytes]
                .copy_from_slice(&self.pixels[src_off..src_off + row_bytes]);
        }
        Some(Self { width: w, height: h, pixels: out })
    }

    /// Splits a vertically stacked multi-state sprite sheet into `count` equal-height frames.
    #[allow(dead_code)]
    pub fn split_vertical(&self, count: u32) -> Vec<Self> {
        if count == 0 || self.height < count {
            return Vec::new();
        }
        let frame_h = self.height / count;
        if frame_h == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(count as usize);
        for i in 0..count {
            if let Some(frame) = self.crop(0, i * frame_h, self.width, frame_h) {
                out.push(frame);
            }
        }
        out
    }

    /// Converts premultiplied-alpha RGBA8 pixels to straight-alpha RGBA8 in place.
    ///
    /// Windows 7 `explorer.exe` Start Orb DIBs (`BITMAP 6801`) and `aero.msstyles` `IMAGE` PNGs
    /// are stored premultiplied for GDI `AlphaBlend` / `UpdateLayeredWindowIndirect`.
    #[allow(dead_code)]
    pub fn unpremultiply_alpha(&mut self) {
        for px in self.pixels.chunks_exact_mut(4) {
            let a = px[3] as u32;
            if a == 0 {
                px[0] = 0;
                px[1] = 0;
                px[2] = 0;
            } else if a < 255 {
                px[0] = (((px[0] as u32) * 255 + (a / 2)) / a).min(255) as u8;
                px[1] = (((px[1] as u32) * 255 + (a / 2)) / a).min(255) as u8;
                px[2] = (((px[2] as u32) * 255 + (a / 2)) / a).min(255) as u8;
            }
        }
    }

    /// Returns the tight bounding box `(min_x, min_y, width, height)` of visible pixels
    /// (`alpha >= 16`), or `None` if fully transparent.
    #[allow(dead_code)]
    pub fn opaque_bounds(&self) -> Option<(u32, u32, u32, u32)> {
        let mut min_x = self.width;
        let mut min_y = self.height;
        let mut max_x = 0u32;
        let mut max_y = 0u32;
        let mut any = false;
        for y in 0..self.height {
            let row = (y * self.width) as usize;
            for x in 0..self.width {
                let a = self.pixels[(row + x as usize) * 4 + 3];
                if a >= 16 {
                    if !any {
                        min_x = x;
                        max_x = x;
                        min_y = y;
                        max_y = y;
                        any = true;
                    } else {
                        min_x = min_x.min(x);
                        max_x = max_x.max(x);
                        min_y = min_y.min(y);
                        max_y = max_y.max(y);
                    }
                }
            }
        }
        if any {
            Some((min_x, min_y, max_x - min_x + 1, max_y - min_y + 1))
        } else {
            None
        }
    }
}

/// Decodes a Windows `BITMAPINFOHEADER` DIB (`RT_BITMAP` or `RT_ICON` payload).
///
/// When `is_icon` is true, `biHeight` is twice the icon height (XOR color image followed by 1bpp
/// AND transparency mask). Supports 32bpp BGRA, 24bpp BGR, 8bpp paletted, and 4bpp paletted DIBs.
pub fn decode_dib_bitmap(dib: &[u8], is_icon: bool) -> Option<RgbaSprite> {
    if dib.len() >= 8 && &dib[..8] == b"\x89PNG\r\n\x1a\n" {
        return RgbaSprite::decode_image_bytes(dib);
    }
    if dib.len() < 40 {
        return None;
    }
    let header_size = u32_le(dib, 0)? as usize;
    if header_size < 40 || header_size > dib.len() {
        return None;
    }
    let width = i32_le(dib, 4)?;
    let raw_height = i32_le(dib, 8)?;
    let bpp = u16_le(dib, 14)?;
    let compression = u32_le(dib, 16)?;
    let clr_used = u32_le(dib, 32)? as usize;

    // Only uncompressed RGB (0) or BITFIELDS (3) are supported here.
    if compression != 0 && compression != 3 {
        return None;
    }
    if width <= 0 || raw_height == 0 {
        return None;
    }
    let top_down = raw_height < 0;
    let total_h = raw_height.unsigned_abs();
    let height = if is_icon { (total_h / 2).max(1) } else { total_h };
    let w = width as u32;
    let h = height;
    if w > 4096 || h > 4096 {
        return None;
    }

    let palette_entries = if bpp <= 8 {
        if clr_used > 0 { clr_used } else { 1usize << bpp }
    } else if compression == 3 && header_size == 40 {
        3 // 3 DWORD bitfield masks
    } else {
        0
    };
    let palette_off = header_size;
    let pixel_off = palette_off.checked_add(palette_entries.checked_mul(4)?)?;
    if pixel_off > dib.len() {
        return None;
    }

    let xor_stride = ((w as usize * bpp as usize + 31) / 32) * 4;
    let xor_size = xor_stride.checked_mul(h as usize)?;
    if pixel_off.checked_add(xor_size)? > dib.len() {
        return None;
    }
    let and_off = pixel_off + xor_size;
    let and_stride = ((w as usize + 31) / 32) * 4;
    let has_and_mask = is_icon && and_off.checked_add(and_stride * h as usize).is_some_and(|e| e <= dib.len());

    let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
    let mut any_alpha = false;

    for row in 0..h {
        let dst_y = if top_down { row } else { h - 1 - row };
        let src_row = &dib[pixel_off + (row as usize) * xor_stride..];
        for x in 0..w {
            let (r, g, b, a) = match bpp {
                32 => {
                    let o = (x as usize) * 4;
                    let a = src_row[o + 3];
                    if a != 0 {
                        any_alpha = true;
                    }
                    (src_row[o + 2], src_row[o + 1], src_row[o], a)
                }
                24 => {
                    let o = (x as usize) * 3;
                    (src_row[o + 2], src_row[o + 1], src_row[o], 255)
                }
                8 => {
                    let idx = src_row[x as usize] as usize;
                    let po = palette_off + idx.min(palette_entries.saturating_sub(1)) * 4;
                    (dib[po + 2], dib[po + 1], dib[po], 255)
                }
                4 => {
                    let byte = src_row[(x as usize) / 2];
                    let idx = if (x & 1) == 0 { (byte >> 4) as usize } else { (byte & 0x0F) as usize };
                    let po = palette_off + idx.min(palette_entries.saturating_sub(1)) * 4;
                    (dib[po + 2], dib[po + 1], dib[po], 255)
                }
                _ => return None,
            };
            let dst_off = ((dst_y * w + x) * 4) as usize;
            pixels[dst_off] = r;
            pixels[dst_off + 1] = g;
            pixels[dst_off + 2] = b;
            pixels[dst_off + 3] = a;
        }
    }

    // For 32bpp DIBs with all-zero alpha bytes (older Win32 bitmaps) or paletted/24bpp icons,
    // apply the 1bpp AND mask if present, else treat pixels as opaque.
    if bpp == 32 && !any_alpha {
        for px in pixels.chunks_exact_mut(4) {
            px[3] = 255;
        }
    }
    if has_and_mask && (bpp < 32 || !any_alpha) {
        for row in 0..h {
            let dst_y = if top_down { row } else { h - 1 - row };
            let mask_row = &dib[and_off + (row as usize) * and_stride..];
            for x in 0..w {
                let bit = (mask_row[(x as usize) / 8] >> (7 - (x & 7))) & 1;
                if bit != 0 {
                    let dst_off = ((dst_y * w + x) * 4) as usize;
                    pixels[dst_off + 3] = 0;
                }
            }
        }
    }

    RgbaSprite::new(w, h, pixels)
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum ResourceKey {
    Id(u32),
    Name(String),
}

impl ResourceKey {
    #[allow(dead_code)]
    fn matches_name(&self, name: &str) -> bool {
        matches!(self, Self::Name(n) if n.eq_ignore_ascii_case(name))
    }
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct PeResourceEntry {
    pub rtype: ResourceKey,
    pub name: ResourceKey,
    pub lang: u32,
    pub data_offset: usize,
    pub data_size: usize,
}

#[derive(Clone, Copy, Debug)]
struct PeSection {
    va: u32,
    vsize: u32,
    raw_ptr: u32,
    raw_size: u32,
}

/// Parsed PE32 / PE32+ `.rsrc` resource directory table.
pub struct PeResourceTable<'a> {
    bytes: &'a [u8],
    sections: Vec<PeSection>,
    rsrc_rva: u32,
    rsrc_off: usize,
    entries: Vec<PeResourceEntry>,
}

impl<'a> PeResourceTable<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.len() < 0x40 || &bytes[0..2] != b"MZ" {
            return Err("not a PE image (missing MZ header)".into());
        }
        let pe_off = u32_le(bytes, 0x3C).ok_or("truncated e_lfanew")? as usize;
        if pe_off + 24 > bytes.len() || &bytes[pe_off..pe_off + 4] != b"PE\0\0" {
            return Err("missing PE\\0\\0 signature".into());
        }
        let num_sections = u16_le(bytes, pe_off + 6).ok_or("truncated COFF header")? as usize;
        let opt_size = u16_le(bytes, pe_off + 20).ok_or("truncated SizeOfOptionalHeader")? as usize;
        let opt_off = pe_off + 24;
        if opt_off + opt_size > bytes.len() || opt_size < 0x70 {
            return Err("truncated optional header".into());
        }
        let magic = u16_le(bytes, opt_off).ok_or("truncated optional magic")?;
        let data_dir_off = match magic {
            0x010B => opt_off + 96,  // PE32
            0x020B => opt_off + 112, // PE32+
            _ => return Err(format!("unsupported PE optional header magic 0x{magic:04x}")),
        };
        // Entry index 2 = IMAGE_DIRECTORY_ENTRY_RESOURCE
        let rsrc_dir_entry = data_dir_off + 2 * 8;
        if rsrc_dir_entry + 8 > opt_off + opt_size {
            return Err("optional header has no resource data directory".into());
        }
        let rsrc_rva = u32_le(bytes, rsrc_dir_entry).ok_or("truncated rsrc RVA")?;
        let rsrc_size = u32_le(bytes, rsrc_dir_entry + 4).ok_or("truncated rsrc size")?;
        if rsrc_rva == 0 || rsrc_size == 0 {
            return Err("PE image has no .rsrc directory".into());
        }

        let sec_off = opt_off + opt_size;
        let mut sections = Vec::with_capacity(num_sections);
        for i in 0..num_sections {
            let o = sec_off + i * 40;
            if o + 40 > bytes.len() {
                break;
            }
            sections.push(PeSection {
                vsize: u32_le(bytes, o + 8).unwrap_or(0),
                va: u32_le(bytes, o + 12).unwrap_or(0),
                raw_size: u32_le(bytes, o + 16).unwrap_or(0),
                raw_ptr: u32_le(bytes, o + 20).unwrap_or(0),
            });
        }

        let rsrc_off = rva_to_offset(&sections, rsrc_rva)
            .ok_or_else(|| format!("resource RVA 0x{rsrc_rva:x} not mapped in any section"))?;

        let mut table = Self {
            bytes,
            sections,
            rsrc_rva,
            rsrc_off,
            entries: Vec::new(),
        };
        table.walk_dir(0, 0, None, None)?;
        Ok(table)
    }

    #[allow(dead_code)]
    pub fn list_resources(&self) -> &[PeResourceEntry] {
        &self.entries
    }

    pub fn extract_raw(&self, rtype: &ResourceKey, name: &ResourceKey) -> Option<&'a [u8]> {
        let entry = self.entries.iter().find(|e| {
            keys_eq(&e.rtype, rtype) && keys_eq(&e.name, name)
        })?;
        self.bytes.get(entry.data_offset..entry.data_offset + entry.data_size)
    }

    #[allow(dead_code)]
    pub fn extract_bitmap(&self, name: &ResourceKey) -> Option<RgbaSprite> {
        let raw = self.extract_raw(&ResourceKey::Id(RT_BITMAP), name)?;
        decode_dib_bitmap(raw, false)
    }

    #[allow(dead_code)]
    pub fn extract_raw_by_type_name(&self, type_name: &str, name: &ResourceKey) -> Option<&'a [u8]> {
        let entry = self.entries.iter().find(|e| {
            e.rtype.matches_name(type_name) && keys_eq(&e.name, name)
        })?;
        self.bytes.get(entry.data_offset..entry.data_offset + entry.data_size)
    }

    #[allow(dead_code)]
    pub fn extract_image_resource(&self, type_name: &str, name: &ResourceKey) -> Option<RgbaSprite> {
        let raw = self.extract_raw_by_type_name(type_name, name)?;
        RgbaSprite::decode_image_bytes(raw).or_else(|| decode_dib_bitmap(raw, false))
    }

    /// Extracts the best-matching icon from an `RT_GROUP_ICON` resource for `preferred_size`.
    pub fn extract_icon_group(&self, name: &ResourceKey, preferred_size: u32) -> Option<RgbaSprite> {
        let grp = self.extract_raw(&ResourceKey::Id(RT_GROUP_ICON), name)?;
        if grp.len() < 6 {
            return None;
        }
        let count = u16_le(grp, 4)? as usize;
        let mut best: Option<(i32, u16)> = None;
        for i in 0..count {
            let o = 6 + i * 14;
            if o + 14 > grp.len() {
                break;
            }
            let w = if grp[o] == 0 { 256 } else { grp[o] as i32 };
            let icon_id = u16_le(grp, o + 12).unwrap_or(0);
            let mut bpp = u16_le(grp, o + 6).unwrap_or(0) as i32;
            if bpp == 0 {
                if let Some(icon_raw) =
                    self.extract_raw(&ResourceKey::Id(RT_ICON), &ResourceKey::Id(icon_id as u32))
                {
                    if icon_raw.len() >= 8 && &icon_raw[..8] == b"\x89PNG\r\n\x1a\n" {
                        bpp = 32;
                    } else if icon_raw.len() >= 16 {
                        bpp = u16_le(icon_raw, 14).unwrap_or(0) as i32;
                    }
                } else if w >= 48 {
                    bpp = 32;
                }
            }
            // Score: strongly prefer 32bpp RGBA and size closest to preferred_size; cap overshoot
            // penalty so high-res 32bpp/PNG frames always beat tiny 16x16 or 4bpp fallbacks.
            let size_penalty = if w >= preferred_size as i32 {
                (w - preferred_size as i32).min(64)
            } else {
                (preferred_size as i32 - w) * 6
            };
            let score = bpp * 16 - size_penalty;
            if best.is_none_or(|(bs, _)| score > bs) {
                best = Some((score, icon_id));
            }
        }
        let (_, icon_id) = best?;
        let icon_raw = self.extract_raw(&ResourceKey::Id(RT_ICON), &ResourceKey::Id(icon_id as u32))?;
        decode_dib_bitmap(icon_raw, true)
    }

    fn walk_dir(
        &mut self,
        rel_off: usize,
        depth: u8,
        cur_type: Option<ResourceKey>,
        cur_name: Option<ResourceKey>,
    ) -> Result<(), String> {
        if depth > 3 {
            return Ok(());
        }
        let dir_off = self.rsrc_off.checked_add(rel_off).ok_or("rsrc dir overflow")?;
        if dir_off + 16 > self.bytes.len() {
            return Ok(());
        }
        let n_named = u16_le(self.bytes, dir_off + 12).unwrap_or(0) as usize;
        let n_id = u16_le(self.bytes, dir_off + 14).unwrap_or(0) as usize;
        let total = (n_named + n_id).min(4096);

        for i in 0..total {
            let e_off = dir_off + 16 + i * 8;
            if e_off + 8 > self.bytes.len() {
                break;
            }
            let name_or_id = u32_le(self.bytes, e_off).unwrap_or(0);
            let data_or_sub = u32_le(self.bytes, e_off + 4).unwrap_or(0);

            let key = if (name_or_id & 0x8000_0000) != 0 {
                let str_rel = (name_or_id & 0x7FFF_FFFF) as usize;
                ResourceKey::Name(self.read_rsrc_string(str_rel).unwrap_or_default())
            } else {
                ResourceKey::Id(name_or_id)
            };

            if (data_or_sub & 0x8000_0000) != 0 {
                let sub_rel = (data_or_sub & 0x7FFF_FFFF) as usize;
                match depth {
                    0 => self.walk_dir(sub_rel, 1, Some(key), None)?,
                    1 => self.walk_dir(sub_rel, 2, cur_type.clone(), Some(key))?,
                    _ => {}
                }
            } else if depth == 2 {
                let data_entry_off = self.rsrc_off + data_or_sub as usize;
                if data_entry_off + 16 <= self.bytes.len() {
                    let data_rva = u32_le(self.bytes, data_entry_off).unwrap_or(0);
                    let data_size = u32_le(self.bytes, data_entry_off + 4).unwrap_or(0) as usize;
                    if let Some(data_offset) = rva_to_offset(&self.sections, data_rva) {
                        if data_offset + data_size <= self.bytes.len() {
                            let lang = match key {
                                ResourceKey::Id(id) => id,
                                ResourceKey::Name(_) => 0,
                            };
                            if let (Some(rt), Some(rn)) = (cur_type.clone(), cur_name.clone()) {
                                self.entries.push(PeResourceEntry {
                                    rtype: rt,
                                    name: rn,
                                    lang,
                                    data_offset,
                                    data_size,
                                });
                            }
                        }
                    }
                }
            }
        }
        let _ = self.rsrc_rva;
        Ok(())
    }

    fn read_rsrc_string(&self, rel_off: usize) -> Option<String> {
        let off = self.rsrc_off.checked_add(rel_off)?;
        let len = u16_le(self.bytes, off)? as usize;
        let start = off + 2;
        let end = start.checked_add(len * 2)?;
        if end > self.bytes.len() {
            return None;
        }
        let units: Vec<u16> = (0..len)
            .map(|i| u16_le(self.bytes, start + i * 2).unwrap_or(0))
            .collect();
        Some(String::from_utf16_lossy(&units))
    }
}

fn keys_eq(a: &ResourceKey, b: &ResourceKey) -> bool {
    match (a, b) {
        (ResourceKey::Id(x), ResourceKey::Id(y)) => x == y,
        (ResourceKey::Name(x), ResourceKey::Name(y)) => x.eq_ignore_ascii_case(y),
        _ => false,
    }
}

fn rva_to_offset(sections: &[PeSection], rva: u32) -> Option<usize> {
    for s in sections {
        let span = s.vsize.max(s.raw_size);
        if rva >= s.va && rva < s.va.saturating_add(span) {
            let delta = rva - s.va;
            if delta < s.raw_size {
                return Some((s.raw_ptr + delta) as usize);
            }
        }
    }
    None
}

#[inline]
fn u16_le(b: &[u8], off: usize) -> Option<u16> {
    let s = b.get(off..off + 2)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

#[inline]
fn u32_le(b: &[u8], off: usize) -> Option<u32> {
    let s = b.get(off..off + 4)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

#[inline]
fn i32_le(b: &[u8], off: usize) -> Option<i32> {
    let s = b.get(off..off + 4)?;
    Some(i32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

/// Real Windows sprites, icons, tray glyphs, Aero chrome, and wallpaper for a `WindowsEdition`.
#[derive(Default)]
pub struct WindowsAssetPack {
    pub wallpaper: Option<RgbaSprite>,
    pub about_banner: Option<RgbaSprite>,
    pub icon_computer: Option<RgbaSprite>,
    pub icon_recycle_bin: Option<RgbaSprite>,
    pub icon_cmd: Option<RgbaSprite>,
    pub icon_notepad: Option<RgbaSprite>,
    pub icon_wordpad: Option<RgbaSprite>,
    pub icon_charmap: Option<RgbaSprite>,
    pub icon_regedit: Option<RgbaSprite>,
    pub icon_explorer: Option<RgbaSprite>,
    pub icon_folder: Option<RgbaSprite>,
    pub icon_taskmgr: Option<RgbaSprite>,
    pub icon_control_panel: Option<RgbaSprite>,
    pub icon_network: Option<RgbaSprite>,
    pub icon_browser: Option<RgbaSprite>,
    pub icon_mail: Option<RgbaSprite>,
    pub icon_calc: Option<RgbaSprite>,
    pub icon_mspaint: Option<RgbaSprite>,
    pub icon_settings: Option<RgbaSprite>,
    pub icon_logoff: Option<RgbaSprite>,
    pub icon_shutdown: Option<RgbaSprite>,
    pub icon_start_flag: Option<RgbaSprite>,
    // Drives & user folder icons
    pub icon_hard_disk: Option<RgbaSprite>,
    pub icon_system_drive: Option<RgbaSprite>,
    pub icon_cd_drive: Option<RgbaSprite>,
    pub icon_floppy: Option<RgbaSprite>,
    pub icon_user_folder: Option<RgbaSprite>,
    // Win 3.1 Program Manager icons
    pub icon_file_manager: Option<RgbaSprite>,
    pub icon_printer: Option<RgbaSprite>,
    pub icon_clipboard: Option<RgbaSprite>,
    pub icon_msdos: Option<RgbaSprite>,
    pub icon_setup: Option<RgbaSprite>,
    pub icon_pifedit: Option<RgbaSprite>,
    pub icon_progman_group: Option<RgbaSprite>,
    pub icon_progman: Option<RgbaSprite>,
    // Control Panel category / applet icons
    pub cpl_system: Option<RgbaSprite>,
    pub cpl_network: Option<RgbaSprite>,
    pub cpl_hardware: Option<RgbaSprite>,
    pub cpl_programs: Option<RgbaSprite>,
    pub cpl_users: Option<RgbaSprite>,
    pub cpl_appearance: Option<RgbaSprite>,
    pub cpl_clock: Option<RgbaSprite>,
    pub cpl_ease: Option<RgbaSprite>,
    pub cpl_sounds: Option<RgbaSprite>,
    pub cpl_icons: HashMap<String, RgbaSprite>,
    pub cpl_icons_16: HashMap<String, RgbaSprite>,
    pub cpl_icons_48: HashMap<String, RgbaSprite>,
    pub icons_16: HashMap<String, RgbaSprite>,
    pub icons_32: HashMap<String, RgbaSprite>,
    pub tray_volume: Option<RgbaSprite>,
    pub tray_wifi: Option<RgbaSprite>,
    pub tray_security: Option<RgbaSprite>,
    pub tray_chevron_light: Option<RgbaSprite>,
    pub tray_chevron_dark: Option<RgbaSprite>,
    pub icon_search: Option<RgbaSprite>,
    pub icon_run: Option<RgbaSprite>,
    pub icon_help: Option<RgbaSprite>,
    pub icon_favorites: Option<RgbaSprite>,
    pub icon_libraries: Option<RgbaSprite>,
    pub icon_documents: Option<RgbaSprite>,
    pub icon_pictures: Option<RgbaSprite>,
    pub icon_music: Option<RgbaSprite>,
    pub icon_videos: Option<RgbaSprite>,
    pub icon_downloads: Option<RgbaSprite>,
    pub icon_desktop_folder: Option<RgbaSprite>,
    pub icon_homegroup: Option<RgbaSprite>,
    pub icon_ethernet_tray: Option<RgbaSprite>,
    pub cursor_arrow: Option<RgbaSprite>,
    pub icon_task_view: Option<RgbaSprite>,
    pub icon_powershell: Option<RgbaSprite>,
    pub icon_vscode: Option<RgbaSprite>,
    pub icon_claude: Option<RgbaSprite>,
    pub icon_cursor: Option<RgbaSprite>,
    pub icon_opencode: Option<RgbaSprite>,
    pub icon_antigravity: Option<RgbaSprite>,
    pub icon_vesktop: Option<RgbaSprite>,
    pub icon_prism_launcher: Option<RgbaSprite>,
    // Prebaked Lanczos icon thumbnails loaded from public/icons/windows-real/thumbnails/manifest.json
    pub thumb_icons_16: HashMap<String, RgbaSprite>,
    pub thumb_icons_32: HashMap<String, RgbaSprite>,
    // Windows 7 Aero Glass real extracted sprites
    pub aero_start_orb_normal: Option<RgbaSprite>,
    pub aero_start_orb_hover: Option<RgbaSprite>,
    pub aero_start_orb_pressed: Option<RgbaSprite>,
    pub aero_cap_min: Option<RgbaSprite>,
    pub aero_cap_min_hover: Option<RgbaSprite>,
    pub aero_cap_min_pressed: Option<RgbaSprite>,
    pub aero_cap_min_inactive: Option<RgbaSprite>,
    pub aero_cap_max: Option<RgbaSprite>,
    pub aero_cap_max_hover: Option<RgbaSprite>,
    pub aero_cap_max_pressed: Option<RgbaSprite>,
    pub aero_cap_max_inactive: Option<RgbaSprite>,
    pub aero_cap_restore: Option<RgbaSprite>,
    pub aero_cap_restore_hover: Option<RgbaSprite>,
    pub aero_cap_restore_pressed: Option<RgbaSprite>,
    pub aero_cap_restore_inactive: Option<RgbaSprite>,
    pub aero_cap_close: Option<RgbaSprite>,
    pub aero_cap_close_hover: Option<RgbaSprite>,
    pub aero_cap_close_pressed: Option<RgbaSprite>,
    pub aero_cap_close_inactive: Option<RgbaSprite>,
    pub aero_reflection: Option<RgbaSprite>,
    pub win7_nav_strip: Option<RgbaSprite>,
    // Windows XP Luna real extracted luna.msstyles sprites (optional; procedural fallback is exact)
    pub luna_caption_bar: Option<RgbaSprite>,
    pub luna_cap_min: Option<RgbaSprite>,
    pub luna_cap_max: Option<RgbaSprite>,
    pub luna_cap_restore: Option<RgbaSprite>,
    pub luna_cap_close: Option<RgbaSprite>,
    pub luna_start_btn: Option<RgbaSprite>,
    pub luna_taskbar_bg: Option<RgbaSprite>,
    pub luna_taskbar_tray: Option<RgbaSprite>,
}

fn edition_slug(edition: WindowsEdition) -> &'static str {
    match edition {
        WindowsEdition::Win31 => "win31",
        WindowsEdition::Win95 => "win95",
        WindowsEdition::Win98 => "win98",
        WindowsEdition::WinMe => "winme",
        WindowsEdition::WinNt4 => "winnt4",
        WindowsEdition::Win2000 => "win2k",
        WindowsEdition::WinXp => "winxp",
        WindowsEdition::WinVista | WindowsEdition::Win7 => "win7",
        WindowsEdition::Win8 | WindowsEdition::Win81 => "win81",
        WindowsEdition::Win10 => "win10",
        WindowsEdition::Win11 => "win11",
    }
}

/// Locates the `public/` directory of the vibeOS repository.
pub fn find_public_dir() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("public"));
        candidates.push(cwd.join("../public"));
        candidates.push(cwd.join("../../public"));
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().take(6) {
            candidates.push(anc.join("public"));
        }
    }
    if let Some(manifest) = option_env!("CARGO_MANIFEST_DIR") {
        let p = PathBuf::from(manifest);
        candidates.push(p.join("../../../public"));
        candidates.push(p.join("../../public"));
    }
    candidates.push(PathBuf::from("/home/dev/src/vibeos/public"));
    candidates.into_iter().find(|p| p.join("icons").is_dir())
}

pub fn rsrc_cache_dir(edition: WindowsEdition) -> PathBuf {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    home.join(".cache").join("vibebox").join("rsrc").join(edition_slug(edition))
}

/// Returns `true` when `path` is missing or (if `min_dim > 0`) its decoded PNG is smaller than
/// `min_dim` on either axis.
fn needs_icon_extract(path: &Path, min_dim: u32) -> bool {
    if !path.is_file() {
        return true;
    }
    if min_dim == 0 {
        return false;
    }
    match RgbaSprite::load_file(path) {
        Some(sp) => sp.width < min_dim || sp.height < min_dim,
        None => true,
    }
}

/// Extracts `RT_GROUP_ICON` specs at `preferred_size` (preferring 32bpp RGBA / embedded PNG)
/// from a single PE resource file (`imageres.dll`, `shell32.dll`, `pnidui.dll`, `SndVolSSO.dll`,
/// etc.) into `cache_dir` when any target PNG is missing (or smaller than `min_cached_dim`).
fn extract_icon_specs_from_pe_sized(
    cache_dir: &Path,
    pe_path: &Path,
    specs: &[(&str, &[u32])],
    preferred_size: u32,
    min_cached_dim: u32,
) {
    if !pe_path.is_file() {
        return;
    }
    if !specs
        .iter()
        .any(|(png_name, _)| needs_icon_extract(&cache_dir.join(png_name), min_cached_dim))
    {
        return;
    }
    let Ok(bytes) = fs::read(pe_path) else {
        return;
    };
    let Ok(table) = PeResourceTable::parse(&bytes) else {
        return;
    };
    for &(png_name, group_ids) in specs {
        let out_path = cache_dir.join(png_name);
        if !needs_icon_extract(&out_path, min_cached_dim) {
            continue;
        }
        let existing_w = RgbaSprite::load_file(&out_path).map(|s| s.width).unwrap_or(0);
        for &gid in group_ids {
            if let Some(sprite) = table.extract_icon_group(&ResourceKey::Id(gid), preferred_size) {
                if sprite.width >= existing_w {
                    let _ = sprite.save_png(&out_path);
                }
                break;
            }
        }
    }
}

/// Extracts `RT_GROUP_ICON` specs at 48x48 (preferring 48x48 / 32bpp RGBA / embedded PNG)
/// from a single PE resource file into `cache_dir` when any target PNG is missing.
fn extract_icon_specs_from_pe(cache_dir: &Path, pe_path: &Path, specs: &[(&str, &[u32])]) {
    extract_icon_specs_from_pe_sized(cache_dir, pe_path, specs, 48, 0);
}

/// Extracts cached icon/bitmap sprites from any real Windows PE binaries placed in
/// `~/.cache/vibebox/rsrc/<edition>/pe/` (e.g. `shell32.dll`, `imageres.dll`, `explorer.exe`).
fn extract_pe_cache_if_present(cache_dir: &Path, edition: WindowsEdition) {
    let pe_dir = cache_dir.join("pe");
    let Ok(entries) = fs::read_dir(&pe_dir) else {
        return;
    };

    // Extract high-res (48x48 / 32bpp RGBA) Explorer drive, folder, and shell icons from
    // `imageres.dll(.mun)` first (Vista/7/8/10/11), then `shell32.dll(.mun)` (XP and fallback).
    const IMAGERES_SPECS: &[(&str, &[u32])] = &[
        ("system-drive.png", &[36]),
        ("hard-disk.png", &[32]),
        ("cd-drive.png", &[30, 61]),
        ("floppy.png", &[28]),
        ("folder.png", &[3, 4]),
        ("user-folder.png", &[123]),
        ("computer.png", &[109]),
        ("network.png", &[25]),
        ("control-panel.png", &[27]),
        ("recycle-bin-empty.png", &[55]),
        ("recycle-bin-full.png", &[54]),
        ("run.png", &[100]),
        ("help.png", &[99]),
        ("favorites.png", &[1024]),
        ("libraries.png", &[1023]),
        ("documents.png", &[112]),
        ("pictures.png", &[113]),
        ("music.png", &[108]),
        ("videos.png", &[189]),
        ("downloads.png", &[184]),
        ("desktop-folder.png", &[183]),
        ("homegroup.png", &[1013]),
    ];
    const SHELL32_SPECS: &[(&str, &[u32])] = &[
        ("hard-disk.png", &[9]),
        ("cd-drive.png", &[12]),
        ("floppy.png", &[7]),
        ("folder.png", &[4]),
        ("computer.png", &[16]),
        ("network.png", &[18]),
        ("control-panel.png", &[137, 22]),
        ("recycle-bin-empty.png", &[32]),
        ("recycle-bin-full.png", &[33]),
        ("run.png", &[25, 160]),
        ("search.png", &[23, 323]),
        ("help.png", &[24, 324]),
        ("favorites.png", &[44, 322]),
        ("documents.png", &[235]),
        ("pictures.png", &[236]),
        ("music.png", &[237]),
        ("videos.png", &[238]),
        ("desktop-folder.png", &[35]),
    ];
    const SHELL32_XP_USER_FOLDER: &[(&str, &[u32])] = &[("user-folder.png", &[235])];
    const PNIDUI_SPECS: &[(&str, &[u32])] = &[("ethernet-tray.png", &[3048])];
    const NETSHELL_SPECS: &[(&str, &[u32])] = &[("ethernet-tray.png", &[190, 193])];
    const SNDVOLSSO_SPECS: &[(&str, &[u32])] = &[("volume-tray.png", &[124, 123, 100])];
    const SNDVOL32_SPECS: &[(&str, &[u32])] = &[("volume-tray.png", &[304, 300])];

    for imageres_name in ["imageres.dll.mun", "imageres.dll"] {
        extract_icon_specs_from_pe(cache_dir, &pe_dir.join(imageres_name), IMAGERES_SPECS);
    }
    for shell32_name in ["shell32.dll.mun", "shell32.dll"] {
        let p = pe_dir.join(shell32_name);
        extract_icon_specs_from_pe(cache_dir, &p, SHELL32_SPECS);
        if edition == WindowsEdition::WinXp {
            extract_icon_specs_from_pe(cache_dir, &p, SHELL32_XP_USER_FOLDER);
        }
    }
    // Extract authentic Ethernet and speaker tray icons at 32x32 32bpp RGBA.
    for pnidui_name in ["pnidui.dll.mun", "pnidui.dll"] {
        extract_icon_specs_from_pe_sized(cache_dir, &pe_dir.join(pnidui_name), PNIDUI_SPECS, 32, 0);
    }
    extract_icon_specs_from_pe_sized(cache_dir, &pe_dir.join("netshell.dll"), NETSHELL_SPECS, 32, 0);
    for snd_name in ["SndVolSSO.dll.mun", "SndVolSSO.dll"] {
        extract_icon_specs_from_pe_sized(cache_dir, &pe_dir.join(snd_name), SNDVOLSSO_SPECS, 32, 32);
    }
    extract_icon_specs_from_pe_sized(cache_dir, &pe_dir.join("sndvol32.exe"), SNDVOL32_SPECS, 32, 32);

    let taskmgr_id = if matches!(edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
        30651
    } else {
        107
    };
    for ent in entries.flatten() {
        let path = ent.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let lower = fname.to_ascii_lowercase();
        let out_spec: Option<(&str, Vec<ResourceKey>, u32)> = match lower.as_str() {
            "cmd.exe" | "cmd.exe.mun" => Some((
                "cmd.png",
                vec![ResourceKey::Name("IDI_APPICON".into()), ResourceKey::Id(1)],
                0,
            )),
            "notepad.exe" | "notepad.exe.mun" => Some((
                "notepad.png",
                vec![ResourceKey::Id(2), ResourceKey::Id(1)],
                0,
            )),
            "explorer.exe" | "explorer.exe.mun" => Some((
                "explorer.png",
                vec![
                    ResourceKey::Name("ICO_MYCOMPUTER".into()),
                    ResourceKey::Id(100),
                    ResourceKey::Id(101),
                    ResourceKey::Id(252),
                ],
                0,
            )),
            "taskmgr.exe" | "taskmgr.exe.mun" => Some((
                "taskmgr.png",
                vec![ResourceKey::Id(taskmgr_id), ResourceKey::Id(107)],
                32,
            )),
            _ => None,
        };
        if let Some((png_name, keys, min_dim)) = out_spec {
            let out_path = cache_dir.join(png_name);
            if needs_icon_extract(&out_path, min_dim) {
                let existing_w = RgbaSprite::load_file(&out_path).map(|s| s.width).unwrap_or(0);
                if let Ok(bytes) = fs::read(&path) {
                    if let Ok(table) = PeResourceTable::parse(&bytes) {
                        for key in &keys {
                            if let Some(sprite) = table.extract_icon_group(key, 48) {
                                if sprite.width >= existing_w {
                                    let _ = sprite.save_png(&out_path);
                                }
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    // Extract real Windows XP luna.msstyles BITMAP resources when luna.msstyles is present.
    if edition == WindowsEdition::WinXp {
        let msstyles_dir = cache_dir.join("msstyles");
        let msstyles_path = [
            msstyles_dir.join("luna.msstyles"),
            pe_dir.join("luna.msstyles"),
        ]
        .into_iter()
        .find(|p| p.is_file());
        if let Some(path) = msstyles_path {
            if let Ok(bytes) = fs::read(&path) {
                if let Ok(table) = PeResourceTable::parse(&bytes) {
                    let _ = fs::create_dir_all(&msstyles_dir);
                    let specs: [(&str, &[&str]); 8] = [
                        ("luna-caption-bar.png", &["BLUE_FRAMETOP_BMP", "BLUE_CAPTIONBAR_BMP"]),
                        ("luna-cap-min.png", &["BLUE_MINBUTTON_BMP"]),
                        ("luna-cap-max.png", &["BLUE_MAXBUTTON_BMP"]),
                        ("luna-cap-restore.png", &["BLUE_RESTOREBUTTON_BMP"]),
                        ("luna-cap-close.png", &["BLUE_CLOSEBUTTON_BMP"]),
                        ("luna-start-btn.png", &["BLUE_STARTBUTTON_BMP"]),
                        ("luna-taskbar-bg.png", &["BLUE_TASKBARBACKGROUND_BMP"]),
                        ("luna-taskbar-tray.png", &["BLUE_TASKBARTRAY_BMP"]),
                    ];
                    for (png_name, rsrc_names) in specs {
                        let out_path = msstyles_dir.join(png_name);
                        if out_path.exists() {
                            continue;
                        }
                        for rsrc_name in rsrc_names {
                            let key = ResourceKey::Name((*rsrc_name).to_string());
                            if let Some(mut sprite) = table.extract_bitmap(&key) {
                                // Key out standard WinXP msstyles #FF00FF magenta transparency.
                                for px in sprite.pixels.chunks_exact_mut(4) {
                                    if px[0] == 255 && px[1] == 0 && px[2] == 255 {
                                        px[3] = 0;
                                    }
                                }
                                let _ = sprite.save_png(&out_path);
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
}

static PACK_CACHE: OnceLock<Mutex<HashMap<WindowsEdition, Arc<WindowsAssetPack>>>> = OnceLock::new();

impl WindowsAssetPack {
    /// Loads and caches the real Windows sprite/icon/wallpaper pack for `edition`.
    pub fn load(edition: WindowsEdition) -> Arc<Self> {
        let cache = PACK_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        if let Ok(guard) = cache.lock() {
            if let Some(pack) = guard.get(&edition) {
                return Arc::clone(pack);
            }
        }
        let pack = Arc::new(Self::load_uncached(edition));
        if let Ok(mut guard) = cache.lock() {
            guard.insert(edition, Arc::clone(&pack));
        }
        pack
    }

    /// Resolves a crisp 16x16 per-edition icon by stem, falling back to the 32px variant
    /// only when no `-16.png` bitmap exists for any candidate stem.
    pub fn icon_16(&self, stems: &[&str]) -> Option<&RgbaSprite> {
        for &stem in stems {
            if let Some(sp) = self.icons_16.get(stem) {
                return Some(sp);
            }
        }
        for &stem in stems {
            if let Some(sp) = self.icons_32.get(stem) {
                return Some(sp);
            }
        }
        None
    }

    /// Resolves a 32x32 (or canonical) per-edition icon by stem.
    #[allow(dead_code)]
    pub fn icon_32(&self, stems: &[&str]) -> Option<&RgbaSprite> {
        for &stem in stems {
            if let Some(sp) = self.icons_32.get(stem) {
                return Some(sp);
            }
        }
        None
    }

    /// Resolves a crisp 16x16 Control Panel applet icon by stem, falling back to 32px
    /// only when no `-16.png` exists.
    pub fn cpl_icon_16(&self, stems: &[&str]) -> Option<&RgbaSprite> {
        for &stem in stems {
            if let Some(sp) = self.cpl_icons_16.get(stem) {
                return Some(sp);
            }
        }
        for &stem in stems {
            if let Some(sp) = self.cpl_icons.get(stem) {
                return Some(sp);
            }
        }
        None
    }

    /// Resolves a 48x48 Control Panel category/large icon by stem, falling back to 32px
    /// only when no `-48.png` exists.
    #[allow(dead_code)]
    pub fn cpl_icon_48(&self, stems: &[&str]) -> Option<&RgbaSprite> {
        for &stem in stems {
            if let Some(sp) = self.cpl_icons_48.get(stem) {
                return Some(sp);
            }
        }
        for &stem in stems {
            if let Some(sp) = self.cpl_icons.get(stem) {
                return Some(sp);
            }
        }
        None
    }

    pub fn load_wallpaper_file(filename: &str) -> Option<RgbaSprite> {
        let public_dir = find_public_dir()?;
        let path = public_dir
            .join("icons")
            .join("windows-real")
            .join("wallpapers")
            .join(filename);
        RgbaSprite::load_file(&path)
    }

    fn load_uncached(edition: WindowsEdition) -> Self {
        let mut pack = Self::default();
        let slug = edition_slug(edition);
        let cache_dir = rsrc_cache_dir(edition);
        extract_pe_cache_if_present(&cache_dir, edition);

        let public_dir = find_public_dir();
        let real_root = public_dir.as_ref().map(|p| p.join("icons").join("windows-real"));
        let ed_dir = real_root.as_ref().map(|r| r.join(slug));
        let common_dir = real_root.as_ref().map(|r| r.join("common"));

        let load_from = |name: &str| -> Option<RgbaSprite> {
            let cached = cache_dir.join(name);
            if cached.is_file() {
                if let Some(s) = RgbaSprite::load_file(&cached) {
                    return Some(s);
                }
            }
            if let Some(ref d) = ed_dir {
                let p = d.join(name);
                if p.is_file() {
                    if let Some(s) = RgbaSprite::load_file(&p) {
                        return Some(s);
                    }
                }
            }
            None
        };

        let load_from_any = |names: &[&str]| -> Option<RgbaSprite> {
            for &name in names {
                if let Some(s) = load_from(name) {
                    return Some(s);
                }
            }
            None
        };

        let load_common = |name: &str| -> Option<RgbaSprite> {
            common_dir.as_ref().and_then(|d| RgbaSprite::load_file(&d.join(name)))
        };

        // Real Windows wallpaper and About Windows (winver) banner
        if let Some(ref r) = real_root {
            let wp_name = match edition {
                WindowsEdition::WinXp => Some("winxp-bliss.jpg"),
                WindowsEdition::WinVista | WindowsEdition::Win7 => Some("win7-img0.jpg"),
                WindowsEdition::Win8 | WindowsEdition::Win81 => Some("win81-img0.jpg"),
                WindowsEdition::Win10 => Some("win10-img0.jpg"),
                WindowsEdition::Win11 => Some("win11-img0.jpg"),
                _ => None,
            };
            if let Some(wp) = wp_name {
                pack.wallpaper = RgbaSprite::load_file(&r.join("wallpapers").join(wp));
            }
            let banner_name = match edition {
                WindowsEdition::WinVista | WindowsEdition::Win7 => Some("win7-about-banner.png"),
                WindowsEdition::Win8 | WindowsEdition::Win81 => Some("win81-about-banner.png"),
                WindowsEdition::Win10 => Some("win10-about-banner.png"),
                WindowsEdition::Win11 => Some("win11-about-banner.png"),
                _ => None,
            };
            if let Some(bn) = banner_name {
                pack.about_banner = RgbaSprite::load_file(&r.join("banners").join(bn));
            }
        }

        // Core desktop & app icons (extracted PE cache first, then public/icons/windows-real/<slug>/,
        // supporting both canonical and classic -32.png filenames; zero Tango/XFCE fallbacks).
        pack.icon_computer = load_from_any(&["computer.png", "computer-32.png"]);
        pack.icon_recycle_bin = load_from_any(&[
            "recycle-bin-empty.png",
            "recycle-bin-32.png",
            "recycle-bin-full.png",
            "recycle-bin-full-32.png",
        ]);
        pack.icon_cmd = load_from_any(&["cmd.png", "command-prompt-32.png", "ms-dos-32.png", "ms-dos.png"]);
        pack.icon_notepad = load_from_any(&["notepad.png", "notepad-32.png"]);
        pack.icon_wordpad = load_from_any(&["wordpad.png", "wordpad-32.png", "wordpad-16.png"]).or_else(|| {
            real_root.as_ref().and_then(|r| {
                RgbaSprite::load_file(&r.join("winxp").join("wordpad.png"))
                    .or_else(|| RgbaSprite::load_file(&r.join("win2k").join("wordpad-32.png")))
            })
        });
        pack.icon_charmap = load_from_any(&["charmap.png", "charmap-32.png", "charmap-16.png"]).or_else(|| {
            real_root.as_ref().and_then(|r| {
                RgbaSprite::load_file(&r.join("winxp").join("charmap.png"))
                    .or_else(|| RgbaSprite::load_file(&r.join("win2k").join("charmap-32.png")))
            })
        });
        pack.icon_regedit = load_from_any(&["regedit.png", "regedit-32.png", "regedit-16.png"]).or_else(|| {
            real_root.as_ref().and_then(|r| {
                RgbaSprite::load_file(&r.join("winxp").join("regedit.png"))
                    .or_else(|| RgbaSprite::load_file(&r.join("win2k").join("regedit-32.png")))
            })
        });
        pack.icon_explorer = load_from_any(&["explorer.png", "explorer-32.png", "folder.png", "folder-32.png"]);
        pack.icon_folder = load_from_any(&["folder.png", "folder-32.png"]);
        pack.icon_control_panel = load_from_any(&["control-panel.png", "control-panel-32.png"]);
        pack.icon_network = load_from_any(&["network.png", "network-32.png"]);
        pack.icon_calc = load_from_any(&["calc.png", "calc-32.png"]).or_else(|| {
            real_root.as_ref().and_then(|r| RgbaSprite::load_file(&r.join("winxp").join("calc.png")))
        });
        pack.icon_mspaint = load_from_any(&["mspaint.png", "paint-32.png"]).or_else(|| {
            real_root.as_ref().and_then(|r| RgbaSprite::load_file(&r.join("winxp").join("mspaint.png")))
        });
        pack.icon_taskmgr = load_from_any(&["taskmgr.png", "taskmgr-32.png", "taskmgr-16.png"])
            .or_else(|| {
                real_root.as_ref().and_then(|r| {
                    let order: &[&str] = match edition {
                        WindowsEdition::Win11 => &["win11", "win10", "win7", "winxp"],
                        WindowsEdition::Win10 => &["win10", "win11", "win7", "winxp"],
                        WindowsEdition::Win8 | WindowsEdition::Win81 => &["win81", "win7", "win10"],
                        WindowsEdition::Win7 | WindowsEdition::WinVista => &["win7", "winxp", "win10"],
                        WindowsEdition::WinXp => &["winxp", "win7", "win2k"],
                        _ => &["win2k", "win98", "win95", "winxp"],
                    };
                    for dir in order {
                        for name in ["taskmgr.png", "taskmgr-32.png", "taskmgr-16.png"] {
                            let p = r.join(dir).join(name);
                            if let Some(s) = RgbaSprite::load_file(&p) {
                                return Some(s);
                            }
                        }
                    }
                    None
                })
            })
            .or_else(|| pack.icon_control_panel.clone());
        pack.icon_browser = load_from_any(&["browser.png", "iexplore-32.png"])
            .or_else(|| {
                real_root.as_ref().and_then(|r| {
                    let order: &[&str] = match edition {
                        WindowsEdition::Win10 | WindowsEdition::Win11 => &["win11", "win7"],
                        _ => &["win7", "win11"],
                    };
                    for dir in order {
                        let p = r.join(dir).join("browser.png");
                        if let Some(s) = RgbaSprite::load_file(&p) {
                            return Some(s);
                        }
                    }
                    None
                })
            })
            .or_else(|| pack.icon_network.clone());
        pack.icon_mail = real_root.as_ref().and_then(|r| {
            let candidates: &[&str] = match edition {
                WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11 => &[
                    "apps/vapp-windows-mail-32.png",
                    "apps/vapp-outlook-express-32.png",
                    "apps/vapp-outlook-express.png",
                ],
                _ => &[
                    "apps/vapp-outlook-express-32.png",
                    "apps/vapp-outlook-express.png",
                    "cpl/win95/mail-32.png",
                ],
            };
            for rel in candidates {
                let p = r.join(rel);
                if let Some(s) = RgbaSprite::load_file(&p) {
                    return Some(s);
                }
            }
            None
        });
        if let Some(ref r) = real_root {
            let mail_16_candidates: &[&str] = match edition {
                WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11 => &[
                    "apps/vapp-windows-mail-16.png",
                    "apps/vapp-outlook-express-16.png",
                ],
                _ => &[
                    "apps/vapp-outlook-express-16.png",
                    "cpl/win95/mail-16.png",
                ],
            };
            for rel in mail_16_candidates {
                let p = r.join(rel);
                if let Some(sp) = RgbaSprite::load_file(&p) {
                    pack.icons_16.entry("outlook-express".to_string()).or_insert_with(|| sp.clone());
                    pack.icons_16.entry("msimn".to_string()).or_insert_with(|| sp.clone());
                    pack.icons_16.entry("mail".to_string()).or_insert(sp);
                    break;
                }
            }
        }
        pack.icon_settings = load_common("settings.png").or_else(|| pack.icon_control_panel.clone());
        pack.icon_logoff = load_from_any(&["logoff.png"]);
        pack.icon_shutdown = load_from_any(&["shutdown.png", "shut-down-32.png"]);
        pack.icon_start_flag = load_from_any(&["start-flag.png"]);

        // Drives & user folder icons: prefer high-res (48x48 / 32x32) PE-extracted icons first,
        // falling back to adjacent edition PE caches when this edition's PE dir lacks
        // `imageres.dll(.mun)` / `shell32.dll(.mun)`, and only using 16x16 PNGs as last resort.
        let fallback_pe_editions: &[WindowsEdition] = match edition {
            WindowsEdition::Win11 => &[WindowsEdition::Win10, WindowsEdition::Win7],
            WindowsEdition::Win10 => &[WindowsEdition::Win7],
            WindowsEdition::Win8 | WindowsEdition::Win81 => &[WindowsEdition::Win7],
            _ => &[],
        };
        let load_drive_icon = |hires_names: &[&str], lowres_fallback: Option<&str>| -> Option<RgbaSprite> {
            if let Some(s) = load_from_any(hires_names) {
                return Some(s);
            }
            for &fb_ed in fallback_pe_editions {
                let fb_cache = rsrc_cache_dir(fb_ed);
                extract_pe_cache_if_present(&fb_cache, fb_ed);
                for &name in hires_names {
                    let p = fb_cache.join(name);
                    if p.is_file() {
                        if let Some(s) = RgbaSprite::load_file(&p) {
                            return Some(s);
                        }
                    }
                }
            }
            lowres_fallback.and_then(load_from)
        };

        pack.icon_hard_disk = load_drive_icon(
            &["hard-disk.png", "hard-disk-48.png", "hard-disk-32.png"],
            Some("hard-disk-16.png"),
        )
        .or_else(|| pack.icon_computer.clone());
        pack.icon_system_drive = load_from_any(&["system-drive.png", "system-drive-48.png", "system-drive-32.png"])
            .or_else(|| {
                if matches!(edition, WindowsEdition::Win8 | WindowsEdition::Win81) {
                    load_drive_icon(&["system-drive.png"], None)
                } else {
                    None
                }
            })
            .or_else(|| pack.icon_hard_disk.clone())
            .or_else(|| load_from("system-drive-16.png"));
        pack.icon_cd_drive = load_drive_icon(
            &["cd-drive.png", "cd-drive-48.png", "cd-drive-32.png"],
            Some("cd-drive-16.png"),
        )
        .or_else(|| pack.icon_hard_disk.clone());
        pack.icon_floppy = load_drive_icon(
            &["floppy.png", "floppy-48.png", "floppy-32.png"],
            Some("floppy-16.png"),
        )
        .or_else(|| pack.icon_hard_disk.clone());
        pack.icon_user_folder = load_from_any(&["user-folder.png", "my-documents-32.png"])
            .or_else(|| pack.icon_folder.clone());

        // Authentic shell, Start Menu, and Explorer sidebar icons extracted from shell32.dll /
        // imageres.dll, with classic public/icons/windows-real/<slug>/ fallbacks for 95/98/ME/NT4/2000.
        pack.icon_run = load_drive_icon(&["run.png", "run-32.png"], Some("run-16.png"));
        pack.icon_help = load_drive_icon(&["help.png", "help-32.png"], Some("help-16.png"));
        pack.icon_favorites = load_drive_icon(&["favorites.png", "favorites-32.png"], None);
        pack.icon_libraries = load_drive_icon(&["libraries.png", "libraries-32.png"], None);
        pack.icon_documents = load_drive_icon(
            &["documents.png", "my-documents-32.png", "documents-menu-32.png", "document-32.png"],
            Some("documents-menu-16.png"),
        );
        pack.icon_pictures = load_drive_icon(&["pictures.png", "pictures-32.png"], None);
        pack.icon_music = load_drive_icon(&["music.png", "music-32.png"], None);
        pack.icon_videos = load_drive_icon(&["videos.png", "videos-32.png"], None);
        pack.icon_downloads = load_drive_icon(&["downloads.png", "downloads-32.png"], None);
        pack.icon_desktop_folder = load_drive_icon(
            &["desktop-folder.png", "desktop-32.png"],
            Some("desktop-16.png"),
        );
        pack.icon_homegroup = load_drive_icon(&["homegroup.png"], None);

        // Win 3.1 Program Manager icons
        pack.icon_file_manager = load_from_any(&["file-manager.png"]).or_else(|| pack.icon_explorer.clone());
        pack.icon_printer = load_from_any(&["printer.png", "printer-32.png"]);
        pack.icon_clipboard = load_from_any(&["clipboard.png", "clipboard-32.png"]);
        pack.icon_msdos = load_from_any(&["ms-dos.png", "ms-dos-32.png"]).or_else(|| pack.icon_cmd.clone());
        pack.icon_setup = load_from_any(&["setup.png"]);
        pack.icon_pifedit = load_from_any(&["pifedit.png"]);
        pack.icon_progman_group = load_from_any(&["progman-group.png", "program-group-32.png"])
            .or_else(|| pack.icon_folder.clone());
        pack.icon_progman = load_from_any(&["progman.png", "progman-32.png"])
            .or_else(|| pack.icon_computer.clone());

        // Control Panel category / applet icons with edition-appropriate fallback order:
        // Win10 falls back to Win11 and Win7 before WinXP so modern applets (network-and-sharing-center,
        // ease-of-access-center) never downgrade to WinXP icons.
        let cpl_fallback_slugs: &[&str] = match edition {
            WindowsEdition::Win10 => &[slug, "win11", "win7", "winxp"],
            WindowsEdition::Win11 => &[slug, "win10", "win7", "winxp"],
            WindowsEdition::Win8 | WindowsEdition::Win81 => &[slug, "win7", "win10", "winxp"],
            WindowsEdition::WinVista | WindowsEdition::Win7 => &[slug, "winxp"],
            _ => &[slug, "winxp"],
        };
        let cpl_dirs: Vec<PathBuf> = real_root
            .as_ref()
            .map(|r| {
                let mut dirs = Vec::new();
                for &s in cpl_fallback_slugs {
                    let d = r.join("cpl").join(s);
                    if !dirs.contains(&d) {
                        dirs.push(d);
                    }
                }
                dirs
            })
            .unwrap_or_default();
        let load_cpl = |names: &[&str]| -> Option<RgbaSprite> {
            for dir in &cpl_dirs {
                for name in names {
                    let p = dir.join(name);
                    if p.is_file() {
                        if let Some(s) = RgbaSprite::load_file(&p) {
                            return Some(s);
                        }
                    }
                }
            }
            None
        };
        pack.cpl_system = load_cpl(&[
            "category-system-security-48.png",
            "category-system-security-32.png",
            "system-32.png",
        ])
        .or_else(|| pack.icon_computer.clone());
        pack.cpl_network = load_cpl(&[
            "category-network-internet-48.png",
            "category-network-internet-32.png",
            "network-and-sharing-center-32.png",
            "network-and-dial-up-connections-32.png",
            "network-connections-32.png",
        ])
        .or_else(|| pack.icon_network.clone());
        pack.cpl_hardware = load_cpl(&[
            "category-printers-hardware-48.png",
            "category-printers-hardware-32.png",
            "devices-and-printers-32.png",
            "device-manager-32.png",
            "add-remove-hardware-32.png",
            "sounds-and-multimedia-32.png",
        ])
        .or_else(|| pack.icon_control_panel.clone());
        pack.cpl_programs = load_cpl(&[
            "category-programs-48.png",
            "category-programs-32.png",
            "programs-and-features-32.png",
            "add-remove-programs-32.png",
            "add-or-remove-programs-32.png",
        ])
        .or_else(|| load_from("add-remove-programs-32.png"))
        .or_else(|| pack.icon_explorer.clone());
        pack.cpl_users = load_cpl(&[
            "category-user-accounts-48.png",
            "category-user-accounts-32.png",
            "user-accounts-32.png",
            "users-and-passwords-32.png",
        ])
        .or_else(|| pack.icon_user_folder.clone());
        pack.cpl_appearance = load_cpl(&[
            "category-appearance-48.png",
            "category-appearance-32.png",
            "personalization-32.png",
            "display-32.png",
        ])
        .or_else(|| load_from("display-32.png"))
        .or_else(|| pack.icon_mspaint.clone());
        pack.cpl_clock = load_cpl(&[
            "category-clock-region-48.png",
            "category-clock-region-32.png",
            "date-and-time-32.png",
            "date-time-32.png",
            "region-32.png",
            "regional-options-32.png",
        ])
        .or_else(|| load_from("date-time-32.png"))
        .or_else(|| pack.icon_control_panel.clone());
        pack.cpl_ease = load_cpl(&[
            "category-accessibility-48.png",
            "category-accessibility-32.png",
            "ease-of-access-center-32.png",
            "accessibility-options-32.png",
        ])
        .or_else(|| pack.icon_settings.clone());
        pack.cpl_sounds = load_cpl(&[
            "category-sounds-48.png",
            "category-sounds-32.png",
            "sounds-and-audio-devices-32.png",
            "sounds-and-multimedia-32.png",
            "sound-32.png",
            "sounds-32.png",
        ]);

        // Populate all per-edition 16px and 32px icons (`*-16.png`, `*-32.png`, and un-suffixed `*.png`).
        if let Some(ref d) = ed_dir {
            if let Ok(entries) = fs::read_dir(d) {
                for ent in entries.flatten() {
                    let path = ent.path();
                    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if let Some(stem) = name.strip_suffix("-16.png") {
                        if !pack.icons_16.contains_key(stem) {
                            if let Some(sp) = RgbaSprite::load_file(&path) {
                                pack.icons_16.insert(stem.to_string(), sp);
                            }
                        }
                    } else if let Some(stem) = name.strip_suffix("-32.png") {
                        if !pack.icons_32.contains_key(stem) {
                            if let Some(sp) = RgbaSprite::load_file(&path) {
                                pack.icons_32.insert(stem.to_string(), sp);
                            }
                        }
                    } else if let Some(stem) = name.strip_suffix(".png") {
                        if !pack.icons_32.contains_key(stem) {
                            if let Some(sp) = RgbaSprite::load_file(&path) {
                                pack.icons_32.insert(stem.to_string(), sp);
                            }
                        }
                    }
                }
            }
        }

        // Populate all Control Panel applet icons (`*-16.png`, `*-32.png`, `*-48.png`) in edition-priority order.
        // Apply Win2k filename aliases right after loading the edition's own directory so
        // Win2k uses its authentic win2k icons rather than falling back to WinXP.
        const WIN2K_CPL_ALIASES: &[(&str, &str)] = &[
            ("add-remove-programs", "add-or-remove-programs"),
            ("add-remove-hardware", "add-hardware"),
            ("date-time", "date-and-time"),
            ("network-and-dial-up-connections", "network-connections"),
            ("regional-options", "regional-and-language-options"),
            ("sounds-and-multimedia", "sounds-and-audio-devices"),
            ("users-and-passwords", "user-accounts"),
        ];
        for (idx, dir) in cpl_dirs.iter().enumerate() {
            if let Ok(entries) = fs::read_dir(dir) {
                for ent in entries.flatten() {
                    let path = ent.path();
                    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if let Some(stem) = name.strip_suffix("-16.png") {
                        if !pack.cpl_icons_16.contains_key(stem) {
                            if let Some(sp) = RgbaSprite::load_file(&path) {
                                pack.cpl_icons_16.insert(stem.to_string(), sp);
                            }
                        }
                    } else if let Some(stem) = name.strip_suffix("-32.png") {
                        if !pack.cpl_icons.contains_key(stem) {
                            if let Some(sp) = RgbaSprite::load_file(&path) {
                                pack.cpl_icons.insert(stem.to_string(), sp);
                            }
                        }
                    } else if let Some(stem) = name.strip_suffix("-48.png") {
                        if !pack.cpl_icons_48.contains_key(stem) {
                            if let Some(sp) = RgbaSprite::load_file(&path) {
                                pack.cpl_icons_48.insert(stem.to_string(), sp);
                            }
                        }
                    }
                }
            }
            if idx == 0 {
                for &(src_stem, dst_stem) in WIN2K_CPL_ALIASES {
                    if !pack.cpl_icons_16.contains_key(dst_stem) {
                        if let Some(sp) = pack.cpl_icons_16.get(src_stem).cloned() {
                            pack.cpl_icons_16.insert(dst_stem.to_string(), sp);
                        }
                    }
                    if !pack.cpl_icons.contains_key(dst_stem) {
                        if let Some(sp) = pack.cpl_icons.get(src_stem).cloned() {
                            pack.cpl_icons.insert(dst_stem.to_string(), sp);
                        }
                    }
                    if !pack.cpl_icons_48.contains_key(dst_stem) {
                        if let Some(sp) = pack.cpl_icons_48.get(src_stem).cloned() {
                            pack.cpl_icons_48.insert(dst_stem.to_string(), sp);
                        }
                    }
                }
            }
        }
        if !pack.cpl_icons.contains_key("user-accounts") {
            if let Some(sp) = pack.cpl_icons.get("category-user-accounts").cloned() {
                pack.cpl_icons.insert("user-accounts".to_string(), sp);
            }
        }
        if !pack.cpl_icons_16.contains_key("user-accounts") {
            if let Some(sp) = pack.cpl_icons_16.get("category-user-accounts").cloned() {
                pack.cpl_icons_16.insert("user-accounts".to_string(), sp);
            }
        }

        // Real Windows tray icons (never Tango/XFCE fallbacks)
        pack.tray_volume = load_from_any(&["volume-tray.png", "volume-32.png", "volume-16.png"]);
        if pack.cpl_sounds.is_none() {
            pack.cpl_sounds = pack.tray_volume.clone();
        }
        pack.tray_wifi = load_from_any(&["wifi-tray.png"]).or_else(|| pack.icon_network.clone());
        pack.icon_ethernet_tray = load_drive_icon(&["ethernet-tray.png"], None);
        pack.tray_security = None;
        pack.tray_chevron_light = load_common("tray-chevron-light.png");
        pack.tray_chevron_dark = load_common("tray-chevron-dark.png");
        pack.icon_search = load_drive_icon(&["search.png", "search-32.png"], Some("search-16.png"))
            .or_else(|| load_common("search.png"));
        pack.icon_task_view = load_common("task-view.png");
        pack.icon_powershell = load_common("powershell.png").or_else(|| pack.icon_cmd.clone());
        let load_public = |rel: &str| -> Option<RgbaSprite> {
            public_dir.as_ref().and_then(|p| RgbaSprite::load_file(&p.join(rel)))
        };
        pack.icon_vscode = load_public("electron-apps/vscode/icon.png");
        pack.icon_claude = load_public("electron-apps/claude/icon.png");
        pack.icon_cursor = load_public("electron-apps/cursor/icon.png");
        pack.icon_opencode = load_public("electron-apps/opencode/icon.png");
        pack.icon_antigravity = load_public("electron-apps/antigravity/icon.png");
        pack.icon_vesktop = load_public("electron-apps/vesktop/icon.png");
        pack.icon_prism_launcher = load_public("icons/minecraft-1.12.2.png");

        // Prebaked Lanczos icon thumbnails indexed by public/icons/windows-real/thumbnails/manifest.json
        if let Some(ref r) = real_root {
            let thumb_prefix = format!("{slug}/");
            for rel_path in load_thumbnail_manifest_paths(r) {
                let Some(sub) = rel_path.strip_prefix("thumbnails/") else {
                    continue;
                };
                let matches_scope = sub.starts_with(&thumb_prefix)
                    || sub.starts_with("common/")
                    || sub.starts_with("cpl/");
                if !matches_scope {
                    continue;
                }
                let file_name = sub.rsplit('/').next().unwrap_or(sub);
                if let Some(stem) = file_name.strip_suffix("-16.png") {
                    if !pack.thumb_icons_16.contains_key(stem) {
                        if let Some(sp) = RgbaSprite::load_file(&r.join(rel_path)) {
                            pack.thumb_icons_16.insert(stem.to_string(), sp);
                        }
                    }
                } else if let Some(stem) = file_name.strip_suffix("-32.png") {
                    if !pack.thumb_icons_32.contains_key(stem) {
                        if let Some(sp) = RgbaSprite::load_file(&r.join(rel_path)) {
                            pack.thumb_icons_32.insert(stem.to_string(), sp);
                        }
                    }
                }
            }
        }

        // Real per-version Windows arrow cursor from public/vibedos-boot/cursors-<era>/
        // with authentic era drop shadow (Windows 2000+ SPI_SETCURSORSHADOW) when not baked in.
        let cursor_era = match edition {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4 => "nt4",
            WindowsEdition::Win2000 => "win2k",
            WindowsEdition::WinXp => "xp",
            WindowsEdition::WinVista | WindowsEdition::Win7 => "win7",
            WindowsEdition::Win8 | WindowsEdition::Win81 => "win81",
            WindowsEdition::Win10 => "win10",
            WindowsEdition::Win11 => "win11",
        };
        if let Some(decoded) = crate::win_cursors::load_cursor_rgba(cursor_era, "arrow") {
            let shadowed = crate::win_cursors::apply_era_cursor_shadow(cursor_era, &decoded);
            pack.cursor_arrow = RgbaSprite::new(shadowed.width, shadowed.height, shadowed.rgba);
        }
        if pack.cursor_arrow.is_none() {
            if let Some(ref pub_dir) = public_dir {
                let boot_dir = pub_dir.join("vibedos-boot");
                let (cursor_dir, names): (&str, &[&str]) = match edition {
                    WindowsEdition::Win31
                    | WindowsEdition::Win95
                    | WindowsEdition::Win98
                    | WindowsEdition::WinMe
                    | WindowsEdition::WinNt4 => ("cursors-nt4", &["arrow.png"]),
                    WindowsEdition::Win2000 => ("cursors-win2k", &["arrow.png"]),
                    WindowsEdition::WinXp => ("cursors-xp", &["arrow.png"]),
                    WindowsEdition::WinVista | WindowsEdition::Win7 => {
                        ("cursors-win7", &["aero_arrow.png", "arrow.png"])
                    }
                    WindowsEdition::Win8 | WindowsEdition::Win81 => {
                        ("cursors-win81", &["aero_arrow.png", "arrow.png"])
                    }
                    WindowsEdition::Win10 => ("cursors-win10", &["aero_arrow.png", "arrow.png"]),
                    WindowsEdition::Win11 => ("cursors-win11", &["aero_arrow.png", "arrow.png"]),
                };
                let dir = boot_dir.join(cursor_dir);
                for &name in names {
                    let p = dir.join(name);
                    if p.is_file() {
                        if let Some(sp) = RgbaSprite::load_file(&p) {
                            let dec = crate::win_cursors::DecodedCursor {
                                width: sp.width,
                                height: sp.height,
                                hot_x: 0,
                                hot_y: 0,
                                rgba: sp.pixels,
                            };
                            let shadowed = crate::win_cursors::apply_era_cursor_shadow(cursor_era, &dec);
                            pack.cursor_arrow =
                                RgbaSprite::new(shadowed.width, shadowed.height, shadowed.rgba);
                            break;
                        }
                    }
                }
            }
        }

        // Windows 7 Aero Glass real sprites: prefer direct PE/msstyles extraction from
        // `~/.cache/vibebox/rsrc/win7/`, falling back to pre-extracted `public/icons/windows-real/win7-aero/`.
        if matches!(edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
            let aero_real = load_win7_aero_sprites();
            pack.aero_start_orb_normal = aero_real.start_orb[0].clone();
            pack.aero_start_orb_hover = aero_real.start_orb[1].clone();
            pack.aero_start_orb_pressed = aero_real.start_orb[2].clone();
            pack.aero_cap_min = aero_real.cap_btn_left_active[0].clone();
            pack.aero_cap_min_hover = aero_real.cap_btn_left_active[1].clone();
            pack.aero_cap_min_pressed = aero_real.cap_btn_left_active[2].clone();
            pack.aero_cap_min_inactive = aero_real.cap_btn_left_inactive[0].clone();
            pack.aero_cap_max = aero_real.cap_btn_active[0].clone();
            pack.aero_cap_max_hover = aero_real.cap_btn_active[1].clone();
            pack.aero_cap_max_pressed = aero_real.cap_btn_active[2].clone();
            pack.aero_cap_max_inactive = aero_real.cap_btn_inactive[0].clone();
            pack.aero_cap_restore = aero_real.cap_btn_active[0].clone();
            pack.aero_cap_restore_hover = aero_real.cap_btn_active[1].clone();
            pack.aero_cap_restore_pressed = aero_real.cap_btn_active[2].clone();
            pack.aero_cap_restore_inactive = aero_real.cap_btn_inactive[0].clone();
            pack.aero_cap_close = aero_real.cap_close_active[0].clone();
            pack.aero_cap_close_hover = aero_real.cap_close_active[1].clone();
            pack.aero_cap_close_pressed = aero_real.cap_close_active[2].clone();
            pack.aero_cap_close_inactive = aero_real.cap_close_inactive[0].clone();
            pack.aero_reflection = aero_real.glass_reflection.clone();
            pack.win7_nav_strip = aero_real
                .explorer_nav_strip
                .clone()
                .or_else(|| load_from_any(&["explorer-nav-strip.png"]));
            if let Some(ref r) = real_root {
                let aero = r.join("win7-aero");
                if pack.aero_start_orb_normal.is_none() {
                    pack.aero_start_orb_normal = RgbaSprite::load_file(&aero.join("start-orb-normal.png"));
                }
                if pack.aero_start_orb_hover.is_none() {
                    pack.aero_start_orb_hover = RgbaSprite::load_file(&aero.join("start-orb-hover.png"));
                }
                if pack.aero_start_orb_pressed.is_none() {
                    pack.aero_start_orb_pressed = RgbaSprite::load_file(&aero.join("start-orb-pressed.png"));
                }
                if pack.aero_cap_min.is_none() {
                    pack.aero_cap_min = RgbaSprite::load_file(&aero.join("caption-min-normal.png"));
                }
                if pack.aero_cap_min_hover.is_none() {
                    pack.aero_cap_min_hover = RgbaSprite::load_file(&aero.join("caption-min-hover.png"));
                }
                if pack.aero_cap_min_pressed.is_none() {
                    pack.aero_cap_min_pressed = RgbaSprite::load_file(&aero.join("caption-min-pressed.png"));
                }
                if pack.aero_cap_min_inactive.is_none() {
                    pack.aero_cap_min_inactive = RgbaSprite::load_file(&aero.join("caption-min-inactive.png"));
                }
                if pack.aero_cap_max.is_none() {
                    pack.aero_cap_max = RgbaSprite::load_file(&aero.join("caption-max-normal.png"));
                }
                if pack.aero_cap_max_hover.is_none() {
                    pack.aero_cap_max_hover = RgbaSprite::load_file(&aero.join("caption-max-hover.png"));
                }
                if pack.aero_cap_max_pressed.is_none() {
                    pack.aero_cap_max_pressed = RgbaSprite::load_file(&aero.join("caption-max-pressed.png"));
                }
                if pack.aero_cap_max_inactive.is_none() {
                    pack.aero_cap_max_inactive = RgbaSprite::load_file(&aero.join("caption-max-inactive.png"));
                }
                if pack.aero_cap_restore.is_none() {
                    pack.aero_cap_restore = RgbaSprite::load_file(&aero.join("caption-restore-normal.png"));
                }
                if pack.aero_cap_restore_hover.is_none() {
                    pack.aero_cap_restore_hover = RgbaSprite::load_file(&aero.join("caption-restore-hover.png"));
                }
                if pack.aero_cap_restore_pressed.is_none() {
                    pack.aero_cap_restore_pressed = RgbaSprite::load_file(&aero.join("caption-restore-pressed.png"));
                }
                if pack.aero_cap_restore_inactive.is_none() {
                    pack.aero_cap_restore_inactive = RgbaSprite::load_file(&aero.join("caption-restore-inactive.png"));
                }
                if pack.aero_cap_close.is_none() {
                    pack.aero_cap_close = RgbaSprite::load_file(&aero.join("caption-close-normal.png"));
                }
                if pack.aero_cap_close_hover.is_none() {
                    pack.aero_cap_close_hover = RgbaSprite::load_file(&aero.join("caption-close-hover.png"));
                }
                if pack.aero_cap_close_pressed.is_none() {
                    pack.aero_cap_close_pressed = RgbaSprite::load_file(&aero.join("caption-close-pressed.png"));
                }
                if pack.aero_cap_close_inactive.is_none() {
                    pack.aero_cap_close_inactive = RgbaSprite::load_file(&aero.join("caption-close-inactive.png"));
                }
                if pack.aero_reflection.is_none() {
                    pack.aero_reflection = RgbaSprite::load_file(&aero.join("aero-reflection.png"));
                }
            }
        }

        // Windows XP Luna real luna.msstyles sprites (from ~/.cache/vibebox/rsrc/winxp/msstyles/
        // with fallback to public/icons/windows-real/msstyles/winxp/)
        if edition == WindowsEdition::WinXp {
            let ms_cache = cache_dir.join("msstyles");
            let ms_pub = real_root.as_ref().map(|r| r.join("msstyles").join("winxp"));
            let load_luna = |name: &str| -> Option<RgbaSprite> {
                RgbaSprite::load_file(&ms_cache.join(name))
                    .or_else(|| ms_pub.as_ref().and_then(|p| RgbaSprite::load_file(&p.join(name))))
            };
            pack.luna_caption_bar = load_luna("luna-caption-bar.png");
            pack.luna_cap_min = load_luna("luna-cap-min.png");
            pack.luna_cap_max = load_luna("luna-cap-max.png");
            pack.luna_cap_restore = load_luna("luna-cap-restore.png");
            pack.luna_cap_close = load_luna("luna-cap-close.png");
            pack.luna_start_btn = load_luna("luna-start-btn.png");
            pack.luna_taskbar_bg = load_luna("luna-taskbar-bg.png");
            pack.luna_taskbar_tray = load_luna("luna-taskbar-tray.png");
        }

        pack
    }

    /// Returns a prebaked Lanczos icon thumbnail (16x16 or 32x32) loaded from
    /// `public/icons/windows-real/thumbnails/manifest.json` when available for `stem`.
    pub fn icon_thumbnail(&self, stem: &str, target_px: u32) -> Option<&RgbaSprite> {
        if target_px <= 16 {
            self.thumb_icons_16.get(stem)
        } else if target_px <= 32 {
            self.thumb_icons_32.get(stem)
        } else {
            None
        }
    }
}

/// Parses `public/icons/windows-real/thumbnails/manifest.json` once and returns all
/// thumbnail paths relative to `public/icons/windows-real/` (e.g. `thumbnails/win7/calc-16.png`).
fn load_thumbnail_manifest_paths(real_root: &Path) -> &'static [String] {
    static MANIFEST_PATHS: OnceLock<Vec<String>> = OnceLock::new();
    MANIFEST_PATHS
        .get_or_init(|| {
            let manifest_path = real_root.join("thumbnails/manifest.json");
            let Ok(text) = fs::read_to_string(&manifest_path) else {
                return Vec::new();
            };
            const PREFIX: &str = "/icons/windows-real/";
            let mut out = Vec::new();
            let mut rest = text.as_str();
            while let Some(idx) = rest.find("\"path\"") {
                rest = &rest[idx + 6..];
                let Some(colon) = rest.find(':') else {
                    break;
                };
                rest = &rest[colon + 1..];
                let Some(q1) = rest.find('"') else {
                    break;
                };
                rest = &rest[q1 + 1..];
                let Some(q2) = rest.find('"') else {
                    break;
                };
                let url = &rest[..q2];
                if let Some(rel) = url.strip_prefix(PREFIX) {
                    if rel.starts_with("thumbnails/") {
                        out.push(rel.to_string());
                    }
                }
                rest = &rest[q2 + 1..];
            }
            out
        })
        .as_slice()
}

/// Verified Windows 7 Explorer and DWM resource IDs and layout metrics (96 DPI).
///
/// Verified via IDA Pro decompilation of `explorer.exe` (`CStartButton::GetSizeAndFont`,
/// `CStartButton::_GetCurrentThemeName`, `CStartButton::_CalcStartButtonPos`,
/// `CStartButton::_DrawButtonBackground`) and binary inspection of `aero.msstyles`.
#[allow(dead_code)]
pub mod win7_metrics {
    /// Bottom taskbar (< 54px tall, `L"StartBottom"`) Start Orb bitmap in `explorer.exe` (54x162 32bpp premul BGRA).
    pub const START_ORB_BOTTOM_96DPI: u32 = 6801;
    /// Vertical / tall taskbar (`L"StartMiddle"`) Start Orb bitmap in `explorer.exe` (54x162 32bpp premul BGRA).
    pub const START_ORB_MIDDLE_96DPI: u32 = 6805;
    /// Top taskbar (< 54px tall, `L"StartTop"`) Start Orb bitmap in `explorer.exe` (54x162 32bpp premul BGRA).
    pub const START_ORB_TOP_96DPI: u32 = 6809;
    /// Single Start Orb frame width and height at 96 DPI (3 states stacked vertically in 54x162).
    pub const START_ORB_SIZE: u32 = 54;
    /// Top and bottom transparent padding around the 40px taskbar button (`54 - 7 - 7 = 40`).
    pub const START_ORB_PAD_Y: u32 = 7;
    /// Y offset relative to `taskbar.top` for `StartBottom` at 96 DPI (`y = taskbar.top - 14`).
    pub const START_ORB_BOTTOM_Y_OFFSET: i32 = -14;
    /// `DWMWindow` PNG texture atlas (`STREAM` resource ID 971, 1357x780 straight-alpha RGBA).
    pub const AERO_DWM_ATLAS_STREAM: u32 = 971;
    /// `TaskBar2Composited::TaskBar` bottom glaze (`IMAGE` resource ID 845, 1x3 premul PNG).
    pub const AERO_TASKBAR_BOTTOM_IMG: u32 = 845;
    /// `TaskBand2` TaskItemButton 10-state strip (`IMAGE` resource ID 1014, 60x400 premul PNG).
    pub const AERO_TASKBAND_ITEM_IMG: u32 = 1014;
    /// `TaskBand2` grouped button 7-state strip (`IMAGE` resource ID 1015, 60x280 premul PNG).
    pub const AERO_TASKBAND_GROUP_IMG: u32 = 1015;
    /// `ShowDesktop::Button` 3-state strip (`IMAGE` resource ID 1107, 17x120 premul PNG).
    pub const AERO_SHOW_DESKTOP_IMG: u32 = 1107;
    /// `ExplorerFrame.dll` Back/Forward navigation strip (`BITMAP` 280, 280x29 straight BGRA).
    pub const EXPLORER_NAV_STRIP_BMP: u32 = 280;
    /// `ExplorerFrame.dll` Back/Forward pill states (`BITMAP` 577, 578, 579, 581, 54x27 straight BGRA).
    pub const EXPLORER_NAV_PILL_BMPS: [u32; 4] = [577, 578, 579, 581];
    /// Windows 11 `aero.msstyles` primary `DWMWindow` atlas (`STREAM` resource ID 1342, 601x800 PNG).
    pub const WIN11_DWM_ATLAS_STREAM: u32 = 1342;
}

/// Real Windows 7 Aero Glass sprites extracted directly from `explorer.exe`, `aero.msstyles`,
/// and `ExplorerFrame.dll` under `~/.cache/vibebox/rsrc/win7/`.
///
/// All sprites are normalized to straight-alpha RGBA8.
#[derive(Default, Clone, Debug)]
#[allow(dead_code)]
pub struct Win7AeroSprites {
    /// Start Orb for standard 40px bottom taskbar (`explorer.exe` `BITMAP 6801`, 54x54 each):
    /// `[0]` Normal, `[1]` Hot, `[2]` Pressed.
    pub start_orb: [Option<RgbaSprite>; 3],
    /// Full circular Start Orb (`explorer.exe` `BITMAP 6805`, 54x54 each): `[0]` Normal, `[1]` Hot, `[2]` Pressed.
    pub start_orb_middle: [Option<RgbaSprite>; 3],

    /// `DWMWindow` Part 3 (31x22): Active standard caption button (Min/Max/Restore) `[Normal, Hot, Pressed, Disabled]`.
    pub cap_btn_active: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 4 (31x22): Inactive standard caption button `[Normal, Hot, Pressed, Disabled]`.
    pub cap_btn_inactive: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 5 (31x22): Active left-edge caption button (rounded bottom-left) `[Normal, Hot, Pressed, Disabled]`.
    pub cap_btn_left_active: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 6 (31x22): Inactive left-edge caption button `[Normal, Hot, Pressed, Disabled]`.
    pub cap_btn_left_inactive: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 7 (51x22): Active red Close button `[Normal, Hot, Pressed, Disabled]`.
    pub cap_close_active: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 8 (51x22): Inactive Close button `[Normal, Hot, Pressed, Disabled]`.
    pub cap_close_inactive: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 9 (51x22): Active lone Close button (dialog) `[Normal, Hot, Pressed, Disabled]`.
    pub cap_lone_close_active: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 10 (50x22): Inactive lone Close button `[Normal, Hot, Pressed, Disabled]`.
    pub cap_lone_close_inactive: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 11 (66x40): Close button red hover glow halo.
    pub cap_close_glow: Option<RgbaSprite>,
    /// `DWMWindow` Part 16 (49x40): Min/Max button cyan hover glow halo.
    pub cap_btn_glow: Option<RgbaSprite>,

    /// `DWMWindow` Part 12 (13x14): Close `X` glyph `[Active, Hot, Pressed, Inactive]`.
    pub glyph_close: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 17 (10x14): Help `?` glyph `[Active, Hot, Pressed, Inactive]`.
    pub glyph_help: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 21 (16x14): Maximize box glyph `[Active, Hot, Pressed, Inactive]`.
    pub glyph_max: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 25 (14x14): Minimize `_` glyph `[Active, Hot, Pressed, Inactive]`.
    pub glyph_min: [Option<RgbaSprite>; 4],
    /// `DWMWindow` Part 29 (14x14): Restore double-box glyph `[Active, Hot, Pressed, Inactive]`.
    pub glyph_restore: [Option<RgbaSprite>; 4],

    /// `DWMWindow` Part 58 (21x27): Crisp rounded top glass frame `[Active, Inactive]`.
    pub frame_top: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 59 (21x11): Crisp rounded bottom glass frame `[Active, Inactive]`.
    pub frame_bottom: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 60 (11x3): Crisp left glass frame `[Active, Inactive]`.
    pub frame_left: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 61 (11x3): Crisp right glass frame `[Active, Inactive]`.
    pub frame_right: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 39 (21x27): Outer shadow + top glass frame `[Active, Inactive]`.
    pub frame_shadow_top: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 36 (21x11): Outer shadow + bottom glass frame `[Active, Inactive]`.
    pub frame_shadow_bottom: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 37 (11x3): Outer shadow + left glass frame `[Active, Inactive]`.
    pub frame_shadow_left: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 38 (11x3): Outer shadow + right glass frame `[Active, Inactive]`.
    pub frame_shadow_right: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 40 (802x604): Subtle Aero Glass diagonal reflection bitmap.
    pub glass_reflection: Option<RgbaSprite>,
    /// `DWMWindow` Part 34 (228x175): Aero Glass window specular sheen `[Active, Inactive]`.
    pub glass_sheen: [Option<RgbaSprite>; 2],
    /// `DWMWindow` Part 55 (52x40): White glow halo behind caption text.
    pub title_text_glow: Option<RgbaSprite>,

    /// `TaskBar2Composited::TaskBar` (`IMAGE 845`, 1x3): Bottom taskbar glass glaze.
    pub taskbar_bg_bottom: Option<RgbaSprite>,
    /// `TaskBand2` (`IMAGE 1014`, 10x 60x40): Taskbar item button states (Normal, Hover, Pressed, Active, etc.).
    pub taskbar_item: Vec<RgbaSprite>,
    /// `TaskBand2` (`IMAGE 1015`, 7x 60x40): Taskbar grouped item button states.
    pub taskbar_group: Vec<RgbaSprite>,
    /// `ShowDesktop::Button` (`IMAGE 1107`, 3x 17x40): `[Normal, Hot, Pressed]`.
    pub show_desktop: [Option<RgbaSprite>; 3],

    /// `ExplorerFrame.dll` (`BITMAP 280`, 280x29): Aero Back/Forward navigation strip.
    pub explorer_nav_strip: Option<RgbaSprite>,
    /// `ExplorerFrame.dll` (`BITMAP 577, 578, 579, 581`, 54x27): Back/Forward pill states.
    pub explorer_nav_pills: [Option<RgbaSprite>; 4],
}

fn crop_states<const N: usize>(atlas: &RgbaSprite, l: u32, t: u32, r: u32, b: u32) -> [Option<RgbaSprite>; N] {
    let mut out: [Option<RgbaSprite>; N] = std::array::from_fn(|_| None);
    let Some(w) = r.checked_sub(l) else { return out; };
    let Some(h) = b.checked_sub(t) else { return out; };
    let Some(strip) = atlas.crop(l, t, w, h) else { return out; };
    let frames = strip.split_vertical(N as u32);
    for (slot, frame) in out.iter_mut().zip(frames.into_iter()) {
        *slot = Some(frame);
    }
    out
}

fn extract_premul_orb_states(table: &PeResourceTable<'_>, res_id: u32) -> [Option<RgbaSprite>; 3] {
    let mut out: [Option<RgbaSprite>; 3] = [None, None, None];
    let Some(mut full) = table.extract_bitmap(&ResourceKey::Id(res_id)) else {
        return out;
    };
    full.unpremultiply_alpha();
    let frames = full.split_vertical(3);
    for (slot, frame) in out.iter_mut().zip(frames.into_iter()) {
        *slot = Some(frame);
    }
    out
}

fn extract_premul_image(table: &PeResourceTable<'_>, img_id: u32) -> Option<RgbaSprite> {
    let mut sp = table.extract_image_resource("IMAGE", &ResourceKey::Id(img_id))?;
    sp.unpremultiply_alpha();
    Some(sp)
}

/// Extracts `Win7AeroSprites` directly from `rsrc_win7_dir` (normally `~/.cache/vibebox/rsrc/win7/`).
pub fn load_win7_aero_sprites_from_dir(rsrc_win7_dir: &Path) -> Win7AeroSprites {
    let mut s = Win7AeroSprites::default();

    // 1. Start Orb from explorer.exe (BITMAP 6801 for 40px bottom taskbar, BITMAP 6805 for middle/side)
    let explorer_path = rsrc_win7_dir.join("pe").join("explorer.exe");
    if let Ok(bytes) = fs::read(&explorer_path) {
        if let Ok(table) = PeResourceTable::parse(&bytes) {
            s.start_orb = extract_premul_orb_states(&table, win7_metrics::START_ORB_BOTTOM_96DPI);
            s.start_orb_middle = extract_premul_orb_states(&table, win7_metrics::START_ORB_MIDDLE_96DPI);
        }
    }

    // 2. DWMWindow atlas (STREAM 971) and taskbar/ShowDesktop PNGs (IMAGE) from aero.msstyles
    let msstyles_path = rsrc_win7_dir.join("msstyles").join("aero.msstyles");
    if let Ok(bytes) = fs::read(&msstyles_path) {
        if let Ok(table) = PeResourceTable::parse(&bytes) {
            if let Some(atlas) = table.extract_image_resource(
                "STREAM",
                &ResourceKey::Id(win7_metrics::AERO_DWM_ATLAS_STREAM),
            ) {
                // Caption button frames (4 states stacked vertically: Normal, Hot, Pressed, Disabled)
                s.cap_btn_active = crop_states(&atlas, 83, 352, 114, 440);
                s.cap_btn_inactive = crop_states(&atlas, 83, 176, 114, 264);
                s.cap_btn_left_active = crop_states(&atlas, 83, 88, 114, 176);
                s.cap_btn_left_inactive = crop_states(&atlas, 83, 264, 114, 352);
                s.cap_close_active = crop_states(&atlas, 83, 568, 134, 656);
                s.cap_close_inactive = crop_states(&atlas, 134, 0, 185, 88);
                s.cap_lone_close_active = crop_states(&atlas, 83, 656, 134, 744);
                s.cap_lone_close_inactive = crop_states(&atlas, 83, 480, 133, 568);
                s.cap_close_glow = atlas.crop(261, 0, 327 - 261, 40);
                s.cap_btn_glow = atlas.crop(83, 440, 132 - 83, 480 - 440);

                // Caption button glyphs at 96 DPI (4 states: Active, Hot, Pressed, Inactive)
                s.glyph_close = crop_states(&atlas, 0, 484, 13, 540);
                s.glyph_help = crop_states(&atlas, 0, 296, 10, 352);
                s.glyph_max = crop_states(&atlas, 15, 60, 31, 116);
                s.glyph_min = crop_states(&atlas, 0, 596, 14, 652);
                s.glyph_restore = crop_states(&atlas, 0, 540, 14, 596);

                // Window frames (2 states: Active, Inactive)
                s.frame_top = crop_states(&atlas, 36, 162, 57, 216);
                s.frame_bottom = crop_states(&atlas, 15, 654, 36, 676);
                s.frame_left = crop_states(&atlas, 0, 358, 11, 364);
                s.frame_right = crop_states(&atlas, 0, 352, 11, 358);
                s.frame_shadow_top = crop_states(&atlas, 36, 54, 57, 108);
                s.frame_shadow_bottom = crop_states(&atlas, 15, 698, 36, 720);
                s.frame_shadow_left = crop_states(&atlas, 0, 364, 11, 370);
                s.frame_shadow_right = crop_states(&atlas, 0, 370, 11, 376);

                // Aero Glass reflection, specular sheen, and title text glow
                s.glass_reflection = atlas.crop(555, 0, 1357 - 555, 604);
                s.glass_sheen = crop_states(&atlas, 327, 0, 555, 350);
                s.title_text_glow = atlas.crop(134, 88, 186 - 134, 128 - 88);
            }

            // Taskbar and Show Desktop sprites from aero.msstyles IMAGE PNGs
            s.taskbar_bg_bottom = extract_premul_image(&table, win7_metrics::AERO_TASKBAR_BOTTOM_IMG);
            if let Some(strip) = extract_premul_image(&table, win7_metrics::AERO_TASKBAND_ITEM_IMG) {
                s.taskbar_item = strip.split_vertical(10);
            }
            if let Some(strip) = extract_premul_image(&table, win7_metrics::AERO_TASKBAND_GROUP_IMG) {
                s.taskbar_group = strip.split_vertical(7);
            }
            if let Some(strip) = extract_premul_image(&table, win7_metrics::AERO_SHOW_DESKTOP_IMG) {
                let frames = strip.split_vertical(3);
                for (slot, frame) in s.show_desktop.iter_mut().zip(frames.into_iter()) {
                    *slot = Some(frame);
                }
            }
        }
    }

    // 3. Explorer navigation pills from ExplorerFrame.dll (straight-alpha 32bpp DIBs)
    let ef_path = rsrc_win7_dir.join("pe").join("ExplorerFrame.dll");
    if let Ok(bytes) = fs::read(&ef_path) {
        if let Ok(table) = PeResourceTable::parse(&bytes) {
            s.explorer_nav_strip = table.extract_bitmap(&ResourceKey::Id(win7_metrics::EXPLORER_NAV_STRIP_BMP));
            for (idx, &bmp_id) in win7_metrics::EXPLORER_NAV_PILL_BMPS.iter().enumerate() {
                s.explorer_nav_pills[idx] = table.extract_bitmap(&ResourceKey::Id(bmp_id));
            }
        }
    }

    s
}

static WIN7_AERO_CACHE: OnceLock<Arc<Win7AeroSprites>> = OnceLock::new();

/// Loads and caches `Win7AeroSprites` from `~/.cache/vibebox/rsrc/win7/`.
pub fn load_win7_aero_sprites() -> Arc<Win7AeroSprites> {
    Arc::clone(WIN7_AERO_CACHE.get_or_init(|| {
        let dir = rsrc_cache_dir(WindowsEdition::Win7);
        Arc::new(load_win7_aero_sprites_from_dir(&dir))
    }))
}

static WIN11_DWM_ATLAS_CACHE: OnceLock<Option<Arc<RgbaSprite>>> = OnceLock::new();

/// Loads and caches the Windows 11 `aero.msstyles` primary `DWMWindow` PNG atlas (`STREAM 1342`, 601x800)
/// when `~/.cache/vibebox/rsrc/win11/msstyles/aero.msstyles` is present.
#[allow(dead_code)]
pub fn load_win11_dwm_atlas() -> Option<Arc<RgbaSprite>> {
    WIN11_DWM_ATLAS_CACHE
        .get_or_init(|| {
            let path = rsrc_cache_dir(WindowsEdition::Win11)
                .join("msstyles")
                .join("aero.msstyles");
            let bytes = fs::read(&path).ok()?;
            let table = PeResourceTable::parse(&bytes).ok()?;
            let atlas = table.extract_image_resource(
                "STREAM",
                &ResourceKey::Id(win7_metrics::WIN11_DWM_ATLAS_STREAM),
            )?;
            Some(Arc::new(atlas))
        })
        .as_ref()
        .map(Arc::clone)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Constructs a valid minimal PE32 or PE32+ image in memory with a single `.rsrc` section.
    fn build_minimal_pe(is_pe64: bool, rsrc_section: &[u8]) -> Vec<u8> {
        let mut pe = vec![0u8; 0x200];
        pe[0] = b'M';
        pe[1] = b'Z';
        let pe_off: usize = 0x80;
        pe[0x3C..0x40].copy_from_slice(&(pe_off as u32).to_le_bytes());
        pe[pe_off..pe_off + 4].copy_from_slice(b"PE\0\0");
        // COFF header
        let machine: u16 = if is_pe64 { 0x8664 } else { 0x014C };
        pe[pe_off + 4..pe_off + 6].copy_from_slice(&machine.to_le_bytes());
        pe[pe_off + 6..pe_off + 8].copy_from_slice(&1u16.to_le_bytes()); // 1 section
        let opt_size: u16 = if is_pe64 { 0xF0 } else { 0xE0 };
        pe[pe_off + 20..pe_off + 22].copy_from_slice(&opt_size.to_le_bytes());
        let opt_off = pe_off + 24;
        let magic: u16 = if is_pe64 { 0x020B } else { 0x010B };
        pe[opt_off..opt_off + 2].copy_from_slice(&magic.to_le_bytes());
        let dd_off = opt_off + if is_pe64 { 112 } else { 96 };
        // Resource directory (entry 2): RVA = 0x1000, size = rsrc_section.len()
        pe[dd_off + 16..dd_off + 20].copy_from_slice(&0x1000u32.to_le_bytes());
        pe[dd_off + 20..dd_off + 24].copy_from_slice(&(rsrc_section.len() as u32).to_le_bytes());
        // Section table right after optional header
        let sec_off = opt_off + opt_size as usize;
        if pe.len() < sec_off + 40 {
            pe.resize(0x400, 0);
        }
        pe[sec_off..sec_off + 5].copy_from_slice(b".rsrc");
        let raw_ptr: u32 = 0x400;
        let rsrc_len = rsrc_section.len() as u32;
        pe[sec_off + 8..sec_off + 12].copy_from_slice(&rsrc_len.to_le_bytes()); // VirtualSize
        pe[sec_off + 12..sec_off + 16].copy_from_slice(&0x1000u32.to_le_bytes()); // VirtualAddress
        pe[sec_off + 16..sec_off + 20].copy_from_slice(&rsrc_len.to_le_bytes()); // SizeOfRawData
        pe[sec_off + 20..sec_off + 24].copy_from_slice(&raw_ptr.to_le_bytes()); // PointerToRawData
        pe.resize(raw_ptr as usize, 0);
        pe.extend_from_slice(rsrc_section);
        pe
    }

    /// Builds a 2x2 32-bit BGRA DIB (top-down if `is_icon` is false, or double-height for icon).
    fn make_2x2_dib(is_icon: bool) -> Vec<u8> {
        let mut dib = vec![0u8; 40];
        dib[0..4].copy_from_slice(&40u32.to_le_bytes()); // biSize
        dib[4..8].copy_from_slice(&2i32.to_le_bytes()); // width = 2
        let h = if is_icon { 4i32 } else { 2i32 };
        dib[8..12].copy_from_slice(&h.to_le_bytes()); // bottom-up height
        dib[12..14].copy_from_slice(&1u16.to_le_bytes()); // planes
        dib[14..16].copy_from_slice(&32u16.to_le_bytes()); // 32bpp
        // Row 0 (bottom row): blue, green (BGRA)
        dib.extend_from_slice(&[255, 0, 0, 255, 0, 255, 0, 255]);
        // Row 1 (top row): red, white (BGRA)
        dib.extend_from_slice(&[0, 0, 255, 255, 255, 255, 255, 255]);
        if is_icon {
            // 2 rows of 1bpp AND mask, each padded to 4 bytes
            dib.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
        }
        dib
    }

    fn push_dir(buf: &mut Vec<u8>, named: &[(u32, u32)], ids: &[(u32, u32)]) -> usize {
        let off = buf.len();
        buf.extend_from_slice(&[0u8; 12]);
        buf.extend_from_slice(&(named.len() as u16).to_le_bytes());
        buf.extend_from_slice(&(ids.len() as u16).to_le_bytes());
        for &(k, v) in named.iter().chain(ids.iter()) {
            buf.extend_from_slice(&k.to_le_bytes());
            buf.extend_from_slice(&v.to_le_bytes());
        }
        off
    }

    #[test]
    fn parses_pe32_bitmap_and_group_icon() {
        let bmp_dib = make_2x2_dib(false);
        let icon_dib = make_2x2_dib(true);
        let mut grp = Vec::new();
        grp.extend_from_slice(&0u16.to_le_bytes()); // reserved
        grp.extend_from_slice(&1u16.to_le_bytes()); // type = icon
        grp.extend_from_slice(&1u16.to_le_bytes()); // count = 1
        // GRPICONDIRENTRY (14 bytes): 2x2, 32bpp, nID = 7
        grp.extend_from_slice(&[2, 2, 0, 0]);
        grp.extend_from_slice(&1u16.to_le_bytes());
        grp.extend_from_slice(&32u16.to_le_bytes());
        grp.extend_from_slice(&(icon_dib.len() as u32).to_le_bytes());
        grp.extend_from_slice(&7u16.to_le_bytes());

        // Build `.rsrc` tree: root -> [RT_BITMAP(2), RT_ICON(3), RT_GROUP_ICON(14)]
        let mut rsrc = Vec::new();
        // Reserve root (16 + 3*8 = 40 bytes)
        rsrc.resize(40, 0);
        // Name dirs (each 16 + 8 = 24 bytes)
        let bmp_name_dir = push_dir(&mut rsrc, &[], &[(100, 0)]);
        let ico_name_dir = push_dir(&mut rsrc, &[], &[(7, 0)]);
        let grp_name_dir = push_dir(&mut rsrc, &[], &[(1, 0)]);
        // Lang dirs (each 16 + 8 = 24 bytes)
        let bmp_lang_dir = push_dir(&mut rsrc, &[], &[(0x0409, 0)]);
        let ico_lang_dir = push_dir(&mut rsrc, &[], &[(0x0409, 0)]);
        let grp_lang_dir = push_dir(&mut rsrc, &[], &[(0x0409, 0)]);
        // Data entries (16 bytes each)
        let bmp_de = rsrc.len();
        rsrc.resize(rsrc.len() + 16, 0);
        let ico_de = rsrc.len();
        rsrc.resize(rsrc.len() + 16, 0);
        let grp_de = rsrc.len();
        rsrc.resize(rsrc.len() + 16, 0);
        // Payloads
        let bmp_data_off = rsrc.len();
        rsrc.extend_from_slice(&bmp_dib);
        let ico_data_off = rsrc.len();
        rsrc.extend_from_slice(&icon_dib);
        let grp_data_off = rsrc.len();
        rsrc.extend_from_slice(&grp);

        // Patch root
        rsrc[14..16].copy_from_slice(&3u16.to_le_bytes());
        let root_entries = [
            (RT_BITMAP, 0x8000_0000 | bmp_name_dir as u32),
            (RT_ICON, 0x8000_0000 | ico_name_dir as u32),
            (RT_GROUP_ICON, 0x8000_0000 | grp_name_dir as u32),
        ];
        for (i, (k, v)) in root_entries.into_iter().enumerate() {
            rsrc[16 + i * 8..20 + i * 8].copy_from_slice(&k.to_le_bytes());
            rsrc[20 + i * 8..24 + i * 8].copy_from_slice(&v.to_le_bytes());
        }
        // Patch name dirs -> lang dirs
        rsrc[bmp_name_dir + 20..bmp_name_dir + 24].copy_from_slice(&(0x8000_0000 | bmp_lang_dir as u32).to_le_bytes());
        rsrc[ico_name_dir + 20..ico_name_dir + 24].copy_from_slice(&(0x8000_0000 | ico_lang_dir as u32).to_le_bytes());
        rsrc[grp_name_dir + 20..grp_name_dir + 24].copy_from_slice(&(0x8000_0000 | grp_lang_dir as u32).to_le_bytes());
        // Patch lang dirs -> data entries
        rsrc[bmp_lang_dir + 20..bmp_lang_dir + 24].copy_from_slice(&(bmp_de as u32).to_le_bytes());
        rsrc[ico_lang_dir + 20..ico_lang_dir + 24].copy_from_slice(&(ico_de as u32).to_le_bytes());
        rsrc[grp_lang_dir + 20..grp_lang_dir + 24].copy_from_slice(&(grp_de as u32).to_le_bytes());
        // Patch data entries (RVA = 0x1000 + offset)
        for (de, off, len) in [
            (bmp_de, bmp_data_off, bmp_dib.len()),
            (ico_de, ico_data_off, icon_dib.len()),
            (grp_de, grp_data_off, grp.len()),
        ] {
            rsrc[de..de + 4].copy_from_slice(&(0x1000 + off as u32).to_le_bytes());
            rsrc[de + 4..de + 8].copy_from_slice(&(len as u32).to_le_bytes());
        }

        let pe = build_minimal_pe(false, &rsrc);
        let table = PeResourceTable::parse(&pe).expect("parse PE32 .rsrc");
        assert_eq!(table.list_resources().len(), 3);

        let bmp = table.extract_bitmap(&ResourceKey::Id(100)).expect("extract RT_BITMAP");
        assert_eq!((bmp.width, bmp.height), (2, 2));
        // Top-left pixel (row 1 in bottom-up DIB) is red (255, 0, 0, 255)
        assert_eq!(&bmp.pixels[0..4], &[255, 0, 0, 255]);
        // Bottom-left pixel (row 0 in bottom-up DIB) is blue (0, 0, 255, 255)
        assert_eq!(&bmp.pixels[8..12], &[0, 0, 255, 255]);

        let icon = table.extract_icon_group(&ResourceKey::Id(1), 32).expect("extract RT_GROUP_ICON");
        assert_eq!((icon.width, icon.height), (2, 2));
        assert_eq!(&icon.pixels[0..4], &[255, 0, 0, 255]);
    }

    #[test]
    fn parses_pe64_named_bitmap_resource() {
        let dib = make_2x2_dib(false);
        let mut rsrc = Vec::new();
        // Root dir: 1 id entry (RT_BITMAP)
        rsrc.resize(24, 0);
        // Name dir: 1 named entry ("BLUE_STARTBUTTON_BMP")
        let name_dir = push_dir(&mut rsrc, &[(0, 0)], &[]);
        // Lang dir: 1 id entry (0x0409)
        let lang_dir = push_dir(&mut rsrc, &[], &[(0x0409, 0)]);
        // Data entry
        let de = rsrc.len();
        rsrc.resize(rsrc.len() + 16, 0);
        // UTF-16LE string
        let str_off = rsrc.len();
        let label: Vec<u16> = "BLUE_STARTBUTTON_BMP".encode_utf16().collect();
        rsrc.extend_from_slice(&(label.len() as u16).to_le_bytes());
        for u in label {
            rsrc.extend_from_slice(&u.to_le_bytes());
        }
        let data_off = rsrc.len();
        rsrc.extend_from_slice(&dib);

        rsrc[14..16].copy_from_slice(&1u16.to_le_bytes());
        rsrc[16..20].copy_from_slice(&RT_BITMAP.to_le_bytes());
        rsrc[20..24].copy_from_slice(&(0x8000_0000 | name_dir as u32).to_le_bytes());
        rsrc[name_dir + 16..name_dir + 20].copy_from_slice(&(0x8000_0000 | str_off as u32).to_le_bytes());
        rsrc[name_dir + 20..name_dir + 24].copy_from_slice(&(0x8000_0000 | lang_dir as u32).to_le_bytes());
        rsrc[lang_dir + 20..lang_dir + 24].copy_from_slice(&(de as u32).to_le_bytes());
        rsrc[de..de + 4].copy_from_slice(&(0x1000 + data_off as u32).to_le_bytes());
        rsrc[de + 4..de + 8].copy_from_slice(&(dib.len() as u32).to_le_bytes());

        let pe = build_minimal_pe(true, &rsrc);
        let table = PeResourceTable::parse(&pe).expect("parse PE32+ .rsrc");
        let bmp = table
            .extract_bitmap(&ResourceKey::Name("BLUE_STARTBUTTON_BMP".into()))
            .expect("extract named RT_BITMAP");
        assert_eq!((bmp.width, bmp.height), (2, 2));
        assert_eq!(&bmp.pixels[0..4], &[255, 0, 0, 255]);
    }

    #[test]
    fn loads_real_windows_assets_from_repo() {
        for ed in [
            WindowsEdition::WinXp,
            WindowsEdition::Win7,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let pack = WindowsAssetPack::load(ed);
            assert!(pack.wallpaper.is_some(), "{ed:?} should load real wallpaper");
            assert!(pack.icon_computer.is_some(), "{ed:?} should load real computer icon");
            assert!(pack.icon_cmd.is_some(), "{ed:?} should load real cmd icon");
            assert!(pack.icon_notepad.is_some(), "{ed:?} should load real notepad icon");
        }
        let win7 = WindowsAssetPack::load(WindowsEdition::Win7);
        assert!(win7.aero_start_orb_normal.is_some(), "Win7 should load real Aero Start orb");
        assert!(win7.aero_cap_close.is_some(), "Win7 should load real Aero close button");
    }

    #[test]
    fn loads_win7_aero_sprites_from_pe_and_msstyles() {
        let dir = rsrc_cache_dir(WindowsEdition::Win7);
        assert!(
            dir.join("pe").join("explorer.exe").is_file(),
            "expected cached win7 explorer.exe at {}",
            dir.display()
        );
        assert!(
            dir.join("msstyles").join("aero.msstyles").is_file(),
            "expected cached win7 aero.msstyles at {}",
            dir.display()
        );

        let aero = load_win7_aero_sprites();

        // Start Orb: 3 states of 54x54 from explorer.exe BITMAP 6801 with real non-zero alpha
        for (i, state_opt) in aero.start_orb.iter().enumerate() {
            let orb = state_opt
                .as_ref()
                .unwrap_or_else(|| panic!("start_orb[{i}] should be decoded from BITMAP 6801"));
            assert_eq!((orb.width, orb.height), (54, 54));
            let nonzero_alpha = orb.pixels.chunks_exact(4).filter(|p| p[3] > 0).count();
            assert!(nonzero_alpha > 1000, "start_orb[{i}] should have rich non-zero alpha, got {nonzero_alpha}");
            // Verify unpremultiplied straight alpha produces crisp bright pixels (not dark premultiplied fringe)
            let bright = orb.pixels.chunks_exact(4).filter(|p| p[3] > 200 && (p[0] > 180 || p[1] > 180 || p[2] > 180)).count();
            assert!(bright > 100, "start_orb[{i}] should have bright glass highlights");
        }
        assert!(aero.start_orb_middle[0].is_some(), "start_orb_middle[0] should decode from BITMAP 6805");

        // Caption button frames from aero.msstyles STREAM 971
        for i in 0..4 {
            let cb = aero.cap_btn_active[i].as_ref().expect("cap_btn_active");
            assert_eq!((cb.width, cb.height), (31, 22));
            let cl = aero.cap_close_active[i].as_ref().expect("cap_close_active");
            assert_eq!((cl.width, cl.height), (51, 22));
            assert!(aero.cap_btn_inactive[i].is_some());
            assert!(aero.cap_btn_left_active[i].is_some());
            assert!(aero.cap_close_inactive[i].is_some());
            assert!(aero.cap_lone_close_active[i].is_some());
        }
        assert_eq!(
            aero.cap_close_glow.as_ref().map(|s| (s.width, s.height)),
            Some((66, 40))
        );
        assert_eq!(
            aero.cap_btn_glow.as_ref().map(|s| (s.width, s.height)),
            Some((49, 40))
        );

        // Caption glyphs at 96 DPI
        assert_eq!(aero.glyph_close[0].as_ref().map(|s| (s.width, s.height)), Some((13, 14)));
        assert_eq!(aero.glyph_min[0].as_ref().map(|s| (s.width, s.height)), Some((14, 14)));
        assert_eq!(aero.glyph_max[0].as_ref().map(|s| (s.width, s.height)), Some((16, 14)));
        assert_eq!(aero.glyph_restore[0].as_ref().map(|s| (s.width, s.height)), Some((14, 14)));
        assert_eq!(aero.glyph_help[0].as_ref().map(|s| (s.width, s.height)), Some((10, 14)));

        // Window glass frames & reflection
        assert_eq!(aero.frame_top[0].as_ref().map(|s| (s.width, s.height)), Some((21, 27)));
        assert_eq!(aero.frame_bottom[0].as_ref().map(|s| (s.width, s.height)), Some((21, 11)));
        assert_eq!(aero.frame_left[0].as_ref().map(|s| (s.width, s.height)), Some((11, 3)));
        assert_eq!(aero.frame_right[0].as_ref().map(|s| (s.width, s.height)), Some((11, 3)));
        let refl = aero.glass_reflection.as_ref().expect("glass_reflection");
        assert_eq!((refl.width, refl.height), (802, 604));
        assert!(refl.pixels.chunks_exact(4).any(|p| p[3] > 0));
        assert_eq!(aero.glass_sheen[0].as_ref().map(|s| (s.width, s.height)), Some((228, 175)));
        assert_eq!(aero.title_text_glow.as_ref().map(|s| (s.width, s.height)), Some((52, 40)));

        // Taskbar & Show Desktop PNGs
        assert_eq!(aero.taskbar_bg_bottom.as_ref().map(|s| (s.width, s.height)), Some((1, 3)));
        assert_eq!(aero.taskbar_item.len(), 10);
        assert_eq!((aero.taskbar_item[0].width, aero.taskbar_item[0].height), (60, 40));
        assert_eq!(aero.taskbar_group.len(), 7);
        for i in 0..3 {
            let sd = aero.show_desktop[i].as_ref().expect("show_desktop state");
            assert_eq!((sd.width, sd.height), (17, 40));
        }

        // ExplorerFrame.dll navigation pills
        assert_eq!(aero.explorer_nav_strip.as_ref().map(|s| (s.width, s.height)), Some((280, 29)));
        for i in 0..4 {
            let pill = aero.explorer_nav_pills[i].as_ref().expect("explorer_nav_pills");
            assert_eq!((pill.width, pill.height), (54, 27));
        }

        // Win11 aero.msstyles atlas if cached
        if rsrc_cache_dir(WindowsEdition::Win11).join("msstyles").join("aero.msstyles").is_file() {
            let w11 = load_win11_dwm_atlas().expect("win11 DWM atlas");
            assert_eq!((w11.width, w11.height), (601, 800));
        }
    }

    #[test]
    fn loads_high_res_explorer_drive_and_shell_icons() {
        for ed in [
            WindowsEdition::WinXp,
            WindowsEdition::Win7,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let pack = WindowsAssetPack::load(ed);
            for (name, icon_opt) in [
                ("system_drive", &pack.icon_system_drive),
                ("hard_disk", &pack.icon_hard_disk),
                ("cd_drive", &pack.icon_cd_drive),
                ("floppy", &pack.icon_floppy),
                ("folder", &pack.icon_folder),
                ("user_folder", &pack.icon_user_folder),
                ("computer", &pack.icon_computer),
                ("network", &pack.icon_network),
                ("control_panel", &pack.icon_control_panel),
                ("recycle_bin", &pack.icon_recycle_bin),
            ] {
                let icon = icon_opt
                    .as_ref()
                    .unwrap_or_else(|| panic!("{ed:?} missing {name} icon"));
                assert!(
                    icon.width >= 32 && icon.height >= 32,
                    "{ed:?} {name} icon should be >= 32x32 (never 16x16), got {}x{}",
                    icon.width,
                    icon.height
                );
            }
            // Drive icons extracted from PE DLLs should be native 48x48.
            for (name, icon_opt) in [
                ("system_drive", &pack.icon_system_drive),
                ("hard_disk", &pack.icon_hard_disk),
                ("cd_drive", &pack.icon_cd_drive),
                ("floppy", &pack.icon_floppy),
            ] {
                let icon = icon_opt.as_ref().unwrap();
                assert_eq!(
                    (icon.width, icon.height),
                    (48, 48),
                    "{ed:?} {name} icon should be 48x48 from PE resources"
                );
            }
        }
    }

    #[test]
    fn extracts_authentic_xp_and_win7_shell_tray_and_cursor_assets() {
        let xp = WindowsAssetPack::load(WindowsEdition::WinXp);
        let win7 = WindowsAssetPack::load(WindowsEdition::Win7);

        // Windows XP: Run, Search, Help, Favorites, user folders, Task Manager, tray, cursor
        let xp_run = xp.icon_run.as_ref().expect("WinXp should populate icon_run");
        let xp_cmd = xp.icon_cmd.as_ref().expect("WinXp should populate icon_cmd");
        let xp_fav = xp.icon_favorites.as_ref().expect("WinXp should populate icon_favorites");
        let xp_folder = xp.icon_folder.as_ref().expect("WinXp should populate icon_folder");
        let xp_taskmgr = xp.icon_taskmgr.as_ref().expect("WinXp should populate icon_taskmgr");
        let xp_cursor = xp.cursor_arrow.as_ref().expect("WinXp should populate cursor_arrow");
        assert!(xp.icon_search.is_some(), "WinXp should populate icon_search");
        assert!(xp.icon_help.is_some(), "WinXp should populate icon_help");
        assert!(xp.icon_documents.is_some(), "WinXp should populate icon_documents");
        assert!(xp.icon_pictures.is_some(), "WinXp should populate icon_pictures");
        assert!(xp.icon_music.is_some(), "WinXp should populate icon_music");
        assert!(xp.icon_videos.is_some(), "WinXp should populate icon_videos");
        assert!(xp.icon_desktop_folder.is_some(), "WinXp should populate icon_desktop_folder");
        assert!(xp.icon_ethernet_tray.is_some(), "WinXp should populate icon_ethernet_tray");
        let xp_vol = xp.tray_volume.as_ref().expect("WinXp should populate tray_volume");
        assert!(xp_vol.width >= 32, "WinXp tray_volume should be >= 32px, got {}x{}", xp_vol.width, xp_vol.height);
        assert!(xp_run.width >= 32 && xp_fav.width >= 32 && xp_taskmgr.width >= 32);
        assert!(xp_cursor.width >= 16 && xp_cursor.height >= 16);
        assert_ne!(xp_run.pixels, xp_cmd.pixels, "WinXp icon_run must not reuse icon_cmd");
        assert_ne!(xp_fav.pixels, xp_folder.pixels, "WinXp icon_favorites must not reuse icon_folder");

        // Windows 7: Run, Favorites, Libraries, all user folders, HomeGroup, Task Manager, tray, cursor
        let w7_run = win7.icon_run.as_ref().expect("Win7 should populate icon_run");
        let w7_cmd = win7.icon_cmd.as_ref().expect("Win7 should populate icon_cmd");
        let w7_fav = win7.icon_favorites.as_ref().expect("Win7 should populate icon_favorites");
        let w7_lib = win7.icon_libraries.as_ref().expect("Win7 should populate icon_libraries");
        let w7_folder = win7.icon_folder.as_ref().expect("Win7 should populate icon_folder");
        let w7_taskmgr = win7.icon_taskmgr.as_ref().expect("Win7 should populate icon_taskmgr");
        let w7_cursor = win7.cursor_arrow.as_ref().expect("Win7 should populate cursor_arrow");
        assert!(win7.icon_search.is_some(), "Win7 should populate icon_search");
        assert!(win7.icon_help.is_some(), "Win7 should populate icon_help");
        assert!(win7.icon_documents.is_some(), "Win7 should populate icon_documents");
        assert!(win7.icon_pictures.is_some(), "Win7 should populate icon_pictures");
        assert!(win7.icon_music.is_some(), "Win7 should populate icon_music");
        assert!(win7.icon_videos.is_some(), "Win7 should populate icon_videos");
        assert!(win7.icon_downloads.is_some(), "Win7 should populate icon_downloads");
        assert!(win7.icon_desktop_folder.is_some(), "Win7 should populate icon_desktop_folder");
        assert!(win7.icon_homegroup.is_some(), "Win7 should populate icon_homegroup");
        let w7_eth = win7.icon_ethernet_tray.as_ref().expect("Win7 should populate icon_ethernet_tray");
        let w7_vol = win7.tray_volume.as_ref().expect("Win7 should populate tray_volume");
        assert!(w7_eth.width >= 32, "Win7 icon_ethernet_tray should be >= 32px, got {}x{}", w7_eth.width, w7_eth.height);
        assert!(w7_vol.width >= 32, "Win7 tray_volume should be >= 32px, got {}x{}", w7_vol.width, w7_vol.height);
        assert_eq!((w7_taskmgr.width, w7_taskmgr.height), (48, 48), "Win7 icon_taskmgr should be 48x48 32bpp");
        assert!(w7_cursor.width >= 16 && w7_cursor.height >= 16);
        assert_ne!(w7_run.pixels, w7_cmd.pixels, "Win7 icon_run must not reuse icon_cmd");
        assert_ne!(w7_fav.pixels, w7_folder.pixels, "Win7 icon_favorites must not reuse icon_folder");
        assert_ne!(w7_lib.pixels, w7_folder.pixels, "Win7 icon_libraries must not reuse icon_folder");
        assert_ne!(w7_fav.pixels, w7_lib.pixels, "Win7 icon_favorites and icon_libraries must be distinct");

        // Classic editions: fallback-load run, taskmgr, and cursor_arrow from repo assets
        for ed in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
        ] {
            let p = WindowsAssetPack::load(ed);
            assert!(p.icon_run.is_some(), "{ed:?} should load classic icon_run");
            assert!(p.icon_taskmgr.is_some(), "{ed:?} should load classic icon_taskmgr");
            assert!(p.cursor_arrow.is_some(), "{ed:?} should load classic cursor_arrow");
        }
    }

    #[test]
    fn loads_real_about_banners_app_icons_and_win2k_win10_cpl_icons() {
        for ed in [
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let pack = WindowsAssetPack::load(ed);
            let banner = pack
                .about_banner
                .as_ref()
                .unwrap_or_else(|| panic!("{ed:?} should load real about_banner"));
            assert_eq!((banner.width, banner.height), (458, 72));
        }

        for ed in [
            WindowsEdition::Win95,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
            WindowsEdition::Win7,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let pack = WindowsAssetPack::load(ed);
            let wp = pack.icon_wordpad.as_ref().expect("icon_wordpad");
            let cm = pack.icon_charmap.as_ref().expect("icon_charmap");
            let re = pack.icon_regedit.as_ref().expect("icon_regedit");
            if let Some(np) = pack.icon_notepad.as_ref() {
                assert_ne!(wp.pixels, np.pixels, "{ed:?} icon_wordpad must not reuse icon_notepad");
            }
            if let Some(cc) = pack.icon_calc.as_ref() {
                assert_ne!(cm.pixels, cc.pixels, "{ed:?} icon_charmap must not reuse icon_calc");
            }
            if let Some(st) = pack.icon_settings.as_ref() {
                assert_ne!(re.pixels, st.pixels, "{ed:?} icon_regedit must not reuse icon_settings");
            }
        }

        // Win2k CPL stems resolve to real win2k files, not WinXP fallbacks.
        let win2k = WindowsAssetPack::load(WindowsEdition::Win2000);
        let winxp = WindowsAssetPack::load(WindowsEdition::WinXp);
        for (win2k_stem, canonical_stem) in [
            ("add-remove-programs", "add-or-remove-programs"),
            ("add-remove-hardware", "add-hardware"),
            ("date-time", "date-and-time"),
            ("network-and-dial-up-connections", "network-connections"),
            ("regional-options", "regional-and-language-options"),
            ("sounds-and-multimedia", "sounds-and-audio-devices"),
            ("users-and-passwords", "user-accounts"),
        ] {
            let w2k_src = win2k.cpl_icons.get(win2k_stem).expect(win2k_stem);
            let w2k_dst = win2k.cpl_icons.get(canonical_stem).expect(canonical_stem);
            assert_eq!(w2k_src.pixels, w2k_dst.pixels, "Win2k {canonical_stem} should alias {win2k_stem}");
            if let Some(xp_dst) = winxp.cpl_icons.get(canonical_stem) {
                assert_ne!(w2k_dst.pixels, xp_dst.pixels, "Win2k {canonical_stem} must not fall back to WinXP");
            }
        }

        // Win10 missing CPL icons resolve from Win11/Win7 before WinXP.
        let win10 = WindowsAssetPack::load(WindowsEdition::Win10);
        let win11 = WindowsAssetPack::load(WindowsEdition::Win11);
        for stem in ["network-and-sharing-center", "ease-of-access-center"] {
            let w10 = win10.cpl_icons.get(stem).unwrap_or_else(|| panic!("Win10 missing {stem}"));
            let w11 = win11.cpl_icons.get(stem).unwrap_or_else(|| panic!("Win11 missing {stem}"));
            assert_eq!(w10.pixels, w11.pixels, "Win10 {stem} should fall back to Win11 before WinXP");
        }
    }
}
