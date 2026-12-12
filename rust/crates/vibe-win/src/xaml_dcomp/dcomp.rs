//! `dcomp.dll` DirectComposition Engine for vibeOS.
//!
//! Provides a zero-dependency visual tree compositor supporting:
//! - [`DCompDevice`], [`DCompTarget`], and [`DCompVisual`] trees with offset,
//!   size, opacity, 3x2 / 4x4 transforms, axis-aligned and rounded-corner clips,
//!   and Z-order child sorting.
//! - [`DCompBrush`]: solid colors, [`DCompBrush::BackdropAcrylic`] (separable
//!   blur + luminosity + tint), [`DCompBrush::BackdropMica`] (wallpaper-sampled
//!   low-frequency tint), [`DCompBrush::Surface`], and linear gradients.
//! - [`DCompAnimation`]: cubic-bezier keyframe animation evaluator.
//! - Dirty-rect incremental [`DCompDevice::commit`] into RGBA32 framebuffers.

use std::collections::BTreeMap;

/// RGBA32 color with 8-bit channels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba32 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba32 {
    pub const TRANSPARENT: Self = Self { r: 0, g: 0, b: 0, a: 0 };
    pub const BLACK: Self = Self { r: 0, g: 0, b: 0, a: 255 };
    pub const WHITE: Self = Self { r: 255, g: 255, b: 255, a: 255 };

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    /// Construct from `0xAARRGGBB`.
    pub const fn from_argb(argb: u32) -> Self {
        Self {
            a: ((argb >> 24) & 0xFF) as u8,
            r: ((argb >> 16) & 0xFF) as u8,
            g: ((argb >> 8) & 0xFF) as u8,
            b: (argb & 0xFF) as u8,
        }
    }

    pub const fn with_alpha(self, a: u8) -> Self {
        Self { a, ..self }
    }

    /// Porter-Duff SrcOver blend of `self` (source) over `dst` (destination).
    pub fn blend_over(self, dst: Self) -> Self {
        if self.a == 0 {
            return dst;
        }
        if self.a == 255 || dst.a == 0 {
            return self;
        }
        let sa = self.a as f32 / 255.0;
        let da = dst.a as f32 / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 0.0 {
            return Self::TRANSPARENT;
        }
        let inv = 1.0 - sa;
        let r = (self.r as f32 * sa + dst.r as f32 * da * inv) / out_a;
        let g = (self.g as f32 * sa + dst.g as f32 * da * inv) / out_a;
        let b = (self.b as f32 * sa + dst.b as f32 * da * inv) / out_a;
        Self {
            r: clamp_u8(r),
            g: clamp_u8(g),
            b: clamp_u8(b),
            a: clamp_u8(out_a * 255.0),
        }
    }

    /// Linearly interpolate between `self` and `other` by `t` in `[0.0, 1.0]`.
    pub fn lerp(self, other: Self, t: f32) -> Self {
        let t = t.clamp(0.0, 1.0);
        let inv = 1.0 - t;
        Self {
            r: clamp_u8(self.r as f32 * inv + other.r as f32 * t),
            g: clamp_u8(self.g as f32 * inv + other.g as f32 * t),
            b: clamp_u8(self.b as f32 * inv + other.b as f32 * t),
            a: clamp_u8(self.a as f32 * inv + other.a as f32 * t),
        }
    }
}

#[inline]
fn clamp_u8(v: f32) -> u8 {
    v.round().clamp(0.0, 255.0) as u8
}

/// Floating-point 2D rectangle.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct RectF {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl RectF {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, width: 0.0, height: 0.0 };

    pub const fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self { x, y, width, height }
    }

    #[inline]
    pub fn right(&self) -> f32 {
        self.x + self.width
    }

    #[inline]
    pub fn bottom(&self) -> f32 {
        self.y + self.height
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.width <= 0.0 || self.height <= 0.0
    }

    pub fn contains_point(&self, px: f32, py: f32) -> bool {
        !self.is_empty()
            && px >= self.x
            && px < self.right()
            && py >= self.y
            && py < self.bottom()
    }

    pub fn intersect(&self, other: &Self) -> Self {
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = self.right().min(other.right());
        let y1 = self.bottom().min(other.bottom());
        if x1 <= x0 || y1 <= y0 {
            Self::ZERO
        } else {
            Self::new(x0, y0, x1 - x0, y1 - y0)
        }
    }

    pub fn union(&self, other: &Self) -> Self {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        let x0 = self.x.min(other.x);
        let y0 = self.y.min(other.y);
        let x1 = self.right().max(other.right());
        let y1 = self.bottom().max(other.bottom());
        Self::new(x0, y0, x1 - x0, y1 - y0)
    }

    /// Convert to integer pixel bounds `[x0, y0, x1, y1)` clamped to `(max_w, max_h)`.
    pub fn to_pixel_bounds(&self, max_w: u32, max_h: u32) -> Option<(u32, u32, u32, u32)> {
        if self.is_empty() || max_w == 0 || max_h == 0 {
            return None;
        }
        let x0 = (self.x.floor().max(0.0) as u32).min(max_w);
        let y0 = (self.y.floor().max(0.0) as u32).min(max_h);
        let x1 = (self.right().ceil().max(0.0) as u32).min(max_w);
        let y1 = (self.bottom().ceil().max(0.0) as u32).min(max_h);
        if x1 <= x0 || y1 <= y0 {
            None
        } else {
            Some((x0, y0, x1, y1))
        }
    }
}

/// Rounded-rectangle clip region with per-corner radii.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RoundedRectClip {
    pub rect: RectF,
    pub radius_tl: f32,
    pub radius_tr: f32,
    pub radius_br: f32,
    pub radius_bl: f32,
}

impl RoundedRectClip {
    pub fn uniform(rect: RectF, radius: f32) -> Self {
        let r = radius.max(0.0);
        Self {
            rect,
            radius_tl: r,
            radius_tr: r,
            radius_br: r,
            radius_bl: r,
        }
    }

    /// Analytic anti-aliased coverage in `[0.0, 1.0]` for pixel center `(px, py)`.
    pub fn coverage(&self, px: f32, py: f32) -> f32 {
        let r = &self.rect;
        if r.is_empty() {
            return 0.0;
        }
        if px < r.x - 1.0 || px > r.right() + 1.0 || py < r.y - 1.0 || py > r.bottom() + 1.0 {
            return 0.0;
        }
        let half_w = r.width * 0.5;
        let half_h = r.height * 0.5;
        let max_r = half_w.min(half_h);
        let cx = r.x + half_w;
        let cy = r.y + half_h;
        let dx = px - cx;
        let dy = py - cy;

        let radius = if dx < 0.0 {
            if dy < 0.0 { self.radius_tl } else { self.radius_bl }
        } else if dy < 0.0 {
            self.radius_tr
        } else {
            self.radius_br
        }
        .clamp(0.0, max_r);

        // Signed distance to rounded box (negative inside, positive outside).
        let qx = dx.abs() - (half_w - radius);
        let qy = dy.abs() - (half_h - radius);
        let out_dist = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
        let in_dist = qx.max(qy).min(0.0);
        let sdf = out_dist + in_dist - radius;

        (0.5 - sdf).clamp(0.0, 1.0)
    }
}

/// 2D affine 3x2 matrix (`[m11 m12; m21 m22; m31 m32]`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Matrix3x2 {
    pub m11: f32,
    pub m12: f32,
    pub m21: f32,
    pub m22: f32,
    pub m31: f32,
    pub m32: f32,
}

impl Default for Matrix3x2 {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Matrix3x2 {
    pub const IDENTITY: Self = Self {
        m11: 1.0,
        m12: 0.0,
        m21: 0.0,
        m22: 1.0,
        m31: 0.0,
        m32: 0.0,
    };

    pub const fn translation(tx: f32, ty: f32) -> Self {
        Self {
            m11: 1.0,
            m12: 0.0,
            m21: 0.0,
            m22: 1.0,
            m31: tx,
            m32: ty,
        }
    }

    pub const fn scale(sx: f32, sy: f32) -> Self {
        Self {
            m11: sx,
            m12: 0.0,
            m21: 0.0,
            m22: sy,
            m31: 0.0,
            m32: 0.0,
        }
    }

    pub fn rotation(radians: f32) -> Self {
        let (s, c) = radians.sin_cos();
        Self {
            m11: c,
            m12: s,
            m21: -s,
            m22: c,
            m31: 0.0,
            m32: 0.0,
        }
    }

    pub fn multiply(&self, rhs: &Self) -> Self {
        Self {
            m11: self.m11 * rhs.m11 + self.m12 * rhs.m21,
            m12: self.m11 * rhs.m12 + self.m12 * rhs.m22,
            m21: self.m21 * rhs.m11 + self.m22 * rhs.m21,
            m22: self.m21 * rhs.m12 + self.m22 * rhs.m22,
            m31: self.m31 * rhs.m11 + self.m32 * rhs.m21 + rhs.m31,
            m32: self.m31 * rhs.m12 + self.m32 * rhs.m22 + rhs.m32,
        }
    }

    #[inline]
    pub fn transform_point(&self, x: f32, y: f32) -> (f32, f32) {
        (
            x * self.m11 + y * self.m21 + self.m31,
            x * self.m12 + y * self.m22 + self.m32,
        )
    }

    pub fn invert(&self) -> Option<Self> {
        let det = self.m11 * self.m22 - self.m12 * self.m21;
        if det.abs() < 1e-6 {
            return None;
        }
        let inv_det = 1.0 / det;
        let m11 = self.m22 * inv_det;
        let m12 = -self.m12 * inv_det;
        let m21 = -self.m21 * inv_det;
        let m22 = self.m11 * inv_det;
        let m31 = -(self.m31 * m11 + self.m32 * m21);
        let m32 = -(self.m31 * m12 + self.m32 * m22);
        Some(Self { m11, m12, m21, m22, m31, m32 })
    }

    pub fn transform_rect_bounds(&self, rect: RectF) -> RectF {
        if rect.is_empty() {
            return RectF::ZERO;
        }
        let corners = [
            self.transform_point(rect.x, rect.y),
            self.transform_point(rect.right(), rect.y),
            self.transform_point(rect.x, rect.bottom()),
            self.transform_point(rect.right(), rect.bottom()),
        ];
        let mut min_x = corners[0].0;
        let mut max_x = corners[0].0;
        let mut min_y = corners[0].1;
        let mut max_y = corners[0].1;
        for &(cx, cy) in &corners[1..] {
            min_x = min_x.min(cx);
            max_x = max_x.max(cx);
            min_y = min_y.min(cy);
            max_y = max_y.max(cy);
        }
        RectF::new(min_x, min_y, max_x - min_x, max_y - min_y)
    }
}

/// 4x4 homogeneous transform matrix (row-major, DirectComposition convention).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Matrix4x4 {
    pub m: [[f32; 4]; 4],
}

impl Default for Matrix4x4 {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Matrix4x4 {
    pub const IDENTITY: Self = Self {
        m: [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ],
    };

    pub const fn translation(tx: f32, ty: f32, tz: f32) -> Self {
        Self {
            m: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [tx, ty, tz, 1.0],
            ],
        }
    }

    pub const fn scale(sx: f32, sy: f32, sz: f32) -> Self {
        Self {
            m: [
                [sx, 0.0, 0.0, 0.0],
                [0.0, sy, 0.0, 0.0],
                [0.0, 0.0, sz, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    pub const fn from_3x2(mat: Matrix3x2) -> Self {
        Self {
            m: [
                [mat.m11, mat.m12, 0.0, 0.0],
                [mat.m21, mat.m22, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [mat.m31, mat.m32, 0.0, 1.0],
            ],
        }
    }

    pub fn to_3x2(&self) -> Matrix3x2 {
        Matrix3x2 {
            m11: self.m[0][0],
            m12: self.m[0][1],
            m21: self.m[1][0],
            m22: self.m[1][1],
            m31: self.m[3][0],
            m32: self.m[3][1],
        }
    }

    pub fn multiply(&self, rhs: &Self) -> Self {
        let mut out = [[0.0f32; 4]; 4];
        for r in 0..4 {
            for c in 0..4 {
                out[r][c] = self.m[r][0] * rhs.m[0][c]
                    + self.m[r][1] * rhs.m[1][c]
                    + self.m[r][2] * rhs.m[2][c]
                    + self.m[r][3] * rhs.m[3][c];
            }
        }
        Self { m: out }
    }

    pub fn transform_point_2d(&self, x: f32, y: f32) -> (f32, f32) {
        let ox = x * self.m[0][0] + y * self.m[1][0] + self.m[3][0];
        let oy = x * self.m[0][1] + y * self.m[1][1] + self.m[3][1];
        let w = x * self.m[0][3] + y * self.m[1][3] + self.m[3][3];
        if w.abs() > 1e-6 && (w - 1.0).abs() > 1e-6 {
            (ox / w, oy / w)
        } else {
            (ox, oy)
        }
    }
}

/// Visual transform supporting both 3x2 affine and 4x4 projective matrices.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DCompTransform {
    Matrix3x2(Matrix3x2),
    Matrix4x4(Matrix4x4),
}

impl Default for DCompTransform {
    fn default() -> Self {
        Self::Matrix3x2(Matrix3x2::IDENTITY)
    }
}

impl DCompTransform {
    pub fn to_3x2(&self) -> Matrix3x2 {
        match *self {
            Self::Matrix3x2(m) => m,
            Self::Matrix4x4(m) => m.to_3x2(),
        }
    }
}

/// RGBA32 pixel surface used for visual content and wallpaper backing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DCompSurface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl DCompSurface {
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        Self {
            width,
            height,
            pixels: vec![0; len],
        }
    }

    pub fn filled(width: u32, height: u32, color: Rgba32) -> Self {
        let mut s = Self::new(width, height);
        s.fill(color);
        s
    }

    /// Generate a Windows 11 Bloom-inspired gradient wallpaper surface.
    pub fn win11_bloom_wallpaper(width: u32, height: u32, dark: bool) -> Self {
        let mut s = Self::new(width, height);
        let w = width.max(1) as f32;
        let h = height.max(1) as f32;
        let base_top = if dark {
            Rgba32::rgb(12, 24, 52)
        } else {
            Rgba32::rgb(184, 214, 248)
        };
        let base_bot = if dark {
            Rgba32::rgb(26, 54, 112)
        } else {
            Rgba32::rgb(122, 174, 236)
        };
        let bloom_color = if dark {
            Rgba32::rgb(56, 130, 246)
        } else {
            Rgba32::rgb(78, 148, 242)
        };
        for y in 0..height {
            let fy = y as f32 / h;
            let row_base = base_top.lerp(base_bot, fy);
            for x in 0..width {
                let fx = x as f32 / w;
                let dx = fx - 0.5;
                let dy = fy - 0.48;
                let dist = (dx * dx + dy * dy).sqrt();
                let glow = (1.0 - (dist * 2.2).min(1.0)).powi(2) * 0.65;
                let c = row_base.lerp(bloom_color, glow);
                s.set_pixel(x, y, c);
            }
        }
        s
    }

    pub fn fill(&mut self, color: Rgba32) {
        for chunk in self.pixels.chunks_exact_mut(4) {
            chunk[0] = color.r;
            chunk[1] = color.g;
            chunk[2] = color.b;
            chunk[3] = color.a;
        }
    }

    #[inline]
    pub fn set_pixel(&mut self, x: u32, y: u32, color: Rgba32) {
        if x < self.width && y < self.height {
            let idx = ((y * self.width + x) * 4) as usize;
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = color.a;
        }
    }

    #[inline]
    pub fn get_pixel(&self, x: u32, y: u32) -> Rgba32 {
        if x < self.width && y < self.height {
            let idx = ((y * self.width + x) * 4) as usize;
            Rgba32::new(
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                self.pixels[idx + 3],
            )
        } else {
            Rgba32::TRANSPARENT
        }
    }

    /// Sample using normalized `[0.0, 1.0]` coordinates.
    pub fn sample_nearest(&self, u: f32, v: f32) -> Rgba32 {
        if self.width == 0 || self.height == 0 {
            return Rgba32::TRANSPARENT;
        }
        let x = ((u.clamp(0.0, 1.0) * (self.width - 1) as f32).round() as u32)
            .min(self.width - 1);
        let y = ((v.clamp(0.0, 1.0) * (self.height - 1) as f32).round() as u32)
            .min(self.height - 1);
        self.get_pixel(x, y)
    }

    /// Average color in a neighborhood around `(cx, cy)` for Mica wallpaper sampling.
    pub fn sample_blurred(&self, u: f32, v: f32, radius: i32) -> Rgba32 {
        if self.width == 0 || self.height == 0 {
            return Rgba32::TRANSPARENT;
        }
        let cx = (u.clamp(0.0, 1.0) * (self.width - 1) as f32).round() as i32;
        let cy = (v.clamp(0.0, 1.0) * (self.height - 1) as f32).round() as i32;
        let r = radius.max(0);
        let step = (r / 2).max(1);
        let mut sr = 0u32;
        let mut sg = 0u32;
        let mut sb = 0u32;
        let mut sa = 0u32;
        let mut count = 0u32;
        let mut dy = -r;
        while dy <= r {
            let py = (cy + dy).clamp(0, self.height as i32 - 1) as u32;
            let mut dx = -r;
            while dx <= r {
                let px = (cx + dx).clamp(0, self.width as i32 - 1) as u32;
                let c = self.get_pixel(px, py);
                sr += c.r as u32;
                sg += c.g as u32;
                sb += c.b as u32;
                sa += c.a as u32;
                count += 1;
                dx += step;
            }
            dy += step;
        }
        if count == 0 {
            Rgba32::TRANSPARENT
        } else {
            Rgba32::new(
                (sr / count) as u8,
                (sg / count) as u8,
                (sb / count) as u8,
                (sa / count) as u8,
            )
        }
    }
}

/// Brush attached to a [`DCompVisual`].
#[derive(Debug, Clone, PartialEq)]
pub enum DCompBrush {
    /// Transparent container visual.
    None,
    /// Solid RGBA32 color fill.
    Color(Rgba32),
    /// Windows 11 Acrylic backdrop: blurs behind-visual framebuffer and blends tint.
    BackdropAcrylic {
        tint: Rgba32,
        tint_opacity: f32,
        luminosity_opacity: f32,
        blur_radius: u32,
    },
    /// Windows 11 Mica backdrop: samples wallpaper with wide blur and blends tint.
    BackdropMica {
        tint: Rgba32,
        tint_opacity: f32,
        luminosity_opacity: f32,
        alt: bool,
    },
    /// Surface bitmap fill.
    Surface(DCompSurface),
    /// Two-stop linear gradient.
    LinearGradient {
        start: Rgba32,
        end: Rgba32,
        horizontal: bool,
    },
}

/// Optional lightweight bitmap text overlay drawn directly by the compositor.
#[derive(Debug, Clone, PartialEq)]
pub struct TextOverlay {
    pub text: String,
    pub color: Rgba32,
    pub scale: u32,
    pub offset_x: f32,
    pub offset_y: f32,
}

/// Cubic-bezier easing curve (`(0,0) -> (x1,y1) -> (x2,y2) -> (1,1)`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CubicBezier {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
}

impl CubicBezier {
    pub const LINEAR: Self = Self { x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 };
    /// Windows 11 Fluent decelerate easing (fast start, smooth settle).
    pub const FLUENT_DECELERATE: Self = Self { x1: 0.1, y1: 0.9, x2: 0.2, y2: 1.0 };
    pub const EASE_IN_OUT: Self = Self { x1: 0.42, y1: 0.0, x2: 0.58, y2: 1.0 };

    #[inline]
    fn sample_curve(a: f32, b: f32, u: f32) -> f32 {
        let inv = 1.0 - u;
        3.0 * inv * inv * u * a + 3.0 * inv * u * u * b + u * u * u
    }

    #[inline]
    fn sample_derivative(a: f32, b: f32, u: f32) -> f32 {
        let inv = 1.0 - u;
        3.0 * inv * inv * a + 6.0 * inv * u * (b - a) + 3.0 * u * u * (1.0 - b)
    }

    /// Evaluate the Y value of the bezier curve for input progress `t` in `[0.0, 1.0]`.
    pub fn evaluate(&self, t: f32) -> f32 {
        if t <= 0.0 {
            return 0.0;
        }
        if t >= 1.0 {
            return 1.0;
        }
        if (self.x1 - self.y1).abs() < 1e-6 && (self.x2 - self.y2).abs() < 1e-6 {
            return t;
        }
        // Solve x(u) = t using Newton-Raphson, falling back to bisection.
        let mut u = t;
        for _ in 0..6 {
            let x = Self::sample_curve(self.x1, self.x2, u) - t;
            if x.abs() < 1e-5 {
                return Self::sample_curve(self.y1, self.y2, u);
            }
            let dx = Self::sample_derivative(self.x1, self.x2, u);
            if dx.abs() < 1e-6 {
                break;
            }
            u = (u - x / dx).clamp(0.0, 1.0);
        }
        let mut lo = 0.0f32;
        let mut hi = 1.0f32;
        u = t;
        for _ in 0..16 {
            let x = Self::sample_curve(self.x1, self.x2, u);
            if (x - t).abs() < 1e-5 {
                break;
            }
            if x < t {
                lo = u;
            } else {
                hi = u;
            }
            u = 0.5 * (lo + hi);
        }
        Self::sample_curve(self.y1, self.y2, u)
    }
}

/// Property driven by a [`DCompAnimation`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnimationProperty {
    OffsetX,
    OffsetY,
    Width,
    Height,
    Opacity,
}

/// Single keyframe in a [`DCompAnimation`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Keyframe {
    pub time_ms: f32,
    pub value: f32,
    pub easing: CubicBezier,
}

/// Keyframe animation attached to a visual property.
#[derive(Debug, Clone, PartialEq)]
pub struct DCompAnimation {
    pub target_visual: VisualId,
    pub property: AnimationProperty,
    pub keyframes: Vec<Keyframe>,
    pub elapsed_ms: f32,
    /// `0` means loop forever; `1` plays once.
    pub repeat_count: u32,
    pub active: bool,
}

impl DCompAnimation {
    pub fn new(
        target_visual: VisualId,
        property: AnimationProperty,
        mut keyframes: Vec<Keyframe>,
    ) -> Self {
        keyframes.sort_by(|a, b| a.time_ms.total_cmp(&b.time_ms));
        Self {
            target_visual,
            property,
            keyframes,
            elapsed_ms: 0.0,
            repeat_count: 1,
            active: true,
        }
    }

    pub fn duration_ms(&self) -> f32 {
        self.keyframes.last().map(|k| k.time_ms).unwrap_or(0.0)
    }

    pub fn evaluate_at(&self, time_ms: f32) -> f32 {
        if self.keyframes.is_empty() {
            return 0.0;
        }
        if self.keyframes.len() == 1 || time_ms <= self.keyframes[0].time_ms {
            return self.keyframes[0].value;
        }
        let last = self.keyframes.last().unwrap();
        if time_ms >= last.time_ms {
            return last.value;
        }
        for pair in self.keyframes.windows(2) {
            let k0 = pair[0];
            let k1 = pair[1];
            if time_ms >= k0.time_ms && time_ms <= k1.time_ms {
                let span = (k1.time_ms - k0.time_ms).max(1e-5);
                let local_t = ((time_ms - k0.time_ms) / span).clamp(0.0, 1.0);
                let eased = k1.easing.evaluate(local_t);
                return k0.value + (k1.value - k0.value) * eased;
            }
        }
        last.value
    }

    /// Advance animation clock by `dt_ms` and return the evaluated value.
    pub fn advance(&mut self, dt_ms: f32) -> f32 {
        if !self.active || self.keyframes.is_empty() {
            return self.evaluate_at(self.elapsed_ms);
        }
        self.elapsed_ms += dt_ms.max(0.0);
        let dur = self.duration_ms();
        if dur <= 0.0 {
            self.active = false;
            return self.evaluate_at(0.0);
        }
        if self.repeat_count == 0 {
            let wrapped = self.elapsed_ms % dur;
            self.evaluate_at(wrapped)
        } else {
            let total = dur * self.repeat_count as f32;
            if self.elapsed_ms >= total {
                self.elapsed_ms = total;
                self.active = false;
                self.evaluate_at(dur)
            } else {
                let wrapped = self.elapsed_ms % dur;
                self.evaluate_at(wrapped)
            }
        }
    }
}

/// Unique identifier for a visual in a [`DCompDevice`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct VisualId(pub u32);

/// Node in a DirectComposition visual tree.
#[derive(Debug, Clone)]
pub struct DCompVisual {
    pub id: VisualId,
    pub name: String,
    pub offset_x: f32,
    pub offset_y: f32,
    pub width: f32,
    pub height: f32,
    pub opacity: f32,
    pub visible: bool,
    pub z_index: i32,
    pub transform: DCompTransform,
    pub clip_rect: Option<RectF>,
    pub rounded_clip: Option<RoundedRectClip>,
    pub brush: DCompBrush,
    pub border_color: Option<Rgba32>,
    pub border_thickness: f32,
    pub text_overlay: Option<TextOverlay>,
    pub children: Vec<VisualId>,
    pub dirty: bool,
    pub last_world_bounds: Option<RectF>,
}

impl DCompVisual {
    pub fn new(id: VisualId, name: impl Into<String>) -> Self {
        Self {
            id,
            name: name.into(),
            offset_x: 0.0,
            offset_y: 0.0,
            width: 0.0,
            height: 0.0,
            opacity: 1.0,
            visible: true,
            z_index: 0,
            transform: DCompTransform::default(),
            clip_rect: None,
            rounded_clip: None,
            brush: DCompBrush::None,
            border_color: None,
            border_thickness: 0.0,
            text_overlay: None,
            children: Vec::new(),
            dirty: true,
            last_world_bounds: None,
        }
    }
}

/// Composition target bound to a window handle (`HWND`).
#[derive(Debug, Clone)]
pub struct DCompTarget {
    pub id: u32,
    pub hwnd: u64,
    pub topmost: bool,
    pub root_visual: Option<VisualId>,
    pub width: u32,
    pub height: u32,
    pub full_redraw_needed: bool,
}

/// Diagnostics returned by [`DCompDevice::commit`].
#[derive(Debug, Clone)]
pub struct CommitStats {
    pub dirty_rects: Vec<RectF>,
    pub visuals_drawn: usize,
    pub pixels_composited: usize,
    pub commit_number: u64,
}

/// Errors returned by DirectComposition operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DCompError {
    TargetNotFound(u32),
    VisualNotFound(VisualId),
    BufferTooSmall { expected: usize, actual: usize },
}

/// `IDCompositionDevice` implementation managing visuals, targets, animations,
/// and dirty-rect RGBA32 compositing.
#[derive(Debug, Clone)]
pub struct DCompDevice {
    next_visual_id: u32,
    next_target_id: u32,
    visuals: BTreeMap<VisualId, DCompVisual>,
    targets: BTreeMap<u32, DCompTarget>,
    animations: Vec<DCompAnimation>,
    wallpaper: Option<DCompSurface>,
    clear_color: Rgba32,
    commit_count: u64,
    pending_dirty_rects: Vec<RectF>,
}

impl Default for DCompDevice {
    fn default() -> Self {
        Self::new()
    }
}

impl DCompDevice {
    pub fn new() -> Self {
        Self {
            next_visual_id: 1,
            next_target_id: 1,
            visuals: BTreeMap::new(),
            targets: BTreeMap::new(),
            animations: Vec::new(),
            wallpaper: None,
            clear_color: Rgba32::rgb(16, 20, 30),
            commit_count: 0,
            pending_dirty_rects: Vec::new(),
        }
    }

    pub fn set_wallpaper(&mut self, surface: DCompSurface) {
        self.wallpaper = Some(surface);
        for t in self.targets.values_mut() {
            t.full_redraw_needed = true;
        }
    }

    pub fn wallpaper(&self) -> Option<&DCompSurface> {
        self.wallpaper.as_ref()
    }

    pub fn set_clear_color(&mut self, color: Rgba32) {
        self.clear_color = color;
        for t in self.targets.values_mut() {
            t.full_redraw_needed = true;
        }
    }

    pub fn create_target_for_hwnd(
        &mut self,
        hwnd: u64,
        width: u32,
        height: u32,
        topmost: bool,
    ) -> u32 {
        let id = self.next_target_id;
        self.next_target_id += 1;
        self.targets.insert(
            id,
            DCompTarget {
                id,
                hwnd,
                topmost,
                root_visual: None,
                width,
                height,
                full_redraw_needed: true,
            },
        );
        id
    }

    pub fn set_target_root(
        &mut self,
        target_id: u32,
        root: Option<VisualId>,
    ) -> Result<(), DCompError> {
        if let Some(vid) = root {
            if !self.visuals.contains_key(&vid) {
                return Err(DCompError::VisualNotFound(vid));
            }
        }
        let target = self
            .targets
            .get_mut(&target_id)
            .ok_or(DCompError::TargetNotFound(target_id))?;
        target.root_visual = root;
        target.full_redraw_needed = true;
        Ok(())
    }

    pub fn create_visual(&mut self) -> VisualId {
        self.create_named_visual("")
    }

    pub fn create_named_visual(&mut self, name: impl Into<String>) -> VisualId {
        let id = VisualId(self.next_visual_id);
        self.next_visual_id += 1;
        self.visuals.insert(id, DCompVisual::new(id, name));
        id
    }

    pub fn visual(&self, id: VisualId) -> Option<&DCompVisual> {
        self.visuals.get(&id)
    }

    pub fn visual_mut(&mut self, id: VisualId) -> Option<&mut DCompVisual> {
        let v = self.visuals.get_mut(&id)?;
        v.dirty = true;
        Some(v)
    }

    pub fn visual_count(&self) -> usize {
        self.visuals.len()
    }

    pub fn add_child(&mut self, parent: VisualId, child: VisualId) -> Result<(), DCompError> {
        if !self.visuals.contains_key(&child) {
            return Err(DCompError::VisualNotFound(child));
        }
        let p = self
            .visuals
            .get_mut(&parent)
            .ok_or(DCompError::VisualNotFound(parent))?;
        if !p.children.contains(&child) {
            p.children.push(child);
            p.dirty = true;
        }
        Ok(())
    }

    pub fn remove_child(&mut self, parent: VisualId, child: VisualId) -> Result<(), DCompError> {
        let old_bounds = self.visuals.get(&child).and_then(|v| v.last_world_bounds);
        let p = self
            .visuals
            .get_mut(&parent)
            .ok_or(DCompError::VisualNotFound(parent))?;
        p.children.retain(|&c| c != child);
        p.dirty = true;
        if let Some(b) = old_bounds {
            self.pending_dirty_rects.push(b);
        }
        Ok(())
    }

    pub fn add_animation(&mut self, anim: DCompAnimation) {
        self.animations.push(anim);
    }

    pub fn active_animation_count(&self) -> usize {
        self.animations.iter().filter(|a| a.active).count()
    }

    /// Advance all active animations by `dt_ms` and apply updated values to visuals.
    pub fn tick_animations(&mut self, dt_ms: f32) {
        let mut updates: Vec<(VisualId, AnimationProperty, f32)> = Vec::new();
        for anim in &mut self.animations {
            if anim.active {
                let val = anim.advance(dt_ms);
                updates.push((anim.target_visual, anim.property, val));
            }
        }
        for (vid, prop, val) in updates {
            if let Some(v) = self.visuals.get_mut(&vid) {
                match prop {
                    AnimationProperty::OffsetX => v.offset_x = val,
                    AnimationProperty::OffsetY => v.offset_y = val,
                    AnimationProperty::Width => v.width = val.max(0.0),
                    AnimationProperty::Height => v.height = val.max(0.0),
                    AnimationProperty::Opacity => v.opacity = val.clamp(0.0, 1.0),
                }
                v.dirty = true;
            }
        }
    }

    pub fn mark_dirty(&mut self, rect: RectF) {
        if !rect.is_empty() {
            self.pending_dirty_rects.push(rect);
        }
    }

    /// Commit and composite the target into an RGBA32 buffer (`width * height * 4` bytes).
    ///
    /// On the first commit (or after target root / wallpaper changes), the entire
    /// target is composited. On subsequent commits, only dirty visual bounds are
    /// re-composited, preserving untouched pixels.
    pub fn commit(
        &mut self,
        target_id: u32,
        out_rgba: &mut [u8],
    ) -> Result<CommitStats, DCompError> {
        let (width, height, root_visual, full_redraw) = {
            let t = self
                .targets
                .get(&target_id)
                .ok_or(DCompError::TargetNotFound(target_id))?;
            (t.width, t.height, t.root_visual, t.full_redraw_needed)
        };
        let expected = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        if out_rgba.len() < expected {
            return Err(DCompError::BufferTooSmall {
                expected,
                actual: out_rgba.len(),
            });
        }

        let viewport = RectF::new(0.0, 0.0, width as f32, height as f32);
        let mut dirty_rects: Vec<RectF> = Vec::new();

        // Collect flattened draw items in Z-order and compute world transforms/bounds.
        let mut draw_list: Vec<ResolvedVisual> = Vec::new();
        if let Some(root) = root_visual {
            self.collect_visuals(
                root,
                Matrix3x2::IDENTITY,
                1.0,
                viewport,
                false,
                &mut draw_list,
                &mut dirty_rects,
            );
        }

        if full_redraw {
            dirty_rects.clear();
            dirty_rects.push(viewport);
        } else {
            for r in self.pending_dirty_rects.drain(..) {
                let clipped = r.intersect(&viewport);
                if !clipped.is_empty() {
                    dirty_rects.push(clipped);
                }
            }
        }

        // Merge overlapping dirty rects to avoid redundant pixel writes.
        let merged_dirty = merge_dirty_rects(dirty_rects, viewport);

        let mut visuals_drawn = 0usize;
        let mut pixels_composited = 0usize;

        for dirty in &merged_dirty {
            let Some((dx0, dy0, dx1, dy1)) = dirty.to_pixel_bounds(width, height) else {
                continue;
            };
            pixels_composited += ((dx1 - dx0) as usize) * ((dy1 - dy0) as usize);

            // Clear dirty region with wallpaper or solid clear color.
            for py in dy0..dy1 {
                let v_coord = if height > 1 {
                    py as f32 / (height - 1) as f32
                } else {
                    0.0
                };
                for px in dx0..dx1 {
                    let bg = if let Some(ref wp) = self.wallpaper {
                        let u_coord = if width > 1 {
                            px as f32 / (width - 1) as f32
                        } else {
                            0.0
                        };
                        wp.sample_nearest(u_coord, v_coord)
                    } else {
                        self.clear_color
                    };
                    let idx = ((py * width + px) * 4) as usize;
                    out_rgba[idx] = bg.r;
                    out_rgba[idx + 1] = bg.g;
                    out_rgba[idx + 2] = bg.b;
                    out_rgba[idx + 3] = bg.a;
                }
            }

            // Composite each resolved visual intersecting this dirty rect.
            for item in &draw_list {
                let region = item.world_bounds.intersect(&item.world_clip).intersect(dirty);
                if region.is_empty() {
                    continue;
                }
                visuals_drawn += 1;
                self.rasterize_visual(item, region, width, height, out_rgba);
            }
        }

        // Update cached bounds and clear dirty flags.
        for item in &draw_list {
            if let Some(v) = self.visuals.get_mut(&item.id) {
                v.dirty = false;
                v.last_world_bounds = Some(item.world_bounds);
            }
        }
        if let Some(t) = self.targets.get_mut(&target_id) {
            t.full_redraw_needed = false;
        }
        self.commit_count += 1;

        Ok(CommitStats {
            dirty_rects: merged_dirty,
            visuals_drawn,
            pixels_composited,
            commit_number: self.commit_count,
        })
    }

    /// Convenience helper that commits into a newly allocated [`DCompSurface`].
    pub fn commit_to_surface(
        &mut self,
        target_id: u32,
    ) -> Result<(DCompSurface, CommitStats), DCompError> {
        let (w, h) = {
            let t = self
                .targets
                .get(&target_id)
                .ok_or(DCompError::TargetNotFound(target_id))?;
            (t.width, t.height)
        };
        let mut surface = DCompSurface::new(w, h);
        let stats = self.commit(target_id, &mut surface.pixels)?;
        Ok((surface, stats))
    }

    #[allow(clippy::too_many_arguments)]
    fn collect_visuals(
        &self,
        id: VisualId,
        parent_xf: Matrix3x2,
        parent_opacity: f32,
        parent_clip: RectF,
        ancestor_dirty: bool,
        out: &mut Vec<ResolvedVisual>,
        dirty_rects: &mut Vec<RectF>,
    ) {
        let Some(v) = self.visuals.get(&id) else {
            return;
        };
        if !v.visible || v.opacity <= 0.0 {
            if v.dirty {
                if let Some(old) = v.last_world_bounds {
                    dirty_rects.push(old);
                }
            }
            return;
        }

        let local_offset = Matrix3x2::translation(v.offset_x, v.offset_y);
        let local_xf = v.transform.to_3x2().multiply(&local_offset);
        let world_xf = local_xf.multiply(&parent_xf);
        let world_opacity = (parent_opacity * v.opacity).clamp(0.0, 1.0);

        let local_rect = RectF::new(0.0, 0.0, v.width, v.height);
        let world_bounds = world_xf.transform_rect_bounds(local_rect);

        let mut world_clip = parent_clip;
        if let Some(cr) = v.clip_rect {
            let cr_world = world_xf.transform_rect_bounds(cr);
            world_clip = world_clip.intersect(&cr_world);
        }

        let is_dirty = ancestor_dirty || v.dirty || v.last_world_bounds != Some(world_bounds);
        if is_dirty {
            if let Some(old) = v.last_world_bounds {
                dirty_rects.push(old);
            }
            if !world_bounds.is_empty() {
                dirty_rects.push(world_bounds);
            }
        }

        let inv_world_xf = world_xf.invert().unwrap_or(Matrix3x2::IDENTITY);

        out.push(ResolvedVisual {
            id,
            world_xf,
            inv_world_xf,
            local_width: v.width,
            local_height: v.height,
            world_bounds,
            world_clip,
            world_opacity,
            rounded_clip: v.rounded_clip,
        });

        // Sort children by (z_index, insertion_order) for deterministic Z-order.
        let mut sorted_children: Vec<(i32, usize, VisualId)> = v
            .children
            .iter()
            .enumerate()
            .filter_map(|(idx, &cid)| {
                self.visuals.get(&cid).map(|cv| (cv.z_index, idx, cid))
            })
            .collect();
        sorted_children.sort_by_key(|&(z, idx, _)| (z, idx));

        for (_, _, cid) in sorted_children {
            self.collect_visuals(
                cid,
                world_xf,
                world_opacity,
                world_clip,
                is_dirty,
                out,
                dirty_rects,
            );
        }
    }

    fn rasterize_visual(
        &self,
        item: &ResolvedVisual,
        region: RectF,
        fb_w: u32,
        fb_h: u32,
        out_rgba: &mut [u8],
    ) {
        let Some(v) = self.visuals.get(&item.id) else {
            return;
        };
        let Some((x0, y0, x1, y1)) = region.to_pixel_bounds(fb_w, fb_h) else {
            return;
        };

        // For Acrylic backdrop, snapshot the behind-visual region first so the blur
        // reads consistent pre-blend pixels.
        let acrylic_backdrop = match &v.brush {
            DCompBrush::BackdropAcrylic { blur_radius, .. } => {
                Some(blur_region(out_rgba, fb_w, x0, y0, x1, y1, *blur_radius))
            }
            _ => None,
        };

        let rw = (x1 - x0) as usize;

        for py in y0..y1 {
            for px in x0..x1 {
                let (lx, ly) = item.inv_world_xf.transform_point(px as f32 + 0.5, py as f32 + 0.5);
                if lx < 0.0 || ly < 0.0 || lx > item.local_width || ly > item.local_height {
                    continue;
                }

                let cov = if let Some(rc) = item.rounded_clip {
                    rc.coverage(lx, ly)
                } else {
                    1.0
                };
                if cov <= 0.0 {
                    continue;
                }

                let idx = ((py * fb_w + px) * 4) as usize;
                let dst = Rgba32::new(
                    out_rgba[idx],
                    out_rgba[idx + 1],
                    out_rgba[idx + 2],
                    out_rgba[idx + 3],
                );

                // 1. Brush fill.
                let mut src = match &v.brush {
                    DCompBrush::None => Rgba32::TRANSPARENT,
                    DCompBrush::Color(c) => *c,
                    DCompBrush::BackdropAcrylic {
                        tint,
                        tint_opacity,
                        luminosity_opacity,
                        ..
                    } => {
                        let b_idx = ((py - y0) as usize) * rw + (px - x0) as usize;
                        let behind = acrylic_backdrop
                            .as_ref()
                            .and_then(|buf| buf.get(b_idx).copied())
                            .unwrap_or(dst);
                        blend_backdrop_material(behind, *tint, *tint_opacity, *luminosity_opacity)
                    }
                    DCompBrush::BackdropMica {
                        tint,
                        tint_opacity,
                        luminosity_opacity,
                        alt,
                    } => {
                        let u = if fb_w > 1 { px as f32 / (fb_w - 1) as f32 } else { 0.5 };
                        let vv = if fb_h > 1 { py as f32 / (fb_h - 1) as f32 } else { 0.5 };
                        let wp_sample = if let Some(ref wp) = self.wallpaper {
                            wp.sample_blurred(u, vv, if *alt { 10 } else { 14 })
                        } else {
                            Rgba32::rgb(42, 72, 128)
                        };
                        let lum_op = if *alt {
                            (*luminosity_opacity * 0.92).clamp(0.0, 1.0)
                        } else {
                            *luminosity_opacity
                        };
                        blend_backdrop_material(wp_sample, *tint, *tint_opacity, lum_op)
                    }
                    DCompBrush::Surface(surf) => {
                        let u = if item.local_width > 0.0 {
                            lx / item.local_width
                        } else {
                            0.0
                        };
                        let vv = if item.local_height > 0.0 {
                            ly / item.local_height
                        } else {
                            0.0
                        };
                        surf.sample_nearest(u, vv)
                    }
                    DCompBrush::LinearGradient {
                        start,
                        end,
                        horizontal,
                    } => {
                        let t = if *horizontal {
                            if item.local_width > 0.0 { lx / item.local_width } else { 0.0 }
                        } else if item.local_height > 0.0 {
                            ly / item.local_height
                        } else {
                            0.0
                        };
                        start.lerp(*end, t)
                    }
                };

                // 2. Optional border stroke along the visual perimeter.
                if let Some(bc) = v.border_color {
                    let bt = v.border_thickness.max(0.0);
                    if bt > 0.0 {
                        let on_edge = lx < bt
                            || ly < bt
                            || lx > item.local_width - bt
                            || ly > item.local_height - bt;
                        if on_edge {
                            src = bc.blend_over(src);
                        }
                    }
                }

                // Apply visual opacity and rounded-corner coverage.
                let eff_alpha = (src.a as f32 * item.world_opacity * cov).round().clamp(0.0, 255.0) as u8;
                if eff_alpha > 0 {
                    let final_px = src.with_alpha(eff_alpha).blend_over(dst);
                    out_rgba[idx] = final_px.r;
                    out_rgba[idx + 1] = final_px.g;
                    out_rgba[idx + 2] = final_px.b;
                    out_rgba[idx + 3] = final_px.a;
                }
            }
        }

        // 3. Optional bitmap text overlay.
        if let Some(ref overlay) = v.text_overlay {
            let scale = overlay.scale.max(1);
            let origin = item.world_xf.transform_point(overlay.offset_x, overlay.offset_y);
            draw_bitmap_text(
                out_rgba,
                fb_w,
                fb_h,
                origin.0.round() as i32,
                origin.1.round() as i32,
                &overlay.text,
                overlay.color.with_alpha(clamp_u8(overlay.color.a as f32 * item.world_opacity)),
                scale,
                region,
            );
        }
    }
}

struct ResolvedVisual {
    id: VisualId,
    world_xf: Matrix3x2,
    inv_world_xf: Matrix3x2,
    local_width: f32,
    local_height: f32,
    world_bounds: RectF,
    world_clip: RectF,
    world_opacity: f32,
    rounded_clip: Option<RoundedRectClip>,
}

fn blend_backdrop_material(
    backdrop: Rgba32,
    tint: Rgba32,
    tint_opacity: f32,
    luminosity_opacity: f32,
) -> Rgba32 {
    let lum_t = luminosity_opacity.clamp(0.0, 1.0);
    let tint_t = tint_opacity.clamp(0.0, 1.0);
    // Luminosity pass pulls backdrop luminance toward tint luminance while keeping hue.
    let lum_blended = backdrop.lerp(tint, lum_t * 0.5);
    let tinted = lum_blended.lerp(tint, tint_t);
    tinted.with_alpha(255)
}

fn blur_region(
    fb: &[u8],
    fb_w: u32,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
    radius: u32,
) -> Vec<Rgba32> {
    let rw = (x1 - x0) as usize;
    let rh = (y1 - y0) as usize;
    let r = radius.min(12) as i32;
    let mut temp = vec![Rgba32::TRANSPARENT; rw * rh];
    let mut out = vec![Rgba32::TRANSPARENT; rw * rh];

    if r == 0 {
        for py in y0..y1 {
            for px in x0..x1 {
                let idx = ((py * fb_w + px) * 4) as usize;
                out[((py - y0) as usize) * rw + (px - x0) as usize] =
                    Rgba32::new(fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]);
            }
        }
        return out;
    }

    // Horizontal pass.
    for py in y0..y1 {
        let row_off = ((py - y0) as usize) * rw;
        for px in x0..x1 {
            let mut sr = 0u32;
            let mut sg = 0u32;
            let mut sb = 0u32;
            let mut sa = 0u32;
            let mut count = 0u32;
            for dx in -r..=r {
                let sx = (px as i32 + dx).clamp(0, fb_w as i32 - 1) as u32;
                let idx = ((py * fb_w + sx) * 4) as usize;
                sr += fb[idx] as u32;
                sg += fb[idx + 1] as u32;
                sb += fb[idx + 2] as u32;
                sa += fb[idx + 3] as u32;
                count += 1;
            }
            temp[row_off + (px - x0) as usize] = Rgba32::new(
                (sr / count) as u8,
                (sg / count) as u8,
                (sb / count) as u8,
                (sa / count) as u8,
            );
        }
    }

    // Vertical pass.
    for py in y0..y1 {
        let row_off = ((py - y0) as usize) * rw;
        for px in x0..x1 {
            let col = (px - x0) as usize;
            let mut sr = 0u32;
            let mut sg = 0u32;
            let mut sb = 0u32;
            let mut sa = 0u32;
            let mut count = 0u32;
            for dy in -r..=r {
                let sy = (py as i32 + dy).clamp(y0 as i32, (y1 - 1) as i32) as u32;
                let c = temp[((sy - y0) as usize) * rw + col];
                sr += c.r as u32;
                sg += c.g as u32;
                sb += c.b as u32;
                sa += c.a as u32;
                count += 1;
            }
            out[row_off + col] = Rgba32::new(
                (sr / count) as u8,
                (sg / count) as u8,
                (sb / count) as u8,
                (sa / count) as u8,
            );
        }
    }

    out
}

fn merge_dirty_rects(rects: Vec<RectF>, viewport: RectF) -> Vec<RectF> {
    let mut merged: Vec<RectF> = Vec::new();
    for r in rects {
        let clipped = r.intersect(&viewport);
        if clipped.is_empty() {
            continue;
        }
        let mut combined = false;
        for existing in &mut merged {
            if !existing.intersect(&clipped).is_empty() {
                *existing = existing.union(&clipped);
                combined = true;
                break;
            }
        }
        if !combined {
            merged.push(clipped);
        }
    }
    merged
}

/// Compact 5x7 ASCII glyph bitmap lookup (5 columns x 7 rows, MSB = left pixel).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x01, 0x0E],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '%' => [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        ' ' => [0x00; 7],
        _ => [0x0E, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04],
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_bitmap_text(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    text: &str,
    color: Rgba32,
    scale: u32,
    clip: RectF,
) {
    if color.a == 0 {
        return;
    }
    let Some((cx0, cy0, cx1, cy1)) = clip.to_pixel_bounds(fb_w, fb_h) else {
        return;
    };
    let s = scale.max(1) as i32;
    let mut pen_x = x;
    let mut pen_y = y;

    for ch in text.chars() {
        if ch == '\n' {
            pen_x = x;
            pen_y += 9 * s;
            continue;
        }
        let rows = glyph_5x7(ch);
        for (ry, &bits) in rows.iter().enumerate() {
            for rx in 0..5 {
                if (bits & (1 << (4 - rx))) != 0 {
                    for sy in 0..s {
                        let py = pen_y + (ry as i32) * s + sy;
                        if py < cy0 as i32 || py >= cy1 as i32 {
                            continue;
                        }
                        for sx in 0..s {
                            let px = pen_x + rx * s + sx;
                            if px < cx0 as i32 || px >= cx1 as i32 {
                                continue;
                            }
                            let idx = ((py as u32 * fb_w + px as u32) * 4) as usize;
                            let dst = Rgba32::new(fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]);
                            let out = color.blend_over(dst);
                            fb[idx] = out.r;
                            fb[idx + 1] = out.g;
                            fb[idx + 2] = out.b;
                            fb[idx + 3] = out.a;
                        }
                    }
                }
            }
        }
        pen_x += 6 * s;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn z_order_and_opacity_composite() {
        let mut dev = DCompDevice::new();
        let target = dev.create_target_for_hwnd(0x1001, 64, 64, false);
        let root = dev.create_named_visual("root");
        {
            let r = dev.visual_mut(root).unwrap();
            r.width = 64.0;
            r.height = 64.0;
            r.brush = DCompBrush::Color(Rgba32::BLACK);
        }

        let red = dev.create_named_visual("red");
        {
            let v = dev.visual_mut(red).unwrap();
            v.offset_x = 10.0;
            v.offset_y = 10.0;
            v.width = 30.0;
            v.height = 30.0;
            v.z_index = 2;
            v.brush = DCompBrush::Color(Rgba32::rgb(255, 0, 0));
        }

        let blue = dev.create_named_visual("blue");
        {
            let v = dev.visual_mut(blue).unwrap();
            v.offset_x = 10.0;
            v.offset_y = 10.0;
            v.width = 30.0;
            v.height = 30.0;
            v.z_index = 1;
            v.brush = DCompBrush::Color(Rgba32::rgb(0, 0, 255));
        }

        // Insert red first, then blue; red still draws on top due to z_index=2 > 1.
        dev.add_child(root, red).unwrap();
        dev.add_child(root, blue).unwrap();
        dev.set_target_root(target, Some(root)).unwrap();

        let (surf, stats) = dev.commit_to_surface(target).unwrap();
        assert_eq!(stats.commit_number, 1);
        assert_eq!(surf.get_pixel(20, 20), Rgba32::rgb(255, 0, 0));
    }

    #[test]
    fn rounded_clip_and_dirty_rect_incremental_commit() {
        let mut dev = DCompDevice::new();
        let target = dev.create_target_for_hwnd(0x2002, 80, 80, false);
        let root = dev.create_named_visual("root");
        {
            let r = dev.visual_mut(root).unwrap();
            r.width = 80.0;
            r.height = 80.0;
            r.brush = DCompBrush::Color(Rgba32::rgb(10, 10, 10));
        }
        let card = dev.create_named_visual("card");
        {
            let c = dev.visual_mut(card).unwrap();
            c.offset_x = 10.0;
            c.offset_y = 10.0;
            c.width = 40.0;
            c.height = 40.0;
            c.rounded_clip = Some(RoundedRectClip::uniform(RectF::new(0.0, 0.0, 40.0, 40.0), 12.0));
            c.brush = DCompBrush::Color(Rgba32::WHITE);
        }
        dev.add_child(root, card).unwrap();
        dev.set_target_root(target, Some(root)).unwrap();

        let mut buf = vec![0u8; 80 * 80 * 4];
        let s1 = dev.commit(target, &mut buf).unwrap();
        assert_eq!(s1.pixels_composited, 80 * 80);

        // Corner pixel (10, 10) is clipped away by the 12px radius; center (30, 30) is white.
        let corner_idx = (10 * 80 + 10) * 4;
        assert_eq!(buf[corner_idx], 10);
        let center_idx = (30 * 80 + 30) * 4;
        assert_eq!(buf[center_idx], 255);

        // No dirty visuals -> 0 pixels composited on second commit.
        let s2 = dev.commit(target, &mut buf).unwrap();
        assert_eq!(s2.pixels_composited, 0);

        // Mutate card color -> only the 40x40 card region is re-composited.
        dev.visual_mut(card).unwrap().brush = DCompBrush::Color(Rgba32::rgb(0, 200, 100));
        let s3 = dev.commit(target, &mut buf).unwrap();
        assert!(s3.pixels_composited > 0 && s3.pixels_composited < 80 * 80);
        assert_eq!(buf[center_idx + 1], 200);
    }

    #[test]
    fn cubic_bezier_animation_drives_visual() {
        let mut dev = DCompDevice::new();
        let v = dev.create_named_visual("panel");
        dev.visual_mut(v).unwrap().opacity = 0.0;

        let anim = DCompAnimation::new(
            v,
            AnimationProperty::Opacity,
            vec![
                Keyframe { time_ms: 0.0, value: 0.0, easing: CubicBezier::LINEAR },
                Keyframe { time_ms: 200.0, value: 1.0, easing: CubicBezier::FLUENT_DECELERATE },
            ],
        );
        dev.add_animation(anim);

        dev.tick_animations(50.0);
        let mid = dev.visual(v).unwrap().opacity;
        // Decelerate curve should be well past 0.25 at 25% time.
        assert!(mid > 0.5 && mid < 1.0, "expected decelerate > 0.5, got {mid}");

        dev.tick_animations(200.0);
        assert!((dev.visual(v).unwrap().opacity - 1.0).abs() < 1e-4);
        assert_eq!(dev.active_animation_count(), 0);
    }

    #[test]
    fn mica_and_acrylic_backdrop_brushes_render() {
        let mut dev = DCompDevice::new();
        dev.set_wallpaper(DCompSurface::win11_bloom_wallpaper(96, 64, true));
        let target = dev.create_target_for_hwnd(0x3003, 96, 64, false);
        let root = dev.create_named_visual("root");
        {
            let r = dev.visual_mut(root).unwrap();
            r.width = 96.0;
            r.height = 64.0;
        }
        let mica = dev.create_named_visual("mica");
        {
            let m = dev.visual_mut(mica).unwrap();
            m.offset_x = 4.0;
            m.offset_y = 4.0;
            m.width = 40.0;
            m.height = 56.0;
            m.brush = DCompBrush::BackdropMica {
                tint: Rgba32::rgb(32, 32, 32),
                tint_opacity: 0.8,
                luminosity_opacity: 0.9,
                alt: false,
            };
        }
        let acrylic = dev.create_named_visual("acrylic");
        {
            let a = dev.visual_mut(acrylic).unwrap();
            a.offset_x = 50.0;
            a.offset_y = 4.0;
            a.width = 40.0;
            a.height = 56.0;
            a.brush = DCompBrush::BackdropAcrylic {
                tint: Rgba32::rgb(44, 44, 44),
                tint_opacity: 0.6,
                luminosity_opacity: 0.8,
                blur_radius: 4,
            };
        }
        dev.add_child(root, mica).unwrap();
        dev.add_child(root, acrylic).unwrap();
        dev.set_target_root(target, Some(root)).unwrap();

        let (surf, _) = dev.commit_to_surface(target).unwrap();
        let mica_px = surf.get_pixel(24, 32);
        let acrylic_px = surf.get_pixel(70, 32);
        assert_eq!(mica_px.a, 255);
        assert_eq!(acrylic_px.a, 255);
        assert!(mica_px.b >= mica_px.r, "Mica should pick up blue bloom tint");
    }
}
