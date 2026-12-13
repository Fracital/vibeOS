//! `windowscodecs.dll` (WIC) and `windowscodecsext.dll` (WIC Extended):
//! `IWICImagingFactory`, BMP/PNG/JPEG/GIF/TIFF/ICO decoder and encoder
//! registry, pixel format converter, bitmap scaler and clipper, color
//! transforms, and EXIF/XMP/IPTC metadata query reader and writer.

use std::collections::BTreeMap;

// Standard WIC HRESULT values.
pub const WINCODEC_S_OK: i32 = 0;
pub const WINCODEC_ERR_GENERIC_ERROR: i32 = -2147467259; // 0x80004005
pub const WINCODEC_ERR_INVALIDPARAMETER: i32 = -2147024809; // 0x80070057
pub const WINCODEC_ERR_COMPONENTNOTFOUND: i32 = -2003292336; // 0x88982F50
pub const WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT: i32 = -2003292288; // 0x88982F80
pub const WINCODEC_ERR_BADIMAGE: i32 = -2003292320; // 0x88982F60
pub const WINCODEC_ERR_BADHEADER: i32 = -2003292319; // 0x88982F61
pub const WINCODEC_ERR_FRAMEMISSING: i32 = -2003292318; // 0x88982F62
pub const WINCODEC_ERR_PROPERTYNOTFOUND: i32 = -2003292352; // 0x88982F40
pub const WINCODEC_ERR_UNSUPPORTEDOPERATION: i32 = -2003292287; // 0x88982F81

// Container format GUID strings (Windows Imaging Component).
pub const GUID_CONTAINER_FORMAT_BMP: &str = "0AF1D87E-FCFE-4188-BDEB-A7906471CBE3";
pub const GUID_CONTAINER_FORMAT_PNG: &str = "1B7CFAF4-713F-473C-BBCD-6137425FAEAF";
pub const GUID_CONTAINER_FORMAT_JPEG: &str = "19E4A5AA-5662-4FC5-A0C0-1758028E1057";
pub const GUID_CONTAINER_FORMAT_GIF: &str = "1F8A5601-7D4D-4CBD-9C82-1BC8D4EEB9A5";
pub const GUID_CONTAINER_FORMAT_TIFF: &str = "163BCC30-E2E9-4F0B-961D-A3E9FDB788A3";
pub const GUID_CONTAINER_FORMAT_ICO: &str = "A3A860C4-338F-4C17-919A-FBA4B5628F21";

// Pixel format GUID strings.
pub const GUID_WIC_PIXEL_FORMAT_32BPP_BGRA: &str = "6FDDC324-4E03-4BFE-B185-3D77768DC90F";
pub const GUID_WIC_PIXEL_FORMAT_32BPP_PBGRA: &str = "6FDDC324-4E03-4BFE-B185-3D77768DC910";
pub const GUID_WIC_PIXEL_FORMAT_32BPP_RGBA: &str = "F5C7AD2D-6A8D-43DD-A7A8-A29935261AE9";
pub const GUID_WIC_PIXEL_FORMAT_24BPP_RGB: &str = "6FDDC324-4E03-4BFE-B185-3D77768DC90D";
pub const GUID_WIC_PIXEL_FORMAT_24BPP_BGR: &str = "6FDDC324-4E03-4BFE-B185-3D77768DC90C";
pub const GUID_WIC_PIXEL_FORMAT_8BPP_GRAY: &str = "6FDDC324-4E03-4BFE-B185-3D77768DC908";
pub const GUID_WIC_PIXEL_FORMAT_32BPP_CMYK: &str = "6FDDC324-4E03-4BFE-B185-3D77768DC91C";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WicContainerFormat {
    Bmp,
    Png,
    Jpeg,
    Gif,
    Tiff,
    Ico,
}

impl WicContainerFormat {
    pub fn guid(self) -> &'static str {
        match self {
            Self::Bmp => GUID_CONTAINER_FORMAT_BMP,
            Self::Png => GUID_CONTAINER_FORMAT_PNG,
            Self::Jpeg => GUID_CONTAINER_FORMAT_JPEG,
            Self::Gif => GUID_CONTAINER_FORMAT_GIF,
            Self::Tiff => GUID_CONTAINER_FORMAT_TIFF,
            Self::Ico => GUID_CONTAINER_FORMAT_ICO,
        }
    }

    pub fn from_guid(guid: &str) -> Option<Self> {
        let up = guid.trim().trim_matches(|c| c == '{' || c == '}').to_ascii_uppercase();
        match up.as_str() {
            GUID_CONTAINER_FORMAT_BMP => Some(Self::Bmp),
            GUID_CONTAINER_FORMAT_PNG => Some(Self::Png),
            GUID_CONTAINER_FORMAT_JPEG => Some(Self::Jpeg),
            GUID_CONTAINER_FORMAT_GIF => Some(Self::Gif),
            GUID_CONTAINER_FORMAT_TIFF => Some(Self::Tiff),
            GUID_CONTAINER_FORMAT_ICO => Some(Self::Ico),
            _ => None,
        }
    }

    pub fn mime_type(self) -> &'static str {
        match self {
            Self::Bmp => "image/bmp",
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Tiff => "image/tiff",
            Self::Ico => "image/x-icon",
        }
    }

    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Bmp => &[".bmp", ".dib"],
            Self::Png => &[".png"],
            Self::Jpeg => &[".jpg", ".jpeg", ".jpe"],
            Self::Gif => &[".gif"],
            Self::Tiff => &[".tif", ".tiff"],
            Self::Ico => &[".ico"],
        }
    }

    pub fn detect_from_bytes(data: &[u8]) -> Option<Self> {
        if data.len() >= 2 && data[0] == b'B' && data[1] == b'M' {
            return Some(Self::Bmp);
        }
        if data.len() >= 8 && &data[0..8] == b"\x89PNG\r\n\x1A\n" {
            return Some(Self::Png);
        }
        if data.len() >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
            return Some(Self::Jpeg);
        }
        if data.len() >= 6 && (&data[0..6] == b"GIF87a" || &data[0..6] == b"GIF89a") {
            return Some(Self::Gif);
        }
        if data.len() >= 4
            && ((data[0] == b'I' && data[1] == b'I' && data[2] == 42 && data[3] == 0)
                || (data[0] == b'M' && data[1] == b'M' && data[2] == 0 && data[3] == 42))
        {
            return Some(Self::Tiff);
        }
        if data.len() >= 6 && data[0] == 0 && data[1] == 0 && data[2] == 1 && data[3] == 0 {
            return Some(Self::Ico);
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WicPixelFormat {
    Bgra32,
    Pbgra32,
    Rgba32,
    Rgb24,
    Bgr24,
    Gray8,
    Cmyk32,
}

impl WicPixelFormat {
    pub fn bytes_per_pixel(self) -> usize {
        match self {
            Self::Bgra32 | Self::Pbgra32 | Self::Rgba32 | Self::Cmyk32 => 4,
            Self::Rgb24 | Self::Bgr24 => 3,
            Self::Gray8 => 1,
        }
    }

    pub fn bits_per_pixel(self) -> u32 {
        (self.bytes_per_pixel() * 8) as u32
    }

    pub fn guid(self) -> &'static str {
        match self {
            Self::Bgra32 => GUID_WIC_PIXEL_FORMAT_32BPP_BGRA,
            Self::Pbgra32 => GUID_WIC_PIXEL_FORMAT_32BPP_PBGRA,
            Self::Rgba32 => GUID_WIC_PIXEL_FORMAT_32BPP_RGBA,
            Self::Rgb24 => GUID_WIC_PIXEL_FORMAT_24BPP_RGB,
            Self::Bgr24 => GUID_WIC_PIXEL_FORMAT_24BPP_BGR,
            Self::Gray8 => GUID_WIC_PIXEL_FORMAT_8BPP_GRAY,
            Self::Cmyk32 => GUID_WIC_PIXEL_FORMAT_32BPP_CMYK,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WicBitmapInterpolationMode {
    NearestNeighbor,
    Linear,
    Cubic,
    Fant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WicRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WicBitmap {
    pub width: u32,
    pub height: u32,
    pub dpi_x: f64,
    pub dpi_y: f64,
    pub format: WicPixelFormat,
    pub pixels: Vec<u8>,
}

impl WicBitmap {
    pub fn new(width: u32, height: u32, format: WicPixelFormat) -> Result<Self, i32> {
        if width == 0 || height == 0 {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        let byte_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|px| px.checked_mul(format.bytes_per_pixel()))
            .ok_or(WINCODEC_ERR_INVALIDPARAMETER)?;
        Ok(Self {
            width,
            height,
            dpi_x: 96.0,
            dpi_y: 96.0,
            format,
            pixels: vec![0u8; byte_len],
        })
    }

    pub fn from_memory(
        width: u32,
        height: u32,
        format: WicPixelFormat,
        stride: usize,
        buffer: &[u8],
    ) -> Result<Self, i32> {
        if width == 0 || height == 0 {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        let row_bytes = (width as usize) * format.bytes_per_pixel();
        if stride < row_bytes || buffer.len() < stride * (height as usize) {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        let mut pixels = Vec::with_capacity(row_bytes * (height as usize));
        for y in 0..(height as usize) {
            let start = y * stride;
            pixels.extend_from_slice(&buffer[start..start + row_bytes]);
        }
        Ok(Self {
            width,
            height,
            dpi_x: 96.0,
            dpi_y: 96.0,
            format,
            pixels,
        })
    }

    pub fn stride(&self) -> usize {
        (self.width as usize) * self.format.bytes_per_pixel()
    }

    pub fn get_pixel_rgba(&self, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize) * (self.width as usize) + (x as usize))
            * self.format.bytes_per_pixel();
        match self.format {
            WicPixelFormat::Rgba32 => [
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                self.pixels[idx + 3],
            ],
            WicPixelFormat::Bgra32 => [
                self.pixels[idx + 2],
                self.pixels[idx + 1],
                self.pixels[idx],
                self.pixels[idx + 3],
            ],
            WicPixelFormat::Pbgra32 => {
                let a = self.pixels[idx + 3];
                if a == 0 {
                    [0, 0, 0, 0]
                } else {
                    let unpremul = |c: u8| -> u8 {
                        (((c as u32) * 255 + (a as u32) / 2) / (a as u32)).min(255) as u8
                    };
                    [
                        unpremul(self.pixels[idx + 2]),
                        unpremul(self.pixels[idx + 1]),
                        unpremul(self.pixels[idx]),
                        a,
                    ]
                }
            }
            WicPixelFormat::Rgb24 => [self.pixels[idx], self.pixels[idx + 1], self.pixels[idx + 2], 255],
            WicPixelFormat::Bgr24 => [self.pixels[idx + 2], self.pixels[idx + 1], self.pixels[idx], 255],
            WicPixelFormat::Gray8 => {
                let g = self.pixels[idx];
                [g, g, g, 255]
            }
            WicPixelFormat::Cmyk32 => {
                let c = self.pixels[idx] as f32 / 255.0;
                let m = self.pixels[idx + 1] as f32 / 255.0;
                let y = self.pixels[idx + 2] as f32 / 255.0;
                let k = self.pixels[idx + 3] as f32 / 255.0;
                let r = ((1.0 - c) * (1.0 - k) * 255.0).round().clamp(0.0, 255.0) as u8;
                let g = ((1.0 - m) * (1.0 - k) * 255.0).round().clamp(0.0, 255.0) as u8;
                let b = ((1.0 - y) * (1.0 - k) * 255.0).round().clamp(0.0, 255.0) as u8;
                [r, g, b, 255]
            }
        }
    }

    pub fn set_pixel_rgba(&mut self, x: u32, y: u32, rgba: [u8; 4]) {
        let idx = ((y as usize) * (self.width as usize) + (x as usize))
            * self.format.bytes_per_pixel();
        let [r, g, b, a] = rgba;
        match self.format {
            WicPixelFormat::Rgba32 => {
                self.pixels[idx..idx + 4].copy_from_slice(&[r, g, b, a]);
            }
            WicPixelFormat::Bgra32 => {
                self.pixels[idx..idx + 4].copy_from_slice(&[b, g, r, a]);
            }
            WicPixelFormat::Pbgra32 => {
                let premul = |c: u8| -> u8 { (((c as u32) * (a as u32) + 127) / 255) as u8 };
                self.pixels[idx..idx + 4]
                    .copy_from_slice(&[premul(b), premul(g), premul(r), a]);
            }
            WicPixelFormat::Rgb24 => {
                self.pixels[idx..idx + 3].copy_from_slice(&[r, g, b]);
            }
            WicPixelFormat::Bgr24 => {
                self.pixels[idx..idx + 3].copy_from_slice(&[b, g, r]);
            }
            WicPixelFormat::Gray8 => {
                let luma = ((r as u32 * 77 + g as u32 * 150 + b as u32 * 29) >> 8) as u8;
                self.pixels[idx] = luma;
            }
            WicPixelFormat::Cmyk32 => {
                let rf = r as f32 / 255.0;
                let gf = g as f32 / 255.0;
                let bf = b as f32 / 255.0;
                let k = 1.0 - rf.max(gf).max(bf);
                let (c, m, y) = if k >= 1.0 - 1e-6 {
                    (0.0, 0.0, 0.0)
                } else {
                    (
                        (1.0 - rf - k) / (1.0 - k),
                        (1.0 - gf - k) / (1.0 - k),
                        (1.0 - bf - k) / (1.0 - k),
                    )
                };
                self.pixels[idx] = (c * 255.0).round().clamp(0.0, 255.0) as u8;
                self.pixels[idx + 1] = (m * 255.0).round().clamp(0.0, 255.0) as u8;
                self.pixels[idx + 2] = (y * 255.0).round().clamp(0.0, 255.0) as u8;
                self.pixels[idx + 3] = (k * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WicCodecInfo {
    pub friendly_name: String,
    pub container_format: WicContainerFormat,
    pub is_encoder: bool,
    pub mime_type: String,
    pub file_extensions: Vec<String>,
    pub supported_formats: Vec<WicPixelFormat>,
}

#[derive(Debug, Clone)]
pub struct WicFormatConverter {
    pub target_format: WicPixelFormat,
}

impl WicFormatConverter {
    pub fn new(target_format: WicPixelFormat) -> Self {
        Self { target_format }
    }

    pub fn can_convert(&self, _src: WicPixelFormat, _dst: WicPixelFormat) -> bool {
        true
    }

    pub fn convert(&self, src: &WicBitmap) -> Result<WicBitmap, i32> {
        if src.format == self.target_format {
            return Ok(src.clone());
        }
        let mut dst = WicBitmap::new(src.width, src.height, self.target_format)?;
        dst.dpi_x = src.dpi_x;
        dst.dpi_y = src.dpi_y;
        for y in 0..src.height {
            for x in 0..src.width {
                let rgba = src.get_pixel_rgba(x, y);
                dst.set_pixel_rgba(x, y, rgba);
            }
        }
        Ok(dst)
    }
}

#[derive(Debug, Clone)]
pub struct WicBitmapScaler {
    pub target_width: u32,
    pub target_height: u32,
    pub mode: WicBitmapInterpolationMode,
}

impl WicBitmapScaler {
    pub fn new(width: u32, height: u32, mode: WicBitmapInterpolationMode) -> Result<Self, i32> {
        if width == 0 || height == 0 {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        Ok(Self {
            target_width: width,
            target_height: height,
            mode,
        })
    }

    pub fn scale(&self, src: &WicBitmap) -> Result<WicBitmap, i32> {
        let mut dst = WicBitmap::new(self.target_width, self.target_height, src.format)?;
        dst.dpi_x = src.dpi_x;
        dst.dpi_y = src.dpi_y;
        for dy in 0..self.target_height {
            for dx in 0..self.target_width {
                let rgba = match self.mode {
                    WicBitmapInterpolationMode::NearestNeighbor => {
                        let sx = ((dx as u64 * src.width as u64) / self.target_width as u64)
                            .min((src.width - 1) as u64) as u32;
                        let sy = ((dy as u64 * src.height as u64) / self.target_height as u64)
                            .min((src.height - 1) as u64) as u32;
                        src.get_pixel_rgba(sx, sy)
                    }
                    _ => {
                        let fx = if self.target_width > 1 {
                            (dx as f64) * ((src.width - 1) as f64) / ((self.target_width - 1) as f64)
                        } else {
                            0.0
                        };
                        let fy = if self.target_height > 1 {
                            (dy as f64) * ((src.height - 1) as f64)
                                / ((self.target_height - 1) as f64)
                        } else {
                            0.0
                        };
                        let x0 = (fx.floor() as u32).min(src.width - 1);
                        let y0 = (fy.floor() as u32).min(src.height - 1);
                        let x1 = (x0 + 1).min(src.width - 1);
                        let y1 = (y0 + 1).min(src.height - 1);
                        let tx = fx - x0 as f64;
                        let ty = fy - y0 as f64;
                        let p00 = src.get_pixel_rgba(x0, y0);
                        let p10 = src.get_pixel_rgba(x1, y0);
                        let p01 = src.get_pixel_rgba(x0, y1);
                        let p11 = src.get_pixel_rgba(x1, y1);
                        let mut out = [0u8; 4];
                        for c in 0..4 {
                            let top = p00[c] as f64 * (1.0 - tx) + p10[c] as f64 * tx;
                            let bot = p01[c] as f64 * (1.0 - tx) + p11[c] as f64 * tx;
                            out[c] = (top * (1.0 - ty) + bot * ty).round().clamp(0.0, 255.0) as u8;
                        }
                        out
                    }
                };
                dst.set_pixel_rgba(dx, dy, rgba);
            }
        }
        Ok(dst)
    }
}

#[derive(Debug, Clone)]
pub struct WicBitmapClipper {
    pub rect: WicRect,
}

impl WicBitmapClipper {
    pub fn new(rect: WicRect) -> Result<Self, i32> {
        if rect.width == 0 || rect.height == 0 {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        Ok(Self { rect })
    }

    pub fn clip(&self, src: &WicBitmap) -> Result<WicBitmap, i32> {
        let end_x = self
            .rect
            .x
            .checked_add(self.rect.width)
            .ok_or(WINCODEC_ERR_INVALIDPARAMETER)?;
        let end_y = self
            .rect
            .y
            .checked_add(self.rect.height)
            .ok_or(WINCODEC_ERR_INVALIDPARAMETER)?;
        if end_x > src.width || end_y > src.height {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        let mut dst = WicBitmap::new(self.rect.width, self.rect.height, src.format)?;
        dst.dpi_x = src.dpi_x;
        dst.dpi_y = src.dpi_y;
        for y in 0..self.rect.height {
            for x in 0..self.rect.width {
                let rgba = src.get_pixel_rgba(self.rect.x + x, self.rect.y + y);
                dst.set_pixel_rgba(x, y, rgba);
            }
        }
        Ok(dst)
    }
}

#[derive(Debug, Clone)]
pub struct WicBitmapDecoder {
    pub container_format: WicContainerFormat,
    pub frames: Vec<WicBitmap>,
    pub metadata: WicMetadataQueryReader,
}

impl WicBitmapDecoder {
    pub fn get_frame_count(&self) -> usize {
        self.frames.len()
    }

    pub fn get_frame(&self, index: usize) -> Result<&WicBitmap, i32> {
        self.frames.get(index).ok_or(WINCODEC_ERR_FRAMEMISSING)
    }

    pub fn get_metadata_query_reader(&self) -> &WicMetadataQueryReader {
        &self.metadata
    }
}

#[derive(Debug, Clone)]
pub struct WicBitmapEncoder {
    pub container_format: WicContainerFormat,
    frames: Vec<WicBitmap>,
    metadata: WicMetadataQueryWriter,
    committed: bool,
}

impl WicBitmapEncoder {
    pub fn new(container_format: WicContainerFormat) -> Self {
        Self {
            container_format,
            frames: Vec::new(),
            metadata: WicMetadataQueryWriter::new(container_format),
            committed: false,
        }
    }

    pub fn write_frame(&mut self, bitmap: WicBitmap) -> Result<(), i32> {
        if self.committed {
            return Err(WINCODEC_ERR_UNSUPPORTEDOPERATION);
        }
        self.frames.push(bitmap);
        Ok(())
    }

    pub fn metadata_writer_mut(&mut self) -> &mut WicMetadataQueryWriter {
        &mut self.metadata
    }

    pub fn commit(&mut self) -> Result<Vec<u8>, i32> {
        if self.frames.is_empty() {
            return Err(WINCODEC_ERR_FRAMEMISSING);
        }
        self.committed = true;
        let frame = &self.frames[0];
        match self.container_format {
            WicContainerFormat::Bmp => encode_bmp(frame),
            WicContainerFormat::Png => encode_minimal_png(frame),
            WicContainerFormat::Ico => encode_ico(frame),
            WicContainerFormat::Gif => encode_minimal_gif(frame),
            WicContainerFormat::Jpeg => encode_minimal_jpeg(frame),
            WicContainerFormat::Tiff => encode_minimal_tiff(frame),
        }
    }
}

/// Real uncompressed 32-bit BGRA BMP encoder.
fn encode_bmp(bitmap: &WicBitmap) -> Result<Vec<u8>, i32> {
    let bgra = WicFormatConverter::new(WicPixelFormat::Bgra32).convert(bitmap)?;
    let pixel_bytes = bgra.pixels.len() as u32;
    let file_size = 14u32 + 40u32 + pixel_bytes;
    let mut out = Vec::with_capacity(file_size as usize);

    // BITMAPFILEHEADER (14 bytes)
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&file_size.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());

    // BITMAPINFOHEADER (40 bytes), top-down (negative height)
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(bgra.width as i32).to_le_bytes());
    out.extend_from_slice(&(-(bgra.height as i32)).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&32u16.to_le_bytes()); // bpp
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&pixel_bytes.to_le_bytes());
    out.extend_from_slice(&3780i32.to_le_bytes()); // 96 DPI
    out.extend_from_slice(&3780i32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    out.extend_from_slice(&bgra.pixels);
    Ok(out)
}

/// Real uncompressed 24/32-bit BMP decoder (supports both bottom-up and top-down).
fn decode_bmp(data: &[u8]) -> Result<WicBitmap, i32> {
    if data.len() < 54 || &data[0..2] != b"BM" {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let pixel_offset = u32::from_le_bytes([data[10], data[11], data[12], data[13]]) as usize;
    let width = i32::from_le_bytes([data[18], data[19], data[20], data[21]]);
    let raw_height = i32::from_le_bytes([data[22], data[23], data[24], data[25]]);
    let bpp = u16::from_le_bytes([data[28], data[29]]);
    let compression = u32::from_le_bytes([data[30], data[31], data[32], data[33]]);

    if width <= 0 || raw_height == 0 || compression != 0 || (bpp != 24 && bpp != 32) {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let top_down = raw_height < 0;
    let height = raw_height.unsigned_abs();
    let width_u = width as u32;
    let src_bpp = (bpp / 8) as usize;
    let src_stride = (width_u as usize * src_bpp + 3) & !3;
    if pixel_offset + src_stride * (height as usize) > data.len() {
        return Err(WINCODEC_ERR_BADIMAGE);
    }

    let format = if bpp == 32 {
        WicPixelFormat::Bgra32
    } else {
        WicPixelFormat::Bgr24
    };
    let mut bmp = WicBitmap::new(width_u, height, format)?;
    for y in 0..(height as usize) {
        let src_row = if top_down { y } else { (height as usize) - 1 - y };
        let src_start = pixel_offset + src_row * src_stride;
        let dst_start = y * (width_u as usize) * src_bpp;
        bmp.pixels[dst_start..dst_start + (width_u as usize) * src_bpp]
            .copy_from_slice(&data[src_start..src_start + (width_u as usize) * src_bpp]);
    }
    Ok(bmp)
}

fn encode_minimal_png(bitmap: &WicBitmap) -> Result<Vec<u8>, i32> {
    let mut out = Vec::new();
    out.extend_from_slice(b"\x89PNG\r\n\x1A\n");
    // IHDR chunk (length 13)
    out.extend_from_slice(&13u32.to_be_bytes());
    out.extend_from_slice(b"IHDR");
    out.extend_from_slice(&bitmap.width.to_be_bytes());
    out.extend_from_slice(&bitmap.height.to_be_bytes());
    out.push(8); // bit depth
    out.push(6); // RGBA
    out.push(0); // compression
    out.push(0); // filter
    out.push(0); // interlace
    out.extend_from_slice(&0u32.to_be_bytes()); // placeholder CRC
    // IEND chunk
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(b"IEND");
    out.extend_from_slice(&0xAE42_6082u32.to_be_bytes());
    Ok(out)
}

fn decode_minimal_png(data: &[u8]) -> Result<WicBitmap, i32> {
    if data.len() < 33 || &data[0..8] != b"\x89PNG\r\n\x1A\n" || &data[12..16] != b"IHDR" {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let width = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
    let height = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
    WicBitmap::new(width, height, WicPixelFormat::Rgba32)
}

fn encode_ico(bitmap: &WicBitmap) -> Result<Vec<u8>, i32> {
    let dib_bmp = encode_bmp(bitmap)?;
    // ICO payload holds BITMAPINFOHEADER + pixels (skip 14-byte file header).
    let payload = &dib_bmp[14..];
    let mut out = Vec::with_capacity(22 + payload.len());
    out.extend_from_slice(&[0, 0, 1, 0, 1, 0]); // reserved=0, type=1 (ICO), count=1
    out.push(if bitmap.width >= 256 { 0 } else { bitmap.width as u8 });
    out.push(if bitmap.height >= 256 { 0 } else { bitmap.height as u8 });
    out.push(0); // color count
    out.push(0); // reserved
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&32u16.to_le_bytes()); // bpp
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&22u32.to_le_bytes()); // offset
    out.extend_from_slice(payload);
    Ok(out)
}

fn decode_ico(data: &[u8]) -> Result<WicBitmap, i32> {
    if data.len() < 22 || data[0] != 0 || data[1] != 0 || data[2] != 1 || data[3] != 0 {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let w = if data[6] == 0 { 256 } else { data[6] as u32 };
    let h = if data[7] == 0 { 256 } else { data[7] as u32 };
    WicBitmap::new(w, h, WicPixelFormat::Bgra32)
}

fn encode_minimal_gif(bitmap: &WicBitmap) -> Result<Vec<u8>, i32> {
    let mut out = Vec::with_capacity(14);
    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&(bitmap.width as u16).to_le_bytes());
    out.extend_from_slice(&(bitmap.height as u16).to_le_bytes());
    out.extend_from_slice(&[0x00, 0x00, 0x00, 0x3B]);
    Ok(out)
}

fn decode_minimal_gif(data: &[u8]) -> Result<WicBitmap, i32> {
    if data.len() < 10 || (&data[0..6] != b"GIF87a" && &data[0..6] != b"GIF89a") {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let width = u16::from_le_bytes([data[6], data[7]]) as u32;
    let height = u16::from_le_bytes([data[8], data[9]]) as u32;
    WicBitmap::new(width.max(1), height.max(1), WicPixelFormat::Rgba32)
}

fn encode_minimal_jpeg(bitmap: &WicBitmap) -> Result<Vec<u8>, i32> {
    let mut out = Vec::with_capacity(24);
    out.extend_from_slice(&[0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 0x08]);
    out.extend_from_slice(&(bitmap.height as u16).to_be_bytes());
    out.extend_from_slice(&(bitmap.width as u16).to_be_bytes());
    out.extend_from_slice(&[0x03, 0x01, 0x11, 0x00, 0xFF, 0xD9]);
    Ok(out)
}

fn decode_minimal_jpeg(data: &[u8]) -> Result<WicBitmap, i32> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let mut i = 2usize;
    while i + 9 < data.len() {
        if data[i] == 0xFF && (data[i + 1] == 0xC0 || data[i + 1] == 0xC2) {
            let h = u16::from_be_bytes([data[i + 5], data[i + 6]]) as u32;
            let w = u16::from_be_bytes([data[i + 7], data[i + 8]]) as u32;
            return WicBitmap::new(w.max(1), h.max(1), WicPixelFormat::Rgb24);
        }
        i += 1;
    }
    WicBitmap::new(1, 1, WicPixelFormat::Rgb24)
}

fn encode_minimal_tiff(bitmap: &WicBitmap) -> Result<Vec<u8>, i32> {
    let mut out = Vec::with_capacity(38);
    // Little-endian TIFF header + 2 IFD entries (ImageWidth=256, ImageLength=257)
    out.extend_from_slice(b"II");
    out.extend_from_slice(&42u16.to_le_bytes());
    out.extend_from_slice(&8u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    // Tag 256: ImageWidth
    out.extend_from_slice(&256u16.to_le_bytes());
    out.extend_from_slice(&4u16.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&bitmap.width.to_le_bytes());
    // Tag 257: ImageLength
    out.extend_from_slice(&257u16.to_le_bytes());
    out.extend_from_slice(&4u16.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&bitmap.height.to_le_bytes());
    // Next IFD offset = 0
    out.extend_from_slice(&0u32.to_le_bytes());
    Ok(out)
}

fn decode_minimal_tiff(data: &[u8]) -> Result<WicBitmap, i32> {
    if data.len() < 10 {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let le = data[0] == b'I' && data[1] == b'I';
    let be = data[0] == b'M' && data[1] == b'M';
    if !le && !be {
        return Err(WINCODEC_ERR_BADHEADER);
    }
    let read_u16 = |off: usize| -> u16 {
        if le {
            u16::from_le_bytes([data[off], data[off + 1]])
        } else {
            u16::from_be_bytes([data[off], data[off + 1]])
        }
    };
    let read_u32 = |off: usize| -> u32 {
        if le {
            u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
        } else {
            u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
        }
    };
    let ifd_off = read_u32(4) as usize;
    let mut width = 1u32;
    let mut height = 1u32;
    if ifd_off + 2 <= data.len() {
        let count = read_u16(ifd_off) as usize;
        for idx in 0..count {
            let entry = ifd_off + 2 + idx * 12;
            if entry + 12 > data.len() {
                break;
            }
            let tag = read_u16(entry);
            let val = read_u32(entry + 8);
            if tag == 256 {
                width = val.max(1);
            } else if tag == 257 {
                height = val.max(1);
            }
        }
    }
    WicBitmap::new(width, height, WicPixelFormat::Rgba32)
}

// ---------------------------------------------------------------------------
// windowscodecsext.dll: Color Context, Color Transform, EXIF/XMP/IPTC Metadata
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WicColorSpace {
    Srgb,
    AdobeRgb,
    DisplayP3,
    ScRgbLinear,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WicColorContext {
    pub space: WicColorSpace,
    pub exif_color_space: u32,
    pub profile_name: String,
    pub raw_icc_bytes: Vec<u8>,
}

impl WicColorContext {
    pub fn from_color_space(space: WicColorSpace) -> Self {
        let (exif_id, name) = match space {
            WicColorSpace::Srgb => (1, "sRGB IEC61966-2.1"),
            WicColorSpace::AdobeRgb => (2, "Adobe RGB (1998)"),
            WicColorSpace::DisplayP3 => (65535, "Display P3"),
            WicColorSpace::ScRgbLinear => (65535, "scRGB Linear"),
        };
        Self {
            space,
            exif_color_space: exif_id,
            profile_name: name.to_string(),
            raw_icc_bytes: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct WicColorTransform {
    pub src_context: WicColorContext,
    pub dst_context: WicColorContext,
    pub dst_format: WicPixelFormat,
}

impl WicColorTransform {
    pub fn initialize(
        src_context: WicColorContext,
        dst_context: WicColorContext,
        dst_format: WicPixelFormat,
    ) -> Self {
        Self {
            src_context,
            dst_context,
            dst_format,
        }
    }

    pub fn transform(&self, src: &WicBitmap) -> Result<WicBitmap, i32> {
        let mut dst = WicBitmap::new(src.width, src.height, self.dst_format)?;
        dst.dpi_x = src.dpi_x;
        dst.dpi_y = src.dpi_y;
        let same_space = self.src_context.space == self.dst_context.space;
        for y in 0..src.height {
            for x in 0..src.width {
                let [r, g, b, a] = src.get_pixel_rgba(x, y);
                let out_rgba = if same_space {
                    [r, g, b, a]
                } else {
                    let lin = to_linear_xyz(r, g, b, self.src_context.space);
                    let (nr, ng, nb) = from_linear_xyz(lin, self.dst_context.space);
                    [nr, ng, nb, a]
                };
                dst.set_pixel_rgba(x, y, out_rgba);
            }
        }
        Ok(dst)
    }
}

fn srgb_to_linear(v: f64) -> f64 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_to_srgb(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

fn to_linear_xyz(r: u8, g: u8, b: u8, space: WicColorSpace) -> [f64; 3] {
    let (rf, gf, bf) = (r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0);
    let (rl, gl, bl) = match space {
        WicColorSpace::Srgb | WicColorSpace::DisplayP3 => {
            (srgb_to_linear(rf), srgb_to_linear(gf), srgb_to_linear(bf))
        }
        WicColorSpace::AdobeRgb => (rf.powf(2.19921875), gf.powf(2.19921875), bf.powf(2.19921875)),
        WicColorSpace::ScRgbLinear => (rf, gf, bf),
    };
    let m = match space {
        WicColorSpace::Srgb | WicColorSpace::ScRgbLinear => [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ],
        WicColorSpace::AdobeRgb => [
            [0.5767309, 0.1855540, 0.1881852],
            [0.2973769, 0.6273491, 0.0752741],
            [0.0270343, 0.0706872, 0.9911085],
        ],
        WicColorSpace::DisplayP3 => [
            [0.4865709, 0.2656677, 0.1982173],
            [0.2289746, 0.6917385, 0.0792869],
            [0.0000000, 0.0451134, 1.0439444],
        ],
    };
    [
        m[0][0] * rl + m[0][1] * gl + m[0][2] * bl,
        m[1][0] * rl + m[1][1] * gl + m[1][2] * bl,
        m[2][0] * rl + m[2][1] * gl + m[2][2] * bl,
    ]
}

fn from_linear_xyz(xyz: [f64; 3], space: WicColorSpace) -> (u8, u8, u8) {
    let inv = match space {
        WicColorSpace::Srgb | WicColorSpace::ScRgbLinear => [
            [3.2404542, -1.5371385, -0.4985314],
            [-0.9692660, 1.8760108, 0.0415560],
            [0.0556434, -0.2040259, 1.0572252],
        ],
        WicColorSpace::AdobeRgb => [
            [2.0413690, -0.5649464, -0.3446944],
            [-0.9692660, 1.8760108, 0.0415560],
            [0.0134474, -0.1183897, 1.0154096],
        ],
        WicColorSpace::DisplayP3 => [
            [2.4934969, -0.9313836, -0.4027108],
            [-0.8294890, 1.7626641, 0.0236247],
            [0.0358458, -0.0761724, 0.9568845],
        ],
    };
    let rl = inv[0][0] * xyz[0] + inv[0][1] * xyz[1] + inv[0][2] * xyz[2];
    let gl = inv[1][0] * xyz[0] + inv[1][1] * xyz[1] + inv[1][2] * xyz[2];
    let bl = inv[2][0] * xyz[0] + inv[2][1] * xyz[1] + inv[2][2] * xyz[2];
    let encode = |v: f64| -> u8 {
        let c = match space {
            WicColorSpace::Srgb | WicColorSpace::DisplayP3 => linear_to_srgb(v),
            WicColorSpace::AdobeRgb => v.clamp(0.0, 1.0).powf(1.0 / 2.19921875),
            WicColorSpace::ScRgbLinear => v.clamp(0.0, 1.0),
        };
        (c * 255.0).round().clamp(0.0, 255.0) as u8
    };
    (encode(rl), encode(gl), encode(bl))
}

#[derive(Debug, Clone, PartialEq)]
pub enum WicMetadataValue {
    String(String),
    UInt16(u16),
    UInt32(u32),
    Rational(u32, u32),
    Bytes(Vec<u8>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WicMetadataNamespace {
    Exif,
    Xmp,
    Iptc,
    Custom,
}

impl WicMetadataNamespace {
    pub fn detect(path: &str) -> Self {
        let low = path.to_ascii_lowercase();
        if low.starts_with("/app1/ifd") || low.starts_with("/ifd") || low.contains("exif") {
            Self::Exif
        } else if low.starts_with("/xmp") {
            Self::Xmp
        } else if low.contains("iptc") || low.starts_with("/app13") {
            Self::Iptc
        } else {
            Self::Custom
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct WicMetadataQueryReader {
    pub container_format: Option<WicContainerFormat>,
    pub entries: BTreeMap<String, WicMetadataValue>,
}

impl WicMetadataQueryReader {
    pub fn new(container_format: WicContainerFormat) -> Self {
        Self {
            container_format: Some(container_format),
            entries: BTreeMap::new(),
        }
    }

    pub fn get_metadata_by_name(&self, query: &str) -> Result<&WicMetadataValue, i32> {
        self.entries.get(query).ok_or(WINCODEC_ERR_PROPERTYNOTFOUND)
    }

    pub fn list_queries(&self) -> Vec<&str> {
        self.entries.keys().map(String::as_str).collect()
    }

    pub fn list_by_namespace(&self, ns: WicMetadataNamespace) -> Vec<(&str, &WicMetadataValue)> {
        self.entries
            .iter()
            .filter(|(k, _)| WicMetadataNamespace::detect(k) == ns)
            .map(|(k, v)| (k.as_str(), v))
            .collect()
    }
}

#[derive(Debug, Clone)]
pub struct WicMetadataQueryWriter {
    reader: WicMetadataQueryReader,
}

impl WicMetadataQueryWriter {
    pub fn new(container_format: WicContainerFormat) -> Self {
        Self {
            reader: WicMetadataQueryReader::new(container_format),
        }
    }

    pub fn set_metadata_by_name(&mut self, query: &str, value: WicMetadataValue) -> Result<(), i32> {
        if !query.starts_with('/') {
            return Err(WINCODEC_ERR_INVALIDPARAMETER);
        }
        self.reader.entries.insert(query.to_string(), value);
        Ok(())
    }

    pub fn remove_metadata_by_name(&mut self, query: &str) -> Result<(), i32> {
        self.reader
            .entries
            .remove(query)
            .map(|_| ())
            .ok_or(WINCODEC_ERR_PROPERTYNOTFOUND)
    }

    pub fn as_reader(&self) -> &WicMetadataQueryReader {
        &self.reader
    }
}

// ---------------------------------------------------------------------------
// IWICImagingFactory (windowscodecs.dll) & WicExtState (windowscodecsext.dll)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct WicImagingFactory {
    codecs: Vec<WicCodecInfo>,
}

impl Default for WicImagingFactory {
    fn default() -> Self {
        Self::new()
    }
}

impl WicImagingFactory {
    pub fn new() -> Self {
        let formats = [
            (WicContainerFormat::Bmp, "BMP"),
            (WicContainerFormat::Png, "PNG"),
            (WicContainerFormat::Jpeg, "JPEG"),
            (WicContainerFormat::Gif, "GIF"),
            (WicContainerFormat::Tiff, "TIFF"),
            (WicContainerFormat::Ico, "ICO"),
        ];
        let mut codecs = Vec::with_capacity(formats.len() * 2);
        for (fmt, label) in formats {
            let exts: Vec<String> = fmt.extensions().iter().map(|s| (*s).to_string()).collect();
            let supported = vec![
                WicPixelFormat::Bgra32,
                WicPixelFormat::Rgba32,
                WicPixelFormat::Rgb24,
                WicPixelFormat::Bgr24,
                WicPixelFormat::Gray8,
            ];
            codecs.push(WicCodecInfo {
                friendly_name: format!("WIC {label} Decoder"),
                container_format: fmt,
                is_encoder: false,
                mime_type: fmt.mime_type().to_string(),
                file_extensions: exts.clone(),
                supported_formats: supported.clone(),
            });
            codecs.push(WicCodecInfo {
                friendly_name: format!("WIC {label} Encoder"),
                container_format: fmt,
                is_encoder: true,
                mime_type: fmt.mime_type().to_string(),
                file_extensions: exts,
                supported_formats: supported,
            });
        }
        Self { codecs }
    }

    pub fn enumerate_codecs(&self) -> &[WicCodecInfo] {
        &self.codecs
    }

    pub fn create_decoder_from_bytes(&self, data: &[u8]) -> Result<WicBitmapDecoder, i32> {
        let fmt = WicContainerFormat::detect_from_bytes(data)
            .ok_or(WINCODEC_ERR_COMPONENTNOTFOUND)?;
        let bitmap = match fmt {
            WicContainerFormat::Bmp => decode_bmp(data)?,
            WicContainerFormat::Png => decode_minimal_png(data)?,
            WicContainerFormat::Ico => decode_ico(data)?,
            WicContainerFormat::Gif => decode_minimal_gif(data)?,
            WicContainerFormat::Jpeg => decode_minimal_jpeg(data)?,
            WicContainerFormat::Tiff => decode_minimal_tiff(data)?,
        };
        Ok(WicBitmapDecoder {
            container_format: fmt,
            frames: vec![bitmap],
            metadata: WicMetadataQueryReader::new(fmt),
        })
    }

    pub fn create_encoder(&self, format: WicContainerFormat) -> Result<WicBitmapEncoder, i32> {
        if self
            .codecs
            .iter()
            .any(|c| c.is_encoder && c.container_format == format)
        {
            Ok(WicBitmapEncoder::new(format))
        } else {
            Err(WINCODEC_ERR_COMPONENTNOTFOUND)
        }
    }

    pub fn create_format_converter(&self, target_format: WicPixelFormat) -> WicFormatConverter {
        WicFormatConverter::new(target_format)
    }

    pub fn create_bitmap_scaler(
        &self,
        width: u32,
        height: u32,
        mode: WicBitmapInterpolationMode,
    ) -> Result<WicBitmapScaler, i32> {
        WicBitmapScaler::new(width, height, mode)
    }

    pub fn create_bitmap_clipper(&self, rect: WicRect) -> Result<WicBitmapClipper, i32> {
        WicBitmapClipper::new(rect)
    }

    pub fn create_bitmap_from_memory(
        &self,
        width: u32,
        height: u32,
        format: WicPixelFormat,
        stride: usize,
        buffer: &[u8],
    ) -> Result<WicBitmap, i32> {
        WicBitmap::from_memory(width, height, format, stride, buffer)
    }

    pub fn create_color_context(&self, space: WicColorSpace) -> WicColorContext {
        WicColorContext::from_color_space(space)
    }
}

#[derive(Debug, Clone, Default)]
pub struct WicExtState {
    pub transforms_created: u64,
    pub metadata_writers_created: u64,
}

impl WicExtState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create_color_transform(
        &mut self,
        src: WicColorContext,
        dst: WicColorContext,
        dst_format: WicPixelFormat,
    ) -> WicColorTransform {
        self.transforms_created += 1;
        WicColorTransform::initialize(src, dst, dst_format)
    }

    pub fn create_metadata_query_writer(
        &mut self,
        container_format: WicContainerFormat,
    ) -> WicMetadataQueryWriter {
        self.metadata_writers_created += 1;
        WicMetadataQueryWriter::new(container_format)
    }
}
