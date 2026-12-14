//! Unified RGBA32 executor for `WinDrawList` streams.
//!
//! Renders all 15 `WinDrawCall` variants into an RGBA8888 framebuffer while
//! tracking multi-rectangle `SelectClipRgn` clipping regions, ROP2/ROP3 raster
//! operations, solid/hatched/pattern brushes, UxTheme sprite hits/misses, and
//! per-call telemetry.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use super::call_stream::{
    BDR_RAISEDINNER, BDR_RAISEDOUTER, BDR_SUNKENINNER, BDR_SUNKENOUTER, BF_BOTTOM, BF_FLAT,
    BF_LEFT, BF_MIDDLE, BF_MONO, BF_RIGHT, BF_SOFT, BF_TOP, BitmapData, BlendOp, DFC_BUTTON,
    DFC_CAPTION, DFC_MENU, DFC_POPUPMENU, DFC_SCROLL, DFCS_BUTTONCHECK, DFCS_BUTTONPUSH,
    DFCS_BUTTONRADIO, DFCS_CAPTIONCLOSE, DFCS_CAPTIONHELP, DFCS_CAPTIONMAX, DFCS_CAPTIONMIN,
    DFCS_CAPTIONRESTORE, DFCS_CHECKED, DFCS_FLAT, DFCS_INACTIVE, DFCS_MONO, DFCS_PUSHED,
    DFCS_SCROLLDOWN, DFCS_SCROLLLEFT, DFCS_SCROLLRIGHT, DFCS_SCROLLUP, DT_BOTTOM, DT_CENTER,
    DT_END_ELLIPSIS, DT_NOPREFIX, DT_RIGHT, DT_VCENTER, DrawCallStats, EDGE_RAISED, EDGE_SUNKEN,
    GradientDirection, ROP_BLACKNESS, ROP_DSTINVERT, ROP_NOTSRCCOPY, ROP_SRCAND, ROP_SRCCOPY,
    ROP_SRCINVERT, ROP_SRCPAINT, ROP_WHITENESS, Rect, Rgba, TextStyle, ThemeClass, WinDrawCall,
    WinDrawList,
};
use super::uxtheme_nineslice::{NineSliceSprite, draw_nine_slice_state_id};

// Win32 CombineRgn / ExtSelectClipRgn modes (`wingdi.h`).
pub const RGN_AND: u32 = 1;
pub const RGN_OR: u32 = 2;
pub const RGN_XOR: u32 = 3;
pub const RGN_DIFF: u32 = 4;
pub const RGN_COPY: u32 = 5;

// Win32 region complexity return codes (`wingdi.h`).
pub const ERROR_REGION: i32 = 0;
pub const NULLREGION: i32 = 1;
pub const SIMPLEREGION: i32 = 2;
pub const COMPLEXREGION: i32 = 3;

// Win32 SetROP2 binary raster operation codes (`wingdi.h`).
pub const R2_BLACK: u32 = 1;
pub const R2_NOTMERGEPEN: u32 = 2;
pub const R2_MASKNOTPEN: u32 = 3;
pub const R2_NOTCOPYPEN: u32 = 4;
pub const R2_MASKPENNOT: u32 = 5;
pub const R2_NOT: u32 = 6;
pub const R2_XORPEN: u32 = 7;
pub const R2_NOTMASKPEN: u32 = 8;
pub const R2_MASKPEN: u32 = 9;
pub const R2_NOTXORPEN: u32 = 10;
pub const R2_NOP: u32 = 11;
pub const R2_MERGENOTPEN: u32 = 12;
pub const R2_COPYPEN: u32 = 13;
pub const R2_MERGEPENNOT: u32 = 14;
pub const R2_MERGEPEN: u32 = 15;
pub const R2_WHITE: u32 = 16;

// Additional Win32 ternary ROP3 codes (`wingdi.h`).
pub const ROP_SRCERASE: u32 = 0x0044_0328;
pub const ROP_NOTSRCERASE: u32 = 0x0011_00A6;
pub const ROP_MERGECOPY: u32 = 0x00C0_00CA;
pub const ROP_MERGEPAINT: u32 = 0x00BB_0226;
pub const ROP_PATCOPY: u32 = 0x00F0_0021;
pub const ROP_PATPAINT: u32 = 0x00FB_0A09;
pub const ROP_PATINVERT: u32 = 0x005A_0049;

// Win32 CreateHatchBrush hatch styles (`wingdi.h`).
pub const HS_HORIZONTAL: u32 = 0;
pub const HS_VERTICAL: u32 = 1;
pub const HS_FDIAGONAL: u32 = 2;
pub const HS_BDIAGONAL: u32 = 3;
pub const HS_CROSS: u32 = 4;
pub const HS_DIAGCROSS: u32 = 5;

// Win32 SetBkMode values (`wingdi.h`).
pub const TRANSPARENT_BK: u32 = 1;
pub const OPAQUE_BK: u32 = 2;

// Win32 DrawFrameControl menu sub-states (`winuser.h`).
const DFCS_MENUARROW: u32 = 0x0000;
const DFCS_MENUCHECK: u32 = 0x0001;
const DFCS_MENUBULLET: u32 = 0x0002;
const DFCS_MENUARROWRIGHT: u32 = 0x0004;

/// Win32 `CombineRgn` / `ExtSelectClipRgn` combination mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipCombineMode {
    And = 1,
    Or = 2,
    Xor = 3,
    Diff = 4,
    Copy = 5,
}

impl ClipCombineMode {
    pub const fn from_win32(mode: u32) -> Option<Self> {
        match mode {
            RGN_AND => Some(Self::And),
            RGN_OR => Some(Self::Or),
            RGN_XOR => Some(Self::Xor),
            RGN_DIFF => Some(Self::Diff),
            RGN_COPY => Some(Self::Copy),
            _ => None,
        }
    }
}

/// Complexity classification returned by Win32 `SelectClipRgn` / `CombineRgn`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegionComplexity {
    Null = 1,
    Simple = 2,
    Complex = 3,
}

impl RegionComplexity {
    #[inline]
    pub const fn to_win32(self) -> i32 {
        match self {
            Self::Null => NULLREGION,
            Self::Simple => SIMPLEREGION,
            Self::Complex => COMPLEXREGION,
        }
    }
}

/// Canonical Y-X banded multi-rectangle clipping region (Win32 `HRGN` / `RGNDATA`).
///
/// All stored rectangles are normalized, non-empty, pairwise disjoint, and
/// coalesced along matching horizontal bands.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ClipRegion {
    rects: Vec<Rect>,
}

impl ClipRegion {
    pub const fn empty() -> Self {
        Self { rects: Vec::new() }
    }

    pub fn from_rect(rect: Rect) -> Self {
        let r = rect.normalize();
        if r.is_empty() {
            Self::empty()
        } else {
            Self { rects: vec![r] }
        }
    }

    /// Build a canonical disjoint region from arbitrary (possibly overlapping) rectangles.
    pub fn from_rects(rects: &[Rect]) -> Self {
        let mut clean = Vec::with_capacity(rects.len());
        for &raw in rects {
            let r = raw.normalize();
            if !r.is_empty() {
                clean.push(r);
            }
        }
        if clean.is_empty() {
            return Self::empty();
        }
        if clean.len() == 1 {
            return Self { rects: clean };
        }
        combine_rect_slices(&[], &clean, ClipCombineMode::Or)
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }

    #[inline]
    pub fn rects(&self) -> &[Rect] {
        &self.rects
    }

    pub fn complexity(&self) -> RegionComplexity {
        match self.rects.len() {
            0 => RegionComplexity::Null,
            1 => RegionComplexity::Simple,
            _ => RegionComplexity::Complex,
        }
    }

    /// Tight bounding box covering every rectangle in the region.
    pub fn bounds(&self) -> Rect {
        let Some(&first) = self.rects.first() else {
            return Rect::default();
        };
        let mut left = first.left;
        let mut top = first.top;
        let mut right = first.right;
        let mut bottom = first.bottom;
        for &r in &self.rects[1..] {
            if r.left < left {
                left = r.left;
            }
            if r.top < top {
                top = r.top;
            }
            if r.right > right {
                right = r.right;
            }
            if r.bottom > bottom {
                bottom = r.bottom;
            }
        }
        Rect::new(left, top, right, bottom)
    }

    #[inline]
    pub fn contains(&self, x: i32, y: i32) -> bool {
        for r in &self.rects {
            if r.top > y {
                break;
            }
            if r.contains(x, y) {
                return true;
            }
        }
        false
    }

    /// Combine `self` and `other` using Win32 `CombineRgn` set algebra.
    pub fn combine(&self, other: &ClipRegion, mode: ClipCombineMode) -> ClipRegion {
        match mode {
            ClipCombineMode::Copy => other.clone(),
            ClipCombineMode::And => {
                if self.is_empty() || other.is_empty() {
                    return ClipRegion::empty();
                }
                combine_rect_slices(&self.rects, &other.rects, ClipCombineMode::And)
            }
            ClipCombineMode::Or => {
                if self.is_empty() {
                    return other.clone();
                }
                if other.is_empty() {
                    return self.clone();
                }
                combine_rect_slices(&self.rects, &other.rects, ClipCombineMode::Or)
            }
            ClipCombineMode::Xor => {
                if self.is_empty() {
                    return other.clone();
                }
                if other.is_empty() {
                    return self.clone();
                }
                combine_rect_slices(&self.rects, &other.rects, ClipCombineMode::Xor)
            }
            ClipCombineMode::Diff => {
                if self.is_empty() {
                    return ClipRegion::empty();
                }
                if other.is_empty() {
                    return self.clone();
                }
                combine_rect_slices(&self.rects, &other.rects, ClipCombineMode::Diff)
            }
        }
    }

    /// Fast intersection with a single rectangle while preserving Y-X banding.
    pub fn intersect_rect(&self, rect: Rect) -> ClipRegion {
        let clip = rect.normalize();
        if clip.is_empty() || self.is_empty() {
            return ClipRegion::empty();
        }
        let mut out = Vec::with_capacity(self.rects.len());
        for &r in &self.rects {
            let inter = r.intersect(clip);
            if !inter.is_empty() {
                out.push(inter);
            }
        }
        ClipRegion { rects: out }
    }

    /// Subtract a single rectangle from this region (Win32 `ExcludeClipRect`).
    pub fn exclude_rect(&self, rect: Rect) -> ClipRegion {
        let ex = rect.normalize();
        if ex.is_empty() || self.is_empty() {
            return self.clone();
        }
        self.combine(&ClipRegion::from_rect(ex), ClipCombineMode::Diff)
    }

    /// Translate every rectangle in the region by `(dx, dy)` (Win32 `OffsetClipRgn`).
    pub fn offset(&self, dx: i32, dy: i32) -> ClipRegion {
        if dx == 0 && dy == 0 {
            return self.clone();
        }
        let rects = self
            .rects
            .iter()
            .map(|r| {
                Rect::new(
                    r.left.saturating_add(dx),
                    r.top.saturating_add(dy),
                    r.right.saturating_add(dx),
                    r.bottom.saturating_add(dy),
                )
            })
            .collect();
        ClipRegion { rects }
    }
}

/// Exact Y-X sweep-line boolean operation over two lists of normalized rectangles.
fn combine_rect_slices(a: &[Rect], b: &[Rect], mode: ClipCombineMode) -> ClipRegion {
    let mut ys = Vec::with_capacity((a.len() + b.len()) * 2);
    for r in a {
        ys.push(r.top);
        ys.push(r.bottom);
    }
    for r in b {
        ys.push(r.top);
        ys.push(r.bottom);
    }
    ys.sort_unstable();
    ys.dedup();
    if ys.len() < 2 {
        return ClipRegion::empty();
    }

    let mut result: Vec<Rect> = Vec::new();
    let mut prev_band_start: usize = 0;
    let mut prev_band_bottom: i32 = i32::MIN;

    let mut active_a: Vec<(i32, i32)> = Vec::new();
    let mut active_b: Vec<(i32, i32)> = Vec::new();
    let mut xs: Vec<i32> = Vec::new();
    let mut band_spans: Vec<(i32, i32)> = Vec::new();

    for win_y in ys.windows(2) {
        let y0 = win_y[0];
        let y1 = win_y[1];
        if y0 >= y1 {
            continue;
        }

        active_a.clear();
        active_b.clear();
        xs.clear();
        band_spans.clear();

        for r in a {
            if r.top <= y0 && r.bottom >= y1 {
                active_a.push((r.left, r.right));
                xs.push(r.left);
                xs.push(r.right);
            }
        }
        for r in b {
            if r.top <= y0 && r.bottom >= y1 {
                active_b.push((r.left, r.right));
                xs.push(r.left);
                xs.push(r.right);
            }
        }

        if xs.len() < 2 {
            continue;
        }
        xs.sort_unstable();
        xs.dedup();

        for win_x in xs.windows(2) {
            let x0 = win_x[0];
            let x1 = win_x[1];
            if x0 >= x1 {
                continue;
            }
            let in_a = active_a.iter().any(|&(l, r)| l <= x0 && r >= x1);
            let in_b = active_b.iter().any(|&(l, r)| l <= x0 && r >= x1);
            let keep = match mode {
                ClipCombineMode::And => in_a && in_b,
                ClipCombineMode::Or => in_a || in_b,
                ClipCombineMode::Xor => in_a ^ in_b,
                ClipCombineMode::Diff => in_a && !in_b,
                ClipCombineMode::Copy => in_b,
            };
            if keep {
                if let Some(last) = band_spans.last_mut()
                    && last.1 == x0
                {
                    last.1 = x1;
                } else {
                    band_spans.push((x0, x1));
                }
            }
        }

        if band_spans.is_empty() {
            continue;
        }

        // Coalesce vertically when the new band touches the previous band and has identical X spans.
        let prev_len = result.len() - prev_band_start;
        let can_coalesce = prev_band_bottom == y0
            && prev_len == band_spans.len()
            && result[prev_band_start..]
                .iter()
                .zip(band_spans.iter())
                .all(|(r, &(l, rt))| r.left == l && r.right == rt);

        if can_coalesce {
            for r in &mut result[prev_band_start..] {
                r.bottom = y1;
            }
            prev_band_bottom = y1;
        } else {
            prev_band_start = result.len();
            prev_band_bottom = y1;
            for &(l, rt) in &band_spans {
                result.push(Rect::new(l, y0, rt, y1));
            }
        }
    }

    ClipRegion { rects: result }
}

/// Win32 `SetROP2` binary raster operation (`R2_BLACK`..=`R2_WHITE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Rop2 {
    Black = 1,
    NotMergePen = 2,
    MaskNotPen = 3,
    NotCopyPen = 4,
    MaskPenNot = 5,
    Not = 6,
    XorPen = 7,
    NotMaskPen = 8,
    MaskPen = 9,
    NotXorPen = 10,
    Nop = 11,
    MergeNotPen = 12,
    #[default]
    CopyPen = 13,
    MergePenNot = 14,
    MergePen = 15,
    White = 16,
}

impl Rop2 {
    pub const fn from_win32(code: u32) -> Option<Self> {
        match code {
            R2_BLACK => Some(Self::Black),
            R2_NOTMERGEPEN => Some(Self::NotMergePen),
            R2_MASKNOTPEN => Some(Self::MaskNotPen),
            R2_NOTCOPYPEN => Some(Self::NotCopyPen),
            R2_MASKPENNOT => Some(Self::MaskPenNot),
            R2_NOT => Some(Self::Not),
            R2_XORPEN => Some(Self::XorPen),
            R2_NOTMASKPEN => Some(Self::NotMaskPen),
            R2_MASKPEN => Some(Self::MaskPen),
            R2_NOTXORPEN => Some(Self::NotXorPen),
            R2_NOP => Some(Self::Nop),
            R2_MERGENOTPEN => Some(Self::MergeNotPen),
            R2_COPYPEN => Some(Self::CopyPen),
            R2_MERGEPENNOT => Some(Self::MergePenNot),
            R2_MERGEPEN => Some(Self::MergePen),
            R2_WHITE => Some(Self::White),
            _ => None,
        }
    }

    #[inline]
    pub const fn to_win32(self) -> u32 {
        self as u32
    }
}

/// Evaluate a Win32 ROP2 binary raster operation on a single color channel byte.
#[inline]
pub const fn eval_rop2_byte(pen: u8, dst: u8, rop2: Rop2) -> u8 {
    match rop2 {
        Rop2::Black => 0x00,
        Rop2::NotMergePen => !(pen | dst),
        Rop2::MaskNotPen => (!pen) & dst,
        Rop2::NotCopyPen => !pen,
        Rop2::MaskPenNot => pen & (!dst),
        Rop2::Not => !dst,
        Rop2::XorPen => pen ^ dst,
        Rop2::NotMaskPen => !(pen & dst),
        Rop2::MaskPen => pen & dst,
        Rop2::NotXorPen => !(pen ^ dst),
        Rop2::Nop => dst,
        Rop2::MergeNotPen => (!pen) | dst,
        Rop2::CopyPen => pen,
        Rop2::MergePenNot => pen | (!dst),
        Rop2::MergePen => pen | dst,
        Rop2::White => 0xFF,
    }
}

/// Evaluate any of the 256 Win32 ternary ROP3 truth tables on a single color channel byte.
///
/// `rop3_index` is bits `16..=23` of the Win32 `DWORD` ROP code, encoding the
/// 8 minterms over `(P, S, D)`.
#[inline]
pub const fn eval_rop3_byte(pat: u8, src: u8, dst: u8, rop3_index: u8) -> u8 {
    let mut out = 0u8;
    if (rop3_index & 0x01) != 0 {
        out |= (!pat) & (!src) & (!dst);
    }
    if (rop3_index & 0x02) != 0 {
        out |= (!pat) & (!src) & dst;
    }
    if (rop3_index & 0x04) != 0 {
        out |= (!pat) & src & (!dst);
    }
    if (rop3_index & 0x08) != 0 {
        out |= (!pat) & src & dst;
    }
    if (rop3_index & 0x10) != 0 {
        out |= pat & (!src) & (!dst);
    }
    if (rop3_index & 0x20) != 0 {
        out |= pat & (!src) & dst;
    }
    if (rop3_index & 0x40) != 0 {
        out |= pat & src & (!dst);
    }
    if (rop3_index & 0x80) != 0 {
        out |= pat & src & dst;
    }
    out
}

/// Return true if the ternary ROP3 depends on the pattern brush operand `P`.
#[inline]
pub const fn rop3_uses_pattern(rop: u32) -> bool {
    let idx = ((rop >> 16) & 0xFF) as u8;
    ((idx >> 4) & 0x0F) != (idx & 0x0F)
}

/// Return true if the ternary ROP3 depends on the source bitmap operand `S`.
#[inline]
pub const fn rop3_uses_source(rop: u32) -> bool {
    let idx = ((rop >> 16) & 0xFF) as u8;
    ((idx >> 2) & 0x33) != (idx & 0x33)
}

/// Return true if the ternary ROP3 depends on the destination surface operand `D`.
#[inline]
pub const fn rop3_uses_dest(rop: u32) -> bool {
    let idx = ((rop >> 16) & 0xFF) as u8;
    ((idx >> 1) & 0x55) != (idx & 0x55)
}

/// Evaluate a Win32 ternary ROP3 on an RGBA pixel triple `(pat, src, dst)`.
#[inline]
pub const fn apply_rop3(pat: [u8; 4], src: [u8; 4], dst: [u8; 4], rop: u32) -> [u8; 4] {
    match rop {
        ROP_SRCCOPY => [src[0], src[1], src[2], 255],
        ROP_SRCPAINT => [src[0] | dst[0], src[1] | dst[1], src[2] | dst[2], 255],
        ROP_SRCAND => [src[0] & dst[0], src[1] & dst[1], src[2] & dst[2], 255],
        ROP_SRCINVERT => [src[0] ^ dst[0], src[1] ^ dst[1], src[2] ^ dst[2], 255],
        ROP_NOTSRCCOPY => [!src[0], !src[1], !src[2], 255],
        ROP_DSTINVERT => [!dst[0], !dst[1], !dst[2], 255],
        ROP_BLACKNESS => [0, 0, 0, 255],
        ROP_WHITENESS => [255, 255, 255, 255],
        ROP_PATCOPY => [pat[0], pat[1], pat[2], 255],
        ROP_PATINVERT => [pat[0] ^ dst[0], pat[1] ^ dst[1], pat[2] ^ dst[2], 255],
        _ => {
            let idx = ((rop >> 16) & 0xFF) as u8;
            [
                eval_rop3_byte(pat[0], src[0], dst[0], idx),
                eval_rop3_byte(pat[1], src[1], dst[1], idx),
                eval_rop3_byte(pat[2], src[2], dst[2], idx),
                255,
            ]
        }
    }
}

/// Win32 `CreateHatchBrush` 8x8 hatch pattern style.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HatchStyle {
    Horizontal = 0,
    Vertical = 1,
    FDiagonal = 2,
    BDiagonal = 3,
    Cross = 4,
    DiagCross = 5,
}

impl HatchStyle {
    pub const fn from_win32(style: u32) -> Option<Self> {
        match style {
            HS_HORIZONTAL => Some(Self::Horizontal),
            HS_VERTICAL => Some(Self::Vertical),
            HS_FDIAGONAL => Some(Self::FDiagonal),
            HS_BDIAGONAL => Some(Self::BDiagonal),
            HS_CROSS => Some(Self::Cross),
            HS_DIAGCROSS => Some(Self::DiagCross),
            _ => None,
        }
    }

    /// Standard Windows NT 8x8 monochrome hatch bitmap (bit 7 = x=0, bit 0 = x=7).
    #[inline]
    pub const fn pattern_bits(self) -> [u8; 8] {
        match self {
            Self::Horizontal => [0x00, 0x00, 0x00, 0xFF, 0x00, 0x00, 0x00, 0x00],
            Self::Vertical => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10],
            Self::FDiagonal => [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01],
            Self::BDiagonal => [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80],
            Self::Cross => [0x10, 0x10, 0x10, 0xFF, 0x10, 0x10, 0x10, 0x10],
            Self::DiagCross => [0x81, 0x42, 0x24, 0x18, 0x18, 0x24, 0x42, 0x81],
        }
    }

    /// Sample whether device coordinate `(x, y)` lies on a hatch line relative to `brush_origin`.
    #[inline]
    pub fn sample_bit(self, x: i32, y: i32, origin_x: i32, origin_y: i32) -> bool {
        let bx = (x - origin_x).rem_euclid(8) as u32;
        let by = (y - origin_y).rem_euclid(8) as usize;
        (self.pattern_bits()[by] & (0x80u8 >> bx)) != 0
    }
}

/// Win32 `SetBkMode` background fill mode for hatched brushes and text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BkMode {
    Transparent = 1,
    #[default]
    Opaque = 2,
}

impl BkMode {
    pub const fn from_win32(mode: u32) -> Option<Self> {
        match mode {
            TRANSPARENT_BK => Some(Self::Transparent),
            OPAQUE_BK => Some(Self::Opaque),
            _ => None,
        }
    }
}

/// GDI brush selected into a device context for fills and pattern ROP3 blits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Brush {
    Null,
    Solid(Rgba),
    Hatched { style: HatchStyle, color: Rgba },
    Pattern(BitmapData),
}

impl Default for Brush {
    fn default() -> Self {
        Self::Solid(Rgba::WHITE)
    }
}

impl Brush {
    /// Sample the brush at `(x, y)`. Returns `None` for hollow brushes or transparent hatch gaps.
    #[inline]
    pub fn sample(
        &self,
        x: i32,
        y: i32,
        origin_x: i32,
        origin_y: i32,
        bk_mode: BkMode,
        bk_color: Rgba,
    ) -> Option<Rgba> {
        match self {
            Self::Null => None,
            Self::Solid(c) => Some(*c),
            Self::Hatched { style, color } => {
                if style.sample_bit(x, y, origin_x, origin_y) {
                    Some(*color)
                } else if bk_mode == BkMode::Opaque {
                    Some(bk_color)
                } else {
                    None
                }
            }
            Self::Pattern(bmp) => {
                if bmp.width == 0 || bmp.height == 0 {
                    return None;
                }
                let px = (x - origin_x).rem_euclid(bmp.width as i32) as u32;
                let py = (y - origin_y).rem_euclid(bmp.height as i32) as u32;
                bmp.pixel_at(px, py).map(Rgba::from_bytes)
            }
        }
    }
}

/// Mutable Win32 GDI execution state (clip region, ROP2, selected brush, background mode).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GdiExecState {
    pub clip_region: Option<ClipRegion>,
    pub rop2: Rop2,
    pub brush: Brush,
    pub bk_mode: BkMode,
    pub bk_color: Rgba,
    pub brush_origin: (i32, i32),
}

impl Default for GdiExecState {
    fn default() -> Self {
        Self::new()
    }
}

impl GdiExecState {
    pub fn new() -> Self {
        Self {
            clip_region: None,
            rop2: Rop2::CopyPen,
            brush: Brush::Solid(Rgba::WHITE),
            bk_mode: BkMode::Opaque,
            bk_color: Rgba::WHITE,
            brush_origin: (0, 0),
        }
    }

    /// Win32 `SelectClipRgn`: select a new clipping region, or `None` to remove clipping.
    pub fn select_clip_rgn(&mut self, region: Option<ClipRegion>) -> RegionComplexity {
        match region {
            None => {
                self.clip_region = None;
                RegionComplexity::Simple
            }
            Some(rgn) => {
                let c = rgn.complexity();
                self.clip_region = Some(rgn);
                c
            }
        }
    }

    /// Win32 `ExtSelectClipRgn`: combine `region` with the current clip region using `mode`.
    pub fn ext_select_clip_rgn(
        &mut self,
        region: Option<&ClipRegion>,
        mode: ClipCombineMode,
        surface_bounds: Rect,
    ) -> RegionComplexity {
        let Some(incoming) = region else {
            if mode == ClipCombineMode::Copy {
                self.clip_region = None;
                return RegionComplexity::Simple;
            }
            return self
                .clip_region
                .as_ref()
                .map_or(RegionComplexity::Simple, ClipRegion::complexity);
        };
        let combined = if mode == ClipCombineMode::Copy {
            incoming.clone()
        } else {
            let current = self
                .clip_region
                .clone()
                .unwrap_or_else(|| ClipRegion::from_rect(surface_bounds));
            current.combine(incoming, mode)
        };
        let c = combined.complexity();
        self.clip_region = Some(combined);
        c
    }

    /// Win32 `IntersectClipRect`: intersect the current clip region with `rect`.
    pub fn intersect_clip_rect(&mut self, rect: Rect, surface_bounds: Rect) -> RegionComplexity {
        let current = self
            .clip_region
            .clone()
            .unwrap_or_else(|| ClipRegion::from_rect(surface_bounds));
        let next = current.intersect_rect(rect);
        let c = next.complexity();
        self.clip_region = Some(next);
        c
    }

    /// Win32 `ExcludeClipRect`: subtract `rect` from the current clip region.
    pub fn exclude_clip_rect(&mut self, rect: Rect, surface_bounds: Rect) -> RegionComplexity {
        let current = self
            .clip_region
            .clone()
            .unwrap_or_else(|| ClipRegion::from_rect(surface_bounds));
        let next = current.exclude_rect(rect);
        let c = next.complexity();
        self.clip_region = Some(next);
        c
    }

    /// Win32 `SetROP2`: set the binary raster operation and return the previous value.
    pub fn set_rop2(&mut self, rop2: Rop2) -> Rop2 {
        let prev = self.rop2;
        self.rop2 = rop2;
        prev
    }

    /// Select a brush (solid, hatched, pattern, or null) and return the previous brush.
    pub fn select_brush(&mut self, brush: Brush) -> Brush {
        core::mem::replace(&mut self.brush, brush)
    }

    /// Win32 `SetBkMode`: set transparent or opaque background mode and return the previous mode.
    pub fn set_bk_mode(&mut self, mode: BkMode) -> BkMode {
        let prev = self.bk_mode;
        self.bk_mode = mode;
        prev
    }

    /// Win32 `SetBkColor`: set the background color used for opaque hatched brushes.
    pub fn set_bk_color(&mut self, color: Rgba) -> Rgba {
        let prev = self.bk_color;
        self.bk_color = color;
        prev
    }

    /// Win32 `SetBrushOrgEx`: set the brush pattern origin and return the previous origin.
    pub fn set_brush_org(&mut self, x: i32, y: i32) -> (i32, i32) {
        let prev = self.brush_origin;
        self.brush_origin = (x, y);
        prev
    }

    /// Resolve the active clipping region intersected with the framebuffer bounds.
    pub fn effective_clip(&self, fb_bounds: Rect) -> ClipRegion {
        match &self.clip_region {
            Some(rgn) => rgn.intersect_rect(fb_bounds),
            None => ClipRegion::from_rect(fb_bounds),
        }
    }
}

/// Provider of UxTheme nine-slice sprites and optional icons for `WinDrawExecutor`.
pub trait ThemeSpriteProvider {
    /// Look up the nine-slice sprite for `(class, part_id, state_id)`.
    fn get_sprite(
        &self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
    ) -> Option<&NineSliceSprite>;

    /// Optional solid fallback fill color when no sprite is registered.
    fn fallback_fill(&self, _class: ThemeClass, _part_id: i32, _state_id: i32) -> Option<Rgba> {
        None
    }

    /// Optional icon pixel lookup for `DrawIconEx` when inline pixels are omitted.
    fn get_icon(&self, _icon_id: u32, _width: u32, _height: u32) -> Option<&BitmapData> {
        None
    }
}

/// Empty theme provider that returns `None` for all lookups.
#[derive(Debug, Clone, Copy, Default)]
pub struct NullThemeProvider;

impl ThemeSpriteProvider for NullThemeProvider {
    fn get_sprite(
        &self,
        _class: ThemeClass,
        _part_id: i32,
        _state_id: i32,
    ) -> Option<&NineSliceSprite> {
        None
    }
}

/// In-memory `BTreeMap`-backed `ThemeSpriteProvider` keyed by `(ThemeClass, part_id)`
/// with optional per-state overrides and icon registry.
#[derive(Debug, Clone, Default)]
pub struct MapThemeProvider {
    part_sprites: BTreeMap<(ThemeClass, i32), NineSliceSprite>,
    state_sprites: BTreeMap<(ThemeClass, i32, i32), NineSliceSprite>,
    fallbacks: BTreeMap<(ThemeClass, i32), Rgba>,
    icons: BTreeMap<u32, BitmapData>,
}

impl MapThemeProvider {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a state-strip sprite shared across all states of `(class, part_id)`.
    pub fn insert_part_sprite(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        sprite: NineSliceSprite,
    ) {
        self.part_sprites.insert((class, part_id), sprite);
    }

    /// Register a sprite override for a specific `(class, part_id, state_id)`.
    pub fn insert_state_sprite(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        sprite: NineSliceSprite,
    ) {
        self.state_sprites
            .insert((class, part_id, state_id), sprite);
    }

    pub fn insert_fallback(&mut self, class: ThemeClass, part_id: i32, color: Rgba) {
        self.fallbacks.insert((class, part_id), color);
    }

    pub fn insert_icon(&mut self, icon_id: u32, bitmap: BitmapData) {
        self.icons.insert(icon_id, bitmap);
    }
}

impl ThemeSpriteProvider for MapThemeProvider {
    fn get_sprite(
        &self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
    ) -> Option<&NineSliceSprite> {
        self.state_sprites
            .get(&(class, part_id, state_id))
            .or_else(|| self.part_sprites.get(&(class, part_id)))
    }

    fn fallback_fill(&self, class: ThemeClass, part_id: i32, _state_id: i32) -> Option<Rgba> {
        self.fallbacks.get(&(class, part_id)).copied()
    }

    fn get_icon(&self, icon_id: u32, _width: u32, _height: u32) -> Option<&BitmapData> {
        self.icons.get(&icon_id)
    }
}

/// NT 5.1 classic 3D color palette used by `DrawEdge` and `DrawFrameControl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SysPalette {
    pub btn_face: Rgba,
    pub btn_highlight: Rgba,
    pub btn_light: Rgba,
    pub btn_shadow: Rgba,
    pub btn_dk_shadow: Rgba,
    pub btn_text: Rgba,
    pub gray_text: Rgba,
    pub window_bg: Rgba,
    pub window_frame: Rgba,
}

impl Default for SysPalette {
    fn default() -> Self {
        Self::xp_luna_classic()
    }
}

impl SysPalette {
    /// Standard Windows XP / NT 5.1 3D face and bevel colors.
    pub const fn xp_luna_classic() -> Self {
        Self {
            btn_face: Rgba::rgb(236, 233, 216),
            btn_highlight: Rgba::rgb(255, 255, 255),
            btn_light: Rgba::rgb(241, 239, 226),
            btn_shadow: Rgba::rgb(172, 168, 153),
            btn_dk_shadow: Rgba::rgb(113, 111, 100),
            btn_text: Rgba::rgb(0, 0, 0),
            gray_text: Rgba::rgb(172, 168, 153),
            window_bg: Rgba::rgb(255, 255, 255),
            window_frame: Rgba::rgb(0, 0, 0),
        }
    }
}

/// Summary returned by `WinDrawExecutor::execute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ExecutionReport {
    pub stats: DrawCallStats,
    pub theme_sprite_hits: u64,
    pub theme_sprite_misses: u64,
}

/// Software RGBA32 executor for `WinDrawList` streams.
#[derive(Debug, Clone, Copy, Default)]
pub struct WinDrawExecutor {
    pub palette: SysPalette,
}

impl WinDrawExecutor {
    pub const fn new() -> Self {
        Self {
            palette: SysPalette::xp_luna_classic(),
        }
    }

    pub const fn with_palette(palette: SysPalette) -> Self {
        Self { palette }
    }

    /// Execute every recorded `WinDrawCall` in `list` into `fb` (`w * h * 4` RGBA8888 bytes).
    pub fn execute(
        &self,
        list: &WinDrawList,
        provider: &dyn ThemeSpriteProvider,
        fb: &mut [u8],
        w: u32,
        h: u32,
    ) -> ExecutionReport {
        let mut state = GdiExecState::new();
        self.execute_with_state(list, provider, &mut state, fb, w, h)
    }

    /// Execute `list` using persistent `GdiExecState` (`SelectClipRgn`, `SetROP2`, hatched/pattern brush).
    pub fn execute_with_state(
        &self,
        list: &WinDrawList,
        provider: &dyn ThemeSpriteProvider,
        state: &mut GdiExecState,
        fb: &mut [u8],
        w: u32,
        h: u32,
    ) -> ExecutionReport {
        let mut report = ExecutionReport::default();
        if w == 0 || h == 0 || fb.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4)
        {
            return report;
        }

        let fb_bounds = Rect::new(0, 0, w as i32, h as i32);
        let mut active_clip = state.effective_clip(fb_bounds);

        for call in list.calls() {
            report.stats.record(call);
            match call {
                WinDrawCall::SetClip { rect } => {
                    state.select_clip_rgn(Some(ClipRegion::from_rect(rect.normalize())));
                    active_clip = state.effective_clip(fb_bounds);
                }
                WinDrawCall::ClearClip => {
                    state.select_clip_rgn(None);
                    active_clip = state.effective_clip(fb_bounds);
                }
                WinDrawCall::FillRect { rect, color } => {
                    fill_rect_rgn(fb, w, *rect, *color, state.rop2, &active_clip);
                }
                WinDrawCall::FrameRect {
                    rect,
                    color,
                    thickness,
                } => {
                    frame_rect_rgn(fb, w, *rect, *color, *thickness, state.rop2, &active_clip);
                }
                WinDrawCall::DrawEdge { rect, edge, flags } => {
                    self.draw_edge_rgn(fb, w, *rect, *edge, *flags, &active_clip);
                }
                WinDrawCall::DrawFrameControl {
                    rect,
                    control_type,
                    state: dfc_state,
                } => {
                    self.draw_frame_control_rgn(
                        fb,
                        w,
                        *rect,
                        *control_type,
                        *dfc_state,
                        &active_clip,
                    );
                }
                WinDrawCall::GradientFill {
                    rect,
                    start_color,
                    end_color,
                    direction,
                } => {
                    gradient_fill_rgn(
                        fb,
                        w,
                        *rect,
                        *start_color,
                        *end_color,
                        *direction,
                        &active_clip,
                    );
                }
                WinDrawCall::DrawThemeBackground {
                    class,
                    part_id,
                    state_id,
                    rect,
                    clip_rect,
                } => {
                    let eff_clip = match clip_rect {
                        Some(c) => active_clip.intersect_rect(c.normalize()),
                        None => active_clip.clone(),
                    };
                    if let Some(sprite) = provider.get_sprite(*class, *part_id, *state_id) {
                        report.theme_sprite_hits += 1;
                        for &cr in eff_clip.rects() {
                            draw_nine_slice_state_id(fb, w, h, sprite, *state_id, *rect, Some(cr));
                        }
                    } else {
                        report.theme_sprite_misses += 1;
                        if let Some(fill) = provider.fallback_fill(*class, *part_id, *state_id) {
                            fill_rect_rgn(fb, w, *rect, fill, Rop2::CopyPen, &eff_clip);
                        }
                    }
                }
                WinDrawCall::DrawThemeText {
                    text,
                    rect,
                    style,
                    ..
                } => {
                    draw_text_in_rect_rgn(fb, w, text, *rect, *style, &active_clip);
                }
                WinDrawCall::ExtTextOut {
                    x,
                    y,
                    clip_rect,
                    opaque_bg,
                    text,
                    style,
                } => {
                    let eff_clip = match clip_rect {
                        Some(c) => active_clip.intersect_rect(c.normalize()),
                        None => active_clip.clone(),
                    };
                    if let Some(bg) = opaque_bg {
                        if let Some(c) = clip_rect {
                            fill_rect_rgn(fb, w, *c, *bg, Rop2::CopyPen, &eff_clip);
                        } else {
                            let text_w = measure_text_width(text, *style);
                            let text_h = glyph_cell_height(*style);
                            fill_rect_rgn(
                                fb,
                                w,
                                Rect::from_xywh(*x, *y, text_w, text_h),
                                *bg,
                                Rop2::CopyPen,
                                &eff_clip,
                            );
                        }
                    }
                    draw_text_at_rgn(fb, w, *x, *y, text, *style, &eff_clip);
                }
                WinDrawCall::DrawIconEx {
                    x,
                    y,
                    width,
                    height,
                    icon_id,
                    pixels,
                } => {
                    let bmp = pixels
                        .as_ref()
                        .or_else(|| provider.get_icon(*icon_id, *width, *height));
                    if let Some(src) = bmp {
                        let dst_rect = Rect::from_xywh(*x, *y, *width as i32, *height as i32);
                        let src_rect = Rect::from_xywh(0, 0, src.width as i32, src.height as i32);
                        alpha_blend_rgn(
                            fb,
                            w,
                            dst_rect,
                            src,
                            src_rect,
                            BlendOp::default(),
                            &active_clip,
                        );
                    }
                }
                WinDrawCall::BitBlt {
                    dst_x,
                    dst_y,
                    width,
                    height,
                    src,
                    src_x,
                    src_y,
                    rop,
                } => {
                    let dst_rect = Rect::from_xywh(*dst_x, *dst_y, *width as i32, *height as i32);
                    let src_rect = Rect::from_xywh(*src_x, *src_y, *width as i32, *height as i32);
                    stretch_blt_rgn(fb, w, dst_rect, Some(src), src_rect, *rop, state, &active_clip);
                }
                WinDrawCall::StretchBlt {
                    dst_rect,
                    src,
                    src_rect,
                    rop,
                } => {
                    stretch_blt_rgn(fb, w, *dst_rect, Some(src), *src_rect, *rop, state, &active_clip);
                }
                WinDrawCall::AlphaBlend {
                    dst_rect,
                    src,
                    src_rect,
                    blend,
                } => {
                    alpha_blend_rgn(fb, w, *dst_rect, src, *src_rect, *blend, &active_clip);
                }
                WinDrawCall::Line {
                    x0,
                    y0,
                    x1,
                    y1,
                    color,
                    thickness,
                } => {
                    draw_line_rgn(
                        fb,
                        w,
                        *x0,
                        *y0,
                        *x1,
                        *y1,
                        *color,
                        *thickness,
                        state.rop2,
                        &active_clip,
                    );
                }
            }
        }

        report
    }

    /// Fill `rect` using the brush, ROP2, background mode, and clip region in `state`.
    pub fn fill_rect_with_brush(
        &self,
        state: &GdiExecState,
        fb: &mut [u8],
        w: u32,
        h: u32,
        rect: Rect,
    ) {
        if w == 0 || h == 0 || fb.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4)
        {
            return;
        }
        let fb_bounds = Rect::new(0, 0, w as i32, h as i32);
        let clip = state.effective_clip(fb_bounds);
        fill_rect_brush_rgn(fb, w, rect, state, &clip);
    }

    /// Execute Win32 `PatBlt` with any ternary ROP3 using the selected brush and clip region.
    pub fn pat_blt(
        &self,
        state: &GdiExecState,
        fb: &mut [u8],
        w: u32,
        h: u32,
        rect: Rect,
        rop: u32,
    ) {
        if w == 0 || h == 0 || fb.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4)
        {
            return;
        }
        let fb_bounds = Rect::new(0, 0, w as i32, h as i32);
        let clip = state.effective_clip(fb_bounds);
        stretch_blt_rgn(fb, w, rect, None, Rect::default(), rop, state, &clip);
    }

    /// Execute `BitBlt` or `StretchBlt` with full 256-entry ROP3, brush pattern, and clip region.
    #[allow(clippy::too_many_arguments)]
    pub fn bit_blt_rop3(
        &self,
        state: &GdiExecState,
        fb: &mut [u8],
        w: u32,
        h: u32,
        dst_rect: Rect,
        src: &BitmapData,
        src_rect: Rect,
        rop: u32,
    ) {
        if w == 0 || h == 0 || fb.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4)
        {
            return;
        }
        let fb_bounds = Rect::new(0, 0, w as i32, h as i32);
        let clip = state.effective_clip(fb_bounds);
        stretch_blt_rgn(fb, w, dst_rect, Some(src), src_rect, rop, state, &clip);
    }

    fn draw_edge_rgn(
        &self,
        fb: &mut [u8],
        fb_w: u32,
        rect: Rect,
        edge: u32,
        flags: u32,
        clip: &ClipRegion,
    ) {
        let mut r = rect.normalize();
        if r.is_empty() || clip.is_empty() {
            return;
        }

        let is_flat = (flags & BF_FLAT) != 0;
        let is_mono = (flags & BF_MONO) != 0;
        let is_soft = (flags & BF_SOFT) != 0;

        // Outer border pass.
        if (edge & (BDR_RAISEDOUTER | BDR_SUNKENOUTER)) != 0 {
            let raised = (edge & BDR_RAISEDOUTER) != 0;
            let (tl, br) = if is_mono {
                (self.palette.window_frame, self.palette.window_frame)
            } else if is_flat {
                (self.palette.btn_shadow, self.palette.btn_shadow)
            } else if raised {
                let tl = if is_soft {
                    self.palette.btn_highlight
                } else {
                    self.palette.btn_light
                };
                (tl, self.palette.btn_dk_shadow)
            } else {
                let tl = if is_soft {
                    self.palette.btn_dk_shadow
                } else {
                    self.palette.btn_shadow
                };
                (tl, self.palette.btn_highlight)
            };
            draw_bevel_ring_rgn(fb, fb_w, r, flags, tl, br, clip);
            r = shrink_rect_by_flags(r, flags);
        }

        // Inner border pass.
        if !r.is_empty() && (edge & (BDR_RAISEDINNER | BDR_SUNKENINNER)) != 0 {
            let raised = (edge & BDR_RAISEDINNER) != 0;
            let (tl, br) = if is_mono {
                (self.palette.window_bg, self.palette.window_bg)
            } else if is_flat {
                (self.palette.btn_face, self.palette.btn_face)
            } else if raised {
                let tl = if is_soft {
                    self.palette.btn_light
                } else {
                    self.palette.btn_highlight
                };
                (tl, self.palette.btn_shadow)
            } else {
                let tl = if is_soft {
                    self.palette.btn_shadow
                } else {
                    self.palette.btn_dk_shadow
                };
                (tl, self.palette.btn_light)
            };
            draw_bevel_ring_rgn(fb, fb_w, r, flags, tl, br, clip);
            r = shrink_rect_by_flags(r, flags);
        }

        if (flags & BF_MIDDLE) != 0 && !r.is_empty() {
            fill_rect_rgn(fb, fb_w, r, self.palette.btn_face, Rop2::CopyPen, clip);
        }
    }

    fn draw_frame_control_rgn(
        &self,
        fb: &mut [u8],
        fb_w: u32,
        rect: Rect,
        control_type: u32,
        state: u32,
        clip: &ClipRegion,
    ) {
        let r = rect.normalize();
        if r.is_empty() || clip.is_empty() {
            return;
        }

        let pushed = (state & DFCS_PUSHED) != 0;
        let inactive = (state & DFCS_INACTIVE) != 0;
        let glyph_color = if inactive {
            self.palette.gray_text
        } else {
            self.palette.btn_text
        };

        let mut base_edge_flags = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
        if (state & DFCS_FLAT) != 0 {
            base_edge_flags |= BF_FLAT;
        }
        if (state & DFCS_MONO) != 0 {
            base_edge_flags |= BF_MONO;
        }

        match control_type {
            DFC_CAPTION => {
                let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
                self.draw_edge_rgn(fb, fb_w, r, edge, base_edge_flags | BF_MIDDLE, clip);
                let sub = state & 0x001F;
                let offset = if pushed { 1 } else { 0 };
                let cx = r.left + r.width() / 2 + offset;
                let cy = r.top + r.height() / 2 + offset;
                match sub {
                    DFCS_CAPTIONCLOSE => {
                        draw_line_rgn(
                            fb,
                            fb_w,
                            cx - 3,
                            cy - 3,
                            cx + 3,
                            cy + 3,
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                        draw_line_rgn(
                            fb,
                            fb_w,
                            cx + 3,
                            cy - 3,
                            cx - 3,
                            cy + 3,
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                    DFCS_CAPTIONMIN => {
                        fill_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 3, cy + 2, 7, 2),
                            glyph_color,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                    DFCS_CAPTIONMAX => {
                        frame_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 4, cy - 3, 9, 7),
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                        fill_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 4, cy - 3, 9, 2),
                            glyph_color,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                    DFCS_CAPTIONRESTORE => {
                        frame_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 2, cy - 4, 6, 5),
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                        frame_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 4, cy - 1, 6, 5),
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                    DFCS_CAPTIONHELP => {
                        let style = TextStyle {
                            font_height: 7,
                            bold: true,
                            color: glyph_color,
                            flags: DT_CENTER | DT_VCENTER,
                        };
                        draw_text_in_rect_rgn(fb, fb_w, "?", r, style, clip);
                    }
                    _ => {}
                }
            }
            DFC_BUTTON => {
                let sub = state & 0x001F;
                if (sub & DFCS_BUTTONPUSH) != 0 {
                    let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
                    self.draw_edge_rgn(fb, fb_w, r, edge, base_edge_flags | BF_MIDDLE, clip);
                } else if (sub & DFCS_BUTTONRADIO) != 0 {
                    fill_rect_rgn(fb, fb_w, r, self.palette.window_bg, Rop2::CopyPen, clip);
                    self.draw_edge_rgn(fb, fb_w, r, EDGE_SUNKEN, base_edge_flags, clip);
                    if (state & DFCS_CHECKED) != 0 {
                        let cx = r.left + r.width() / 2;
                        let cy = r.top + r.height() / 2;
                        fill_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 2, cy - 2, 4, 4),
                            glyph_color,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                } else if sub == DFCS_BUTTONCHECK {
                    fill_rect_rgn(fb, fb_w, r, self.palette.window_bg, Rop2::CopyPen, clip);
                    self.draw_edge_rgn(fb, fb_w, r, EDGE_SUNKEN, base_edge_flags, clip);
                    if (state & DFCS_CHECKED) != 0 {
                        let cx = r.left + r.width() / 2;
                        let cy = r.top + r.height() / 2;
                        draw_line_rgn(
                            fb,
                            fb_w,
                            cx - 3,
                            cy,
                            cx - 1,
                            cy + 2,
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                        draw_line_rgn(
                            fb,
                            fb_w,
                            cx - 1,
                            cy + 2,
                            cx + 3,
                            cy - 2,
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                }
            }
            DFC_SCROLL => {
                let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
                self.draw_edge_rgn(fb, fb_w, r, edge, base_edge_flags | BF_MIDDLE, clip);
                let sub = state & 0x001F;
                let cx = r.left + r.width() / 2;
                let cy = r.top + r.height() / 2;
                match sub {
                    DFCS_SCROLLUP => {
                        for row in 0..3 {
                            fill_rect_rgn(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - row, cy - 1 + row, row * 2 + 1, 1),
                                glyph_color,
                                Rop2::CopyPen,
                                clip,
                            );
                        }
                    }
                    DFCS_SCROLLDOWN => {
                        for row in 0..3 {
                            fill_rect_rgn(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - (2 - row), cy - 1 + row, (2 - row) * 2 + 1, 1),
                                glyph_color,
                                Rop2::CopyPen,
                                clip,
                            );
                        }
                    }
                    DFCS_SCROLLLEFT => {
                        for col in 0..3 {
                            fill_rect_rgn(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - 1 + col, cy - col, 1, col * 2 + 1),
                                glyph_color,
                                Rop2::CopyPen,
                                clip,
                            );
                        }
                    }
                    DFCS_SCROLLRIGHT => {
                        for col in 0..3 {
                            fill_rect_rgn(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - 1 + col, cy - (2 - col), 1, (2 - col) * 2 + 1),
                                glyph_color,
                                Rop2::CopyPen,
                                clip,
                            );
                        }
                    }
                    _ => {}
                }
            }
            DFC_MENU | DFC_POPUPMENU => {
                fill_rect_rgn(fb, fb_w, r, self.palette.window_bg, Rop2::CopyPen, clip);
                let sub = state & 0x001F;
                let cx = r.left + r.width() / 2;
                let cy = r.top + r.height() / 2;
                match sub {
                    DFCS_MENUARROW => {
                        for col in 0..4 {
                            let h = (3 - col) * 2 + 1;
                            fill_rect_rgn(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - 2 + col, cy - (3 - col), 1, h),
                                glyph_color,
                                Rop2::CopyPen,
                                clip,
                            );
                        }
                    }
                    DFCS_MENUARROWRIGHT => {
                        for col in 0..4 {
                            let h = col * 2 + 1;
                            fill_rect_rgn(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - 2 + col, cy - col, 1, h),
                                glyph_color,
                                Rop2::CopyPen,
                                clip,
                            );
                        }
                    }
                    DFCS_MENUCHECK => {
                        draw_line_rgn(
                            fb,
                            fb_w,
                            cx - 3,
                            cy,
                            cx - 1,
                            cy + 2,
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                        draw_line_rgn(
                            fb,
                            fb_w,
                            cx - 1,
                            cy + 2,
                            cx + 3,
                            cy - 2,
                            glyph_color,
                            1,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                    DFCS_MENUBULLET => {
                        fill_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 2, cy - 2, 4, 4),
                            glyph_color,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                    _ => {}
                }
            }
            _ => {
                self.draw_edge_rgn(fb, fb_w, r, EDGE_RAISED, base_edge_flags | BF_MIDDLE, clip);
            }
        }
    }
}

#[inline]
fn shrink_rect_by_flags(mut r: Rect, flags: u32) -> Rect {
    if (flags & BF_LEFT) != 0 {
        r.left += 1;
    }
    if (flags & BF_TOP) != 0 {
        r.top += 1;
    }
    if (flags & BF_RIGHT) != 0 {
        r.right -= 1;
    }
    if (flags & BF_BOTTOM) != 0 {
        r.bottom -= 1;
    }
    r
}

fn draw_bevel_ring_rgn(
    fb: &mut [u8],
    fb_w: u32,
    r: Rect,
    flags: u32,
    tl_color: Rgba,
    br_color: Rgba,
    clip: &ClipRegion,
) {
    if (flags & BF_TOP) != 0 {
        fill_rect_rgn(
            fb,
            fb_w,
            Rect::new(r.left, r.top, r.right, r.top + 1),
            tl_color,
            Rop2::CopyPen,
            clip,
        );
    }
    if (flags & BF_LEFT) != 0 {
        fill_rect_rgn(
            fb,
            fb_w,
            Rect::new(r.left, r.top, r.left + 1, r.bottom),
            tl_color,
            Rop2::CopyPen,
            clip,
        );
    }
    if (flags & BF_BOTTOM) != 0 {
        fill_rect_rgn(
            fb,
            fb_w,
            Rect::new(r.left, r.bottom - 1, r.right, r.bottom),
            br_color,
            Rop2::CopyPen,
            clip,
        );
    }
    if (flags & BF_RIGHT) != 0 {
        fill_rect_rgn(
            fb,
            fb_w,
            Rect::new(r.right - 1, r.top, r.right, r.bottom),
            br_color,
            Rop2::CopyPen,
            clip,
        );
    }
}

#[inline]
fn write_pixel_rop2(fb: &mut [u8], fb_w: u32, x: i32, y: i32, color: Rgba, rop2: Rop2) {
    if x < 0 || y < 0 {
        return;
    }
    let idx = ((y as usize)
        .saturating_mul(fb_w as usize)
        .saturating_add(x as usize))
    .saturating_mul(4);
    if idx + 4 > fb.len() {
        return;
    }
    match rop2 {
        Rop2::CopyPen => {
            if color.a == 255 {
                fb[idx] = color.r;
                fb[idx + 1] = color.g;
                fb[idx + 2] = color.b;
                fb[idx + 3] = 255;
            } else if color.a > 0 {
                let sa = color.a as u32;
                let inv = 255 - sa;
                fb[idx] = ((color.r as u32 * sa + fb[idx] as u32 * inv + 127) / 255) as u8;
                fb[idx + 1] = ((color.g as u32 * sa + fb[idx + 1] as u32 * inv + 127) / 255) as u8;
                fb[idx + 2] = ((color.b as u32 * sa + fb[idx + 2] as u32 * inv + 127) / 255) as u8;
                fb[idx + 3] = (sa + (fb[idx + 3] as u32 * inv + 127) / 255).min(255) as u8;
            }
        }
        Rop2::Nop => {}
        _ => {
            fb[idx] = eval_rop2_byte(color.r, fb[idx], rop2);
            fb[idx + 1] = eval_rop2_byte(color.g, fb[idx + 1], rop2);
            fb[idx + 2] = eval_rop2_byte(color.b, fb[idx + 2], rop2);
            fb[idx + 3] = 255;
        }
    }
}

#[inline]
fn put_pixel_rgn(
    fb: &mut [u8],
    fb_w: u32,
    x: i32,
    y: i32,
    color: Rgba,
    rop2: Rop2,
    clip: &ClipRegion,
) {
    if !clip.contains(x, y) {
        return;
    }
    write_pixel_rop2(fb, fb_w, x, y, color, rop2);
}

fn fill_rect_rgn(
    fb: &mut [u8],
    fb_w: u32,
    rect: Rect,
    color: Rgba,
    rop2: Rop2,
    clip: &ClipRegion,
) {
    let norm = rect.normalize();
    if norm.is_empty() || clip.is_empty() {
        return;
    }
    if rop2 == Rop2::CopyPen && color.a == 0 {
        return;
    }
    if rop2 == Rop2::Nop {
        return;
    }
    for &cr in clip.rects() {
        let draw = norm.intersect(cr);
        if draw.is_empty() {
            continue;
        }
        for y in draw.top..draw.bottom {
            for x in draw.left..draw.right {
                write_pixel_rop2(fb, fb_w, x, y, color, rop2);
            }
        }
    }
}

fn fill_rect_brush_rgn(
    fb: &mut [u8],
    fb_w: u32,
    rect: Rect,
    state: &GdiExecState,
    clip: &ClipRegion,
) {
    let norm = rect.normalize();
    if norm.is_empty() || clip.is_empty() || matches!(state.brush, Brush::Null) {
        return;
    }
    if state.rop2 == Rop2::Nop {
        return;
    }
    let (ox, oy) = state.brush_origin;
    for &cr in clip.rects() {
        let draw = norm.intersect(cr);
        if draw.is_empty() {
            continue;
        }
        for y in draw.top..draw.bottom {
            for x in draw.left..draw.right {
                if let Some(c) =
                    state
                        .brush
                        .sample(x, y, ox, oy, state.bk_mode, state.bk_color)
                {
                    write_pixel_rop2(fb, fb_w, x, y, c, state.rop2);
                }
            }
        }
    }
}

fn frame_rect_rgn(
    fb: &mut [u8],
    fb_w: u32,
    rect: Rect,
    color: Rgba,
    thickness: u32,
    rop2: Rop2,
    clip: &ClipRegion,
) {
    let r = rect.normalize();
    let t = thickness.max(1) as i32;
    if r.is_empty() || clip.is_empty() {
        return;
    }
    let top_b = (r.top + t).min(r.bottom);
    let bot_t = (r.bottom - t).max(top_b);
    let left_r = (r.left + t).min(r.right);
    let right_l = (r.right - t).max(left_r);

    // Non-overlapping strips prevent double-application under XOR/invert ROP2 modes.
    fill_rect_rgn(fb, fb_w, Rect::new(r.left, r.top, r.right, top_b), color, rop2, clip);
    fill_rect_rgn(fb, fb_w, Rect::new(r.left, bot_t, r.right, r.bottom), color, rop2, clip);
    fill_rect_rgn(fb, fb_w, Rect::new(r.left, top_b, left_r, bot_t), color, rop2, clip);
    fill_rect_rgn(fb, fb_w, Rect::new(right_l, top_b, r.right, bot_t), color, rop2, clip);
}

fn gradient_fill_rgn(
    fb: &mut [u8],
    fb_w: u32,
    rect: Rect,
    start: Rgba,
    end: Rgba,
    direction: GradientDirection,
    clip: &ClipRegion,
) {
    let r = rect.normalize();
    if r.is_empty() || clip.is_empty() {
        return;
    }
    let span = match direction {
        GradientDirection::Horizontal => (r.width() - 1).max(1) as i64,
        GradientDirection::Vertical => (r.height() - 1).max(1) as i64,
    };

    for &cr in clip.rects() {
        let draw = r.intersect(cr);
        if draw.is_empty() {
            continue;
        }
        for y in draw.top..draw.bottom {
            for x in draw.left..draw.right {
                let pos = match direction {
                    GradientDirection::Horizontal => (x - r.left) as i64,
                    GradientDirection::Vertical => (y - r.top) as i64,
                };
                let lerp = |a: u8, b: u8| -> u8 {
                    let v = (a as i64) * (span - pos) + (b as i64) * pos;
                    ((v + span / 2) / span).clamp(0, 255) as u8
                };
                let c = Rgba::new(
                    lerp(start.r, end.r),
                    lerp(start.g, end.g),
                    lerp(start.b, end.b),
                    lerp(start.a, end.a),
                );
                write_pixel_rop2(fb, fb_w, x, y, c, Rop2::CopyPen);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn stretch_blt_rgn(
    fb: &mut [u8],
    fb_w: u32,
    dst_rect: Rect,
    src: Option<&BitmapData>,
    src_rect: Rect,
    rop: u32,
    state: &GdiExecState,
    clip: &ClipRegion,
) {
    let dst = dst_rect.normalize();
    if dst.is_empty() || clip.is_empty() {
        return;
    }
    let dw = dst.width() as u64;
    let dh = dst.height() as u64;
    let sr = src_rect.normalize();
    let sw = sr.width().max(0) as u64;
    let sh = sr.height().max(0) as u64;

    let uses_pat = rop3_uses_pattern(rop);
    let uses_src = rop3_uses_source(rop);
    let (ox, oy) = state.brush_origin;

    for &cr in clip.rects() {
        let draw = dst.intersect(cr);
        if draw.is_empty() {
            continue;
        }
        for py in draw.top..draw.bottom {
            let dy = (py - dst.top) as u64;
            let sy = if sh == 0 {
                sr.top
            } else {
                sr.top + ((dy * sh) / dh).min(sh - 1) as i32
            };
            for px in draw.left..draw.right {
                let idx = ((py as usize)
                    .saturating_mul(fb_w as usize)
                    .saturating_add(px as usize))
                .saturating_mul(4);
                if idx + 4 > fb.len() {
                    continue;
                }

                let pat = if uses_pat {
                    match state
                        .brush
                        .sample(px, py, ox, oy, state.bk_mode, state.bk_color)
                    {
                        Some(c) => c.to_bytes(),
                        None => continue,
                    }
                } else {
                    [255, 255, 255, 255]
                };

                let sp = if uses_src {
                    if let Some(src_bmp) = src {
                        let dx = (px - dst.left) as u64;
                        let sx = if sw == 0 {
                            sr.left
                        } else {
                            sr.left + ((dx * sw) / dw).min(sw - 1) as i32
                        };
                        if sx >= 0 && sy >= 0 {
                            src_bmp
                                .pixel_at(sx as u32, sy as u32)
                                .unwrap_or([0, 0, 0, 255])
                        } else {
                            [0, 0, 0, 255]
                        }
                    } else {
                        [0, 0, 0, 255]
                    }
                } else {
                    [0, 0, 0, 255]
                };

                let dp = [fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]];
                let out = apply_rop3(pat, sp, dp, rop);
                fb[idx] = out[0];
                fb[idx + 1] = out[1];
                fb[idx + 2] = out[2];
                fb[idx + 3] = out[3];
            }
        }
    }
}

fn alpha_blend_rgn(
    fb: &mut [u8],
    fb_w: u32,
    dst_rect: Rect,
    src: &BitmapData,
    src_rect: Rect,
    blend: BlendOp,
    clip: &ClipRegion,
) {
    let dst = dst_rect.normalize();
    if dst.is_empty() || clip.is_empty() || blend.source_constant_alpha == 0 {
        return;
    }
    let sr = src_rect.normalize();
    if sr.is_empty() {
        return;
    }
    let dw = dst.width() as u64;
    let dh = dst.height() as u64;
    let sw = sr.width() as u64;
    let sh = sr.height() as u64;
    let sca = blend.source_constant_alpha as u32;

    for &cr in clip.rects() {
        let draw = dst.intersect(cr);
        if draw.is_empty() {
            continue;
        }
        for py in draw.top..draw.bottom {
            let dy = (py - dst.top) as u64;
            let sy = sr.top + ((dy * sh) / dh).min(sh - 1) as i32;
            for px in draw.left..draw.right {
                let dx = (px - dst.left) as u64;
                let sx = sr.left + ((dx * sw) / dw).min(sw - 1) as i32;
                if sx < 0 || sy < 0 {
                    continue;
                }
                let Some(sp) = src.pixel_at(sx as u32, sy as u32) else {
                    continue;
                };
                let idx = ((py as usize)
                    .saturating_mul(fb_w as usize)
                    .saturating_add(px as usize))
                .saturating_mul(4);
                if idx + 4 > fb.len() {
                    continue;
                }

                let eff_a = if blend.per_pixel_alpha {
                    ((sp[3] as u32) * sca + 127) / 255
                } else {
                    sca
                };
                if eff_a == 0 {
                    continue;
                }
                let inv = 255 - eff_a;
                let dr = fb[idx] as u32;
                let dg = fb[idx + 1] as u32;
                let db = fb[idx + 2] as u32;
                let da = fb[idx + 3] as u32;

                if blend.premultiplied {
                    let sr_p = ((sp[0] as u32) * sca + 127) / 255;
                    let sg_p = ((sp[1] as u32) * sca + 127) / 255;
                    let sb_p = ((sp[2] as u32) * sca + 127) / 255;
                    fb[idx] = (sr_p + (dr * inv + 127) / 255).min(255) as u8;
                    fb[idx + 1] = (sg_p + (dg * inv + 127) / 255).min(255) as u8;
                    fb[idx + 2] = (sb_p + (db * inv + 127) / 255).min(255) as u8;
                    fb[idx + 3] = (eff_a + (da * inv + 127) / 255).min(255) as u8;
                } else {
                    fb[idx] = ((sp[0] as u32 * eff_a + dr * inv + 127) / 255) as u8;
                    fb[idx + 1] = ((sp[1] as u32 * eff_a + dg * inv + 127) / 255) as u8;
                    fb[idx + 2] = ((sp[2] as u32 * eff_a + db * inv + 127) / 255) as u8;
                    fb[idx + 3] = (eff_a + (da * inv + 127) / 255).min(255) as u8;
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_line_rgn(
    fb: &mut [u8],
    fb_w: u32,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    color: Rgba,
    thickness: u32,
    rop2: Rop2,
    clip: &ClipRegion,
) {
    if clip.is_empty() || rop2 == Rop2::Nop {
        return;
    }
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let half = (thickness.max(1) as i32) / 2;
    let size = thickness.max(1) as i32;

    loop {
        if size <= 1 {
            put_pixel_rgn(fb, fb_w, x0, y0, color, rop2, clip);
        } else {
            fill_rect_rgn(
                fb,
                fb_w,
                Rect::from_xywh(x0 - half, y0 - half, size, size),
                color,
                rop2,
                clip,
            );
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

#[inline]
fn glyph_scale(style: TextStyle) -> i32 {
    (style.font_height / 7).max(1) as i32
}

#[inline]
fn glyph_cell_height(style: TextStyle) -> i32 {
    7 * glyph_scale(style)
}

fn measure_text_width(text: &str, style: TextStyle) -> i32 {
    let scale = glyph_scale(style);
    let advance = 6 * scale;
    let count = text.chars().count() as i32;
    if count == 0 {
        0
    } else {
        count * advance - scale + if style.bold { 1 } else { 0 }
    }
}

/// Process Win32 `DrawText` `&` mnemonic prefixes unless `DT_NOPREFIX` is set.
fn process_mnemonic_prefix(text: &str, flags: u32) -> (String, Option<usize>) {
    if (flags & DT_NOPREFIX) != 0 || !text.contains('&') {
        return (String::from(text), None);
    }
    let mut out = String::with_capacity(text.len());
    let mut underline_idx = None;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '&' {
            if chars.peek() == Some(&'&') {
                chars.next();
                out.push('&');
            } else if let Some(next_ch) = chars.next() {
                underline_idx = Some(out.chars().count());
                out.push(next_ch);
            }
        } else {
            out.push(ch);
        }
    }
    (out, underline_idx)
}

fn apply_end_ellipsis(text: &str, max_width: i32, style: TextStyle) -> String {
    if measure_text_width(text, style) <= max_width {
        return String::from(text);
    }
    let ellipsis = "...";
    if measure_text_width(ellipsis, style) > max_width {
        return String::new();
    }
    let mut best = String::from(ellipsis);
    let mut prefix = String::new();
    for ch in text.chars() {
        prefix.push(ch);
        let mut candidate = prefix.clone();
        candidate.push_str(ellipsis);
        if measure_text_width(&candidate, style) <= max_width {
            best = candidate;
        } else {
            break;
        }
    }
    best
}

fn draw_text_in_rect_rgn(
    fb: &mut [u8],
    fb_w: u32,
    text: &str,
    rect: Rect,
    style: TextStyle,
    clip: &ClipRegion,
) {
    let r = rect.normalize();
    let eff_clip = clip.intersect_rect(r);
    if eff_clip.is_empty() || text.is_empty() {
        return;
    }

    let (processed, mut underline_idx) = process_mnemonic_prefix(text, style.flags);
    let final_text = if (style.flags & DT_END_ELLIPSIS) != 0 {
        let ellipsized = apply_end_ellipsis(&processed, r.width(), style);
        if ellipsized.len() < processed.len()
            && let Some(idx) = underline_idx
            && idx >= ellipsized.chars().count().saturating_sub(3)
        {
            underline_idx = None;
        }
        ellipsized
    } else {
        processed
    };
    if final_text.is_empty() {
        return;
    }

    let tw = measure_text_width(&final_text, style);
    let th = glyph_cell_height(style);

    let x = if (style.flags & DT_CENTER) != 0 {
        r.left + (r.width() - tw) / 2
    } else if (style.flags & DT_RIGHT) != 0 {
        r.right - tw
    } else {
        r.left
    };

    let y = if (style.flags & DT_VCENTER) != 0 {
        r.top + (r.height() - th) / 2
    } else if (style.flags & DT_BOTTOM) != 0 {
        r.bottom - th
    } else {
        r.top
    };

    draw_text_at_rgn(fb, fb_w, x, y, &final_text, style, &eff_clip);

    if let Some(u_idx) = underline_idx {
        let scale = glyph_scale(style);
        let ux = x + (u_idx as i32) * 6 * scale;
        let uy = y + 7 * scale;
        fill_rect_rgn(
            fb,
            fb_w,
            Rect::from_xywh(ux, uy, 5 * scale, scale),
            style.color,
            Rop2::CopyPen,
            &eff_clip,
        );
    }
}

fn draw_text_at_rgn(
    fb: &mut [u8],
    fb_w: u32,
    x: i32,
    y: i32,
    text: &str,
    style: TextStyle,
    clip: &ClipRegion,
) {
    if clip.is_empty() || text.is_empty() {
        return;
    }
    let scale = glyph_scale(style);
    let mut cursor_x = x;

    for ch in text.chars() {
        let rows = glyph_5x7(ch);
        for (row_idx, &bits) in rows.iter().enumerate() {
            for col_idx in 0..5 {
                if (bits & (1 << (4 - col_idx))) != 0 {
                    let px = cursor_x + col_idx * scale;
                    let py = y + (row_idx as i32) * scale;
                    fill_rect_rgn(
                        fb,
                        fb_w,
                        Rect::from_xywh(px, py, scale, scale),
                        style.color,
                        Rop2::CopyPen,
                        clip,
                    );
                    if style.bold {
                        fill_rect_rgn(
                            fb,
                            fb_w,
                            Rect::from_xywh(px + 1, py, scale, scale),
                            style.color,
                            Rop2::CopyPen,
                            clip,
                        );
                    }
                }
            }
        }
        cursor_x += 6 * scale;
    }
}

/// Compact 5x7 uppercase/ASCII bitmap glyph table for `#![no_std]` text rasterization.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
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
        _ => [0x1F, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1F],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn read_px(fb: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * w + x) * 4) as usize;
        [fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]]
    }

    #[test]
    fn clip_region_combine_modes_and_complexity() {
        let a = ClipRegion::from_rect(Rect::from_xywh(0, 0, 10, 10));
        let b = ClipRegion::from_rect(Rect::from_xywh(5, 5, 10, 10));

        // AND -> single 5x5 overlap
        let r_and = a.combine(&b, ClipCombineMode::And);
        assert_eq!(r_and.complexity(), RegionComplexity::Simple);
        assert_eq!(r_and.rects(), &[Rect::new(5, 5, 10, 10)]);

        // OR -> L-shaped complex region
        let r_or = a.combine(&b, ClipCombineMode::Or);
        assert_eq!(r_or.complexity(), RegionComplexity::Complex);
        assert!(r_or.contains(0, 0));
        assert!(r_or.contains(7, 7));
        assert!(r_or.contains(14, 14));
        assert!(!r_or.contains(14, 0));
        assert!(!r_or.contains(0, 14));

        // DIFF (A - B) -> excludes bottom-right 5x5 quadrant of A
        let r_diff = a.combine(&b, ClipCombineMode::Diff);
        assert_eq!(r_diff.complexity(), RegionComplexity::Complex);
        assert!(r_diff.contains(2, 2));
        assert!(r_diff.contains(7, 2));
        assert!(r_diff.contains(2, 7));
        assert!(!r_diff.contains(7, 7));

        // XOR -> symmetric difference excludes overlap
        let r_xor = a.combine(&b, ClipCombineMode::Xor);
        assert_eq!(r_xor.complexity(), RegionComplexity::Complex);
        assert!(r_xor.contains(2, 2));
        assert!(r_xor.contains(12, 12));
        assert!(!r_xor.contains(7, 7));

        // Disjoint AND -> NULLREGION
        let c = ClipRegion::from_rect(Rect::from_xywh(20, 20, 4, 4));
        let r_null = a.combine(&c, ClipCombineMode::And);
        assert_eq!(r_null.complexity(), RegionComplexity::Null);
        assert!(r_null.is_empty());
    }

    #[test]
    fn select_clip_rgn_donut_clips_all_draw_calls() {
        let w = 24u32;
        let h = 24u32;
        let bounds = Rect::new(0, 0, w as i32, h as i32);
        let mut fb = vec![0u8; (w * h * 4) as usize];

        let mut state = GdiExecState::new();
        assert_eq!(
            state.select_clip_rgn(Some(ClipRegion::from_rect(Rect::from_xywh(2, 2, 20, 20)))),
            RegionComplexity::Simple
        );
        // Punch a 8x8 hole in the center using ExcludeClipRect -> COMPLEXREGION.
        assert_eq!(
            state.exclude_clip_rect(Rect::from_xywh(8, 8, 8, 8), bounds),
            RegionComplexity::Complex
        );

        let mut list = WinDrawList::new();
        list.fill_rect(bounds, Rgba::rgb(200, 50, 10));

        let exec = WinDrawExecutor::new();
        exec.execute_with_state(&list, &NullThemeProvider, &mut state, &mut fb, w, h);

        // Outside outer clip remains untouched.
        assert_eq!(read_px(&fb, w, 0, 0), [0, 0, 0, 0]);
        assert_eq!(read_px(&fb, w, 23, 23), [0, 0, 0, 0]);
        // Inside donut ring is filled.
        assert_eq!(read_px(&fb, w, 4, 4), [200, 50, 10, 255]);
        assert_eq!(read_px(&fb, w, 19, 19), [200, 50, 10, 255]);
        // Inside excluded center hole remains untouched.
        assert_eq!(read_px(&fb, w, 10, 10), [0, 0, 0, 0]);
        assert_eq!(read_px(&fb, w, 15, 15), [0, 0, 0, 0]);
    }

    #[test]
    fn rop2_modes_fill_and_line() {
        let w = 16u32;
        let h = 16u32;
        let mut fb = vec![0u8; (w * h * 4) as usize];
        let exec = WinDrawExecutor::new();
        let mut state = GdiExecState::new();

        // Fill background with (0xAA, 0x55, 0x0F).
        let mut bg = WinDrawList::new();
        bg.fill_rect(Rect::from_xywh(0, 0, 16, 16), Rgba::rgb(0xAA, 0x55, 0x0F));
        exec.execute_with_state(&bg, &NullThemeProvider, &mut state, &mut fb, w, h);

        // R2_XORPEN with (0xFF, 0xFF, 0x0F) -> (0x55, 0xAA, 0x00).
        assert_eq!(state.set_rop2(Rop2::XorPen), Rop2::CopyPen);
        let mut xor_list = WinDrawList::new();
        xor_list.fill_rect(Rect::from_xywh(0, 0, 8, 8), Rgba::rgb(0xFF, 0xFF, 0x0F));
        exec.execute_with_state(&xor_list, &NullThemeProvider, &mut state, &mut fb, w, h);
        assert_eq!(read_px(&fb, w, 2, 2), [0x55, 0xAA, 0x00, 255]);

        // R2_NOT inverts destination regardless of pen color -> (0x55, 0xAA, 0xF0).
        state.set_rop2(Rop2::Not);
        let mut not_list = WinDrawList::new();
        not_list.line(8, 2, 14, 2, Rgba::rgb(1, 2, 3), 1);
        exec.execute_with_state(&not_list, &NullThemeProvider, &mut state, &mut fb, w, h);
        assert_eq!(read_px(&fb, w, 10, 2), [0x55, 0xAA, 0xF0, 255]);

        // R2_MASKPEN (P & D) on (0xAA, 0x55, 0x0F) with (0xF0, 0x0F, 0xFF) -> (0xA0, 0x05, 0x0F).
        state.set_rop2(Rop2::MaskPen);
        let mut and_list = WinDrawList::new();
        and_list.fill_rect(Rect::from_xywh(8, 8, 4, 4), Rgba::rgb(0xF0, 0x0F, 0xFF));
        exec.execute_with_state(&and_list, &NullThemeProvider, &mut state, &mut fb, w, h);
        assert_eq!(read_px(&fb, w, 9, 9), [0xA0, 0x05, 0x0F, 255]);
    }

    #[test]
    fn rop3_full_256_truth_table_and_pattern_blits() {
        // Exhaustively verify all 256 ROP3 truth-table indices on a known (P, S, D) bit triple.
        let p = 0b1111_0000u8;
        let s = 0b1100_1100u8;
        let d = 0b1010_1010u8;
        for idx in 0u8..=255 {
            assert_eq!(eval_rop3_byte(p, s, d, idx), idx);
        }

        // Verify SRCERASE (S & !D), MERGECOPY (P & S), PATINVERT (P ^ D), and PATCOPY (P).
        let w = 8u32;
        let h = 8u32;
        let mut fb = vec![0u8; (w * h * 4) as usize];
        let exec = WinDrawExecutor::new();
        let mut state = GdiExecState::new();
        state.select_brush(Brush::Solid(Rgba::rgb(0xF0, 0x0F, 0xAA)));

        // Initialize destination to (0x33, 0xCC, 0x55).
        let mut init = WinDrawList::new();
        init.fill_rect(Rect::from_xywh(0, 0, 8, 8), Rgba::rgb(0x33, 0xCC, 0x55));
        exec.execute_with_state(&init, &NullThemeProvider, &mut state, &mut fb, w, h);

        let src = BitmapData::solid(4, 4, Rgba::rgb(0xFF, 0xF0, 0xFF));

        // MERGECOPY (P & S): (0xF0 & 0xFF, 0x0F & 0xF0, 0xAA & 0xFF) = (0xF0, 0x00, 0xAA).
        exec.bit_blt_rop3(
            &state,
            &mut fb,
            w,
            h,
            Rect::from_xywh(0, 0, 4, 4),
            &src,
            Rect::from_xywh(0, 0, 4, 4),
            ROP_MERGECOPY,
        );
        assert_eq!(read_px(&fb, w, 1, 1), [0xF0, 0x00, 0xAA, 255]);

        // SRCERASE (S & !D): (0xFF & !0x33, 0xF0 & !0xCC, 0xFF & !0x55) = (0xCC, 0x30, 0xAA).
        exec.bit_blt_rop3(
            &state,
            &mut fb,
            w,
            h,
            Rect::from_xywh(4, 0, 4, 4),
            &src,
            Rect::from_xywh(0, 0, 4, 4),
            ROP_SRCERASE,
        );
        assert_eq!(read_px(&fb, w, 5, 1), [0xCC, 0x30, 0xAA, 255]);

        // PATINVERT (P ^ D): (0xF0 ^ 0x33, 0x0F ^ 0xCC, 0xAA ^ 0x55) = (0xC3, 0xC3, 0xFF).
        exec.pat_blt(&state, &mut fb, w, h, Rect::from_xywh(0, 4, 4, 4), ROP_PATINVERT);
        assert_eq!(read_px(&fb, w, 1, 5), [0xC3, 0xC3, 0xFF, 255]);

        // PATCOPY (P): (0xF0, 0x0F, 0xAA).
        exec.pat_blt(&state, &mut fb, w, h, Rect::from_xywh(4, 4, 4, 4), ROP_PATCOPY);
        assert_eq!(read_px(&fb, w, 5, 5), [0xF0, 0x0F, 0xAA, 255]);
    }

    #[test]
    fn hatched_brushes_opaque_transparent_and_origin() {
        let w = 16u32;
        let h = 16u32;
        let mut fb = vec![0u8; (w * h * 4) as usize];
        let exec = WinDrawExecutor::new();
        let mut state = GdiExecState::new();

        // Fill background with blue.
        let mut bg = WinDrawList::new();
        bg.fill_rect(Rect::from_xywh(0, 0, 16, 16), Rgba::rgb(0, 0, 200));
        exec.execute_with_state(&bg, &NullThemeProvider, &mut state, &mut fb, w, h);

        // HS_DIAGCROSS in transparent mode: diagonal pixels become red, gaps stay blue.
        state.select_brush(Brush::Hatched {
            style: HatchStyle::DiagCross,
            color: Rgba::rgb(255, 0, 0),
        });
        state.set_bk_mode(BkMode::Transparent);
        exec.fill_rect_with_brush(&state, &mut fb, w, h, Rect::from_xywh(0, 0, 8, 8));

        assert_eq!(read_px(&fb, w, 0, 0), [255, 0, 0, 255]);
        assert_eq!(read_px(&fb, w, 7, 0), [255, 0, 0, 255]);
        assert_eq!(read_px(&fb, w, 3, 3), [255, 0, 0, 255]);
        assert_eq!(read_px(&fb, w, 1, 0), [0, 0, 200, 255]);

        // HS_HORIZONTAL in opaque mode with green bk_color and brush origin shifted by y=+1.
        // Default HS_HORIZONTAL draws on y % 8 == 3; with origin (0, 1) it draws on y % 8 == 4.
        state.select_brush(Brush::Hatched {
            style: HatchStyle::Horizontal,
            color: Rgba::rgb(255, 255, 0),
        });
        state.set_bk_mode(BkMode::Opaque);
        state.set_bk_color(Rgba::rgb(0, 180, 0));
        state.set_brush_org(0, 1);
        exec.pat_blt(&state, &mut fb, w, h, Rect::from_xywh(8, 0, 8, 8), ROP_PATCOPY);

        assert_eq!(read_px(&fb, w, 10, 4), [255, 255, 0, 255]);
        assert_eq!(read_px(&fb, w, 10, 3), [0, 180, 0, 255]);
    }

    #[test]
    fn draw_text_mnemonic_and_end_ellipsis() {
        let w = 48u32;
        let h = 16u32;
        let mut fb = vec![0u8; (w * h * 4) as usize];
        let exec = WinDrawExecutor::new();
        let mut list = WinDrawList::new();

        list.draw_theme_text(
            ThemeClass::Button,
            1,
            1,
            "&OK",
            Rect::from_xywh(0, 0, 20, 12),
            TextStyle {
                font_height: 7,
                bold: false,
                color: Rgba::rgb(255, 255, 255),
                flags: 0,
            },
        );
        list.draw_theme_text(
            ThemeClass::Button,
            1,
            1,
            "ABCDEFGHIJ",
            Rect::from_xywh(22, 0, 24, 10),
            TextStyle {
                font_height: 7,
                bold: false,
                color: Rgba::rgb(0, 255, 0),
                flags: DT_END_ELLIPSIS | DT_NOPREFIX,
            },
        );

        exec.execute(&list, &NullThemeProvider, &mut fb, w, h);

        // Underline under 'O' at y = 7 (0..5 in x).
        assert_eq!(read_px(&fb, w, 0, 7), [255, 255, 255, 255]);
        assert_eq!(read_px(&fb, w, 4, 7), [255, 255, 255, 255]);
        // Ellipsized text stays clipped within 22..46.
        let mut green_count = 0u32;
        for y in 0..10 {
            for x in 22..46 {
                if read_px(&fb, w, x, y) == [0, 255, 0, 255] {
                    green_count += 1;
                }
            }
        }
        assert!(green_count >= 12);
    }
}
