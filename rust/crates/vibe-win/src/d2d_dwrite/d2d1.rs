//! `d2d1.dll` Direct2D 2D Vector Graphics and Compositing Engine.
//!
//! Provides a software-rasterized `D2D1RenderTarget` with `begin_draw` /
//! `end_draw`, 3x2 affine transform stack, axis-aligned clip stack, offscreen
//! opacity layer stack, solid/linear/radial gradient brushes (`D2D1Brush`),
//! Bezier `D2D1PathGeometry` with even-odd and winding scanline fill, rounded
//! rectangles, ellipses, bitmaps, and DirectWrite ClearType text layout
//! rendering.

use super::dwrite::{self, DWriteTextLayout};

/// RGBA floating-point color (`D2D1_COLOR_F`), components in `[0.0, 1.0]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D2D1ColorF {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl D2D1ColorF {
    pub const TRANSPARENT: Self = Self::rgba(0.0, 0.0, 0.0, 0.0);
    pub const BLACK: Self = Self::rgba(0.0, 0.0, 0.0, 1.0);
    pub const WHITE: Self = Self::rgba(1.0, 1.0, 1.0, 1.0);
    pub const RED: Self = Self::rgba(1.0, 0.0, 0.0, 1.0);
    pub const GREEN: Self = Self::rgba(0.0, 1.0, 0.0, 1.0);
    pub const BLUE: Self = Self::rgba(0.0, 0.0, 1.0, 1.0);
    pub const CORNFLOWER_BLUE: Self = Self::rgba(0.392, 0.584, 0.929, 1.0);

    pub const fn rgba(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: f32, g: f32, b: f32) -> Self {
        Self { r, g, b, a: 1.0 }
    }

    pub fn from_rgba8(rgba: [u8; 4]) -> Self {
        Self {
            r: rgba[0] as f32 / 255.0,
            g: rgba[1] as f32 / 255.0,
            b: rgba[2] as f32 / 255.0,
            a: rgba[3] as f32 / 255.0,
        }
    }

    pub fn to_rgba8(self) -> [u8; 4] {
        [
            (self.r.clamp(0.0, 1.0) * 255.0).round() as u8,
            (self.g.clamp(0.0, 1.0) * 255.0).round() as u8,
            (self.b.clamp(0.0, 1.0) * 255.0).round() as u8,
            (self.a.clamp(0.0, 1.0) * 255.0).round() as u8,
        ]
    }

    pub fn lerp(self, other: Self, t: f32) -> Self {
        let t = t.clamp(0.0, 1.0);
        Self {
            r: self.r + (other.r - self.r) * t,
            g: self.g + (other.g - self.g) * t,
            b: self.b + (other.b - self.b) * t,
            a: self.a + (other.a - self.a) * t,
        }
    }
}

/// 2D point (`D2D1_POINT_2F`).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct D2D1Point2F {
    pub x: f32,
    pub y: f32,
}

impl D2D1Point2F {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

/// Axis-aligned rectangle (`D2D1_RECT_F`).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct D2D1RectF {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl D2D1RectF {
    pub const fn new(left: f32, top: f32, right: f32, bottom: f32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub fn width(self) -> f32 {
        (self.right - self.left).max(0.0)
    }

    pub fn height(self) -> f32 {
        (self.bottom - self.top).max(0.0)
    }

    pub fn intersect(self, other: Self) -> Self {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right).max(left);
        let bottom = self.bottom.min(other.bottom).max(top);
        Self {
            left,
            top,
            right,
            bottom,
        }
    }
}

/// Rounded rectangle (`D2D1_ROUNDED_RECT`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D2D1RoundedRect {
    pub rect: D2D1RectF,
    pub radius_x: f32,
    pub radius_y: f32,
}

/// Ellipse (`D2D1_ELLIPSE`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D2D1Ellipse {
    pub point: D2D1Point2F,
    pub radius_x: f32,
    pub radius_y: f32,
}

/// Row-vector 3x2 affine transform matrix (`D2D1_MATRIX_3X2_F`).
///
/// Transforms `(x, y)` to `(x * m11 + y * m21 + dx, x * m12 + y * m22 + dy)`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D2D1Matrix3x2F {
    pub m11: f32,
    pub m12: f32,
    pub m21: f32,
    pub m22: f32,
    pub dx: f32,
    pub dy: f32,
}

impl Default for D2D1Matrix3x2F {
    fn default() -> Self {
        Self::identity()
    }
}

impl D2D1Matrix3x2F {
    pub const fn identity() -> Self {
        Self {
            m11: 1.0,
            m12: 0.0,
            m21: 0.0,
            m22: 1.0,
            dx: 0.0,
            dy: 0.0,
        }
    }

    pub const fn translation(dx: f32, dy: f32) -> Self {
        Self {
            m11: 1.0,
            m12: 0.0,
            m21: 0.0,
            m22: 1.0,
            dx,
            dy,
        }
    }

    pub const fn scale(sx: f32, sy: f32) -> Self {
        Self {
            m11: sx,
            m12: 0.0,
            m21: 0.0,
            m22: sy,
            dx: 0.0,
            dy: 0.0,
        }
    }

    pub fn rotation(angle_degrees: f32) -> Self {
        let rad = angle_degrees.to_radians();
        let (s, c) = rad.sin_cos();
        Self {
            m11: c,
            m12: s,
            m21: -s,
            m22: c,
            dx: 0.0,
            dy: 0.0,
        }
    }

    pub fn multiply(self, rhs: Self) -> Self {
        Self {
            m11: self.m11 * rhs.m11 + self.m12 * rhs.m21,
            m12: self.m11 * rhs.m12 + self.m12 * rhs.m22,
            m21: self.m21 * rhs.m11 + self.m22 * rhs.m21,
            m22: self.m21 * rhs.m12 + self.m22 * rhs.m22,
            dx: self.dx * rhs.m11 + self.dy * rhs.m21 + rhs.dx,
            dy: self.dx * rhs.m12 + self.dy * rhs.m22 + rhs.dy,
        }
    }

    pub fn transform_point(self, p: D2D1Point2F) -> D2D1Point2F {
        D2D1Point2F {
            x: p.x * self.m11 + p.y * self.m21 + self.dx,
            y: p.x * self.m12 + p.y * self.m22 + self.dy,
        }
    }

    pub fn invert(self) -> Option<Self> {
        let det = self.m11 * self.m22 - self.m12 * self.m21;
        if det.abs() < 1e-12 {
            return None;
        }
        let inv_det = 1.0 / det;
        let m11 = self.m22 * inv_det;
        let m12 = -self.m12 * inv_det;
        let m21 = -self.m21 * inv_det;
        let m22 = self.m11 * inv_det;
        let dx = -(self.dx * m11 + self.dy * m21);
        let dy = -(self.dx * m12 + self.dy * m22);
        Some(Self {
            m11,
            m12,
            m21,
            m22,
            dx,
            dy,
        })
    }
}

/// Gradient stop (`D2D1_GRADIENT_STOP`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D2D1GradientStop {
    pub position: f32,
    pub color: D2D1ColorF,
}

/// Brush abstraction (`ID2D1Brush`).
#[derive(Debug, Clone, PartialEq)]
pub enum D2D1Brush {
    SolidColor {
        color: D2D1ColorF,
        opacity: f32,
    },
    LinearGradient {
        start: D2D1Point2F,
        end: D2D1Point2F,
        stops: Vec<D2D1GradientStop>,
        opacity: f32,
    },
    RadialGradient {
        center: D2D1Point2F,
        origin_offset: D2D1Point2F,
        radius_x: f32,
        radius_y: f32,
        stops: Vec<D2D1GradientStop>,
        opacity: f32,
    },
}

impl D2D1Brush {
    pub fn solid(color: D2D1ColorF) -> Self {
        Self::SolidColor {
            color,
            opacity: 1.0,
        }
    }

    pub fn linear_gradient(
        start: D2D1Point2F,
        end: D2D1Point2F,
        stops: Vec<D2D1GradientStop>,
    ) -> Self {
        Self::LinearGradient {
            start,
            end,
            stops,
            opacity: 1.0,
        }
    }

    pub fn radial_gradient(
        center: D2D1Point2F,
        radius_x: f32,
        radius_y: f32,
        stops: Vec<D2D1GradientStop>,
    ) -> Self {
        Self::RadialGradient {
            center,
            origin_offset: D2D1Point2F::default(),
            radius_x,
            radius_y,
            stops,
            opacity: 1.0,
        }
    }

    /// Evaluates the brush color at local-space coordinate `(x, y)`.
    pub fn sample(&self, x: f32, y: f32) -> D2D1ColorF {
        match self {
            Self::SolidColor { color, opacity } => D2D1ColorF {
                a: (color.a * opacity.clamp(0.0, 1.0)).clamp(0.0, 1.0),
                ..*color
            },
            Self::LinearGradient {
                start,
                end,
                stops,
                opacity,
            } => {
                let vx = end.x - start.x;
                let vy = end.y - start.y;
                let len_sq = vx * vx + vy * vy;
                let t = if len_sq < 1e-8 {
                    0.0
                } else {
                    (((x - start.x) * vx + (y - start.y) * vy) / len_sq).clamp(0.0, 1.0)
                };
                let mut c = sample_stops(stops, t);
                c.a = (c.a * opacity.clamp(0.0, 1.0)).clamp(0.0, 1.0);
                c
            }
            Self::RadialGradient {
                center,
                origin_offset,
                radius_x,
                radius_y,
                stops,
                opacity,
            } => {
                let cx = center.x + origin_offset.x;
                let cy = center.y + origin_offset.y;
                let rx = radius_x.abs().max(1e-4);
                let ry = radius_y.abs().max(1e-4);
                let t = (((x - cx) / rx).hypot((y - cy) / ry)).clamp(0.0, 1.0);
                let mut c = sample_stops(stops, t);
                c.a = (c.a * opacity.clamp(0.0, 1.0)).clamp(0.0, 1.0);
                c
            }
        }
    }
}

fn sample_stops(stops: &[D2D1GradientStop], t: f32) -> D2D1ColorF {
    if stops.is_empty() {
        return D2D1ColorF::TRANSPARENT;
    }
    if stops.len() == 1 || t <= stops[0].position {
        return stops[0].color;
    }
    for win in stops.windows(2) {
        let a = win[0];
        let b = win[1];
        if t <= b.position {
            let span = (b.position - a.position).max(1e-6);
            return a.color.lerp(b.color, (t - a.position) / span);
        }
    }
    stops[stops.len() - 1].color
}

/// Polygon fill rule (`D2D1_FILL_MODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum D2D1FillMode {
    #[default]
    Alternate,
    Winding,
}

/// Path segment inside a [`D2D1Figure`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum D2D1PathSegment {
    LineTo(D2D1Point2F),
    QuadraticBezierTo {
        control: D2D1Point2F,
        end: D2D1Point2F,
    },
    CubicBezierTo {
        c1: D2D1Point2F,
        c2: D2D1Point2F,
        end: D2D1Point2F,
    },
}

/// Single contour figure inside a [`D2D1PathGeometry`].
#[derive(Debug, Clone, PartialEq)]
pub struct D2D1Figure {
    pub start: D2D1Point2F,
    pub segments: Vec<D2D1PathSegment>,
    pub closed: bool,
}

/// Vector path geometry (`ID2D1PathGeometry`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct D2D1PathGeometry {
    pub fill_mode: D2D1FillMode,
    pub figures: Vec<D2D1Figure>,
    active_figure: Option<D2D1Figure>,
}

impl D2D1PathGeometry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_fill_mode(&mut self, mode: D2D1FillMode) -> &mut Self {
        self.fill_mode = mode;
        self
    }

    pub fn begin_figure(&mut self, start: D2D1Point2F) -> &mut Self {
        if let Some(prev) = self.active_figure.take() {
            self.figures.push(prev);
        }
        self.active_figure = Some(D2D1Figure {
            start,
            segments: Vec::new(),
            closed: false,
        });
        self
    }

    pub fn add_line(&mut self, pt: D2D1Point2F) -> &mut Self {
        if let Some(ref mut fig) = self.active_figure {
            fig.segments.push(D2D1PathSegment::LineTo(pt));
        }
        self
    }

    pub fn add_quadratic_bezier(&mut self, control: D2D1Point2F, end: D2D1Point2F) -> &mut Self {
        if let Some(ref mut fig) = self.active_figure {
            fig.segments
                .push(D2D1PathSegment::QuadraticBezierTo { control, end });
        }
        self
    }

    pub fn add_cubic_bezier(
        &mut self,
        c1: D2D1Point2F,
        c2: D2D1Point2F,
        end: D2D1Point2F,
    ) -> &mut Self {
        if let Some(ref mut fig) = self.active_figure {
            fig.segments
                .push(D2D1PathSegment::CubicBezierTo { c1, c2, end });
        }
        self
    }

    pub fn end_figure(&mut self, closed: bool) -> &mut Self {
        if let Some(mut fig) = self.active_figure.take() {
            fig.closed = closed;
            self.figures.push(fig);
        }
        self
    }

    /// Flattens all figures into closed polygon vertex lists under `transform`.
    pub fn flatten(&self, transform: D2D1Matrix3x2F) -> Vec<Vec<D2D1Point2F>> {
        let mut polygons = Vec::with_capacity(self.figures.len());
        for fig in &self.figures {
            let mut pts = Vec::new();
            let mut curr = fig.start;
            pts.push(transform.transform_point(curr));
            for seg in &fig.segments {
                match *seg {
                    D2D1PathSegment::LineTo(p) => {
                        pts.push(transform.transform_point(p));
                        curr = p;
                    }
                    D2D1PathSegment::QuadraticBezierTo { control, end } => {
                        const STEPS: usize = 16;
                        for s in 1..=STEPS {
                            let t = s as f32 / STEPS as f32;
                            let mt = 1.0 - t;
                            let p = D2D1Point2F::new(
                                mt * mt * curr.x + 2.0 * mt * t * control.x + t * t * end.x,
                                mt * mt * curr.y + 2.0 * mt * t * control.y + t * t * end.y,
                            );
                            pts.push(transform.transform_point(p));
                        }
                        curr = end;
                    }
                    D2D1PathSegment::CubicBezierTo { c1, c2, end } => {
                        const STEPS: usize = 20;
                        for s in 1..=STEPS {
                            let t = s as f32 / STEPS as f32;
                            let mt = 1.0 - t;
                            let p = D2D1Point2F::new(
                                mt * mt * mt * curr.x
                                    + 3.0 * mt * mt * t * c1.x
                                    + 3.0 * mt * t * t * c2.x
                                    + t * t * t * end.x,
                                mt * mt * mt * curr.y
                                    + 3.0 * mt * mt * t * c1.y
                                    + 3.0 * mt * t * t * c2.y
                                    + t * t * t * end.y,
                            );
                            pts.push(transform.transform_point(p));
                        }
                        curr = end;
                    }
                }
            }
            if pts.len() >= 3 {
                polygons.push(pts);
            }
        }
        polygons
    }
}

/// RGBA8 bitmap surface (`ID2D1Bitmap`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D2D1Bitmap {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl D2D1Bitmap {
    pub fn new_solid(width: u32, height: u32, color: D2D1ColorF) -> Self {
        let rgba = color.to_rgba8();
        let mut pixels = Vec::with_capacity((width * height * 4) as usize);
        for _ in 0..(width * height) {
            pixels.extend_from_slice(&rgba);
        }
        Self {
            width,
            height,
            pixels,
        }
    }

    pub fn from_rgba8(width: u32, height: u32, pixels: Vec<u8>) -> Option<Self> {
        if pixels.len() != (width as usize * height as usize * 4) {
            return None;
        }
        Some(Self {
            width,
            height,
            pixels,
        })
    }
}

/// Layer parameters (`D2D1_LAYER_PARAMETERS`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D2D1LayerParameters {
    pub content_bounds: D2D1RectF,
    pub opacity: f32,
}

impl D2D1LayerParameters {
    pub fn new(content_bounds: D2D1RectF, opacity: f32) -> Self {
        Self {
            content_bounds,
            opacity: opacity.clamp(0.0, 1.0),
        }
    }
}

/// Error returned by Direct2D state transitions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D2D1Error {
    NotDrawing,
    AlreadyDrawing,
    ClipStackEmpty,
    LayerStackEmpty,
    TransformStackEmpty,
}

struct ActiveLayer {
    params: D2D1LayerParameters,
    pixels: Vec<u8>,
}

/// Software-rasterized Direct2D render target (`ID2D1RenderTarget`).
pub struct D2D1RenderTarget {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    drawing: bool,
    transform: D2D1Matrix3x2F,
    transform_stack: Vec<D2D1Matrix3x2F>,
    clip_stack: Vec<D2D1RectF>,
    layer_stack: Vec<ActiveLayer>,
}

impl D2D1RenderTarget {
    pub fn new(width: u32, height: u32) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        Self {
            width: w,
            height: h,
            pixels: vec![0u8; (w as usize) * (h as usize) * 4],
            drawing: false,
            transform: D2D1Matrix3x2F::identity(),
            transform_stack: Vec::new(),
            clip_stack: Vec::new(),
            layer_stack: Vec::new(),
        }
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    pub fn pixel_rgba8(&self, x: u32, y: u32) -> [u8; 4] {
        if x >= self.width || y >= self.height {
            return [0, 0, 0, 0];
        }
        let idx = ((y * self.width + x) * 4) as usize;
        [
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ]
    }

    pub fn begin_draw(&mut self) -> Result<(), D2D1Error> {
        if self.drawing {
            return Err(D2D1Error::AlreadyDrawing);
        }
        self.drawing = true;
        Ok(())
    }

    pub fn end_draw(&mut self) -> Result<(), D2D1Error> {
        if !self.drawing {
            return Err(D2D1Error::NotDrawing);
        }
        // Flush any unpopped layers so callers always get a consistent framebuffer.
        while !self.layer_stack.is_empty() {
            let _ = self.pop_layer();
        }
        self.drawing = false;
        Ok(())
    }

    pub fn set_transform(&mut self, transform: D2D1Matrix3x2F) {
        self.transform = transform;
    }

    pub fn get_transform(&self) -> D2D1Matrix3x2F {
        self.transform
    }

    pub fn push_transform(&mut self, transform: D2D1Matrix3x2F) {
        self.transform_stack.push(self.transform);
        self.transform = transform;
    }

    pub fn pop_transform(&mut self) -> Result<(), D2D1Error> {
        let prev = self
            .transform_stack
            .pop()
            .ok_or(D2D1Error::TransformStackEmpty)?;
        self.transform = prev;
        Ok(())
    }

    pub fn push_axis_aligned_clip(&mut self, rect: D2D1RectF) {
        let p0 = self
            .transform
            .transform_point(D2D1Point2F::new(rect.left, rect.top));
        let p1 = self
            .transform
            .transform_point(D2D1Point2F::new(rect.right, rect.bottom));
        let transformed = D2D1RectF::new(
            p0.x.min(p1.x),
            p0.y.min(p1.y),
            p0.x.max(p1.x),
            p0.y.max(p1.y),
        );
        let current = self.effective_clip();
        self.clip_stack.push(current.intersect(transformed));
    }

    pub fn pop_axis_aligned_clip(&mut self) -> Result<(), D2D1Error> {
        self.clip_stack.pop().ok_or(D2D1Error::ClipStackEmpty)?;
        Ok(())
    }

    pub fn push_layer(&mut self, params: D2D1LayerParameters) {
        let buf = vec![0u8; (self.width as usize) * (self.height as usize) * 4];
        self.layer_stack.push(ActiveLayer {
            params,
            pixels: buf,
        });
    }

    pub fn pop_layer(&mut self) -> Result<(), D2D1Error> {
        let layer = self.layer_stack.pop().ok_or(D2D1Error::LayerStackEmpty)?;
        let opacity = layer.params.opacity.clamp(0.0, 1.0);
        let bounds = layer
            .params
            .content_bounds
            .intersect(self.effective_clip());

        let x0 = (bounds.left.floor().max(0.0) as u32).min(self.width);
        let y0 = (bounds.top.floor().max(0.0) as u32).min(self.height);
        let x1 = (bounds.right.ceil().max(0.0) as u32).min(self.width);
        let y1 = (bounds.bottom.ceil().max(0.0) as u32).min(self.height);

        let w = self.width as usize;
        let dst = self.active_pixels_mut();
        for y in y0..y1 {
            for x in x0..x1 {
                let idx = (y as usize * w + x as usize) * 4;
                let sa = (layer.pixels[idx + 3] as f32 / 255.0) * opacity;
                if sa <= 0.0 {
                    continue;
                }
                let src = D2D1ColorF::rgba(
                    layer.pixels[idx] as f32 / 255.0,
                    layer.pixels[idx + 1] as f32 / 255.0,
                    layer.pixels[idx + 2] as f32 / 255.0,
                    sa,
                );
                blend_pixel_slice(dst, idx, src);
            }
        }
        Ok(())
    }

    fn effective_clip(&self) -> D2D1RectF {
        let full = D2D1RectF::new(0.0, 0.0, self.width as f32, self.height as f32);
        self.clip_stack.last().copied().unwrap_or(full).intersect(full)
    }

    fn active_pixels_mut(&mut self) -> &mut [u8] {
        if let Some(top) = self.layer_stack.last_mut() {
            &mut top.pixels
        } else {
            &mut self.pixels
        }
    }

    fn blend_pixel(&mut self, x: i32, y: i32, color: D2D1ColorF) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let clip = self.effective_clip();
        let fx = x as f32 + 0.5;
        let fy = y as f32 + 0.5;
        if fx < clip.left || fx >= clip.right || fy < clip.top || fy >= clip.bottom {
            return;
        }
        let idx = (y as usize * self.width as usize + x as usize) * 4;
        let dst = self.active_pixels_mut();
        blend_pixel_slice(dst, idx, color);
    }

    /// Clears the active surface (or current clip region) to `color`.
    pub fn clear(&mut self, color: D2D1ColorF) {
        let rgba = color.to_rgba8();
        let clip = self.effective_clip();
        let x0 = (clip.left.floor().max(0.0) as u32).min(self.width);
        let y0 = (clip.top.floor().max(0.0) as u32).min(self.height);
        let x1 = (clip.right.ceil().max(0.0) as u32).min(self.width);
        let y1 = (clip.bottom.ceil().max(0.0) as u32).min(self.height);
        let w = self.width as usize;
        let dst = self.active_pixels_mut();
        for y in y0..y1 {
            for x in x0..x1 {
                let idx = (y as usize * w + x as usize) * 4;
                dst[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }

    /// Draws an anti-aliased line segment from `p0` to `p1`.
    pub fn draw_line(
        &mut self,
        p0: D2D1Point2F,
        p1: D2D1Point2F,
        brush: &D2D1Brush,
        stroke_width: f32,
    ) {
        let a = self.transform.transform_point(p0);
        let b = self.transform.transform_point(p1);
        let inv = self.transform.invert().unwrap_or_default();
        let half_w = (stroke_width.max(0.5)) * 0.5;

        let clip = self.effective_clip();
        let min_x = (a.x.min(b.x) - half_w - 1.0).max(clip.left).floor() as i32;
        let max_x = (a.x.max(b.x) + half_w + 1.0).min(clip.right).ceil() as i32;
        let min_y = (a.y.min(b.y) - half_w - 1.0).max(clip.top).floor() as i32;
        let max_y = (a.y.max(b.y) + half_w + 1.0).min(clip.bottom).ceil() as i32;

        let vx = b.x - a.x;
        let vy = b.y - a.y;
        let len_sq = vx * vx + vy * vy;

        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let px = x as f32 + 0.5;
                let py = y as f32 + 0.5;
                let t = if len_sq < 1e-6 {
                    0.0
                } else {
                    (((px - a.x) * vx + (py - a.y) * vy) / len_sq).clamp(0.0, 1.0)
                };
                let cx = a.x + vx * t;
                let cy = a.y + vy * t;
                let dist = (px - cx).hypot(py - cy);
                let cov = (half_w + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let local = inv.transform_point(D2D1Point2F::new(px, py));
                    let mut c = brush.sample(local.x, local.y);
                    c.a *= cov;
                    self.blend_pixel(x, y, c);
                }
            }
        }
    }

    /// Fills a rectangle (transformed by the current 3x2 matrix).
    pub fn fill_rectangle(&mut self, rect: D2D1RectF, brush: &D2D1Brush) {
        let mut geom = D2D1PathGeometry::new();
        geom.begin_figure(D2D1Point2F::new(rect.left, rect.top))
            .add_line(D2D1Point2F::new(rect.right, rect.top))
            .add_line(D2D1Point2F::new(rect.right, rect.bottom))
            .add_line(D2D1Point2F::new(rect.left, rect.bottom))
            .end_figure(true);
        self.fill_geometry(&geom, brush);
    }

    /// Strokes a rectangle outline.
    pub fn draw_rectangle(&mut self, rect: D2D1RectF, brush: &D2D1Brush, stroke_width: f32) {
        let tl = D2D1Point2F::new(rect.left, rect.top);
        let tr = D2D1Point2F::new(rect.right, rect.top);
        let br = D2D1Point2F::new(rect.right, rect.bottom);
        let bl = D2D1Point2F::new(rect.left, rect.bottom);
        self.draw_line(tl, tr, brush, stroke_width);
        self.draw_line(tr, br, brush, stroke_width);
        self.draw_line(br, bl, brush, stroke_width);
        self.draw_line(bl, tl, brush, stroke_width);
    }

    /// Fills a rounded rectangle using signed-distance evaluation in local space.
    pub fn fill_rounded_rectangle(&mut self, rrect: D2D1RoundedRect, brush: &D2D1Brush) {
        let inv = match self.transform.invert() {
            Some(m) => m,
            None => return,
        };
        let corners = [
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.left, rrect.rect.top)),
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.right, rrect.rect.top)),
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.right, rrect.rect.bottom)),
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.left, rrect.rect.bottom)),
        ];
        let clip = self.effective_clip();
        let min_x = corners.iter().map(|p| p.x).fold(f32::INFINITY, f32::min).max(clip.left).floor() as i32;
        let max_x = corners.iter().map(|p| p.x).fold(f32::NEG_INFINITY, f32::max).min(clip.right).ceil() as i32;
        let min_y = corners.iter().map(|p| p.y).fold(f32::INFINITY, f32::min).max(clip.top).floor() as i32;
        let max_y = corners.iter().map(|p| p.y).fold(f32::NEG_INFINITY, f32::max).min(clip.bottom).ceil() as i32;

        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, y as f32 + 0.5));
                let sdf = rounded_rect_sdf(local, rrect);
                let cov = (0.5 - sdf).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let mut c = brush.sample(local.x, local.y);
                    c.a *= cov;
                    self.blend_pixel(x, y, c);
                }
            }
        }
    }

    /// Strokes a rounded rectangle outline.
    pub fn draw_rounded_rectangle(
        &mut self,
        rrect: D2D1RoundedRect,
        brush: &D2D1Brush,
        stroke_width: f32,
    ) {
        let inv = match self.transform.invert() {
            Some(m) => m,
            None => return,
        };
        let half_w = stroke_width.max(0.5) * 0.5;
        let pad = half_w + 1.0;
        let corners = [
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.left - pad, rrect.rect.top - pad)),
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.right + pad, rrect.rect.top - pad)),
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.right + pad, rrect.rect.bottom + pad)),
            self.transform.transform_point(D2D1Point2F::new(rrect.rect.left - pad, rrect.rect.bottom + pad)),
        ];
        let clip = self.effective_clip();
        let min_x = corners.iter().map(|p| p.x).fold(f32::INFINITY, f32::min).max(clip.left).floor() as i32;
        let max_x = corners.iter().map(|p| p.x).fold(f32::NEG_INFINITY, f32::max).min(clip.right).ceil() as i32;
        let min_y = corners.iter().map(|p| p.y).fold(f32::INFINITY, f32::min).max(clip.top).floor() as i32;
        let max_y = corners.iter().map(|p| p.y).fold(f32::NEG_INFINITY, f32::max).min(clip.bottom).ceil() as i32;

        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, y as f32 + 0.5));
                let dist = rounded_rect_sdf(local, rrect).abs();
                let cov = (half_w + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let mut c = brush.sample(local.x, local.y);
                    c.a *= cov;
                    self.blend_pixel(x, y, c);
                }
            }
        }
    }

    /// Fills an ellipse.
    pub fn fill_ellipse(&mut self, ellipse: D2D1Ellipse, brush: &D2D1Brush) {
        let rx = ellipse.radius_x.abs();
        let ry = ellipse.radius_y.abs();
        if rx < 1e-4 || ry < 1e-4 {
            return;
        }
        let inv = match self.transform.invert() {
            Some(m) => m,
            None => return,
        };
        let corners = [
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x - rx - 1.0, ellipse.point.y - ry - 1.0)),
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x + rx + 1.0, ellipse.point.y - ry - 1.0)),
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x + rx + 1.0, ellipse.point.y + ry + 1.0)),
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x - rx - 1.0, ellipse.point.y + ry + 1.0)),
        ];
        let clip = self.effective_clip();
        let min_x = corners.iter().map(|p| p.x).fold(f32::INFINITY, f32::min).max(clip.left).floor() as i32;
        let max_x = corners.iter().map(|p| p.x).fold(f32::NEG_INFINITY, f32::max).min(clip.right).ceil() as i32;
        let min_y = corners.iter().map(|p| p.y).fold(f32::INFINITY, f32::min).max(clip.top).floor() as i32;
        let max_y = corners.iter().map(|p| p.y).fold(f32::NEG_INFINITY, f32::max).min(clip.bottom).ceil() as i32;

        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, y as f32 + 0.5));
                let nx = (local.x - ellipse.point.x) / rx;
                let ny = (local.y - ellipse.point.y) / ry;
                let d = nx.hypot(ny);
                // Approximate pixel distance near boundary.
                let px_dist = (d - 1.0) * rx.min(ry);
                let cov = (0.5 - px_dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let mut c = brush.sample(local.x, local.y);
                    c.a *= cov;
                    self.blend_pixel(x, y, c);
                }
            }
        }
    }

    /// Strokes an ellipse outline.
    pub fn draw_ellipse(&mut self, ellipse: D2D1Ellipse, brush: &D2D1Brush, stroke_width: f32) {
        let rx = ellipse.radius_x.abs();
        let ry = ellipse.radius_y.abs();
        if rx < 1e-4 || ry < 1e-4 {
            return;
        }
        let inv = match self.transform.invert() {
            Some(m) => m,
            None => return,
        };
        let half_w = stroke_width.max(0.5) * 0.5;
        let pad = half_w + 1.0;
        let corners = [
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x - rx - pad, ellipse.point.y - ry - pad)),
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x + rx + pad, ellipse.point.y - ry - pad)),
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x + rx + pad, ellipse.point.y + ry + pad)),
            self.transform.transform_point(D2D1Point2F::new(ellipse.point.x - rx - pad, ellipse.point.y + ry + pad)),
        ];
        let clip = self.effective_clip();
        let min_x = corners.iter().map(|p| p.x).fold(f32::INFINITY, f32::min).max(clip.left).floor() as i32;
        let max_x = corners.iter().map(|p| p.x).fold(f32::NEG_INFINITY, f32::max).min(clip.right).ceil() as i32;
        let min_y = corners.iter().map(|p| p.y).fold(f32::INFINITY, f32::min).max(clip.top).floor() as i32;
        let max_y = corners.iter().map(|p| p.y).fold(f32::NEG_INFINITY, f32::max).min(clip.bottom).ceil() as i32;

        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, y as f32 + 0.5));
                let nx = (local.x - ellipse.point.x) / rx;
                let ny = (local.y - ellipse.point.y) / ry;
                let dist = ((nx.hypot(ny) - 1.0) * rx.min(ry)).abs();
                let cov = (half_w + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let mut c = brush.sample(local.x, local.y);
                    c.a *= cov;
                    self.blend_pixel(x, y, c);
                }
            }
        }
    }

    /// Rasterizes a [`D2D1PathGeometry`] using scanline intersection with either
    /// `Alternate` (even-odd) or `Winding` (non-zero) fill rules.
    pub fn fill_geometry(&mut self, geometry: &D2D1PathGeometry, brush: &D2D1Brush) {
        let polygons = geometry.flatten(self.transform);
        if polygons.is_empty() {
            return;
        }
        let inv = self.transform.invert().unwrap_or_default();
        let clip = self.effective_clip();

        let mut min_y = f32::INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for poly in &polygons {
            for p in poly {
                min_y = min_y.min(p.y);
                max_y = max_y.max(p.y);
            }
        }
        let y0 = min_y.max(clip.top).floor() as i32;
        let y1 = max_y.min(clip.bottom).ceil() as i32;

        let mut crossings: Vec<(f32, i32)> = Vec::new();
        for y in y0..=y1 {
            let sy = y as f32 + 0.5;
            crossings.clear();
            for poly in &polygons {
                let n = poly.len();
                for i in 0..n {
                    let a = poly[i];
                    let b = poly[(i + 1) % n];
                    if (a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy) {
                        let t = (sy - a.y) / (b.y - a.y);
                        let ix = a.x + t * (b.x - a.x);
                        let dir = if b.y > a.y { 1 } else { -1 };
                        crossings.push((ix, dir));
                    }
                }
            }
            crossings.sort_by(|a, b| a.0.total_cmp(&b.0));

            match geometry.fill_mode {
                D2D1FillMode::Alternate => {
                    for pair in crossings.chunks_exact(2) {
                        let x0 = pair[0].0.max(clip.left).floor() as i32;
                        let x1 = pair[1].0.min(clip.right).ceil() as i32;
                        for x in x0..x1 {
                            let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, sy));
                            let c = brush.sample(local.x, local.y);
                            self.blend_pixel(x, y, c);
                        }
                    }
                }
                D2D1FillMode::Winding => {
                    let mut winding = 0i32;
                    for i in 0..crossings.len().saturating_sub(1) {
                        winding += crossings[i].1;
                        if winding != 0 {
                            let x0 = crossings[i].0.max(clip.left).floor() as i32;
                            let x1 = crossings[i + 1].0.min(clip.right).ceil() as i32;
                            for x in x0..x1 {
                                let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, sy));
                                let c = brush.sample(local.x, local.y);
                                self.blend_pixel(x, y, c);
                            }
                        }
                    }
                }
            }
        }
    }

    /// Draws a [`D2D1Bitmap`] into `dst_rect` with optional `src_rect` and `opacity`.
    pub fn draw_bitmap(
        &mut self,
        bitmap: &D2D1Bitmap,
        dst_rect: D2D1RectF,
        opacity: f32,
        src_rect: Option<D2D1RectF>,
    ) {
        if bitmap.width == 0 || bitmap.height == 0 || dst_rect.width() <= 0.0 || dst_rect.height() <= 0.0 {
            return;
        }
        let inv = match self.transform.invert() {
            Some(m) => m,
            None => return,
        };
        let src = src_rect.unwrap_or(D2D1RectF::new(
            0.0,
            0.0,
            bitmap.width as f32,
            bitmap.height as f32,
        ));
        let corners = [
            self.transform.transform_point(D2D1Point2F::new(dst_rect.left, dst_rect.top)),
            self.transform.transform_point(D2D1Point2F::new(dst_rect.right, dst_rect.top)),
            self.transform.transform_point(D2D1Point2F::new(dst_rect.right, dst_rect.bottom)),
            self.transform.transform_point(D2D1Point2F::new(dst_rect.left, dst_rect.bottom)),
        ];
        let clip = self.effective_clip();
        let min_x = corners.iter().map(|p| p.x).fold(f32::INFINITY, f32::min).max(clip.left).floor() as i32;
        let max_x = corners.iter().map(|p| p.x).fold(f32::NEG_INFINITY, f32::max).min(clip.right).ceil() as i32;
        let min_y = corners.iter().map(|p| p.y).fold(f32::INFINITY, f32::min).max(clip.top).floor() as i32;
        let max_y = corners.iter().map(|p| p.y).fold(f32::NEG_INFINITY, f32::max).min(clip.bottom).ceil() as i32;

        let op = opacity.clamp(0.0, 1.0);
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let local = inv.transform_point(D2D1Point2F::new(x as f32 + 0.5, y as f32 + 0.5));
                if local.x < dst_rect.left
                    || local.x >= dst_rect.right
                    || local.y < dst_rect.top
                    || local.y >= dst_rect.bottom
                {
                    continue;
                }
                let u = (local.x - dst_rect.left) / dst_rect.width();
                let v = (local.y - dst_rect.top) / dst_rect.height();
                let sx = ((src.left + u * src.width()).floor() as i32)
                    .clamp(0, bitmap.width as i32 - 1) as u32;
                let sy = ((src.top + v * src.height()).floor() as i32)
                    .clamp(0, bitmap.height as i32 - 1) as u32;
                let sidx = ((sy * bitmap.width + sx) * 4) as usize;
                let mut c = D2D1ColorF::from_rgba8([
                    bitmap.pixels[sidx],
                    bitmap.pixels[sidx + 1],
                    bitmap.pixels[sidx + 2],
                    bitmap.pixels[sidx + 3],
                ]);
                c.a *= op;
                self.blend_pixel(x, y, c);
            }
        }
    }

    /// Renders a DirectWrite [`DWriteTextLayout`] at `origin` using ClearType RGB
    /// subpixel blending, respecting inline colors, underline, and strikethrough.
    pub fn draw_text_layout(
        &mut self,
        origin: D2D1Point2F,
        layout: &mut DWriteTextLayout,
        default_brush: &D2D1Brush,
    ) {
        let lines = layout.lines().to_vec();
        let clip = self.effective_clip();

        for line in &lines {
            for glyph in &line.glyphs {
                let gx = origin.x + glyph.x;
                let gy = origin.y + line.top;
                let fg = match glyph.color {
                    Some(rgba) => D2D1ColorF::from_rgba8(rgba),
                    None => default_brush.sample(gx, gy),
                };

                if !glyph.ch.is_whitespace() {
                    let mask = dwrite::rasterize_cleartype_glyph(
                        glyph.ch,
                        glyph.font_size,
                        glyph.font_weight,
                        glyph.font_style,
                    );
                    let top_left = self.transform.transform_point(D2D1Point2F::new(gx, gy));
                    let bx = top_left.x.round() as i32;
                    let by = top_left.y.round() as i32;
                    let w = self.width as usize;

                    for my in 0..mask.height {
                        let dy = by + my as i32;
                        if dy < 0 || dy >= self.height as i32 {
                            continue;
                        }
                        if (dy as f32 + 0.5) < clip.top || (dy as f32 + 0.5) >= clip.bottom {
                            continue;
                        }
                        for mx in 0..mask.width {
                            let dx = bx + mx as i32;
                            if dx < 0 || dx >= self.width as i32 {
                                continue;
                            }
                            if (dx as f32 + 0.5) < clip.left || (dx as f32 + 0.5) >= clip.right {
                                continue;
                            }
                            let [cr, cg, cb] = mask.pixel_rgb(mx, my);
                            if cr == 0 && cg == 0 && cb == 0 {
                                continue;
                            }
                            let ar = (cr as f32 / 255.0) * fg.a;
                            let ag = (cg as f32 / 255.0) * fg.a;
                            let ab = (cb as f32 / 255.0) * fg.a;
                            let idx = (dy as usize * w + dx as usize) * 4;
                            let dst = self.active_pixels_mut();
                            let dr = dst[idx] as f32 / 255.0;
                            let dg = dst[idx + 1] as f32 / 255.0;
                            let db = dst[idx + 2] as f32 / 255.0;
                            let da = dst[idx + 3] as f32 / 255.0;

                            let out_r = fg.r * ar + dr * (1.0 - ar);
                            let out_g = fg.g * ag + dg * (1.0 - ag);
                            let out_b = fg.b * ab + db * (1.0 - ab);
                            let cov_max = ar.max(ag).max(ab);
                            let out_a = (cov_max + da * (1.0 - cov_max)).clamp(0.0, 1.0);

                            dst[idx] = (out_r.clamp(0.0, 1.0) * 255.0).round() as u8;
                            dst[idx + 1] = (out_g.clamp(0.0, 1.0) * 255.0).round() as u8;
                            dst[idx + 2] = (out_b.clamp(0.0, 1.0) * 255.0).round() as u8;
                            dst[idx + 3] = (out_a * 255.0).round() as u8;
                        }
                    }
                }

                if glyph.underline {
                    let uy = gy + line.baseline + 1.5;
                    self.draw_line(
                        D2D1Point2F::new(gx, uy),
                        D2D1Point2F::new(gx + glyph.advance, uy),
                        &D2D1Brush::solid(fg),
                        1.0,
                    );
                }
                if glyph.strikethrough {
                    let sy = gy + line.baseline * 0.62;
                    self.draw_line(
                        D2D1Point2F::new(gx, sy),
                        D2D1Point2F::new(gx + glyph.advance, sy),
                        &D2D1Brush::solid(fg),
                        1.0,
                    );
                }
            }
        }
    }
}

fn blend_pixel_slice(dst: &mut [u8], idx: usize, src: D2D1ColorF) {
    let sa = src.a.clamp(0.0, 1.0);
    if sa <= 0.0 {
        return;
    }
    let dr = dst[idx] as f32 / 255.0;
    let dg = dst[idx + 1] as f32 / 255.0;
    let db = dst[idx + 2] as f32 / 255.0;
    let da = dst[idx + 3] as f32 / 255.0;

    let out_a = sa + da * (1.0 - sa);
    if out_a <= 1e-6 {
        dst[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
        return;
    }
    let out_r = (src.r * sa + dr * da * (1.0 - sa)) / out_a;
    let out_g = (src.g * sa + dg * da * (1.0 - sa)) / out_a;
    let out_b = (src.b * sa + db * da * (1.0 - sa)) / out_a;

    dst[idx] = (out_r.clamp(0.0, 1.0) * 255.0).round() as u8;
    dst[idx + 1] = (out_g.clamp(0.0, 1.0) * 255.0).round() as u8;
    dst[idx + 2] = (out_b.clamp(0.0, 1.0) * 255.0).round() as u8;
    dst[idx + 3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
}

fn rounded_rect_sdf(p: D2D1Point2F, rrect: D2D1RoundedRect) -> f32 {
    let cx = (rrect.rect.left + rrect.rect.right) * 0.5;
    let cy = (rrect.rect.top + rrect.rect.bottom) * 0.5;
    let hx = (rrect.rect.width() * 0.5).max(0.0);
    let hy = (rrect.rect.height() * 0.5).max(0.0);
    let r = rrect.radius_x.min(rrect.radius_y).min(hx).min(hy).max(0.0);
    let qx = (p.x - cx).abs() - (hx - r);
    let qy = (p.y - cy).abs() - (hy - r);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::dwrite::{DWriteFactory, DWriteFontStyle, DWriteFontWeight};

    #[test]
    fn clear_clip_transform_and_layer_opacity() {
        let mut rt = D2D1RenderTarget::new(64, 64);
        rt.begin_draw().unwrap();
        rt.clear(D2D1ColorF::BLACK);

        // Clip to left half and draw a full-width red rect.
        rt.push_axis_aligned_clip(D2D1RectF::new(0.0, 0.0, 32.0, 64.0));
        rt.fill_rectangle(D2D1RectF::new(0.0, 0.0, 64.0, 64.0), &D2D1Brush::solid(D2D1ColorF::RED));
        rt.pop_axis_aligned_clip().unwrap();

        assert_eq!(rt.pixel_rgba8(10, 10), [255, 0, 0, 255]);
        assert_eq!(rt.pixel_rgba8(50, 10), [0, 0, 0, 255]);

        // Layer at 50% opacity with white fill over black right half.
        rt.push_layer(D2D1LayerParameters::new(
            D2D1RectF::new(32.0, 0.0, 64.0, 64.0),
            0.5,
        ));
        rt.fill_rectangle(
            D2D1RectF::new(32.0, 0.0, 64.0, 64.0),
            &D2D1Brush::solid(D2D1ColorF::WHITE),
        );
        rt.pop_layer().unwrap();
        rt.end_draw().unwrap();

        let p = rt.pixel_rgba8(48, 32);
        assert!((p[0] as i32 - 128).abs() <= 2, "expected ~50% gray, got {:?}", p);
    }

    #[test]
    fn gradients_rounded_rect_ellipse_and_path_geometry() {
        let mut rt = D2D1RenderTarget::new(100, 100);
        rt.begin_draw().unwrap();
        rt.clear(D2D1ColorF::BLACK);

        let grad = D2D1Brush::linear_gradient(
            D2D1Point2F::new(0.0, 0.0),
            D2D1Point2F::new(100.0, 0.0),
            vec![
                D2D1GradientStop { position: 0.0, color: D2D1ColorF::RED },
                D2D1GradientStop { position: 1.0, color: D2D1ColorF::BLUE },
            ],
        );
        rt.fill_rounded_rectangle(
            D2D1RoundedRect {
                rect: D2D1RectF::new(0.0, 0.0, 100.0, 40.0),
                radius_x: 8.0,
                radius_y: 8.0,
            },
            &grad,
        );
        let left_px = rt.pixel_rgba8(10, 20);
        let right_px = rt.pixel_rgba8(90, 20);
        assert!(left_px[0] > 200 && left_px[2] < 60);
        assert!(right_px[2] > 200 && right_px[0] < 60);

        // Filled green triangle via PathGeometry
        let mut tri = D2D1PathGeometry::new();
        tri.set_fill_mode(D2D1FillMode::Winding)
            .begin_figure(D2D1Point2F::new(50.0, 50.0))
            .add_line(D2D1Point2F::new(90.0, 95.0))
            .add_line(D2D1Point2F::new(10.0, 95.0))
            .end_figure(true);
        rt.fill_geometry(&tri, &D2D1Brush::solid(D2D1ColorF::GREEN));
        assert_eq!(rt.pixel_rgba8(50, 80), [0, 255, 0, 255]);

        // Ellipse
        rt.fill_ellipse(
            D2D1Ellipse {
                point: D2D1Point2F::new(20.0, 60.0),
                radius_x: 10.0,
                radius_y: 10.0,
            },
            &D2D1Brush::solid(D2D1ColorF::WHITE),
        );
        assert_eq!(rt.pixel_rgba8(20, 60), [255, 255, 255, 255]);

        rt.end_draw().unwrap();
    }

    #[test]
    fn draw_text_layout_renders_cleartype_pixels() {
        let factory = DWriteFactory::new();
        let fmt = factory.create_text_format(
            "Segoe UI",
            DWriteFontWeight::REGULAR,
            DWriteFontStyle::Normal,
            18.0,
            "en-US",
        );
        let mut layout = factory.create_text_layout("HELLO", fmt, 120.0, 40.0);

        let mut rt = D2D1RenderTarget::new(128, 48);
        rt.begin_draw().unwrap();
        rt.clear(D2D1ColorF::BLACK);
        rt.draw_text_layout(
            D2D1Point2F::new(4.0, 4.0),
            &mut layout,
            &D2D1Brush::solid(D2D1ColorF::WHITE),
        );
        rt.end_draw().unwrap();

        let lit_pixels = rt
            .pixels()
            .chunks_exact(4)
            .filter(|px| px[0] > 0 || px[1] > 0 || px[2] > 0)
            .count();
        assert!(lit_pixels > 40, "expected ClearType text to light >40 pixels, got {}", lit_pixels);
    }
}
