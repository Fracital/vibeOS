//! Windows `gdiplus.dll`, `usp10.dll` (Uniscribe), and `imm32.dll` (IME)
//! zero-dependency safe Rust runtime implementations.

#![allow(non_snake_case)]

use std::collections::HashMap;

// ============================================================================
// gdiplus.dll (GDI+ Flat API)
// ============================================================================

pub const PIXEL_FORMAT_24BPP_RGB: u32 = 0x0002_1808;
pub const PIXEL_FORMAT_32BPP_RGB: u32 = 0x0002_2009;
pub const PIXEL_FORMAT_32BPP_ARGB: u32 = 0x0026_200A;
pub const PIXEL_FORMAT_32BPP_PARGB: u32 = 0x000E_200B;

pub const UNIT_WORLD: u32 = 0;
pub const UNIT_DISPLAY: u32 = 1;
pub const UNIT_PIXEL: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum GpStatus {
    Ok = 0,
    GenericError = 1,
    InvalidParameter = 2,
    OutOfMemory = 3,
    ObjectBusy = 4,
    InsufficientBuffer = 5,
    NotImplemented = 6,
    Win32Error = 7,
    WrongState = 8,
    Aborted = 9,
    FileNotFound = 10,
    ValueOverflow = 11,
    AccessDenied = 12,
    UnknownImageFormat = 13,
    FontFamilyNotFound = 14,
    FontStyleNotFound = 15,
    NotTrueTypeFont = 16,
    UnsupportedGdiplusVersion = 17,
    GdiplusNotInitialized = 18,
    PropertyNotFound = 19,
    PropertyNotSupported = 20,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GdiplusStartupInput {
    pub gdiplus_version: u32,
    pub suppress_background_thread: bool,
    pub suppress_external_codecs: bool,
}

impl Default for GdiplusStartupInput {
    fn default() -> Self {
        Self {
            gdiplus_version: 1,
            suppress_background_thread: false,
            suppress_external_codecs: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GdiplusStartupOutput {
    pub notification_hook: u64,
    pub notification_unhook: u64,
}

/// Construct a GDI+ 32-bit ARGB color (`0xAARRGGBB`).
#[inline]
pub const fn gp_argb(a: u8, r: u8, g: u8, b: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[inline]
pub const fn gp_unpack_argb(argb: u32) -> (u8, u8, u8, u8) {
    (
        ((argb >> 24) & 0xFF) as u8,
        ((argb >> 16) & 0xFF) as u8,
        ((argb >> 8) & 0xFF) as u8,
        (argb & 0xFF) as u8,
    )
}

/// Porter-Duff source-over alpha composite of `src` over `dst` in straight ARGB.
#[inline]
pub fn gp_blend_over(dst: u32, src: u32) -> u32 {
    let (sa, sr, sg, sb) = gp_unpack_argb(src);
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return src;
    }
    let (da, dr, dg, db) = gp_unpack_argb(dst);
    let sa_f = (sa as f32) / 255.0;
    let da_f = (da as f32) / 255.0;
    let inv_sa = 1.0 - sa_f;
    let out_a = sa_f + da_f * inv_sa;
    if out_a <= 0.0 {
        return 0;
    }
    let blend_c = |sc: u8, dc: u8| -> u8 {
        let num = (sc as f32) * sa_f + (dc as f32) * da_f * inv_sa;
        (num / out_a).round().clamp(0.0, 255.0) as u8
    };
    let a = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
    gp_argb(a, blend_c(sr, dr), blend_c(sg, dg), blend_c(sb, db))
}

#[derive(Debug, Clone)]
pub struct GpBitmap {
    pub width: i32,
    pub height: i32,
    pub stride: i32,
    pub pixel_format: u32,
    /// Pixels stored as little-endian BGRA bytes (4 bytes per pixel, matching `0xAARRGGBB`).
    pub pixels: Vec<u8>,
}

impl GpBitmap {
    #[inline]
    fn get_pixel_unchecked(&self, x: i32, y: i32) -> u32 {
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        let b = self.pixels[idx];
        let g = self.pixels[idx + 1];
        let r = self.pixels[idx + 2];
        let a = self.pixels[idx + 3];
        gp_argb(a, r, g, b)
    }

    #[inline]
    fn set_pixel_unchecked(&mut self, x: i32, y: i32, argb: u32) {
        let (a, r, g, b) = gp_unpack_argb(argb);
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        self.pixels[idx] = b;
        self.pixels[idx + 1] = g;
        self.pixels[idx + 2] = r;
        self.pixels[idx + 3] = a;
    }

    #[inline]
    fn blend_pixel(&mut self, x: i32, y: i32, src: u32) {
        if x < 0 || y < 0 || x >= self.width || y >= self.height {
            return;
        }
        let dst = self.get_pixel_unchecked(x, y);
        let out = gp_blend_over(dst, src);
        self.set_pixel_unchecked(x, y, out);
    }

    fn sample_bilinear(&self, u: f32, v: f32) -> u32 {
        if self.width <= 0 || self.height <= 0 {
            return 0;
        }
        let max_x = (self.width - 1) as f32;
        let max_y = (self.height - 1) as f32;
        let fx = u.clamp(0.0, max_x);
        let fy = v.clamp(0.0, max_y);
        let x0 = fx.floor() as i32;
        let y0 = fy.floor() as i32;
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let tx = fx - (x0 as f32);
        let ty = fy - (y0 as f32);

        let p00 = gp_unpack_argb(self.get_pixel_unchecked(x0, y0));
        let p10 = gp_unpack_argb(self.get_pixel_unchecked(x1, y0));
        let p01 = gp_unpack_argb(self.get_pixel_unchecked(x0, y1));
        let p11 = gp_unpack_argb(self.get_pixel_unchecked(x1, y1));

        let w00 = (1.0 - tx) * (1.0 - ty);
        let w10 = tx * (1.0 - ty);
        let w01 = (1.0 - tx) * ty;
        let w11 = tx * ty;

        // Interpolate premultiplied channels to avoid dark fringes around transparent edges.
        let a00 = (p00.0 as f32) / 255.0;
        let a10 = (p10.0 as f32) / 255.0;
        let a01 = (p01.0 as f32) / 255.0;
        let a11 = (p11.0 as f32) / 255.0;

        let a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
        if a <= 0.0001 {
            return 0;
        }
        let interp = |c00: u8, c10: u8, c01: u8, c11: u8| -> u8 {
            let pm = (c00 as f32) * a00 * w00
                + (c10 as f32) * a10 * w10
                + (c01 as f32) * a01 * w01
                + (c11 as f32) * a11 * w11;
            (pm / a).round().clamp(0.0, 255.0) as u8
        };
        let out_a = (a * 255.0).round().clamp(0.0, 255.0) as u8;
        gp_argb(
            out_a,
            interp(p00.1, p10.1, p01.1, p11.1),
            interp(p00.2, p10.2, p01.2, p11.2),
            interp(p00.3, p10.3, p01.3, p11.3),
        )
    }
}

#[derive(Debug, Clone, Copy)]
struct GpGraphics {
    bitmap_handle: u32,
}

#[derive(Debug, Clone, Copy)]
struct GpSolidBrush {
    color: u32,
}

#[derive(Debug, Clone, Copy)]
struct GpPen {
    color: u32,
    width: f32,
    _unit: u32,
}

#[derive(Debug, Default)]
pub struct GdiPlusRuntime {
    tokens: HashMap<u64, u32>,
    bitmaps: HashMap<u32, GpBitmap>,
    graphics: HashMap<u32, GpGraphics>,
    brushes: HashMap<u32, GpSolidBrush>,
    pens: HashMap<u32, GpPen>,
    next_token: u64,
    next_handle: u32,
}

impl GdiPlusRuntime {
    pub fn new() -> Self {
        Self {
            tokens: HashMap::new(),
            bitmaps: HashMap::new(),
            graphics: HashMap::new(),
            brushes: HashMap::new(),
            pens: HashMap::new(),
            next_token: 1,
            next_handle: 1,
        }
    }

    fn alloc_handle(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        h
    }

    fn ensure_initialized(&self) -> Result<(), GpStatus> {
        if self.tokens.is_empty() {
            Err(GpStatus::GdiplusNotInitialized)
        } else {
            Ok(())
        }
    }

    pub fn GdiplusStartup(
        &mut self,
        input: &GdiplusStartupInput,
    ) -> Result<(u64, GdiplusStartupOutput), GpStatus> {
        if input.gdiplus_version != 1 && input.gdiplus_version != 2 {
            return Err(GpStatus::UnsupportedGdiplusVersion);
        }
        let token = self.next_token;
        self.next_token = self.next_token.wrapping_add(1).max(1);
        self.tokens.insert(token, input.gdiplus_version);
        Ok((token, GdiplusStartupOutput::default()))
    }

    pub fn GdiplusShutdown(&mut self, token: u64) -> GpStatus {
        if self.tokens.remove(&token).is_none() {
            return GpStatus::InvalidParameter;
        }
        if self.tokens.is_empty() {
            self.graphics.clear();
            self.bitmaps.clear();
            self.brushes.clear();
            self.pens.clear();
        }
        GpStatus::Ok
    }

    pub fn GdipCreateBitmapFromScan0(
        &mut self,
        width: i32,
        height: i32,
        stride: i32,
        format: u32,
        scan0: Option<&[u8]>,
    ) -> Result<u32, GpStatus> {
        self.ensure_initialized()?;
        if width <= 0 || height <= 0 {
            return Err(GpStatus::InvalidParameter);
        }
        let bpp = match format {
            PIXEL_FORMAT_24BPP_RGB => 3usize,
            PIXEL_FORMAT_32BPP_RGB | PIXEL_FORMAT_32BPP_ARGB | PIXEL_FORMAT_32BPP_PARGB => 4usize,
            _ => return Err(GpStatus::InvalidParameter),
        };
        let default_stride = (width as usize) * bpp;
        let eff_stride = if stride == 0 {
            default_stride as i32
        } else {
            stride
        };
        if (eff_stride.unsigned_abs() as usize) < default_stride {
            return Err(GpStatus::InvalidParameter);
        }

        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
        if let Some(src) = scan0 {
            let abs_stride = eff_stride.unsigned_abs() as usize;
            let needed = abs_stride * (height as usize);
            if src.len() < needed {
                return Err(GpStatus::InsufficientBuffer);
            }
            for y in 0..(height as usize) {
                let src_row = if eff_stride > 0 {
                    y
                } else {
                    (height as usize) - 1 - y
                };
                let row_off = src_row * abs_stride;
                for x in 0..(width as usize) {
                    let s_off = row_off + x * bpp;
                    let d_off = (y * (width as usize) + x) * 4;
                    pixels[d_off] = src[s_off];
                    pixels[d_off + 1] = src[s_off + 1];
                    pixels[d_off + 2] = src[s_off + 2];
                    pixels[d_off + 3] = match format {
                        PIXEL_FORMAT_24BPP_RGB | PIXEL_FORMAT_32BPP_RGB => 0xFF,
                        _ => src[s_off + 3],
                    };
                }
            }
        }

        let handle = self.alloc_handle();
        self.bitmaps.insert(
            handle,
            GpBitmap {
                width,
                height,
                stride: width * 4,
                pixel_format: format,
                pixels,
            },
        );
        Ok(handle)
    }

    pub fn GdipGetImageGraphicsContext(&mut self, image: u32) -> Result<u32, GpStatus> {
        self.ensure_initialized()?;
        if !self.bitmaps.contains_key(&image) {
            return Err(GpStatus::InvalidParameter);
        }
        let handle = self.alloc_handle();
        self.graphics.insert(
            handle,
            GpGraphics {
                bitmap_handle: image,
            },
        );
        Ok(handle)
    }

    pub fn GdipCreateSolidFill(&mut self, color: u32) -> Result<u32, GpStatus> {
        self.ensure_initialized()?;
        let handle = self.alloc_handle();
        self.brushes.insert(handle, GpSolidBrush { color });
        Ok(handle)
    }

    pub fn GdipCreatePen1(&mut self, color: u32, width: f32, unit: u32) -> Result<u32, GpStatus> {
        self.ensure_initialized()?;
        if width < 0.0 || !width.is_finite() {
            return Err(GpStatus::InvalidParameter);
        }
        let handle = self.alloc_handle();
        self.pens.insert(
            handle,
            GpPen {
                color,
                width: width.max(1.0),
                _unit: unit,
            },
        );
        Ok(handle)
    }

    pub fn GdipGraphicsClear(&mut self, graphics: u32, color: u32) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(g) = self.graphics.get(&graphics).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(bmp) = self.bitmaps.get_mut(&g.bitmap_handle) else {
            return GpStatus::InvalidParameter;
        };
        let (a, r, g_c, b) = gp_unpack_argb(color);
        for chunk in bmp.pixels.chunks_exact_mut(4) {
            chunk[0] = b;
            chunk[1] = g_c;
            chunk[2] = r;
            chunk[3] = a;
        }
        GpStatus::Ok
    }

    pub fn GdipFillRectangleI(
        &mut self,
        graphics: u32,
        brush: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(g) = self.graphics.get(&graphics).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(b) = self.brushes.get(&brush).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(bmp) = self.bitmaps.get_mut(&g.bitmap_handle) else {
            return GpStatus::InvalidParameter;
        };
        if width <= 0 || height <= 0 {
            return GpStatus::Ok;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = x.saturating_add(width).min(bmp.width);
        let y1 = y.saturating_add(height).min(bmp.height);
        for py in y0..y1 {
            for px in x0..x1 {
                bmp.blend_pixel(px, py, b.color);
            }
        }
        GpStatus::Ok
    }

    pub fn GdipDrawRectangleI(
        &mut self,
        graphics: u32,
        pen: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(g) = self.graphics.get(&graphics).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(p) = self.pens.get(&pen).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(bmp) = self.bitmaps.get_mut(&g.bitmap_handle) else {
            return GpStatus::InvalidParameter;
        };
        if width <= 0 || height <= 0 {
            return GpStatus::Ok;
        }
        let stroke = (p.width.round() as i32).max(1);
        let x_end = x.saturating_add(width);
        let y_end = y.saturating_add(height);
        // Top and bottom horizontal edges.
        for s in 0..stroke {
            for px in x..=x_end {
                bmp.blend_pixel(px, y + s, p.color);
                if y_end - s > y + s {
                    bmp.blend_pixel(px, y_end - s, p.color);
                }
            }
        }
        // Left and right vertical edges (avoid double-blending corners).
        for py in (y + stroke)..=(y_end - stroke) {
            for s in 0..stroke {
                bmp.blend_pixel(x + s, py, p.color);
                if x_end - s > x + s {
                    bmp.blend_pixel(x_end - s, py, p.color);
                }
            }
        }
        GpStatus::Ok
    }

    pub fn GdipDrawLineI(
        &mut self,
        graphics: u32,
        pen: u32,
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
    ) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(g) = self.graphics.get(&graphics).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(p) = self.pens.get(&pen).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(bmp) = self.bitmaps.get_mut(&g.bitmap_handle) else {
            return GpStatus::InvalidParameter;
        };

        let radius = ((p.width - 1.0) * 0.5).floor().max(0.0) as i32;
        let dx = (x2 - x1).abs();
        let sx = if x1 < x2 { 1 } else { -1 };
        let dy = -(y2 - y1).abs();
        let sy = if y1 < y2 { 1 } else { -1 };
        let mut err = dx + dy;
        let mut cx = x1;
        let mut cy = y1;

        loop {
            if radius == 0 {
                bmp.blend_pixel(cx, cy, p.color);
            } else {
                for oy in -radius..=radius {
                    for ox in -radius..=radius {
                        if ox * ox + oy * oy <= radius * radius {
                            bmp.blend_pixel(cx + ox, cy + oy, p.color);
                        }
                    }
                }
            }
            if cx == x2 && cy == y2 {
                break;
            }
            let e2 = 2 * err;
            if e2 >= dy {
                err += dy;
                cx += sx;
            }
            if e2 <= dx {
                err += dx;
                cy += sy;
            }
        }
        GpStatus::Ok
    }

    pub fn GdipFillEllipseI(
        &mut self,
        graphics: u32,
        brush: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(g) = self.graphics.get(&graphics).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(b) = self.brushes.get(&brush).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(bmp) = self.bitmaps.get_mut(&g.bitmap_handle) else {
            return GpStatus::InvalidParameter;
        };
        if width <= 0 || height <= 0 {
            return GpStatus::Ok;
        }
        let rx = (width as f32) * 0.5;
        let ry = (height as f32) * 0.5;
        let cx = (x as f32) + rx;
        let cy = (y as f32) + ry;

        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = x.saturating_add(width).min(bmp.width);
        let y1 = y.saturating_add(height).min(bmp.height);

        for py in y0..y1 {
            let ny = (((py as f32) + 0.5) - cy) / ry;
            let ny2 = ny * ny;
            if ny2 > 1.0 {
                continue;
            }
            for px in x0..x1 {
                let nx = (((px as f32) + 0.5) - cx) / rx;
                if nx * nx + ny2 <= 1.0 {
                    bmp.blend_pixel(px, py, b.color);
                }
            }
        }
        GpStatus::Ok
    }

    /// Bilinear-filtered draw of `image` into destination rectangle `(x, y, width, height)`
    /// with Porter-Duff source-over alpha compositing.
    pub fn GdipDrawImageRectI(
        &mut self,
        graphics: u32,
        image: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(g) = self.graphics.get(&graphics).copied() else {
            return GpStatus::InvalidParameter;
        };
        let Some(src_snapshot) = self.bitmaps.get(&image).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let Some(dst) = self.bitmaps.get_mut(&g.bitmap_handle) else {
            return GpStatus::InvalidParameter;
        };
        if width <= 0 || height <= 0 || src_snapshot.width <= 0 || src_snapshot.height <= 0 {
            return GpStatus::Ok;
        }

        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = x.saturating_add(width).min(dst.width);
        let y1 = y.saturating_add(height).min(dst.height);

        let scale_x = (src_snapshot.width as f32) / (width as f32);
        let scale_y = (src_snapshot.height as f32) / (height as f32);

        for py in y0..y1 {
            let v = (((py - y) as f32) + 0.5) * scale_y - 0.5;
            for px in x0..x1 {
                let u = (((px - x) as f32) + 0.5) * scale_x - 0.5;
                let sampled = src_snapshot.sample_bilinear(u, v);
                dst.blend_pixel(px, py, sampled);
            }
        }
        GpStatus::Ok
    }

    pub fn GdipBitmapGetPixel(&self, bitmap: u32, x: i32, y: i32) -> Result<u32, GpStatus> {
        self.ensure_initialized()?;
        let Some(bmp) = self.bitmaps.get(&bitmap) else {
            return Err(GpStatus::InvalidParameter);
        };
        if x < 0 || y < 0 || x >= bmp.width || y >= bmp.height {
            return Err(GpStatus::InvalidParameter);
        }
        Ok(bmp.get_pixel_unchecked(x, y))
    }

    pub fn GdipBitmapSetPixel(&mut self, bitmap: u32, x: i32, y: i32, color: u32) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        let Some(bmp) = self.bitmaps.get_mut(&bitmap) else {
            return GpStatus::InvalidParameter;
        };
        if x < 0 || y < 0 || x >= bmp.width || y >= bmp.height {
            return GpStatus::InvalidParameter;
        }
        bmp.set_pixel_unchecked(x, y, color);
        GpStatus::Ok
    }

    pub fn GdipDeleteGraphics(&mut self, graphics: u32) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        if self.graphics.remove(&graphics).is_some() {
            GpStatus::Ok
        } else {
            GpStatus::InvalidParameter
        }
    }

    pub fn GdipDisposeImage(&mut self, image: u32) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        if self.bitmaps.remove(&image).is_some() {
            GpStatus::Ok
        } else {
            GpStatus::InvalidParameter
        }
    }

    pub fn GdipDeleteBrush(&mut self, brush: u32) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        if self.brushes.remove(&brush).is_some() {
            GpStatus::Ok
        } else {
            GpStatus::InvalidParameter
        }
    }

    pub fn GdipDeletePen(&mut self, pen: u32) -> GpStatus {
        if let Err(s) = self.ensure_initialized() {
            return s;
        }
        if self.pens.remove(&pen).is_some() {
            GpStatus::Ok
        } else {
            GpStatus::InvalidParameter
        }
    }

    pub fn bitmap_pixels(&self, bitmap: u32) -> Option<&[u8]> {
        self.bitmaps.get(&bitmap).map(|b| b.pixels.as_slice())
    }
}

// ============================================================================
// usp10.dll (Uniscribe Complex Text Shaping)
// ============================================================================

pub const USP_S_OK: i32 = 0;
pub const USP_E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const USP_E_OUTOFMEMORY: i32 = -2147024882; // 0x8007000E
pub const USP_E_PENDING: i32 = -2147483638; // 0x8000000A

pub const SCRIPT_UNDEFINED: u16 = 0;
pub const SCRIPT_LATIN: u16 = 1;
pub const SCRIPT_ARABIC: u16 = 2;
pub const SCRIPT_HEBREW: u16 = 3;
pub const SCRIPT_CJK: u16 = 4;
pub const SCRIPT_DIGITS: u16 = 5;
pub const SCRIPT_PUNCTUATION: u16 = 6;
pub const SCRIPT_WHITESPACE: u16 = 7;

pub const SSA_GLYPHS: u32 = 0x0000_0080;
pub const SSA_RTL: u32 = 0x0000_0008;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptControl {
    pub u_default_language: u16,
    pub f_context_digits: bool,
    pub f_invert_pre_bound_dir: bool,
    pub f_invert_post_bound_dir: bool,
    pub f_link_string_before: bool,
    pub f_link_string_after: bool,
    pub f_neutral_override: bool,
    pub f_numeric_override: bool,
    pub f_legacy_bidi_class: bool,
    pub f_merge_neutral_items: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptState {
    pub u_bidi_level: u8,
    pub f_override_direction: bool,
    pub f_inhibit_sym_swap: bool,
    pub f_char_shape: bool,
    pub f_digit_substitute: bool,
    pub f_inhibit_ligate: bool,
    pub f_display_zwg: bool,
    pub f_arabic_num_context: bool,
    pub f_gcp_clusters: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptAnalysis {
    pub e_script: u16,
    pub f_rtl: bool,
    pub f_layout_rtl: bool,
    pub f_link_before: bool,
    pub f_link_after: bool,
    pub f_logical_order: bool,
    pub f_no_glyph_index: bool,
    pub s: ScriptState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScriptItem {
    pub i_char_pos: i32,
    pub a: ScriptAnalysis,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptVisAttr {
    pub u_justification: u8,
    pub f_cluster_start: bool,
    pub f_diacritic: bool,
    pub f_zero_width: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GOffset {
    pub du: i32,
    pub dv: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Abc {
    pub abc_a: i32,
    pub abc_b: u32,
    pub abc_c: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PositionedGlyph {
    pub x: i32,
    pub y: i32,
    pub glyph: u16,
    pub advance: i32,
    pub is_rtl: bool,
}

#[derive(Debug, Clone)]
struct ShapedRun {
    start_cp: usize,
    end_cp: usize,
    analysis: ScriptAnalysis,
    glyphs: Vec<u16>,
    advances: Vec<i32>,
    goffsets: Vec<GOffset>,
    /// Visual X start of this run relative to string origin 0.
    visual_x: i32,
    total_width: i32,
    /// Per-character advance widths in logical order (length = end_cp - start_cp).
    char_advances: Vec<i32>,
}

#[derive(Debug, Clone)]
struct ScriptStringState {
    text_len: usize,
    runs: Vec<ShapedRun>,
    visual_order: Vec<usize>,
    total_width: i32,
    base_rtl: bool,
}

fn classify_code_unit(ch: u16) -> u16 {
    match ch {
        0x0009 | 0x000A | 0x000D | 0x0020 | 0x00A0 | 0x3000 => SCRIPT_WHITESPACE,
        0x0030..=0x0039 | 0x0660..=0x0669 | 0x06F0..=0x06F9 => SCRIPT_DIGITS,
        0x0590..=0x05FF | 0xFB1D..=0xFB4F => SCRIPT_HEBREW,
        0x0600..=0x065F
        | 0x066A..=0x06EF
        | 0x06FA..=0x06FF
        | 0x0750..=0x077F
        | 0x08A0..=0x08FF
        | 0xFB50..=0xFDFF
        | 0xFE70..=0xFEFF => SCRIPT_ARABIC,
        0x3001..=0x30FF
        | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xAC00..=0xD7AF
        | 0xF900..=0xFAFF
        | 0xFF00..=0xFFEF => SCRIPT_CJK,
        0x0041..=0x005A
        | 0x0061..=0x007A
        | 0x00C0..=0x024F
        | 0x0300..=0x036F
        | 0x1E00..=0x1EFF => SCRIPT_LATIN,
        0x0021..=0x002F | 0x003A..=0x0040 | 0x005B..=0x0060 | 0x007B..=0x007E => SCRIPT_PUNCTUATION,
        _ => SCRIPT_LATIN,
    }
}

fn is_combining_mark(ch: u16) -> bool {
    matches!(ch, 0x0300..=0x036F | 0x0591..=0x05C7 | 0x064B..=0x065F | 0x0670)
}

/// Basic Arabic contextual form mapping for common letters when shaping.
fn arabic_shape_glyph(ch: u16, join_prev: bool, join_next: bool) -> u16 {
    let base = match ch {
        0x0627 => Some((0xFE8D, false)), // Alef (right-joining only)
        0x0628 => Some((0xFE8F, true)),  // Beh
        0x062A => Some((0xFE95, true)),  // Teh
        0x062B => Some((0xFE99, true)),  // Theh
        0x062C => Some((0xFE9D, true)),  // Jeem
        0x062D => Some((0xFEA1, true)),  // Hah
        0x062E => Some((0xFEA5, true)),  // Khah
        0x062F => Some((0xFEA9, false)), // Dal
        0x0631 => Some((0xFEAD, false)), // Reh
        0x0633 => Some((0xFEB1, true)),  // Seen
        0x0634 => Some((0xFEB5, true)),  // Sheen
        0x0639 => Some((0xFEC9, true)),  // Ain
        0x0641 => Some((0xFED1, true)),  // Feh
        0x0643 => Some((0xFED9, true)),  // Kaf
        0x0644 => Some((0xFEDD, true)),  // Lam
        0x0645 => Some((0xFEE1, true)),  // Meem
        0x0646 => Some((0xFEE5, true)),  // Noon
        0x0647 => Some((0xFEE9, true)),  // Heh
        0x0648 => Some((0xFEED, false)), // Waw
        0x064A => Some((0xFEF1, true)),  // Yeh
        _ => None,
    };
    let Some((isolated, dual_joining)) = base else {
        return ch;
    };
    if !dual_joining {
        if join_prev {
            isolated + 1 // final
        } else {
            isolated
        }
    } else {
        match (join_prev, join_next) {
            (false, false) => isolated,
            (true, false) => isolated + 1,  // final
            (false, true) => isolated + 2,  // initial
            (true, true) => isolated + 3,   // medial
        }
    }
}

fn arabic_can_join_next(ch: u16) -> bool {
    matches!(
        ch,
        0x0628
            | 0x062A
            | 0x062B
            | 0x062C
            | 0x062D
            | 0x062E
            | 0x0633
            | 0x0634
            | 0x0639
            | 0x0641
            | 0x0643
            | 0x0644
            | 0x0645
            | 0x0646
            | 0x0647
            | 0x064A
    )
}

fn arabic_can_join_prev(ch: u16) -> bool {
    arabic_can_join_next(ch) || matches!(ch, 0x0627 | 0x062F | 0x0631 | 0x0648)
}

fn glyph_advance(glyph: u16, vis: ScriptVisAttr, script: u16, font_size_px: i32) -> i32 {
    if vis.f_zero_width || vis.f_diacritic {
        return 0;
    }
    let fs = font_size_px.max(4);
    match script {
        SCRIPT_CJK => fs,
        SCRIPT_WHITESPACE => (fs / 3).max(2),
        _ => match glyph {
            0x0069 | 0x006C | 0x0049 | 0x002E | 0x002C | 0x0021 | 0x003A | 0x003B => (fs / 3).max(2),
            0x004D | 0x0057 | 0x006D | 0x0077 => ((fs * 3) / 4).max(4),
            _ => (fs / 2).max(3),
        },
    }
}

#[derive(Debug, Default)]
pub struct UniscribeRuntime {
    strings: HashMap<u32, ScriptStringState>,
    next_ssa: u32,
}

impl UniscribeRuntime {
    pub fn new() -> Self {
        Self {
            strings: HashMap::new(),
            next_ssa: 1,
        }
    }

    pub fn ScriptItemize(
        &self,
        text: &[u16],
        max_items: usize,
        _control: Option<&ScriptControl>,
        state: Option<&ScriptState>,
    ) -> Result<Vec<ScriptItem>, i32> {
        if max_items < 2 {
            return Err(USP_E_INVALIDARG);
        }
        let base_state = state.copied().unwrap_or_default();
        let base_level = base_state.u_bidi_level;

        if text.is_empty() {
            return Ok(vec![ScriptItem {
                i_char_pos: 0,
                a: ScriptAnalysis {
                    e_script: SCRIPT_UNDEFINED,
                    s: base_state,
                    ..Default::default()
                },
            }]);
        }

        let mut items: Vec<ScriptItem> = Vec::new();
        let mut prev_strong_rtl = (base_level & 1) == 1;

        for (i, &ch) in text.iter().enumerate() {
            let mut script = classify_code_unit(ch);
            // Combining marks stay in the same script run as their base character.
            if is_combining_mark(ch) && !items.is_empty() {
                continue;
            }

            let level = match script {
                SCRIPT_ARABIC | SCRIPT_HEBREW => {
                    prev_strong_rtl = true;
                    if (base_level & 1) == 1 {
                        base_level
                    } else {
                        base_level + 1
                    }
                }
                SCRIPT_LATIN | SCRIPT_CJK => {
                    prev_strong_rtl = false;
                    if (base_level & 1) == 0 {
                        base_level
                    } else {
                        base_level + 1
                    }
                }
                SCRIPT_DIGITS => {
                    // Digits always lay out LTR: level 2 inside RTL, level 0 inside LTR.
                    if prev_strong_rtl {
                        if (base_level & 1) == 1 {
                            base_level + 1
                        } else {
                            base_level + 2
                        }
                    } else if (base_level & 1) == 0 {
                        base_level
                    } else {
                        base_level + 1
                    }
                }
                SCRIPT_WHITESPACE | SCRIPT_PUNCTUATION => {
                    // Neutral characters inherit the surrounding level.
                    if prev_strong_rtl {
                        if (base_level & 1) == 1 {
                            base_level
                        } else {
                            base_level + 1
                        }
                    } else {
                        base_level
                    }
                }
                _ => base_level,
            };

            // Normalize neutral script into previous run if level matches and not splitting strong runs.
            if (script == SCRIPT_WHITESPACE || script == SCRIPT_PUNCTUATION) && !items.is_empty() {
                if let Some(last) = items.last() {
                    if last.a.s.u_bidi_level == level
                        && matches!(
                            last.a.e_script,
                            SCRIPT_LATIN | SCRIPT_ARABIC | SCRIPT_HEBREW | SCRIPT_CJK | SCRIPT_DIGITS
                        )
                    {
                        script = last.a.e_script;
                    }
                }
            }

            let is_rtl = (level & 1) == 1;
            let mut run_state = base_state;
            run_state.u_bidi_level = level;
            run_state.f_arabic_num_context = script == SCRIPT_ARABIC;

            let analysis = ScriptAnalysis {
                e_script: script,
                f_rtl: is_rtl,
                f_layout_rtl: is_rtl,
                f_link_before: false,
                f_link_after: false,
                f_logical_order: false,
                f_no_glyph_index: false,
                s: run_state,
            };

            let need_new = match items.last() {
                None => true,
                Some(last) => {
                    last.a.e_script != analysis.e_script
                        || last.a.s.u_bidi_level != analysis.s.u_bidi_level
                }
            };
            if need_new {
                if items.len() + 1 >= max_items {
                    return Err(USP_E_OUTOFMEMORY);
                }
                items.push(ScriptItem {
                    i_char_pos: i as i32,
                    a: analysis,
                });
            }
        }

        // Sentinel item required by Windows ScriptItemize.
        items.push(ScriptItem {
            i_char_pos: text.len() as i32,
            a: ScriptAnalysis {
                e_script: SCRIPT_UNDEFINED,
                s: base_state,
                ..Default::default()
            },
        });
        Ok(items)
    }

    pub fn ScriptShape(
        &self,
        chars: &[u16],
        analysis: &mut ScriptAnalysis,
    ) -> Result<(Vec<u16>, Vec<u16>, Vec<ScriptVisAttr>), i32> {
        let n = chars.len();
        if n == 0 {
            return Ok((Vec::new(), Vec::new(), Vec::new()));
        }

        let mut logical_glyphs = Vec::with_capacity(n);
        let mut logical_attrs = Vec::with_capacity(n);
        let mut log_clust = vec![0u16; n];

        let mut cur_cluster: u16 = 0;
        for i in 0..n {
            let ch = chars[i];
            let diacritic = is_combining_mark(ch);
            let glyph = if analysis.e_script == SCRIPT_ARABIC && !diacritic {
                let join_prev = if i > 0 {
                    arabic_can_join_next(chars[i - 1])
                } else {
                    analysis.f_link_before
                };
                let join_next = if i + 1 < n {
                    arabic_can_join_prev(chars[i + 1])
                } else {
                    analysis.f_link_after
                };
                arabic_shape_glyph(ch, join_prev, join_next)
            } else {
                ch
            };

            if !diacritic {
                cur_cluster = logical_glyphs.len() as u16;
            }
            log_clust[i] = cur_cluster;
            logical_glyphs.push(glyph);
            logical_attrs.push(ScriptVisAttr {
                u_justification: if ch == 0x0020 { 2 } else { 0 },
                f_cluster_start: !diacritic,
                f_diacritic: diacritic,
                f_zero_width: diacritic,
            });
        }

        if analysis.f_rtl && !analysis.f_logical_order {
            let g_len = logical_glyphs.len();
            logical_glyphs.reverse();
            logical_attrs.reverse();
            for c in &mut log_clust {
                *c = (g_len - 1 - (*c as usize)) as u16;
            }
        }

        Ok((logical_glyphs, log_clust, logical_attrs))
    }

    pub fn ScriptPlace(
        &self,
        glyphs: &[u16],
        vis_attrs: &[ScriptVisAttr],
        analysis: &ScriptAnalysis,
        font_size_px: i32,
    ) -> Result<(Vec<i32>, Vec<GOffset>, Abc), i32> {
        if glyphs.len() != vis_attrs.len() {
            return Err(USP_E_INVALIDARG);
        }
        let mut advances = Vec::with_capacity(glyphs.len());
        let mut goffsets = Vec::with_capacity(glyphs.len());
        let mut total_b: u32 = 0;

        for (&g, &va) in glyphs.iter().zip(vis_attrs.iter()) {
            let adv = glyph_advance(g, va, analysis.e_script, font_size_px);
            advances.push(adv);
            goffsets.push(GOffset { du: 0, dv: 0 });
            total_b = total_b.saturating_add(adv.max(0) as u32);
        }

        let abc = Abc {
            abc_a: 0,
            abc_b: total_b,
            abc_c: 0,
        };
        Ok((advances, goffsets, abc))
    }

    pub fn ScriptStringAnalyse(
        &mut self,
        text: &[u16],
        font_size_px: i32,
        flags: u32,
    ) -> Result<u32, i32> {
        let base_rtl = (flags & SSA_RTL) != 0;
        let init_state = ScriptState {
            u_bidi_level: if base_rtl { 1 } else { 0 },
            ..Default::default()
        };
        let items = self.ScriptItemize(text, text.len().saturating_add(2), None, Some(&init_state))?;

        let mut runs = Vec::new();
        let run_count = items.len().saturating_sub(1);
        for idx in 0..run_count {
            let start_cp = items[idx].i_char_pos as usize;
            let end_cp = items[idx + 1].i_char_pos as usize;
            let mut analysis = items[idx].a;
            let slice = &text[start_cp..end_cp];

            let (glyphs, _log_clust, vis_attrs) = self.ScriptShape(slice, &mut analysis)?;
            let (advances, goffsets, abc) =
                self.ScriptPlace(&glyphs, &vis_attrs, &analysis, font_size_px)?;

            // Build logical per-character advances so CP<->X is exact for both LTR and RTL.
            let mut char_advances = Vec::with_capacity(slice.len());
            for (ci, &ch) in slice.iter().enumerate() {
                let va = ScriptVisAttr {
                    u_justification: if ch == 0x0020 { 2 } else { 0 },
                    f_cluster_start: !is_combining_mark(ch),
                    f_diacritic: is_combining_mark(ch),
                    f_zero_width: is_combining_mark(ch),
                };
                let g = if analysis.f_rtl && !analysis.f_logical_order {
                    glyphs[slice.len() - 1 - ci]
                } else {
                    glyphs[ci]
                };
                char_advances.push(glyph_advance(g, va, analysis.e_script, font_size_px));
            }

            runs.push(ShapedRun {
                start_cp,
                end_cp,
                analysis,
                glyphs,
                advances,
                goffsets,
                visual_x: 0,
                total_width: abc.abc_b as i32,
                char_advances,
            });
        }

        // UAX #9 L2 BiDi visual reordering by embedding level.
        let mut visual_order: Vec<usize> = (0..runs.len()).collect();
        let max_level = runs
            .iter()
            .map(|r| r.analysis.s.u_bidi_level)
            .max()
            .unwrap_or(0);
        let min_odd = runs
            .iter()
            .map(|r| r.analysis.s.u_bidi_level)
            .filter(|&l| (l & 1) == 1)
            .min()
            .unwrap_or(max_level.saturating_add(1));

        if min_odd <= max_level {
            for level in (min_odd..=max_level).rev() {
                let mut i = 0;
                while i < visual_order.len() {
                    if runs[visual_order[i]].analysis.s.u_bidi_level >= level {
                        let start = i;
                        while i < visual_order.len()
                            && runs[visual_order[i]].analysis.s.u_bidi_level >= level
                        {
                            i += 1;
                        }
                        visual_order[start..i].reverse();
                    } else {
                        i += 1;
                    }
                }
            }
        }

        let mut cursor_x = 0i32;
        for &run_idx in &visual_order {
            runs[run_idx].visual_x = cursor_x;
            cursor_x = cursor_x.saturating_add(runs[run_idx].total_width);
        }

        let handle = self.next_ssa;
        self.next_ssa = self.next_ssa.wrapping_add(1).max(1);
        self.strings.insert(
            handle,
            ScriptStringState {
                text_len: text.len(),
                runs,
                visual_order,
                total_width: cursor_x,
                base_rtl,
            },
        );
        Ok(handle)
    }

    pub fn ScriptStringOut(
        &self,
        ssa: u32,
        x: i32,
        y: i32,
        _options: u32,
    ) -> Result<Vec<PositionedGlyph>, i32> {
        let Some(st) = self.strings.get(&ssa) else {
            return Err(USP_E_INVALIDARG);
        };
        let mut out = Vec::new();
        for &run_idx in &st.visual_order {
            let run = &st.runs[run_idx];
            let mut gx = x.saturating_add(run.visual_x);
            for ((&glyph, &adv), &off) in run
                .glyphs
                .iter()
                .zip(run.advances.iter())
                .zip(run.goffsets.iter())
            {
                out.push(PositionedGlyph {
                    x: gx.saturating_add(off.du),
                    y: y.saturating_add(off.dv),
                    glyph,
                    advance: adv,
                    is_rtl: run.analysis.f_rtl,
                });
                gx = gx.saturating_add(adv);
            }
        }
        Ok(out)
    }

    pub fn ScriptStringCPtoX(&self, ssa: u32, icp: i32, trailing: bool) -> Result<i32, i32> {
        let Some(st) = self.strings.get(&ssa) else {
            return Err(USP_E_INVALIDARG);
        };
        if st.text_len == 0 {
            return Ok(0);
        }
        if icp < 0 {
            return Ok(if st.base_rtl { st.total_width } else { 0 });
        }
        let cp = icp as usize;
        if cp >= st.text_len {
            return Ok(if st.base_rtl { 0 } else { st.total_width });
        }
        for run in &st.runs {
            if cp >= run.start_cp && cp < run.end_cp {
                let rel = cp - run.start_cp;
                let prefix: i32 = run.char_advances[..rel].iter().sum();
                let adv = run.char_advances[rel];
                let x = if run.analysis.f_rtl {
                    // RTL: leading edge is right side of glyph, trailing edge is left side.
                    if trailing {
                        run.visual_x + run.total_width - prefix - adv
                    } else {
                        run.visual_x + run.total_width - prefix
                    }
                } else {
                    // LTR: leading edge is left side of glyph, trailing edge is right side.
                    if trailing {
                        run.visual_x + prefix + adv
                    } else {
                        run.visual_x + prefix
                    }
                };
                return Ok(x);
            }
        }
        Err(USP_E_INVALIDARG)
    }

    pub fn ScriptStringXtoCP(&self, ssa: u32, x: i32) -> Result<(i32, i32), i32> {
        let Some(st) = self.strings.get(&ssa) else {
            return Err(USP_E_INVALIDARG);
        };
        if st.text_len == 0 {
            return Ok((-1, 0));
        }
        if x < 0 {
            return if st.base_rtl {
                Ok((st.text_len as i32, 0))
            } else {
                Ok((-1, 1))
            };
        }
        if x >= st.total_width {
            return if st.base_rtl {
                Ok((-1, 1))
            } else {
                Ok((st.text_len as i32, 0))
            };
        }

        for &run_idx in &st.visual_order {
            let run = &st.runs[run_idx];
            let run_end_x = run.visual_x + run.total_width;
            if x >= run.visual_x && x < run_end_x {
                let local_x = x - run.visual_x;
                if run.analysis.f_rtl {
                    // Walk from right edge of run toward left edge.
                    let mut dist_from_right = run.total_width - local_x;
                    for (rel, &adv) in run.char_advances.iter().enumerate() {
                        if dist_from_right <= adv || rel + 1 == run.char_advances.len() {
                            let trailing = if dist_from_right > adv / 2 { 1 } else { 0 };
                            return Ok(((run.start_cp + rel) as i32, trailing));
                        }
                        dist_from_right -= adv;
                    }
                } else {
                    let mut acc = 0i32;
                    for (rel, &adv) in run.char_advances.iter().enumerate() {
                        if local_x < acc + adv || rel + 1 == run.char_advances.len() {
                            let trailing = if (local_x - acc) >= (adv + 1) / 2 { 1 } else { 0 };
                            return Ok(((run.start_cp + rel) as i32, trailing));
                        }
                        acc += adv;
                    }
                }
            }
        }
        Ok((st.text_len as i32, 0))
    }

    pub fn ScriptStringFree(&mut self, ssa: u32) -> i32 {
        if self.strings.remove(&ssa).is_some() {
            USP_S_OK
        } else {
            USP_E_INVALIDARG
        }
    }
}

// ============================================================================
// imm32.dll (Input Method Manager)
// ============================================================================

pub const GCS_COMPSTR: u32 = 0x0008;
pub const GCS_COMPATTR: u32 = 0x0010;
pub const GCS_COMPCLAUSE: u32 = 0x0020;
pub const GCS_CURSORPOS: u32 = 0x0080;
pub const GCS_RESULTSTR: u32 = 0x0800;

pub const SCS_SETSTR: u32 = 0x0009;

pub const CFS_DEFAULT: u32 = 0x0000;
pub const CFS_RECT: u32 = 0x0001;
pub const CFS_POINT: u32 = 0x0002;
pub const CFS_FORCE_POSITION: u32 = 0x0020;

pub const IMM_ERROR_NODATA: i32 = -1;
pub const IMM_ERROR_GENERAL: i32 = -2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImmPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImmRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CompositionForm {
    pub dw_style: u32,
    pub pt_current_pos: ImmPoint,
    pub rc_area: ImmRect,
}

#[derive(Debug, Clone, Default)]
struct ImcState {
    open: bool,
    comp_str: Vec<u16>,
    result_str: Vec<u16>,
    comp_attr: Vec<u8>,
    cursor_pos: u32,
    comp_form: CompositionForm,
}

#[derive(Debug, Default)]
pub struct Imm32Runtime {
    contexts: HashMap<u32, ImcState>,
    hwnd_to_imc: HashMap<u32, u32>,
    next_imc: u32,
}

impl Imm32Runtime {
    pub fn new() -> Self {
        Self {
            contexts: HashMap::new(),
            hwnd_to_imc: HashMap::new(),
            next_imc: 1,
        }
    }

    pub fn ImmCreateContext(&mut self) -> u32 {
        let himc = self.next_imc;
        self.next_imc = self.next_imc.wrapping_add(1).max(1);
        self.contexts.insert(himc, ImcState::default());
        himc
    }

    pub fn ImmDestroyContext(&mut self, himc: u32) -> bool {
        if self.contexts.remove(&himc).is_some() {
            self.hwnd_to_imc.retain(|_, v| *v != himc);
            true
        } else {
            false
        }
    }

    pub fn ImmGetContext(&mut self, hwnd: u32) -> u32 {
        if hwnd == 0 {
            return 0;
        }
        if let Some(&himc) = self.hwnd_to_imc.get(&hwnd) {
            return himc;
        }
        let himc = self.ImmCreateContext();
        self.hwnd_to_imc.insert(hwnd, himc);
        himc
    }

    pub fn ImmReleaseContext(&mut self, hwnd: u32, himc: u32) -> bool {
        if hwnd == 0 || himc == 0 {
            return false;
        }
        self.contexts.contains_key(&himc)
    }

    pub fn ImmAssociateContext(&mut self, hwnd: u32, himc: u32) -> u32 {
        if hwnd == 0 {
            return 0;
        }
        let prev = self.hwnd_to_imc.get(&hwnd).copied().unwrap_or(0);
        if himc == 0 {
            self.hwnd_to_imc.insert(hwnd, 0);
        } else if self.contexts.contains_key(&himc) {
            self.hwnd_to_imc.insert(hwnd, himc);
        }
        prev
    }

    pub fn ImmGetOpenStatus(&self, himc: u32) -> bool {
        self.contexts.get(&himc).map(|c| c.open).unwrap_or(false)
    }

    pub fn ImmSetOpenStatus(&mut self, himc: u32, open: bool) -> bool {
        let Some(ctx) = self.contexts.get_mut(&himc) else {
            return false;
        };
        ctx.open = open;
        true
    }

    pub fn ImmGetCompositionStringW(&self, himc: u32, index: u32) -> Result<Vec<u8>, i32> {
        let Some(ctx) = self.contexts.get(&himc) else {
            return Err(IMM_ERROR_GENERAL);
        };
        match index {
            GCS_COMPSTR => {
                let mut bytes = Vec::with_capacity(ctx.comp_str.len() * 2);
                for &u in &ctx.comp_str {
                    bytes.extend_from_slice(&u.to_le_bytes());
                }
                Ok(bytes)
            }
            GCS_RESULTSTR => {
                let mut bytes = Vec::with_capacity(ctx.result_str.len() * 2);
                for &u in &ctx.result_str {
                    bytes.extend_from_slice(&u.to_le_bytes());
                }
                Ok(bytes)
            }
            GCS_COMPATTR => Ok(ctx.comp_attr.clone()),
            GCS_CURSORPOS => Ok(ctx.cursor_pos.to_le_bytes().to_vec()),
            _ => Err(IMM_ERROR_NODATA),
        }
    }

    pub fn ImmSetCompositionStringW(
        &mut self,
        himc: u32,
        index: u32,
        comp: Option<&[u16]>,
        _read: Option<&[u16]>,
    ) -> bool {
        let Some(ctx) = self.contexts.get_mut(&himc) else {
            return false;
        };
        if index != SCS_SETSTR && index != GCS_COMPSTR && index != GCS_RESULTSTR {
            return false;
        }
        if let Some(text) = comp {
            if index == GCS_RESULTSTR {
                ctx.result_str = text.to_vec();
            } else {
                ctx.comp_str = text.to_vec();
                ctx.comp_attr = vec![0u8; text.len()];
                ctx.cursor_pos = text.len() as u32;
            }
        }
        true
    }

    /// Commit the current composition string into `GCS_RESULTSTR` and clear `GCS_COMPSTR`.
    pub fn commit_composition(&mut self, himc: u32) -> bool {
        let Some(ctx) = self.contexts.get_mut(&himc) else {
            return false;
        };
        ctx.result_str = std::mem::take(&mut ctx.comp_str);
        ctx.comp_attr.clear();
        ctx.cursor_pos = 0;
        true
    }

    pub fn ImmSetCompositionWindow(&mut self, himc: u32, form: CompositionForm) -> bool {
        let Some(ctx) = self.contexts.get_mut(&himc) else {
            return false;
        };
        ctx.comp_form = form;
        true
    }

    pub fn ImmGetCompositionWindow(&self, himc: u32) -> Option<CompositionForm> {
        self.contexts.get(&himc).map(|c| c.comp_form)
    }
}
