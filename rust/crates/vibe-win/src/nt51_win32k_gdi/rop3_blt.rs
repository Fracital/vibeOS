//! NT 5.1 GDI 256-ROP3 blitter and Porter-Duff AlphaBlend engine
//! (`ntgdi/gre/bltlnk.{hxx,cxx}`, `patblt.cxx`, `strchblt.cxx`, `alphablt.cxx`, `alphaimg.cxx`).
//!
//! Evaluates all 256 ternary raster operations (ROP3) over `(Pattern, Source, Destination)`
//! bit-parallel on 32-bpp BGRA pixels (`0xAA_RR_GG_BB`), with scanline-region clipping
//! (`RgnObj`), overlapping self-blt direction selection, nearest-neighbor `StretchBlt`,
//! and NT 5.1 `AC_SRC_OVER` + `SourceConstantAlpha` blending.

use alloc::vec;
use alloc::vec::Vec;

use super::rgnobj::{PointL, RectL, RgnObj};

// Standard Win32 8-bit ROP3 indices (high byte of bits 16..23 in Win32 DWORD ROP3 codes).

/// `0` (all zeros).
pub const ROP3_BLACKNESS: u8 = 0x00;
/// `~(S | D)`.
pub const ROP3_NOTSRCERASE: u8 = 0x11;
/// `~S`.
pub const ROP3_NOTSRCCOPY: u8 = 0x33;
/// `S & ~D`.
pub const ROP3_SRCERASE: u8 = 0x44;
/// `~D`.
pub const ROP3_DSTINVERT: u8 = 0x55;
/// `P ^ D`.
pub const ROP3_PATINVERT: u8 = 0x5A;
/// `S ^ D`.
pub const ROP3_SRCINVERT: u8 = 0x66;
/// `S & D`.
pub const ROP3_SRCAND: u8 = 0x88;
/// `~S | D`.
pub const ROP3_MERGEPAINT: u8 = 0xBB;
/// `P & S`.
pub const ROP3_MERGECOPY: u8 = 0xC0;
/// `S`.
pub const ROP3_SRCCOPY: u8 = 0xCC;
/// `S | D`.
pub const ROP3_SRCPAINT: u8 = 0xEE;
/// `P`.
pub const ROP3_PATCOPY: u8 = 0xF0;
/// `P | ~S | D`.
pub const ROP3_PATPAINT: u8 = 0xFB;
/// `1` (all ones).
pub const ROP3_WHITENESS: u8 = 0xFF;

// Standard Win32 32-bit ROP3 codes (`wingdi.h`).

pub const BLACKNESS: u32 = 0x0000_0042;
pub const NOTSRCERASE: u32 = 0x0011_00A6;
pub const NOTSRCCOPY: u32 = 0x0033_0008;
pub const SRCERASE: u32 = 0x0044_0328;
pub const DSTINVERT: u32 = 0x0055_0009;
pub const PATINVERT: u32 = 0x005A_0049;
pub const SRCINVERT: u32 = 0x0066_0046;
pub const SRCAND: u32 = 0x0088_00C6;
pub const MERGEPAINT: u32 = 0x00BB_0226;
pub const MERGECOPY: u32 = 0x00C0_00CA;
pub const SRCCOPY: u32 = 0x00CC_0020;
pub const SRCPAINT: u32 = 0x00EE_0086;
pub const PATCOPY: u32 = 0x00F0_0021;
pub const PATPAINT: u32 = 0x00FB_0A09;
pub const WHITENESS: u32 = 0x00FF_0062;

/// `BLENDFUNCTION::BlendOp` for Porter-Duff source-over compositing.
pub const AC_SRC_OVER: u8 = 0x00;
/// `BLENDFUNCTION::AlphaFormat` flag indicating premultiplied per-pixel source alpha.
pub const AC_SRC_ALPHA: u8 = 0x01;

/// Extracts the 8-bit ROP3 truth-table index from a 32-bit Win32 ROP3 code.
#[inline]
pub const fn rop3_code_to_index(dw_rop: u32) -> u8 {
    ((dw_rop >> 16) & 0xFF) as u8
}

/// Returns `true` if the ROP3 depends on the source pixel `S`.
#[inline]
pub const fn rop3_needs_src(rop: u8) -> bool {
    (((rop >> 2) ^ rop) & 0x33) != 0
}

/// Returns `true` if the ROP3 depends on the pattern (brush) pixel `P`.
#[inline]
pub const fn rop3_needs_pat(rop: u8) -> bool {
    (((rop >> 4) ^ rop) & 0x0F) != 0
}

/// Returns `true` if the ROP3 depends on the destination pixel `D`.
#[inline]
pub const fn rop3_needs_dst(rop: u8) -> bool {
    (((rop >> 1) ^ rop) & 0x55) != 0
}

/// Evaluates any of the 256 Win32 ROP3 boolean functions bit-parallel over `(pat, src, dst)`.
///
/// Truth table bit index is `(P << 2) | (S << 1) | D`:
/// - `P` has mask `0xF0`
/// - `S` has mask `0xCC`
/// - `D` has mask `0xAA`
#[inline]
pub const fn eval_rop3(rop: u8, pat: u32, src: u32, dst: u32) -> u32 {
    match rop {
        ROP3_BLACKNESS => 0,
        ROP3_WHITENESS => u32::MAX,
        ROP3_SRCCOPY => src,
        ROP3_NOTSRCCOPY => !src,
        ROP3_PATCOPY => pat,
        ROP3_DSTINVERT => !dst,
        ROP3_PATINVERT => pat ^ dst,
        ROP3_SRCINVERT => src ^ dst,
        ROP3_SRCAND => src & dst,
        ROP3_SRCPAINT => src | dst,
        ROP3_MERGECOPY => pat & src,
        ROP3_NOTSRCERASE => !(src | dst),
        ROP3_SRCERASE => src & !dst,
        ROP3_MERGEPAINT => !src | dst,
        ROP3_PATPAINT => pat | !src | dst,
        0xAA => dst,
        _ => {
            let np = !pat;
            let ns = !src;
            let nd = !dst;
            let mut out = 0u32;
            if (rop & 0x01) != 0 {
                out |= np & ns & nd;
            }
            if (rop & 0x02) != 0 {
                out |= np & ns & dst;
            }
            if (rop & 0x04) != 0 {
                out |= np & src & nd;
            }
            if (rop & 0x08) != 0 {
                out |= np & src & dst;
            }
            if (rop & 0x10) != 0 {
                out |= pat & ns & nd;
            }
            if (rop & 0x20) != 0 {
                out |= pat & ns & dst;
            }
            if (rop & 0x40) != 0 {
                out |= pat & src & nd;
            }
            if (rop & 0x80) != 0 {
                out |= pat & src & dst;
            }
            out
        }
    }
}

/// 32-bpp BGRA pixel surface (`0xAA_RR_GG_BB`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Surface {
    width: usize,
    height: usize,
    pixels: Vec<u32>,
}

impl Surface {
    /// Creates a zero-filled surface of `width x height` pixels.
    pub fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            pixels: vec![0u32; width.saturating_mul(height)],
        }
    }

    /// Creates a surface filled with `color`.
    pub fn filled(width: usize, height: usize, color: u32) -> Self {
        Self {
            width,
            height,
            pixels: vec![color; width.saturating_mul(height)],
        }
    }

    pub const fn width(&self) -> usize {
        self.width
    }

    pub const fn height(&self) -> usize {
        self.height
    }

    pub const fn bounds(&self) -> RectL {
        RectL::new(0, 0, self.width as i32, self.height as i32)
    }

    pub fn pixels(&self) -> &[u32] {
        &self.pixels
    }

    pub fn pixels_mut(&mut self) -> &mut [u32] {
        &mut self.pixels
    }

    pub fn fill(&mut self, color: u32) {
        for px in &mut self.pixels {
            *px = color;
        }
    }

    #[inline]
    pub fn get_pixel(&self, x: i32, y: i32) -> Option<u32> {
        if x < 0 || y < 0 {
            return None;
        }
        let (ux, uy) = (x as usize, y as usize);
        if ux >= self.width || uy >= self.height {
            return None;
        }
        Some(self.pixels[uy * self.width + ux])
    }

    #[inline]
    pub fn set_pixel(&mut self, x: i32, y: i32, color: u32) -> bool {
        if x < 0 || y < 0 {
            return false;
        }
        let (ux, uy) = (x as usize, y as usize);
        if ux >= self.width || uy >= self.height {
            return false;
        }
        self.pixels[uy * self.width + ux] = color;
        true
    }
}

/// Solid or tiled pattern brush (`EBRUSHOBJ`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Brush {
    Solid(u32),
    Pattern {
        width: usize,
        height: usize,
        pixels: Vec<u32>,
        origin: PointL,
    },
}

impl Brush {
    /// Creates a tiled pattern brush; returns `None` if dimensions are empty or buffer mismatches.
    pub fn pattern(width: usize, height: usize, pixels: Vec<u32>, origin: PointL) -> Option<Self> {
        if width == 0 || height == 0 || pixels.len() != width.checked_mul(height)? {
            return None;
        }
        Some(Self::Pattern {
            width,
            height,
            pixels,
            origin,
        })
    }

    /// Samples the brush color at destination coordinate `(x, y)`.
    #[inline]
    pub fn sample(&self, x: i32, y: i32) -> u32 {
        match self {
            Self::Solid(c) => *c,
            Self::Pattern {
                width,
                height,
                pixels,
                origin,
            } => {
                let px = (x.wrapping_sub(origin.x)).rem_euclid(*width as i32) as usize;
                let py = (y.wrapping_sub(origin.y)).rem_euclid(*height as i32) as usize;
                pixels[py * *width + px]
            }
        }
    }
}

/// Win32 `BLENDFUNCTION` descriptor for `AlphaBlend`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlendFunction {
    pub blend_op: u8,
    pub blend_flags: u8,
    pub source_constant_alpha: u8,
    pub alpha_format: u8,
}

impl BlendFunction {
    pub const fn new(source_constant_alpha: u8, use_src_alpha: bool) -> Self {
        Self {
            blend_op: AC_SRC_OVER,
            blend_flags: 0,
            source_constant_alpha,
            alpha_format: if use_src_alpha { AC_SRC_ALPHA } else { 0 },
        }
    }
}

/// NT 5.1 exact `round(x * m / 255)` helper from `ntgdi/gre/alphaimg.cxx`:
/// `t = x * m + 128; (t + (t >> 8)) >> 8`.
#[inline]
const fn mul_div_255_nt51(x: u32, m: u32) -> u32 {
    let t = x * m + 128;
    (t + (t >> 8)) >> 8
}

/// Blends a single 32-bpp BGRA source pixel over a destination pixel using
/// NT 5.1 `AC_SRC_OVER` + `SourceConstantAlpha` (`alphaimg.cxx`).
pub const fn alpha_blend_pixel(dst: u32, src: u32, blend: BlendFunction) -> u32 {
    let const_alpha = blend.source_constant_alpha as u32;
    let use_src_alpha = (blend.alpha_format & AC_SRC_ALPHA) != 0;

    if !use_src_alpha {
        // vAlphaConstOnly: Dst = ConstAlpha * Src + (255 - ConstAlpha) * Dst
        if const_alpha == 0 {
            return dst;
        }
        if const_alpha == 255 {
            return src;
        }
        let inv = 255 - const_alpha;
        let b = mul_div_255_nt51(src & 0xFF, const_alpha) + mul_div_255_nt51(dst & 0xFF, inv);
        let g = mul_div_255_nt51((src >> 8) & 0xFF, const_alpha)
            + mul_div_255_nt51((dst >> 8) & 0xFF, inv);
        let r = mul_div_255_nt51((src >> 16) & 0xFF, const_alpha)
            + mul_div_255_nt51((dst >> 16) & 0xFF, inv);
        let a = mul_div_255_nt51((src >> 24) & 0xFF, const_alpha)
            + mul_div_255_nt51((dst >> 24) & 0xFF, inv);
        let cb = if b > 255 { 255 } else { b };
        let cg = if g > 255 { 255 } else { g };
        let cr = if r > 255 { 255 } else { r };
        let ca = if a > 255 { 255 } else { a };
        return (ca << 24) | (cr << 16) | (cg << 8) | cb;
    }

    // Per-pixel premultiplied alpha path (AC_SRC_ALPHA).
    if const_alpha == 0 {
        return dst;
    }

    let (sb, sg, sr, sa) = if const_alpha == 255 {
        (
            src & 0xFF,
            (src >> 8) & 0xFF,
            (src >> 16) & 0xFF,
            (src >> 24) & 0xFF,
        )
    } else {
        // Dissolve premultiplied source by SourceConstantAlpha first (`vAlphaPerPixelAndConst`).
        (
            mul_div_255_nt51(src & 0xFF, const_alpha),
            mul_div_255_nt51((src >> 8) & 0xFF, const_alpha),
            mul_div_255_nt51((src >> 16) & 0xFF, const_alpha),
            mul_div_255_nt51((src >> 24) & 0xFF, const_alpha),
        )
    };

    if sa == 0 && sb == 0 && sg == 0 && sr == 0 {
        return dst;
    }
    if sa == 255 {
        return (sa << 24) | (sr << 16) | (sg << 8) | sb;
    }

    let inv = 255 - sa;
    let b = sb + mul_div_255_nt51(dst & 0xFF, inv);
    let g = sg + mul_div_255_nt51((dst >> 8) & 0xFF, inv);
    let r = sr + mul_div_255_nt51((dst >> 16) & 0xFF, inv);
    let a = sa + mul_div_255_nt51((dst >> 24) & 0xFF, inv);
    let cb = if b > 255 { 255 } else { b };
    let cg = if g > 255 { 255 } else { g };
    let cr = if r > 255 { 255 } else { r };
    let ca = if a > 255 { 255 } else { a };
    (ca << 24) | (cr << 16) | (cg << 8) | cb
}

/// Computes the list of clipped destination rectangles by intersecting `dst_rect`
/// with the surface bounds and optional `clip` region.
fn compute_clip_rects(dst: &Surface, dst_rect: RectL, clip: Option<&RgnObj>) -> Vec<RectL> {
    let clamped = dst_rect.intersect(dst.bounds());
    if clamped.is_empty() {
        return Vec::new();
    }
    match clip {
        None => vec![clamped],
        Some(rgn) => {
            if rgn.is_empty() {
                return Vec::new();
            }
            let target = RgnObj::from_rect(clamped);
            let mut clipped = RgnObj::new_empty();
            clipped.combine_rgn(&target, rgn, super::rgnobj::CombineMode::And);
            clipped.rects()
        }
    }
}

/// Region-clipped `PatBlt` supporting any ROP3 that does not require a source surface.
pub fn pat_blt(
    dst: &mut Surface,
    dst_rect: RectL,
    brush: &Brush,
    rop: u8,
    clip: Option<&RgnObj>,
) -> bool {
    if rop3_needs_src(rop) {
        return false;
    }
    let rects = compute_clip_rects(dst, dst_rect, clip);
    for rect in rects {
        for y in rect.top..rect.bottom {
            let row = (y as usize) * dst.width;
            for x in rect.left..rect.right {
                let idx = row + (x as usize);
                let p = brush.sample(x, y);
                let d = dst.pixels[idx];
                dst.pixels[idx] = eval_rop3(rop, p, 0, d);
            }
        }
    }
    true
}

/// Region-clipped `BitBlt` across all 256 ROP3 codes.
pub fn bit_blt(
    dst: &mut Surface,
    dst_rect: RectL,
    src: Option<&Surface>,
    src_origin: PointL,
    brush: Option<&Brush>,
    rop: u8,
    clip: Option<&RgnObj>,
) -> bool {
    let needs_src = rop3_needs_src(rop);
    if needs_src && src.is_none() {
        return false;
    }
    let default_brush = Brush::Solid(0);
    let active_brush = brush.unwrap_or(&default_brush);
    let rects = compute_clip_rects(dst, dst_rect, clip);

    for rect in rects {
        for y in rect.top..rect.bottom {
            let sy = src_origin.y + (y - dst_rect.top);
            let row = (y as usize) * dst.width;
            for x in rect.left..rect.right {
                let sx = src_origin.x + (x - dst_rect.left);
                let s = if needs_src {
                    src.and_then(|sf| sf.get_pixel(sx, sy)).unwrap_or(0)
                } else {
                    0
                };
                let p = active_brush.sample(x, y);
                let idx = row + (x as usize);
                let d = dst.pixels[idx];
                dst.pixels[idx] = eval_rop3(rop, p, s, d);
            }
        }
    }
    true
}

/// Region-clipped overlapping self-`BitBlt` (`src == dst`) with NT 5.1 `xDir`/`yDir` ordering.
pub fn bit_blt_self(
    surf: &mut Surface,
    dst_rect: RectL,
    src_origin: PointL,
    brush: Option<&Brush>,
    rop: u8,
    clip: Option<&RgnObj>,
) -> bool {
    let default_brush = Brush::Solid(0);
    let active_brush = brush.unwrap_or(&default_brush);
    let mut rects = compute_clip_rects(surf, dst_rect, clip);
    if rects.is_empty() {
        return true;
    }

    // Choose traversal direction so unread source pixels are not overwritten first.
    let reverse_y = dst_rect.top > src_origin.y;
    let reverse_x = dst_rect.top == src_origin.y && dst_rect.left > src_origin.x;

    if reverse_y {
        rects.reverse();
    } else if reverse_x {
        // Within each horizontal band, process right-to-left.
        rects.sort_by(|a, b| a.top.cmp(&b.top).then(b.left.cmp(&a.left)));
    }

    for rect in rects {
        let y_count = (rect.bottom - rect.top) as usize;
        let x_count = (rect.right - rect.left) as usize;
        for yi in 0..y_count {
            let y = if reverse_y {
                rect.bottom - 1 - yi as i32
            } else {
                rect.top + yi as i32
            };
            let sy = src_origin.y + (y - dst_rect.top);
            for xi in 0..x_count {
                let x = if reverse_x {
                    rect.right - 1 - xi as i32
                } else {
                    rect.left + xi as i32
                };
                let sx = src_origin.x + (x - dst_rect.left);
                let s = surf.get_pixel(sx, sy).unwrap_or(0);
                let p = active_brush.sample(x, y);
                let d = surf.get_pixel(x, y).unwrap_or(0);
                surf.set_pixel(x, y, eval_rop3(rop, p, s, d));
            }
        }
    }
    true
}

/// Region-clipped `StretchBlt` across all 256 ROP3 codes.
///
/// Supports arbitrary scaling and negative-extent mirroring when `src_rect.left > src_rect.right`
/// or `src_rect.top > src_rect.bottom`.
pub fn stretch_blt(
    dst: &mut Surface,
    dst_rect: RectL,
    src: &Surface,
    src_rect: RectL,
    brush: Option<&Brush>,
    rop: u8,
    clip: Option<&RgnObj>,
) -> bool {
    let dst_w = dst_rect.right - dst_rect.left;
    let dst_h = dst_rect.bottom - dst_rect.top;
    let src_w = src_rect.right - src_rect.left;
    let src_h = src_rect.bottom - src_rect.top;
    if dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
        return false;
    }

    let norm_dst = dst_rect.normalized();
    let rects = compute_clip_rects(dst, norm_dst, clip);
    let default_brush = Brush::Solid(0);
    let active_brush = brush.unwrap_or(&default_brush);

    let dst_w64 = dst_w.unsigned_abs() as i64;
    let dst_h64 = dst_h.unsigned_abs() as i64;
    let src_w64 = src_w.unsigned_abs() as i64;
    let src_h64 = src_h.unsigned_abs() as i64;
    let flip_x = (dst_w < 0) ^ (src_w < 0);
    let flip_y = (dst_h < 0) ^ (src_h < 0);
    let src_min_x = src_rect.left.min(src_rect.right);
    let src_min_y = src_rect.top.min(src_rect.bottom);

    for rect in rects {
        for y in rect.top..rect.bottom {
            let dy = (y - norm_dst.top) as i64;
            let sy_off = (dy * src_h64) / dst_h64;
            let sy = if flip_y {
                src_min_y + (src_h64 - 1 - sy_off) as i32
            } else {
                src_min_y + sy_off as i32
            };
            let row = (y as usize) * dst.width;
            for x in rect.left..rect.right {
                let dx = (x - norm_dst.left) as i64;
                let sx_off = (dx * src_w64) / dst_w64;
                let sx = if flip_x {
                    src_min_x + (src_w64 - 1 - sx_off) as i32
                } else {
                    src_min_x + sx_off as i32
                };
                let s = src.get_pixel(sx, sy).unwrap_or(0);
                let p = active_brush.sample(x, y);
                let idx = row + (x as usize);
                let d = dst.pixels[idx];
                dst.pixels[idx] = eval_rop3(rop, p, s, d);
            }
        }
    }
    true
}

/// Region-clipped `AlphaBlend` (`AC_SRC_OVER` + `SourceConstantAlpha` + optional `AC_SRC_ALPHA`).
pub fn alpha_blend(
    dst: &mut Surface,
    dst_rect: RectL,
    src: &Surface,
    src_rect: RectL,
    blend: BlendFunction,
    clip: Option<&RgnObj>,
) -> bool {
    if blend.blend_op != AC_SRC_OVER || blend.blend_flags != 0 {
        return false;
    }
    if dst_rect.is_empty() || src_rect.is_empty() {
        return false;
    }
    // NT 5.1 rejects AlphaBlend when source rect exceeds source surface bounds.
    if src_rect.left < 0
        || src_rect.top < 0
        || src_rect.right > src.width as i32
        || src_rect.bottom > src.height as i32
    {
        return false;
    }

    let rects = compute_clip_rects(dst, dst_rect, clip);
    let dst_w = dst_rect.width() as i64;
    let dst_h = dst_rect.height() as i64;
    let src_w = src_rect.width() as i64;
    let src_h = src_rect.height() as i64;

    for rect in rects {
        for y in rect.top..rect.bottom {
            let sy = src_rect.top + (((y - dst_rect.top) as i64 * src_h) / dst_h) as i32;
            let row = (y as usize) * dst.width;
            for x in rect.left..rect.right {
                let sx = src_rect.left + (((x - dst_rect.left) as i64 * src_w) / dst_w) as i32;
                let s = src.get_pixel(sx, sy).unwrap_or(0);
                let idx = row + (x as usize);
                let d = dst.pixels[idx];
                dst.pixels[idx] = alpha_blend_pixel(d, s, blend);
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::rgnobj::CombineMode;

    #[test]
    fn exhaustive_all_256_rop3_truth_tables() {
        // Test all 256 ROP3 codes against every (P, S, D) 1-bit input combination
        // simultaneously packed into a 32-bit word.
        let pat = 0xF0F0_F0F0u32; // bit i has P = (i >> 2) & 1 (repeated every 8 bits)
        let src = 0xCCCC_CCCCu32; // bit i has S = (i >> 1) & 1
        let dst = 0xAAAA_AAAAu32; // bit i has D = i & 1

        for rop in 0u16..=255 {
            let rop8 = rop as u8;
            let expected_byte = rop8 as u32;
            let expected = expected_byte
                | (expected_byte << 8)
                | (expected_byte << 16)
                | (expected_byte << 24);
            assert_eq!(
                eval_rop3(rop8, pat, src, dst),
                expected,
                "ROP3 0x{:02X} mismatch",
                rop8
            );
        }

        // Spot-check Win32 DWORD ROP3 extraction and operand dependency helpers.
        assert_eq!(rop3_code_to_index(SRCCOPY), ROP3_SRCCOPY);
        assert_eq!(rop3_code_to_index(PATCOPY), ROP3_PATCOPY);
        assert_eq!(rop3_code_to_index(PATINVERT), ROP3_PATINVERT);
        assert_eq!(rop3_code_to_index(MERGECOPY), ROP3_MERGECOPY);
        assert!(rop3_needs_src(ROP3_SRCCOPY) && !rop3_needs_pat(ROP3_SRCCOPY));
        assert!(rop3_needs_pat(ROP3_PATCOPY) && !rop3_needs_src(ROP3_PATCOPY));
        assert!(rop3_needs_dst(ROP3_DSTINVERT) && !rop3_needs_src(ROP3_DSTINVERT));
        assert!(!rop3_needs_src(ROP3_BLACKNESS) && !rop3_needs_dst(ROP3_WHITENESS));
    }

    #[test]
    fn pat_blt_and_bit_blt_with_complex_clip_region() {
        let mut dst = Surface::filled(8, 8, 0x0011_2233);
        let src = Surface::filled(8, 8, 0x00AA_BBCC);
        let brush = Brush::Solid(0x00FF_00FF);

        // Clip region with a hole in [2,6) x [2,6).
        let outer = RgnObj::from_rect(RectL::new(0, 0, 8, 8));
        let hole = RgnObj::from_rect(RectL::new(2, 2, 6, 6));
        let mut clip = RgnObj::new_empty();
        clip.combine_rgn(&outer, &hole, CombineMode::Diff);

        // SRCCOPY clipped to donut.
        assert!(bit_blt(
            &mut dst,
            RectL::new(0, 0, 8, 8),
            Some(&src),
            PointL::new(0, 0),
            None,
            ROP3_SRCCOPY,
            Some(&clip),
        ));
        assert_eq!(dst.get_pixel(0, 0), Some(0x00AA_BBCC));
        assert_eq!(dst.get_pixel(3, 3), Some(0x0011_2233)); // inside hole: untouched

        // PATINVERT clipped to hole only.
        assert!(pat_blt(
            &mut dst,
            RectL::new(0, 0, 8, 8),
            &brush,
            ROP3_PATINVERT,
            Some(&hole),
        ));
        assert_eq!(dst.get_pixel(3, 3), Some(0x0011_2233 ^ 0x00FF_00FF));
        assert_eq!(dst.get_pixel(0, 0), Some(0x00AA_BBCC));
    }

    #[test]
    fn self_blt_overlapping_preserves_source_data() {
        let mut surf = Surface::new(8, 4);
        for y in 0..4 {
            for x in 0..8 {
                surf.set_pixel(x, y, ((y as u32) << 8) | (x as u32));
            }
        }
        // Shift a 4x2 block right by 2 and down by 1 (overlapping source and dest).
        assert!(bit_blt_self(
            &mut surf,
            RectL::new(2, 1, 6, 3),
            PointL::new(0, 0),
            None,
            ROP3_SRCCOPY,
            None,
        ));
        for y in 0..2 {
            for x in 0..4 {
                assert_eq!(
                    surf.get_pixel(2 + x, 1 + y),
                    Some(((y as u32) << 8) | (x as u32))
                );
            }
        }
    }

    #[test]
    fn stretch_blt_upscale_and_horizontal_flip() {
        let mut src = Surface::new(2, 1);
        src.set_pixel(0, 0, 0x00FF_0000);
        src.set_pixel(1, 0, 0x0000_00FF);

        let mut dst = Surface::new(4, 2);
        // Upscale 2x1 -> 4x2 with horizontal flip (src_rect.left > src_rect.right).
        assert!(stretch_blt(
            &mut dst,
            RectL::new(0, 0, 4, 2),
            &src,
            RectL::new(2, 0, 0, 1),
            None,
            ROP3_SRCCOPY,
            None,
        ));
        assert_eq!(dst.get_pixel(0, 0), Some(0x0000_00FF));
        assert_eq!(dst.get_pixel(1, 1), Some(0x0000_00FF));
        assert_eq!(dst.get_pixel(2, 0), Some(0x00FF_0000));
        assert_eq!(dst.get_pixel(3, 1), Some(0x00FF_0000));
    }

    #[test]
    fn alpha_blend_const_and_per_pixel_porter_duff() {
        // 1) Constant alpha only (~50% blend of white over black).
        let mut dst = Surface::filled(4, 4, 0xFF00_0000);
        let src = Surface::filled(4, 4, 0xFFFF_FFFF);
        assert!(alpha_blend(
            &mut dst,
            RectL::new(0, 0, 4, 4),
            &src,
            RectL::new(0, 0, 4, 4),
            BlendFunction::new(128, false),
            None,
        ));
        let px = dst.get_pixel(1, 1).unwrap();
        let r = (px >> 16) & 0xFF;
        assert!((127..=129).contains(&r), "expected ~128, got {}", r);

        // 2) Premultiplied per-pixel alpha only (AC_SRC_ALPHA, const=255):
        // Src = premultiplied 50% red (a=128, r=128, g=0, b=0) over blue dst (a=255, r=0, g=0, b=255).
        let mut dst2 = Surface::filled(2, 2, 0xFF00_00FF);
        let src2 = Surface::filled(2, 2, 0x8080_0000);
        assert!(alpha_blend(
            &mut dst2,
            RectL::new(0, 0, 2, 2),
            &src2,
            RectL::new(0, 0, 2, 2),
            BlendFunction::new(255, true),
            None,
        ));
        let p2 = dst2.get_pixel(0, 0).unwrap();
        assert_eq!((p2 >> 16) & 0xFF, 128);
        assert_eq!(p2 & 0xFF, 127);
        assert_eq!((p2 >> 24) & 0xFF, 255);

        // 3) Per-pixel + SourceConstantAlpha = 128 dissolves source by half before OVER.
        let mut dst3 = Surface::filled(2, 2, 0xFF00_00FF);
        assert!(alpha_blend(
            &mut dst3,
            RectL::new(0, 0, 2, 2),
            &src2,
            RectL::new(0, 0, 2, 2),
            BlendFunction::new(128, true),
            None,
        ));
        let p3 = dst3.get_pixel(0, 0).unwrap();
        assert_eq!((p3 >> 16) & 0xFF, 64);
        assert!((190..=192).contains(&(p3 & 0xFF)));
    }
}
