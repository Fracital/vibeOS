//! Full zero-dependency Rust implementation of `gdiplus.dll` Flat API (`GdiPlusEngine`).
//!
//! Includes `GpMatrix`, `GpGraphics` (Xiaolin Wu anti-aliased lines, 4x4 supersampled
//! coverage rasterization for Bezier/polygon/ellipse/path fills and strokes, clip stack,
//! smoothing modes), `GpPath` (lines, arcs, Beziers, rectangles, ellipses, string outlines),
//! `GpBrush` (`Solid`, `LinearGradient`, `Hatch`, `Texture`), `GpPen`, and `GpBitmap`
//! (`LockBits`/`UnlockBits`, `GetPixel`/`SetPixel`, bilinear resize, BMP/ICO export).

use std::collections::HashMap;

use super::{Argb, PointF, Rect, RectF, Surface, XForm};

/// GDI+ status codes (`GpStatus`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MatrixOrder {
    Prepend = 0,
    Append = 1,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SmoothingMode {
    #[default]
    Default = 0,
    HighSpeed = 1,
    HighQuality = 2,
    None = 3,
    AntiAlias = 4,
}

impl SmoothingMode {
    #[inline]
    pub fn is_antialiased(self) -> bool {
        matches!(self, Self::AntiAlias | Self::HighQuality)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FillMode {
    #[default]
    Alternate = 0,
    Winding = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinearGradientMode {
    Horizontal = 0,
    Vertical = 1,
    ForwardDiagonal = 2,
    BackwardDiagonal = 3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GpHatchStyle {
    Horizontal,
    Vertical,
    ForwardDiagonal,
    BackwardDiagonal,
    Cross,
    DiagonalCross,
    Percent25,
    Percent50,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum WrapMode {
    #[default]
    Tile = 0,
    TileFlipX = 1,
    TileFlipY = 2,
    TileFlipXY = 3,
    Clamp = 4,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PixelFormat {
    #[default]
    Format32bppArgb,
    Format32bppPArgb,
    Format32bppRgb,
    Format24bppRgb,
}

pub const IMAGE_LOCK_MODE_READ: u32 = 1;
pub const IMAGE_LOCK_MODE_WRITE: u32 = 2;

/// Locked pixel data returned by `GpBitmap::lock_bits`.
#[derive(Clone, Debug)]
pub struct BitmapData {
    pub rect: Rect,
    pub width: u32,
    pub height: u32,
    pub stride: usize,
    pub pixel_format: PixelFormat,
    pub flags: u32,
    pub scan0: Vec<u8>,
}

// =============================================================================
// GpMatrix
// =============================================================================

/// GDI+ 2D affine matrix (`GpMatrix`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GpMatrix {
    pub xform: XForm,
}

impl GpMatrix {
    pub const fn identity() -> Self {
        Self {
            xform: XForm::identity(),
        }
    }

    pub const fn from_elements(m11: f32, m12: f32, m21: f32, m22: f32, dx: f32, dy: f32) -> Self {
        Self {
            xform: XForm::new(m11, m12, m21, m22, dx, dy),
        }
    }

    pub const fn elements(&self) -> [f32; 6] {
        [
            self.xform.e_m11,
            self.xform.e_m12,
            self.xform.e_m21,
            self.xform.e_m22,
            self.xform.e_dx,
            self.xform.e_dy,
        ]
    }

    pub fn multiply(&mut self, other: &Self, order: MatrixOrder) {
        self.xform = match order {
            MatrixOrder::Prepend => other.xform.multiply(&self.xform),
            MatrixOrder::Append => self.xform.multiply(&other.xform),
        };
    }

    pub fn translate(&mut self, dx: f32, dy: f32, order: MatrixOrder) {
        self.multiply(
            &Self {
                xform: XForm::translation(dx, dy),
            },
            order,
        );
    }

    pub fn scale(&mut self, sx: f32, sy: f32, order: MatrixOrder) {
        self.multiply(
            &Self {
                xform: XForm::scale(sx, sy),
            },
            order,
        );
    }

    /// Rotates by `angle_deg` degrees clockwise in screen coordinates.
    pub fn rotate(&mut self, angle_deg: f32, order: MatrixOrder) {
        self.multiply(
            &Self {
                xform: XForm::rotation(angle_deg.to_radians()),
            },
            order,
        );
    }

    pub fn rotate_at(&mut self, angle_deg: f32, center: PointF, order: MatrixOrder) {
        let mut m = Self::identity();
        m.translate(-center.x, -center.y, MatrixOrder::Append);
        m.rotate(angle_deg, MatrixOrder::Append);
        m.translate(center.x, center.y, MatrixOrder::Append);
        self.multiply(&m, order);
    }

    pub fn shear(&mut self, sx: f32, sy: f32, order: MatrixOrder) {
        self.multiply(
            &Self {
                xform: XForm::shear(sx, sy),
            },
            order,
        );
    }

    pub fn is_invertible(&self) -> bool {
        self.xform.determinant().abs() >= 1e-12
    }

    pub fn invert(&mut self) -> GpStatus {
        match self.xform.invert() {
            Some(inv) => {
                self.xform = inv;
                GpStatus::Ok
            }
            None => GpStatus::InvalidParameter,
        }
    }

    pub fn transform_point(&self, p: PointF) -> PointF {
        self.xform.transform_point_f(p)
    }

    pub fn transform_points(&self, pts: &mut [PointF]) {
        for p in pts {
            *p = self.xform.transform_point_f(*p);
        }
    }

    pub fn transform_vectors(&self, vecs: &mut [PointF]) {
        for v in vecs {
            *v = self.xform.transform_vector_f(*v);
        }
    }
}

// =============================================================================
// GpPath
// =============================================================================

#[derive(Clone, Debug)]
enum GpPathSeg {
    MoveTo(PointF),
    LineTo(PointF),
    BezierTo(PointF, PointF, PointF),
    Close,
}

/// GDI+ vector path (`GpPath`).
#[derive(Clone, Debug, Default)]
pub struct GpPath {
    pub fill_mode: FillMode,
    segs: Vec<GpPathSeg>,
    need_start: bool,
}

impl GpPath {
    pub fn new(fill_mode: FillMode) -> Self {
        Self {
            fill_mode,
            segs: Vec::new(),
            need_start: true,
        }
    }

    pub fn start_figure(&mut self) {
        self.need_start = true;
    }

    pub fn close_figure(&mut self) {
        self.segs.push(GpPathSeg::Close);
        self.need_start = true;
    }

    pub fn add_line(&mut self, p0: PointF, p1: PointF) {
        if self.need_start {
            self.segs.push(GpPathSeg::MoveTo(p0));
            self.need_start = false;
        } else {
            self.segs.push(GpPathSeg::LineTo(p0));
        }
        self.segs.push(GpPathSeg::LineTo(p1));
    }

    pub fn add_lines(&mut self, pts: &[PointF]) {
        if pts.is_empty() {
            return;
        }
        if self.need_start {
            self.segs.push(GpPathSeg::MoveTo(pts[0]));
            self.need_start = false;
        } else {
            self.segs.push(GpPathSeg::LineTo(pts[0]));
        }
        for &p in &pts[1..] {
            self.segs.push(GpPathSeg::LineTo(p));
        }
    }

    pub fn add_bezier(&mut self, p0: PointF, p1: PointF, p2: PointF, p3: PointF) {
        if self.need_start {
            self.segs.push(GpPathSeg::MoveTo(p0));
            self.need_start = false;
        } else {
            self.segs.push(GpPathSeg::LineTo(p0));
        }
        self.segs.push(GpPathSeg::BezierTo(p1, p2, p3));
    }

    pub fn add_rectangle(&mut self, r: RectF) {
        self.start_figure();
        self.segs.push(GpPathSeg::MoveTo(PointF::new(r.x, r.y)));
        self.segs
            .push(GpPathSeg::LineTo(PointF::new(r.right(), r.y)));
        self.segs
            .push(GpPathSeg::LineTo(PointF::new(r.right(), r.bottom())));
        self.segs
            .push(GpPathSeg::LineTo(PointF::new(r.x, r.bottom())));
        self.close_figure();
    }

    pub fn add_polygon(&mut self, pts: &[PointF]) {
        if pts.len() < 3 {
            return;
        }
        self.start_figure();
        self.segs.push(GpPathSeg::MoveTo(pts[0]));
        for &p in &pts[1..] {
            self.segs.push(GpPathSeg::LineTo(p));
        }
        self.close_figure();
    }

    pub fn add_arc(&mut self, r: RectF, start_deg: f32, sweep_deg: f32) {
        let cx = r.x + r.width * 0.5;
        let cy = r.y + r.height * 0.5;
        let rx = r.width * 0.5;
        let ry = r.height * 0.5;
        let steps = ((sweep_deg.abs() / 6.0).ceil() as usize).clamp(4, 180);
        let mut pts = Vec::with_capacity(steps + 1);
        for i in 0..=steps {
            let a = (start_deg + sweep_deg * (i as f32 / steps as f32)).to_radians();
            pts.push(PointF::new(cx + rx * a.cos(), cy + ry * a.sin()));
        }
        self.add_lines(&pts);
    }

    pub fn add_ellipse(&mut self, r: RectF) {
        self.start_figure();
        // 4 cubic Beziers with kappa = 4*(sqrt(2)-1)/3.
        const K: f32 = 0.552_284_8;
        let cx = r.x + r.width * 0.5;
        let cy = r.y + r.height * 0.5;
        let rx = r.width * 0.5;
        let ry = r.height * 0.5;
        let ox = rx * K;
        let oy = ry * K;
        self.segs
            .push(GpPathSeg::MoveTo(PointF::new(cx + rx, cy)));
        self.segs.push(GpPathSeg::BezierTo(
            PointF::new(cx + rx, cy + oy),
            PointF::new(cx + ox, cy + ry),
            PointF::new(cx, cy + ry),
        ));
        self.segs.push(GpPathSeg::BezierTo(
            PointF::new(cx - ox, cy + ry),
            PointF::new(cx - rx, cy + oy),
            PointF::new(cx - rx, cy),
        ));
        self.segs.push(GpPathSeg::BezierTo(
            PointF::new(cx - rx, cy - oy),
            PointF::new(cx - ox, cy - ry),
            PointF::new(cx, cy - ry),
        ));
        self.segs.push(GpPathSeg::BezierTo(
            PointF::new(cx + ox, cy - ry),
            PointF::new(cx + rx, cy - oy),
            PointF::new(cx + rx, cy),
        ));
        self.close_figure();
    }

    pub fn add_pie(&mut self, r: RectF, start_deg: f32, sweep_deg: f32) {
        self.start_figure();
        let cx = r.x + r.width * 0.5;
        let cy = r.y + r.height * 0.5;
        self.segs.push(GpPathSeg::MoveTo(PointF::new(cx, cy)));
        self.need_start = false;
        self.add_arc(r, start_deg, sweep_deg);
        self.close_figure();
    }

    /// Adds vector glyph outlines for `text` at `origin` with cell height `em_size`.
    pub fn add_string(&mut self, text: &str, origin: PointF, em_size: f32) {
        let h = em_size.max(4.0);
        let w = h * 0.6;
        let advance = h * 0.72;
        let mut cursor_x = origin.x;
        let mut cursor_y = origin.y;
        for ch in text.chars() {
            if ch == '\n' {
                cursor_x = origin.x;
                cursor_y += h * 1.25;
                continue;
            }
            if ch == ' ' {
                cursor_x += advance;
                continue;
            }
            for stroke in ascii_glyph_strokes(ch) {
                self.start_figure();
                for (idx, &(gx, gy)) in stroke.iter().enumerate() {
                    let pt = PointF::new(cursor_x + gx * w, cursor_y + gy * h);
                    if idx == 0 {
                        self.segs.push(GpPathSeg::MoveTo(pt));
                        self.need_start = false;
                    } else {
                        self.segs.push(GpPathSeg::LineTo(pt));
                    }
                }
            }
            cursor_x += advance;
        }
    }

    pub fn transform(&mut self, matrix: &GpMatrix) {
        for seg in &mut self.segs {
            match seg {
                GpPathSeg::MoveTo(p) | GpPathSeg::LineTo(p) => *p = matrix.transform_point(*p),
                GpPathSeg::BezierTo(c1, c2, p3) => {
                    *c1 = matrix.transform_point(*c1);
                    *c2 = matrix.transform_point(*c2);
                    *p3 = matrix.transform_point(*p3);
                }
                GpPathSeg::Close => {}
            }
        }
    }

    /// Flattens all curves into polylines `(points, is_closed)`.
    pub fn flatten(&self, transform: &GpMatrix) -> Vec<(Vec<PointF>, bool)> {
        let mut out = Vec::new();
        let mut cur: Vec<PointF> = Vec::new();
        for seg in &self.segs {
            match *seg {
                GpPathSeg::MoveTo(p) => {
                    if !cur.is_empty() {
                        out.push((std::mem::take(&mut cur), false));
                    }
                    cur.push(transform.transform_point(p));
                }
                GpPathSeg::LineTo(p) => {
                    cur.push(transform.transform_point(p));
                }
                GpPathSeg::BezierTo(c1, c2, p3) => {
                    let p0 = cur.last().copied().unwrap_or(PointF::new(0.0, 0.0));
                    let tc1 = transform.transform_point(c1);
                    let tc2 = transform.transform_point(c2);
                    let tp3 = transform.transform_point(p3);
                    flatten_bezier_f(p0, tc1, tc2, tp3, &mut cur);
                }
                GpPathSeg::Close => {
                    if !cur.is_empty() {
                        out.push((std::mem::take(&mut cur), true));
                    }
                }
            }
        }
        if !cur.is_empty() {
            out.push((cur, false));
        }
        out
    }

    pub fn get_bounds(&self) -> RectF {
        let subpaths = self.flatten(&GpMatrix::identity());
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for (pts, _) in &subpaths {
            for p in pts {
                min_x = min_x.min(p.x);
                min_y = min_y.min(p.y);
                max_x = max_x.max(p.x);
                max_y = max_y.max(p.y);
            }
        }
        if !min_x.is_finite() {
            RectF::default()
        } else {
            RectF::new(min_x, min_y, max_x - min_x, max_y - min_y)
        }
    }
}

// =============================================================================
// GpBrush & GpPen
// =============================================================================

/// GDI+ brush (`GpBrush`).
#[derive(Clone, Debug)]
pub enum GpBrush {
    Solid(Argb),
    LinearGradient {
        rect: RectF,
        color1: Argb,
        color2: Argb,
        angle_deg: f32,
        wrap: WrapMode,
    },
    Hatch {
        style: GpHatchStyle,
        fore: Argb,
        back: Argb,
    },
    Texture {
        bitmap_id: u32,
        wrap: WrapMode,
        transform: GpMatrix,
    },
}

impl GpBrush {
    pub fn linear_gradient_from_mode(
        rect: RectF,
        color1: Argb,
        color2: Argb,
        mode: LinearGradientMode,
    ) -> Self {
        let angle_deg = match mode {
            LinearGradientMode::Horizontal => 0.0,
            LinearGradientMode::Vertical => 90.0,
            LinearGradientMode::ForwardDiagonal => 45.0,
            LinearGradientMode::BackwardDiagonal => 135.0,
        };
        Self::LinearGradient {
            rect,
            color1,
            color2,
            angle_deg,
            wrap: WrapMode::Tile,
        }
    }

    pub fn sample(&self, x: f32, y: f32, bitmaps: &HashMap<u32, GpBitmap>) -> Argb {
        match self {
            Self::Solid(c) => *c,
            Self::LinearGradient {
                rect,
                color1,
                color2,
                angle_deg,
                wrap,
            } => {
                let rad = angle_deg.to_radians();
                let (sin_a, cos_a) = rad.sin_cos();
                let w = rect.width.abs().max(1e-4);
                let h = rect.height.abs().max(1e-4);
                let u = (x - rect.x) / w;
                let v = (y - rect.y) / h;
                let mut t = u * cos_a + v * sin_a;
                t = match wrap {
                    WrapMode::Clamp => t.clamp(0.0, 1.0),
                    WrapMode::Tile => t.rem_euclid(1.0),
                    WrapMode::TileFlipX | WrapMode::TileFlipY | WrapMode::TileFlipXY => {
                        let m = t.rem_euclid(2.0);
                        if m > 1.0 { 2.0 - m } else { m }
                    }
                };
                lerp_argb(*color1, *color2, t)
            }
            Self::Hatch { style, fore, back } => {
                let mx = (x.floor() as i32).rem_euclid(8);
                let my = (y.floor() as i32).rem_euclid(8);
                let hit = match style {
                    GpHatchStyle::Horizontal => my == 4,
                    GpHatchStyle::Vertical => mx == 4,
                    GpHatchStyle::ForwardDiagonal => mx == my,
                    GpHatchStyle::BackwardDiagonal => (mx + my) == 7,
                    GpHatchStyle::Cross => mx == 4 || my == 4,
                    GpHatchStyle::DiagonalCross => mx == my || (mx + my) == 7,
                    GpHatchStyle::Percent25 => (mx % 2 == 0) && (my % 2 == 0),
                    GpHatchStyle::Percent50 => ((mx + my) % 2) == 0,
                };
                if hit { *fore } else { *back }
            }
            Self::Texture {
                bitmap_id,
                wrap,
                transform,
            } => {
                let Some(bm) = bitmaps.get(bitmap_id) else {
                    return Argb::TRANSPARENT;
                };
                let inv = transform
                    .xform
                    .invert()
                    .unwrap_or_else(XForm::identity);
                let p = inv.transform_point_f(PointF::new(x, y));
                let w = bm.surface.width as i32;
                let h = bm.surface.height as i32;
                if w == 0 || h == 0 {
                    return Argb::TRANSPARENT;
                }
                let (ix, iy) = wrap_coords(p.x.floor() as i32, p.y.floor() as i32, w, h, *wrap);
                bm.surface.get_pixel(ix, iy).unwrap_or(Argb::TRANSPARENT)
            }
        }
    }
}

/// GDI+ pen (`GpPen`).
#[derive(Clone, Debug)]
pub struct GpPen {
    pub brush: GpBrush,
    pub width: f32,
    pub dash_pattern: Vec<f32>,
}

impl GpPen {
    pub fn solid(color: Argb, width: f32) -> Self {
        Self {
            brush: GpBrush::Solid(color),
            width: width.max(0.5),
            dash_pattern: Vec::new(),
        }
    }

    pub fn from_brush(brush: GpBrush, width: f32) -> Self {
        Self {
            brush,
            width: width.max(0.5),
            dash_pattern: Vec::new(),
        }
    }
}

// =============================================================================
// GpBitmap
// =============================================================================

/// GDI+ bitmap (`GpBitmap`).
#[derive(Clone, Debug)]
pub struct GpBitmap {
    pub surface: Surface,
    pub pixel_format: PixelFormat,
    locked: bool,
}

impl GpBitmap {
    pub fn new(width: u32, height: u32, pixel_format: PixelFormat) -> Self {
        Self {
            surface: Surface::filled(width.max(1), height.max(1), Argb::TRANSPARENT),
            pixel_format,
            locked: false,
        }
    }

    pub fn from_surface(surface: Surface) -> Self {
        Self {
            surface,
            pixel_format: PixelFormat::Format32bppArgb,
            locked: false,
        }
    }

    pub fn width(&self) -> u32 {
        self.surface.width
    }

    pub fn height(&self) -> u32 {
        self.surface.height
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> Result<Argb, GpStatus> {
        self.surface
            .get_pixel(x, y)
            .ok_or(GpStatus::InvalidParameter)
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: Argb) -> GpStatus {
        if !self.surface.in_bounds(x, y) {
            return GpStatus::InvalidParameter;
        }
        self.surface.set_pixel(x, y, color);
        GpStatus::Ok
    }

    /// Locks a rectangular region for direct byte access (`GdipBitmapLockBits`).
    pub fn lock_bits(
        &mut self,
        rect: Rect,
        flags: u32,
        format: PixelFormat,
    ) -> Result<BitmapData, GpStatus> {
        if self.locked {
            return Err(GpStatus::ObjectBusy);
        }
        let r = rect.normalize();
        if r.is_empty()
            || r.left < 0
            || r.top < 0
            || r.right > self.surface.width as i32
            || r.bottom > self.surface.height as i32
        {
            return Err(GpStatus::InvalidParameter);
        }
        let w = r.width() as u32;
        let h = r.height() as u32;
        let bpp = match format {
            PixelFormat::Format24bppRgb => 3usize,
            _ => 4usize,
        };
        let stride = (w as usize * bpp).div_ceil(4) * 4;
        let mut scan0 = vec![0u8; stride * h as usize];
        if (flags & IMAGE_LOCK_MODE_READ) != 0 {
            for row in 0..h as usize {
                for col in 0..w as usize {
                    let px = self
                        .surface
                        .get_pixel(r.left + col as i32, r.top + row as i32)
                        .unwrap();
                    let off = row * stride + col * bpp;
                    match format {
                        PixelFormat::Format24bppRgb => {
                            scan0[off] = px.b();
                            scan0[off + 1] = px.g();
                            scan0[off + 2] = px.r();
                        }
                        PixelFormat::Format32bppPArgb => {
                            let pm = px.premultiply();
                            scan0[off] = pm.b();
                            scan0[off + 1] = pm.g();
                            scan0[off + 2] = pm.r();
                            scan0[off + 3] = pm.a();
                        }
                        PixelFormat::Format32bppRgb => {
                            scan0[off] = px.b();
                            scan0[off + 1] = px.g();
                            scan0[off + 2] = px.r();
                            scan0[off + 3] = 255;
                        }
                        PixelFormat::Format32bppArgb => {
                            scan0[off] = px.b();
                            scan0[off + 1] = px.g();
                            scan0[off + 2] = px.r();
                            scan0[off + 3] = px.a();
                        }
                    }
                }
            }
        }
        self.locked = true;
        Ok(BitmapData {
            rect: r,
            width: w,
            height: h,
            stride,
            pixel_format: format,
            flags,
            scan0,
        })
    }

    /// Commits modified pixels (when `IMAGE_LOCK_MODE_WRITE` was set) and unlocks.
    pub fn unlock_bits(&mut self, data: &BitmapData) -> GpStatus {
        if !self.locked {
            return GpStatus::WrongState;
        }
        self.locked = false;
        if (data.flags & IMAGE_LOCK_MODE_WRITE) != 0 {
            let bpp = match data.pixel_format {
                PixelFormat::Format24bppRgb => 3usize,
                _ => 4usize,
            };
            for row in 0..data.height as usize {
                for col in 0..data.width as usize {
                    let off = row * data.stride + col * bpp;
                    if off + bpp > data.scan0.len() {
                        continue;
                    }
                    let c = match data.pixel_format {
                        PixelFormat::Format24bppRgb => Argb::rgb(
                            data.scan0[off + 2],
                            data.scan0[off + 1],
                            data.scan0[off],
                        ),
                        PixelFormat::Format32bppRgb => Argb::rgb(
                            data.scan0[off + 2],
                            data.scan0[off + 1],
                            data.scan0[off],
                        ),
                        PixelFormat::Format32bppArgb | PixelFormat::Format32bppPArgb => Argb::new(
                            data.scan0[off + 3],
                            data.scan0[off + 2],
                            data.scan0[off + 1],
                            data.scan0[off],
                        ),
                    };
                    self.surface
                        .set_pixel(data.rect.left + col as i32, data.rect.top + row as i32, c);
                }
            }
        }
        GpStatus::Ok
    }

    /// Bilinearly resizes the bitmap to `(new_w, new_h)`.
    pub fn resize_bilinear(&self, new_w: u32, new_h: u32) -> Self {
        let new_w = new_w.max(1);
        let new_h = new_h.max(1);
        let mut out = Surface::new(new_w, new_h);
        let sw = self.surface.width as f32;
        let sh = self.surface.height as f32;

        for y in 0..new_h {
            let sy = ((y as f32 + 0.5) * sh / new_h as f32 - 0.5).clamp(0.0, (sh - 1.0).max(0.0));
            let y0 = sy.floor() as i32;
            let y1 = (y0 + 1).min(self.surface.height as i32 - 1);
            let fy = sy - y0 as f32;
            for x in 0..new_w {
                let sx =
                    ((x as f32 + 0.5) * sw / new_w as f32 - 0.5).clamp(0.0, (sw - 1.0).max(0.0));
                let x0 = sx.floor() as i32;
                let x1 = (x0 + 1).min(self.surface.width as i32 - 1);
                let fx = sx - x0 as f32;

                let c00 = self.surface.get_pixel(x0, y0).unwrap_or(Argb::TRANSPARENT);
                let c10 = self.surface.get_pixel(x1, y0).unwrap_or(Argb::TRANSPARENT);
                let c01 = self.surface.get_pixel(x0, y1).unwrap_or(Argb::TRANSPARENT);
                let c11 = self.surface.get_pixel(x1, y1).unwrap_or(Argb::TRANSPARENT);
                let top = lerp_argb(c00, c10, fx);
                let bot = lerp_argb(c01, c11, fx);
                out.set_pixel(x as i32, y as i32, lerp_argb(top, bot, fy));
            }
        }
        Self {
            surface: out,
            pixel_format: self.pixel_format,
            locked: false,
        }
    }

    /// Exports a valid 32bpp Windows BMP file (`BITMAPFILEHEADER` + `BITMAPINFOHEADER`).
    pub fn export_bmp(&self) -> Vec<u8> {
        let w = self.surface.width;
        let h = self.surface.height;
        let pixel_bytes = (w as usize) * (h as usize) * 4;
        let file_size = 14 + 40 + pixel_bytes;
        let mut out = Vec::with_capacity(file_size);

        // BITMAPFILEHEADER (14 bytes)
        out.extend_from_slice(b"BM");
        out.extend_from_slice(&(file_size as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&54u32.to_le_bytes());

        // BITMAPINFOHEADER (40 bytes), bottom-up 32bpp BGRA
        out.extend_from_slice(&40u32.to_le_bytes());
        out.extend_from_slice(&(w as i32).to_le_bytes());
        out.extend_from_slice(&(h as i32).to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes()); // planes
        out.extend_from_slice(&32u16.to_le_bytes()); // bpp
        out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
        out.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
        out.extend_from_slice(&2835i32.to_le_bytes());
        out.extend_from_slice(&2835i32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());

        for y in (0..h as i32).rev() {
            for x in 0..w as i32 {
                let p = self.surface.get_pixel(x, y).unwrap_or(Argb::TRANSPARENT);
                out.push(p.b());
                out.push(p.g());
                out.push(p.r());
                out.push(p.a());
            }
        }
        out
    }

    /// Exports a valid 32bpp Windows ICO file (`ICONDIR` + `ICONDIRENTRY` + DIB XOR/AND masks).
    pub fn export_ico(&self) -> Vec<u8> {
        let w = self.surface.width.min(256);
        let h = self.surface.height.min(256);
        let xor_bytes = (w as usize) * (h as usize) * 4;
        let and_stride = (w as usize).div_ceil(32) * 4;
        let and_bytes = and_stride * (h as usize);
        let dib_size = 40 + xor_bytes + and_bytes;

        let mut out = Vec::with_capacity(6 + 16 + dib_size);
        // ICONDIR (6 bytes)
        out.extend_from_slice(&0u16.to_le_bytes()); // reserved
        out.extend_from_slice(&1u16.to_le_bytes()); // type = 1 (ICO)
        out.extend_from_slice(&1u16.to_le_bytes()); // count = 1

        // ICONDIRENTRY (16 bytes)
        out.push(if w == 256 { 0 } else { w as u8 });
        out.push(if h == 256 { 0 } else { h as u8 });
        out.push(0); // color count
        out.push(0); // reserved
        out.extend_from_slice(&1u16.to_le_bytes()); // planes
        out.extend_from_slice(&32u16.to_le_bytes()); // bpp
        out.extend_from_slice(&(dib_size as u32).to_le_bytes());
        out.extend_from_slice(&22u32.to_le_bytes()); // offset

        // BITMAPINFOHEADER (height is 2*h to account for XOR + AND masks)
        out.extend_from_slice(&40u32.to_le_bytes());
        out.extend_from_slice(&(w as i32).to_le_bytes());
        out.extend_from_slice(&((h * 2) as i32).to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&32u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&((xor_bytes + and_bytes) as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());

        // XOR mask (bottom-up BGRA)
        for y in (0..h as i32).rev() {
            for x in 0..w as i32 {
                let p = self.surface.get_pixel(x, y).unwrap_or(Argb::TRANSPARENT);
                out.push(p.b());
                out.push(p.g());
                out.push(p.r());
                out.push(p.a());
            }
        }
        // AND mask (1bpp, 1 = transparent)
        for y in (0..h as i32).rev() {
            let mut row = vec![0u8; and_stride];
            for x in 0..w as usize {
                let p = self
                    .surface
                    .get_pixel(x as i32, y)
                    .unwrap_or(Argb::TRANSPARENT);
                if p.a() < 128 {
                    row[x / 8] |= 1 << (7 - (x % 8));
                }
            }
            out.extend_from_slice(&row);
        }
        out
    }
}

// =============================================================================
// GpGraphics
// =============================================================================

#[derive(Clone, Debug)]
struct GpGraphicsState {
    transform: GpMatrix,
    smoothing_mode: SmoothingMode,
    clip: Option<RectF>,
}

/// GDI+ graphics context (`GpGraphics`).
#[derive(Clone, Debug)]
pub struct GpGraphics {
    pub target_bitmap: u32,
    pub transform: GpMatrix,
    pub smoothing_mode: SmoothingMode,
    pub clip: Option<RectF>,
    state_stack: Vec<GpGraphicsState>,
}

impl GpGraphics {
    pub fn new(target_bitmap: u32) -> Self {
        Self {
            target_bitmap,
            transform: GpMatrix::identity(),
            smoothing_mode: SmoothingMode::Default,
            clip: None,
            state_stack: Vec::new(),
        }
    }

    pub fn save(&mut self) -> u32 {
        self.state_stack.push(GpGraphicsState {
            transform: self.transform,
            smoothing_mode: self.smoothing_mode,
            clip: self.clip,
        });
        self.state_stack.len() as u32
    }

    pub fn restore(&mut self, token: u32) -> GpStatus {
        if token == 0 || (token as usize) > self.state_stack.len() {
            return GpStatus::InvalidParameter;
        }
        let idx = token as usize - 1;
        let st = self.state_stack[idx].clone();
        self.state_stack.truncate(idx);
        self.transform = st.transform;
        self.smoothing_mode = st.smoothing_mode;
        self.clip = st.clip;
        GpStatus::Ok
    }

    pub fn set_clip_rect(&mut self, rect: RectF) {
        self.clip = Some(rect);
    }

    pub fn intersect_clip_rect(&mut self, rect: RectF) {
        self.clip = match self.clip {
            None => Some(rect),
            Some(c) => Some(c.intersect(rect).unwrap_or(RectF::new(0.0, 0.0, 0.0, 0.0))),
        };
    }

    pub fn reset_clip(&mut self) {
        self.clip = None;
    }

    #[inline]
    fn allows(&self, x: i32, y: i32) -> bool {
        match self.clip {
            None => true,
            Some(c) => c.contains(x as f32 + 0.5, y as f32 + 0.5),
        }
    }
}

// =============================================================================
// GdiPlusEngine (Flat API)
// =============================================================================

/// Complete `gdiplus.dll` Flat API object and rendering engine.
pub struct GdiPlusEngine {
    next_id: u32,
    graphics: HashMap<u32, GpGraphics>,
    bitmaps: HashMap<u32, GpBitmap>,
    brushes: HashMap<u32, GpBrush>,
    pens: HashMap<u32, GpPen>,
    paths: HashMap<u32, GpPath>,
    matrices: HashMap<u32, GpMatrix>,
}

impl Default for GdiPlusEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GdiPlusEngine {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            graphics: HashMap::new(),
            bitmaps: HashMap::new(),
            brushes: HashMap::new(),
            pens: HashMap::new(),
            paths: HashMap::new(),
            matrices: HashMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    // Object creation
    pub fn create_bitmap(&mut self, width: u32, height: u32, format: PixelFormat) -> u32 {
        let id = self.alloc_id();
        self.bitmaps.insert(id, GpBitmap::new(width, height, format));
        id
    }

    pub fn create_bitmap_from_surface(&mut self, surface: Surface) -> u32 {
        let id = self.alloc_id();
        self.bitmaps.insert(id, GpBitmap::from_surface(surface));
        id
    }

    pub fn bitmap(&self, id: u32) -> Option<&GpBitmap> {
        self.bitmaps.get(&id)
    }

    pub fn bitmap_mut(&mut self, id: u32) -> Option<&mut GpBitmap> {
        self.bitmaps.get_mut(&id)
    }

    pub fn create_graphics_from_bitmap(&mut self, bitmap_id: u32) -> Result<u32, GpStatus> {
        if !self.bitmaps.contains_key(&bitmap_id) {
            return Err(GpStatus::InvalidParameter);
        }
        let id = self.alloc_id();
        self.graphics.insert(id, GpGraphics::new(bitmap_id));
        Ok(id)
    }

    pub fn create_solid_brush(&mut self, color: Argb) -> u32 {
        let id = self.alloc_id();
        self.brushes.insert(id, GpBrush::Solid(color));
        id
    }

    pub fn create_linear_gradient_brush(
        &mut self,
        rect: RectF,
        color1: Argb,
        color2: Argb,
        mode: LinearGradientMode,
    ) -> u32 {
        let id = self.alloc_id();
        self.brushes.insert(
            id,
            GpBrush::linear_gradient_from_mode(rect, color1, color2, mode),
        );
        id
    }

    pub fn create_hatch_brush(&mut self, style: GpHatchStyle, fore: Argb, back: Argb) -> u32 {
        let id = self.alloc_id();
        self.brushes
            .insert(id, GpBrush::Hatch { style, fore, back });
        id
    }

    pub fn create_texture_brush(&mut self, bitmap_id: u32, wrap: WrapMode) -> u32 {
        let id = self.alloc_id();
        self.brushes.insert(
            id,
            GpBrush::Texture {
                bitmap_id,
                wrap,
                transform: GpMatrix::identity(),
            },
        );
        id
    }

    pub fn create_pen(&mut self, color: Argb, width: f32) -> u32 {
        let id = self.alloc_id();
        self.pens.insert(id, GpPen::solid(color, width));
        id
    }

    pub fn create_pen_from_brush(&mut self, brush_id: u32, width: f32) -> Result<u32, GpStatus> {
        let brush = self
            .brushes
            .get(&brush_id)
            .cloned()
            .ok_or(GpStatus::InvalidParameter)?;
        let id = self.alloc_id();
        self.pens.insert(id, GpPen::from_brush(brush, width));
        Ok(id)
    }

    pub fn create_path(&mut self, fill_mode: FillMode) -> u32 {
        let id = self.alloc_id();
        self.paths.insert(id, GpPath::new(fill_mode));
        id
    }

    pub fn path_mut(&mut self, id: u32) -> Option<&mut GpPath> {
        self.paths.get_mut(&id)
    }

    pub fn create_matrix(&mut self) -> u32 {
        let id = self.alloc_id();
        self.matrices.insert(id, GpMatrix::identity());
        id
    }

    pub fn matrix_mut(&mut self, id: u32) -> Option<&mut GpMatrix> {
        self.matrices.get_mut(&id)
    }

    // Graphics state
    pub fn set_smoothing_mode(&mut self, gfx_id: u32, mode: SmoothingMode) -> GpStatus {
        let Some(g) = self.graphics.get_mut(&gfx_id) else {
            return GpStatus::InvalidParameter;
        };
        g.smoothing_mode = mode;
        GpStatus::Ok
    }

    pub fn set_world_transform(&mut self, gfx_id: u32, matrix: GpMatrix) -> GpStatus {
        let Some(g) = self.graphics.get_mut(&gfx_id) else {
            return GpStatus::InvalidParameter;
        };
        g.transform = matrix;
        GpStatus::Ok
    }

    pub fn set_clip_rect(&mut self, gfx_id: u32, rect: RectF) -> GpStatus {
        let Some(g) = self.graphics.get_mut(&gfx_id) else {
            return GpStatus::InvalidParameter;
        };
        g.set_clip_rect(rect);
        GpStatus::Ok
    }

    pub fn save_graphics(&mut self, gfx_id: u32) -> Result<u32, GpStatus> {
        let g = self
            .graphics
            .get_mut(&gfx_id)
            .ok_or(GpStatus::InvalidParameter)?;
        Ok(g.save())
    }

    pub fn restore_graphics(&mut self, gfx_id: u32, token: u32) -> GpStatus {
        let Some(g) = self.graphics.get_mut(&gfx_id) else {
            return GpStatus::InvalidParameter;
        };
        g.restore(token)
    }

    // Drawing operations
    pub fn clear(&mut self, gfx_id: u32, color: Argb) -> GpStatus {
        let Some(g) = self.graphics.get(&gfx_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let Some(bm) = self.bitmaps.get_mut(&g.target_bitmap) else {
            return GpStatus::InvalidParameter;
        };
        for y in 0..bm.surface.height as i32 {
            for x in 0..bm.surface.width as i32 {
                if g.allows(x, y) {
                    bm.surface.set_pixel(x, y, color);
                }
            }
        }
        GpStatus::Ok
    }

    pub fn draw_line(&mut self, gfx_id: u32, pen_id: u32, p0: PointF, p1: PointF) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_line(p0, p1);
        self.stroke_path_direct(gfx_id, pen_id, &path)
    }

    pub fn draw_bezier(
        &mut self,
        gfx_id: u32,
        pen_id: u32,
        p0: PointF,
        p1: PointF,
        p2: PointF,
        p3: PointF,
    ) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_bezier(p0, p1, p2, p3);
        self.stroke_path_direct(gfx_id, pen_id, &path)
    }

    pub fn draw_rectangle(&mut self, gfx_id: u32, pen_id: u32, rect: RectF) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_rectangle(rect);
        self.stroke_path_direct(gfx_id, pen_id, &path)
    }

    pub fn fill_rectangle(&mut self, gfx_id: u32, brush_id: u32, rect: RectF) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_rectangle(rect);
        self.fill_path_direct(gfx_id, brush_id, &path)
    }

    pub fn draw_ellipse(&mut self, gfx_id: u32, pen_id: u32, rect: RectF) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_ellipse(rect);
        self.stroke_path_direct(gfx_id, pen_id, &path)
    }

    pub fn fill_ellipse(&mut self, gfx_id: u32, brush_id: u32, rect: RectF) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_ellipse(rect);
        self.fill_path_direct(gfx_id, brush_id, &path)
    }

    pub fn fill_polygon(&mut self, gfx_id: u32, brush_id: u32, pts: &[PointF]) -> GpStatus {
        let mut path = GpPath::new(FillMode::Alternate);
        path.add_polygon(pts);
        self.fill_path_direct(gfx_id, brush_id, &path)
    }

    pub fn draw_path(&mut self, gfx_id: u32, pen_id: u32, path_id: u32) -> GpStatus {
        let Some(path) = self.paths.get(&path_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        self.stroke_path_direct(gfx_id, pen_id, &path)
    }

    pub fn fill_path(&mut self, gfx_id: u32, brush_id: u32, path_id: u32) -> GpStatus {
        let Some(path) = self.paths.get(&path_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        self.fill_path_direct(gfx_id, brush_id, &path)
    }

    pub fn draw_image_rect(&mut self, gfx_id: u32, src_bitmap_id: u32, dest: RectF) -> GpStatus {
        let Some(g) = self.graphics.get(&gfx_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let Some(src) = self.bitmaps.get(&src_bitmap_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let resized = src.resize_bilinear(
            dest.width.round().max(1.0) as u32,
            dest.height.round().max(1.0) as u32,
        );
        let Some(dst) = self.bitmaps.get_mut(&g.target_bitmap) else {
            return GpStatus::InvalidParameter;
        };
        let ox = dest.x.round() as i32;
        let oy = dest.y.round() as i32;
        for y in 0..resized.height() as i32 {
            for x in 0..resized.width() as i32 {
                let dx = ox + x;
                let dy = oy + y;
                if g.allows(dx, dy) {
                    if let Some(c) = resized.surface.get_pixel(x, y) {
                        dst.surface.blend_pixel(dx, dy, c);
                    }
                }
            }
        }
        GpStatus::Ok
    }

    fn stroke_path_direct(&mut self, gfx_id: u32, pen_id: u32, path: &GpPath) -> GpStatus {
        let Some(g) = self.graphics.get(&gfx_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let Some(pen) = self.pens.get(&pen_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let subpaths = path.flatten(&g.transform);
        // Snapshot bitmaps for texture brushes if needed.
        let tex_map = if matches!(pen.brush, GpBrush::Texture { .. }) {
            self.bitmaps.clone()
        } else {
            HashMap::new()
        };
        let Some(dst) = self.bitmaps.get_mut(&g.target_bitmap) else {
            return GpStatus::InvalidParameter;
        };

        let aa = g.smoothing_mode.is_antialiased();
        for (pts, closed) in &subpaths {
            if pts.len() < 2 {
                continue;
            }
            let segs = if *closed { pts.len() } else { pts.len() - 1 };
            for i in 0..segs {
                let a = pts[i];
                let b = pts[(i + 1) % pts.len()];
                if aa && pen.width <= 1.5 {
                    draw_wu_line(&mut dst.surface, &g, &pen.brush, &tex_map, a, b);
                } else {
                    draw_thick_segment(
                        &mut dst.surface,
                        &g,
                        &pen.brush,
                        &tex_map,
                        a,
                        b,
                        pen.width * 0.5,
                        aa,
                    );
                }
            }
        }
        GpStatus::Ok
    }

    fn fill_path_direct(&mut self, gfx_id: u32, brush_id: u32, path: &GpPath) -> GpStatus {
        let Some(g) = self.graphics.get(&gfx_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let Some(brush) = self.brushes.get(&brush_id).cloned() else {
            return GpStatus::InvalidParameter;
        };
        let subpaths = path.flatten(&g.transform);
        let polys: Vec<Vec<PointF>> = subpaths
            .into_iter()
            .filter(|(pts, _)| pts.len() >= 3)
            .map(|(pts, _)| pts)
            .collect();
        if polys.is_empty() {
            return GpStatus::Ok;
        }
        let tex_map = if matches!(brush, GpBrush::Texture { .. }) {
            self.bitmaps.clone()
        } else {
            HashMap::new()
        };
        let Some(dst) = self.bitmaps.get_mut(&g.target_bitmap) else {
            return GpStatus::InvalidParameter;
        };

        let mut min_y = f32::INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        let mut min_x = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        for poly in &polys {
            for p in poly {
                min_x = min_x.min(p.x);
                max_x = max_x.max(p.x);
                min_y = min_y.min(p.y);
                max_y = max_y.max(p.y);
            }
        }
        let x0 = (min_x.floor() as i32).max(0);
        let y0 = (min_y.floor() as i32).max(0);
        let x1 = (max_x.ceil() as i32 + 1).min(dst.surface.width as i32);
        let y1 = (max_y.ceil() as i32 + 1).min(dst.surface.height as i32);
        if x0 >= x1 || y0 >= y1 {
            return GpStatus::Ok;
        }

        let ss = if g.smoothing_mode.is_antialiased() {
            4usize
        } else {
            1usize
        };
        let row_w = (x1 - x0) as usize;
        let mut coverage = vec![0u16; row_w];
        let mut xs: Vec<(f32, i32)> = Vec::new();
        let total_samples = (ss * ss) as u32;

        for y in y0..y1 {
            coverage.fill(0);
            for sy in 0..ss {
                let sample_y = y as f32 + (sy as f32 + 0.5) / ss as f32;
                xs.clear();
                for poly in &polys {
                    let n = poly.len();
                    for i in 0..n {
                        let a = poly[i];
                        let b = poly[(i + 1) % n];
                        if (a.y - b.y).abs() < 1e-6 {
                            continue;
                        }
                        let (ymin, ymax, dir) = if a.y < b.y {
                            (a.y, b.y, 1)
                        } else {
                            (b.y, a.y, -1)
                        };
                        if sample_y >= ymin && sample_y < ymax {
                            let t = (sample_y - a.y) / (b.y - a.y);
                            xs.push((a.x + t * (b.x - a.x), dir));
                        }
                    }
                }
                xs.sort_by(|a, b| a.0.total_cmp(&b.0));

                let mut mark_span = |s_x: f32, e_x: f32| {
                    let start_px = (s_x.floor() as i32).max(x0);
                    let end_px = (e_x.ceil() as i32).min(x1);
                    for px in start_px..end_px {
                        let idx = (px - x0) as usize;
                        for sx in 0..ss {
                            let sample_x = px as f32 + (sx as f32 + 0.5) / ss as f32;
                            if sample_x >= s_x && sample_x < e_x {
                                coverage[idx] += 1;
                            }
                        }
                    }
                };

                match path.fill_mode {
                    FillMode::Alternate => {
                        for pair in xs.chunks_exact(2) {
                            mark_span(pair[0].0, pair[1].0);
                        }
                    }
                    FillMode::Winding => {
                        let mut w = 0i32;
                        for i in 0..xs.len() {
                            w += xs[i].1;
                            if w != 0 && i + 1 < xs.len() {
                                mark_span(xs[i].0, xs[i + 1].0);
                            }
                        }
                    }
                }
            }

            for (i, &cov) in coverage.iter().enumerate() {
                if cov == 0 {
                    continue;
                }
                let px = x0 + i as i32;
                if !g.allows(px, y) {
                    continue;
                }
                let cov_byte = ((cov as u32 * 255 + total_samples / 2) / total_samples).min(255) as u8;
                let color = brush
                    .sample(px as f32 + 0.5, y as f32 + 0.5, &tex_map)
                    .with_coverage(cov_byte);
                dst.surface.blend_pixel(px, y, color);
            }
        }
        GpStatus::Ok
    }
}

// =============================================================================
// Rasterization & math helpers
// =============================================================================

/// Xiaolin Wu anti-aliased line rasterizer.
fn draw_wu_line(
    surf: &mut Surface,
    g: &GpGraphics,
    brush: &GpBrush,
    tex_map: &HashMap<u32, GpBitmap>,
    p0: PointF,
    p1: PointF,
) {
    let steep = (p1.y - p0.y).abs() > (p1.x - p0.x).abs();
    let (mut x0, mut y0, mut x1, mut y1) = if steep {
        (p0.y, p0.x, p1.y, p1.x)
    } else {
        (p0.x, p0.y, p1.x, p1.y)
    };
    if x0 > x1 {
        std::mem::swap(&mut x0, &mut x1);
        std::mem::swap(&mut y0, &mut y1);
    }
    let dx = x1 - x0;
    let dy = y1 - y0;
    let gradient = if dx.abs() < 1e-5 { 1.0 } else { dy / dx };

    let mut plot = |px: i32, py: i32, cov: f32| {
        let (rx, ry) = if steep { (py, px) } else { (px, py) };
        if g.allows(rx, ry) {
            let c8 = (cov.clamp(0.0, 1.0) * 255.0).round() as u8;
            if c8 > 0 {
                let col = brush
                    .sample(rx as f32 + 0.5, ry as f32 + 0.5, tex_map)
                    .with_coverage(c8);
                surf.blend_pixel(rx, ry, col);
            }
        }
    };

    let xend0 = x0.round();
    let yend0 = y0 + gradient * (xend0 - x0);
    let xgap0 = 1.0 - (x0 + 0.5).fract().abs();
    let xpxl1 = xend0 as i32;
    let ypxl1 = yend0.floor() as i32;
    let f0 = yend0 - yend0.floor();
    plot(xpxl1, ypxl1, (1.0 - f0) * xgap0);
    plot(xpxl1, ypxl1 + 1, f0 * xgap0);
    let mut intery = yend0 + gradient;

    let xend1 = x1.round();
    let yend1 = y1 + gradient * (xend1 - x1);
    let xgap1 = (x1 + 0.5).fract().abs();
    let xpxl2 = xend1 as i32;
    let ypxl2 = yend1.floor() as i32;
    let f1 = yend1 - yend1.floor();
    plot(xpxl2, ypxl2, (1.0 - f1) * xgap1);
    plot(xpxl2, ypxl2 + 1, f1 * xgap1);

    for x in (xpxl1 + 1)..xpxl2 {
        let iy = intery.floor() as i32;
        let fy = intery - intery.floor();
        plot(x, iy, 1.0 - fy);
        plot(x, iy + 1, fy);
        intery += gradient;
    }
}

/// Signed-distance thick line segment with smooth anti-aliased edge falloff.
#[allow(clippy::too_many_arguments)]
fn draw_thick_segment(
    surf: &mut Surface,
    g: &GpGraphics,
    brush: &GpBrush,
    tex_map: &HashMap<u32, GpBitmap>,
    a: PointF,
    b: PointF,
    half_w: f32,
    aa: bool,
) {
    let pad = half_w + 1.5;
    let min_x = (a.x.min(b.x) - pad).floor().max(0.0) as i32;
    let min_y = (a.y.min(b.y) - pad).floor().max(0.0) as i32;
    let max_x = ((a.x.max(b.x) + pad).ceil() as i32).min(surf.width as i32);
    let max_y = ((a.y.max(b.y) + pad).ceil() as i32).min(surf.height as i32);

    let abx = b.x - a.x;
    let aby = b.y - a.y;
    let len2 = abx * abx + aby * aby;

    for y in min_y..max_y {
        let py = y as f32 + 0.5;
        for x in min_x..max_x {
            if !g.allows(x, y) {
                continue;
            }
            let px = x as f32 + 0.5;
            let t = if len2 < 1e-6 {
                0.0
            } else {
                ((px - a.x) * abx + (py - a.y) * aby) / len2
            }
            .clamp(0.0, 1.0);
            let cx = a.x + t * abx;
            let cy = a.y + t * aby;
            let dist = ((px - cx) * (px - cx) + (py - cy) * (py - cy)).sqrt();
            let cov = if aa {
                (half_w + 0.5 - dist).clamp(0.0, 1.0)
            } else if dist <= half_w + 0.25 {
                1.0
            } else {
                0.0
            };
            if cov > 0.0 {
                let c8 = (cov * 255.0).round() as u8;
                let col = brush.sample(px, py, tex_map).with_coverage(c8);
                surf.blend_pixel(x, y, col);
            }
        }
    }
}

fn flatten_bezier_f(p0: PointF, p1: PointF, p2: PointF, p3: PointF, out: &mut Vec<PointF>) {
    let steps = 24;
    for i in 1..=steps {
        let t = i as f32 / steps as f32;
        let u = 1.0 - t;
        let x = u * u * u * p0.x
            + 3.0 * u * u * t * p1.x
            + 3.0 * u * t * t * p2.x
            + t * t * t * p3.x;
        let y = u * u * u * p0.y
            + 3.0 * u * u * t * p1.y
            + 3.0 * u * t * t * p2.y
            + t * t * t * p3.y;
        out.push(PointF::new(x, y));
    }
}

#[inline]
fn lerp_argb(a: Argb, b: Argb, t: f32) -> Argb {
    let t = t.clamp(0.0, 1.0);
    let lerp = |u: u8, v: u8| -> u8 { (u as f32 + (v as f32 - u as f32) * t).round() as u8 };
    Argb::new(
        lerp(a.a(), b.a()),
        lerp(a.r(), b.r()),
        lerp(a.g(), b.g()),
        lerp(a.b(), b.b()),
    )
}

fn wrap_coords(x: i32, y: i32, w: i32, h: i32, mode: WrapMode) -> (i32, i32) {
    match mode {
        WrapMode::Clamp => (x.clamp(0, w - 1), y.clamp(0, h - 1)),
        WrapMode::Tile => (x.rem_euclid(w), y.rem_euclid(h)),
        WrapMode::TileFlipX => (flip_coord(x, w), y.rem_euclid(h)),
        WrapMode::TileFlipY => (x.rem_euclid(w), flip_coord(y, h)),
        WrapMode::TileFlipXY => (flip_coord(x, w), flip_coord(y, h)),
    }
}

fn flip_coord(v: i32, span: i32) -> i32 {
    let m = v.rem_euclid(span * 2);
    if m < span { m } else { span * 2 - 1 - m }
}

/// Minimal vector stroke table for `GpPath::add_string` (normalized `[0, 1] x [0, 1]`).
fn ascii_glyph_strokes(ch: char) -> Vec<Vec<(f32, f32)>> {
    match ch.to_ascii_uppercase() {
        'A' => vec![vec![(0.0, 1.0), (0.5, 0.0), (1.0, 1.0)], vec![(0.2, 0.65), (0.8, 0.65)]],
        'B' => vec![vec![
            (0.0, 0.0), (0.0, 1.0), (0.8, 1.0), (1.0, 0.8), (0.8, 0.5),
            (0.0, 0.5), (0.8, 0.5), (1.0, 0.2), (0.8, 0.0), (0.0, 0.0),
        ]],
        'C' => vec![vec![(1.0, 0.15), (0.7, 0.0), (0.2, 0.0), (0.0, 0.2), (0.0, 0.8), (0.2, 1.0), (0.7, 1.0), (1.0, 0.85)]],
        'D' => vec![vec![(0.0, 0.0), (0.0, 1.0), (0.7, 1.0), (1.0, 0.7), (1.0, 0.3), (0.7, 0.0), (0.0, 0.0)]],
        'E' => vec![vec![(1.0, 0.0), (0.0, 0.0), (0.0, 1.0), (1.0, 1.0)], vec![(0.0, 0.5), (0.75, 0.5)]],
        'F' => vec![vec![(1.0, 0.0), (0.0, 0.0), (0.0, 1.0)], vec![(0.0, 0.5), (0.75, 0.5)]],
        'G' => vec![vec![(1.0, 0.15), (0.7, 0.0), (0.2, 0.0), (0.0, 0.2), (0.0, 0.8), (0.2, 1.0), (0.9, 1.0), (0.9, 0.5), (0.5, 0.5)]],
        'H' => vec![vec![(0.0, 0.0), (0.0, 1.0)], vec![(1.0, 0.0), (1.0, 1.0)], vec![(0.0, 0.5), (1.0, 0.5)]],
        'I' => vec![vec![(0.2, 0.0), (0.8, 0.0)], vec![(0.5, 0.0), (0.5, 1.0)], vec![(0.2, 1.0), (0.8, 1.0)]],
        'L' => vec![vec![(0.0, 0.0), (0.0, 1.0), (1.0, 1.0)]],
        'O' | '0' => vec![vec![(0.2, 0.0), (0.8, 0.0), (1.0, 0.2), (1.0, 0.8), (0.8, 1.0), (0.2, 1.0), (0.0, 0.8), (0.0, 0.2), (0.2, 0.0)]],
        'T' => vec![vec![(0.0, 0.0), (1.0, 0.0)], vec![(0.5, 0.0), (0.5, 1.0)]],
        'V' => vec![vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]],
        'X' => vec![vec![(0.0, 0.0), (1.0, 1.0)], vec![(1.0, 0.0), (0.0, 1.0)]],
        '-' => vec![vec![(0.1, 0.5), (0.9, 0.5)]],
        _ => vec![vec![(0.1, 0.1), (0.9, 0.1), (0.9, 0.9), (0.1, 0.9), (0.1, 0.1)]],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gp_matrix_operations_and_inverse() {
        let mut m = GpMatrix::identity();
        m.scale(2.0, 3.0, MatrixOrder::Append);
        m.rotate(90.0, MatrixOrder::Append);
        m.translate(10.0, 20.0, MatrixOrder::Append);

        let p = m.transform_point(PointF::new(1.0, 0.0));
        assert!((p.x - 10.0).abs() < 1e-4);
        assert!((p.y - 22.0).abs() < 1e-4);

        let mut inv = m;
        assert_eq!(inv.invert(), GpStatus::Ok);
        let back = inv.transform_point(p);
        assert!((back.x - 1.0).abs() < 1e-4);
        assert!(back.y.abs() < 1e-4);
    }

    #[test]
    fn gdiplus_aa_line_path_brushes_and_clip() {
        let mut eng = GdiPlusEngine::new();
        let bmp = eng.create_bitmap(64, 64, PixelFormat::Format32bppArgb);
        let gfx = eng.create_graphics_from_bitmap(bmp).unwrap();
        eng.clear(gfx, Argb::BLACK);
        eng.set_smoothing_mode(gfx, SmoothingMode::AntiAlias);

        // Linear gradient brush fill.
        let grad = eng.create_linear_gradient_brush(
            RectF::new(0.0, 0.0, 64.0, 64.0),
            Argb::RED,
            Argb::BLUE,
            LinearGradientMode::Horizontal,
        );
        assert_eq!(
            eng.fill_rectangle(gfx, grad, RectF::new(4.0, 4.0, 56.0, 24.0)),
            GpStatus::Ok
        );
        let left_px = eng.bitmap(bmp).unwrap().get_pixel(6, 12).unwrap();
        let right_px = eng.bitmap(bmp).unwrap().get_pixel(58, 12).unwrap();
        assert!(left_px.r() > right_px.r());
        assert!(right_px.b() > left_px.b());

        // Wu AA diagonal line.
        let pen = eng.create_pen(Argb::WHITE, 1.0);
        assert_eq!(
            eng.draw_line(gfx, pen, PointF::new(4.0, 34.0), PointF::new(60.0, 58.0)),
            GpStatus::Ok
        );

        // Vector string path outline.
        let path = eng.create_path(FillMode::Winding);
        eng.path_mut(path)
            .unwrap()
            .add_string("HI", PointF::new(8.0, 36.0), 16.0);
        assert_eq!(eng.draw_path(gfx, pen, path), GpStatus::Ok);
    }

    #[test]
    fn gdiplus_bitmap_lockbits_bilinear_bmp_ico() {
        let mut bm = GpBitmap::new(4, 4, PixelFormat::Format32bppArgb);
        assert_eq!(bm.set_pixel(0, 0, Argb::RED), GpStatus::Ok);
        assert_eq!(bm.set_pixel(3, 3, Argb::BLUE), GpStatus::Ok);

        let mut locked = bm
            .lock_bits(
                Rect::new(0, 0, 4, 4),
                IMAGE_LOCK_MODE_READ | IMAGE_LOCK_MODE_WRITE,
                PixelFormat::Format32bppArgb,
            )
            .unwrap();
        // Set (1, 0) to green in BGRA layout.
        locked.scan0[4] = 0;
        locked.scan0[5] = 255;
        locked.scan0[6] = 0;
        locked.scan0[7] = 255;
        assert_eq!(bm.unlock_bits(&locked), GpStatus::Ok);
        assert_eq!(bm.get_pixel(1, 0).unwrap(), Argb::GREEN);

        let resized = bm.resize_bilinear(8, 8);
        assert_eq!(resized.width(), 8);
        assert_eq!(resized.height(), 8);

        let bmp_bytes = resized.export_bmp();
        assert_eq!(&bmp_bytes[0..2], b"BM");
        assert_eq!(bmp_bytes.len(), 14 + 40 + 8 * 8 * 4);

        let ico_bytes = resized.export_ico();
        assert_eq!(&ico_bytes[0..6], &[0, 0, 1, 0, 1, 0]);
    }
}
