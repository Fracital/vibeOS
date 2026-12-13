//! NT 5.1 GDI scanline-span region engine (`ntgdi/gre/rgnobj.{hxx,cxx}`, `region.hxx`).
//!
//! Represents 2D regions as canonical, sorted, non-overlapping horizontal scanline
//! bands (`Scan`), each holding sorted disjoint `[left, right)` spans. Adjacent
//! bands with identical span lists are coalesced so `NULLREGION`, `SIMPLEREGION`,
//! and `COMPLEXREGION` classification and region equality are exact.

use alloc::vec;
use alloc::vec::Vec;

/// Return value indicating a region operation error.
pub const ERROR: i32 = 0;
/// Empty region (no spans).
pub const NULLREGION: i32 = 1;
/// Single axis-aligned rectangle region.
pub const SIMPLEREGION: i32 = 2;
/// Multi-rectangle / multi-scanline region.
pub const COMPLEXREGION: i32 = 3;

/// `CombineRgn` mode: intersection of `src1` and `src2`.
pub const RGN_AND: i32 = 1;
/// `CombineRgn` mode: union of `src1` and `src2`.
pub const RGN_OR: i32 = 2;
/// `CombineRgn` mode: symmetric difference of `src1` and `src2`.
pub const RGN_XOR: i32 = 3;
/// `CombineRgn` mode: `src1` minus `src2`.
pub const RGN_DIFF: i32 = 4;
/// `CombineRgn` mode: copy `src1`.
pub const RGN_COPY: i32 = 5;

/// `RGNOBJ::bInside(POINTL*)` return code when the point is outside.
pub const REGION_POINT_OUTSIDE: i32 = 1;
/// `RGNOBJ::bInside(POINTL*)` return code when the point is inside.
pub const REGION_POINT_INSIDE: i32 = 2;

/// `RGNOBJ::bInside(RECTL*)` return code when the rectangle does not intersect.
pub const REGION_RECT_OUTSIDE: i32 = 1;
/// `RGNOBJ::bInside(RECTL*)` return code when the rectangle intersects.
pub const REGION_RECT_INTERSECT: i32 = 2;

/// Minimum valid 28-bit signed screen coordinate in NT 5.1 (`region.hxx`).
pub const MIN_REGION_COORD: i32 = -0x0800_0000;
/// Maximum valid 28-bit signed screen coordinate in NT 5.1 (`region.hxx`).
pub const MAX_REGION_COORD: i32 = 0x07FF_FFFF;

/// NT 5.1 `gafjRgnOp` truth table indexed by combine mode (`rgnobj.cxx`).
///
/// Bit 0 (0x01): neither in src1 nor src2.
/// Bit 1 (0x02): in src2 only.
/// Bit 2 (0x04): in src1 only.
/// Bit 3 (0x08): in both src1 and src2.
const GAFJ_RGN_OP: [u8; 5] = [
    0x00, // unused (0)
    0x08, // RGN_AND
    0x0E, // RGN_OR
    0x06, // RGN_XOR
    0x04, // RGN_DIFF
];

/// Errors returned by region operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegionError {
    /// Coordinate overflow outside NT 5.1 28-bit device space.
    ArithmeticOverflow,
    /// Invalid `CombineRgn` mode value.
    InvalidMode,
}

/// Region complexity classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum RgnComplexity {
    Error = ERROR,
    Null = NULLREGION,
    Simple = SIMPLEREGION,
    Complex = COMPLEXREGION,
}

/// Boolean combination mode for `CombineRgn`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum CombineMode {
    And = RGN_AND,
    Or = RGN_OR,
    Xor = RGN_XOR,
    Diff = RGN_DIFF,
    Copy = RGN_COPY,
}

impl CombineMode {
    /// Converts a raw Win32 `RGN_*` integer constant into a `CombineMode`.
    pub fn from_i32(mode: i32) -> Option<Self> {
        match mode {
            RGN_AND => Some(Self::And),
            RGN_OR => Some(Self::Or),
            RGN_XOR => Some(Self::Xor),
            RGN_DIFF => Some(Self::Diff),
            RGN_COPY => Some(Self::Copy),
            _ => None,
        }
    }

    /// Returns the NT 5.1 `gafjRgnOp` truth-table byte for boolean modes.
    pub const fn truth_table(self) -> u8 {
        match self {
            Self::And => GAFJ_RGN_OP[1],
            Self::Or => GAFJ_RGN_OP[2],
            Self::Xor => GAFJ_RGN_OP[3],
            Self::Diff => GAFJ_RGN_OP[4],
            Self::Copy => 0x0C,
        }
    }
}

/// 2D integer point (`POINTL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PointL {
    pub x: i32,
    pub y: i32,
}

impl PointL {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Half-open 2D integer rectangle (`RECTL`): `[left, right) x [top, bottom)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RectL {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl RectL {
    pub const EMPTY: Self = Self {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };

    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    /// Returns a normalized rectangle with `left <= right` and `top <= bottom`.
    pub const fn normalized(self) -> Self {
        let (left, right) = if self.left <= self.right {
            (self.left, self.right)
        } else {
            (self.right, self.left)
        };
        let (top, bottom) = if self.top <= self.bottom {
            (self.top, self.bottom)
        } else {
            (self.bottom, self.top)
        };
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }

    pub const fn width(self) -> i32 {
        if self.right > self.left {
            self.right - self.left
        } else {
            0
        }
    }

    pub const fn height(self) -> i32 {
        if self.bottom > self.top {
            self.bottom - self.top
        } else {
            0
        }
    }

    pub const fn contains_point(self, pt: PointL) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }

    pub const fn contains_rect(self, other: Self) -> bool {
        !other.is_empty()
            && self.left <= other.left
            && self.right >= other.right
            && self.top <= other.top
            && self.bottom >= other.bottom
    }

    pub const fn intersects(self, other: Self) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.left < other.right
            && self.right > other.left
            && self.top < other.bottom
            && self.bottom > other.top
    }

    pub fn intersect(self, other: Self) -> Self {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        if left >= right || top >= bottom {
            Self::EMPTY
        } else {
            Self {
                left,
                top,
                right,
                bottom,
            }
        }
    }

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

    pub fn offset(self, dx: i32, dy: i32) -> Self {
        if self.is_empty() {
            return Self::EMPTY;
        }
        Self {
            left: self.left.wrapping_add(dx),
            top: self.top.wrapping_add(dy),
            right: self.right.wrapping_add(dx),
            bottom: self.bottom.wrapping_add(dy),
        }
    }
}

/// Half-open horizontal span `[left, right)` within a scanline band.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub left: i32,
    pub right: i32,
}

impl Span {
    pub const fn new(left: i32, right: i32) -> Self {
        Self { left, right }
    }
}

/// Horizontal band `[y_top, y_bottom)` containing sorted disjoint x-spans.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scan {
    pub y_top: i32,
    pub y_bottom: i32,
    pub spans: Vec<Span>,
}

/// NT 5.1 scanline-span region (`RGNOBJ` / `REGION`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgnObj {
    scans: Vec<Scan>,
    bounds: RectL,
}

impl Default for RgnObj {
    fn default() -> Self {
        Self::new_empty()
    }
}

#[inline]
fn is_valid_coord(v: i32) -> bool {
    (MIN_REGION_COORD..=MAX_REGION_COORD).contains(&v)
}

impl RgnObj {
    /// Creates an empty (`NULLREGION`) region.
    pub fn new_empty() -> Self {
        Self {
            scans: Vec::new(),
            bounds: RectL::EMPTY,
        }
    }

    /// Creates a region from a single rectangle (`vSet(RECTL*)`).
    pub fn from_rect(rect: RectL) -> Self {
        if rect.is_empty() {
            return Self::new_empty();
        }
        Self {
            scans: vec![Scan {
                y_top: rect.top,
                y_bottom: rect.bottom,
                spans: vec![Span::new(rect.left, rect.right)],
            }],
            bounds: rect,
        }
    }

    /// Creates a region as the union of a slice of rectangles (`bSet(cRect, prcl)`).
    pub fn from_rects(rects: &[RectL]) -> Self {
        let mut acc = Self::new_empty();
        for &r in rects {
            if !r.is_empty() {
                let single = Self::from_rect(r);
                let mut next = Self::new_empty();
                next.combine_rgn(&acc, &single, CombineMode::Or);
                acc = next;
            }
        }
        acc
    }

    /// Resets this region to `NULLREGION` (`vSet()`).
    pub fn set_empty(&mut self) {
        self.scans.clear();
        self.bounds = RectL::EMPTY;
    }

    /// Replaces this region with a single rectangle (`vSet(RECTL*)`).
    pub fn set_rect(&mut self, rect: RectL) {
        if rect.is_empty() {
            self.set_empty();
            return;
        }
        self.scans.clear();
        self.scans.push(Scan {
            y_top: rect.top,
            y_bottom: rect.bottom,
            spans: vec![Span::new(rect.left, rect.right)],
        });
        self.bounds = rect;
    }

    /// Returns `true` if this region is empty (`NULLREGION`).
    pub fn is_empty(&self) -> bool {
        self.scans.is_empty()
    }

    /// Returns the canonical horizontal scanline bands.
    pub fn scans(&self) -> &[Scan] {
        &self.scans
    }

    /// Returns the NT 5.1 region complexity constant (`NULLREGION`, `SIMPLEREGION`, `COMPLEXREGION`).
    pub fn complexity(&self) -> i32 {
        if self.scans.is_empty() {
            NULLREGION
        } else if self.scans.len() == 1 && self.scans[0].spans.len() == 1 {
            SIMPLEREGION
        } else {
            COMPLEXREGION
        }
    }

    /// Returns the typed complexity enum.
    pub fn complexity_kind(&self) -> RgnComplexity {
        match self.complexity() {
            NULLREGION => RgnComplexity::Null,
            SIMPLEREGION => RgnComplexity::Simple,
            _ => RgnComplexity::Complex,
        }
    }

    /// Returns `(complexity, bounding_box)` matching Win32 `GetRgnBox`.
    pub fn get_rgn_box(&self) -> (i32, RectL) {
        (self.complexity(), self.bounds)
    }

    /// Returns the tight bounding box (`vGet_rcl`).
    pub const fn bounds(&self) -> RectL {
        self.bounds
    }

    /// Returns `true` if `(x, y)` lies inside the region (`PtInRegion`).
    pub fn pt_in_region(&self, x: i32, y: i32) -> bool {
        self.b_inside_point(PointL::new(x, y)) == REGION_POINT_INSIDE
    }

    /// NT 5.1 `RGNOBJ::bInside(POINTL*)` returning `REGION_POINT_INSIDE` or `REGION_POINT_OUTSIDE`.
    pub fn b_inside_point(&self, pt: PointL) -> i32 {
        if !self.bounds.contains_point(pt) {
            return REGION_POINT_OUTSIDE;
        }
        for scan in &self.scans {
            if scan.y_top > pt.y {
                return REGION_POINT_OUTSIDE;
            }
            if scan.y_bottom > pt.y {
                for span in &scan.spans {
                    if pt.x < span.left {
                        return REGION_POINT_OUTSIDE;
                    }
                    if pt.x < span.right {
                        return REGION_POINT_INSIDE;
                    }
                }
                return REGION_POINT_OUTSIDE;
            }
        }
        REGION_POINT_OUTSIDE
    }

    /// Returns `true` if any part of `rect` intersects the region (`RectInRegion`).
    pub fn rect_in_region(&self, rect: RectL) -> bool {
        self.b_inside_rect(rect) == REGION_RECT_INTERSECT
    }

    /// NT 5.1 `RGNOBJ::bInside(RECTL*)` returning `REGION_RECT_INTERSECT` or `REGION_RECT_OUTSIDE`.
    pub fn b_inside_rect(&self, rect: RectL) -> i32 {
        let rect = rect.normalized();
        if !self.bounds.intersects(rect) {
            return REGION_RECT_OUTSIDE;
        }
        for scan in &self.scans {
            if scan.y_bottom <= rect.top {
                continue;
            }
            if scan.y_top >= rect.bottom {
                break;
            }
            for span in &scan.spans {
                if span.right <= rect.left {
                    continue;
                }
                if span.left < rect.right {
                    return REGION_RECT_INTERSECT;
                }
                break;
            }
        }
        REGION_RECT_OUTSIDE
    }

    /// Translates the region by `(dx, dy)` (`RGNOBJ::bOffset` / `OffsetRgn`).
    ///
    /// Returns the new region complexity or `RegionError::ArithmeticOverflow` if
    /// the resulting bounding box leaves NT 5.1's 28-bit signed device range.
    pub fn offset_rgn(&mut self, dx: i32, dy: i32) -> Result<i32, RegionError> {
        if self.scans.is_empty() {
            return Ok(NULLREGION);
        }
        if dx == 0 && dy == 0 {
            return Ok(self.complexity());
        }

        let new_left = self
            .bounds
            .left
            .checked_add(dx)
            .ok_or(RegionError::ArithmeticOverflow)?;
        let new_right = self
            .bounds
            .right
            .checked_add(dx)
            .ok_or(RegionError::ArithmeticOverflow)?;
        let new_top = self
            .bounds
            .top
            .checked_add(dy)
            .ok_or(RegionError::ArithmeticOverflow)?;
        let new_bottom = self
            .bounds
            .bottom
            .checked_add(dy)
            .ok_or(RegionError::ArithmeticOverflow)?;

        if !is_valid_coord(new_left)
            || !is_valid_coord(new_right)
            || !is_valid_coord(new_top)
            || !is_valid_coord(new_bottom)
        {
            return Err(RegionError::ArithmeticOverflow);
        }

        self.bounds = RectL::new(new_left, new_top, new_right, new_bottom);
        for scan in &mut self.scans {
            scan.y_top += dy;
            scan.y_bottom += dy;
            for span in &mut scan.spans {
                span.left += dx;
                span.right += dx;
            }
        }
        Ok(self.complexity())
    }

    /// Returns `true` if two regions represent the exact same point set (`RGNOBJ::bEqual`).
    pub fn equal_rgn(&self, other: &Self) -> bool {
        self.bounds == other.bounds && self.scans == other.scans
    }

    /// Enumerates all rectangles in top-to-bottom, left-to-right scanline order.
    pub fn rects(&self) -> Vec<RectL> {
        let mut out = Vec::new();
        for scan in &self.scans {
            for span in &scan.spans {
                out.push(RectL::new(span.left, scan.y_top, span.right, scan.y_bottom));
            }
        }
        out
    }

    /// Combines `src1` and `src2` into `self` using `mode` (`RGNOBJ::iCombine` / `CombineRgn`).
    ///
    /// Returns the resulting region complexity (`NULLREGION`, `SIMPLEREGION`, `COMPLEXREGION`).
    pub fn combine_rgn(&mut self, src1: &Self, src2: &Self, mode: CombineMode) -> i32 {
        match mode {
            CombineMode::Copy => {
                self.scans = src1.scans.clone();
                self.bounds = src1.bounds;
                return self.complexity();
            }
            CombineMode::And => {
                if src1.is_empty() || src2.is_empty() || !src1.bounds.intersects(src2.bounds) {
                    self.set_empty();
                    return NULLREGION;
                }
                if src1.complexity() == SIMPLEREGION && src2.complexity() == SIMPLEREGION {
                    self.set_rect(src1.bounds.intersect(src2.bounds));
                    return self.complexity();
                }
                if src1.complexity() == SIMPLEREGION && src1.bounds.contains_rect(src2.bounds) {
                    self.scans = src2.scans.clone();
                    self.bounds = src2.bounds;
                    return self.complexity();
                }
                if src2.complexity() == SIMPLEREGION && src2.bounds.contains_rect(src1.bounds) {
                    self.scans = src1.scans.clone();
                    self.bounds = src1.bounds;
                    return self.complexity();
                }
            }
            CombineMode::Or => {
                if src1.is_empty() {
                    self.scans = src2.scans.clone();
                    self.bounds = src2.bounds;
                    return self.complexity();
                }
                if src2.is_empty() {
                    self.scans = src1.scans.clone();
                    self.bounds = src1.bounds;
                    return self.complexity();
                }
                if src1.complexity() == SIMPLEREGION && src1.bounds.contains_rect(src2.bounds) {
                    self.scans = src1.scans.clone();
                    self.bounds = src1.bounds;
                    return self.complexity();
                }
                if src2.complexity() == SIMPLEREGION && src2.bounds.contains_rect(src1.bounds) {
                    self.scans = src2.scans.clone();
                    self.bounds = src2.bounds;
                    return self.complexity();
                }
            }
            CombineMode::Diff => {
                if src1.is_empty() {
                    self.set_empty();
                    return NULLREGION;
                }
                if src2.is_empty() || !src1.bounds.intersects(src2.bounds) {
                    self.scans = src1.scans.clone();
                    self.bounds = src1.bounds;
                    return self.complexity();
                }
            }
            CombineMode::Xor => {
                if src1.is_empty() {
                    self.scans = src2.scans.clone();
                    self.bounds = src2.bounds;
                    return self.complexity();
                }
                if src2.is_empty() {
                    self.scans = src1.scans.clone();
                    self.bounds = src1.bounds;
                    return self.complexity();
                }
            }
        }

        let op = mode.truth_table();
        let merged = merge_scans(&src1.scans, &src2.scans, op);
        self.scans = merged;
        self.tighten();
        self.complexity()
    }

    /// Raw Win32 `CombineRgn` wrapper accepting `i32` mode constants.
    pub fn combine_rgn_raw(&mut self, src1: &Self, src2: &Self, mode: i32) -> i32 {
        match CombineMode::from_i32(mode) {
            Some(m) => self.combine_rgn(src1, src2, m),
            None => ERROR,
        }
    }

    /// Recomputes the tight bounding rectangle from `self.scans` (`RGNOBJ::vTighten`).
    fn tighten(&mut self) {
        if self.scans.is_empty() {
            self.bounds = RectL::EMPTY;
            return;
        }
        let top = self.scans[0].y_top;
        let bottom = self.scans[self.scans.len() - 1].y_bottom;
        let mut left = i32::MAX;
        let mut right = i32::MIN;
        for scan in &self.scans {
            if let Some(first) = scan.spans.first() {
                if first.left < left {
                    left = first.left;
                }
            }
            if let Some(last) = scan.spans.last() {
                if last.right > right {
                    right = last.right;
                }
            }
        }
        if left >= right || top >= bottom {
            self.scans.clear();
            self.bounds = RectL::EMPTY;
        } else {
            self.bounds = RectL::new(left, top, right, bottom);
        }
    }
}

/// Evaluates the NT 5.1 `gafjRgnOp` truth table for `(in1, in2)`.
#[inline]
fn eval_rgn_op(op: u8, in1: bool, in2: bool) -> bool {
    let idx = ((in1 as u8) << 1) | (in2 as u8);
    ((op >> idx) & 1) != 0
}

/// Merges two sorted disjoint span lists under the 4-bit boolean operator `op`.
fn merge_span_lists(s1: &[Span], s2: &[Span], op: u8) -> Vec<Span> {
    if s1.is_empty() && s2.is_empty() {
        return Vec::new();
    }
    if s1.is_empty() {
        return if eval_rgn_op(op, false, true) {
            s2.to_vec()
        } else {
            Vec::new()
        };
    }
    if s2.is_empty() {
        return if eval_rgn_op(op, true, false) {
            s1.to_vec()
        } else {
            Vec::new()
        };
    }

    // Collect sorted unique x transition coordinates.
    let mut xs = Vec::with_capacity((s1.len() + s2.len()) * 2);
    for sp in s1 {
        xs.push(sp.left);
        xs.push(sp.right);
    }
    for sp in s2 {
        xs.push(sp.left);
        xs.push(sp.right);
    }
    xs.sort_unstable();
    xs.dedup();

    let mut out: Vec<Span> = Vec::new();
    let mut i1 = 0usize;
    let mut i2 = 0usize;

    for pair in xs.windows(2) {
        let x0 = pair[0];
        let x1 = pair[1];
        if x0 >= x1 {
            continue;
        }
        while i1 < s1.len() && s1[i1].right <= x0 {
            i1 += 1;
        }
        while i2 < s2.len() && s2[i2].right <= x0 {
            i2 += 1;
        }
        let in1 = i1 < s1.len() && s1[i1].left <= x0 && s1[i1].right >= x1;
        let in2 = i2 < s2.len() && s2[i2].left <= x0 && s2[i2].right >= x1;
        if eval_rgn_op(op, in1, in2) {
            if let Some(last) = out.last_mut() {
                if last.right == x0 {
                    last.right = x1;
                    continue;
                }
            }
            out.push(Span::new(x0, x1));
        }
    }
    out
}

/// Performs a full Y-band scanline sweep merge (`RGNOBJ::bMerge`) with band coalescing.
fn merge_scans(scans1: &[Scan], scans2: &[Scan], op: u8) -> Vec<Scan> {
    let mut ys = Vec::with_capacity((scans1.len() + scans2.len()) * 2);
    for sc in scans1 {
        ys.push(sc.y_top);
        ys.push(sc.y_bottom);
    }
    for sc in scans2 {
        ys.push(sc.y_top);
        ys.push(sc.y_bottom);
    }
    ys.sort_unstable();
    ys.dedup();

    let mut out: Vec<Scan> = Vec::new();
    let mut i1 = 0usize;
    let mut i2 = 0usize;

    for pair in ys.windows(2) {
        let y0 = pair[0];
        let y1 = pair[1];
        if y0 >= y1 {
            continue;
        }
        while i1 < scans1.len() && scans1[i1].y_bottom <= y0 {
            i1 += 1;
        }
        while i2 < scans2.len() && scans2[i2].y_bottom <= y0 {
            i2 += 1;
        }
        let s1: &[Span] = if i1 < scans1.len() && scans1[i1].y_top <= y0 && scans1[i1].y_bottom >= y1
        {
            &scans1[i1].spans
        } else {
            &[]
        };
        let s2: &[Span] = if i2 < scans2.len() && scans2[i2].y_top <= y0 && scans2[i2].y_bottom >= y1
        {
            &scans2[i2].spans
        } else {
            &[]
        };

        let merged_spans = merge_span_lists(s1, s2, op);
        if merged_spans.is_empty() {
            continue;
        }
        // Coalesce vertically adjacent bands with identical spans.
        if let Some(prev) = out.last_mut() {
            if prev.y_bottom == y0 && prev.spans == merged_spans {
                prev.y_bottom = y1;
                continue;
            }
        }
        out.push(Scan {
            y_top: y0,
            y_bottom: y1,
            spans: merged_spans,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_simple_region_basics() {
        let empty = RgnObj::new_empty();
        assert_eq!(empty.complexity(), NULLREGION);
        assert_eq!(empty.get_rgn_box(), (NULLREGION, RectL::EMPTY));
        assert!(!empty.pt_in_region(0, 0));
        assert!(!empty.rect_in_region(RectL::new(0, 0, 10, 10)));

        let r = RgnObj::from_rect(RectL::new(10, 20, 50, 60));
        assert_eq!(r.complexity(), SIMPLEREGION);
        assert_eq!(r.get_rgn_box(), (SIMPLEREGION, RectL::new(10, 20, 50, 60)));
        assert!(r.pt_in_region(10, 20));
        assert!(r.pt_in_region(49, 59));
        assert!(!r.pt_in_region(50, 59));
        assert!(!r.pt_in_region(49, 60));
        assert!(r.rect_in_region(RectL::new(0, 0, 11, 21)));
        assert!(!r.rect_in_region(RectL::new(0, 0, 10, 20)));
    }

    #[test]
    fn combine_rgn_all_five_modes() {
        let a = RgnObj::from_rect(RectL::new(0, 0, 20, 20));
        let b = RgnObj::from_rect(RectL::new(10, 10, 30, 30));

        let mut res = RgnObj::new_empty();

        // RGN_AND -> single overlap [10,20) x [10,20)
        assert_eq!(res.combine_rgn(&a, &b, CombineMode::And), SIMPLEREGION);
        assert_eq!(res.bounds(), RectL::new(10, 10, 20, 20));
        assert!(res.pt_in_region(15, 15));
        assert!(!res.pt_in_region(5, 5));

        // RGN_OR -> L-shaped / stepped 3-band complex region
        assert_eq!(res.combine_rgn(&a, &b, CombineMode::Or), COMPLEXREGION);
        assert_eq!(res.bounds(), RectL::new(0, 0, 30, 30));
        assert!(res.pt_in_region(5, 5));
        assert!(res.pt_in_region(15, 15));
        assert!(res.pt_in_region(25, 25));
        assert!(!res.pt_in_region(25, 5));
        assert!(!res.pt_in_region(5, 25));

        // RGN_XOR -> excludes [10,20) x [10,20)
        assert_eq!(res.combine_rgn(&a, &b, CombineMode::Xor), COMPLEXREGION);
        assert!(res.pt_in_region(5, 5));
        assert!(!res.pt_in_region(15, 15));
        assert!(res.pt_in_region(25, 25));

        // RGN_DIFF -> a minus b
        assert_eq!(res.combine_rgn(&a, &b, CombineMode::Diff), COMPLEXREGION);
        assert!(res.pt_in_region(5, 5));
        assert!(res.pt_in_region(15, 5));
        assert!(res.pt_in_region(5, 15));
        assert!(!res.pt_in_region(15, 15));
        assert!(!res.pt_in_region(25, 25));

        // RGN_COPY -> copies a
        assert_eq!(res.combine_rgn(&a, &b, CombineMode::Copy), SIMPLEREGION);
        assert!(res.equal_rgn(&a));
    }

    #[test]
    fn adjacent_rects_coalesce_to_simple_region() {
        let left = RgnObj::from_rect(RectL::new(0, 0, 10, 20));
        let right = RgnObj::from_rect(RectL::new(10, 0, 20, 20));
        let mut combined = RgnObj::new_empty();
        assert_eq!(combined.combine_rgn(&left, &right, CombineMode::Or), SIMPLEREGION);
        assert_eq!(combined.bounds(), RectL::new(0, 0, 20, 20));
        assert_eq!(combined.rects().len(), 1);

        let top = RgnObj::from_rect(RectL::new(0, 0, 20, 10));
        let bottom = RgnObj::from_rect(RectL::new(0, 10, 20, 20));
        assert_eq!(combined.combine_rgn(&top, &bottom, CombineMode::Or), SIMPLEREGION);
        assert_eq!(combined.bounds(), RectL::new(0, 0, 20, 20));
    }

    #[test]
    fn boolean_algebra_identities_and_donut_hole() {
        let outer = RgnObj::from_rect(RectL::new(0, 0, 40, 40));
        let hole = RgnObj::from_rect(RectL::new(10, 10, 30, 30));
        let mut donut = RgnObj::new_empty();
        assert_eq!(donut.combine_rgn(&outer, &hole, CombineMode::Diff), COMPLEXREGION);
        assert_eq!(donut.scans().len(), 3);
        assert_eq!(donut.scans()[1].spans.len(), 2);
        assert!(!donut.pt_in_region(20, 20));
        assert!(!donut.rect_in_region(RectL::new(12, 12, 28, 28)));
        assert!(donut.rect_in_region(RectL::new(9, 12, 28, 28)));

        // Re-union with the hole must restore outer as SIMPLEREGION.
        let mut restored = RgnObj::new_empty();
        assert_eq!(restored.combine_rgn(&donut, &hole, CombineMode::Or), SIMPLEREGION);
        assert!(restored.equal_rgn(&outer));

        // XOR with self yields NULLREGION.
        let mut zero = RgnObj::new_empty();
        assert_eq!(zero.combine_rgn(&donut, &donut, CombineMode::Xor), NULLREGION);
        assert!(zero.is_empty());
    }

    #[test]
    fn offset_rgn_and_overflow_guard() {
        let mut r = RgnObj::from_rects(&[
            RectL::new(0, 0, 10, 10),
            RectL::new(20, 0, 30, 10),
        ]);
        assert_eq!(r.offset_rgn(5, -3), Ok(COMPLEXREGION));
        assert_eq!(r.bounds(), RectL::new(5, -3, 35, 7));
        assert!(r.pt_in_region(6, -2));
        assert!(!r.pt_in_region(15, -2));
        assert!(r.pt_in_region(26, -2));

        // Overflow past NT 5.1 28-bit range fails without mutating the region.
        assert_eq!(
            r.offset_rgn(MAX_REGION_COORD, 0),
            Err(RegionError::ArithmeticOverflow)
        );
        assert_eq!(r.bounds(), RectL::new(5, -3, 35, 7));
    }
}
