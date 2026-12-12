//! Windows Imaging Component (`windowscodecs.dll`).
//!
//! Pure-Rust zero-dependency implementation of `WicImagingFactory`, pixel format
//! conversion (`BGRA32`, `RGBA32`, `BGR24`, `RGB24`, `Gray8`, `PBGRA32`),
//! `WicBitmapScaler` (nearest/bilinear), `WicBitmapClipper`,
//! `WicBitmapFlipRotator`, and binary encoders/decoders for BMP (24/32bpp),
//! ICO (multi-entry DIB and PNG), and PNG (IHDR/IDAT stored DEFLATE/IEND with
//! exact CRC32 and Adler-32).

use std::fmt;

/// Standard 8-byte PNG file signature.
pub const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Error returned by WIC imaging operations and codecs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WicError {
    InvalidDimensions { width: u32, height: u32 },
    BufferSizeMismatch { expected: usize, actual: usize },
    OutOfBounds(&'static str),
    UnsupportedFormat(&'static str),
    InvalidBmp(&'static str),
    InvalidIco(&'static str),
    InvalidPng(&'static str),
    CrcMismatch { expected: u32, actual: u32 },
    Adler32Mismatch { expected: u32, actual: u32 },
}

impl fmt::Display for WicError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDimensions { width, height } => {
                write!(f, "invalid bitmap dimensions: {width}x{height}")
            }
            Self::BufferSizeMismatch { expected, actual } => {
                write!(f, "buffer size mismatch: expected {expected}, got {actual}")
            }
            Self::OutOfBounds(msg) => write!(f, "WIC out of bounds: {msg}"),
            Self::UnsupportedFormat(msg) => write!(f, "unsupported WIC format: {msg}"),
            Self::InvalidBmp(msg) => write!(f, "invalid BMP stream: {msg}"),
            Self::InvalidIco(msg) => write!(f, "invalid ICO stream: {msg}"),
            Self::InvalidPng(msg) => write!(f, "invalid PNG stream: {msg}"),
            Self::CrcMismatch { expected, actual } => {
                write!(f, "PNG CRC32 mismatch: expected 0x{expected:08x}, got 0x{actual:08x}")
            }
            Self::Adler32Mismatch { expected, actual } => {
                write!(f, "zlib Adler-32 mismatch: expected 0x{expected:08x}, got 0x{actual:08x}")
            }
        }
    }
}

impl std::error::Error for WicError {}

/// Pixel formats supported by `WicImagingFactory`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WicPixelFormat {
    Bgra32,
    Rgba32,
    Bgr24,
    Rgb24,
    Gray8,
    Pbgra32,
}

impl WicPixelFormat {
    pub const fn bytes_per_pixel(self) -> usize {
        match self {
            Self::Bgra32 | Self::Rgba32 | Self::Pbgra32 => 4,
            Self::Bgr24 | Self::Rgb24 => 3,
            Self::Gray8 => 1,
        }
    }

    pub const fn bits_per_pixel(self) -> u16 {
        (self.bytes_per_pixel() * 8) as u16
    }
}

/// In-memory bitmap (`IWICBitmap`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WicBitmap {
    pub width: u32,
    pub height: u32,
    pub format: WicPixelFormat,
    pub stride: u32,
    pub data: Vec<u8>,
}

impl WicBitmap {
    pub fn new(width: u32, height: u32, format: WicPixelFormat) -> Result<Self, WicError> {
        if width == 0 || height == 0 {
            return Err(WicError::InvalidDimensions { width, height });
        }
        let bpp = format.bytes_per_pixel();
        let stride = (width as usize)
            .checked_mul(bpp)
            .ok_or(WicError::InvalidDimensions { width, height })?;
        let total = stride
            .checked_mul(height as usize)
            .ok_or(WicError::InvalidDimensions { width, height })?;
        Ok(Self {
            width,
            height,
            format,
            stride: stride as u32,
            data: vec![0u8; total],
        })
    }

    pub fn from_raw(
        width: u32,
        height: u32,
        format: WicPixelFormat,
        data: Vec<u8>,
    ) -> Result<Self, WicError> {
        if width == 0 || height == 0 {
            return Err(WicError::InvalidDimensions { width, height });
        }
        let bpp = format.bytes_per_pixel();
        let stride = (width as usize)
            .checked_mul(bpp)
            .ok_or(WicError::InvalidDimensions { width, height })?;
        let expected = stride
            .checked_mul(height as usize)
            .ok_or(WicError::InvalidDimensions { width, height })?;
        if data.len() != expected {
            return Err(WicError::BufferSizeMismatch {
                expected,
                actual: data.len(),
            });
        }
        Ok(Self {
            width,
            height,
            format,
            stride: stride as u32,
            data,
        })
    }

    /// Reads pixel `(x, y)` decoded to straight `[R, G, B, A]`.
    pub fn get_pixel_rgba(&self, x: u32, y: u32) -> Result<[u8; 4], WicError> {
        if x >= self.width || y >= self.height {
            return Err(WicError::OutOfBounds("pixel coordinate out of range"));
        }
        let bpp = self.format.bytes_per_pixel();
        let idx = (y as usize) * (self.stride as usize) + (x as usize) * bpp;
        Ok(decode_pixel_to_rgba(&self.data[idx..idx + bpp], self.format))
    }

    /// Writes straight `[R, G, B, A]` pixel at `(x, y)`, encoding into `self.format`.
    pub fn set_pixel_rgba(&mut self, x: u32, y: u32, rgba: [u8; 4]) -> Result<(), WicError> {
        if x >= self.width || y >= self.height {
            return Err(WicError::OutOfBounds("pixel coordinate out of range"));
        }
        let bpp = self.format.bytes_per_pixel();
        let idx = (y as usize) * (self.stride as usize) + (x as usize) * bpp;
        encode_rgba_to_pixel(rgba, self.format, &mut self.data[idx..idx + bpp]);
        Ok(())
    }
}

#[inline]
fn premultiply_channel(c: u8, a: u8) -> u8 {
    ((u16::from(c) * u16::from(a) + 127) / 255) as u8
}

#[inline]
fn unpremultiply_channel(c_pre: u8, a: u8) -> u8 {
    if a == 0 {
        0
    } else {
        (((u32::from(c_pre) * 255) + u32::from(a / 2)) / u32::from(a)).min(255) as u8
    }
}

#[inline]
fn rgb_to_gray8(r: u8, g: u8, b: u8) -> u8 {
    ((77 * u32::from(r) + 150 * u32::from(g) + 29 * u32::from(b) + 128) >> 8) as u8
}

#[inline]
fn decode_pixel_to_rgba(src: &[u8], fmt: WicPixelFormat) -> [u8; 4] {
    match fmt {
        WicPixelFormat::Rgba32 => [src[0], src[1], src[2], src[3]],
        WicPixelFormat::Bgra32 => [src[2], src[1], src[0], src[3]],
        WicPixelFormat::Rgb24 => [src[0], src[1], src[2], 255],
        WicPixelFormat::Bgr24 => [src[2], src[1], src[0], 255],
        WicPixelFormat::Gray8 => [src[0], src[0], src[0], 255],
        WicPixelFormat::Pbgra32 => {
            let a = src[3];
            [
                unpremultiply_channel(src[2], a),
                unpremultiply_channel(src[1], a),
                unpremultiply_channel(src[0], a),
                a,
            ]
        }
    }
}

#[inline]
fn encode_rgba_to_pixel(rgba: [u8; 4], fmt: WicPixelFormat, dst: &mut [u8]) {
    let [r, g, b, a] = rgba;
    match fmt {
        WicPixelFormat::Rgba32 => {
            dst[0] = r;
            dst[1] = g;
            dst[2] = b;
            dst[3] = a;
        }
        WicPixelFormat::Bgra32 => {
            dst[0] = b;
            dst[1] = g;
            dst[2] = r;
            dst[3] = a;
        }
        WicPixelFormat::Rgb24 => {
            dst[0] = r;
            dst[1] = g;
            dst[2] = b;
        }
        WicPixelFormat::Bgr24 => {
            dst[0] = b;
            dst[1] = g;
            dst[2] = r;
        }
        WicPixelFormat::Gray8 => {
            dst[0] = rgb_to_gray8(r, g, b);
        }
        WicPixelFormat::Pbgra32 => {
            dst[0] = premultiply_channel(b, a);
            dst[1] = premultiply_channel(g, a);
            dst[2] = premultiply_channel(r, a);
            dst[3] = a;
        }
    }
}

/// Pixel format converter (`IWICFormatConverter`).
pub struct WicFormatConverter;

impl WicFormatConverter {
    pub fn convert(src: &WicBitmap, dst_format: WicPixelFormat) -> Result<WicBitmap, WicError> {
        if src.format == dst_format {
            return Ok(src.clone());
        }
        let mut out = WicBitmap::new(src.width, src.height, dst_format)?;
        let src_bpp = src.format.bytes_per_pixel();
        let dst_bpp = dst_format.bytes_per_pixel();
        for y in 0..src.height as usize {
            let src_row = &src.data[y * src.stride as usize..];
            let dst_row = &mut out.data[y * out.stride as usize..];
            for x in 0..src.width as usize {
                let rgba = decode_pixel_to_rgba(
                    &src_row[x * src_bpp..x * src_bpp + src_bpp],
                    src.format,
                );
                encode_rgba_to_pixel(
                    rgba,
                    dst_format,
                    &mut dst_row[x * dst_bpp..x * dst_bpp + dst_bpp],
                );
            }
        }
        Ok(out)
    }
}

/// Bitmap scaling interpolation mode (`WICBitmapInterpolationMode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WicBitmapInterpolationMode {
    NearestNeighbor,
    Bilinear,
}

/// Bitmap scaler (`IWICBitmapScaler`).
pub struct WicBitmapScaler;

impl WicBitmapScaler {
    pub fn scale(
        src: &WicBitmap,
        new_width: u32,
        new_height: u32,
        mode: WicBitmapInterpolationMode,
    ) -> Result<WicBitmap, WicError> {
        if new_width == 0 || new_height == 0 {
            return Err(WicError::InvalidDimensions {
                width: new_width,
                height: new_height,
            });
        }
        let mut out = WicBitmap::new(new_width, new_height, src.format)?;
        match mode {
            WicBitmapInterpolationMode::NearestNeighbor => {
                for y in 0..new_height {
                    let sy = ((u64::from(y) * u64::from(src.height)) / u64::from(new_height))
                        .min(u64::from(src.height - 1)) as u32;
                    for x in 0..new_width {
                        let sx = ((u64::from(x) * u64::from(src.width)) / u64::from(new_width))
                            .min(u64::from(src.width - 1)) as u32;
                        let px = src.get_pixel_rgba(sx, sy)?;
                        out.set_pixel_rgba(x, y, px)?;
                    }
                }
            }
            WicBitmapInterpolationMode::Bilinear => {
                let scale_x = if new_width > 1 {
                    (src.width - 1) as f64 / (new_width - 1) as f64
                } else {
                    0.0
                };
                let scale_y = if new_height > 1 {
                    (src.height - 1) as f64 / (new_height - 1) as f64
                } else {
                    0.0
                };
                for y in 0..new_height {
                    let fy = (y as f64) * scale_y;
                    let y0 = (fy.floor() as u32).min(src.height - 1);
                    let y1 = (y0 + 1).min(src.height - 1);
                    let wy = fy - (y0 as f64);
                    for x in 0..new_width {
                        let fx = (x as f64) * scale_x;
                        let x0 = (fx.floor() as u32).min(src.width - 1);
                        let x1 = (x0 + 1).min(src.width - 1);
                        let wx = fx - (x0 as f64);

                        let p00 = src.get_pixel_rgba(x0, y0)?;
                        let p10 = src.get_pixel_rgba(x1, y0)?;
                        let p01 = src.get_pixel_rgba(x0, y1)?;
                        let p11 = src.get_pixel_rgba(x1, y1)?;

                        let mut blended = [0u8; 4];
                        for c in 0..4 {
                            let top = (p00[c] as f64) * (1.0 - wx) + (p10[c] as f64) * wx;
                            let bot = (p01[c] as f64) * (1.0 - wx) + (p11[c] as f64) * wx;
                            let val = top * (1.0 - wy) + bot * wy;
                            blended[c] = val.round().clamp(0.0, 255.0) as u8;
                        }
                        out.set_pixel_rgba(x, y, blended)?;
                    }
                }
            }
        }
        Ok(out)
    }
}

/// Rectangle for `WicBitmapClipper` (`WICRect`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WicRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Sub-rectangle clipper (`IWICBitmapClipper`).
pub struct WicBitmapClipper;

impl WicBitmapClipper {
    pub fn clip(src: &WicBitmap, rect: WicRect) -> Result<WicBitmap, WicError> {
        if rect.width == 0 || rect.height == 0 {
            return Err(WicError::InvalidDimensions {
                width: rect.width,
                height: rect.height,
            });
        }
        if rect.x.saturating_add(rect.width) > src.width
            || rect.y.saturating_add(rect.height) > src.height
        {
            return Err(WicError::OutOfBounds("clip rectangle exceeds source bitmap"));
        }
        let mut out = WicBitmap::new(rect.width, rect.height, src.format)?;
        let bpp = src.format.bytes_per_pixel();
        let row_bytes = (rect.width as usize) * bpp;
        for row in 0..rect.height as usize {
            let src_off = ((rect.y as usize) + row) * (src.stride as usize) + (rect.x as usize) * bpp;
            let dst_off = row * (out.stride as usize);
            out.data[dst_off..dst_off + row_bytes]
                .copy_from_slice(&src.data[src_off..src_off + row_bytes]);
        }
        Ok(out)
    }
}

/// Transform options for `WicBitmapFlipRotator` (`WICBitmapTransformOptions`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WicBitmapTransformOptions {
    Rotate0,
    Rotate90,
    Rotate180,
    Rotate270,
    FlipHorizontal,
    FlipVertical,
}

/// Bitmap flip and rotation transform (`IWICBitmapFlipRotator`).
pub struct WicBitmapFlipRotator;

impl WicBitmapFlipRotator {
    pub fn transform(
        src: &WicBitmap,
        option: WicBitmapTransformOptions,
    ) -> Result<WicBitmap, WicError> {
        let (out_w, out_h) = match option {
            WicBitmapTransformOptions::Rotate90 | WicBitmapTransformOptions::Rotate270 => {
                (src.height, src.width)
            }
            _ => (src.width, src.height),
        };
        let mut out = WicBitmap::new(out_w, out_h, src.format)?;
        for y in 0..src.height {
            for x in 0..src.width {
                let px = src.get_pixel_rgba(x, y)?;
                let (dx, dy) = match option {
                    WicBitmapTransformOptions::Rotate0 => (x, y),
                    WicBitmapTransformOptions::Rotate90 => (src.height - 1 - y, x),
                    WicBitmapTransformOptions::Rotate180 => {
                        (src.width - 1 - x, src.height - 1 - y)
                    }
                    WicBitmapTransformOptions::Rotate270 => (y, src.width - 1 - x),
                    WicBitmapTransformOptions::FlipHorizontal => (src.width - 1 - x, y),
                    WicBitmapTransformOptions::FlipVertical => (x, src.height - 1 - y),
                };
                out.set_pixel_rgba(dx, dy, px)?;
            }
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------
// Checksums: exact IEEE 802.3 CRC32 and zlib Adler-32
// ---------------------------------------------------------------------------

/// Computes exact IEEE 802.3 CRC32 (polynomial `0xEDB88320`) used by PNG chunks.
pub fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// Computes exact zlib Adler-32 checksum (`MOD_ADLER = 65521`).
pub fn adler32(bytes: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65521;
    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &b in bytes {
        s1 = (s1 + u32::from(b)) % MOD_ADLER;
        s2 = (s2 + s1) % MOD_ADLER;
    }
    (s2 << 16) | s1
}

// ---------------------------------------------------------------------------
// BMP Codec (24bpp / 32bpp, bottom-up & top-down)
// ---------------------------------------------------------------------------

/// Encodes a `WicBitmap` as a 24bpp (`BGR24`) or 32bpp (`BGRA32`) BMP image.
pub fn encode_bmp(bitmap: &WicBitmap, bpp32: bool) -> Result<Vec<u8>, WicError> {
    let target_fmt = if bpp32 {
        WicPixelFormat::Bgra32
    } else {
        WicPixelFormat::Bgr24
    };
    let converted = WicFormatConverter::convert(bitmap, target_fmt)?;
    let bpp = if bpp32 { 4usize } else { 3usize };
    let row_unpadded = (converted.width as usize) * bpp;
    let row_padded = (row_unpadded + 3) & !3;
    let pixel_bytes = row_padded * (converted.height as usize);
    let file_size = 14 + 40 + pixel_bytes;

    let mut out = Vec::with_capacity(file_size);
    // BITMAPFILEHEADER (14 bytes)
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(file_size as u32).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());

    // BITMAPINFOHEADER (40 bytes)
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(converted.width as i32).to_le_bytes());
    out.extend_from_slice(&(converted.height as i32).to_le_bytes()); // bottom-up
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&((bpp * 8) as u16).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI X
    out.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI Y
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    let pad_len = row_padded - row_unpadded;
    for y in (0..converted.height as usize).rev() {
        let off = y * (converted.stride as usize);
        out.extend_from_slice(&converted.data[off..off + row_unpadded]);
        for _ in 0..pad_len {
            out.push(0);
        }
    }
    Ok(out)
}

/// Decodes a 24bpp or 32bpp uncompressed BMP image.
pub fn decode_bmp(bytes: &[u8]) -> Result<WicBitmap, WicError> {
    if bytes.len() < 54 || &bytes[0..2] != b"BM" {
        return Err(WicError::InvalidBmp("missing BM header or truncated file"));
    }
    let pixel_offset = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]) as usize;
    let header_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
    if header_size < 40 {
        return Err(WicError::InvalidBmp("unsupported DIB header size"));
    }
    let width_i = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
    let height_i = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
    let bit_count = u16::from_le_bytes([bytes[28], bytes[29]]);
    let compression = u32::from_le_bytes([bytes[30], bytes[31], bytes[32], bytes[33]]);

    if width_i <= 0 || height_i == 0 {
        return Err(WicError::InvalidBmp("invalid BMP width or height"));
    }
    let top_down = height_i < 0;
    let width = width_i as u32;
    let height = height_i.unsigned_abs();
    if compression != 0 && !(compression == 3 && bit_count == 32) {
        return Err(WicError::InvalidBmp("only BI_RGB (and 32bpp BI_BITFIELDS) BMP supported"));
    }
    let (format, bpp) = match bit_count {
        24 => (WicPixelFormat::Bgr24, 3usize),
        32 => (WicPixelFormat::Bgra32, 4usize),
        _ => return Err(WicError::InvalidBmp("only 24bpp and 32bpp BMP supported")),
    };

    let row_unpadded = (width as usize) * bpp;
    let row_padded = (row_unpadded + 3) & !3;
    let required = pixel_offset
        .checked_add(row_padded.saturating_mul(height as usize))
        .ok_or(WicError::InvalidBmp("pixel buffer overflow"))?;
    if required > bytes.len() {
        return Err(WicError::InvalidBmp("truncated BMP pixel data"));
    }

    let mut out = WicBitmap::new(width, height, format)?;
    for row in 0..height as usize {
        let src_row = if top_down {
            row
        } else {
            (height as usize) - 1 - row
        };
        let src_off = pixel_offset + src_row * row_padded;
        let dst_off = row * (out.stride as usize);
        out.data[dst_off..dst_off + row_unpadded]
            .copy_from_slice(&bytes[src_off..src_off + row_unpadded]);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// PNG Codec (IHDR + IDAT uncompressed/stored DEFLATE + IEND, CRC32 + Adler-32)
// ---------------------------------------------------------------------------

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(payload);
    let mut crc_input = Vec::with_capacity(4 + payload.len());
    crc_input.extend_from_slice(chunk_type);
    crc_input.extend_from_slice(payload);
    let crc = crc32_ieee(&crc_input);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn zlib_compress_stored(raw: &[u8]) -> Vec<u8> {
    // Zlib header: CMF=0x78 (DEFLATE, 32K window), FLG=0x01 (FCHECK makes (0x78*256+0x01)%31==0).
    let mut out = Vec::with_capacity(raw.len() + (raw.len() / 65535 + 1) * 5 + 6);
    out.push(0x78);
    out.push(0x01);

    if raw.is_empty() {
        out.push(0x01); // BFINAL=1, BTYPE=00 (stored)
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(!0u16).to_le_bytes());
    } else {
        let mut offset = 0usize;
        while offset < raw.len() {
            let chunk_len = (raw.len() - offset).min(65535);
            let is_final = offset + chunk_len == raw.len();
            out.push(if is_final { 0x01 } else { 0x00 });
            let len16 = chunk_len as u16;
            let nlen16 = !len16;
            out.extend_from_slice(&len16.to_le_bytes());
            out.extend_from_slice(&nlen16.to_le_bytes());
            out.extend_from_slice(&raw[offset..offset + chunk_len]);
            offset += chunk_len;
        }
    }

    let adler = adler32(raw);
    out.extend_from_slice(&adler.to_be_bytes());
    out
}

fn zlib_decompress_stored(zlib: &[u8]) -> Result<Vec<u8>, WicError> {
    if zlib.len() < 6 {
        return Err(WicError::InvalidPng("zlib stream shorter than 6 bytes"));
    }
    let cmf = zlib[0];
    let flg = zlib[1];
    if (cmf & 0x0F) != 8 {
        return Err(WicError::InvalidPng("unsupported zlib compression method"));
    }
    if ((u16::from(cmf) * 256 + u16::from(flg)) % 31) != 0 {
        return Err(WicError::InvalidPng("invalid zlib header FCHECK"));
    }
    if (flg & 0x20) != 0 {
        return Err(WicError::InvalidPng("preset zlib dictionary not supported"));
    }

    let mut pos = 2usize;
    let payload_limit = zlib.len() - 4;
    let mut out = Vec::new();
    loop {
        if pos >= payload_limit {
            return Err(WicError::InvalidPng("unexpected EOF in DEFLATE stream"));
        }
        let header = zlib[pos];
        pos += 1;
        let bfinal = (header & 0x01) != 0;
        let btype = (header >> 1) & 0x03;
        if btype != 0 {
            return Err(WicError::InvalidPng(
                "only uncompressed/stored DEFLATE blocks (BTYPE=00) are supported",
            ));
        }
        if pos + 4 > payload_limit {
            return Err(WicError::InvalidPng("truncated stored DEFLATE block header"));
        }
        let len = u16::from_le_bytes([zlib[pos], zlib[pos + 1]]) as usize;
        let nlen = u16::from_le_bytes([zlib[pos + 2], zlib[pos + 3]]);
        pos += 4;
        if (len as u16) != !nlen {
            return Err(WicError::InvalidPng("stored DEFLATE LEN/NLEN mismatch"));
        }
        if pos + len > payload_limit {
            return Err(WicError::InvalidPng("stored DEFLATE block truncated"));
        }
        out.extend_from_slice(&zlib[pos..pos + len]);
        pos += len;
        if bfinal {
            break;
        }
    }

    let expected_adler = u32::from_be_bytes([
        zlib[zlib.len() - 4],
        zlib[zlib.len() - 3],
        zlib[zlib.len() - 2],
        zlib[zlib.len() - 1],
    ]);
    let actual_adler = adler32(&out);
    if actual_adler != expected_adler {
        return Err(WicError::Adler32Mismatch {
            expected: expected_adler,
            actual: actual_adler,
        });
    }
    Ok(out)
}

/// Encodes a `WicBitmap` into a spec-compliant PNG using stored DEFLATE blocks,
/// exact IEEE CRC32 chunk checksums, and zlib Adler-32.
pub fn encode_png(bitmap: &WicBitmap) -> Result<Vec<u8>, WicError> {
    let (color_type, converted) = match bitmap.format {
        WicPixelFormat::Gray8 => (0u8, bitmap.clone()),
        WicPixelFormat::Rgb24 => (2u8, bitmap.clone()),
        WicPixelFormat::Bgr24 => (2u8, WicFormatConverter::convert(bitmap, WicPixelFormat::Rgb24)?),
        WicPixelFormat::Rgba32 => (6u8, bitmap.clone()),
        WicPixelFormat::Bgra32 | WicPixelFormat::Pbgra32 => {
            (6u8, WicFormatConverter::convert(bitmap, WicPixelFormat::Rgba32)?)
        }
    };

    let row_bytes = converted.stride as usize;
    let mut raw_scanlines = Vec::with_capacity((row_bytes + 1) * (converted.height as usize));
    for y in 0..converted.height as usize {
        raw_scanlines.push(0u8); // Filter type 0 (None)
        let off = y * row_bytes;
        raw_scanlines.extend_from_slice(&converted.data[off..off + row_bytes]);
    }

    let zlib_data = zlib_compress_stored(&raw_scanlines);

    let mut out = Vec::with_capacity(64 + zlib_data.len());
    out.extend_from_slice(&PNG_SIGNATURE);

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&converted.width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&converted.height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = color_type;
    ihdr[10] = 0; // compression method: DEFLATE
    ihdr[11] = 0; // filter method: adaptive
    ihdr[12] = 0; // interlace: none
    write_png_chunk(&mut out, b"IHDR", &ihdr);
    write_png_chunk(&mut out, b"IDAT", &zlib_data);
    write_png_chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let a = i32::from(a);
    let b = i32::from(b);
    let c = i32::from(c);
    let p = a + b - c;
    let pa = (p - a).abs();
    let pb = (p - b).abs();
    let pc = (p - c).abs();
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

/// Decodes a PNG image (validating signature, every chunk CRC32, IHDR, stored
/// DEFLATE IDAT stream, Adler-32, and all 5 PNG scanline filters).
pub fn decode_png(bytes: &[u8]) -> Result<WicBitmap, WicError> {
    if bytes.len() < 8 || bytes[0..8] != PNG_SIGNATURE {
        return Err(WicError::InvalidPng("missing PNG signature"));
    }

    let mut pos = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut format: Option<WicPixelFormat> = None;
    let mut saw_ihdr = false;
    let mut saw_iend = false;
    let mut idat_bytes = Vec::new();

    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
            as usize;
        let chunk_type = [
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ];
        let data_start = pos + 8;
        let data_end = data_start
            .checked_add(len)
            .ok_or(WicError::InvalidPng("chunk length overflow"))?;
        if data_end + 4 > bytes.len() {
            return Err(WicError::InvalidPng("truncated PNG chunk"));
        }
        let payload = &bytes[data_start..data_end];
        let expected_crc = u32::from_be_bytes([
            bytes[data_end],
            bytes[data_end + 1],
            bytes[data_end + 2],
            bytes[data_end + 3],
        ]);
        let actual_crc = crc32_ieee(&bytes[pos + 4..data_end]);
        if actual_crc != expected_crc {
            return Err(WicError::CrcMismatch {
                expected: expected_crc,
                actual: actual_crc,
            });
        }
        pos = data_end + 4;

        match &chunk_type {
            b"IHDR" => {
                if payload.len() != 13 {
                    return Err(WicError::InvalidPng("IHDR must be 13 bytes"));
                }
                width = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                height = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
                let bit_depth = payload[8];
                let color_type = payload[9];
                let compression = payload[10];
                let filter = payload[11];
                let interlace = payload[12];
                if bit_depth != 8 || compression != 0 || filter != 0 || interlace != 0 {
                    return Err(WicError::InvalidPng(
                        "only 8-bit non-interlaced PNG is supported",
                    ));
                }
                format = Some(match color_type {
                    0 => WicPixelFormat::Gray8,
                    2 => WicPixelFormat::Rgb24,
                    6 => WicPixelFormat::Rgba32,
                    _ => return Err(WicError::InvalidPng("unsupported PNG color type")),
                });
                saw_ihdr = true;
            }
            b"IDAT" => {
                if !saw_ihdr {
                    return Err(WicError::InvalidPng("IDAT before IHDR"));
                }
                idat_bytes.extend_from_slice(payload);
            }
            b"IEND" => {
                saw_iend = true;
                break;
            }
            _ => {}
        }
    }

    if !saw_ihdr || !saw_iend {
        return Err(WicError::InvalidPng("missing IHDR or IEND chunk"));
    }
    let fmt = format.ok_or(WicError::InvalidPng("missing pixel format"))?;
    let bpp = fmt.bytes_per_pixel();
    let row_bytes = (width as usize) * bpp;
    let raw = zlib_decompress_stored(&idat_bytes)?;
    let expected_raw = (row_bytes + 1) * (height as usize);
    if raw.len() != expected_raw {
        return Err(WicError::InvalidPng("decompressed scanline length mismatch"));
    }

    let mut out = WicBitmap::new(width, height, fmt)?;
    let mut prev_row = vec![0u8; row_bytes];
    for y in 0..height as usize {
        let filter_type = raw[y * (row_bytes + 1)];
        let src_row = &raw[y * (row_bytes + 1) + 1..(y + 1) * (row_bytes + 1)];
        let dst_row = &mut out.data[y * row_bytes..(y + 1) * row_bytes];
        for i in 0..row_bytes {
            let x = src_row[i];
            let a = if i >= bpp { dst_row[i - bpp] } else { 0 };
            let b = prev_row[i];
            let c = if i >= bpp { prev_row[i - bpp] } else { 0 };
            dst_row[i] = match filter_type {
                0 => x,
                1 => x.wrapping_add(a),
                2 => x.wrapping_add(b),
                3 => x.wrapping_add(((u16::from(a) + u16::from(b)) / 2) as u8),
                4 => x.wrapping_add(paeth_predictor(a, b, c)),
                _ => return Err(WicError::InvalidPng("invalid PNG scanline filter type")),
            };
        }
        prev_row.copy_from_slice(dst_row);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// ICO Codec (multi-entry DIB and PNG directory)
// ---------------------------------------------------------------------------

/// Encoding payload format for an individual ICO directory entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IcoEntryEncoding {
    Dib32,
    Png,
}

/// Decoded ICO entry metadata + image.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IcoEntry {
    pub width: u32,
    pub height: u32,
    pub bit_count: u16,
    pub is_png: bool,
    pub bitmap: WicBitmap,
}

fn encode_ico_dib32(bitmap: &WicBitmap) -> Result<Vec<u8>, WicError> {
    let bgra = WicFormatConverter::convert(bitmap, WicPixelFormat::Bgra32)?;
    let w = bgra.width as usize;
    let h = bgra.height as usize;
    let xor_bytes = w * h * 4;
    let and_stride = ((w + 31) / 32) * 4;
    let and_bytes = and_stride * h;

    let mut out = Vec::with_capacity(40 + xor_bytes + and_bytes);
    // BITMAPINFOHEADER with height = 2 * h (XOR mask + AND mask).
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(bgra.width as i32).to_le_bytes());
    out.extend_from_slice(&((bgra.height * 2) as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&((xor_bytes + and_bytes) as u32).to_le_bytes());
    out.extend_from_slice(&0i32.to_le_bytes());
    out.extend_from_slice(&0i32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    // Bottom-up 32bpp BGRA XOR bitmap.
    for y in (0..h).rev() {
        let off = y * (bgra.stride as usize);
        out.extend_from_slice(&bgra.data[off..off + w * 4]);
    }
    // Bottom-up 1bpp AND mask (1 bit = transparent when alpha == 0).
    for y in (0..h).rev() {
        let mut mask_row = vec![0u8; and_stride];
        for x in 0..w {
            let alpha = bgra.data[y * (bgra.stride as usize) + x * 4 + 3];
            if alpha == 0 {
                mask_row[x / 8] |= 1 << (7 - (x % 8));
            }
        }
        out.extend_from_slice(&mask_row);
    }
    Ok(out)
}

fn decode_ico_dib(bytes: &[u8]) -> Result<WicBitmap, WicError> {
    if bytes.len() < 40 {
        return Err(WicError::InvalidIco("DIB entry shorter than 40 bytes"));
    }
    let header_size = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let width_i = i32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let height_doubled = i32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    let bit_count = u16::from_le_bytes([bytes[14], bytes[15]]);
    if header_size < 40 || width_i <= 0 || height_doubled <= 0 {
        return Err(WicError::InvalidIco("invalid ICO DIB header"));
    }
    let width = width_i as u32;
    let height = (height_doubled / 2) as u32;
    if height == 0 {
        return Err(WicError::InvalidIco("zero height ICO DIB"));
    }
    let (fmt, bpp) = match bit_count {
        24 => (WicPixelFormat::Bgr24, 3usize),
        32 => (WicPixelFormat::Bgra32, 4usize),
        _ => return Err(WicError::InvalidIco("only 24bpp and 32bpp ICO DIB supported")),
    };
    let row_unpadded = (width as usize) * bpp;
    let row_padded = (row_unpadded + 3) & !3;
    let pixel_start = header_size;
    let pixel_end = pixel_start
        .checked_add(row_padded.saturating_mul(height as usize))
        .ok_or(WicError::InvalidIco("ICO DIB pixel overflow"))?;
    if pixel_end > bytes.len() {
        return Err(WicError::InvalidIco("truncated ICO DIB pixels"));
    }

    let mut out = WicBitmap::new(width, height, fmt)?;
    for row in 0..height as usize {
        let src_row = (height as usize) - 1 - row;
        let src_off = pixel_start + src_row * row_padded;
        let dst_off = row * (out.stride as usize);
        out.data[dst_off..dst_off + row_unpadded]
            .copy_from_slice(&bytes[src_off..src_off + row_unpadded]);
    }
    Ok(out)
}

/// Encodes one or more bitmaps into a multi-entry `.ico` container.
pub fn encode_ico(entries: &[(&WicBitmap, IcoEntryEncoding)]) -> Result<Vec<u8>, WicError> {
    if entries.is_empty() || entries.len() > u16::MAX as usize {
        return Err(WicError::InvalidIco("ICO requires between 1 and 65535 entries"));
    }
    let mut payloads = Vec::with_capacity(entries.len());
    for (bmp, enc) in entries {
        if bmp.width > 256 || bmp.height > 256 {
            return Err(WicError::InvalidIco("ICO entry dimensions must be <= 256x256"));
        }
        let data = match enc {
            IcoEntryEncoding::Dib32 => encode_ico_dib32(bmp)?,
            IcoEntryEncoding::Png => encode_png(bmp)?,
        };
        payloads.push(data);
    }

    let header_len = 6 + entries.len() * 16;
    let total_payload: usize = payloads.iter().map(Vec::len).sum();
    let mut out = Vec::with_capacity(header_len + total_payload);

    // ICONDIR (6 bytes)
    out.extend_from_slice(&0u16.to_le_bytes()); // reserved
    out.extend_from_slice(&1u16.to_le_bytes()); // type = 1 (ICO)
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());

    let mut offset = header_len as u32;
    for ((bmp, _), payload) in entries.iter().zip(payloads.iter()) {
        let w_byte = if bmp.width == 256 { 0 } else { bmp.width as u8 };
        let h_byte = if bmp.height == 256 { 0 } else { bmp.height as u8 };
        out.push(w_byte);
        out.push(h_byte);
        out.push(0); // color count
        out.push(0); // reserved
        out.extend_from_slice(&1u16.to_le_bytes()); // color planes
        out.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&offset.to_le_bytes());
        offset += payload.len() as u32;
    }

    for payload in payloads {
        out.extend_from_slice(&payload);
    }
    Ok(out)
}

/// Decodes all entries in a multi-entry `.ico` container (both DIB and PNG payloads).
pub fn decode_ico(bytes: &[u8]) -> Result<Vec<IcoEntry>, WicError> {
    if bytes.len() < 6 {
        return Err(WicError::InvalidIco("ICO shorter than 6-byte ICONDIR"));
    }
    let reserved = u16::from_le_bytes([bytes[0], bytes[1]]);
    let ico_type = u16::from_le_bytes([bytes[2], bytes[3]]);
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    if reserved != 0 || ico_type != 1 || count == 0 {
        return Err(WicError::InvalidIco("invalid ICONDIR header"));
    }
    if 6 + count * 16 > bytes.len() {
        return Err(WicError::InvalidIco("truncated ICONDIRENTRY table"));
    }

    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        let p = 6 + i * 16;
        let width = if bytes[p] == 0 { 256 } else { u32::from(bytes[p]) };
        let height = if bytes[p + 1] == 0 {
            256
        } else {
            u32::from(bytes[p + 1])
        };
        let bit_count = u16::from_le_bytes([bytes[p + 6], bytes[p + 7]]);
        let size =
            u32::from_le_bytes([bytes[p + 8], bytes[p + 9], bytes[p + 10], bytes[p + 11]]) as usize;
        let offset =
            u32::from_le_bytes([bytes[p + 12], bytes[p + 13], bytes[p + 14], bytes[p + 15]])
                as usize;
        let end = offset
            .checked_add(size)
            .ok_or(WicError::InvalidIco("ICO entry offset overflow"))?;
        if end > bytes.len() {
            return Err(WicError::InvalidIco("ICO entry payload out of bounds"));
        }
        let payload = &bytes[offset..end];
        let is_png = payload.len() >= 8 && payload[0..8] == PNG_SIGNATURE;
        let bitmap = if is_png {
            decode_png(payload)?
        } else {
            decode_ico_dib(payload)?
        };
        entries.push(IcoEntry {
            width,
            height,
            bit_count,
            is_png,
            bitmap,
        });
    }
    Ok(entries)
}

/// Top-level WIC Imaging Factory (`IWICImagingFactory`).
#[derive(Debug, Default, Clone, Copy)]
pub struct WicImagingFactory;

impl WicImagingFactory {
    pub fn new() -> Self {
        Self
    }

    pub fn create_bitmap(
        &self,
        width: u32,
        height: u32,
        format: WicPixelFormat,
    ) -> Result<WicBitmap, WicError> {
        WicBitmap::new(width, height, format)
    }

    pub fn convert_format(
        &self,
        src: &WicBitmap,
        dst_format: WicPixelFormat,
    ) -> Result<WicBitmap, WicError> {
        WicFormatConverter::convert(src, dst_format)
    }

    pub fn scale(
        &self,
        src: &WicBitmap,
        new_width: u32,
        new_height: u32,
        mode: WicBitmapInterpolationMode,
    ) -> Result<WicBitmap, WicError> {
        WicBitmapScaler::scale(src, new_width, new_height, mode)
    }

    pub fn clip(&self, src: &WicBitmap, rect: WicRect) -> Result<WicBitmap, WicError> {
        WicBitmapClipper::clip(src, rect)
    }

    pub fn flip_rotate(
        &self,
        src: &WicBitmap,
        option: WicBitmapTransformOptions,
    ) -> Result<WicBitmap, WicError> {
        WicBitmapFlipRotator::transform(src, option)
    }

    pub fn encode_bmp(&self, bitmap: &WicBitmap, bpp32: bool) -> Result<Vec<u8>, WicError> {
        encode_bmp(bitmap, bpp32)
    }

    pub fn decode_bmp(&self, bytes: &[u8]) -> Result<WicBitmap, WicError> {
        decode_bmp(bytes)
    }

    pub fn encode_png(&self, bitmap: &WicBitmap) -> Result<Vec<u8>, WicError> {
        encode_png(bitmap)
    }

    pub fn decode_png(&self, bytes: &[u8]) -> Result<WicBitmap, WicError> {
        decode_png(bytes)
    }

    pub fn encode_ico(
        &self,
        entries: &[(&WicBitmap, IcoEntryEncoding)],
    ) -> Result<Vec<u8>, WicError> {
        encode_ico(entries)
    }

    pub fn decode_ico(&self, bytes: &[u8]) -> Result<Vec<IcoEntry>, WicError> {
        decode_ico(bytes)
    }

    /// Auto-detects PNG, BMP, or ICO by magic bytes and decodes the primary image.
    pub fn decode_from_bytes(&self, bytes: &[u8]) -> Result<WicBitmap, WicError> {
        if bytes.len() >= 8 && bytes[0..8] == PNG_SIGNATURE {
            decode_png(bytes)
        } else if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
            decode_bmp(bytes)
        } else if bytes.len() >= 6 && bytes[0..4] == [0, 0, 1, 0] {
            let mut entries = decode_ico(bytes)?;
            entries
                .drain(..)
                .next()
                .map(|e| e.bitmap)
                .ok_or(WicError::InvalidIco("ICO contains no entries"))
        } else {
            Err(WicError::UnsupportedFormat("unrecognized image signature"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksum_known_vectors() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        assert_eq!(adler32(b"Wikipedia"), 0x11E6_0398);
    }

    #[test]
    fn pixel_format_conversions_and_premultiplied_alpha() {
        let factory = WicImagingFactory::new();
        let mut bmp = factory.create_bitmap(2, 1, WicPixelFormat::Rgba32).unwrap();
        bmp.set_pixel_rgba(0, 0, [200, 100, 50, 128]).unwrap();
        bmp.set_pixel_rgba(1, 0, [255, 255, 255, 255]).unwrap();

        let pbgra = factory.convert_format(&bmp, WicPixelFormat::Pbgra32).unwrap();
        // Premultiplied B, G, R, A for [200, 100, 50, 128]:
        assert_eq!(pbgra.data[0], 25); // 50 * 128 / 255 = 25
        assert_eq!(pbgra.data[1], 50); // 100 * 128 / 255 = 50
        assert_eq!(pbgra.data[2], 100); // 200 * 128 / 255 = 100
        assert_eq!(pbgra.data[3], 128);

        let gray = factory.convert_format(&bmp, WicPixelFormat::Gray8).unwrap();
        assert_eq!(gray.data[1], 255);
        assert!(gray.data[0] > 100 && gray.data[0] < 140);

        let bgr = factory.convert_format(&bmp, WicPixelFormat::Bgr24).unwrap();
        assert_eq!(&bgr.data[0..3], &[50, 100, 200]);
    }

    #[test]
    fn scaler_clipper_and_flip_rotator() {
        let factory = WicImagingFactory::new();
        let mut bmp = factory.create_bitmap(2, 2, WicPixelFormat::Rgba32).unwrap();
        bmp.set_pixel_rgba(0, 0, [255, 0, 0, 255]).unwrap();
        bmp.set_pixel_rgba(1, 0, [0, 255, 0, 255]).unwrap();
        bmp.set_pixel_rgba(0, 1, [0, 0, 255, 255]).unwrap();
        bmp.set_pixel_rgba(1, 1, [255, 255, 0, 255]).unwrap();

        let scaled = factory
            .scale(&bmp, 3, 3, WicBitmapInterpolationMode::Bilinear)
            .unwrap();
        assert_eq!(scaled.width, 3);
        assert_eq!(scaled.height, 3);
        assert_eq!(scaled.get_pixel_rgba(0, 0).unwrap(), [255, 0, 0, 255]);
        assert_eq!(scaled.get_pixel_rgba(2, 2).unwrap(), [255, 255, 0, 255]);
        let mid = scaled.get_pixel_rgba(1, 1).unwrap();
        assert_eq!(mid, [128, 128, 64, 255]);

        let clipped = factory
            .clip(
                &bmp,
                WicRect {
                    x: 1,
                    y: 0,
                    width: 1,
                    height: 2,
                },
            )
            .unwrap();
        assert_eq!(clipped.width, 1);
        assert_eq!(clipped.height, 2);
        assert_eq!(clipped.get_pixel_rgba(0, 0).unwrap(), [0, 255, 0, 255]);
        assert_eq!(clipped.get_pixel_rgba(0, 1).unwrap(), [255, 255, 0, 255]);

        let rot90 = factory
            .flip_rotate(&bmp, WicBitmapTransformOptions::Rotate90)
            .unwrap();
        // (0,0) red -> (1,0)
        assert_eq!(rot90.get_pixel_rgba(1, 0).unwrap(), [255, 0, 0, 255]);
        assert_eq!(rot90.get_pixel_rgba(0, 0).unwrap(), [0, 0, 255, 255]);

        let flip_h = factory
            .flip_rotate(&bmp, WicBitmapTransformOptions::FlipHorizontal)
            .unwrap();
        assert_eq!(flip_h.get_pixel_rgba(0, 0).unwrap(), [0, 255, 0, 255]);
    }

    #[test]
    fn bmp_png_and_multi_entry_ico_roundtrip() {
        let factory = WicImagingFactory::new();
        let mut img = factory.create_bitmap(5, 3, WicPixelFormat::Rgba32).unwrap();
        for y in 0..3 {
            for x in 0..5 {
                img.set_pixel_rgba(x, y, [(x * 50) as u8, (y * 80) as u8, 180, 255])
                    .unwrap();
            }
        }

        // BMP 24bpp + 32bpp
        let bmp24 = factory.encode_bmp(&img, false).unwrap();
        let dec24 = factory.decode_bmp(&bmp24).unwrap();
        assert_eq!(dec24.width, 5);
        assert_eq!(dec24.height, 3);
        assert_eq!(dec24.get_pixel_rgba(4, 2).unwrap(), img.get_pixel_rgba(4, 2).unwrap());

        let bmp32 = factory.encode_bmp(&img, true).unwrap();
        let dec32 = factory.decode_from_bytes(&bmp32).unwrap();
        assert_eq!(dec32.get_pixel_rgba(2, 1).unwrap(), img.get_pixel_rgba(2, 1).unwrap());

        // PNG roundtrip + CRC verification
        let mut png_bytes = factory.encode_png(&img).unwrap();
        let dec_png = factory.decode_png(&png_bytes).unwrap();
        assert_eq!(dec_png, img);

        // Corrupting a byte inside IDAT must trigger CrcMismatch.
        let last_idat = png_bytes.len() - 20;
        png_bytes[last_idat] ^= 0xFF;
        assert!(matches!(
            factory.decode_png(&png_bytes),
            Err(WicError::CrcMismatch { .. })
        ));

        // Multi-entry ICO with both DIB32 and PNG entries
        let mut icon16 = factory.create_bitmap(16, 16, WicPixelFormat::Rgba32).unwrap();
        icon16.set_pixel_rgba(3, 4, [10, 20, 30, 255]).unwrap();
        let mut icon32 = factory.create_bitmap(32, 32, WicPixelFormat::Rgba32).unwrap();
        icon32.set_pixel_rgba(7, 8, [40, 50, 60, 200]).unwrap();

        let ico_bytes = factory
            .encode_ico(&[
                (&icon16, IcoEntryEncoding::Dib32),
                (&icon32, IcoEntryEncoding::Png),
            ])
            .unwrap();
        let decoded_entries = factory.decode_ico(&ico_bytes).unwrap();
        assert_eq!(decoded_entries.len(), 2);
        assert!(!decoded_entries[0].is_png);
        assert_eq!(decoded_entries[0].width, 16);
        assert_eq!(
            decoded_entries[0].bitmap.get_pixel_rgba(3, 4).unwrap(),
            [10, 20, 30, 255]
        );
        assert!(decoded_entries[1].is_png);
        assert_eq!(decoded_entries[1].width, 32);
        assert_eq!(
            decoded_entries[1].bitmap.get_pixel_rgba(7, 8).unwrap(),
            [40, 50, 60, 200]
        );
    }
}
