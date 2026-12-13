//! Direct2D 1.1 anti-aliased 2D software rasterizer.
//!
//! Provides SDF-based anti-aliased rounded rectangles, linear and radial gradients,
//! drop shadows, cubic Bezier path stroking and filling, hierarchical clip layers,
//! and Windows 11 Mica/Acrylic blur-tint compositing.

use super::alloc::vec;
use super::alloc::vec::Vec;

use super::{
    RenderTarget, ScissorRect, Vec2, Vec4, ceil_f32, clamp01, exp_f32, floor_f32, lerp_f32,
    pack_rgba, rgba_to_vec4, sqrt_f32, unpack_rgba, vec4_to_rgba,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GradientStop {
    pub offset: f32,
    pub color: Vec4,
}

#[derive(Debug, Clone)]
pub enum Brush {
    Solid(Vec4),
    LinearGradient {
        start: Vec2,
        end: Vec2,
        stops: Vec<GradientStop>,
    },
    RadialGradient {
        center: Vec2,
        radius_x: f32,
        radius_y: f32,
        stops: Vec<GradientStop>,
    },
}

impl Brush {
    fn sample_stops(stops: &[GradientStop], t: f32) -> Vec4 {
        if stops.is_empty() {
            return Vec4::ZERO;
        }
        let t = clamp01(t);
        if t <= stops[0].offset || stops.len() == 1 {
            return stops[0].color;
        }
        for i in 0..(stops.len() - 1) {
            let a = stops[i];
            let b = stops[i + 1];
            if t <= b.offset {
                let span = (b.offset - a.offset).max(1e-6);
                let local_t = clamp01((t - a.offset) / span);
                return a.color.lerp(b.color, local_t);
            }
        }
        stops[stops.len() - 1].color
    }

    pub fn sample(&self, p: Vec2) -> Vec4 {
        match self {
            Brush::Solid(c) => *c,
            Brush::LinearGradient { start, end, stops } => {
                let dir = end.sub(*start);
                let len_sq = dir.length_sq();
                let t = if len_sq > 1e-6 {
                    p.sub(*start).dot(dir) / len_sq
                } else {
                    0.0
                };
                Self::sample_stops(stops, t)
            }
            Brush::RadialGradient { center, radius_x, radius_y, stops } => {
                let dx = (p.x - center.x) / radius_x.abs().max(1e-6);
                let dy = (p.y - center.y) / radius_y.abs().max(1e-6);
                let t = sqrt_f32(dx * dx + dy * dy);
                Self::sample_stops(stops, t)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ClipLayer {
    Rect { x: f32, y: f32, w: f32, h: f32 },
    RoundedRect { x: f32, y: f32, w: f32, h: f32, rx: f32, ry: f32 },
}

impl ClipLayer {
    #[inline]
    fn coverage(&self, px: f32, py: f32) -> f32 {
        match *self {
            ClipLayer::Rect { x, y, w, h } => {
                let d = sdf_rounded_rect(px, py, x, y, w, h, 0.0, 0.0);
                clamp01(0.5 - d)
            }
            ClipLayer::RoundedRect { x, y, w, h, rx, ry } => {
                let d = sdf_rounded_rect(px, py, x, y, w, h, rx, ry);
                clamp01(0.5 - d)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PathCmd {
    MoveTo(Vec2),
    LineTo(Vec2),
    CubicTo { c1: Vec2, c2: Vec2, to: Vec2 },
    Close,
}

#[derive(Debug, Clone, Default)]
pub struct Path2D {
    pub commands: Vec<PathCmd>,
}

impl Path2D {
    pub fn new() -> Self {
        Self { commands: Vec::new() }
    }

    pub fn move_to(&mut self, x: f32, y: f32) {
        self.commands.push(PathCmd::MoveTo(Vec2::new(x, y)));
    }

    pub fn line_to(&mut self, x: f32, y: f32) {
        self.commands.push(PathCmd::LineTo(Vec2::new(x, y)));
    }

    pub fn cubic_to(&mut self, c1x: f32, c1y: f32, c2x: f32, c2y: f32, x: f32, y: f32) {
        self.commands.push(PathCmd::CubicTo {
            c1: Vec2::new(c1x, c1y),
            c2: Vec2::new(c2x, c2y),
            to: Vec2::new(x, y),
        });
    }

    pub fn close(&mut self) {
        self.commands.push(PathCmd::Close);
    }

    /// Flattens the path into a list of polylines, subdividing cubic Beziers.
    pub fn flatten(&self, cubic_steps: usize) -> Vec<Vec<Vec2>> {
        let steps = cubic_steps.max(4);
        let mut contours: Vec<Vec<Vec2>> = Vec::new();
        let mut current: Vec<Vec2> = Vec::new();
        let mut cursor = Vec2::new(0.0, 0.0);
        let mut start = Vec2::new(0.0, 0.0);

        for &cmd in &self.commands {
            match cmd {
                PathCmd::MoveTo(p) => {
                    if current.len() >= 2 {
                        contours.push(current);
                    }
                    current = vec![p];
                    cursor = p;
                    start = p;
                }
                PathCmd::LineTo(p) => {
                    if current.is_empty() {
                        current.push(cursor);
                        start = cursor;
                    }
                    current.push(p);
                    cursor = p;
                }
                PathCmd::CubicTo { c1, c2, to } => {
                    if current.is_empty() {
                        current.push(cursor);
                        start = cursor;
                    }
                    let p0 = cursor;
                    for s in 1..=steps {
                        let t = (s as f32) / (steps as f32);
                        let u = 1.0 - t;
                        let u2 = u * u;
                        let t2 = t * t;
                        let x = u2 * u * p0.x
                            + 3.0 * u2 * t * c1.x
                            + 3.0 * u * t2 * c2.x
                            + t2 * t * to.x;
                        let y = u2 * u * p0.y
                            + 3.0 * u2 * t * c1.y
                            + 3.0 * u * t2 * c2.y
                            + t2 * t * to.y;
                        current.push(Vec2::new(x, y));
                    }
                    cursor = to;
                }
                PathCmd::Close => {
                    if !current.is_empty() {
                        current.push(start);
                        cursor = start;
                        if current.len() >= 2 {
                            contours.push(current);
                        }
                        current = Vec::new();
                    }
                }
            }
        }
        if current.len() >= 2 {
            contours.push(current);
        }
        contours
    }
}

/// Signed distance to an axis-aligned rounded rectangle (negative inside, positive outside).
#[inline]
pub fn sdf_rounded_rect(px: f32, py: f32, x: f32, y: f32, w: f32, h: f32, rx: f32, ry: f32) -> f32 {
    let hw = (w * 0.5).max(0.0);
    let hh = (h * 0.5).max(0.0);
    let cx = x + hw;
    let cy = y + hh;
    let r = rx.min(ry).max(0.0).min(hw).min(hh);
    let qx = (px - cx).abs() - (hw - r);
    let qy = (py - cy).abs() - (hh - r);
    let out_dist = sqrt_f32(qx.max(0.0) * qx.max(0.0) + qy.max(0.0) * qy.max(0.0));
    let in_dist = qx.max(qy).min(0.0);
    out_dist + in_dist - r
}

/// Shortest Euclidean distance from point `p` to line segment `a -> b`.
#[inline]
fn dist_point_segment(p: Vec2, a: Vec2, b: Vec2) -> f32 {
    let ab = b.sub(a);
    let len_sq = ab.length_sq();
    if len_sq <= 1e-7 {
        return p.sub(a).length();
    }
    let t = clamp01(p.sub(a).dot(ab) / len_sq);
    let proj = a.add(ab.scale(t));
    p.sub(proj).length()
}

#[derive(Debug, Clone, Default)]
pub struct D2DRenderContext {
    pub clip_stack: Vec<ClipLayer>,
}

impl D2DRenderContext {
    pub fn new() -> Self {
        Self { clip_stack: Vec::new() }
    }

    pub fn push_clip_rect(&mut self, x: f32, y: f32, w: f32, h: f32) {
        self.clip_stack.push(ClipLayer::Rect { x, y, w, h });
    }

    pub fn push_clip_rounded_rect(&mut self, x: f32, y: f32, w: f32, h: f32, rx: f32, ry: f32) {
        self.clip_stack.push(ClipLayer::RoundedRect { x, y, w, h, rx, ry });
    }

    pub fn pop_clip(&mut self) {
        self.clip_stack.pop();
    }

    #[inline]
    fn clip_coverage(&self, px: f32, py: f32) -> f32 {
        let mut cov = 1.0f32;
        for layer in &self.clip_stack {
            cov *= layer.coverage(px, py);
            if cov <= 0.0 {
                return 0.0;
            }
        }
        cov
    }

    #[inline]
    fn composite_pixel(&self, rt: &mut RenderTarget, x: u32, y: u32, color: Vec4, coverage: f32) {
        let total_cov = coverage * self.clip_coverage((x as f32) + 0.5, (y as f32) + 0.5);
        if total_cov <= 0.0 {
            return;
        }
        let src = Vec4::new(color.x, color.y, color.z, clamp01(color.w * total_cov));
        rt.blend_pixel_over(x, y, src);
    }

    pub fn fill_rect(&self, rt: &mut RenderTarget, x: f32, y: f32, w: f32, h: f32, brush: &Brush) {
        self.fill_rounded_rect(rt, x, y, w, h, 0.0, 0.0, brush);
    }

    pub fn fill_rounded_rect(
        &self,
        rt: &mut RenderTarget,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        rx: f32,
        ry: f32,
        brush: &Brush,
    ) {
        let (cmin_x, cmin_y, cmax_x, cmax_y) = rt.clip_bounds();
        let min_x = (floor_f32(x - 1.0) as i32).max(cmin_x);
        let min_y = (floor_f32(y - 1.0) as i32).max(cmin_y);
        let max_x = (ceil_f32(x + w + 1.0) as i32).min(cmax_x);
        let max_y = (ceil_f32(y + h + 1.0) as i32).min(cmax_y);

        for py in min_y..max_y {
            let fy = (py as f32) + 0.5;
            for px in min_x..max_x {
                let fx = (px as f32) + 0.5;
                let d = sdf_rounded_rect(fx, fy, x, y, w, h, rx, ry);
                let cov = clamp01(0.5 - d);
                if cov > 0.0 {
                    let col = brush.sample(Vec2::new(fx, fy));
                    self.composite_pixel(rt, px as u32, py as u32, col, cov);
                }
            }
        }
    }

    pub fn draw_rounded_rect(
        &self,
        rt: &mut RenderTarget,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        rx: f32,
        ry: f32,
        stroke_width: f32,
        brush: &Brush,
    ) {
        let half_sw = (stroke_width * 0.5).max(0.5);
        let pad = half_sw + 1.5;
        let (cmin_x, cmin_y, cmax_x, cmax_y) = rt.clip_bounds();
        let min_x = (floor_f32(x - pad) as i32).max(cmin_x);
        let min_y = (floor_f32(y - pad) as i32).max(cmin_y);
        let max_x = (ceil_f32(x + w + pad) as i32).min(cmax_x);
        let max_y = (ceil_f32(y + h + pad) as i32).min(cmax_y);

        for py in min_y..max_y {
            let fy = (py as f32) + 0.5;
            for px in min_x..max_x {
                let fx = (px as f32) + 0.5;
                let d = sdf_rounded_rect(fx, fy, x, y, w, h, rx, ry).abs() - half_sw;
                let cov = clamp01(0.5 - d);
                if cov > 0.0 {
                    let col = brush.sample(Vec2::new(fx, fy));
                    self.composite_pixel(rt, px as u32, py as u32, col, cov);
                }
            }
        }
    }

    /// Renders a soft Gaussian-falloff drop shadow for a rounded rectangle.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_drop_shadow(
        &self,
        rt: &mut RenderTarget,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        offset_x: f32,
        offset_y: f32,
        blur_radius: f32,
        color: Vec4,
    ) {
        let sx = x + offset_x;
        let sy = y + offset_y;
        let sigma = (blur_radius * 0.5).max(0.5);
        let pad = blur_radius * 2.0 + 2.0;

        let (cmin_x, cmin_y, cmax_x, cmax_y) = rt.clip_bounds();
        let min_x = (floor_f32(sx - pad) as i32).max(cmin_x);
        let min_y = (floor_f32(sy - pad) as i32).max(cmin_y);
        let max_x = (ceil_f32(sx + w + pad) as i32).min(cmax_x);
        let max_y = (ceil_f32(sy + h + pad) as i32).min(cmax_y);

        let inv_2sig2 = 1.0 / (2.0 * sigma * sigma);

        for py in min_y..max_y {
            let fy = (py as f32) + 0.5;
            for px in min_x..max_x {
                let fx = (px as f32) + 0.5;
                let d = sdf_rounded_rect(fx, fy, sx, sy, w, h, radius, radius);
                let falloff = if d <= 0.0 {
                    1.0
                } else {
                    exp_f32(-d * d * inv_2sig2)
                };
                if falloff > 0.002 {
                    self.composite_pixel(rt, px as u32, py as u32, color, falloff);
                }
            }
        }
    }

    /// Strokes a `Path2D` (including cubic Beziers) with anti-aliased SDF capsules.
    pub fn stroke_path(
        &self,
        rt: &mut RenderTarget,
        path: &Path2D,
        stroke_width: f32,
        brush: &Brush,
    ) {
        let contours = path.flatten(24);
        if contours.is_empty() {
            return;
        }
        let half_w = (stroke_width * 0.5).max(0.5);
        let pad = half_w + 1.5;

        let mut min_fx = f32::MAX;
        let mut min_fy = f32::MAX;
        let mut max_fx = f32::MIN;
        let mut max_fy = f32::MIN;
        for poly in &contours {
            for p in poly {
                min_fx = min_fx.min(p.x);
                min_fy = min_fy.min(p.y);
                max_fx = max_fx.max(p.x);
                max_fy = max_fy.max(p.y);
            }
        }
        if min_fx > max_fx {
            return;
        }

        let (cmin_x, cmin_y, cmax_x, cmax_y) = rt.clip_bounds();
        let min_x = (floor_f32(min_fx - pad) as i32).max(cmin_x);
        let min_y = (floor_f32(min_fy - pad) as i32).max(cmin_y);
        let max_x = (ceil_f32(max_fx + pad) as i32).min(cmax_x);
        let max_y = (ceil_f32(max_fy + pad) as i32).min(cmax_y);

        for py in min_y..max_y {
            let fy = (py as f32) + 0.5;
            for px in min_x..max_x {
                let fx = (px as f32) + 0.5;
                let p = Vec2::new(fx, fy);
                let mut best_d = f32::MAX;
                for poly in &contours {
                    for seg in poly.windows(2) {
                        let d = dist_point_segment(p, seg[0], seg[1]);
                        if d < best_d {
                            best_d = d;
                        }
                    }
                }
                let cov = clamp01(0.5 - (best_d - half_w));
                if cov > 0.0 {
                    let col = brush.sample(p);
                    self.composite_pixel(rt, px as u32, py as u32, col, cov);
                }
            }
        }
    }

    /// Fills a closed `Path2D` using 4x vertical supersampling and the even-odd rule.
    pub fn fill_path(&self, rt: &mut RenderTarget, path: &Path2D, brush: &Brush) {
        let contours = path.flatten(24);
        if contours.is_empty() {
            return;
        }
        let mut min_fy = f32::MAX;
        let mut max_fy = f32::MIN;
        for poly in &contours {
            for p in poly {
                min_fy = min_fy.min(p.y);
                max_fy = max_fy.max(p.y);
            }
        }
        if min_fy >= max_fy {
            return;
        }

        let (cmin_x, cmin_y, cmax_x, cmax_y) = rt.clip_bounds();
        let min_y = (floor_f32(min_fy) as i32).max(cmin_y);
        let max_y = (ceil_f32(max_fy) as i32).min(cmax_y);
        let row_w = (cmax_x - cmin_x).max(0) as usize;
        let mut cov_row = vec![0.0f32; row_w];
        let mut crossings: Vec<f32> = Vec::new();

        const SUB_SAMPLES: usize = 4;
        let sub_weight = 1.0 / (SUB_SAMPLES as f32);

        for py in min_y..max_y {
            cov_row.fill(0.0);
            for s in 0..SUB_SAMPLES {
                let sy = (py as f32) + ((s as f32) + 0.5) * sub_weight;
                crossings.clear();
                for poly in &contours {
                    for seg in poly.windows(2) {
                        let a = seg[0];
                        let b = seg[1];
                        if (a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy) {
                            let t = (sy - a.y) / (b.y - a.y);
                            crossings.push(a.x + t * (b.x - a.x));
                        }
                    }
                }
                crossings.sort_by(|a, b| a.total_cmp(b));
                let mut i = 0;
                while i + 1 < crossings.len() {
                    let x0 = (floor_f32(crossings[i]) as i32).max(cmin_x);
                    let x1 = (ceil_f32(crossings[i + 1]) as i32).min(cmax_x);
                    for px in x0..x1 {
                        let lo = (px as f32).max(crossings[i]);
                        let hi = ((px + 1) as f32).min(crossings[i + 1]);
                        let frac = clamp01(hi - lo);
                        cov_row[(px - cmin_x) as usize] += frac * sub_weight;
                    }
                    i += 2;
                }
            }

            let fy = (py as f32) + 0.5;
            for (idx, &cov) in cov_row.iter().enumerate() {
                if cov > 0.001 {
                    let px = (cmin_x + idx as i32) as u32;
                    let col = brush.sample(Vec2::new((px as f32) + 0.5, fy));
                    self.composite_pixel(rt, px, py as u32, col, clamp01(cov));
                }
            }
        }
    }

    /// Windows 11 Mica / Acrylic blur-tint compositing over a rectangular framebuffer region.
    ///
    /// Performs a two-pass separable box blur on the underlying pixels, applies a luminosity
    /// lift toward the tint color, and composites the tint color with `tint_opacity`.
    pub fn apply_mica_acrylic(
        &self,
        rt: &mut RenderTarget,
        rect: ScissorRect,
        tint_color: Vec4,
        tint_opacity: f32,
        blur_radius: u32,
        luminosity_opacity: f32,
    ) {
        let (cmin_x, cmin_y, cmax_x, cmax_y) = rt.clip_bounds();
        let x0 = rect.x.max(cmin_x);
        let y0 = rect.y.max(cmin_y);
        let x1 = rect.x.saturating_add(rect.width as i32).min(cmax_x);
        let y1 = rect.y.saturating_add(rect.height as i32).min(cmax_y);
        if x0 >= x1 || y0 >= y1 {
            return;
        }

        let rw = (x1 - x0) as usize;
        let rh = (y1 - y0) as usize;
        let r = (blur_radius as i32).clamp(1, 16);

        let mut src_buf = vec![Vec4::ZERO; rw * rh];
        for ly in 0..rh {
            for lx in 0..rw {
                let px = rt.get_pixel((x0 + lx as i32) as u32, (y0 + ly as i32) as u32);
                src_buf[ly * rw + lx] = rgba_to_vec4(px);
            }
        }

        // Horizontal blur pass
        let mut horiz = vec![Vec4::ZERO; rw * rh];
        for ly in 0..rh {
            for lx in 0..rw {
                let mut acc = Vec4::ZERO;
                let mut count = 0.0f32;
                for dx in -r..=r {
                    let sx = (lx as i32 + dx).clamp(0, rw as i32 - 1) as usize;
                    acc = acc.add(src_buf[ly * rw + sx]);
                    count += 1.0;
                }
                horiz[ly * rw + lx] = acc.scale(1.0 / count);
            }
        }

        // Vertical blur pass + luminosity blend + tint overlay
        let tint_a = clamp01(tint_opacity);
        let lum_a = clamp01(luminosity_opacity);
        let tint_lum = 0.2126 * tint_color.x + 0.7152 * tint_color.y + 0.0722 * tint_color.z;
        let stride = rt.width as usize;

        for ly in 0..rh {
            let py = (y0 + ly as i32) as u32;
            let row = (py as usize) * stride;
            for lx in 0..rw {
                let mut acc = Vec4::ZERO;
                let mut count = 0.0f32;
                for dy in -r..=r {
                    let sy = (ly as i32 + dy).clamp(0, rh as i32 - 1) as usize;
                    acc = acc.add(horiz[sy * rw + lx]);
                    count += 1.0;
                }
                let blurred = acc.scale(1.0 / count);
                let px = (x0 + lx as i32) as u32;
                let clip_cov = self.clip_coverage((px as f32) + 0.5, (py as f32) + 0.5);
                if clip_cov <= 0.0 {
                    continue;
                }

                // Luminosity blend toward tint luminance, then alpha-blend tint color
                let lum_r = lerp_f32(blurred.x, tint_lum, lum_a);
                let lum_g = lerp_f32(blurred.y, tint_lum, lum_a);
                let lum_b = lerp_f32(blurred.z, tint_lum, lum_a);

                let out_r = lerp_f32(lum_r, tint_color.x, tint_a);
                let out_g = lerp_f32(lum_g, tint_color.y, tint_a);
                let out_b = lerp_f32(lum_b, tint_color.z, tint_a);

                let idx = row + (px as usize);
                if clip_cov >= 1.0 {
                    rt.color[idx] = pack_rgba(vec4_to_rgba(Vec4::new(out_r, out_g, out_b, 1.0)));
                } else {
                    let orig = rgba_to_vec4(unpack_rgba(rt.color[idx]));
                    let blended = orig.lerp(Vec4::new(out_r, out_g, out_b, 1.0), clip_cov);
                    rt.color[idx] = pack_rgba(vec4_to_rgba(blended));
                }
            }
        }
    }
}
