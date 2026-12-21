//! Freestanding Rust port of the ICO/CUR/DIB+AND-mask icon frame decoder
//! (`decodeIconPayload`, `decodeCursorPayload` in `src/nt/x86hle/resources.ts`,
//! `decodeIconDibWithMask` in `src/nt/x86hle/peIconExtractor.ts`) plus
//! ICONDIR / GRPICONDIR directory parsing and entry selection.
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and
//! zero heap allocations.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const ICO_WASM_VERSION: u32 = 1;

pub const IN_BUF_CAP: usize = 512 * 1024;
pub const OUT_RGBA_CAP: usize = 1024 * 1024;
pub const MAX_DIR_ENTRIES: usize = 128;

pub const DECODE_ERR: u32 = 0;
pub const DECODE_OK_RGBA: u32 = 1;
pub const DECODE_OK_PNG: u32 = 2;
pub const DECODE_FALLBACK: u32 = 3;

pub const FORMAT_RGBA: u32 = 0;
pub const FORMAT_PNG: u32 = 1;

const BI_RGB: u32 = 0;
const BI_RLE8: u32 = 1;
const BI_RLE4: u32 = 2;
const BI_BITFIELDS: u32 = 3;

const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

#[repr(C)]
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct DirEntryOut {
    pub width: u32,
    pub height: u32,
    pub color_count: u32,
    pub bit_count: u32,
    pub id_or_planes: u32,
    pub data_size: u32,
    pub data_offset: u32,
    pub original_index: u32,
}

impl DirEntryOut {
    pub const fn zeroed() -> Self {
        Self {
            width: 0,
            height: 0,
            color_count: 0,
            bit_count: 0,
            id_or_planes: 0,
            data_size: 0,
            data_offset: 0,
            original_index: 0,
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct DecodeMeta {
    pub width: u32,
    pub height: u32,
    pub bit_count: u32,
    pub hotspot_x: u32,
    pub hotspot_y: u32,
    pub format: u32,
    pub has_explicit_alpha: u32,
}

impl DecodeMeta {
    pub const fn zeroed() -> Self {
        Self {
            width: 0,
            height: 0,
            bit_count: 0,
            hotspot_x: 0,
            hotspot_y: 0,
            format: 0,
            has_explicit_alpha: 0,
        }
    }
}

struct DibMeta {
    width: usize,
    height: usize,
    top_down: bool,
    bit_count: u16,
    has_explicit_alpha: bool,
    and_mask_offset: usize,
}

static mut IN_BUF: [u8; IN_BUF_CAP] = [0; IN_BUF_CAP];
static mut OUT_RGBA: [u8; OUT_RGBA_CAP] = [0; OUT_RGBA_CAP];
static mut META: DecodeMeta = DecodeMeta::zeroed();
static mut DIR_ENTRIES: [DirEntryOut; MAX_DIR_ENTRIES] = [DirEntryOut::zeroed(); MAX_DIR_ENTRIES];

#[inline]
fn read_u16_le(data: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([data[off], data[off + 1]])
}

#[inline]
fn read_u32_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

#[inline]
fn read_i32_le(data: &[u8], off: usize) -> i32 {
    i32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

#[inline]
fn read_u32_be(data: &[u8], off: usize) -> u32 {
    u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

#[inline]
fn mask_shift_and_scale(value: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max_val = mask >> shift;
    if max_val == 0 {
        return 0;
    }
    let extracted = (value & mask) >> shift;
    let num = (extracted as u64) * 255;
    let den = max_val as u64;
    let q = num / den;
    let r = num % den;
    let rounded = if r * 2 >= den { q + 1 } else { q };
    if rounded > 255 {
        255
    } else {
        rounded as u8
    }
}

#[inline]
pub fn is_png_payload(data: &[u8]) -> bool {
    if data.len() < 24 {
        return false;
    }
    let mut i = 0usize;
    while i < PNG_MAGIC.len() {
        if data[i] != PNG_MAGIC[i] {
            return false;
        }
        i += 1;
    }
    true
}

#[inline]
pub fn parse_png_dimensions(data: &[u8]) -> Option<(u32, u32)> {
    if !is_png_payload(data) {
        return None;
    }
    if data[12] != 0x49 || data[13] != 0x48 || data[14] != 0x44 || data[15] != 0x52 {
        return None;
    }
    let width = read_u32_be(data, 16);
    let height = read_u32_be(data, 20);
    if width == 0 || height == 0 || width > 16384 || height > 16384 {
        return None;
    }
    Some((width, height))
}

#[inline]
fn write_palette_pixel(
    rgba: &mut [u8],
    palette: &[u8; 256 * 4],
    abs_width: usize,
    height: usize,
    top_down: bool,
    x: usize,
    y: usize,
    idx: u8,
) {
    if x >= abs_width || y >= height {
        return;
    }
    let out_y = if top_down { y } else { height - 1 - y };
    let dst = (out_y * abs_width + x) * 4;
    let p = (idx as usize) * 4;
    rgba[dst] = palette[p];
    rgba[dst + 1] = palette[p + 1];
    rgba[dst + 2] = palette[p + 2];
    rgba[dst + 3] = 255;
}

enum DibDecodeStatus {
    Ok(DibMeta),
    Err,
    Fallback,
}

fn decode_dib_internal(data: &[u8], is_icon_xor_mask: bool, out_rgba: &mut [u8]) -> DibDecodeStatus {
    if data.len() < 12 {
        return DibDecodeStatus::Err;
    }
    let bi_size = read_u32_le(data, 0) as usize;
    if bi_size < 12 || bi_size > data.len() {
        return DibDecodeStatus::Err;
    }

    let width: i32;
    let raw_height: i32;
    let bit_count: u16;
    let compression: u32;
    let clr_used: u32;
    let palette_entry_size: usize;

    if bi_size == 12 {
        width = read_u16_le(data, 4) as i32;
        raw_height = read_u16_le(data, 6) as i32;
        bit_count = read_u16_le(data, 10);
        compression = BI_RGB;
        clr_used = 0;
        palette_entry_size = 3;
    } else {
        if data.len() < 40 {
            return DibDecodeStatus::Err;
        }
        width = read_i32_le(data, 4);
        raw_height = read_i32_le(data, 8);
        bit_count = read_u16_le(data, 14);
        compression = read_u32_le(data, 16);
        clr_used = read_u32_le(data, 32);
        palette_entry_size = 4;
    }

    let abs_width_u32 = width.unsigned_abs();
    let top_down = raw_height < 0;
    let mut height_u32 = raw_height.unsigned_abs();
    if is_icon_xor_mask && height_u32 >= 2 {
        height_u32 /= 2;
    }

    if abs_width_u32 == 0 || height_u32 == 0 || abs_width_u32 > 16384 || height_u32 > 16384 {
        return DibDecodeStatus::Err;
    }

    let abs_width = abs_width_u32 as usize;
    let height = height_u32 as usize;
    let rgba_len = match abs_width.checked_mul(height).and_then(|n| n.checked_mul(4)) {
        Some(n) => n,
        None => return DibDecodeStatus::Err,
    };
    if rgba_len > out_rgba.len() {
        return DibDecodeStatus::Fallback;
    }

    let mut r_mask: u32 = 0x7c00;
    let mut g_mask: u32 = 0x03e0;
    let mut b_mask: u32 = 0x001f;
    let mut palette_offset = bi_size;

    if compression == BI_BITFIELDS && bi_size == 40 && bi_size + 12 <= data.len() {
        r_mask = read_u32_le(data, bi_size);
        g_mask = read_u32_le(data, bi_size + 4);
        b_mask = read_u32_le(data, bi_size + 8);
        palette_offset = bi_size + 12;
    } else if compression == BI_BITFIELDS && bi_size >= 52 {
        r_mask = read_u32_le(data, 40);
        g_mask = read_u32_le(data, 44);
        b_mask = read_u32_le(data, 48);
    }

    let palette_count: usize = if bit_count <= 8 {
        if clr_used > 0 {
            core::cmp::min(clr_used as usize, 256)
        } else {
            1usize << (bit_count as u32)
        }
    } else if clr_used > 0 {
        core::cmp::min(clr_used as usize, 256)
    } else {
        0
    };

    let mut palette = [0u8; 256 * 4];
    let mut i = 0usize;
    while i < palette_count {
        let off = palette_offset + i * palette_entry_size;
        if off + palette_entry_size > data.len() {
            break;
        }
        palette[i * 4] = data[off + 2];
        palette[i * 4 + 1] = data[off + 1];
        palette[i * 4 + 2] = data[off];
        palette[i * 4 + 3] = 255;
        i += 1;
    }

    let pixel_offset = palette_offset + palette_count * palette_entry_size;
    let rgba = &mut out_rgba[..rgba_len];
    rgba.fill(0);
    let mut has_explicit_alpha = false;

    if compression == BI_RLE8 && bit_count == 8 {
        let mut pos = pixel_offset;
        let mut x = 0usize;
        let mut y = 0usize;
        while pos + 2 <= data.len() && y < height {
            let count = data[pos] as usize;
            let val = data[pos + 1];
            pos += 2;
            if count > 0 {
                let mut k = 0usize;
                while k < count {
                    write_palette_pixel(rgba, &palette, abs_width, height, top_down, x, y, val);
                    x += 1;
                    k += 1;
                }
            } else if val == 0 {
                x = 0;
                y += 1;
            } else if val == 1 {
                break;
            } else if val == 2 {
                if pos + 2 > data.len() {
                    break;
                }
                x += data[pos] as usize;
                y += data[pos + 1] as usize;
                pos += 2;
            } else {
                let literal_count = val as usize;
                let mut k = 0usize;
                while k < literal_count && pos < data.len() {
                    let b = data[pos];
                    pos += 1;
                    write_palette_pixel(rgba, &palette, abs_width, height, top_down, x, y, b);
                    x += 1;
                    k += 1;
                }
                if (literal_count & 1) != 0 && pos < data.len() {
                    pos += 1;
                }
            }
        }
        return DibDecodeStatus::Ok(DibMeta {
            width: abs_width,
            height,
            top_down,
            bit_count,
            has_explicit_alpha: false,
            and_mask_offset: pos,
        });
    }

    if compression == BI_RLE4 && bit_count == 4 {
        let mut pos = pixel_offset;
        let mut x = 0usize;
        let mut y = 0usize;
        while pos + 2 <= data.len() && y < height {
            let count = data[pos] as usize;
            let val = data[pos + 1];
            pos += 2;
            if count > 0 {
                let hi = (val >> 4) & 0x0f;
                let lo = val & 0x0f;
                let mut k = 0usize;
                while k < count {
                    let nib = if (k & 1) == 0 { hi } else { lo };
                    write_palette_pixel(rgba, &palette, abs_width, height, top_down, x, y, nib);
                    x += 1;
                    k += 1;
                }
            } else if val == 0 {
                x = 0;
                y += 1;
            } else if val == 1 {
                break;
            } else if val == 2 {
                if pos + 2 > data.len() {
                    break;
                }
                x += data[pos] as usize;
                y += data[pos + 1] as usize;
                pos += 2;
            } else {
                let literal_count = val as usize;
                let byte_count = literal_count.div_ceil(2);
                let mut k = 0usize;
                while k < literal_count {
                    let b_idx = pos + (k >> 1);
                    if b_idx >= data.len() {
                        break;
                    }
                    let b = data[b_idx];
                    let nib = if (k & 1) == 0 { (b >> 4) & 0x0f } else { b & 0x0f };
                    write_palette_pixel(rgba, &palette, abs_width, height, top_down, x, y, nib);
                    x += 1;
                    k += 1;
                }
                pos += byte_count;
                if (byte_count & 1) != 0 && pos < data.len() {
                    pos += 1;
                }
            }
        }
        return DibDecodeStatus::Ok(DibMeta {
            width: abs_width,
            height,
            top_down,
            bit_count,
            has_explicit_alpha: false,
            and_mask_offset: pos,
        });
    }

    if compression != BI_RGB && compression != BI_BITFIELDS {
        return DibDecodeStatus::Err;
    }

    let row_stride = ((abs_width * (bit_count as usize) + 31) / 32) * 4;

    let mut y = 0usize;
    while y < height {
        let row_off = pixel_offset.saturating_add(y.saturating_mul(row_stride));
        if row_off >= data.len() {
            break;
        }
        let out_y = if top_down { y } else { height - 1 - y };
        let row_dst_base = out_y * abs_width * 4;

        match bit_count {
            1 => {
                let mut x = 0usize;
                while x < abs_width {
                    let b_off = row_off + (x >> 3);
                    if b_off >= data.len() {
                        break;
                    }
                    let idx = ((data[b_off] >> (7 - (x & 7))) & 1) as usize;
                    let dst = row_dst_base + x * 4;
                    let p = idx * 4;
                    rgba[dst] = palette[p];
                    rgba[dst + 1] = palette[p + 1];
                    rgba[dst + 2] = palette[p + 2];
                    rgba[dst + 3] = 255;
                    x += 1;
                }
            }
            4 => {
                let mut x = 0usize;
                while x < abs_width {
                    let b_off = row_off + (x >> 1);
                    if b_off >= data.len() {
                        break;
                    }
                    let b = data[b_off];
                    let idx = if (x & 1) == 0 {
                        ((b >> 4) & 0x0f) as usize
                    } else {
                        (b & 0x0f) as usize
                    };
                    let dst = row_dst_base + x * 4;
                    let p = idx * 4;
                    rgba[dst] = palette[p];
                    rgba[dst + 1] = palette[p + 1];
                    rgba[dst + 2] = palette[p + 2];
                    rgba[dst + 3] = 255;
                    x += 1;
                }
            }
            8 => {
                let mut x = 0usize;
                while x < abs_width {
                    let b_off = row_off + x;
                    if b_off >= data.len() {
                        break;
                    }
                    let p = (data[b_off] as usize) * 4;
                    let dst = row_dst_base + x * 4;
                    rgba[dst] = palette[p];
                    rgba[dst + 1] = palette[p + 1];
                    rgba[dst + 2] = palette[p + 2];
                    rgba[dst + 3] = 255;
                    x += 1;
                }
            }
            16 => {
                let mut x = 0usize;
                while x < abs_width {
                    let b_off = row_off + x * 2;
                    if b_off + 2 > data.len() {
                        break;
                    }
                    let v = read_u16_le(data, b_off) as u32;
                    let dst = row_dst_base + x * 4;
                    if compression == BI_BITFIELDS {
                        rgba[dst] = mask_shift_and_scale(v, r_mask);
                        rgba[dst + 1] = mask_shift_and_scale(v, g_mask);
                        rgba[dst + 2] = mask_shift_and_scale(v, b_mask);
                    } else {
                        let r5 = (v >> 10) & 0x1f;
                        let g5 = (v >> 5) & 0x1f;
                        let b5 = v & 0x1f;
                        rgba[dst] = ((r5 << 3) | (r5 >> 2)) as u8;
                        rgba[dst + 1] = ((g5 << 3) | (g5 >> 2)) as u8;
                        rgba[dst + 2] = ((b5 << 3) | (b5 >> 2)) as u8;
                    }
                    rgba[dst + 3] = 255;
                    x += 1;
                }
            }
            24 => {
                let mut x = 0usize;
                while x < abs_width {
                    let b_off = row_off + x * 3;
                    if b_off + 3 > data.len() {
                        break;
                    }
                    let dst = row_dst_base + x * 4;
                    rgba[dst] = data[b_off + 2];
                    rgba[dst + 1] = data[b_off + 1];
                    rgba[dst + 2] = data[b_off];
                    rgba[dst + 3] = 255;
                    x += 1;
                }
            }
            32 => {
                let mut x = 0usize;
                while x < abs_width {
                    let b_off = row_off + x * 4;
                    if b_off + 4 > data.len() {
                        break;
                    }
                    let dst = row_dst_base + x * 4;
                    if compression == BI_BITFIELDS {
                        let v = read_u32_le(data, b_off);
                        rgba[dst] = mask_shift_and_scale(v, r_mask);
                        rgba[dst + 1] = mask_shift_and_scale(v, g_mask);
                        rgba[dst + 2] = mask_shift_and_scale(v, b_mask);
                        rgba[dst + 3] = 255;
                    } else {
                        rgba[dst] = data[b_off + 2];
                        rgba[dst + 1] = data[b_off + 1];
                        rgba[dst + 2] = data[b_off];
                        let a = data[b_off + 3];
                        if a != 0 {
                            has_explicit_alpha = true;
                        }
                        rgba[dst + 3] = a;
                    }
                    x += 1;
                }
            }
            _ => return DibDecodeStatus::Err,
        }

        y += 1;
    }

    if bit_count == 32 && compression == BI_RGB && !has_explicit_alpha {
        let mut k = 3usize;
        while k < rgba_len {
            rgba[k] = 255;
            k += 4;
        }
    }

    DibDecodeStatus::Ok(DibMeta {
        width: abs_width,
        height,
        top_down,
        bit_count,
        has_explicit_alpha,
        and_mask_offset: pixel_offset.saturating_add(row_stride.saturating_mul(height)),
    })
}

#[inline]
fn apply_and_mask(
    data: &[u8],
    rgba: &mut [u8],
    width: usize,
    height: usize,
    top_down: bool,
    and_base: usize,
) {
    let and_stride = ((width + 31) / 32) * 4;
    let needed = match and_stride.checked_mul(height).and_then(|n| and_base.checked_add(n)) {
        Some(n) => n,
        None => return,
    };
    if needed > data.len() {
        return;
    }
    let mut y = 0usize;
    while y < height {
        let row_off = and_base + y * and_stride;
        let out_y = if top_down { y } else { height - 1 - y };
        let row_dst_base = out_y * width * 4;
        let mut x = 0usize;
        while x < width {
            let mask_bit = (data[row_off + (x >> 3)] >> (7 - (x & 7))) & 1;
            if mask_bit == 1 {
                rgba[row_dst_base + x * 4 + 3] = 0;
            }
            x += 1;
        }
        y += 1;
    }
}

pub fn decode_icon_payload_slice(data: &[u8], out_rgba: &mut [u8], meta: &mut DecodeMeta) -> u32 {
    *meta = DecodeMeta::zeroed();
    if is_png_payload(data) {
        return match parse_png_dimensions(data) {
            Some((w, h)) => {
                meta.width = w;
                meta.height = h;
                meta.bit_count = 32;
                meta.format = FORMAT_PNG;
                DECODE_OK_PNG
            }
            None => DECODE_ERR,
        };
    }
    if data.len() < 12 {
        return DECODE_ERR;
    }

    let decoded = match decode_dib_internal(data, true, out_rgba) {
        DibDecodeStatus::Ok(m) => m,
        DibDecodeStatus::Fallback => return DECODE_FALLBACK,
        DibDecodeStatus::Err => return DECODE_ERR,
    };

    let rgba_len = decoded.width * decoded.height * 4;
    if !decoded.has_explicit_alpha {
        apply_and_mask(
            data,
            &mut out_rgba[..rgba_len],
            decoded.width,
            decoded.height,
            decoded.top_down,
            decoded.and_mask_offset,
        );
    }

    meta.width = decoded.width as u32;
    meta.height = decoded.height as u32;
    meta.bit_count = decoded.bit_count as u32;
    meta.format = FORMAT_RGBA;
    meta.has_explicit_alpha = if decoded.has_explicit_alpha { 1 } else { 0 };
    DECODE_OK_RGBA
}

pub fn decode_cursor_payload_slice(data: &[u8], out_rgba: &mut [u8], meta: &mut DecodeMeta) -> u32 {
    *meta = DecodeMeta::zeroed();
    if data.len() < 16 {
        return DECODE_ERR;
    }
    let hotspot_x = read_u16_le(data, 0) as u32;
    let hotspot_y = read_u16_le(data, 2) as u32;
    let status = decode_icon_payload_slice(&data[4..], out_rgba, meta);
    if status == DECODE_OK_RGBA || status == DECODE_OK_PNG {
        meta.hotspot_x = hotspot_x;
        meta.hotspot_y = hotspot_y;
    }
    status
}

pub fn decode_icon_dib_with_mask_slice(
    data: &[u8],
    out_rgba: &mut [u8],
    meta: &mut DecodeMeta,
) -> u32 {
    *meta = DecodeMeta::zeroed();
    if data.len() < 12 {
        return DECODE_ERR;
    }
    let bi_size = read_u32_le(data, 0) as usize;
    if bi_size < 12 || bi_size > data.len() {
        return DECODE_ERR;
    }

    let is_core = bi_size == 12;
    let raw_width: i32;
    let raw_height: i32;
    let bit_count: u16;
    let compression: u32;
    let clr_used: u32;

    if is_core {
        raw_width = read_u16_le(data, 4) as i32;
        raw_height = read_u16_le(data, 6) as i32;
        bit_count = read_u16_le(data, 10);
        compression = 0;
        clr_used = 0;
    } else {
        if data.len() < 40 {
            return DECODE_ERR;
        }
        raw_width = read_i32_le(data, 4);
        raw_height = read_i32_le(data, 8);
        bit_count = read_u16_le(data, 14);
        compression = read_u32_le(data, 16);
        clr_used = if bi_size < 36 { 0 } else { read_u32_le(data, 32) };
    }

    let decoded = match decode_dib_internal(data, true, out_rgba) {
        DibDecodeStatus::Ok(m) => m,
        DibDecodeStatus::Fallback => return DECODE_FALLBACK,
        DibDecodeStatus::Err => return DECODE_ERR,
    };

    let width = decoded.width;
    let height = decoded.height;
    let rgba_len = width * height * 4;
    let top_down = raw_height < 0;
    let abs_width = raw_width.unsigned_abs() as usize;

    let mut has_explicit_alpha = false;
    if abs_width == width {
        if bit_count == 32 {
            let mut k = 3usize;
            while k < rgba_len {
                if out_rgba[k] != 255 {
                    has_explicit_alpha = true;
                    break;
                }
                k += 4;
            }
        }

        if !has_explicit_alpha {
            let palette_entry_size: usize = if is_core { 3 } else { 4 };
            let palette_entries: usize = if bit_count <= 8 {
                if clr_used > 0 {
                    clr_used as usize
                } else {
                    1usize << (bit_count as u32)
                }
            } else if clr_used > 0 {
                clr_used as usize
            } else {
                0
            };
            let extra_masks: usize = if !is_core && bi_size == 40 && compression == BI_BITFIELDS {
                12
            } else {
                0
            };
            let pixel_offset = bi_size
                .saturating_add(extra_masks)
                .saturating_add(palette_entries.saturating_mul(palette_entry_size));
            let xor_stride = ((width * (bit_count as usize) + 31) / 32) * 4;
            let and_base = pixel_offset.saturating_add(xor_stride.saturating_mul(height));
            apply_and_mask(data, &mut out_rgba[..rgba_len], width, height, top_down, and_base);
        }
    }

    meta.width = width as u32;
    meta.height = height as u32;
    meta.bit_count = bit_count as u32;
    meta.format = FORMAT_RGBA;
    meta.has_explicit_alpha = if has_explicit_alpha { 1 } else { 0 };
    DECODE_OK_RGBA
}

#[inline]
fn ceil_log2_u8(color_count: u8) -> u32 {
    if color_count <= 1 {
        return 0;
    }
    32 - ((color_count - 1) as u32).leading_zeros()
}

pub fn parse_icondir_slice(data: &[u8], out: &mut [DirEntryOut]) -> usize {
    if data.len() < 6 {
        return 0;
    }
    let reserved = read_u16_le(data, 0);
    let kind = read_u16_le(data, 2);
    if reserved != 0 || (kind != 1 && kind != 2) {
        return 0;
    }
    let count = read_u16_le(data, 4) as usize;
    let mut written = 0usize;
    let mut i = 0usize;
    while i < count && written < out.len() {
        let off = 6 + i * 16;
        if off + 16 > data.len() {
            break;
        }
        let width = if data[off] == 0 { 256 } else { data[off] as u32 };
        let height = if data[off + 1] == 0 { 256 } else { data[off + 1] as u32 };
        let color_count = data[off + 2];
        let planes = read_u16_le(data, off + 4) as u32;
        let raw_bit_count = read_u16_le(data, off + 6) as u32;
        let bit_count = if raw_bit_count > 0 {
            raw_bit_count
        } else if color_count > 0 {
            ceil_log2_u8(color_count)
        } else {
            0
        };
        let data_size = read_u32_le(data, off + 8);
        let data_offset = read_u32_le(data, off + 12);
        if data_size >= 12 && (data_offset as usize).saturating_add(data_size as usize) <= data.len() {
            out[written] = DirEntryOut {
                width,
                height,
                color_count: color_count as u32,
                bit_count,
                id_or_planes: planes,
                data_size,
                data_offset,
                original_index: i as u32,
            };
            written += 1;
        }
        i += 1;
    }
    written
}

pub fn parse_grpicondir_slice(data: &[u8], out: &mut [DirEntryOut]) -> usize {
    if data.len() < 6 {
        return 0;
    }
    let count = read_u16_le(data, 4) as usize;
    if count == 0 {
        return 0;
    }
    let mut written = 0usize;
    let mut i = 0usize;
    while i < count && written < out.len() {
        let off = 6 + i * 14;
        if off + 14 > data.len() {
            break;
        }
        let width = if data[off] == 0 { 256 } else { data[off] as u32 };
        let height = if data[off + 1] == 0 { 256 } else { data[off + 1] as u32 };
        let color_count = data[off + 2];
        let raw_bit_count = read_u16_le(data, off + 6) as u32;
        let bit_count = if raw_bit_count > 0 {
            raw_bit_count
        } else if color_count > 0 {
            ceil_log2_u8(color_count)
        } else {
            0
        };
        let data_size = read_u32_le(data, off + 8);
        let id = read_u16_le(data, off + 12) as u32;
        out[written] = DirEntryOut {
            width,
            height,
            color_count: color_count as u32,
            bit_count,
            id_or_planes: id,
            data_size,
            data_offset: 0,
            original_index: i as u32,
        };
        written += 1;
        i += 1;
    }
    written
}

#[inline]
fn effective_colors(e: &DirEntryOut) -> u32 {
    if e.color_count > 0 {
        e.color_count
    } else {
        1u32 << core::cmp::min(e.bit_count, 24)
    }
}

pub fn select_best_dir_entry(entries: &[DirEntryOut], desired_size: u32, max_bit_count: u32) -> i32 {
    if entries.is_empty() {
        return -1;
    }
    let has_exact_size = desired_size > 0
        && entries
            .iter()
            .any(|e| e.width == desired_size && e.height == desired_size);
    let has_depth_fit = max_bit_count > 0
        && entries.iter().any(|e| {
            (!has_exact_size || (e.width == desired_size && e.height == desired_size))
                && e.bit_count <= max_bit_count
        });

    let mut best_idx: Option<usize> = None;
    let mut i = 0usize;
    while i < entries.len() {
        let cand = &entries[i];
        if has_exact_size && (cand.width != desired_size || cand.height != desired_size) {
            i += 1;
            continue;
        }
        if has_depth_fit && cand.bit_count > max_bit_count {
            i += 1;
            continue;
        }
        let is_better = match best_idx {
            None => true,
            Some(bi) => {
                let best = &entries[bi];
                if cand.bit_count != best.bit_count {
                    cand.bit_count > best.bit_count
                } else {
                    let cc = effective_colors(cand);
                    let bc = effective_colors(best);
                    if cc != bc {
                        cc > bc
                    } else {
                        let ca = cand.width.saturating_mul(cand.height);
                        let ba = best.width.saturating_mul(best.height);
                        if ca != ba {
                            ca > ba
                        } else {
                            cand.id_or_planes < best.id_or_planes
                        }
                    }
                }
            }
        };
        if is_better {
            best_idx = Some(i);
        }
        i += 1;
    }

    match best_idx {
        Some(idx) => idx as i32,
        None => -1,
    }
}

// --- C ABI exports for wasm32 ---

#[unsafe(no_mangle)]
pub extern "C" fn ico_get_version() -> u32 {
    ICO_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_in_buf_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_in_buf_cap() -> u32 {
    IN_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_rgba_ptr() -> *const u8 {
    core::ptr::addr_of!(OUT_RGBA) as *const u8
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_rgba_cap() -> u32 {
    OUT_RGBA_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_dir_entries_ptr() -> *const DirEntryOut {
    core::ptr::addr_of!(DIR_ENTRIES) as *const DirEntryOut
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_width() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).width }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_height() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).height }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_bit_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).bit_count }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_hotspot_x() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).hotspot_x }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_hotspot_y() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).hotspot_y }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_format() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).format }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_out_has_explicit_alpha() -> u32 {
    unsafe { (*core::ptr::addr_of!(META)).has_explicit_alpha }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_decode_icon_payload(in_len: u32) -> u32 {
    let len = in_len as usize;
    if len > IN_BUF_CAP {
        return DECODE_FALLBACK;
    }
    unsafe {
        let input = core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, len);
        let out_rgba = &mut *core::ptr::addr_of_mut!(OUT_RGBA);
        let meta = &mut *core::ptr::addr_of_mut!(META);
        decode_icon_payload_slice(input, out_rgba, meta)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_decode_cursor_payload(in_len: u32) -> u32 {
    let len = in_len as usize;
    if len > IN_BUF_CAP {
        return DECODE_FALLBACK;
    }
    unsafe {
        let input = core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, len);
        let out_rgba = &mut *core::ptr::addr_of_mut!(OUT_RGBA);
        let meta = &mut *core::ptr::addr_of_mut!(META);
        decode_cursor_payload_slice(input, out_rgba, meta)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_decode_icon_dib_with_mask(in_len: u32) -> u32 {
    let len = in_len as usize;
    if len > IN_BUF_CAP {
        return DECODE_FALLBACK;
    }
    unsafe {
        let input = core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, len);
        let out_rgba = &mut *core::ptr::addr_of_mut!(OUT_RGBA);
        let meta = &mut *core::ptr::addr_of_mut!(META);
        decode_icon_dib_with_mask_slice(input, out_rgba, meta)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_decode_dib_to_rgba(in_len: u32, is_icon_xor_mask: u32) -> u32 {
    let len = in_len as usize;
    if len > IN_BUF_CAP {
        return DECODE_FALLBACK;
    }
    unsafe {
        let input = core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, len);
        let out_rgba = &mut *core::ptr::addr_of_mut!(OUT_RGBA);
        let meta = &mut *core::ptr::addr_of_mut!(META);
        *meta = DecodeMeta::zeroed();
        match decode_dib_internal(input, is_icon_xor_mask != 0, out_rgba) {
            DibDecodeStatus::Ok(m) => {
                meta.width = m.width as u32;
                meta.height = m.height as u32;
                meta.bit_count = m.bit_count as u32;
                meta.format = FORMAT_RGBA;
                meta.has_explicit_alpha = if m.has_explicit_alpha { 1 } else { 0 };
                DECODE_OK_RGBA
            }
            DibDecodeStatus::Fallback => DECODE_FALLBACK,
            DibDecodeStatus::Err => DECODE_ERR,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_parse_icondir(in_len: u32) -> u32 {
    let len = in_len as usize;
    if len > IN_BUF_CAP {
        return 0;
    }
    unsafe {
        let input = core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, len);
        let out = &mut *core::ptr::addr_of_mut!(DIR_ENTRIES);
        parse_icondir_slice(input, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_parse_grpicondir(in_len: u32) -> u32 {
    let len = in_len as usize;
    if len > IN_BUF_CAP {
        return 0;
    }
    unsafe {
        let input = core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, len);
        let out = &mut *core::ptr::addr_of_mut!(DIR_ENTRIES);
        parse_grpicondir_slice(input, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ico_select_best_dir_entry(count: u32, desired_size: u32, max_bit_count: u32) -> i32 {
    let n = core::cmp::min(count as usize, MAX_DIR_ENTRIES);
    unsafe {
        let entries = core::slice::from_raw_parts(core::ptr::addr_of!(DIR_ENTRIES) as *const DirEntryOut, n);
        select_best_dir_entry(entries, desired_size, max_bit_count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_2x2_32bpp_icon(with_alpha: bool) -> Vec<u8> {
        let mut buf = vec![0u8; 40 + 16 + 8];
        buf[0..4].copy_from_slice(&40u32.to_le_bytes());
        buf[4..8].copy_from_slice(&2i32.to_le_bytes());
        buf[8..12].copy_from_slice(&4i32.to_le_bytes()); // 2 * 2
        buf[12..14].copy_from_slice(&1u16.to_le_bytes());
        buf[14..16].copy_from_slice(&32u16.to_le_bytes());
        buf[16..20].copy_from_slice(&0u32.to_le_bytes());

        let a = if with_alpha { 0x80 } else { 0x00 };
        // Bottom row (y=1): red, green
        buf[40..48].copy_from_slice(&[0x00, 0x00, 0xff, a, 0x00, 0xff, 0x00, a]);
        // Top row (y=0): blue, white
        buf[48..56].copy_from_slice(&[0xff, 0x00, 0x00, a, 0xff, 0xff, 0xff, a]);
        // AND mask: row 0 (y=1) opaque, row 1 (y=0) pixel (1,0) transparent
        buf[56] = 0x00;
        buf[60] = 0x40;
        buf
    }

    #[test]
    fn decode_32bpp_zero_alpha_applies_and_mask() {
        let data = make_2x2_32bpp_icon(false);
        let mut out = vec![0u8; 64];
        let mut meta = DecodeMeta::zeroed();
        assert_eq!(decode_icon_payload_slice(&data, &mut out, &mut meta), DECODE_OK_RGBA);
        assert_eq!(meta.width, 2);
        assert_eq!(meta.height, 2);
        assert_eq!(meta.has_explicit_alpha, 0);
        // (0,0) blue opaque
        assert_eq!(&out[0..4], &[0, 0, 255, 255]);
        // (1,0) white transparent via AND mask
        assert_eq!(&out[4..8], &[255, 255, 255, 0]);
        // (0,1) red opaque
        assert_eq!(&out[8..12], &[255, 0, 0, 255]);
        // (1,1) green opaque
        assert_eq!(&out[12..16], &[0, 255, 0, 255]);
    }

    #[test]
    fn decode_32bpp_explicit_alpha_skips_and_mask() {
        let data = make_2x2_32bpp_icon(true);
        let mut out = vec![0u8; 64];
        let mut meta = DecodeMeta::zeroed();
        assert_eq!(decode_icon_payload_slice(&data, &mut out, &mut meta), DECODE_OK_RGBA);
        assert_eq!(meta.has_explicit_alpha, 1);
        assert_eq!(&out[4..8], &[255, 255, 255, 0x80]);
    }

    #[test]
    fn decode_cursor_hotspot_and_payload() {
        let icon = make_2x2_32bpp_icon(false);
        let mut cur = vec![0u8; 4 + icon.len()];
        cur[0..2].copy_from_slice(&7u16.to_le_bytes());
        cur[2..4].copy_from_slice(&11u16.to_le_bytes());
        cur[4..].copy_from_slice(&icon);
        let mut out = vec![0u8; 64];
        let mut meta = DecodeMeta::zeroed();
        assert_eq!(decode_cursor_payload_slice(&cur, &mut out, &mut meta), DECODE_OK_RGBA);
        assert_eq!(meta.hotspot_x, 7);
        assert_eq!(meta.hotspot_y, 11);
        assert_eq!(meta.width, 2);
        assert_eq!(meta.height, 2);
        assert_eq!(out[7], 0);
    }

    #[test]
    fn decode_png_icon_payload() {
        let mut png = vec![0u8; 45];
        png[0..8].copy_from_slice(&PNG_MAGIC);
        png[8..12].copy_from_slice(&13u32.to_be_bytes());
        png[12..16].copy_from_slice(b"IHDR");
        png[16..20].copy_from_slice(&48u32.to_be_bytes());
        png[20..24].copy_from_slice(&48u32.to_be_bytes());
        let mut out = vec![0u8; 64];
        let mut meta = DecodeMeta::zeroed();
        assert_eq!(decode_icon_payload_slice(&png, &mut out, &mut meta), DECODE_OK_PNG);
        assert_eq!(meta.width, 48);
        assert_eq!(meta.height, 48);
        assert_eq!(meta.format, FORMAT_PNG);
    }

    #[test]
    fn parse_and_select_grpicondir_prefers_depth_and_colors() {
        let mut grp = vec![0u8; 6 + 3 * 14];
        grp[0..2].copy_from_slice(&0u16.to_le_bytes());
        grp[2..4].copy_from_slice(&1u16.to_le_bytes());
        grp[4..6].copy_from_slice(&3u16.to_le_bytes());
        // Entry 0: 32x32, 8 colors, 4bpp, id 1
        grp[6] = 32;
        grp[7] = 32;
        grp[8] = 8;
        grp[12..14].copy_from_slice(&4u16.to_le_bytes());
        grp[18..20].copy_from_slice(&1u16.to_le_bytes());
        // Entry 1: 32x32, 16 colors, 4bpp, id 2
        grp[20] = 32;
        grp[21] = 32;
        grp[22] = 16;
        grp[26..28].copy_from_slice(&4u16.to_le_bytes());
        grp[32..34].copy_from_slice(&2u16.to_le_bytes());
        // Entry 2: 16x16, 0 colors, 32bpp, id 3
        grp[34] = 16;
        grp[35] = 16;
        grp[36] = 0;
        grp[40..42].copy_from_slice(&32u16.to_le_bytes());
        grp[46..48].copy_from_slice(&3u16.to_le_bytes());

        let mut entries = [DirEntryOut::zeroed(); 8];
        let n = parse_grpicondir_slice(&grp, &mut entries);
        assert_eq!(n, 3);
        // Primary selection (no size constraint): picks 32bpp (index 2)
        assert_eq!(select_best_dir_entry(&entries[..n], 0, 0), 2);
        // Size 32 requested: picks 16-color VGA over 8-color EGA (index 1)
        assert_eq!(select_best_dir_entry(&entries[..n], 32, 32), 1);
    }

    #[test]
    fn malformed_inputs_return_err() {
        let mut out = vec![0u8; 64];
        let mut meta = DecodeMeta::zeroed();
        assert_eq!(decode_icon_payload_slice(&[], &mut out, &mut meta), DECODE_ERR);
        assert_eq!(decode_cursor_payload_slice(&[0u8; 10], &mut out, &mut meta), DECODE_ERR);
        assert_eq!(decode_icon_dib_with_mask_slice(&[0u8; 11], &mut out, &mut meta), DECODE_ERR);
    }
}
