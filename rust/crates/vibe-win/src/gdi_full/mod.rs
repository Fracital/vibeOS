//! Complete zero-dependency Rust rewrite of Windows graphics DLLs:
//! `gdi32.dll`, `msimg32.dll`, and `gdiplus.dll`.
//!
//! All modules compile cleanly on both native targets and `wasm32-unknown-unknown`
//! with no external crate dependencies.

pub mod gdi32;
pub mod gdiplus;
pub mod msimg32;

pub use gdi32::{
    BkMode, BrushKind, DcState, EmfRecord, Gdi32Engine, HatchStyle, Hbitmap, Hbrush, Hdc,
    HenhMetaFile, HgdiObj, Hpalette, Hpen, Hrgn, MapMode, ModifyTransformMode, PaletteEntry,
    PenKind, PenStyle, PolyFillMode, Region, RgnCombineMode, RgnComplexity, StockObject,
};
pub use gdiplus::{
    BitmapData, FillMode, GdiPlusEngine, GpBitmap, GpBrush, GpGraphics, GpHatchStyle, GpMatrix,
    GpPath, GpPen, GpStatus, LinearGradientMode, MatrixOrder, PixelFormat, SmoothingMode, WrapMode,
};
pub use msimg32::{
    AC_SRC_ALPHA, AC_SRC_OVER, BlendFunction, GradientFillMode, GradientMesh, GradientRect,
    GradientTriangle, TriVertex, alpha_blend, gradient_fill, gradient_fill_rects,
    gradient_fill_triangles, transparent_blt,
};

/// Win32 `CLR_INVALID` sentinel value.
pub const CLR_INVALID: u32 = 0xFFFF_FFFF;

/// Win32 `COLORREF` value packed as `0x00BBGGRR`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct ColorRef(pub u32);

impl ColorRef {
    pub const BLACK: Self = Self(0x0000_0000);
    pub const WHITE: Self = Self(0x00FF_FFFF);
    pub const RED: Self = Self(0x0000_00FF);
    pub const GREEN: Self = Self(0x0000_FF00);
    pub const BLUE: Self = Self(0x00FF_0000);
    pub const INVALID: Self = Self(CLR_INVALID);

    /// Constructs a `ColorRef` from 8-bit red, green, and blue channels.
    #[inline]
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self((r as u32) | ((g as u32) << 8) | ((b as u32) << 16))
    }

    #[inline]
    pub const fn r(self) -> u8 {
        (self.0 & 0xFF) as u8
    }

    #[inline]
    pub const fn g(self) -> u8 {
        ((self.0 >> 8) & 0xFF) as u8
    }

    #[inline]
    pub const fn b(self) -> u8 {
        ((self.0 >> 16) & 0xFF) as u8
    }

    /// Converts to `0xAARRGGBB` `Argb` using the given alpha channel.
    #[inline]
    pub const fn to_argb(self, alpha: u8) -> Argb {
        Argb::new(alpha, self.r(), self.g(), self.b())
    }

    /// Converts from `Argb`, discarding alpha.
    #[inline]
    pub const fn from_argb(argb: Argb) -> Self {
        Self::rgb(argb.r(), argb.g(), argb.b())
    }
}

/// GDI+ / surface `ARGB` pixel value packed as `0xAARRGGBB`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Argb(pub u32);

impl Argb {
    pub const TRANSPARENT: Self = Self(0x0000_0000);
    pub const BLACK: Self = Self(0xFF00_0000);
    pub const WHITE: Self = Self(0xFFFF_FFFF);
    pub const RED: Self = Self(0xFFFF_0000);
    pub const GREEN: Self = Self(0xFF00_FF00);
    pub const BLUE: Self = Self(0xFF00_00FF);

    #[inline]
    pub const fn new(a: u8, r: u8, g: u8, b: u8) -> Self {
        Self(((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32))
    }

    #[inline]
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self::new(255, r, g, b)
    }

    #[inline]
    pub const fn a(self) -> u8 {
        ((self.0 >> 24) & 0xFF) as u8
    }

    #[inline]
    pub const fn r(self) -> u8 {
        ((self.0 >> 16) & 0xFF) as u8
    }

    #[inline]
    pub const fn g(self) -> u8 {
        ((self.0 >> 8) & 0xFF) as u8
    }

    #[inline]
    pub const fn b(self) -> u8 {
        (self.0 & 0xFF) as u8
    }

    #[inline]
    pub const fn to_colorref(self) -> ColorRef {
        ColorRef::rgb(self.r(), self.g(), self.b())
    }

    /// Returns a premultiplied ARGB color.
    #[inline]
    pub const fn premultiply(self) -> Self {
        let a = self.a() as u32;
        let r = (self.r() as u32 * a + 127) / 255;
        let g = (self.g() as u32 * a + 127) / 255;
        let b = (self.b() as u32 * a + 127) / 255;
        Self::new(a as u8, r as u8, g as u8, b as u8)
    }

    /// Composites straight-alpha `self` over `dst` using Porter-Duff source-over.
    #[inline]
    pub const fn blend_over(self, dst: Self) -> Self {
        let sa = self.a() as u32;
        if sa == 0 {
            return dst;
        }
        if sa == 255 {
            return self;
        }
        let inv_sa = 255 - sa;
        let da = dst.a() as u32;
        let out_a = sa + (da * inv_sa + 127) / 255;
        if out_a == 0 {
            return Self::TRANSPARENT;
        }
        let r = (self.r() as u32 * sa + dst.r() as u32 * inv_sa + 127) / 255;
        let g = (self.g() as u32 * sa + dst.g() as u32 * inv_sa + 127) / 255;
        let b = (self.b() as u32 * sa + dst.b() as u32 * inv_sa + 127) / 255;
        Self::new(
            if out_a > 255 { 255 } else { out_a as u8 },
            if r > 255 { 255 } else { r as u8 },
            if g > 255 { 255 } else { g as u8 },
            if b > 255 { 255 } else { b as u8 },
        )
    }

    /// Scales the alpha channel by an 8-bit coverage value `[0, 255]`.
    #[inline]
    pub const fn with_coverage(self, coverage: u8) -> Self {
        let a = (self.a() as u32 * coverage as u32 + 127) / 255;
        Self::new(a as u8, self.r(), self.g(), self.b())
    }
}

/// 2D integer point (`POINT`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    #[inline]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// 2D floating-point point (`PointF`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PointF {
    pub x: f32,
    pub y: f32,
}

impl PointF {
    #[inline]
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

/// 2D integer extents (`SIZE`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Size {
    pub cx: i32,
    pub cy: i32,
}

impl Size {
    #[inline]
    pub const fn new(cx: i32, cy: i32) -> Self {
        Self { cx, cy }
    }
}

/// Integer rectangle (`RECT`), half-open `[left, right) x [top, bottom)`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    #[inline]
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    #[inline]
    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    #[inline]
    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    #[inline]
    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }

    #[inline]
    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    #[inline]
    pub fn normalize(self) -> Self {
        Self {
            left: self.left.min(self.right),
            top: self.top.min(self.bottom),
            right: self.left.max(self.right),
            bottom: self.top.max(self.bottom),
        }
    }

    #[inline]
    pub fn offset(self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left.saturating_add(dx),
            top: self.top.saturating_add(dy),
            right: self.right.saturating_add(dx),
            bottom: self.bottom.saturating_add(dy),
        }
    }

    #[inline]
    pub fn intersect(self, other: Self) -> Option<Self> {
        let r = Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        };
        if r.is_empty() { None } else { Some(r) }
    }

    #[inline]
    pub fn union(self, other: Self) -> Self {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

/// Floating-point rectangle (`RectF`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RectF {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl RectF {
    #[inline]
    pub const fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[inline]
    pub const fn right(self) -> f32 {
        self.x + self.width
    }

    #[inline]
    pub const fn bottom(self) -> f32 {
        self.y + self.height
    }

    #[inline]
    pub fn contains(self, px: f32, py: f32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    #[inline]
    pub fn intersect(self, other: Self) -> Option<Self> {
        let x1 = self.x.max(other.x);
        let y1 = self.y.max(other.y);
        let x2 = self.right().min(other.right());
        let y2 = self.bottom().min(other.bottom());
        if x2 <= x1 || y2 <= y1 {
            None
        } else {
            Some(Self::new(x1, y1, x2 - x1, y2 - y1))
        }
    }
}

/// Win32 2D affine transformation matrix (`XFORM`).
///
/// Maps row vectors as:
/// `x' = x * e_m11 + y * e_m21 + e_dx`
/// `y' = x * e_m12 + y * e_m22 + e_dy`
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct XForm {
    pub e_m11: f32,
    pub e_m12: f32,
    pub e_m21: f32,
    pub e_m22: f32,
    pub e_dx: f32,
    pub e_dy: f32,
}

impl Default for XForm {
    #[inline]
    fn default() -> Self {
        Self::identity()
    }
}

impl XForm {
    #[inline]
    pub const fn identity() -> Self {
        Self {
            e_m11: 1.0,
            e_m12: 0.0,
            e_m21: 0.0,
            e_m22: 1.0,
            e_dx: 0.0,
            e_dy: 0.0,
        }
    }

    #[inline]
    pub const fn new(
        e_m11: f32,
        e_m12: f32,
        e_m21: f32,
        e_m22: f32,
        e_dx: f32,
        e_dy: f32,
    ) -> Self {
        Self {
            e_m11,
            e_m12,
            e_m21,
            e_m22,
            e_dx,
            e_dy,
        }
    }

    #[inline]
    pub const fn translation(dx: f32, dy: f32) -> Self {
        Self {
            e_m11: 1.0,
            e_m12: 0.0,
            e_m21: 0.0,
            e_m22: 1.0,
            e_dx: dx,
            e_dy: dy,
        }
    }

    #[inline]
    pub const fn scale(sx: f32, sy: f32) -> Self {
        Self {
            e_m11: sx,
            e_m12: 0.0,
            e_m21: 0.0,
            e_m22: sy,
            e_dx: 0.0,
            e_dy: 0.0,
        }
    }

    #[inline]
    pub fn rotation(radians: f32) -> Self {
        let (s, c) = radians.sin_cos();
        Self {
            e_m11: c,
            e_m12: s,
            e_m21: -s,
            e_m22: c,
            e_dx: 0.0,
            e_dy: 0.0,
        }
    }

    #[inline]
    pub const fn shear(sx: f32, sy: f32) -> Self {
        Self {
            e_m11: 1.0,
            e_m12: sy,
            e_m21: sx,
            e_m22: 1.0,
            e_dx: 0.0,
            e_dy: 0.0,
        }
    }

    /// Matrix multiplication `self * rhs` (applies `self`, then `rhs`).
    #[inline]
    pub fn multiply(&self, rhs: &Self) -> Self {
        Self {
            e_m11: self.e_m11 * rhs.e_m11 + self.e_m12 * rhs.e_m21,
            e_m12: self.e_m11 * rhs.e_m12 + self.e_m12 * rhs.e_m22,
            e_m21: self.e_m21 * rhs.e_m11 + self.e_m22 * rhs.e_m21,
            e_m22: self.e_m21 * rhs.e_m12 + self.e_m22 * rhs.e_m22,
            e_dx: self.e_dx * rhs.e_m11 + self.e_dy * rhs.e_m21 + rhs.e_dx,
            e_dy: self.e_dx * rhs.e_m12 + self.e_dy * rhs.e_m22 + rhs.e_dy,
        }
    }

    #[inline]
    pub fn determinant(&self) -> f32 {
        self.e_m11 * self.e_m22 - self.e_m12 * self.e_m21
    }

    pub fn invert(&self) -> Option<Self> {
        let det = self.determinant();
        if det.abs() < 1e-12 {
            return None;
        }
        let inv = 1.0 / det;
        let m11 = self.e_m22 * inv;
        let m12 = -self.e_m12 * inv;
        let m21 = -self.e_m21 * inv;
        let m22 = self.e_m11 * inv;
        let dx = -(self.e_dx * m11 + self.e_dy * m21);
        let dy = -(self.e_dx * m12 + self.e_dy * m22);
        Some(Self {
            e_m11: m11,
            e_m12: m12,
            e_m21: m21,
            e_m22: m22,
            e_dx: dx,
            e_dy: dy,
        })
    }

    #[inline]
    pub fn transform_point_f(&self, p: PointF) -> PointF {
        PointF {
            x: p.x * self.e_m11 + p.y * self.e_m21 + self.e_dx,
            y: p.x * self.e_m12 + p.y * self.e_m22 + self.e_dy,
        }
    }

    #[inline]
    pub fn transform_vector_f(&self, v: PointF) -> PointF {
        PointF {
            x: v.x * self.e_m11 + v.y * self.e_m21,
            y: v.x * self.e_m12 + v.y * self.e_m22,
        }
    }

    #[inline]
    pub fn transform_point(&self, p: Point) -> Point {
        let pf = self.transform_point_f(PointF::new(p.x as f32, p.y as f32));
        Point::new(pf.x.round() as i32, pf.y.round() as i32)
    }
}

/// Shared 32-bit `0xAARRGGBB` pixel buffer used by `gdi32`, `msimg32`, and `gdiplus`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Surface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u32>,
}

impl Surface {
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            width,
            height,
            pixels: vec![0; len],
        }
    }

    pub fn filled(width: u32, height: u32, color: Argb) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            width,
            height,
            pixels: vec![color.0; len],
        }
    }

    #[inline]
    pub fn bounds(&self) -> Rect {
        Rect::new(0, 0, self.width as i32, self.height as i32)
    }

    #[inline]
    pub fn in_bounds(&self, x: i32, y: i32) -> bool {
        x >= 0 && y >= 0 && (x as u32) < self.width && (y as u32) < self.height
    }

    #[inline]
    pub fn get_pixel(&self, x: i32, y: i32) -> Option<Argb> {
        if self.in_bounds(x, y) {
            Some(Argb(self.pixels[y as usize * self.width as usize + x as usize]))
        } else {
            None
        }
    }

    #[inline]
    pub fn set_pixel(&mut self, x: i32, y: i32, color: Argb) {
        if self.in_bounds(x, y) {
            self.pixels[y as usize * self.width as usize + x as usize] = color.0;
        }
    }

    #[inline]
    pub fn blend_pixel(&mut self, x: i32, y: i32, color: Argb) {
        if self.in_bounds(x, y) {
            let idx = y as usize * self.width as usize + x as usize;
            let dst = Argb(self.pixels[idx]);
            self.pixels[idx] = color.blend_over(dst).0;
        }
    }

    pub fn clear(&mut self, color: Argb) {
        self.pixels.fill(color.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_and_xform_roundtrip() {
        let cr = ColorRef::rgb(0x12, 0x34, 0x56);
        assert_eq!(cr.0, 0x0056_3412);
        let argb = cr.to_argb(0x80);
        assert_eq!(argb.0, 0x8012_3456);
        assert_eq!(ColorRef::from_argb(argb), cr);

        let m = XForm::scale(2.0, 3.0)
            .multiply(&XForm::rotation(core::f32::consts::FRAC_PI_2))
            .multiply(&XForm::translation(10.0, -5.0));
        let inv = m.invert().expect("matrix must be invertible");
        let id = m.multiply(&inv);
        assert!((id.e_m11 - 1.0).abs() < 1e-4);
        assert!((id.e_m22 - 1.0).abs() < 1e-4);
        assert!(id.e_m12.abs() < 1e-4);
        assert!(id.e_m21.abs() < 1e-4);
        assert!(id.e_dx.abs() < 1e-4);
        assert!(id.e_dy.abs() < 1e-4);
    }

    #[test]
    fn cross_module_gdi32_msimg32_gdiplus_pipeline() {
        // 1. Render a red rectangle in GDI32 onto a compatible bitmap.
        let mut gdi = Gdi32Engine::new();
        let hdc = gdi.create_compatible_dc(None);
        let bmp = gdi.create_compatible_bitmap(hdc, 64, 64);
        gdi.select_object(hdc, HgdiObj::Bitmap(bmp));
        let red_brush = gdi.create_solid_brush(ColorRef::RED);
        gdi.select_object(hdc, HgdiObj::Brush(red_brush));
        gdi.rectangle(hdc, 8, 8, 56, 56);

        let mut gdi_surface = gdi.bitmap_surface(bmp).expect("bitmap surface").clone();
        assert_eq!(
            gdi_surface.get_pixel(32, 32),
            Some(ColorRef::RED.to_argb(255))
        );

        // 2. Apply msimg32 horizontal gradient overlay with alpha_blend.
        let mut grad = Surface::filled(64, 64, Argb::TRANSPARENT);
        let verts = [
            TriVertex::from_rgba(0, 0, 0, 0, 255, 255),
            TriVertex::from_rgba(64, 64, 0, 255, 0, 255),
        ];
        assert!(gradient_fill_rects(
            &mut grad,
            &verts,
            &[GradientRect {
                upper_left: 0,
                lower_right: 1
            }],
            GradientFillMode::RectH,
        ));
        let blend = BlendFunction::constant_alpha(128);
        assert!(alpha_blend(
            &mut gdi_surface,
            Rect::new(0, 0, 64, 64),
            &grad,
            Rect::new(0, 0, 64, 64),
            blend,
        ));
        let blended = gdi_surface.get_pixel(32, 32).unwrap();
        assert!(blended.r() > 100 && (blended.g() > 40 || blended.b() > 40));

        // 3. Draw an anti-aliased GDI+ ellipse on top and export to BMP and ICO.
        let mut gdip = GdiPlusEngine::new();
        let gp_bmp = gdip.create_bitmap_from_surface(gdi_surface);
        let gfx = gdip.create_graphics_from_bitmap(gp_bmp).unwrap();
        gdip.set_smoothing_mode(gfx, SmoothingMode::AntiAlias);
        let white_pen = gdip.create_pen(Argb::WHITE, 2.0);
        assert_eq!(
            gdip.draw_ellipse(gfx, white_pen, RectF::new(10.0, 10.0, 44.0, 44.0)),
            GpStatus::Ok
        );
        let bmp_bytes = gdip.bitmap(gp_bmp).unwrap().export_bmp();
        assert_eq!(&bmp_bytes[0..2], b"BM");
        let ico_bytes = gdip.bitmap(gp_bmp).unwrap().export_ico();
        assert_eq!(&ico_bytes[0..4], &[0, 0, 1, 0]);
    }
}
