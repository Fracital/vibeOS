//! Zero-dependency safe software blitter, clip region engine, and msimg32 compositing primitives.
//!
//! Implements the hottest `gdi32.dll` and `msimg32.dll` rendering paths:
//! `DibSurface`, multi-rect scanline-banded `Region`, `BitBlt` (all ROP3 codes, overlap-safe),
//! `StretchBlt` (nearest-neighbor and bilinear `HALFTONE`), `AlphaBlend` (`AC_SRC_OVER` +
//! `AC_SRC_ALPHA` exact integer Porter-Duff), `TransparentBlt`, and `GradientFill` (H/V/Triangle).

/// Win32 `COLORREF` (`0x00BBGGRR`).
pub type ColorRef = u32;

/// Invalid color sentinel returned by `GetPixel` / `SetPixel` on error.
pub const CLR_INVALID: ColorRef = 0xFFFF_FFFF;

/// Construct a Win32 `COLORREF` (`0x00BBGGRR`) from 8-bit RGB channels.
#[inline]
pub const fn rgb(r: u8, g: u8, b: u8) -> ColorRef {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

/// Extract red channel from `COLORREF`.
#[inline]
pub const fn get_r_value(c: ColorRef) -> u8 {
    (c & 0xFF) as u8
}

/// Extract green channel from `COLORREF`.
#[inline]
pub const fn get_g_value(c: ColorRef) -> u8 {
    ((c >> 8) & 0xFF) as u8
}

/// Extract blue channel from `COLORREF`.
#[inline]
pub const fn get_b_value(c: ColorRef) -> u8 {
    ((c >> 16) & 0xFF) as u8
}

/// Convert `COLORREF` to opaque `[R, G, B, 255]`.
#[inline]
pub const fn colorref_to_rgba(c: ColorRef) -> [u8; 4] {
    [get_r_value(c), get_g_value(c), get_b_value(c), 255]
}

/// Convert `[R, G, B, A]` to `COLORREF` (drops alpha).
#[inline]
pub const fn rgba_to_colorref(px: [u8; 4]) -> ColorRef {
    rgb(px[0], px[1], px[2])
}

/// 2D integer point (Win32 `POINT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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

/// 2D integer size (Win32 `SIZE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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

/// Half-open integer rectangle `[left, right) x [top, bottom)` (Win32 `RECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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
            right: x.saturating_add(w),
            bottom: y.saturating_add(h),
        }
    }

    #[inline]
    pub const fn is_empty(&self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }

    #[inline]
    pub const fn width(&self) -> i32 {
        if self.right > self.left {
            self.right - self.left
        } else {
            0
        }
    }

    #[inline]
    pub const fn height(&self) -> i32 {
        if self.bottom > self.top {
            self.bottom - self.top
        } else {
            0
        }
    }

    #[inline]
    pub const fn contains_point(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    #[inline]
    pub fn intersect(&self, other: &Rect) -> Option<Rect> {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        if left < right && top < bottom {
            Some(Rect {
                left,
                top,
                right,
                bottom,
            })
        } else {
            None
        }
    }

    #[inline]
    pub fn union(&self, other: &Rect) -> Rect {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        Rect {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    #[inline]
    pub fn offset(&self, dx: i32, dy: i32) -> Rect {
        Rect {
            left: self.left.saturating_add(dx),
            top: self.top.saturating_add(dy),
            right: self.right.saturating_add(dx),
            bottom: self.bottom.saturating_add(dy),
        }
    }
}

/// Memory channel layout for `DibSurface`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PixelFormat {
    Rgba32,
    Bgra32,
}

/// Row storage order for `DibSurface`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SurfaceOrientation {
    /// Row 0 in memory is the top row (`y = 0`).
    TopDown,
    /// Row 0 in memory is the bottom row (`y = height - 1`), matching classic Win32 DIBs.
    BottomUp,
}

/// 32-bit DIB pixel surface with configurable stride, orientation, and dirty-rect tracking.
#[derive(Debug, Clone)]
pub struct DibSurface {
    width: u32,
    height: u32,
    stride: usize,
    format: PixelFormat,
    orientation: SurfaceOrientation,
    pixels: Vec<u8>,
    dirty: Option<Rect>,
}

impl DibSurface {
    /// Create a zero-initialized top-down surface with tightly packed stride (`width * 4`).
    pub fn new(width: u32, height: u32, format: PixelFormat) -> Self {
        Self::new_with_layout(
            width,
            height,
            (width as usize).saturating_mul(4),
            format,
            SurfaceOrientation::TopDown,
        )
    }

    /// Create a zero-initialized surface with explicit stride and orientation.
    pub fn new_with_layout(
        width: u32,
        height: u32,
        stride: usize,
        format: PixelFormat,
        orientation: SurfaceOrientation,
    ) -> Self {
        let min_stride = (width as usize).saturating_mul(4);
        let actual_stride = stride.max(min_stride);
        let byte_len = actual_stride.saturating_mul(height as usize);
        Self {
            width,
            height,
            stride: actual_stride,
            format,
            orientation,
            pixels: vec![0u8; byte_len],
            dirty: None,
        }
    }

    /// Wrap an existing pixel buffer, returning `None` if the buffer is too small.
    pub fn from_pixels(
        width: u32,
        height: u32,
        stride: usize,
        format: PixelFormat,
        orientation: SurfaceOrientation,
        pixels: Vec<u8>,
    ) -> Option<Self> {
        let min_stride = (width as usize).checked_mul(4)?;
        if stride < min_stride {
            return None;
        }
        let needed = stride.checked_mul(height as usize)?;
        if pixels.len() < needed {
            return None;
        }
        Some(Self {
            width,
            height,
            stride,
            format,
            orientation,
            pixels,
            dirty: None,
        })
    }

    #[inline]
    pub const fn width(&self) -> u32 {
        self.width
    }

    #[inline]
    pub const fn height(&self) -> u32 {
        self.height
    }

    #[inline]
    pub const fn stride(&self) -> usize {
        self.stride
    }

    #[inline]
    pub const fn format(&self) -> PixelFormat {
        self.format
    }

    #[inline]
    pub const fn orientation(&self) -> SurfaceOrientation {
        self.orientation
    }

    #[inline]
    pub fn bounds(&self) -> Rect {
        Rect::new(0, 0, self.width as i32, self.height as i32)
    }

    #[inline]
    pub fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    #[inline]
    pub fn pixels_mut(&mut self) -> &mut [u8] {
        &mut self.pixels
    }

    #[inline]
    pub fn dirty_rect(&self) -> Option<Rect> {
        self.dirty
    }

    #[inline]
    pub fn take_dirty_rect(&mut self) -> Option<Rect> {
        self.dirty.take()
    }

    #[inline]
    pub fn clear_dirty(&mut self) {
        self.dirty = None;
    }

    /// Accumulate a dirty rectangle, clamped to the surface bounds.
    pub fn mark_dirty(&mut self, rect: Rect) {
        if let Some(clamped) = rect.intersect(&self.bounds()) {
            self.dirty = match self.dirty {
                Some(existing) => Some(existing.union(&clamped)),
                None => Some(clamped),
            };
        }
    }

    #[inline]
    fn pixel_offset(&self, x: i32, y: i32) -> Option<usize> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let row = match self.orientation {
            SurfaceOrientation::TopDown => y as usize,
            SurfaceOrientation::BottomUp => (self.height as usize) - 1 - (y as usize),
        };
        Some(row * self.stride + (x as usize) * 4)
    }

    /// Read a pixel in canonical `[R, G, B, A]` order.
    #[inline]
    pub fn get_pixel_rgba(&self, x: i32, y: i32) -> Option<[u8; 4]> {
        let off = self.pixel_offset(x, y)?;
        let p = &self.pixels[off..off + 4];
        Some(match self.format {
            PixelFormat::Rgba32 => [p[0], p[1], p[2], p[3]],
            PixelFormat::Bgra32 => [p[2], p[1], p[0], p[3]],
        })
    }

    /// Write a pixel in canonical `[R, G, B, A]` order without updating the dirty rect.
    #[inline]
    pub fn set_pixel_rgba_raw(&mut self, x: i32, y: i32, rgba: [u8; 4]) -> bool {
        let Some(off) = self.pixel_offset(x, y) else {
            return false;
        };
        let p = &mut self.pixels[off..off + 4];
        match self.format {
            PixelFormat::Rgba32 => {
                p[0] = rgba[0];
                p[1] = rgba[1];
                p[2] = rgba[2];
                p[3] = rgba[3];
            }
            PixelFormat::Bgra32 => {
                p[0] = rgba[2];
                p[1] = rgba[1];
                p[2] = rgba[0];
                p[3] = rgba[3];
            }
        }
        true
    }

    /// Write a pixel in canonical `[R, G, B, A]` order and mark it dirty.
    #[inline]
    pub fn set_pixel_rgba(&mut self, x: i32, y: i32, rgba: [u8; 4]) -> bool {
        if self.set_pixel_rgba_raw(x, y, rgba) {
            self.mark_dirty(Rect::new(x, y, x + 1, y + 1));
            true
        } else {
            false
        }
    }

    /// Read a pixel as a Win32 `COLORREF`, or `CLR_INVALID` if out of bounds.
    #[inline]
    pub fn get_colorref(&self, x: i32, y: i32) -> ColorRef {
        self.get_pixel_rgba(x, y)
            .map(rgba_to_colorref)
            .unwrap_or(CLR_INVALID)
    }

    /// Write an opaque `COLORREF` pixel and mark it dirty.
    #[inline]
    pub fn set_colorref(&mut self, x: i32, y: i32, color: ColorRef) -> ColorRef {
        if self.set_pixel_rgba(x, y, colorref_to_rgba(color)) {
            color & 0x00FF_FFFF
        } else {
            CLR_INVALID
        }
    }

    /// Fill the entire surface with a solid RGBA color.
    pub fn clear(&mut self, rgba: [u8; 4]) {
        let encoded = match self.format {
            PixelFormat::Rgba32 => rgba,
            PixelFormat::Bgra32 => [rgba[2], rgba[1], rgba[0], rgba[3]],
        };
        for row in 0..self.height as usize {
            let row_start = row * self.stride;
            for col in 0..self.width as usize {
                let off = row_start + col * 4;
                self.pixels[off..off + 4].copy_from_slice(&encoded);
            }
        }
        let b = self.bounds();
        self.mark_dirty(b);
    }

    /// Fill a rectangle with a solid RGBA color, clipped to an optional `Region`.
    pub fn fill_solid_clipped(&mut self, rect: Rect, rgba: [u8; 4], clip: Option<&Region>) {
        let Some(clamped) = rect.intersect(&self.bounds()) else {
            return;
        };
        let clipped_rects = clip_rect_to_region(clamped, clip);
        for r in clipped_rects {
            for y in r.top..r.bottom {
                for x in r.left..r.right {
                    self.set_pixel_rgba_raw(x, y, rgba);
                }
            }
            self.mark_dirty(r);
        }
    }
}

// ============================================================================
// Region (exact multi-rect scanline-banded Win32 region algebra)
// ============================================================================

/// Region combine modes (`CombineRgn`).
pub const RGN_AND: i32 = 1;
pub const RGN_OR: i32 = 2;
pub const RGN_XOR: i32 = 3;
pub const RGN_DIFF: i32 = 4;
pub const RGN_COPY: i32 = 5;

/// Region complexity return values.
pub const RGN_ERROR: i32 = 0;
pub const NULLREGION: i32 = 1;
pub const SIMPLEREGION: i32 = 2;
pub const COMPLEXREGION: i32 = 3;

/// Exact multi-rectangle clipping region stored in canonical non-overlapping horizontal bands.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Region {
    rects: Vec<Rect>,
    bbox: Rect,
}

impl Region {
    /// Create an empty (`NULLREGION`) region.
    pub fn empty() -> Self {
        Self {
            rects: Vec::new(),
            bbox: Rect::default(),
        }
    }

    /// Win32 `CreateRectRgn`: normalizes reversed coordinates just like GDI.
    pub fn create_rect_rgn(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        let mut rgn = Self::empty();
        rgn.set_rect_rgn(left, top, right, bottom);
        rgn
    }

    /// Win32 `SetRectRgn`: replace this region with a single normalized rectangle.
    pub fn set_rect_rgn(&mut self, left: i32, top: i32, right: i32, bottom: i32) {
        let (l, r) = if left <= right {
            (left, right)
        } else {
            (right, left)
        };
        let (t, b) = if top <= bottom {
            (top, bottom)
        } else {
            (bottom, top)
        };
        self.rects.clear();
        if l < r && t < b {
            let rect = Rect::new(l, t, r, b);
            self.rects.push(rect);
            self.bbox = rect;
        } else {
            self.bbox = Rect::default();
        }
    }

    /// Return the Win32 region complexity code (`NULLREGION`, `SIMPLEREGION`, or `COMPLEXREGION`).
    #[inline]
    pub fn complexity(&self) -> i32 {
        match self.rects.len() {
            0 => NULLREGION,
            1 => SIMPLEREGION,
            _ => COMPLEXREGION,
        }
    }

    /// Non-overlapping canonical rectangles that compose this region.
    #[inline]
    pub fn rects(&self) -> &[Rect] {
        &self.rects
    }

    /// Win32 `GetRgnBox`: returns `(bounding_rect, complexity)`.
    #[inline]
    pub fn get_rgn_box(&self) -> (Rect, i32) {
        (self.bbox, self.complexity())
    }

    /// Win32 `OffsetRgn`: translate all rectangles by `(dx, dy)` and return complexity.
    pub fn offset_rgn(&mut self, dx: i32, dy: i32) -> i32 {
        if self.rects.is_empty() {
            return NULLREGION;
        }
        for r in &mut self.rects {
            *r = r.offset(dx, dy);
        }
        self.bbox = self.bbox.offset(dx, dy);
        self.complexity()
    }

    /// Win32 `PtInRegion`: returns `true` if `(x, y)` lies inside the region.
    pub fn pt_in_region(&self, x: i32, y: i32) -> bool {
        if self.rects.is_empty() || !self.bbox.contains_point(x, y) {
            return false;
        }
        self.rects.iter().any(|r| r.contains_point(x, y))
    }

    /// Win32 `RectInRegion`: returns `true` if any part of `rect` overlaps the region.
    pub fn rect_in_region(&self, rect: Rect) -> bool {
        if rect.is_empty() || self.rects.is_empty() || self.bbox.intersect(&rect).is_none() {
            return false;
        }
        self.rects.iter().any(|r| r.intersect(&rect).is_some())
    }

    /// Win32 `CombineRgn`: exact boolean combination of two regions.
    pub fn combine_rgn(src1: &Region, src2: Option<&Region>, mode: i32) -> (Region, i32) {
        if mode == RGN_COPY {
            let out = src1.clone();
            let c = out.complexity();
            return (out, c);
        }
        let Some(s2) = src2 else {
            return (Region::empty(), RGN_ERROR);
        };
        if !matches!(mode, RGN_AND | RGN_OR | RGN_XOR | RGN_DIFF) {
            return (Region::empty(), RGN_ERROR);
        }

        // Fast paths for empty operands.
        if src1.rects.is_empty() {
            let out = match mode {
                RGN_AND | RGN_DIFF => Region::empty(),
                RGN_OR | RGN_XOR => s2.clone(),
                _ => unreachable!(),
            };
            let c = out.complexity();
            return (out, c);
        }
        if s2.rects.is_empty() {
            let out = match mode {
                RGN_AND => Region::empty(),
                RGN_OR | RGN_XOR | RGN_DIFF => src1.clone(),
                _ => unreachable!(),
            };
            let c = out.complexity();
            return (out, c);
        }

        // Collect all unique Y boundaries from both regions.
        let mut ys = Vec::with_capacity((src1.rects.len() + s2.rects.len()) * 2);
        for r in &src1.rects {
            ys.push(r.top);
            ys.push(r.bottom);
        }
        for r in &s2.rects {
            ys.push(r.top);
            ys.push(r.bottom);
        }
        ys.sort_unstable();
        ys.dedup();

        // Build horizontal bands.
        let mut bands: Vec<(i32, i32, Vec<(i32, i32)>)> = Vec::new();
        let mut xs: Vec<i32> = Vec::new();
        let mut s1_spans: Vec<(i32, i32)> = Vec::new();
        let mut s2_spans: Vec<(i32, i32)> = Vec::new();

        for win in ys.windows(2) {
            let y0 = win[0];
            let y1 = win[1];
            if y0 >= y1 {
                continue;
            }
            s1_spans.clear();
            s2_spans.clear();
            xs.clear();

            for r in &src1.rects {
                if r.top <= y0 && r.bottom >= y1 {
                    s1_spans.push((r.left, r.right));
                    xs.push(r.left);
                    xs.push(r.right);
                }
            }
            for r in &s2.rects {
                if r.top <= y0 && r.bottom >= y1 {
                    s2_spans.push((r.left, r.right));
                    xs.push(r.left);
                    xs.push(r.right);
                }
            }
            if xs.is_empty() {
                continue;
            }
            xs.sort_unstable();
            xs.dedup();

            let mut out_spans: Vec<(i32, i32)> = Vec::new();
            for xw in xs.windows(2) {
                let x0 = xw[0];
                let x1 = xw[1];
                if x0 >= x1 {
                    continue;
                }
                let in1 = s1_spans.iter().any(|&(l, r)| l <= x0 && r >= x1);
                let in2 = s2_spans.iter().any(|&(l, r)| l <= x0 && r >= x1);
                let keep = match mode {
                    RGN_AND => in1 && in2,
                    RGN_OR => in1 || in2,
                    RGN_XOR => in1 ^ in2,
                    RGN_DIFF => in1 && !in2,
                    _ => false,
                };
                if keep {
                    if let Some(last) = out_spans.last_mut()
                        && last.1 == x0
                    {
                        last.1 = x1;
                    } else {
                        out_spans.push((x0, x1));
                    }
                }
            }

            if !out_spans.is_empty() {
                // Coalesce vertically adjacent bands with identical X spans.
                if let Some(prev) = bands.last_mut()
                    && prev.1 == y0
                    && prev.2 == out_spans
                {
                    prev.1 = y1;
                } else {
                    bands.push((y0, y1, out_spans));
                }
            }
        }

        let mut rects = Vec::new();
        for (y0, y1, spans) in bands {
            for (x0, x1) in spans {
                rects.push(Rect::new(x0, y0, x1, y1));
            }
        }

        let bbox = compute_bbox(&rects);
        let out = Region { rects, bbox };
        let c = out.complexity();
        (out, c)
    }

    /// Clip a rectangle against this region, yielding all non-empty intersection rectangles.
    pub fn clip_rect(&self, rect: Rect) -> Vec<Rect> {
        if rect.is_empty() || self.rects.is_empty() || self.bbox.intersect(&rect).is_none() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for r in &self.rects {
            if let Some(inter) = r.intersect(&rect) {
                out.push(inter);
            }
        }
        out
    }
}

fn compute_bbox(rects: &[Rect]) -> Rect {
    let mut iter = rects.iter();
    let Some(first) = iter.next() else {
        return Rect::default();
    };
    let mut acc = *first;
    for r in iter {
        acc = acc.union(r);
    }
    acc
}

fn clip_rect_to_region(rect: Rect, clip: Option<&Region>) -> Vec<Rect> {
    if rect.is_empty() {
        return Vec::new();
    }
    match clip {
        Some(rgn) => rgn.clip_rect(rect),
        None => vec![rect],
    }
}

// ============================================================================
// Standard Win32 ROP3 codes and BitBlt
// ============================================================================

pub const SRCCOPY: u32 = 0x00CC_0020;
pub const SRCPAINT: u32 = 0x00EE_0086;
pub const SRCAND: u32 = 0x0088_00C6;
pub const SRCINVERT: u32 = 0x0066_0046;
pub const SRCERASE: u32 = 0x0044_0328;
pub const NOTSRCCOPY: u32 = 0x0033_0008;
pub const NOTSRCERASE: u32 = 0x0011_00A6;
pub const MERGECOPY: u32 = 0x00C0_00CA;
pub const MERGEPAINT: u32 = 0x00BB_0226;
pub const PATCOPY: u32 = 0x00F0_0021;
pub const PATPAINT: u32 = 0x00FB_0A09;
pub const PATINVERT: u32 = 0x005A_0049;
pub const DSTINVERT: u32 = 0x0055_0009;
pub const BLACKNESS: u32 = 0x0000_0042;
pub const WHITENESS: u32 = 0x00FF_0062;

/// Returns `true` if the ROP3 code reads from the source surface.
#[inline]
pub const fn rop3_uses_source(rop: u32) -> bool {
    let code = ((rop >> 16) & 0xFF) as u8;
    // Bits (7,6,3,2) have S=1; bits (5,4,1,0) have S=0.
    ((code & 0xCC) >> 2) != (code & 0x33)
}

/// Evaluate any of the 256 Win32 ROP3 ternary raster operations on one 8-bit channel.
#[inline]
pub const fn eval_rop3_channel(rop: u32, pat: u8, src: u8, dst: u8) -> u8 {
    match rop {
        SRCCOPY => src,
        SRCPAINT => src | dst,
        SRCAND => src & dst,
        SRCINVERT => src ^ dst,
        SRCERASE => src & !dst,
        NOTSRCCOPY => !src,
        NOTSRCERASE => !(src | dst),
        MERGECOPY => pat & src,
        MERGEPAINT => !src | dst,
        PATCOPY => pat,
        PATPAINT => pat | !src | dst,
        PATINVERT => pat ^ dst,
        DSTINVERT => !dst,
        BLACKNESS => 0x00,
        WHITENESS => 0xFF,
        _ => {
            // Exact general 8-bit truth table evaluation for any ROP3 index in `rop >> 16`.
            let code = ((rop >> 16) & 0xFF) as u8;
            let mut out = 0u8;
            if (code & 0x80) != 0 {
                out |= pat & src & dst;
            }
            if (code & 0x40) != 0 {
                out |= pat & src & !dst;
            }
            if (code & 0x20) != 0 {
                out |= pat & !src & dst;
            }
            if (code & 0x10) != 0 {
                out |= pat & !src & !dst;
            }
            if (code & 0x08) != 0 {
                out |= !pat & src & dst;
            }
            if (code & 0x04) != 0 {
                out |= !pat & src & !dst;
            }
            if (code & 0x02) != 0 {
                out |= !pat & !src & dst;
            }
            if (code & 0x01) != 0 {
                out |= !pat & !src & !dst;
            }
            out
        }
    }
}

#[inline]
fn eval_rop3_rgba(rop: u32, pat: [u8; 4], src: [u8; 4], dst: [u8; 4]) -> [u8; 4] {
    if rop == SRCCOPY {
        return src;
    }
    let r = eval_rop3_channel(rop, pat[0], src[0], dst[0]);
    let g = eval_rop3_channel(rop, pat[1], src[1], dst[1]);
    let b = eval_rop3_channel(rop, pat[2], src[2], dst[2]);
    let a = match rop {
        PATCOPY => pat[3],
        BLACKNESS | WHITENESS => 255,
        _ => dst[3],
    };
    [r, g, b, a]
}

/// Win32 `BitBlt` between distinct surfaces (or pattern-only when `src` is `None`).
pub fn bit_blt(
    dst: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    width: i32,
    height: i32,
    src: Option<&DibSurface>,
    src_x: i32,
    src_y: i32,
    rop: u32,
    pattern_rgba: [u8; 4],
    clip: Option<&Region>,
) -> bool {
    if width <= 0 || height <= 0 {
        return true;
    }
    let uses_src = rop3_uses_source(rop);
    if uses_src && src.is_none() {
        return false;
    }

    let req = Rect::from_xywh(dst_x, dst_y, width, height);
    let Some(clamped) = req.intersect(&dst.bounds()) else {
        return true;
    };
    let clipped = clip_rect_to_region(clamped, clip);
    if clipped.is_empty() {
        return true;
    }

    let dx_to_sx = src_x - dst_x;
    let dy_to_sy = src_y - dst_y;

    for r in clipped {
        for y in r.top..r.bottom {
            let sy = y + dy_to_sy;
            for x in r.left..r.right {
                let sx = x + dx_to_sx;
                let s_px = if uses_src {
                    match src.and_then(|s| s.get_pixel_rgba(sx, sy)) {
                        Some(px) => px,
                        None => continue,
                    }
                } else {
                    [0, 0, 0, 255]
                };
                let d_px = dst.get_pixel_rgba(x, y).unwrap_or([0, 0, 0, 255]);
                let out = eval_rop3_rgba(rop, pattern_rgba, s_px, d_px);
                dst.set_pixel_rgba_raw(x, y, out);
            }
        }
        dst.mark_dirty(r);
    }
    true
}

/// Overlap-safe Win32 `BitBlt` when source and destination are the exact same `DibSurface`.
pub fn bit_blt_self(
    surface: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    width: i32,
    height: i32,
    src_x: i32,
    src_y: i32,
    rop: u32,
    pattern_rgba: [u8; 4],
    clip: Option<&Region>,
) -> bool {
    if width <= 0 || height <= 0 {
        return true;
    }
    if !rop3_uses_source(rop) {
        return bit_blt(
            surface,
            dst_x,
            dst_y,
            width,
            height,
            None,
            0,
            0,
            rop,
            pattern_rgba,
            clip,
        );
    }

    let req = Rect::from_xywh(dst_x, dst_y, width, height);
    let Some(clamped) = req.intersect(&surface.bounds()) else {
        return true;
    };
    let clipped = clip_rect_to_region(clamped, clip);
    if clipped.is_empty() {
        return true;
    }

    // Snapshot the source area covering `clamped` so overlapping regions never alias.
    let dx_to_sx = src_x - dst_x;
    let dy_to_sy = src_y - dst_y;
    let snap_w = clamped.width() as usize;
    let snap_h = clamped.height() as usize;
    let mut snapshot = vec![None; snap_w * snap_h];
    for ry in 0..snap_h {
        let sy = clamped.top + ry as i32 + dy_to_sy;
        for rx in 0..snap_w {
            let sx = clamped.left + rx as i32 + dx_to_sx;
            snapshot[ry * snap_w + rx] = surface.get_pixel_rgba(sx, sy);
        }
    }

    for r in clipped {
        for y in r.top..r.bottom {
            let ry = (y - clamped.top) as usize;
            for x in r.left..r.right {
                let rx = (x - clamped.left) as usize;
                let Some(s_px) = snapshot[ry * snap_w + rx] else {
                    continue;
                };
                let d_px = surface.get_pixel_rgba(x, y).unwrap_or([0, 0, 0, 255]);
                let out = eval_rop3_rgba(rop, pattern_rgba, s_px, d_px);
                surface.set_pixel_rgba_raw(x, y, out);
            }
        }
        surface.mark_dirty(r);
    }
    true
}

// ============================================================================
// StretchBlt (nearest-neighbor & bilinear HALFTONE)
// ============================================================================

/// Win32 `SetStretchBltMode` modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StretchMode {
    BlackOnWhite = 1,
    WhiteOnBlack = 2,
    ColorOnColor = 3,
    Halftone = 4,
}

impl StretchMode {
    pub fn from_i32(v: i32) -> Self {
        match v {
            1 => Self::BlackOnWhite,
            2 => Self::WhiteOnBlack,
            4 => Self::Halftone,
            _ => Self::ColorOnColor,
        }
    }
}

#[inline]
fn sample_nearest(
    src: &DibSurface,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    rel_x: i32,
    rel_y: i32,
    dst_w: i32,
    dst_h: i32,
) -> Option<[u8; 4]> {
    let sx = if src_w > 0 {
        src_x + ((rel_x as i64 * src_w as i64) / dst_w as i64) as i32
    } else {
        let abs_w = (-src_w) as i64;
        src_x + abs_w as i32 - 1 - ((rel_x as i64 * abs_w) / dst_w as i64) as i32
    };
    let sy = if src_h > 0 {
        src_y + ((rel_y as i64 * src_h as i64) / dst_h as i64) as i32
    } else {
        let abs_h = (-src_h) as i64;
        src_y + abs_h as i32 - 1 - ((rel_y as i64 * abs_h) / dst_h as i64) as i32
    };
    src.get_pixel_rgba(sx, sy)
}

#[inline]
fn sample_bilinear(
    src: &DibSurface,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    rel_x: i32,
    rel_y: i32,
    dst_w: i32,
    dst_h: i32,
) -> Option<[u8; 4]> {
    // 16.16 fixed-point source coordinate mapped across [0, abs_src - 1].
    let abs_sw = src_w.unsigned_abs() as i64;
    let abs_sh = src_h.unsigned_abs() as i64;
    if abs_sw == 0 || abs_sh == 0 {
        return None;
    }

    let fx = if dst_w <= 1 || abs_sw == 1 {
        0i64
    } else {
        ((rel_x as i64) * ((abs_sw - 1) << 16)) / ((dst_w - 1) as i64)
    };
    let fy = if dst_h <= 1 || abs_sh == 1 {
        0i64
    } else {
        ((rel_y as i64) * ((abs_sh - 1) << 16)) / ((dst_h - 1) as i64)
    };

    let fx = if src_w < 0 {
        ((abs_sw - 1) << 16) - fx
    } else {
        fx
    };
    let fy = if src_h < 0 {
        ((abs_sh - 1) << 16) - fy
    } else {
        fy
    };

    let x0 = src_x + (fx >> 16) as i32;
    let y0 = src_y + (fy >> 16) as i32;
    let x1 = (x0 + 1).min(src_x + abs_sw as i32 - 1);
    let y1 = (y0 + 1).min(src_y + abs_sh as i32 - 1);
    let wx = ((fx & 0xFFFF) >> 8) as u32; // 0..=255
    let wy = ((fy & 0xFFFF) >> 8) as u32; // 0..=255
    let inv_wx = 256 - wx;
    let inv_wy = 256 - wy;

    let p00 = src.get_pixel_rgba(x0, y0)?;
    let p10 = src.get_pixel_rgba(x1, y0).unwrap_or(p00);
    let p01 = src.get_pixel_rgba(x0, y1).unwrap_or(p00);
    let p11 = src.get_pixel_rgba(x1, y1).unwrap_or(p00);

    let mut out = [0u8; 4];
    for c in 0..4 {
        let top = p00[c] as u32 * inv_wx + p10[c] as u32 * wx;
        let bot = p01[c] as u32 * inv_wx + p11[c] as u32 * wx;
        let val = (top * inv_wy + bot * wy + 32768) >> 16;
        out[c] = val.min(255) as u8;
    }
    Some(out)
}

/// Win32 `StretchBlt` supporting nearest-neighbor and bilinear `HALFTONE` modes, clipped to `Region`.
#[allow(clippy::too_many_arguments)]
pub fn stretch_blt(
    dst: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src: Option<&DibSurface>,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    rop: u32,
    mode: StretchMode,
    pattern_rgba: [u8; 4],
    clip: Option<&Region>,
) -> bool {
    if dst_w == 0 || dst_h == 0 {
        return true;
    }
    let uses_src = rop3_uses_source(rop);
    if uses_src && (src.is_none() || src_w == 0 || src_h == 0) {
        return false;
    }

    // Normalize negative destination width/height into flip flags.
    let (norm_dx, abs_dw, flip_x) = if dst_w > 0 {
        (dst_x, dst_w, false)
    } else {
        (dst_x + dst_w, -dst_w, true)
    };
    let (norm_dy, abs_dh, flip_y) = if dst_h > 0 {
        (dst_y, dst_h, false)
    } else {
        (dst_y + dst_h, -dst_h, true)
    };
    let eff_sw = if flip_x { -src_w } else { src_w };
    let eff_sh = if flip_y { -src_h } else { src_h };

    let req = Rect::from_xywh(norm_dx, norm_dy, abs_dw, abs_dh);
    let Some(clamped) = req.intersect(&dst.bounds()) else {
        return true;
    };
    let clipped = clip_rect_to_region(clamped, clip);
    if clipped.is_empty() {
        return true;
    }

    for r in clipped {
        for y in r.top..r.bottom {
            let rel_y = y - norm_dy;
            for x in r.left..r.right {
                let rel_x = x - norm_dx;
                let s_px = if uses_src {
                    let s = src.expect("checked above");
                    let sampled = match mode {
                        StretchMode::Halftone => {
                            sample_bilinear(s, src_x, src_y, eff_sw, eff_sh, rel_x, rel_y, abs_dw, abs_dh)
                        }
                        _ => {
                            sample_nearest(s, src_x, src_y, eff_sw, eff_sh, rel_x, rel_y, abs_dw, abs_dh)
                        }
                    };
                    match sampled {
                        Some(px) => px,
                        None => continue,
                    }
                } else {
                    [0, 0, 0, 255]
                };
                let d_px = dst.get_pixel_rgba(x, y).unwrap_or([0, 0, 0, 255]);
                let out = eval_rop3_rgba(rop, pattern_rgba, s_px, d_px);
                dst.set_pixel_rgba_raw(x, y, out);
            }
        }
        dst.mark_dirty(r);
    }
    true
}

/// Overlap-safe `StretchBlt` when source and destination are the same `DibSurface`.
#[allow(clippy::too_many_arguments)]
pub fn stretch_blt_self(
    surface: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    rop: u32,
    mode: StretchMode,
    pattern_rgba: [u8; 4],
    clip: Option<&Region>,
) -> bool {
    if !rop3_uses_source(rop) {
        return stretch_blt(
            surface,
            dst_x,
            dst_y,
            dst_w,
            dst_h,
            None,
            0,
            0,
            0,
            0,
            rop,
            mode,
            pattern_rgba,
            clip,
        );
    }
    let snapshot = surface.clone();
    stretch_blt(
        surface,
        dst_x,
        dst_y,
        dst_w,
        dst_h,
        Some(&snapshot),
        src_x,
        src_y,
        src_w,
        src_h,
        rop,
        mode,
        pattern_rgba,
        clip,
    )
}

// ============================================================================
// msimg32.dll: AlphaBlend, TransparentBlt, GradientFill
// ============================================================================

/// `BLENDFUNCTION.BlendOp`: source over destination.
pub const AC_SRC_OVER: u8 = 0x00;

/// `BLENDFUNCTION.AlphaFormat`: source has premultiplied per-pixel alpha.
pub const AC_SRC_ALPHA: u8 = 0x01;

/// Win32 `BLENDFUNCTION` for `AlphaBlend`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlendFunction {
    pub blend_op: u8,
    pub blend_flags: u8,
    pub source_constant_alpha: u8,
    pub alpha_format: u8,
}

impl BlendFunction {
    #[inline]
    pub const fn src_over(source_constant_alpha: u8, use_src_alpha: bool) -> Self {
        Self {
            blend_op: AC_SRC_OVER,
            blend_flags: 0,
            source_constant_alpha,
            alpha_format: if use_src_alpha { AC_SRC_ALPHA } else { 0 },
        }
    }
}

/// Exact Win32 `AlphaBlend` pixel combiner using integer Porter-Duff math:
/// `(src * sca + dst * (255 - sa)) / 255`.
#[inline]
pub fn blend_pixel_porter_duff(src: [u8; 4], dst: [u8; 4], blend: BlendFunction) -> [u8; 4] {
    let sca = blend.source_constant_alpha as u32;
    if (blend.alpha_format & AC_SRC_ALPHA) != 0 {
        let sa = (src[3] as u32 * sca) / 255;
        let inv_sa = 255 - sa;
        let r = ((src[0] as u32 * sca + dst[0] as u32 * inv_sa) / 255).min(255) as u8;
        let g = ((src[1] as u32 * sca + dst[1] as u32 * inv_sa) / 255).min(255) as u8;
        let b = ((src[2] as u32 * sca + dst[2] as u32 * inv_sa) / 255).min(255) as u8;
        let a = ((src[3] as u32 * sca + dst[3] as u32 * inv_sa) / 255).min(255) as u8;
        [r, g, b, a]
    } else {
        let inv_sca = 255 - sca;
        let r = ((src[0] as u32 * sca + dst[0] as u32 * inv_sca) / 255).min(255) as u8;
        let g = ((src[1] as u32 * sca + dst[1] as u32 * inv_sca) / 255).min(255) as u8;
        let b = ((src[2] as u32 * sca + dst[2] as u32 * inv_sca) / 255).min(255) as u8;
        let a = ((255 * sca + dst[3] as u32 * inv_sca) / 255).min(255) as u8;
        [r, g, b, a]
    }
}

/// Win32 `msimg32!AlphaBlend` with scaling and `Region` clipping.
#[allow(clippy::too_many_arguments)]
pub fn alpha_blend(
    dst: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src: &DibSurface,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    blend: BlendFunction,
    clip: Option<&Region>,
) -> bool {
    if blend.blend_op != AC_SRC_OVER || dst_w <= 0 || dst_h <= 0 || src_w <= 0 || src_h <= 0 {
        return false;
    }
    if src_x < 0
        || src_y < 0
        || src_x.saturating_add(src_w) > src.width() as i32
        || src_y.saturating_add(src_h) > src.height() as i32
    {
        return false;
    }

    let req = Rect::from_xywh(dst_x, dst_y, dst_w, dst_h);
    let Some(clamped) = req.intersect(&dst.bounds()) else {
        return true;
    };
    let clipped = clip_rect_to_region(clamped, clip);
    if clipped.is_empty() {
        return true;
    }

    let use_scale = src_w != dst_w || src_h != dst_h;
    for r in clipped {
        for y in r.top..r.bottom {
            let rel_y = y - dst_y;
            for x in r.left..r.right {
                let rel_x = x - dst_x;
                let s_px = if use_scale {
                    match sample_bilinear(src, src_x, src_y, src_w, src_h, rel_x, rel_y, dst_w, dst_h)
                    {
                        Some(px) => px,
                        None => continue,
                    }
                } else {
                    match src.get_pixel_rgba(src_x + rel_x, src_y + rel_y) {
                        Some(px) => px,
                        None => continue,
                    }
                };
                let d_px = dst.get_pixel_rgba(x, y).unwrap_or([0, 0, 0, 255]);
                let out = blend_pixel_porter_duff(s_px, d_px, blend);
                dst.set_pixel_rgba_raw(x, y, out);
            }
        }
        dst.mark_dirty(r);
    }
    true
}

/// Overlap-safe `AlphaBlend` when source and destination are the same `DibSurface`.
#[allow(clippy::too_many_arguments)]
pub fn alpha_blend_self(
    surface: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    blend: BlendFunction,
    clip: Option<&Region>,
) -> bool {
    let snapshot = surface.clone();
    alpha_blend(
        surface, dst_x, dst_y, dst_w, dst_h, &snapshot, src_x, src_y, src_w, src_h, blend, clip,
    )
}

/// Win32 `msimg32!TransparentBlt`: chroma-key transparency with scaling and `Region` clipping.
#[allow(clippy::too_many_arguments)]
pub fn transparent_blt(
    dst: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src: &DibSurface,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    cr_transparent: ColorRef,
    clip: Option<&Region>,
) -> bool {
    if dst_w <= 0 || dst_h <= 0 || src_w <= 0 || src_h <= 0 {
        return false;
    }
    let key = cr_transparent & 0x00FF_FFFF;
    let req = Rect::from_xywh(dst_x, dst_y, dst_w, dst_h);
    let Some(clamped) = req.intersect(&dst.bounds()) else {
        return true;
    };
    let clipped = clip_rect_to_region(clamped, clip);
    if clipped.is_empty() {
        return true;
    }

    for r in clipped {
        for y in r.top..r.bottom {
            let rel_y = y - dst_y;
            for x in r.left..r.right {
                let rel_x = x - dst_x;
                let Some(s_px) =
                    sample_nearest(src, src_x, src_y, src_w, src_h, rel_x, rel_y, dst_w, dst_h)
                else {
                    continue;
                };
                if rgba_to_colorref(s_px) != key {
                    dst.set_pixel_rgba_raw(x, y, [s_px[0], s_px[1], s_px[2], 255]);
                }
            }
        }
        dst.mark_dirty(r);
    }
    true
}

/// Overlap-safe `TransparentBlt` when source and destination are the same `DibSurface`.
#[allow(clippy::too_many_arguments)]
pub fn transparent_blt_self(
    surface: &mut DibSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    cr_transparent: ColorRef,
    clip: Option<&Region>,
) -> bool {
    let snapshot = surface.clone();
    transparent_blt(
        surface,
        dst_x,
        dst_y,
        dst_w,
        dst_h,
        &snapshot,
        src_x,
        src_y,
        src_w,
        src_h,
        cr_transparent,
        clip,
    )
}

/// `GradientFill` modes (`msimg32.dll`).
pub const GRADIENT_FILL_RECT_H: u32 = 0x0000_0000;
pub const GRADIENT_FILL_RECT_V: u32 = 0x0000_0001;
pub const GRADIENT_FILL_TRIANGLE: u32 = 0x0000_0002;

/// Win32 `TRIVERTEX` with 16-bit color channels (`0x0000..=0xFF00`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TriVertex {
    pub x: i32,
    pub y: i32,
    pub red: u16,
    pub green: u16,
    pub blue: u16,
    pub alpha: u16,
}

impl TriVertex {
    /// Construct a `TRIVERTEX` from 8-bit RGBA components (shifted into the high byte per Win32).
    #[inline]
    pub const fn from_rgba8(x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) -> Self {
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GradientRect {
    pub upper_left: u32,
    pub lower_right: u32,
}

/// Win32 `GRADIENT_TRIANGLE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GradientTriangle {
    pub vertex1: u32,
    pub vertex2: u32,
    pub vertex3: u32,
}

/// Mesh payload for `gradient_fill`.
#[derive(Debug, Clone, Copy)]
pub enum GradientMesh<'a> {
    Rects(&'a [GradientRect]),
    Triangles(&'a [GradientTriangle]),
}

/// Win32 `msimg32!GradientFill`: horizontal rect, vertical rect, and barycentric triangle shading.
pub fn gradient_fill(
    dst: &mut DibSurface,
    vertices: &[TriVertex],
    mesh: GradientMesh<'_>,
    mode: u32,
    clip: Option<&Region>,
) -> bool {
    match (mode, mesh) {
        (GRADIENT_FILL_RECT_H | GRADIENT_FILL_RECT_V, GradientMesh::Rects(rects)) => {
            let horizontal = mode == GRADIENT_FILL_RECT_H;
            for gr in rects {
                let (Some(&v0), Some(&v1)) = (
                    vertices.get(gr.upper_left as usize),
                    vertices.get(gr.lower_right as usize),
                ) else {
                    return false;
                };
                let (x0, x1, vx0, vx1) = if v0.x <= v1.x {
                    (v0.x, v1.x, v0, v1)
                } else {
                    (v1.x, v0.x, v1, v0)
                };
                let (y0, y1, vy0, vy1) = if v0.y <= v1.y {
                    (v0.y, v1.y, v0, v1)
                } else {
                    (v1.y, v0.y, v1, v0)
                };
                let req = Rect::new(x0, y0, x1, y1);
                let Some(clamped) = req.intersect(&dst.bounds()) else {
                    continue;
                };
                let clipped = clip_rect_to_region(clamped, clip);
                let span = if horizontal {
                    (x1 - x0).max(1) as i64
                } else {
                    (y1 - y0).max(1) as i64
                };
                let (start_v, end_v) = if horizontal { (vx0, vx1) } else { (vy0, vy1) };

                for r in clipped {
                    for y in r.top..r.bottom {
                        for x in r.left..r.right {
                            let pos = if horizontal {
                                (x - x0) as i64
                            } else {
                                (y - y0) as i64
                            };
                            let denom = if span > 1 { span - 1 } else { 1 };
                            let interp = |c0: u16, c1: u16| -> u8 {
                                let a = c0 as i64;
                                let b = c1 as i64;
                                let v16 = a + ((b - a) * pos) / denom;
                                (v16.clamp(0, 0xFFFF) >> 8) as u8
                            };
                            let px = [
                                interp(start_v.red, end_v.red),
                                interp(start_v.green, end_v.green),
                                interp(start_v.blue, end_v.blue),
                                interp(start_v.alpha, end_v.alpha),
                            ];
                            dst.set_pixel_rgba_raw(x, y, px);
                        }
                    }
                    dst.mark_dirty(r);
                }
            }
            true
        }
        (GRADIENT_FILL_TRIANGLE, GradientMesh::Triangles(tris)) => {
            for tri in tris {
                let (Some(&v0), Some(&v1), Some(&v2)) = (
                    vertices.get(tri.vertex1 as usize),
                    vertices.get(tri.vertex2 as usize),
                    vertices.get(tri.vertex3 as usize),
                ) else {
                    return false;
                };
                rasterize_gradient_triangle(dst, v0, v1, v2, clip);
            }
            true
        }
        _ => false,
    }
}

#[inline]
fn edge_fn(ax: i64, ay: i64, bx: i64, by: i64, px: i64, py: i64) -> i64 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

fn rasterize_gradient_triangle(
    dst: &mut DibSurface,
    v0: TriVertex,
    v1: TriVertex,
    v2: TriVertex,
    clip: Option<&Region>,
) {
    let area = edge_fn(
        v0.x as i64,
        v0.y as i64,
        v1.x as i64,
        v1.y as i64,
        v2.x as i64,
        v2.y as i64,
    );
    if area == 0 {
        return;
    }

    // Ensure consistent winding so inside tests are always `>= 0`.
    let (a, b, c, area_pos) = if area > 0 {
        (v0, v1, v2, area)
    } else {
        (v0, v2, v1, -area)
    };

    let min_x = a.x.min(b.x).min(c.x);
    let max_x = a.x.max(b.x).max(c.x);
    let min_y = a.y.min(b.y).min(c.y);
    let max_y = a.y.max(b.y).max(c.y);

    let bbox = Rect::new(min_x, min_y, max_x.saturating_add(1), max_y.saturating_add(1));
    let Some(clamped) = bbox.intersect(&dst.bounds()) else {
        return;
    };
    let clipped = clip_rect_to_region(clamped, clip);
    if clipped.is_empty() {
        return;
    }

    for r in clipped {
        let mut wrote_any = false;
        for y in r.top..r.bottom {
            for x in r.left..r.right {
                let px = x as i64;
                let py = y as i64;
                let w0 = edge_fn(b.x as i64, b.y as i64, c.x as i64, c.y as i64, px, py);
                let w1 = edge_fn(c.x as i64, c.y as i64, a.x as i64, a.y as i64, px, py);
                let w2 = edge_fn(a.x as i64, a.y as i64, b.x as i64, b.y as i64, px, py);
                if w0 >= 0 && w1 >= 0 && w2 >= 0 {
                    let interp = |c0: u16, c1: u16, c2: u16| -> u8 {
                        let num = w0 * c0 as i64 + w1 * c1 as i64 + w2 * c2 as i64;
                        let v16 = (num + area_pos / 2) / area_pos;
                        (v16.clamp(0, 0xFFFF) >> 8) as u8
                    };
                    let color = [
                        interp(a.red, b.red, c.red),
                        interp(a.green, b.green, c.green),
                        interp(a.blue, b.blue, c.blue),
                        interp(a.alpha, b.alpha, c.alpha),
                    ];
                    dst.set_pixel_rgba_raw(x, y, color);
                    wrote_any = true;
                }
            }
        }
        if wrote_any {
            dst.mark_dirty(r);
        }
    }
}
