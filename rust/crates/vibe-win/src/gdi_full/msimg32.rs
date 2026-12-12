//! Full zero-dependency Rust implementation of `msimg32.dll`.
//!
//! Provides `AlphaBlend` (`AC_SRC_OVER` with per-pixel premultiplied `AC_SRC_ALPHA`
//! and constant `SourceConstantAlpha`, plus stretching), `TransparentBlt`
//! (chroma-key transparency with stretching), and `GradientFill`
//! (`GRADIENT_FILL_RECT_H`, `GRADIENT_FILL_RECT_V`, and barycentric
//! `GRADIENT_FILL_TRIANGLE` using 16-bit `TRIVERTEX` colors).

use super::{Argb, ColorRef, Rect, Surface};

/// Source-over blend operation (`AC_SRC_OVER`).
pub const AC_SRC_OVER: u8 = 0x00;

/// Source bitmap has an alpha channel with premultiplied RGB (`AC_SRC_ALPHA`).
pub const AC_SRC_ALPHA: u8 = 0x01;

/// Win32 `BLENDFUNCTION`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BlendFunction {
    pub blend_op: u8,
    pub blend_flags: u8,
    pub source_constant_alpha: u8,
    pub alpha_format: u8,
}

impl BlendFunction {
    pub const fn constant_alpha(alpha: u8) -> Self {
        Self {
            blend_op: AC_SRC_OVER,
            blend_flags: 0,
            source_constant_alpha: alpha,
            alpha_format: 0,
        }
    }

    pub const fn per_pixel_alpha(constant_alpha: u8) -> Self {
        Self {
            blend_op: AC_SRC_OVER,
            blend_flags: 0,
            source_constant_alpha: constant_alpha,
            alpha_format: AC_SRC_ALPHA,
        }
    }
}

/// Win32 `TRIVERTEX` with 16-bit color channels (`0x0000` to `0xFF00`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TriVertex {
    pub x: i32,
    pub y: i32,
    pub red: u16,
    pub green: u16,
    pub blue: u16,
    pub alpha: u16,
}

impl TriVertex {
    pub const fn new(x: i32, y: i32, red: u16, green: u16, blue: u16, alpha: u16) -> Self {
        Self {
            x,
            y,
            red,
            green,
            blue,
            alpha,
        }
    }

    /// Creates a `TriVertex` from 8-bit RGBA components (shifted into the high byte).
    pub const fn from_rgba(x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) -> Self {
        Self {
            x,
            y,
            red: (r as u16) << 8,
            green: (g as u16) << 8,
            blue: (b as u16) << 8,
            alpha: (a as u16) << 8,
        }
    }
}

/// Win32 `GRADIENT_RECT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GradientRect {
    pub upper_left: u32,
    pub lower_right: u32,
}

/// Win32 `GRADIENT_TRIANGLE`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GradientTriangle {
    pub vertex1: u32,
    pub vertex2: u32,
    pub vertex3: u32,
}

/// Gradient fill mode constants (`GRADIENT_FILL_*`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum GradientFillMode {
    RectH = 0,
    RectV = 1,
    Triangle = 2,
}

/// Unified mesh argument for [`gradient_fill`].
#[derive(Clone, Copy, Debug)]
pub enum GradientMesh<'a> {
    RectH(&'a [GradientRect]),
    RectV(&'a [GradientRect]),
    Triangle(&'a [GradientTriangle]),
}

/// Implements Win32 `AlphaBlend` (`msimg32.dll`).
///
/// Supports `AC_SRC_OVER`, optional per-pixel premultiplied `AC_SRC_ALPHA`,
/// `source_constant_alpha`, and arbitrary source-to-destination stretching.
pub fn alpha_blend(
    dst: &mut Surface,
    dst_rect: Rect,
    src: &Surface,
    src_rect: Rect,
    blend: BlendFunction,
) -> bool {
    if blend.blend_op != AC_SRC_OVER || blend.blend_flags != 0 {
        return false;
    }
    let dw = dst_rect.width();
    let dh = dst_rect.height();
    let sw = src_rect.width();
    let sh = src_rect.height();
    if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
        return false;
    }
    // Source rectangle must lie within the source surface per Win32 spec.
    if src_rect.left < 0
        || src_rect.top < 0
        || src_rect.right > src.width as i32
        || src_rect.bottom > src.height as i32
    {
        return false;
    }

    let sca = blend.source_constant_alpha as u32;
    let use_src_alpha = (blend.alpha_format & AC_SRC_ALPHA) != 0;

    let clip_x0 = dst_rect.left.max(0);
    let clip_y0 = dst_rect.top.max(0);
    let clip_x1 = dst_rect.right.min(dst.width as i32);
    let clip_y1 = dst_rect.bottom.min(dst.height as i32);
    if clip_x0 >= clip_x1 || clip_y0 >= clip_y1 {
        return true;
    }

    for dy in clip_y0..clip_y1 {
        let sy = src_rect.top + ((dy - dst_rect.top) as i64 * sh as i64 / dh as i64) as i32;
        let src_row = sy as usize * src.width as usize;
        let dst_row = dy as usize * dst.width as usize;

        for dx in clip_x0..clip_x1 {
            let sx = src_rect.left + ((dx - dst_rect.left) as i64 * sw as i64 / dw as i64) as i32;
            let sp = Argb(src.pixels[src_row + sx as usize]);
            let dp = Argb(dst.pixels[dst_row + dx as usize]);

            let out = if use_src_alpha {
                // Premultiplied per-pixel alpha scaled by SourceConstantAlpha.
                let sa = (sp.a() as u32 * sca + 127) / 255;
                let sr = (sp.r() as u32 * sca + 127) / 255;
                let sg = (sp.g() as u32 * sca + 127) / 255;
                let sb = (sp.b() as u32 * sca + 127) / 255;
                let inv = 255 - sa;

                let oa = (sa + (dp.a() as u32 * inv + 127) / 255).min(255) as u8;
                let or = (sr + (dp.r() as u32 * inv + 127) / 255).min(255) as u8;
                let og = (sg + (dp.g() as u32 * inv + 127) / 255).min(255) as u8;
                let ob = (sb + (dp.b() as u32 * inv + 127) / 255).min(255) as u8;
                Argb::new(oa, or, og, ob)
            } else {
                // Straight constant alpha blend.
                let inv = 255 - sca;
                let or = ((sp.r() as u32 * sca + dp.r() as u32 * inv + 127) / 255).min(255) as u8;
                let og = ((sp.g() as u32 * sca + dp.g() as u32 * inv + 127) / 255).min(255) as u8;
                let ob = ((sp.b() as u32 * sca + dp.b() as u32 * inv + 127) / 255).min(255) as u8;
                let oa = ((sca + (dp.a() as u32 * inv + 127) / 255).min(255)) as u8;
                Argb::new(oa, or, og, ob)
            };

            dst.pixels[dst_row + dx as usize] = out.0;
        }
    }

    true
}

/// Implements Win32 `TransparentBlt` (`msimg32.dll`).
///
/// Copies pixels from `src_rect` to `dst_rect` with stretching, skipping any
/// source pixel whose RGB matches `transparent_color`.
pub fn transparent_blt(
    dst: &mut Surface,
    dst_rect: Rect,
    src: &Surface,
    src_rect: Rect,
    transparent_color: ColorRef,
) -> bool {
    let dw = dst_rect.width();
    let dh = dst_rect.height();
    let sw = src_rect.width();
    let sh = src_rect.height();
    if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
        return false;
    }
    if src_rect.left < 0
        || src_rect.top < 0
        || src_rect.right > src.width as i32
        || src_rect.bottom > src.height as i32
    {
        return false;
    }

    let key_r = transparent_color.r();
    let key_g = transparent_color.g();
    let key_b = transparent_color.b();

    let clip_x0 = dst_rect.left.max(0);
    let clip_y0 = dst_rect.top.max(0);
    let clip_x1 = dst_rect.right.min(dst.width as i32);
    let clip_y1 = dst_rect.bottom.min(dst.height as i32);
    if clip_x0 >= clip_x1 || clip_y0 >= clip_y1 {
        return true;
    }

    for dy in clip_y0..clip_y1 {
        let sy = src_rect.top + ((dy - dst_rect.top) as i64 * sh as i64 / dh as i64) as i32;
        let src_row = sy as usize * src.width as usize;
        let dst_row = dy as usize * dst.width as usize;

        for dx in clip_x0..clip_x1 {
            let sx = src_rect.left + ((dx - dst_rect.left) as i64 * sw as i64 / dw as i64) as i32;
            let sp = Argb(src.pixels[src_row + sx as usize]);
            if sp.r() == key_r && sp.g() == key_g && sp.b() == key_b {
                continue;
            }
            dst.pixels[dst_row + dx as usize] = Argb::new(255, sp.r(), sp.g(), sp.b()).0;
        }
    }

    true
}

/// Implements Win32 `GradientFill` (`msimg32.dll`) for all mesh modes.
pub fn gradient_fill(dst: &mut Surface, vertices: &[TriVertex], mesh: GradientMesh<'_>) -> bool {
    match mesh {
        GradientMesh::RectH(rects) => {
            gradient_fill_rects(dst, vertices, rects, GradientFillMode::RectH)
        }
        GradientMesh::RectV(rects) => {
            gradient_fill_rects(dst, vertices, rects, GradientFillMode::RectV)
        }
        GradientMesh::Triangle(tris) => gradient_fill_triangles(dst, vertices, tris),
    }
}

/// Implements `GRADIENT_FILL_RECT_H` and `GRADIENT_FILL_RECT_V`.
pub fn gradient_fill_rects(
    dst: &mut Surface,
    vertices: &[TriVertex],
    meshes: &[GradientRect],
    mode: GradientFillMode,
) -> bool {
    if mode != GradientFillMode::RectH && mode != GradientFillMode::RectV {
        return false;
    }

    for m in meshes {
        let Some(&v0) = vertices.get(m.upper_left as usize) else {
            return false;
        };
        let Some(&v1) = vertices.get(m.lower_right as usize) else {
            return false;
        };

        let (x0, x1, flip_x) = if v0.x <= v1.x {
            (v0.x, v1.x, false)
        } else {
            (v1.x, v0.x, true)
        };
        let (y0, y1, flip_y) = if v0.y <= v1.y {
            (v0.y, v1.y, false)
        } else {
            (v1.y, v0.y, true)
        };
        if x0 >= x1 || y0 >= y1 {
            continue;
        }

        let (c_start, c_end) = match mode {
            GradientFillMode::RectH => {
                if flip_x {
                    (v1, v0)
                } else {
                    (v0, v1)
                }
            }
            GradientFillMode::RectV => {
                if flip_y {
                    (v1, v0)
                } else {
                    (v0, v1)
                }
            }
            GradientFillMode::Triangle => unreachable!(),
        };

        let clip_x0 = x0.max(0);
        let clip_y0 = y0.max(0);
        let clip_x1 = x1.min(dst.width as i32);
        let clip_y1 = y1.min(dst.height as i32);
        if clip_x0 >= clip_x1 || clip_y0 >= clip_y1 {
            continue;
        }

        let span_x = (x1 - x0) as f32;
        let span_y = (y1 - y0) as f32;

        for y in clip_y0..clip_y1 {
            let row = y as usize * dst.width as usize;
            let ty = (y - y0) as f32 / span_y;
            for x in clip_x0..clip_x1 {
                let t = match mode {
                    GradientFillMode::RectH => (x - x0) as f32 / span_x,
                    GradientFillMode::RectV => ty,
                    GradientFillMode::Triangle => unreachable!(),
                };
                let color = lerp_trivertex(c_start, c_end, t);
                dst.pixels[row + x as usize] = color.0;
            }
        }
    }

    true
}

/// Implements `GRADIENT_FILL_TRIANGLE` using barycentric interpolation.
pub fn gradient_fill_triangles(
    dst: &mut Surface,
    vertices: &[TriVertex],
    meshes: &[GradientTriangle],
) -> bool {
    for tri in meshes {
        let Some(&v0) = vertices.get(tri.vertex1 as usize) else {
            return false;
        };
        let Some(&v1) = vertices.get(tri.vertex2 as usize) else {
            return false;
        };
        let Some(&v2) = vertices.get(tri.vertex3 as usize) else {
            return false;
        };

        let area = edge_fn(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
        if area == 0 {
            continue;
        }
        // Ensure counter-clockwise (positive area) orientation for uniform edge tests.
        let (a, b, c, area_f) = if area > 0 {
            (v0, v1, v2, area as f32)
        } else {
            (v0, v2, v1, (-area) as f32)
        };

        let min_x = a.x.min(b.x).min(c.x).max(0);
        let min_y = a.y.min(b.y).min(c.y).max(0);
        let max_x = a.x.max(b.x).max(c.x).min(dst.width as i32);
        let max_y = a.y.max(b.y).max(c.y).min(dst.height as i32);

        for y in min_y..max_y {
            let row = y as usize * dst.width as usize;
            for x in min_x..max_x {
                let w0 = edge_fn(b.x, b.y, c.x, c.y, x, y);
                let w1 = edge_fn(c.x, c.y, a.x, a.y, x, y);
                let w2 = edge_fn(a.x, a.y, b.x, b.y, x, y);

                if w0 >= 0 && w1 >= 0 && w2 >= 0 {
                    let l0 = w0 as f32 / area_f;
                    let l1 = w1 as f32 / area_f;
                    let l2 = w2 as f32 / area_f;

                    let r = ((a.red as f32 * l0 + b.red as f32 * l1 + c.red as f32 * l2) / 256.0)
                        .round()
                        .clamp(0.0, 255.0) as u8;
                    let g = ((a.green as f32 * l0 + b.green as f32 * l1 + c.green as f32 * l2)
                        / 256.0)
                        .round()
                        .clamp(0.0, 255.0) as u8;
                    let bl = ((a.blue as f32 * l0 + b.blue as f32 * l1 + c.blue as f32 * l2)
                        / 256.0)
                        .round()
                        .clamp(0.0, 255.0) as u8;
                    let al = ((a.alpha as f32 * l0 + b.alpha as f32 * l1 + c.alpha as f32 * l2)
                        / 256.0)
                        .round()
                        .clamp(0.0, 255.0) as u8;
                    let alpha_out = if al == 0 && a.alpha == 0 && b.alpha == 0 && c.alpha == 0 {
                        255
                    } else {
                        al
                    };
                    dst.pixels[row + x as usize] = Argb::new(alpha_out, r, g, bl).0;
                }
            }
        }
    }

    true
}

#[inline]
fn edge_fn(ax: i32, ay: i32, bx: i32, by: i32, px: i32, py: i32) -> i64 {
    (px - ax) as i64 * (by - ay) as i64 - (py - ay) as i64 * (bx - ax) as i64
}

#[inline]
fn lerp_trivertex(a: TriVertex, b: TriVertex, t: f32) -> Argb {
    let t = t.clamp(0.0, 1.0);
    let r = ((a.red as f32 + (b.red as f32 - a.red as f32) * t) / 256.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let g = ((a.green as f32 + (b.green as f32 - a.green as f32) * t) / 256.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let bl = ((a.blue as f32 + (b.blue as f32 - a.blue as f32) * t) / 256.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let al = ((a.alpha as f32 + (b.alpha as f32 - a.alpha as f32) * t) / 256.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let alpha_out = if a.alpha == 0 && b.alpha == 0 {
        255
    } else {
        al
    };
    Argb::new(alpha_out, r, g, bl)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alpha_blend_constant_and_premultiplied() {
        let mut dst = Surface::filled(8, 8, Argb::new(255, 0, 0, 200));
        let src = Surface::filled(4, 4, Argb::new(255, 200, 0, 0));

        // 50% constant alpha stretch 4x4 -> 8x8.
        assert!(alpha_blend(
            &mut dst,
            Rect::new(0, 0, 8, 8),
            &src,
            Rect::new(0, 0, 4, 4),
            BlendFunction::constant_alpha(128),
        ));
        let p = dst.get_pixel(4, 4).unwrap();
        assert!((p.r() as i32 - 100).abs() <= 2);
        assert!((p.b() as i32 - 100).abs() <= 2);

        // Premultiplied per-pixel alpha.
        let mut dst2 = Surface::filled(4, 4, Argb::new(255, 0, 200, 0));
        let premul = Argb::new(128, 255, 0, 0).premultiply();
        let src2 = Surface::filled(4, 4, premul);
        assert!(alpha_blend(
            &mut dst2,
            Rect::new(0, 0, 4, 4),
            &src2,
            Rect::new(0, 0, 4, 4),
            BlendFunction::per_pixel_alpha(255),
        ));
        let p2 = dst2.get_pixel(2, 2).unwrap();
        assert!((p2.r() as i32 - 128).abs() <= 2);
        assert!((p2.g() as i32 - 100).abs() <= 2);
    }

    #[test]
    fn transparent_blt_chroma_key_and_stretch() {
        let mut dst = Surface::filled(8, 8, Argb::BLUE);
        let mut src = Surface::filled(4, 4, Argb::new(255, 255, 0, 255)); // Magenta key.
        src.set_pixel(1, 1, Argb::RED);
        src.set_pixel(2, 2, Argb::GREEN);

        assert!(transparent_blt(
            &mut dst,
            Rect::new(0, 0, 8, 8),
            &src,
            Rect::new(0, 0, 4, 4),
            ColorRef::rgb(255, 0, 255),
        ));
        // Transparent corners remain blue.
        assert_eq!(dst.get_pixel(0, 0), Some(Argb::BLUE));
        // Stretched non-key pixels copied.
        assert_eq!(dst.get_pixel(2, 2), Some(Argb::RED));
        assert_eq!(dst.get_pixel(4, 4), Some(Argb::GREEN));
    }

    #[test]
    fn gradient_fill_rect_and_triangle() {
        let mut dst = Surface::filled(32, 32, Argb::BLACK);
        let verts = [
            TriVertex::from_rgba(0, 0, 255, 0, 0, 255),
            TriVertex::from_rgba(32, 16, 0, 0, 255, 255),
        ];
        assert!(gradient_fill(
            &mut dst,
            &verts,
            GradientMesh::RectH(&[GradientRect {
                upper_left: 0,
                lower_right: 1,
            }]),
        ));
        assert_eq!(dst.get_pixel(0, 8).unwrap().r(), 255);
        assert!(dst.get_pixel(16, 8).unwrap().r() > 110);
        assert!(dst.get_pixel(16, 8).unwrap().b() > 110);

        // Barycentric triangle.
        let tri_verts = [
            TriVertex::from_rgba(0, 16, 255, 0, 0, 255),
            TriVertex::from_rgba(32, 16, 0, 255, 0, 255),
            TriVertex::from_rgba(16, 32, 0, 0, 255, 255),
        ];
        assert!(gradient_fill(
            &mut dst,
            &tri_verts,
            GradientMesh::Triangle(&[GradientTriangle {
                vertex1: 0,
                vertex2: 1,
                vertex3: 2,
            }]),
        ));
        let center = dst.get_pixel(16, 21).unwrap();
        assert!(center.r() > 60 && center.g() > 60 && center.b() > 60);
    }
}
