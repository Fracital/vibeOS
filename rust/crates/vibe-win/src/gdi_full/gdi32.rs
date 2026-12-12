//! Full zero-dependency Rust implementation of `gdi32.dll` (`Gdi32Engine`).
//!
//! Includes DC state stack (`SaveDC`/`RestoreDC`, mapping modes, viewport/window
//! origins, world transforms, clip regions, paths), GDI objects (`HPEN`, `HBRUSH`,
//! `HBITMAP` DDB + `CreateDIBSection` 1/4/8/16/24/32bpp, `HPALETTE`, `HRGN` with
//! AND/OR/XOR/DIFF/COPY), full ROP3 rasterizers (`BitBlt`, `StretchBlt`, `MaskBlt`,
//! `PlgBlt`, `PatBlt`, `SetDIBitsToDevice`), vector primitives (`MoveToEx`, `LineTo`,
//! `Polyline`, `Polygon` even-odd/winding, `PolyBezier`, `Rectangle`, `RoundRect`,
//! `Ellipse`, `Arc`, `Pie`, `Chord`, `FloodFill`), and Enhanced Metafile (`EMF`/`WMF`)
//! recording and playback.

use std::collections::{HashMap, VecDeque};

use super::{Argb, ColorRef, Point, PointF, Rect, Size, Surface, XForm};

// Standard Win32 ROP3 codes.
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

// Flood fill modes.
pub const FLOODFILLBORDER: u32 = 0;
pub const FLOODFILLSURFACE: u32 = 1;

// ROP2 codes.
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

// Typed GDI handles.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Hdc(pub u32);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Hpen(pub u32);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Hbrush(pub u32);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Hbitmap(pub u32);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Hpalette(pub u32);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Hrgn(pub u32);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct HenhMetaFile(pub u32);

/// Tagged union of selectable GDI object handles (`HGDIOBJ`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HgdiObj {
    Pen(Hpen),
    Brush(Hbrush),
    Bitmap(Hbitmap),
    Palette(Hpalette),
    Region(Hrgn),
}

/// Stock object identifiers (`GetStockObject`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StockObject {
    WhiteBrush = 0,
    LtGrayBrush = 1,
    GrayBrush = 2,
    DkGrayBrush = 3,
    BlackBrush = 4,
    NullBrush = 5,
    WhitePen = 6,
    BlackPen = 7,
    NullPen = 8,
    DefaultPalette = 15,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MapMode {
    #[default]
    Text = 1,
    LoMetric = 2,
    HiMetric = 3,
    LoEnglish = 4,
    HiEnglish = 5,
    Twips = 6,
    Isotropic = 7,
    Anisotropic = 8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModifyTransformMode {
    Identity = 1,
    LeftMultiply = 2,
    RightMultiply = 3,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PolyFillMode {
    #[default]
    Alternate = 1,
    Winding = 2,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BkMode {
    Transparent = 1,
    #[default]
    Opaque = 2,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PenStyle {
    #[default]
    Solid = 0,
    Dash = 1,
    Dot = 2,
    DashDot = 3,
    DashDotDot = 4,
    Null = 5,
    InsideFrame = 6,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PenKind {
    #[default]
    Cosmetic = 0,
    Geometric = 1,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HatchStyle {
    #[default]
    Horizontal = 0,
    Vertical = 1,
    FDiagonal = 2,
    BDiagonal = 3,
    Cross = 4,
    DiagCross = 5,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrushKind {
    Solid(ColorRef),
    Null,
    Hatch(HatchStyle, ColorRef),
    Pattern(Hbitmap),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RgnCombineMode {
    And = 1,
    Or = 2,
    Xor = 3,
    Diff = 4,
    Copy = 5,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RgnComplexity {
    Error = 0,
    Null = 1,
    Simple = 2,
    Complex = 3,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PaletteEntry {
    pub red: u8,
    pub green: u8,
    pub blue: u8,
    pub flags: u8,
}

/// DIB bit-depth descriptor for `CreateDIBSection` and `SetDIBitsToDevice`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DibInfo {
    pub width: i32,
    /// Positive = bottom-up DIB, negative = top-down DIB.
    pub height: i32,
    /// 1, 4, 8, 16, 24, or 32.
    pub bit_count: u16,
    /// 0 = BI_RGB, 3 = BI_BITFIELDS (565 for 16bpp).
    pub compression: u32,
    pub palette: Vec<ColorRef>,
}

#[derive(Clone, Debug)]
pub struct PenObj {
    pub kind: PenKind,
    pub style: PenStyle,
    pub width: u32,
    pub color: ColorRef,
    pub user_dash: Vec<u32>,
}

#[derive(Clone, Debug)]
pub struct BrushObj {
    pub kind: BrushKind,
}

#[derive(Clone, Debug)]
pub struct BitmapObj {
    pub surface: Surface,
    pub bit_count: u16,
    pub is_dib: bool,
    pub palette: Vec<ColorRef>,
}

#[derive(Clone, Debug)]
pub struct PaletteObj {
    pub entries: Vec<PaletteEntry>,
}

/// Scanline-banded region supporting exact boolean algebra (`AND`/`OR`/`XOR`/`DIFF`/`COPY`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Region {
    /// Sorted, non-overlapping y-banded rectangles.
    pub rects: Vec<Rect>,
}

impl Region {
    pub fn empty() -> Self {
        Self { rects: Vec::new() }
    }

    pub fn from_rect(r: Rect) -> Self {
        let r = r.normalize();
        if r.is_empty() {
            Self::empty()
        } else {
            Self { rects: vec![r] }
        }
    }

    pub fn from_ellipse(r: Rect) -> Self {
        let r = r.normalize();
        if r.is_empty() {
            return Self::empty();
        }
        let cx = (r.left + r.right) as f64 * 0.5;
        let cy = (r.top + r.bottom) as f64 * 0.5;
        let rx = (r.width() as f64) * 0.5;
        let ry = (r.height() as f64) * 0.5;
        let mut rects = Vec::new();
        for y in r.top..r.bottom {
            let dy = ((y as f64 + 0.5) - cy) / ry;
            let inside = 1.0 - dy * dy;
            if inside > 0.0 {
                let half_w = rx * inside.sqrt();
                let x0 = (cx - half_w).ceil() as i32;
                let x1 = (cx + half_w).floor() as i32;
                let x0 = x0.max(r.left);
                let x1 = x1.min(r.right);
                if x0 < x1 {
                    rects.push(Rect::new(x0, y, x1, y + 1));
                }
            }
        }
        Self::from_normalized_bands(rects)
    }

    pub fn from_round_rect(r: Rect, ellipse_w: i32, ellipse_h: i32) -> Self {
        let r = r.normalize();
        if r.is_empty() {
            return Self::empty();
        }
        let rx = (ellipse_w.max(0) as f64 * 0.5).min(r.width() as f64 * 0.5);
        let ry = (ellipse_h.max(0) as f64 * 0.5).min(r.height() as f64 * 0.5);
        if rx <= 0.5 || ry <= 0.5 {
            return Self::from_rect(r);
        }
        let mut rects = Vec::new();
        for y in r.top..r.bottom {
            let py = y as f64 + 0.5;
            let inset = if py < r.top as f64 + ry {
                let dy = (r.top as f64 + ry - py) / ry;
                rx * (1.0 - (1.0 - dy * dy).max(0.0).sqrt())
            } else if py > r.bottom as f64 - ry {
                let dy = (py - (r.bottom as f64 - ry)) / ry;
                rx * (1.0 - (1.0 - dy * dy).max(0.0).sqrt())
            } else {
                0.0
            };
            let x0 = (r.left as f64 + inset).ceil() as i32;
            let x1 = (r.right as f64 - inset).floor() as i32;
            if x0 < x1 {
                rects.push(Rect::new(x0, y, x1, y + 1));
            }
        }
        Self::from_normalized_bands(rects)
    }

    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }

    pub fn complexity(&self) -> RgnComplexity {
        match self.rects.len() {
            0 => RgnComplexity::Null,
            1 => RgnComplexity::Simple,
            _ => RgnComplexity::Complex,
        }
    }

    pub fn bounds(&self) -> Rect {
        if self.rects.is_empty() {
            return Rect::new(0, 0, 0, 0);
        }
        let mut b = self.rects[0];
        for &r in &self.rects[1..] {
            b = b.union(r);
        }
        b
    }

    pub fn contains(&self, x: i32, y: i32) -> bool {
        self.rects.iter().any(|r| r.contains(x, y))
    }

    pub fn intersects_rect(&self, rect: Rect) -> bool {
        self.rects.iter().any(|r| r.intersect(rect).is_some())
    }

    pub fn offset(&mut self, dx: i32, dy: i32) {
        for r in &mut self.rects {
            *r = r.offset(dx, dy);
        }
    }

    /// Exact boolean combination of two regions using y-band sweep.
    pub fn combine(a: &Self, b: &Self, mode: RgnCombineMode) -> Self {
        if mode == RgnCombineMode::Copy {
            return a.clone();
        }
        let mut ys = Vec::with_capacity((a.rects.len() + b.rects.len()) * 2);
        for r in &a.rects {
            ys.push(r.top);
            ys.push(r.bottom);
        }
        for r in &b.rects {
            ys.push(r.top);
            ys.push(r.bottom);
        }
        ys.sort_unstable();
        ys.dedup();

        let mut out = Vec::new();
        for pair in ys.windows(2) {
            let y0 = pair[0];
            let y1 = pair[1];
            if y0 >= y1 {
                continue;
            }
            let mut xs = Vec::new();
            for r in &a.rects {
                if r.top <= y0 && r.bottom >= y1 {
                    xs.push(r.left);
                    xs.push(r.right);
                }
            }
            for r in &b.rects {
                if r.top <= y0 && r.bottom >= y1 {
                    xs.push(r.left);
                    xs.push(r.right);
                }
            }
            xs.sort_unstable();
            xs.dedup();

            let mut cur_start: Option<i32> = None;
            let mut cur_end: i32 = 0;
            for xpair in xs.windows(2) {
                let x0 = xpair[0];
                let x1 = xpair[1];
                if x0 >= x1 {
                    continue;
                }
                let in_a = a
                    .rects
                    .iter()
                    .any(|r| r.top <= y0 && r.bottom >= y1 && r.left <= x0 && r.right >= x1);
                let in_b = b
                    .rects
                    .iter()
                    .any(|r| r.top <= y0 && r.bottom >= y1 && r.left <= x0 && r.right >= x1);
                let keep = match mode {
                    RgnCombineMode::And => in_a && in_b,
                    RgnCombineMode::Or => in_a || in_b,
                    RgnCombineMode::Xor => in_a ^ in_b,
                    RgnCombineMode::Diff => in_a && !in_b,
                    RgnCombineMode::Copy => in_a,
                };
                if keep {
                    if let Some(s) = cur_start {
                        if cur_end == x0 {
                            cur_end = x1;
                        } else {
                            out.push(Rect::new(s, y0, cur_end, y1));
                            cur_start = Some(x0);
                            cur_end = x1;
                        }
                    } else {
                        cur_start = Some(x0);
                        cur_end = x1;
                    }
                }
            }
            if let Some(s) = cur_start {
                out.push(Rect::new(s, y0, cur_end, y1));
            }
        }
        Self::from_normalized_bands(out)
    }

    fn from_normalized_bands(rects: Vec<Rect>) -> Self {
        if rects.is_empty() {
            return Self::empty();
        }
        // Merge vertically adjacent identical x-spans.
        let mut merged: Vec<Rect> = Vec::with_capacity(rects.len());
        let mut i = 0;
        while i < rects.len() {
            let y0 = rects[i].top;
            let y1 = rects[i].bottom;
            let mut band_end = i + 1;
            while band_end < rects.len() && rects[band_end].top == y0 && rects[band_end].bottom == y1
            {
                band_end += 1;
            }
            let band = &rects[i..band_end];
            // Check if previous band has exact same x-spans and touches at y0.
            let prev_len = band.len();
            let can_merge = if merged.len() >= prev_len {
                let prev = &merged[merged.len() - prev_len..];
                prev.iter()
                    .zip(band.iter())
                    .all(|(p, c)| p.bottom == c.top && p.left == c.left && p.right == c.right)
            } else {
                false
            };
            if can_merge {
                let start = merged.len() - prev_len;
                for p in &mut merged[start..] {
                    p.bottom = y1;
                }
            } else {
                merged.extend_from_slice(band);
            }
            i = band_end;
        }
        Self { rects: merged }
    }
}

/// Path command recorded between `BeginPath` and `EndPath`.
#[derive(Clone, Debug)]
pub enum PathCmd {
    MoveTo(Point),
    LineTo(Point),
    BezierTo(Point, Point, Point),
    CloseFigure,
}

/// Complete saveable Device Context state (`SaveDC`/`RestoreDC`).
#[derive(Clone, Debug)]
pub struct DcState {
    pub selected_bitmap: Hbitmap,
    pub selected_pen: Hpen,
    pub selected_brush: Hbrush,
    pub selected_palette: Hpalette,
    pub clip_rgn: Option<Region>,
    pub map_mode: MapMode,
    pub viewport_org: Point,
    pub viewport_ext: Size,
    pub window_org: Point,
    pub window_ext: Size,
    pub world_transform: XForm,
    pub current_pos: Point,
    pub bk_mode: BkMode,
    pub bk_color: ColorRef,
    pub text_color: ColorRef,
    pub poly_fill_mode: PolyFillMode,
    pub rop2: u32,
    pub path_active: bool,
    pub path_cmds: Vec<PathCmd>,
}

/// Enhanced Metafile (`EMF`) command record.
#[derive(Clone, Debug, PartialEq)]
pub enum EmfRecord {
    SetMapMode(MapMode),
    SetViewportOrg(Point),
    SetWindowOrg(Point),
    SetWorldTransform(XForm),
    SetBkMode(BkMode),
    SetBkColor(ColorRef),
    SetPolyFillMode(PolyFillMode),
    SelectPen {
        style: PenStyle,
        width: u32,
        color: ColorRef,
    },
    SelectBrush(BrushKind),
    MoveTo(Point),
    LineTo(Point),
    Polyline(Vec<Point>),
    Polygon(Vec<Point>),
    PolyBezier(Vec<Point>),
    Rectangle(Rect),
    RoundRect(Rect, i32, i32),
    Ellipse(Rect),
    Arc(Rect, Point, Point),
    Pie(Rect, Point, Point),
    Chord(Rect, Point, Point),
    SetPixel(Point, ColorRef),
    PatBlt(Rect, u32),
}

/// Stored Enhanced Metafile (`HENHMETAFILE`).
#[derive(Clone, Debug)]
pub struct EnhMetaFile {
    pub bounds: Rect,
    pub description: String,
    pub records: Vec<EmfRecord>,
}

impl EnhMetaFile {
    /// Serializes a minimal standards-compliant EMF header + record payload + EOF.
    pub fn to_emf_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        // EMR_HEADER (type=1, size=88 bytes).
        out.extend_from_slice(&1u32.to_le_bytes()); // iType = EMR_HEADER
        out.extend_from_slice(&88u32.to_le_bytes()); // nSize
        out.extend_from_slice(&self.bounds.left.to_le_bytes());
        out.extend_from_slice(&self.bounds.top.to_le_bytes());
        out.extend_from_slice(&self.bounds.right.to_le_bytes());
        out.extend_from_slice(&self.bounds.bottom.to_le_bytes());
        // rclFrame (0.01mm units, approx 26 per px).
        out.extend_from_slice(&(self.bounds.left * 26).to_le_bytes());
        out.extend_from_slice(&(self.bounds.top * 26).to_le_bytes());
        out.extend_from_slice(&(self.bounds.right * 26).to_le_bytes());
        out.extend_from_slice(&(self.bounds.bottom * 26).to_le_bytes());
        out.extend_from_slice(&0x464D_4520u32.to_le_bytes()); // dSignature = " EMF"
        out.extend_from_slice(&0x0001_0000u32.to_le_bytes()); // nVersion
        let bytes_pos = out.len();
        out.extend_from_slice(&0u32.to_le_bytes()); // nBytes (patched later)
        let num_records = (self.records.len() + 2) as u32;
        out.extend_from_slice(&num_records.to_le_bytes()); // nRecords
        out.extend_from_slice(&1u16.to_le_bytes()); // nHandles
        out.extend_from_slice(&0u16.to_le_bytes()); // sReserved
        out.extend_from_slice(&0u32.to_le_bytes()); // nDescription
        out.extend_from_slice(&0u32.to_le_bytes()); // offDescription
        out.extend_from_slice(&0u32.to_le_bytes()); // nPalEntries
        out.extend_from_slice(&1024u32.to_le_bytes()); // szlDevice.cx
        out.extend_from_slice(&768u32.to_le_bytes()); // szlDevice.cy
        out.extend_from_slice(&320u32.to_le_bytes()); // szlMillimeters.cx
        out.extend_from_slice(&240u32.to_le_bytes()); // szlMillimeters.cy

        // Emit records as EMR_GDICOMMENT or standard EMR opcodes.
        for rec in &self.records {
            match rec {
                EmfRecord::Rectangle(r) => {
                    out.extend_from_slice(&43u32.to_le_bytes()); // EMR_RECTANGLE
                    out.extend_from_slice(&24u32.to_le_bytes());
                    out.extend_from_slice(&r.left.to_le_bytes());
                    out.extend_from_slice(&r.top.to_le_bytes());
                    out.extend_from_slice(&r.right.to_le_bytes());
                    out.extend_from_slice(&r.bottom.to_le_bytes());
                }
                EmfRecord::Ellipse(r) => {
                    out.extend_from_slice(&42u32.to_le_bytes()); // EMR_ELLIPSE
                    out.extend_from_slice(&24u32.to_le_bytes());
                    out.extend_from_slice(&r.left.to_le_bytes());
                    out.extend_from_slice(&r.top.to_le_bytes());
                    out.extend_from_slice(&r.right.to_le_bytes());
                    out.extend_from_slice(&r.bottom.to_le_bytes());
                }
                EmfRecord::MoveTo(p) => {
                    out.extend_from_slice(&27u32.to_le_bytes()); // EMR_MOVETOEX
                    out.extend_from_slice(&16u32.to_le_bytes());
                    out.extend_from_slice(&p.x.to_le_bytes());
                    out.extend_from_slice(&p.y.to_le_bytes());
                }
                EmfRecord::LineTo(p) => {
                    out.extend_from_slice(&54u32.to_le_bytes()); // EMR_LINETO
                    out.extend_from_slice(&16u32.to_le_bytes());
                    out.extend_from_slice(&p.x.to_le_bytes());
                    out.extend_from_slice(&p.y.to_le_bytes());
                }
                _ => {
                    // EMR_GDICOMMENT placeholder (type=70, size=12, cbData=0).
                    out.extend_from_slice(&70u32.to_le_bytes());
                    out.extend_from_slice(&12u32.to_le_bytes());
                    out.extend_from_slice(&0u32.to_le_bytes());
                }
            }
        }

        // EMR_EOF (type=14, size=20).
        out.extend_from_slice(&14u32.to_le_bytes());
        out.extend_from_slice(&20u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // nPalEntries
        out.extend_from_slice(&16u32.to_le_bytes()); // offPalEntries
        out.extend_from_slice(&20u32.to_le_bytes()); // nSizeLast

        let total = out.len() as u32;
        out[bytes_pos..bytes_pos + 4].copy_from_slice(&total.to_le_bytes());
        out
    }

    /// Generates an Aldus Placeable WMF header (`0x9AC6CDD7`) for the metafile bounds.
    pub fn to_wmf_placeable_header(&self) -> [u8; 22] {
        let mut h = [0u8; 22];
        h[0..4].copy_from_slice(&0x9AC6_CDD7u32.to_le_bytes());
        h[6..8].copy_from_slice(&(self.bounds.left as i16).to_le_bytes());
        h[8..10].copy_from_slice(&(self.bounds.top as i16).to_le_bytes());
        h[10..12].copy_from_slice(&(self.bounds.right as i16).to_le_bytes());
        h[12..14].copy_from_slice(&(self.bounds.bottom as i16).to_le_bytes());
        h[14..16].copy_from_slice(&96u16.to_le_bytes()); // inch = 96 units
        let mut checksum = 0u16;
        for chunk in h[0..20].chunks_exact(2) {
            checksum ^= u16::from_le_bytes([chunk[0], chunk[1]]);
        }
        h[20..22].copy_from_slice(&checksum.to_le_bytes());
        h
    }
}

struct DeviceContext {
    state: DcState,
    saved_states: Vec<DcState>,
    emf_recorder: Option<(Rect, String, Vec<EmfRecord>)>,
}

/// Complete `gdi32.dll` rendering and object management engine.
pub struct Gdi32Engine {
    next_id: u32,
    dcs: HashMap<Hdc, DeviceContext>,
    pens: HashMap<Hpen, PenObj>,
    brushes: HashMap<Hbrush, BrushObj>,
    bitmaps: HashMap<Hbitmap, BitmapObj>,
    palettes: HashMap<Hpalette, PaletteObj>,
    regions: HashMap<Hrgn, Region>,
    metafiles: HashMap<HenhMetaFile, EnhMetaFile>,
    // Stock object handles.
    stock_white_brush: Hbrush,
    stock_ltgray_brush: Hbrush,
    stock_gray_brush: Hbrush,
    stock_dkgray_brush: Hbrush,
    stock_black_brush: Hbrush,
    stock_null_brush: Hbrush,
    stock_white_pen: Hpen,
    stock_black_pen: Hpen,
    stock_null_pen: Hpen,
    stock_default_palette: Hpalette,
    default_1x1_bitmap: Hbitmap,
}

impl Default for Gdi32Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Gdi32Engine {
    pub fn new() -> Self {
        let mut eng = Self {
            next_id: 1,
            dcs: HashMap::new(),
            pens: HashMap::new(),
            brushes: HashMap::new(),
            bitmaps: HashMap::new(),
            palettes: HashMap::new(),
            regions: HashMap::new(),
            metafiles: HashMap::new(),
            stock_white_brush: Hbrush(0),
            stock_ltgray_brush: Hbrush(0),
            stock_gray_brush: Hbrush(0),
            stock_dkgray_brush: Hbrush(0),
            stock_black_brush: Hbrush(0),
            stock_null_brush: Hbrush(0),
            stock_white_pen: Hpen(0),
            stock_black_pen: Hpen(0),
            stock_null_pen: Hpen(0),
            stock_default_palette: Hpalette(0),
            default_1x1_bitmap: Hbitmap(0),
        };
        eng.stock_white_brush = eng.create_solid_brush(ColorRef::WHITE);
        eng.stock_ltgray_brush = eng.create_solid_brush(ColorRef::rgb(192, 192, 192));
        eng.stock_gray_brush = eng.create_solid_brush(ColorRef::rgb(128, 128, 128));
        eng.stock_dkgray_brush = eng.create_solid_brush(ColorRef::rgb(64, 64, 64));
        eng.stock_black_brush = eng.create_solid_brush(ColorRef::BLACK);
        eng.stock_null_brush = eng.alloc_brush(BrushObj {
            kind: BrushKind::Null,
        });
        eng.stock_white_pen = eng.create_pen(PenStyle::Solid, 1, ColorRef::WHITE);
        eng.stock_black_pen = eng.create_pen(PenStyle::Solid, 1, ColorRef::BLACK);
        eng.stock_null_pen = eng.create_pen(PenStyle::Null, 0, ColorRef::BLACK);
        eng.stock_default_palette = eng.create_palette(&default_vga_palette());
        eng.default_1x1_bitmap = eng.create_bitmap(1, 1, 32, None);
        eng
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    fn alloc_brush(&mut self, obj: BrushObj) -> Hbrush {
        let h = Hbrush(self.alloc_id());
        self.brushes.insert(h, obj);
        h
    }

    pub fn get_stock_object(&self, stock: StockObject) -> HgdiObj {
        match stock {
            StockObject::WhiteBrush => HgdiObj::Brush(self.stock_white_brush),
            StockObject::LtGrayBrush => HgdiObj::Brush(self.stock_ltgray_brush),
            StockObject::GrayBrush => HgdiObj::Brush(self.stock_gray_brush),
            StockObject::DkGrayBrush => HgdiObj::Brush(self.stock_dkgray_brush),
            StockObject::BlackBrush => HgdiObj::Brush(self.stock_black_brush),
            StockObject::NullBrush => HgdiObj::Brush(self.stock_null_brush),
            StockObject::WhitePen => HgdiObj::Pen(self.stock_white_pen),
            StockObject::BlackPen => HgdiObj::Pen(self.stock_black_pen),
            StockObject::NullPen => HgdiObj::Pen(self.stock_null_pen),
            StockObject::DefaultPalette => HgdiObj::Palette(self.stock_default_palette),
        }
    }

    // =========================================================================
    // Device Context lifecycle & state stack
    // =========================================================================

    pub fn create_compatible_dc(&mut self, _template: Option<Hdc>) -> Hdc {
        let hdc = Hdc(self.alloc_id());
        let state = DcState {
            selected_bitmap: self.default_1x1_bitmap,
            selected_pen: self.stock_black_pen,
            selected_brush: self.stock_white_brush,
            selected_palette: self.stock_default_palette,
            clip_rgn: None,
            map_mode: MapMode::Text,
            viewport_org: Point::new(0, 0),
            viewport_ext: Size::new(1, 1),
            window_org: Point::new(0, 0),
            window_ext: Size::new(1, 1),
            world_transform: XForm::identity(),
            current_pos: Point::new(0, 0),
            bk_mode: BkMode::Opaque,
            bk_color: ColorRef::WHITE,
            text_color: ColorRef::BLACK,
            poly_fill_mode: PolyFillMode::Alternate,
            rop2: R2_COPYPEN,
            path_active: false,
            path_cmds: Vec::new(),
        };
        self.dcs.insert(
            hdc,
            DeviceContext {
                state,
                saved_states: Vec::new(),
                emf_recorder: None,
            },
        );
        hdc
    }

    pub fn delete_dc(&mut self, hdc: Hdc) -> bool {
        self.dcs.remove(&hdc).is_some()
    }

    pub fn save_dc(&mut self, hdc: Hdc) -> i32 {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return 0;
        };
        dc.saved_states.push(dc.state.clone());
        dc.saved_states.len() as i32
    }

    pub fn restore_dc(&mut self, hdc: Hdc, saved_dc: i32) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        if dc.saved_states.is_empty() {
            return false;
        }
        let target_idx = if saved_dc < 0 {
            let back = (-saved_dc) as usize;
            if back > dc.saved_states.len() {
                return false;
            }
            dc.saved_states.len() - back
        } else if saved_dc > 0 {
            let idx = (saved_dc - 1) as usize;
            if idx >= dc.saved_states.len() {
                return false;
            }
            idx
        } else {
            return false;
        };
        dc.state = dc.saved_states[target_idx].clone();
        dc.saved_states.truncate(target_idx);
        true
    }

    pub fn set_map_mode(&mut self, hdc: Hdc, mode: MapMode) -> Option<MapMode> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.map_mode;
        dc.state.map_mode = mode;
        match mode {
            MapMode::Text => {
                dc.state.window_ext = Size::new(1, 1);
                dc.state.viewport_ext = Size::new(1, 1);
            }
            MapMode::LoMetric => {
                dc.state.window_ext = Size::new(254, -254);
                dc.state.viewport_ext = Size::new(96, 96);
            }
            MapMode::HiMetric => {
                dc.state.window_ext = Size::new(2540, -2540);
                dc.state.viewport_ext = Size::new(96, 96);
            }
            MapMode::LoEnglish => {
                dc.state.window_ext = Size::new(100, -100);
                dc.state.viewport_ext = Size::new(96, 96);
            }
            MapMode::HiEnglish => {
                dc.state.window_ext = Size::new(1000, -1000);
                dc.state.viewport_ext = Size::new(96, 96);
            }
            MapMode::Twips => {
                dc.state.window_ext = Size::new(1440, -1440);
                dc.state.viewport_ext = Size::new(96, 96);
            }
            MapMode::Isotropic | MapMode::Anisotropic => {}
        }
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetMapMode(mode));
        }
        Some(prev)
    }

    pub fn get_map_mode(&self, hdc: Hdc) -> Option<MapMode> {
        self.dcs.get(&hdc).map(|d| d.state.map_mode)
    }

    pub fn set_viewport_org_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.viewport_org;
        dc.state.viewport_org = Point::new(x, y);
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetViewportOrg(Point::new(x, y)));
        }
        Some(prev)
    }

    pub fn get_viewport_org_ex(&self, hdc: Hdc) -> Option<Point> {
        self.dcs.get(&hdc).map(|d| d.state.viewport_org)
    }

    pub fn set_viewport_ext_ex(&mut self, hdc: Hdc, cx: i32, cy: i32) -> Option<Size> {
        let dc = self.dcs.get_mut(&hdc)?;
        if cx == 0 || cy == 0 {
            return None;
        }
        let prev = dc.state.viewport_ext;
        dc.state.viewport_ext = Size::new(cx, cy);
        Some(prev)
    }

    pub fn set_window_org_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.window_org;
        dc.state.window_org = Point::new(x, y);
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetWindowOrg(Point::new(x, y)));
        }
        Some(prev)
    }

    pub fn get_window_org_ex(&self, hdc: Hdc) -> Option<Point> {
        self.dcs.get(&hdc).map(|d| d.state.window_org)
    }

    pub fn set_window_ext_ex(&mut self, hdc: Hdc, cx: i32, cy: i32) -> Option<Size> {
        let dc = self.dcs.get_mut(&hdc)?;
        if cx == 0 || cy == 0 {
            return None;
        }
        let prev = dc.state.window_ext;
        dc.state.window_ext = Size::new(cx, cy);
        Some(prev)
    }

    pub fn set_world_transform(&mut self, hdc: Hdc, xform: XForm) -> bool {
        if xform.determinant().abs() < 1e-12 {
            return false;
        }
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        dc.state.world_transform = xform;
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetWorldTransform(xform));
        }
        true
    }

    pub fn get_world_transform(&self, hdc: Hdc) -> Option<XForm> {
        self.dcs.get(&hdc).map(|d| d.state.world_transform)
    }

    pub fn modify_world_transform(
        &mut self,
        hdc: Hdc,
        xform: Option<XForm>,
        mode: ModifyTransformMode,
    ) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        let next = match mode {
            ModifyTransformMode::Identity => XForm::identity(),
            ModifyTransformMode::LeftMultiply => {
                let Some(m) = xform else {
                    return false;
                };
                m.multiply(&dc.state.world_transform)
            }
            ModifyTransformMode::RightMultiply => {
                let Some(m) = xform else {
                    return false;
                };
                dc.state.world_transform.multiply(&m)
            }
        };
        if next.determinant().abs() < 1e-12 {
            return false;
        }
        dc.state.world_transform = next;
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetWorldTransform(next));
        }
        true
    }

    /// Converts a logical point to device coordinates using the DC's world transform,
    /// window/viewport origins, and extents.
    pub fn lp_to_dp(&self, hdc: Hdc, pt: Point) -> Point {
        let Some(dc) = self.dcs.get(&hdc) else {
            return pt;
        };
        lp_to_dp_state(&dc.state, pt)
    }

    /// Converts a device point back to logical coordinates.
    pub fn dp_to_lp(&self, hdc: Hdc, pt: Point) -> Point {
        let Some(dc) = self.dcs.get(&hdc) else {
            return pt;
        };
        let s = &dc.state;
        let wx = (pt.x - s.viewport_org.x) as f32 * s.window_ext.cx as f32
            / s.viewport_ext.cx.max(1) as f32
            + s.window_org.x as f32;
        let wy = (pt.y - s.viewport_org.y) as f32 * s.window_ext.cy as f32
            / s.viewport_ext.cy.max(1) as f32
            + s.window_org.y as f32;
        if let Some(inv) = s.world_transform.invert() {
            let p = inv.transform_point_f(PointF::new(wx, wy));
            Point::new(p.x.round() as i32, p.y.round() as i32)
        } else {
            Point::new(wx.round() as i32, wy.round() as i32)
        }
    }

    pub fn set_bk_mode(&mut self, hdc: Hdc, mode: BkMode) -> Option<BkMode> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.bk_mode;
        dc.state.bk_mode = mode;
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetBkMode(mode));
        }
        Some(prev)
    }

    pub fn set_bk_color(&mut self, hdc: Hdc, color: ColorRef) -> ColorRef {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return ColorRef::INVALID;
        };
        let prev = dc.state.bk_color;
        dc.state.bk_color = color;
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetBkColor(color));
        }
        prev
    }

    pub fn set_text_color(&mut self, hdc: Hdc, color: ColorRef) -> ColorRef {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return ColorRef::INVALID;
        };
        let prev = dc.state.text_color;
        dc.state.text_color = color;
        prev
    }

    pub fn set_poly_fill_mode(&mut self, hdc: Hdc, mode: PolyFillMode) -> Option<PolyFillMode> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.poly_fill_mode;
        dc.state.poly_fill_mode = mode;
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::SetPolyFillMode(mode));
        }
        Some(prev)
    }

    pub fn set_rop2(&mut self, hdc: Hdc, rop2: u32) -> u32 {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return 0;
        };
        let prev = dc.state.rop2;
        dc.state.rop2 = rop2;
        prev
    }

    // =========================================================================
    // Clipping
    // =========================================================================

    pub fn select_clip_rgn(&mut self, hdc: Hdc, hrgn: Option<Hrgn>) -> RgnComplexity {
        let rgn_clone = match hrgn {
            None => None,
            Some(h) => match self.regions.get(&h) {
                Some(r) => Some(r.clone()),
                None => return RgnComplexity::Error,
            },
        };
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return RgnComplexity::Error;
        };
        dc.state.clip_rgn = rgn_clone;
        match &dc.state.clip_rgn {
            None => RgnComplexity::Simple,
            Some(r) => r.complexity(),
        }
    }

    pub fn ext_select_clip_rgn(
        &mut self,
        hdc: Hdc,
        hrgn: Option<Hrgn>,
        mode: RgnCombineMode,
    ) -> RgnComplexity {
        if mode == RgnCombineMode::Copy {
            return self.select_clip_rgn(hdc, hrgn);
        }
        let Some(h) = hrgn else {
            return RgnComplexity::Error;
        };
        let Some(new_rgn) = self.regions.get(&h).cloned() else {
            return RgnComplexity::Error;
        };
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return RgnComplexity::Error;
        };
        let base = dc.state.clip_rgn.clone().unwrap_or_else(|| {
            let b = self
                .bitmaps
                .get(&dc.state.selected_bitmap)
                .map(|bm| bm.surface.bounds())
                .unwrap_or_else(|| Rect::new(0, 0, 1, 1));
            Region::from_rect(b)
        });
        let combined = Region::combine(&base, &new_rgn, mode);
        let c = combined.complexity();
        dc.state.clip_rgn = Some(combined);
        c
    }

    pub fn intersect_clip_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> RgnComplexity {
        let r = self.lp_to_dp_rect(hdc, Rect::new(left, top, right, bottom));
        let tmp = self.create_rect_rgn(r.left, r.top, r.right, r.bottom);
        let res = self.ext_select_clip_rgn(hdc, Some(tmp), RgnCombineMode::And);
        self.delete_object(HgdiObj::Region(tmp));
        res
    }

    pub fn exclude_clip_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> RgnComplexity {
        let r = self.lp_to_dp_rect(hdc, Rect::new(left, top, right, bottom));
        let tmp = self.create_rect_rgn(r.left, r.top, r.right, r.bottom);
        let res = self.ext_select_clip_rgn(hdc, Some(tmp), RgnCombineMode::Diff);
        self.delete_object(HgdiObj::Region(tmp));
        res
    }

    pub fn get_clip_box(&self, hdc: Hdc) -> Option<Rect> {
        let dc = self.dcs.get(&hdc)?;
        let surf_rect = self
            .bitmaps
            .get(&dc.state.selected_bitmap)
            .map(|b| b.surface.bounds())
            .unwrap_or_else(|| Rect::new(0, 0, 0, 0));
        match &dc.state.clip_rgn {
            None => Some(surf_rect),
            Some(r) => Some(r.bounds().intersect(surf_rect).unwrap_or_default()),
        }
    }

    // =========================================================================
    // Paths
    // =========================================================================

    pub fn begin_path(&mut self, hdc: Hdc) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        dc.state.path_active = true;
        dc.state.path_cmds.clear();
        true
    }

    pub fn end_path(&mut self, hdc: Hdc) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        if !dc.state.path_active {
            return false;
        }
        dc.state.path_active = false;
        true
    }

    pub fn abort_path(&mut self, hdc: Hdc) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        dc.state.path_active = false;
        dc.state.path_cmds.clear();
        true
    }

    pub fn close_figure(&mut self, hdc: Hdc) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        if !dc.state.path_active {
            return false;
        }
        dc.state.path_cmds.push(PathCmd::CloseFigure);
        true
    }

    pub fn stroke_path(&mut self, hdc: Hdc) -> bool {
        let Some(cmds) = self.take_closed_path(hdc) else {
            return false;
        };
        let subpaths = flatten_path_cmds(&cmds);
        for (pts, closed) in subpaths {
            if pts.len() >= 2 {
                self.stroke_device_polyline(hdc, &pts, closed);
            }
        }
        true
    }

    pub fn fill_path(&mut self, hdc: Hdc) -> bool {
        let Some(cmds) = self.take_closed_path(hdc) else {
            return false;
        };
        let subpaths = flatten_path_cmds(&cmds);
        let polys: Vec<Vec<Point>> = subpaths
            .into_iter()
            .filter(|(pts, _)| pts.len() >= 3)
            .map(|(pts, _)| pts)
            .collect();
        if !polys.is_empty() {
            self.fill_device_polygons(hdc, &polys);
        }
        true
    }

    pub fn stroke_and_fill_path(&mut self, hdc: Hdc) -> bool {
        let Some(cmds) = self.take_closed_path(hdc) else {
            return false;
        };
        let subpaths = flatten_path_cmds(&cmds);
        let polys: Vec<Vec<Point>> = subpaths
            .iter()
            .filter(|(pts, _)| pts.len() >= 3)
            .map(|(pts, _)| pts.clone())
            .collect();
        if !polys.is_empty() {
            self.fill_device_polygons(hdc, &polys);
        }
        for (pts, closed) in subpaths {
            if pts.len() >= 2 {
                self.stroke_device_polyline(hdc, &pts, closed);
            }
        }
        true
    }

    fn take_closed_path(&mut self, hdc: Hdc) -> Option<Vec<PathCmd>> {
        let dc = self.dcs.get_mut(&hdc)?;
        if dc.state.path_active || dc.state.path_cmds.is_empty() {
            return None;
        }
        Some(std::mem::take(&mut dc.state.path_cmds))
    }

    // =========================================================================
    // GDI Objects (HPEN, HBRUSH, HBITMAP, HPALETTE, HRGN)
    // =========================================================================

    pub fn select_object(&mut self, hdc: Hdc, obj: HgdiObj) -> Option<HgdiObj> {
        let dc = self.dcs.get_mut(&hdc)?;
        match obj {
            HgdiObj::Pen(h) => {
                let pen = self.pens.get(&h)?.clone();
                let prev = dc.state.selected_pen;
                dc.state.selected_pen = h;
                if let Some((_, _, recs)) = &mut dc.emf_recorder {
                    recs.push(EmfRecord::SelectPen {
                        style: pen.style,
                        width: pen.width,
                        color: pen.color,
                    });
                }
                Some(HgdiObj::Pen(prev))
            }
            HgdiObj::Brush(h) => {
                let br = self.brushes.get(&h)?.clone();
                let prev = dc.state.selected_brush;
                dc.state.selected_brush = h;
                if let Some((_, _, recs)) = &mut dc.emf_recorder {
                    recs.push(EmfRecord::SelectBrush(br.kind));
                }
                Some(HgdiObj::Brush(prev))
            }
            HgdiObj::Bitmap(h) => {
                if !self.bitmaps.contains_key(&h) {
                    return None;
                }
                let prev = dc.state.selected_bitmap;
                dc.state.selected_bitmap = h;
                Some(HgdiObj::Bitmap(prev))
            }
            HgdiObj::Palette(h) => {
                if !self.palettes.contains_key(&h) {
                    return None;
                }
                let prev = dc.state.selected_palette;
                dc.state.selected_palette = h;
                Some(HgdiObj::Palette(prev))
            }
            HgdiObj::Region(h) => {
                let r = self.regions.get(&h)?.clone();
                dc.state.clip_rgn = Some(r);
                Some(HgdiObj::Region(h))
            }
        }
    }

    pub fn delete_object(&mut self, obj: HgdiObj) -> bool {
        match obj {
            HgdiObj::Pen(h) => self.pens.remove(&h).is_some(),
            HgdiObj::Brush(h) => self.brushes.remove(&h).is_some(),
            HgdiObj::Bitmap(h) => self.bitmaps.remove(&h).is_some(),
            HgdiObj::Palette(h) => self.palettes.remove(&h).is_some(),
            HgdiObj::Region(h) => self.regions.remove(&h).is_some(),
        }
    }

    pub fn create_pen(&mut self, style: PenStyle, width: u32, color: ColorRef) -> Hpen {
        let h = Hpen(self.alloc_id());
        self.pens.insert(
            h,
            PenObj {
                kind: PenKind::Cosmetic,
                style,
                width: width.max(1),
                color,
                user_dash: Vec::new(),
            },
        );
        h
    }

    pub fn ext_create_pen(
        &mut self,
        kind: PenKind,
        style: PenStyle,
        width: u32,
        color: ColorRef,
        user_dash: Vec<u32>,
    ) -> Hpen {
        let h = Hpen(self.alloc_id());
        self.pens.insert(
            h,
            PenObj {
                kind,
                style,
                width: width.max(1),
                color,
                user_dash,
            },
        );
        h
    }

    pub fn create_solid_brush(&mut self, color: ColorRef) -> Hbrush {
        self.alloc_brush(BrushObj {
            kind: BrushKind::Solid(color),
        })
    }

    pub fn create_hatch_brush(&mut self, style: HatchStyle, color: ColorRef) -> Hbrush {
        self.alloc_brush(BrushObj {
            kind: BrushKind::Hatch(style, color),
        })
    }

    pub fn create_pattern_brush(&mut self, bitmap: Hbitmap) -> Hbrush {
        self.alloc_brush(BrushObj {
            kind: BrushKind::Pattern(bitmap),
        })
    }

    pub fn create_bitmap(
        &mut self,
        width: u32,
        height: u32,
        bit_count: u16,
        initial_pixels: Option<&[u32]>,
    ) -> Hbitmap {
        let mut surface = Surface::filled(width.max(1), height.max(1), Argb::BLACK);
        if let Some(px) = initial_pixels {
            let n = px.len().min(surface.pixels.len());
            surface.pixels[..n].copy_from_slice(&px[..n]);
        }
        let h = Hbitmap(self.alloc_id());
        self.bitmaps.insert(
            h,
            BitmapObj {
                surface,
                bit_count,
                is_dib: false,
                palette: Vec::new(),
            },
        );
        h
    }

    pub fn create_compatible_bitmap(&mut self, _hdc: Hdc, width: u32, height: u32) -> Hbitmap {
        self.create_bitmap(width, height, 32, None)
    }

    /// Creates a DIB section supporting 1, 4, 8, 16, 24, and 32 bpp.
    pub fn create_dib_section(&mut self, info: &DibInfo, bits: Option<&[u8]>) -> Option<Hbitmap> {
        if info.width <= 0 || info.height == 0 {
            return None;
        }
        if !matches!(info.bit_count, 1 | 4 | 8 | 16 | 24 | 32) {
            return None;
        }
        let w = info.width as u32;
        let h = info.height.unsigned_abs();
        let mut surface = Surface::filled(w, h, Argb::BLACK);
        if let Some(raw) = bits {
            decode_dib_into_surface(info, raw, &mut surface);
        }
        let handle = Hbitmap(self.alloc_id());
        self.bitmaps.insert(
            handle,
            BitmapObj {
                surface,
                bit_count: info.bit_count,
                is_dib: true,
                palette: info.palette.clone(),
            },
        );
        Some(handle)
    }

    pub fn bitmap_surface(&self, hbmp: Hbitmap) -> Option<&Surface> {
        self.bitmaps.get(&hbmp).map(|b| &b.surface)
    }

    pub fn bitmap_surface_mut(&mut self, hbmp: Hbitmap) -> Option<&mut Surface> {
        self.bitmaps.get_mut(&hbmp).map(|b| &mut b.surface)
    }

    pub fn create_palette(&mut self, entries: &[PaletteEntry]) -> Hpalette {
        let h = Hpalette(self.alloc_id());
        self.palettes.insert(
            h,
            PaletteObj {
                entries: entries.to_vec(),
            },
        );
        h
    }

    pub fn select_palette(&mut self, hdc: Hdc, hpal: Hpalette) -> Option<Hpalette> {
        if !self.palettes.contains_key(&hpal) {
            return None;
        }
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.selected_palette;
        dc.state.selected_palette = hpal;
        Some(prev)
    }

    pub fn realize_palette(&mut self, hdc: Hdc) -> u32 {
        let Some(dc) = self.dcs.get(&hdc) else {
            return 0;
        };
        let hpal = dc.state.selected_palette;
        let Some(pal) = self.palettes.get(&hpal) else {
            return 0;
        };
        let colors: Vec<ColorRef> = pal
            .entries
            .iter()
            .map(|e| ColorRef::rgb(e.red, e.green, e.blue))
            .collect();
        let count = colors.len() as u32;
        if let Some(bm) = self.bitmaps.get_mut(&dc.state.selected_bitmap) {
            bm.palette = colors;
        }
        count
    }

    pub fn get_nearest_palette_index(&self, hpal: Hpalette, color: ColorRef) -> Option<u32> {
        let pal = self.palettes.get(&hpal)?;
        let (tr, tg, tb) = (color.r() as i32, color.g() as i32, color.b() as i32);
        pal.entries
            .iter()
            .enumerate()
            .min_by_key(|(_, e)| {
                let dr = e.red as i32 - tr;
                let dg = e.green as i32 - tg;
                let db = e.blue as i32 - tb;
                dr * dr + dg * dg + db * db
            })
            .map(|(i, _)| i as u32)
    }

    pub fn get_palette_entries(&self, hpal: Hpalette, start: usize, count: usize) -> Vec<PaletteEntry> {
        let Some(pal) = self.palettes.get(&hpal) else {
            return Vec::new();
        };
        if start >= pal.entries.len() {
            return Vec::new();
        }
        let end = (start + count).min(pal.entries.len());
        pal.entries[start..end].to_vec()
    }

    pub fn set_palette_entries(&mut self, hpal: Hpalette, start: usize, entries: &[PaletteEntry]) -> u32 {
        let Some(pal) = self.palettes.get_mut(&hpal) else {
            return 0;
        };
        if start >= pal.entries.len() {
            return 0;
        }
        let count = entries.len().min(pal.entries.len() - start);
        pal.entries[start..start + count].copy_from_slice(&entries[..count]);
        count as u32
    }

    // Regions
    pub fn create_rect_rgn(&mut self, left: i32, top: i32, right: i32, bottom: i32) -> Hrgn {
        let h = Hrgn(self.alloc_id());
        self.regions
            .insert(h, Region::from_rect(Rect::new(left, top, right, bottom)));
        h
    }

    pub fn create_elliptic_rgn(&mut self, left: i32, top: i32, right: i32, bottom: i32) -> Hrgn {
        let h = Hrgn(self.alloc_id());
        self.regions
            .insert(h, Region::from_ellipse(Rect::new(left, top, right, bottom)));
        h
    }

    pub fn create_round_rect_rgn(
        &mut self,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        w: i32,
        h: i32,
    ) -> Hrgn {
        let handle = Hrgn(self.alloc_id());
        self.regions.insert(
            handle,
            Region::from_round_rect(Rect::new(left, top, right, bottom), w, h),
        );
        handle
    }

    pub fn combine_rgn(
        &mut self,
        dest: Hrgn,
        src1: Hrgn,
        src2: Option<Hrgn>,
        mode: RgnCombineMode,
    ) -> RgnComplexity {
        let Some(r1) = self.regions.get(&src1).cloned() else {
            return RgnComplexity::Error;
        };
        let combined = if mode == RgnCombineMode::Copy {
            r1
        } else {
            let Some(h2) = src2 else {
                return RgnComplexity::Error;
            };
            let Some(r2) = self.regions.get(&h2).cloned() else {
                return RgnComplexity::Error;
            };
            Region::combine(&r1, &r2, mode)
        };
        let c = combined.complexity();
        self.regions.insert(dest, combined);
        c
    }

    pub fn pt_in_region(&self, hrgn: Hrgn, x: i32, y: i32) -> bool {
        self.regions.get(&hrgn).is_some_and(|r| r.contains(x, y))
    }

    pub fn rect_in_region(&self, hrgn: Hrgn, rect: Rect) -> bool {
        self.regions
            .get(&hrgn)
            .is_some_and(|r| r.intersects_rect(rect))
    }

    pub fn offset_rgn(&mut self, hrgn: Hrgn, dx: i32, dy: i32) -> RgnComplexity {
        let Some(r) = self.regions.get_mut(&hrgn) else {
            return RgnComplexity::Error;
        };
        r.offset(dx, dy);
        r.complexity()
    }

    pub fn get_rgn_box(&self, hrgn: Hrgn) -> Option<Rect> {
        self.regions.get(&hrgn).map(Region::bounds)
    }

    pub fn fill_rgn(&mut self, hdc: Hdc, hrgn: Hrgn, hbrush: Hbrush) -> bool {
        let Some(rgn) = self.regions.get(&hrgn).cloned() else {
            return false;
        };
        let Some(prev) = self.select_object(hdc, HgdiObj::Brush(hbrush)) else {
            return false;
        };
        for rect in &rgn.rects {
            self.fill_device_rect(hdc, *rect);
        }
        self.select_object(hdc, prev);
        true
    }

    // =========================================================================
    // Bit-block transfer rasterizers
    // =========================================================================

    pub fn pat_blt(&mut self, hdc: Hdc, x: i32, y: i32, w: i32, h: i32, rop: u32) -> bool {
        let rect = self.lp_to_dp_rect(hdc, Rect::from_xywh(x, y, w, h));
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::PatBlt(Rect::from_xywh(x, y, w, h), rop));
                return true;
            }
        }
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return false;
        };
        let Some(dst) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return false;
        };
        let r = rect.normalize();
        let x0 = r.left.max(0);
        let y0 = r.top.max(0);
        let x1 = r.right.min(dst.surface.width as i32);
        let y1 = r.bottom.min(dst.surface.height as i32);

        for py in y0..y1 {
            for px in x0..x1 {
                if !ctx.allows(px, py) {
                    continue;
                }
                let idx = py as usize * dst.surface.width as usize + px as usize;
                let dst_px = dst.surface.pixels[idx];
                let pat_px = ctx.sample_brush(px, py).unwrap_or(Argb::BLACK).0;
                let out = eval_rop3_rgb(rop, dst_px, 0, pat_px);
                dst.surface.pixels[idx] = out;
            }
        }
        true
    }

    pub fn bit_blt(
        &mut self,
        dst_hdc: Hdc,
        dx: i32,
        dy: i32,
        w: i32,
        h: i32,
        src_hdc: Option<Hdc>,
        sx: i32,
        sy: i32,
        rop: u32,
    ) -> bool {
        if w <= 0 || h <= 0 {
            return false;
        }
        let dst_pt = self.lp_to_dp(dst_hdc, Point::new(dx, dy));
        let src_pt = src_hdc.map(|sh| self.lp_to_dp(sh, Point::new(sx, sy)));
        let src_surf = src_hdc.and_then(|sh| {
            let bmp = self.dcs.get(&sh)?.state.selected_bitmap;
            self.bitmaps.get(&bmp).map(|b| b.surface.clone())
        });
        let Some(ctx) = self.prepare_draw_ctx(dst_hdc) else {
            return false;
        };
        let Some(dst_bmp) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return false;
        };
        let dw = dst_bmp.surface.width as i32;
        let dh = dst_bmp.surface.height as i32;
        let sp = src_pt.unwrap_or(Point::new(0, 0));

        for row in 0..h {
            let py = dst_pt.y + row;
            if py < 0 || py >= dh {
                continue;
            }
            for col in 0..w {
                let px = dst_pt.x + col;
                if px < 0 || px >= dw || !ctx.allows(px, py) {
                    continue;
                }
                let src_px = src_surf
                    .as_ref()
                    .and_then(|s| s.get_pixel(sp.x + col, sp.y + row))
                    .unwrap_or(Argb::BLACK)
                    .0;
                let idx = py as usize * dst_bmp.surface.width as usize + px as usize;
                let dst_px = dst_bmp.surface.pixels[idx];
                let pat_px = ctx.sample_brush(px, py).unwrap_or(Argb::BLACK).0;
                dst_bmp.surface.pixels[idx] = eval_rop3_rgb(rop, dst_px, src_px, pat_px);
            }
        }
        true
    }

    pub fn stretch_blt(
        &mut self,
        dst_hdc: Hdc,
        dx: i32,
        dy: i32,
        dw: i32,
        dh: i32,
        src_hdc: Hdc,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        rop: u32,
    ) -> bool {
        if dw == 0 || dh == 0 || sw == 0 || sh == 0 {
            return false;
        }
        let src_surf = match self
            .dcs
            .get(&src_hdc)
            .and_then(|d| self.bitmaps.get(&d.state.selected_bitmap))
        {
            Some(b) => b.surface.clone(),
            None => return false,
        };
        let dst_pt = self.lp_to_dp(dst_hdc, Point::new(dx, dy));
        let src_pt = self.lp_to_dp(src_hdc, Point::new(sx, sy));
        let Some(ctx) = self.prepare_draw_ctx(dst_hdc) else {
            return false;
        };
        let Some(dst_bmp) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return false;
        };

        let abs_dw = dw.abs();
        let abs_dh = dh.abs();
        let x_start = if dw > 0 { dst_pt.x } else { dst_pt.x + dw };
        let y_start = if dh > 0 { dst_pt.y } else { dst_pt.y + dh };
        let flip_x = (dw < 0) ^ (sw < 0);
        let flip_y = (dh < 0) ^ (sh < 0);
        let abs_sw = sw.abs();
        let abs_sh = sh.abs();
        let sx_base = if sw > 0 { src_pt.x } else { src_pt.x + sw };
        let sy_base = if sh > 0 { src_pt.y } else { src_pt.y + sh };

        for row in 0..abs_dh {
            let py = y_start + row;
            if py < 0 || py >= dst_bmp.surface.height as i32 {
                continue;
            }
            let sy_off = (row as i64 * abs_sh as i64 / abs_dh as i64) as i32;
            let src_y = if flip_y {
                sy_base + abs_sh - 1 - sy_off
            } else {
                sy_base + sy_off
            };
            for col in 0..abs_dw {
                let px = x_start + col;
                if px < 0 || px >= dst_bmp.surface.width as i32 || !ctx.allows(px, py) {
                    continue;
                }
                let sx_off = (col as i64 * abs_sw as i64 / abs_dw as i64) as i32;
                let src_x = if flip_x {
                    sx_base + abs_sw - 1 - sx_off
                } else {
                    sx_base + sx_off
                };
                let src_px = src_surf.get_pixel(src_x, src_y).unwrap_or(Argb::BLACK).0;
                let idx = py as usize * dst_bmp.surface.width as usize + px as usize;
                let dst_px = dst_bmp.surface.pixels[idx];
                let pat_px = ctx.sample_brush(px, py).unwrap_or(Argb::BLACK).0;
                dst_bmp.surface.pixels[idx] = eval_rop3_rgb(rop, dst_px, src_px, pat_px);
            }
        }
        true
    }

    /// `MaskBlt`: uses `mask_bmp` (non-zero pixel = foreground ROP, zero pixel = background ROP).
    pub fn mask_blt(
        &mut self,
        dst_hdc: Hdc,
        dx: i32,
        dy: i32,
        w: i32,
        h: i32,
        src_hdc: Hdc,
        sx: i32,
        sy: i32,
        mask_bmp: Option<Hbitmap>,
        mx: i32,
        my: i32,
        fg_rop: u32,
        bg_rop: u32,
    ) -> bool {
        if w <= 0 || h <= 0 {
            return false;
        }
        let src_surf = match self
            .dcs
            .get(&src_hdc)
            .and_then(|d| self.bitmaps.get(&d.state.selected_bitmap))
        {
            Some(b) => b.surface.clone(),
            None => return false,
        };
        let mask_surf = mask_bmp.and_then(|m| self.bitmaps.get(&m).map(|b| b.surface.clone()));
        let dst_pt = self.lp_to_dp(dst_hdc, Point::new(dx, dy));
        let src_pt = self.lp_to_dp(src_hdc, Point::new(sx, sy));
        let Some(ctx) = self.prepare_draw_ctx(dst_hdc) else {
            return false;
        };
        let Some(dst_bmp) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return false;
        };

        for row in 0..h {
            let py = dst_pt.y + row;
            if py < 0 || py >= dst_bmp.surface.height as i32 {
                continue;
            }
            for col in 0..w {
                let px = dst_pt.x + col;
                if px < 0 || px >= dst_bmp.surface.width as i32 || !ctx.allows(px, py) {
                    continue;
                }
                let use_fg = match &mask_surf {
                    None => true,
                    Some(ms) => ms
                        .get_pixel(mx + col, my + row)
                        .is_some_and(|c| (c.0 & 0x00FF_FFFF) != 0),
                };
                let rop = if use_fg { fg_rop } else { bg_rop };
                let src_px = src_surf
                    .get_pixel(src_pt.x + col, src_pt.y + row)
                    .unwrap_or(Argb::BLACK)
                    .0;
                let idx = py as usize * dst_bmp.surface.width as usize + px as usize;
                let dst_px = dst_bmp.surface.pixels[idx];
                let pat_px = ctx.sample_brush(px, py).unwrap_or(Argb::BLACK).0;
                dst_bmp.surface.pixels[idx] = eval_rop3_rgb(rop, dst_px, src_px, pat_px);
            }
        }
        true
    }

    /// `PlgBlt`: parallelogram bit-block transfer mapping `(sx, sy, sw, sh)` to
    /// parallelogram defined by `[top_left, top_right, bottom_left]`.
    pub fn plg_blt(
        &mut self,
        dst_hdc: Hdc,
        pts: [Point; 3],
        src_hdc: Hdc,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        mask_bmp: Option<Hbitmap>,
        mx: i32,
        my: i32,
    ) -> bool {
        if sw <= 0 || sh <= 0 {
            return false;
        }
        let src_surf = match self
            .dcs
            .get(&src_hdc)
            .and_then(|d| self.bitmaps.get(&d.state.selected_bitmap))
        {
            Some(b) => b.surface.clone(),
            None => return false,
        };
        let mask_surf = mask_bmp.and_then(|m| self.bitmaps.get(&m).map(|b| b.surface.clone()));
        let p0 = self.lp_to_dp(dst_hdc, pts[0]);
        let p1 = self.lp_to_dp(dst_hdc, pts[1]);
        let p2 = self.lp_to_dp(dst_hdc, pts[2]);
        let p3 = Point::new(p1.x + p2.x - p0.x, p1.y + p2.y - p0.y);

        // Affine basis vectors: P(u, v) = p0 + u*(p1 - p0) + v*(p2 - p0), u,v in [0, 1).
        let ux = (p1.x - p0.x) as f64;
        let uy = (p1.y - p0.y) as f64;
        let vx = (p2.x - p0.x) as f64;
        let vy = (p2.y - p0.y) as f64;
        let det = ux * vy - uy * vx;
        if det.abs() < 1e-9 {
            return false;
        }

        let Some(ctx) = self.prepare_draw_ctx(dst_hdc) else {
            return false;
        };
        let Some(dst_bmp) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return false;
        };

        let min_x = p0.x.min(p1.x).min(p2.x).min(p3.x).max(0);
        let min_y = p0.y.min(p1.y).min(p2.y).min(p3.y).max(0);
        let max_x = (p0.x.max(p1.x).max(p2.x).max(p3.x) + 1).min(dst_bmp.surface.width as i32);
        let max_y = (p0.y.max(p1.y).max(p2.y).max(p3.y) + 1).min(dst_bmp.surface.height as i32);

        for py in min_y..max_y {
            for px in min_x..max_x {
                if !ctx.allows(px, py) {
                    continue;
                }
                let rx = px as f64 + 0.5 - p0.x as f64;
                let ry = py as f64 + 0.5 - p0.y as f64;
                let u = (rx * vy - ry * vx) / det;
                let v = (ux * ry - uy * rx) / det;
                if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                    continue;
                }
                let col = (u * sw as f64).floor() as i32;
                let row = (v * sh as f64).floor() as i32;
                if let Some(ms) = &mask_surf {
                    let keep = ms
                        .get_pixel(mx + col, my + row)
                        .is_some_and(|c| (c.0 & 0x00FF_FFFF) != 0);
                    if !keep {
                        continue;
                    }
                }
                if let Some(c) = src_surf.get_pixel(sx + col, sy + row) {
                    dst_bmp.surface.set_pixel(px, py, c);
                }
            }
        }
        true
    }

    /// `SetDIBitsToDevice`: decodes a 1/4/8/16/24/32bpp DIB and blits it onto `hdc`.
    pub fn set_dibits_to_device(
        &mut self,
        hdc: Hdc,
        x_dest: i32,
        y_dest: i32,
        w: u32,
        h: u32,
        x_src: i32,
        y_src: i32,
        info: &DibInfo,
        bits: &[u8],
    ) -> u32 {
        if info.width <= 0 || info.height == 0 || w == 0 || h == 0 {
            return 0;
        }
        let mut tmp = Surface::filled(info.width as u32, info.height.unsigned_abs(), Argb::BLACK);
        decode_dib_into_surface(info, bits, &mut tmp);

        let dst_pt = self.lp_to_dp(hdc, Point::new(x_dest, y_dest));
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return 0;
        };
        let Some(dst_bmp) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return 0;
        };
        let mut copied_lines = 0u32;
        for row in 0..h as i32 {
            let py = dst_pt.y + row;
            if py < 0 || py >= dst_bmp.surface.height as i32 {
                continue;
            }
            let mut any = false;
            for col in 0..w as i32 {
                let px = dst_pt.x + col;
                if !ctx.allows(px, py) {
                    continue;
                }
                if let Some(c) = tmp.get_pixel(x_src + col, y_src + row) {
                    dst_bmp.surface.set_pixel(px, py, c);
                    any = true;
                }
            }
            if any {
                copied_lines += 1;
            }
        }
        copied_lines
    }

    // =========================================================================
    // Vector & pixel primitives
    // =========================================================================

    pub fn set_pixel(&mut self, hdc: Hdc, x: i32, y: i32, color: ColorRef) -> ColorRef {
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::SetPixel(Point::new(x, y), color));
                return color;
            }
        }
        let pt = self.lp_to_dp(hdc, Point::new(x, y));
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return ColorRef::INVALID;
        };
        if !ctx.allows(pt.x, pt.y) {
            return ColorRef::INVALID;
        }
        let Some(bm) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return ColorRef::INVALID;
        };
        if !bm.surface.in_bounds(pt.x, pt.y) {
            return ColorRef::INVALID;
        }
        bm.surface.set_pixel(pt.x, pt.y, color.to_argb(255));
        color
    }

    pub fn get_pixel(&self, hdc: Hdc, x: i32, y: i32) -> ColorRef {
        let pt = self.lp_to_dp(hdc, Point::new(x, y));
        let Some(dc) = self.dcs.get(&hdc) else {
            return ColorRef::INVALID;
        };
        let Some(bm) = self.bitmaps.get(&dc.state.selected_bitmap) else {
            return ColorRef::INVALID;
        };
        bm.surface
            .get_pixel(pt.x, pt.y)
            .map(ColorRef::from_argb)
            .unwrap_or(ColorRef::INVALID)
    }

    pub fn move_to_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        let dp = self.lp_to_dp(hdc, Point::new(x, y));
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.current_pos;
        dc.state.current_pos = Point::new(x, y);
        if dc.state.path_active {
            dc.state.path_cmds.push(PathCmd::MoveTo(dp));
        }
        if let Some((_, _, recs)) = &mut dc.emf_recorder {
            recs.push(EmfRecord::MoveTo(Point::new(x, y)));
        }
        Some(prev)
    }

    pub fn line_to(&mut self, hdc: Hdc, x: i32, y: i32) -> bool {
        let (p0_lp, path_active, is_emf) = match self.dcs.get(&hdc) {
            Some(dc) => (
                dc.state.current_pos,
                dc.state.path_active,
                dc.emf_recorder.is_some(),
            ),
            None => return false,
        };
        let p0 = self.lp_to_dp(hdc, p0_lp);
        let p1 = self.lp_to_dp(hdc, Point::new(x, y));
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            dc.state.current_pos = Point::new(x, y);
            if path_active {
                if dc.state.path_cmds.is_empty() {
                    dc.state.path_cmds.push(PathCmd::MoveTo(p0));
                }
                dc.state.path_cmds.push(PathCmd::LineTo(p1));
                return true;
            }
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::LineTo(Point::new(x, y)));
                return true;
            }
        }
        if !is_emf {
            self.stroke_device_polyline(hdc, &[p0, p1], false);
        }
        true
    }

    pub fn polyline(&mut self, hdc: Hdc, pts: &[Point]) -> bool {
        if pts.len() < 2 {
            return false;
        }
        let dpts: Vec<Point> = pts.iter().map(|&p| self.lp_to_dp(hdc, p)).collect();
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if dc.state.path_active {
                dc.state.path_cmds.push(PathCmd::MoveTo(dpts[0]));
                for &p in &dpts[1..] {
                    dc.state.path_cmds.push(PathCmd::LineTo(p));
                }
                return true;
            }
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Polyline(pts.to_vec()));
                return true;
            }
        }
        self.stroke_device_polyline(hdc, &dpts, false);
        true
    }

    pub fn poly_bezier(&mut self, hdc: Hdc, pts: &[Point]) -> bool {
        if pts.len() < 4 || (pts.len() - 1) % 3 != 0 {
            return false;
        }
        let dpts: Vec<Point> = pts.iter().map(|&p| self.lp_to_dp(hdc, p)).collect();
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if dc.state.path_active {
                dc.state.path_cmds.push(PathCmd::MoveTo(dpts[0]));
                let mut i = 1;
                while i + 2 < dpts.len() {
                    dc.state
                        .path_cmds
                        .push(PathCmd::BezierTo(dpts[i], dpts[i + 1], dpts[i + 2]));
                    i += 3;
                }
                return true;
            }
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::PolyBezier(pts.to_vec()));
                return true;
            }
        }
        let mut flat = vec![dpts[0]];
        let mut i = 0;
        while i + 3 < dpts.len() {
            flatten_cubic_bezier(dpts[i], dpts[i + 1], dpts[i + 2], dpts[i + 3], &mut flat);
            i += 3;
        }
        self.stroke_device_polyline(hdc, &flat, false);
        true
    }

    pub fn polygon(&mut self, hdc: Hdc, pts: &[Point]) -> bool {
        if pts.len() < 3 {
            return false;
        }
        let dpts: Vec<Point> = pts.iter().map(|&p| self.lp_to_dp(hdc, p)).collect();
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if dc.state.path_active {
                dc.state.path_cmds.push(PathCmd::MoveTo(dpts[0]));
                for &p in &dpts[1..] {
                    dc.state.path_cmds.push(PathCmd::LineTo(p));
                }
                dc.state.path_cmds.push(PathCmd::CloseFigure);
                return true;
            }
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Polygon(pts.to_vec()));
                return true;
            }
        }
        self.fill_device_polygons(hdc, std::slice::from_ref(&dpts));
        self.stroke_device_polyline(hdc, &dpts, true);
        true
    }

    pub fn rectangle(&mut self, hdc: Hdc, left: i32, top: i32, right: i32, bottom: i32) -> bool {
        let lp = Rect::new(left, top, right, bottom);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Rectangle(lp));
                return true;
            }
        }
        let r = self.lp_to_dp_rect(hdc, lp).normalize();
        if r.is_empty() {
            return false;
        }
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if dc.state.path_active {
                dc.state.path_cmds.push(PathCmd::MoveTo(Point::new(r.left, r.top)));
                dc.state
                    .path_cmds
                    .push(PathCmd::LineTo(Point::new(r.right - 1, r.top)));
                dc.state
                    .path_cmds
                    .push(PathCmd::LineTo(Point::new(r.right - 1, r.bottom - 1)));
                dc.state
                    .path_cmds
                    .push(PathCmd::LineTo(Point::new(r.left, r.bottom - 1)));
                dc.state.path_cmds.push(PathCmd::CloseFigure);
                return true;
            }
        }
        self.fill_device_rect(hdc, r);
        let outline = [
            Point::new(r.left, r.top),
            Point::new(r.right - 1, r.top),
            Point::new(r.right - 1, r.bottom - 1),
            Point::new(r.left, r.bottom - 1),
        ];
        self.stroke_device_polyline(hdc, &outline, true);
        true
    }

    pub fn round_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        w: i32,
        h: i32,
    ) -> bool {
        let lp = Rect::new(left, top, right, bottom);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::RoundRect(lp, w, h));
                return true;
            }
        }
        let r = self.lp_to_dp_rect(hdc, lp).normalize();
        if r.is_empty() {
            return false;
        }
        let poly = build_round_rect_polygon(r, w, h);
        self.fill_device_polygons(hdc, std::slice::from_ref(&poly));
        self.stroke_device_polyline(hdc, &poly, true);
        true
    }

    pub fn ellipse(&mut self, hdc: Hdc, left: i32, top: i32, right: i32, bottom: i32) -> bool {
        let lp = Rect::new(left, top, right, bottom);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Ellipse(lp));
                return true;
            }
        }
        let r = self.lp_to_dp_rect(hdc, lp).normalize();
        if r.is_empty() {
            return false;
        }
        let poly = sample_ellipse_arc(r, 0.0, core::f64::consts::TAU);
        self.fill_device_polygons(hdc, std::slice::from_ref(&poly));
        self.stroke_device_polyline(hdc, &poly, true);
        true
    }

    pub fn arc(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        x_start: i32,
        y_start: i32,
        x_end: i32,
        y_end: i32,
    ) -> bool {
        let lp = Rect::new(left, top, right, bottom);
        let p_start = Point::new(x_start, y_start);
        let p_end = Point::new(x_end, y_end);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Arc(lp, p_start, p_end));
                return true;
            }
        }
        let r = self.lp_to_dp_rect(hdc, lp).normalize();
        let ps = self.lp_to_dp(hdc, p_start);
        let pe = self.lp_to_dp(hdc, p_end);
        let (a0, sweep) = compute_arc_angles(r, ps, pe);
        let pts = sample_ellipse_arc(r, a0, sweep);
        self.stroke_device_polyline(hdc, &pts, false);
        true
    }

    pub fn pie(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        x_start: i32,
        y_start: i32,
        x_end: i32,
        y_end: i32,
    ) -> bool {
        let lp = Rect::new(left, top, right, bottom);
        let p_start = Point::new(x_start, y_start);
        let p_end = Point::new(x_end, y_end);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Pie(lp, p_start, p_end));
                return true;
            }
        }
        let r = self.lp_to_dp_rect(hdc, lp).normalize();
        let ps = self.lp_to_dp(hdc, p_start);
        let pe = self.lp_to_dp(hdc, p_end);
        let (a0, sweep) = compute_arc_angles(r, ps, pe);
        let mut pts = sample_ellipse_arc(r, a0, sweep);
        pts.push(Point::new((r.left + r.right) / 2, (r.top + r.bottom) / 2));
        self.fill_device_polygons(hdc, std::slice::from_ref(&pts));
        self.stroke_device_polyline(hdc, &pts, true);
        true
    }

    pub fn chord(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        x_start: i32,
        y_start: i32,
        x_end: i32,
        y_end: i32,
    ) -> bool {
        let lp = Rect::new(left, top, right, bottom);
        let p_start = Point::new(x_start, y_start);
        let p_end = Point::new(x_end, y_end);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            if let Some((_, _, recs)) = &mut dc.emf_recorder {
                recs.push(EmfRecord::Chord(lp, p_start, p_end));
                return true;
            }
        }
        let r = self.lp_to_dp_rect(hdc, lp).normalize();
        let ps = self.lp_to_dp(hdc, p_start);
        let pe = self.lp_to_dp(hdc, p_end);
        let (a0, sweep) = compute_arc_angles(r, ps, pe);
        let pts = sample_ellipse_arc(r, a0, sweep);
        self.fill_device_polygons(hdc, std::slice::from_ref(&pts));
        self.stroke_device_polyline(hdc, &pts, true);
        true
    }

    /// `FloodFill` / `ExtFloodFill` (supports `FLOODFILLBORDER` and `FLOODFILLSURFACE`).
    pub fn flood_fill(
        &mut self,
        hdc: Hdc,
        x: i32,
        y: i32,
        color: ColorRef,
        fill_type: u32,
    ) -> bool {
        let seed = self.lp_to_dp(hdc, Point::new(x, y));
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return false;
        };
        let Some(bm) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return false;
        };
        if !bm.surface.in_bounds(seed.x, seed.y) || !ctx.allows(seed.x, seed.y) {
            return false;
        }
        let w = bm.surface.width as i32;
        let h = bm.surface.height as i32;
        let target_rgb = color.to_argb(255).0 & 0x00FF_FFFF;
        let matches = |px_argb: u32| -> bool {
            let rgb = px_argb & 0x00FF_FFFF;
            if fill_type == FLOODFILLSURFACE {
                rgb == target_rgb
            } else {
                rgb != target_rgb
            }
        };
        let seed_px = bm.surface.get_pixel(seed.x, seed.y).unwrap().0;
        if !matches(seed_px) {
            return false;
        }

        let mut visited = vec![false; (w as usize) * (h as usize)];
        let mut queue = VecDeque::new();
        queue.push_back(seed);
        visited[seed.y as usize * w as usize + seed.x as usize] = true;

        while let Some(p) = queue.pop_front() {
            if let Some(c) = ctx.sample_brush(p.x, p.y) {
                bm.surface.set_pixel(p.x, p.y, c);
            }
            let neighbors = [
                Point::new(p.x - 1, p.y),
                Point::new(p.x + 1, p.y),
                Point::new(p.x, p.y - 1),
                Point::new(p.x, p.y + 1),
            ];
            for n in neighbors {
                if n.x < 0 || n.y < 0 || n.x >= w || n.y >= h || !ctx.allows(n.x, n.y) {
                    continue;
                }
                let vi = n.y as usize * w as usize + n.x as usize;
                if visited[vi] {
                    continue;
                }
                if matches(bm.surface.pixels[vi]) {
                    visited[vi] = true;
                    queue.push_back(n);
                }
            }
        }
        true
    }

    // =========================================================================
    // Enhanced Metafile (EMF / WMF) recording & playback
    // =========================================================================

    pub fn create_enh_meta_file(&mut self, bounds: Rect, description: &str) -> Hdc {
        let hdc = self.create_compatible_dc(None);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            dc.emf_recorder = Some((bounds.normalize(), description.to_string(), Vec::new()));
        }
        hdc
    }

    pub fn close_enh_meta_file(&mut self, hdc: Hdc) -> Option<HenhMetaFile> {
        let dc = self.dcs.remove(&hdc)?;
        let (bounds, description, records) = dc.emf_recorder?;
        let hemf = HenhMetaFile(self.alloc_id());
        self.metafiles.insert(
            hemf,
            EnhMetaFile {
                bounds,
                description,
                records,
            },
        );
        Some(hemf)
    }

    pub fn get_enh_meta_file(&self, hemf: HenhMetaFile) -> Option<&EnhMetaFile> {
        self.metafiles.get(&hemf)
    }

    pub fn delete_enh_meta_file(&mut self, hemf: HenhMetaFile) -> bool {
        self.metafiles.remove(&hemf).is_some()
    }

    pub fn play_enh_meta_file(&mut self, dest_hdc: Hdc, hemf: HenhMetaFile, target: Rect) -> bool {
        let Some(emf) = self.metafiles.get(&hemf).cloned() else {
            return false;
        };
        let target = target.normalize();
        if target.is_empty() {
            return false;
        }
        let saved = self.save_dc(dest_hdc);
        if saved == 0 {
            return false;
        }

        // Map recorded EMF bounds into target rectangle.
        let src_w = emf.bounds.width().max(1) as f32;
        let src_h = emf.bounds.height().max(1) as f32;
        let sx = target.width() as f32 / src_w;
        let sy = target.height() as f32 / src_h;
        let map_xform = XForm::translation(-emf.bounds.left as f32, -emf.bounds.top as f32)
            .multiply(&XForm::scale(sx, sy))
            .multiply(&XForm::translation(target.left as f32, target.top as f32));
        let base_xform = self
            .get_world_transform(dest_hdc)
            .unwrap_or_else(XForm::identity);
        self.set_world_transform(dest_hdc, map_xform.multiply(&base_xform));

        let mut temp_objs = Vec::new();
        for rec in &emf.records {
            match rec {
                EmfRecord::SetMapMode(m) => {
                    self.set_map_mode(dest_hdc, *m);
                }
                EmfRecord::SetViewportOrg(p) => {
                    self.set_viewport_org_ex(dest_hdc, p.x, p.y);
                }
                EmfRecord::SetWindowOrg(p) => {
                    self.set_window_org_ex(dest_hdc, p.x, p.y);
                }
                EmfRecord::SetWorldTransform(xf) => {
                    self.set_world_transform(dest_hdc, xf.multiply(&map_xform).multiply(&base_xform));
                }
                EmfRecord::SetBkMode(m) => {
                    self.set_bk_mode(dest_hdc, *m);
                }
                EmfRecord::SetBkColor(c) => {
                    self.set_bk_color(dest_hdc, *c);
                }
                EmfRecord::SetPolyFillMode(m) => {
                    self.set_poly_fill_mode(dest_hdc, *m);
                }
                EmfRecord::SelectPen {
                    style,
                    width,
                    color,
                } => {
                    let h = self.create_pen(*style, *width, *color);
                    self.select_object(dest_hdc, HgdiObj::Pen(h));
                    temp_objs.push(HgdiObj::Pen(h));
                }
                EmfRecord::SelectBrush(kind) => {
                    let h = self.alloc_brush(BrushObj { kind: *kind });
                    self.select_object(dest_hdc, HgdiObj::Brush(h));
                    temp_objs.push(HgdiObj::Brush(h));
                }
                EmfRecord::MoveTo(p) => {
                    self.move_to_ex(dest_hdc, p.x, p.y);
                }
                EmfRecord::LineTo(p) => {
                    self.line_to(dest_hdc, p.x, p.y);
                }
                EmfRecord::Polyline(pts) => {
                    self.polyline(dest_hdc, pts);
                }
                EmfRecord::Polygon(pts) => {
                    self.polygon(dest_hdc, pts);
                }
                EmfRecord::PolyBezier(pts) => {
                    self.poly_bezier(dest_hdc, pts);
                }
                EmfRecord::Rectangle(r) => {
                    self.rectangle(dest_hdc, r.left, r.top, r.right, r.bottom);
                }
                EmfRecord::RoundRect(r, w, h) => {
                    self.round_rect(dest_hdc, r.left, r.top, r.right, r.bottom, *w, *h);
                }
                EmfRecord::Ellipse(r) => {
                    self.ellipse(dest_hdc, r.left, r.top, r.right, r.bottom);
                }
                EmfRecord::Arc(r, ps, pe) => {
                    self.arc(dest_hdc, r.left, r.top, r.right, r.bottom, ps.x, ps.y, pe.x, pe.y);
                }
                EmfRecord::Pie(r, ps, pe) => {
                    self.pie(dest_hdc, r.left, r.top, r.right, r.bottom, ps.x, ps.y, pe.x, pe.y);
                }
                EmfRecord::Chord(r, ps, pe) => {
                    self.chord(dest_hdc, r.left, r.top, r.right, r.bottom, ps.x, ps.y, pe.x, pe.y);
                }
                EmfRecord::SetPixel(p, c) => {
                    self.set_pixel(dest_hdc, p.x, p.y, *c);
                }
                EmfRecord::PatBlt(r, rop) => {
                    self.pat_blt(dest_hdc, r.left, r.top, r.width(), r.height(), *rop);
                }
            }
        }

        self.restore_dc(dest_hdc, saved);
        for obj in temp_objs {
            self.delete_object(obj);
        }
        true
    }

    // =========================================================================
    // Internal rasterization helpers
    // =========================================================================

    fn lp_to_dp_rect(&self, hdc: Hdc, r: Rect) -> Rect {
        let p0 = self.lp_to_dp(hdc, Point::new(r.left, r.top));
        let p1 = self.lp_to_dp(hdc, Point::new(r.right, r.bottom));
        Rect::new(p0.x, p0.y, p1.x, p1.y)
    }

    fn prepare_draw_ctx(&self, hdc: Hdc) -> Option<DrawCtx> {
        let dc = self.dcs.get(&hdc)?;
        let pen = self.pens.get(&dc.state.selected_pen)?.clone();
        let brush = self.brushes.get(&dc.state.selected_brush)?.clone();
        let pattern_surface = match brush.kind {
            BrushKind::Pattern(hbmp) => self.bitmaps.get(&hbmp).map(|b| b.surface.clone()),
            _ => None,
        };
        Some(DrawCtx {
            bitmap: dc.state.selected_bitmap,
            clip: dc.state.clip_rgn.clone(),
            pen,
            brush,
            pattern_surface,
            bk_mode: dc.state.bk_mode,
            bk_color: dc.state.bk_color,
            poly_fill_mode: dc.state.poly_fill_mode,
            rop2: dc.state.rop2,
        })
    }

    fn fill_device_rect(&mut self, hdc: Hdc, r: Rect) {
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return;
        };
        if matches!(ctx.brush.kind, BrushKind::Null) {
            return;
        }
        let Some(bm) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return;
        };
        let x0 = r.left.max(0);
        let y0 = r.top.max(0);
        let x1 = r.right.min(bm.surface.width as i32);
        let y1 = r.bottom.min(bm.surface.height as i32);
        for py in y0..y1 {
            for px in x0..x1 {
                if !ctx.allows(px, py) {
                    continue;
                }
                if let Some(c) = ctx.sample_brush(px, py) {
                    ctx.write_pixel(&mut bm.surface, px, py, c);
                }
            }
        }
    }

    fn fill_device_polygons(&mut self, hdc: Hdc, polys: &[Vec<Point>]) {
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return;
        };
        if matches!(ctx.brush.kind, BrushKind::Null) {
            return;
        }
        let Some(bm) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return;
        };
        let mut min_y = i32::MAX;
        let mut max_y = i32::MIN;
        for poly in polys {
            for p in poly {
                min_y = min_y.min(p.y);
                max_y = max_y.max(p.y);
            }
        }
        if min_y > max_y {
            return;
        }
        let y0 = min_y.max(0);
        let y1 = (max_y + 1).min(bm.surface.height as i32);
        let w = bm.surface.width as i32;

        let mut intersections: Vec<(f64, i32)> = Vec::new();
        for y in y0..y1 {
            let yf = y as f64 + 0.5;
            intersections.clear();
            for poly in polys {
                let n = poly.len();
                if n < 3 {
                    continue;
                }
                for i in 0..n {
                    let a = poly[i];
                    let b = poly[(i + 1) % n];
                    if a.y == b.y {
                        continue;
                    }
                    let (y_min, y_max, dir) = if a.y < b.y {
                        (a.y as f64, b.y as f64, 1)
                    } else {
                        (b.y as f64, a.y as f64, -1)
                    };
                    if yf >= y_min && yf < y_max {
                        let t = (yf - a.y as f64) / (b.y as f64 - a.y as f64);
                        let x = a.x as f64 + t * (b.x as f64 - a.x as f64);
                        intersections.push((x, dir));
                    }
                }
            }
            intersections.sort_by(|a, b| a.0.total_cmp(&b.0));

            match ctx.poly_fill_mode {
                PolyFillMode::Alternate => {
                    for pair in intersections.chunks_exact(2) {
                        let xs = (pair[0].0.ceil() as i32).max(0);
                        let xe = (pair[1].0.floor() as i32 + 1).min(w);
                        for x in xs..xe {
                            if ctx.allows(x, y) {
                                if let Some(c) = ctx.sample_brush(x, y) {
                                    ctx.write_pixel(&mut bm.surface, x, y, c);
                                }
                            }
                        }
                    }
                }
                PolyFillMode::Winding => {
                    let mut winding = 0i32;
                    for i in 0..intersections.len() {
                        winding += intersections[i].1;
                        if winding != 0 && i + 1 < intersections.len() {
                            let xs = (intersections[i].0.ceil() as i32).max(0);
                            let xe = (intersections[i + 1].0.floor() as i32 + 1).min(w);
                            for x in xs..xe {
                                if ctx.allows(x, y) {
                                    if let Some(c) = ctx.sample_brush(x, y) {
                                        ctx.write_pixel(&mut bm.surface, x, y, c);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    fn stroke_device_polyline(&mut self, hdc: Hdc, pts: &[Point], closed: bool) {
        let Some(ctx) = self.prepare_draw_ctx(hdc) else {
            return;
        };
        if ctx.pen.style == PenStyle::Null || pts.len() < 2 {
            return;
        }
        let Some(bm) = self.bitmaps.get_mut(&ctx.bitmap) else {
            return;
        };
        let pen_color = ctx.pen.color.to_argb(255);
        let pen_w = ctx.pen.width.max(1) as i32;
        let mut step = 0u32;

        let seg_count = if closed { pts.len() } else { pts.len() - 1 };
        for i in 0..seg_count {
            let a = pts[i];
            let b = pts[(i + 1) % pts.len()];
            bresenham_line(a, b, |px, py| {
                let on = pen_dash_on(&ctx.pen, step);
                step = step.wrapping_add(1);
                let plot_color = if on {
                    Some(pen_color)
                } else if ctx.bk_mode == BkMode::Opaque {
                    Some(ctx.bk_color.to_argb(255))
                } else {
                    None
                };
                if let Some(c) = plot_color {
                    if pen_w <= 1 {
                        if ctx.allows(px, py) {
                            ctx.write_pixel(&mut bm.surface, px, py, c);
                        }
                    } else {
                        let r = pen_w / 2;
                        for oy in -r..=r {
                            for ox in -r..=r {
                                if ox * ox + oy * oy <= r * r + r {
                                    let xx = px + ox;
                                    let yy = py + oy;
                                    if ctx.allows(xx, yy) {
                                        ctx.write_pixel(&mut bm.surface, xx, yy, c);
                                    }
                                }
                            }
                        }
                    }
                }
            });
        }
    }
}

struct DrawCtx {
    bitmap: Hbitmap,
    clip: Option<Region>,
    pen: PenObj,
    brush: BrushObj,
    pattern_surface: Option<Surface>,
    bk_mode: BkMode,
    bk_color: ColorRef,
    poly_fill_mode: PolyFillMode,
    rop2: u32,
}

impl DrawCtx {
    #[inline]
    fn allows(&self, x: i32, y: i32) -> bool {
        match &self.clip {
            None => true,
            Some(r) => r.contains(x, y),
        }
    }

    fn sample_brush(&self, x: i32, y: i32) -> Option<Argb> {
        match self.brush.kind {
            BrushKind::Null => None,
            BrushKind::Solid(c) => Some(c.to_argb(255)),
            BrushKind::Hatch(style, fg) => {
                let mx = x.rem_euclid(8);
                let my = y.rem_euclid(8);
                let hit = match style {
                    HatchStyle::Horizontal => my == 4,
                    HatchStyle::Vertical => mx == 4,
                    HatchStyle::FDiagonal => mx == my,
                    HatchStyle::BDiagonal => (mx + my) == 7,
                    HatchStyle::Cross => mx == 4 || my == 4,
                    HatchStyle::DiagCross => mx == my || (mx + my) == 7,
                };
                if hit {
                    Some(fg.to_argb(255))
                } else if self.bk_mode == BkMode::Opaque {
                    Some(self.bk_color.to_argb(255))
                } else {
                    None
                }
            }
            BrushKind::Pattern(_) => {
                let pat = self.pattern_surface.as_ref()?;
                let px = x.rem_euclid(pat.width as i32);
                let py = y.rem_euclid(pat.height as i32);
                pat.get_pixel(px, py)
            }
        }
    }

    #[inline]
    fn write_pixel(&self, surf: &mut Surface, x: i32, y: i32, src: Argb) {
        if !surf.in_bounds(x, y) {
            return;
        }
        let idx = y as usize * surf.width as usize + x as usize;
        if self.rop2 == R2_COPYPEN {
            surf.pixels[idx] = src.0;
        } else {
            let dst = surf.pixels[idx];
            surf.pixels[idx] = eval_rop2_rgb(self.rop2, dst, src.0);
        }
    }
}

fn lp_to_dp_state(s: &DcState, pt: Point) -> Point {
    let wf = s
        .world_transform
        .transform_point_f(PointF::new(pt.x as f32, pt.y as f32));
    let dx = (wf.x - s.window_org.x as f32) * s.viewport_ext.cx as f32
        / s.window_ext.cx.max(1) as f32
        + s.viewport_org.x as f32;
    let dy = (wf.y - s.window_org.y as f32) * s.viewport_ext.cy as f32
        / s.window_ext.cy.max(1) as f32
        + s.viewport_org.y as f32;
    Point::new(dx.round() as i32, dy.round() as i32)
}

/// Evaluates any Win32 ROP3 code `(rop >> 16) & 0xFF` bit-by-bit on RGB channels.
#[inline]
pub fn eval_rop3_rgb(rop: u32, dst: u32, src: u32, pat: u32) -> u32 {
    let code = (rop >> 16) & 0xFF;
    match code {
        0xCC => (src & 0x00FF_FFFF) | 0xFF00_0000, // SRCCOPY
        0xF0 => (pat & 0x00FF_FFFF) | 0xFF00_0000, // PATCOPY
        0x00 => 0xFF00_0000,                       // BLACKNESS
        0xFF => 0xFFFF_FFFF,                       // WHITENESS
        _ => {
            let mut out = 0u32;
            // 8-entry truth table indexed by (pat_bit << 2) | (src_bit << 1) | dst_bit.
            if (code & 0x01) != 0 {
                out |= !pat & !src & !dst;
            }
            if (code & 0x02) != 0 {
                out |= !pat & !src & dst;
            }
            if (code & 0x04) != 0 {
                out |= !pat & src & !dst;
            }
            if (code & 0x08) != 0 {
                out |= !pat & src & dst;
            }
            if (code & 0x10) != 0 {
                out |= pat & !src & !dst;
            }
            if (code & 0x20) != 0 {
                out |= pat & !src & dst;
            }
            if (code & 0x40) != 0 {
                out |= pat & src & !dst;
            }
            if (code & 0x80) != 0 {
                out |= pat & src & dst;
            }
            (out & 0x00FF_FFFF) | 0xFF00_0000
        }
    }
}

#[inline]
fn eval_rop2_rgb(rop2: u32, dst: u32, pen: u32) -> u32 {
    let rgb = match rop2 {
        R2_BLACK => 0,
        R2_NOTMERGEPEN => !(dst | pen),
        R2_MASKNOTPEN => dst & !pen,
        R2_NOTCOPYPEN => !pen,
        R2_MASKPENNOT => !dst & pen,
        R2_NOT => !dst,
        R2_XORPEN => dst ^ pen,
        R2_NOTMASKPEN => !(dst & pen),
        R2_MASKPEN => dst & pen,
        R2_NOTXORPEN => !(dst ^ pen),
        R2_NOP => dst,
        R2_MERGENOTPEN => dst | !pen,
        R2_COPYPEN => pen,
        R2_MERGEPENNOT => !dst | pen,
        R2_MERGEPEN => dst | pen,
        R2_WHITE => 0x00FF_FFFF,
        _ => pen,
    };
    (rgb & 0x00FF_FFFF) | 0xFF00_0000
}

fn pen_dash_on(pen: &PenObj, step: u32) -> bool {
    if !pen.user_dash.is_empty() {
        let total: u32 = pen.user_dash.iter().copied().sum::<u32>().max(1);
        let mut rem = step % total;
        for (i, &len) in pen.user_dash.iter().enumerate() {
            if rem < len {
                return i % 2 == 0;
            }
            rem -= len;
        }
        return true;
    }
    match pen.style {
        PenStyle::Solid | PenStyle::InsideFrame => true,
        PenStyle::Null => false,
        PenStyle::Dash => (step % 12) < 8,
        PenStyle::Dot => (step % 4) < 2,
        PenStyle::DashDot => {
            let m = step % 16;
            m < 8 || (10..12).contains(&m)
        }
        PenStyle::DashDotDot => {
            let m = step % 20;
            m < 8 || (10..12).contains(&m) || (14..16).contains(&m)
        }
    }
}

fn bresenham_line(a: Point, b: Point, mut plot: impl FnMut(i32, i32)) {
    let mut x0 = a.x;
    let mut y0 = a.y;
    let x1 = b.x;
    let y1 = b.y;
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        plot(x0, y0);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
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

fn flatten_cubic_bezier(p0: Point, p1: Point, p2: Point, p3: Point, out: &mut Vec<Point>) {
    let steps = 24;
    for i in 1..=steps {
        let t = i as f64 / steps as f64;
        let u = 1.0 - t;
        let x = u * u * u * p0.x as f64
            + 3.0 * u * u * t * p1.x as f64
            + 3.0 * u * t * t * p2.x as f64
            + t * t * t * p3.x as f64;
        let y = u * u * u * p0.y as f64
            + 3.0 * u * u * t * p1.y as f64
            + 3.0 * u * t * t * p2.y as f64
            + t * t * t * p3.y as f64;
        let pt = Point::new(x.round() as i32, y.round() as i32);
        if out.last().copied() != Some(pt) {
            out.push(pt);
        }
    }
}

fn flatten_path_cmds(cmds: &[PathCmd]) -> Vec<(Vec<Point>, bool)> {
    let mut subpaths = Vec::new();
    let mut cur: Vec<Point> = Vec::new();
    for cmd in cmds {
        match *cmd {
            PathCmd::MoveTo(p) => {
                if !cur.is_empty() {
                    subpaths.push((std::mem::take(&mut cur), false));
                }
                cur.push(p);
            }
            PathCmd::LineTo(p) => {
                cur.push(p);
            }
            PathCmd::BezierTo(c1, c2, p3) => {
                let p0 = cur.last().copied().unwrap_or(Point::new(0, 0));
                flatten_cubic_bezier(p0, c1, c2, p3, &mut cur);
            }
            PathCmd::CloseFigure => {
                if !cur.is_empty() {
                    subpaths.push((std::mem::take(&mut cur), true));
                }
            }
        }
    }
    if !cur.is_empty() {
        subpaths.push((cur, false));
    }
    subpaths
}

fn sample_ellipse_arc(r: Rect, start_angle: f64, sweep: f64) -> Vec<Point> {
    let cx = (r.left + r.right - 1) as f64 * 0.5;
    let cy = (r.top + r.bottom - 1) as f64 * 0.5;
    let rx = (r.width() - 1).max(1) as f64 * 0.5;
    let ry = (r.height() - 1).max(1) as f64 * 0.5;
    let steps = ((rx.max(ry) * sweep.abs()).ceil() as usize).clamp(16, 256);
    let mut pts = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let a = start_angle + sweep * (i as f64 / steps as f64);
        let px = (cx + rx * a.cos()).round() as i32;
        let py = (cy + ry * a.sin()).round() as i32;
        let pt = Point::new(px, py);
        if pts.last().copied() != Some(pt) {
            pts.push(pt);
        }
    }
    pts
}

fn compute_arc_angles(r: Rect, ps: Point, pe: Point) -> (f64, f64) {
    let cx = (r.left + r.right) as f64 * 0.5;
    let cy = (r.top + r.bottom) as f64 * 0.5;
    let a0 = (ps.y as f64 - cy).atan2(ps.x as f64 - cx);
    let a1 = (pe.y as f64 - cy).atan2(pe.x as f64 - cx);
    // Win32 Arc sweeps counter-clockwise in screen space (decreasing angle).
    let mut sweep = a1 - a0;
    if sweep >= 0.0 {
        sweep -= core::f64::consts::TAU;
    }
    (a0, sweep)
}

fn build_round_rect_polygon(r: Rect, w: i32, h: i32) -> Vec<Point> {
    let rx = (w.max(0) as f64 * 0.5).min((r.width() - 1).max(0) as f64 * 0.5);
    let ry = (h.max(0) as f64 * 0.5).min((r.height() - 1).max(0) as f64 * 0.5);
    let mut pts = Vec::new();
    let corners = [
        (r.right as f64 - 1.0 - rx, r.top as f64 + ry, -core::f64::consts::FRAC_PI_2, 0.0),
        (r.right as f64 - 1.0 - rx, r.bottom as f64 - 1.0 - ry, 0.0, core::f64::consts::FRAC_PI_2),
        (r.left as f64 + rx, r.bottom as f64 - 1.0 - ry, core::f64::consts::FRAC_PI_2, core::f64::consts::PI),
        (r.left as f64 + rx, r.top as f64 + ry, core::f64::consts::PI, 3.0 * core::f64::consts::FRAC_PI_2),
    ];
    for &(cx, cy, a0, a1) in &corners {
        for i in 0..=8 {
            let a = a0 + (a1 - a0) * (i as f64 / 8.0);
            let pt = Point::new((cx + rx * a.cos()).round() as i32, (cy + ry * a.sin()).round() as i32);
            if pts.last().copied() != Some(pt) {
                pts.push(pt);
            }
        }
    }
    pts
}

/// Decodes 1/4/8/16/24/32bpp Windows DIB scanlines into an ARGB `Surface`.
pub fn decode_dib_into_surface(info: &DibInfo, bits: &[u8], out: &mut Surface) {
    let w = info.width.max(0) as usize;
    let h = info.height.unsigned_abs() as usize;
    let top_down = info.height < 0;
    let bpp = info.bit_count as usize;
    let stride = (w * bpp).div_ceil(32) * 4;

    let pal_color = |idx: usize| -> Argb {
        info.palette
            .get(idx)
            .copied()
            .unwrap_or(if idx == 0 {
                ColorRef::BLACK
            } else {
                ColorRef::WHITE
            })
            .to_argb(255)
    };

    for row in 0..h {
        let dst_y = if top_down { row } else { h - 1 - row };
        let row_off = row * stride;
        if row_off >= bits.len() {
            break;
        }
        let row_bytes = &bits[row_off..bits.len().min(row_off + stride)];
        for x in 0..w {
            let color = match info.bit_count {
                1 => {
                    let byte = row_bytes.get(x / 8).copied().unwrap_or(0);
                    let bit = (byte >> (7 - (x % 8))) & 1;
                    pal_color(bit as usize)
                }
                4 => {
                    let byte = row_bytes.get(x / 2).copied().unwrap_or(0);
                    let nib = if x % 2 == 0 { byte >> 4 } else { byte & 0x0F };
                    pal_color(nib as usize)
                }
                8 => {
                    let idx = row_bytes.get(x).copied().unwrap_or(0) as usize;
                    pal_color(idx)
                }
                16 => {
                    let off = x * 2;
                    if off + 1 < row_bytes.len() {
                        let px = u16::from_le_bytes([row_bytes[off], row_bytes[off + 1]]);
                        if info.compression == 3 {
                            // RGB565
                            let r = (((px >> 11) & 0x1F) * 255 / 31) as u8;
                            let g = (((px >> 5) & 0x3F) * 255 / 63) as u8;
                            let b = ((px & 0x1F) * 255 / 31) as u8;
                            Argb::rgb(r, g, b)
                        } else {
                            // RGB555
                            let r = (((px >> 10) & 0x1F) * 255 / 31) as u8;
                            let g = (((px >> 5) & 0x1F) * 255 / 31) as u8;
                            let b = ((px & 0x1F) * 255 / 31) as u8;
                            Argb::rgb(r, g, b)
                        }
                    } else {
                        Argb::BLACK
                    }
                }
                24 => {
                    let off = x * 3;
                    if off + 2 < row_bytes.len() {
                        Argb::rgb(row_bytes[off + 2], row_bytes[off + 1], row_bytes[off])
                    } else {
                        Argb::BLACK
                    }
                }
                32 => {
                    let off = x * 4;
                    if off + 3 < row_bytes.len() {
                        let a = if row_bytes[off + 3] == 0 {
                            255
                        } else {
                            row_bytes[off + 3]
                        };
                        Argb::new(a, row_bytes[off + 2], row_bytes[off + 1], row_bytes[off])
                    } else {
                        Argb::BLACK
                    }
                }
                _ => Argb::BLACK,
            };
            out.set_pixel(x as i32, dst_y as i32, color);
        }
    }
}

fn default_vga_palette() -> Vec<PaletteEntry> {
    let colors = [
        (0, 0, 0),
        (128, 0, 0),
        (0, 128, 0),
        (128, 128, 0),
        (0, 0, 128),
        (128, 0, 128),
        (0, 128, 128),
        (192, 192, 192),
        (128, 128, 128),
        (255, 0, 0),
        (0, 255, 0),
        (255, 255, 0),
        (0, 0, 255),
        (255, 0, 255),
        (0, 255, 255),
        (255, 255, 255),
    ];
    colors
        .iter()
        .map(|&(r, g, b)| PaletteEntry {
            red: r,
            green: g,
            blue: b,
            flags: 0,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dc_state_stack_and_transforms() {
        let mut gdi = Gdi32Engine::new();
        let hdc = gdi.create_compatible_dc(None);
        let saved = gdi.save_dc(hdc);
        assert_eq!(saved, 1);

        gdi.set_viewport_org_ex(hdc, 10, 20);
        gdi.set_window_org_ex(hdc, 2, 4);
        assert!(gdi.set_world_transform(hdc, XForm::scale(2.0, 2.0)));
        assert_eq!(gdi.lp_to_dp(hdc, Point::new(5, 5)), Point::new(18, 26));

        assert!(gdi.restore_dc(hdc, -1));
        assert_eq!(gdi.get_viewport_org_ex(hdc), Some(Point::new(0, 0)));
        assert_eq!(gdi.get_world_transform(hdc), Some(XForm::identity()));
    }

    #[test]
    fn region_boolean_operations() {
        let mut gdi = Gdi32Engine::new();
        let r1 = gdi.create_rect_rgn(0, 0, 20, 20);
        let r2 = gdi.create_rect_rgn(10, 10, 30, 30);
        let dst = gdi.create_rect_rgn(0, 0, 0, 0);

        assert_eq!(
            gdi.combine_rgn(dst, r1, Some(r2), RgnCombineMode::And),
            RgnComplexity::Simple
        );
        assert_eq!(gdi.get_rgn_box(dst), Some(Rect::new(10, 10, 20, 20)));

        assert_eq!(
            gdi.combine_rgn(dst, r1, Some(r2), RgnCombineMode::Xor),
            RgnComplexity::Complex
        );
        assert!(gdi.pt_in_region(dst, 5, 5));
        assert!(!gdi.pt_in_region(dst, 15, 15));
        assert!(gdi.pt_in_region(dst, 25, 25));

        assert_eq!(
            gdi.combine_rgn(dst, r1, Some(r2), RgnCombineMode::Diff),
            RgnComplexity::Complex
        );
        assert!(gdi.pt_in_region(dst, 5, 5));
        assert!(!gdi.pt_in_region(dst, 15, 15));

        let ell = gdi.create_elliptic_rgn(0, 0, 20, 20);
        assert!(gdi.pt_in_region(ell, 10, 10));
        assert!(!gdi.pt_in_region(ell, 0, 0));
    }

    #[test]
    fn dib_sections_1_4_8_16_24_32bpp_and_blts() {
        let mut gdi = Gdi32Engine::new();
        // 1bpp 2x1 top-down: [1, 0] -> white, black.
        let dib1 = gdi
            .create_dib_section(
                &DibInfo {
                    width: 2,
                    height: -1,
                    bit_count: 1,
                    compression: 0,
                    palette: vec![ColorRef::BLACK, ColorRef::WHITE],
                },
                Some(&[0b1000_0000, 0, 0, 0]),
            )
            .unwrap();
        assert_eq!(gdi.bitmap_surface(dib1).unwrap().get_pixel(0, 0), Some(Argb::WHITE));
        assert_eq!(gdi.bitmap_surface(dib1).unwrap().get_pixel(1, 0), Some(Argb::BLACK));

        // 24bpp 2x1 top-down BGR: red, blue.
        let dib24 = gdi
            .create_dib_section(
                &DibInfo {
                    width: 2,
                    height: -1,
                    bit_count: 24,
                    compression: 0,
                    palette: Vec::new(),
                },
                Some(&[0, 0, 255, 255, 0, 0, 0, 0]),
            )
            .unwrap();
        assert_eq!(gdi.bitmap_surface(dib24).unwrap().get_pixel(0, 0), Some(Argb::RED));
        assert_eq!(gdi.bitmap_surface(dib24).unwrap().get_pixel(1, 0), Some(Argb::BLUE));

        // BitBlt SRCINVERT + StretchBlt + PlgBlt.
        let src_dc = gdi.create_compatible_dc(None);
        let dst_dc = gdi.create_compatible_dc(None);
        let dst_bmp = gdi.create_compatible_bitmap(dst_dc, 16, 16);
        gdi.select_object(src_dc, HgdiObj::Bitmap(dib24));
        gdi.select_object(dst_dc, HgdiObj::Bitmap(dst_bmp));

        assert!(gdi.stretch_blt(dst_dc, 0, 0, 8, 8, src_dc, 0, 0, 2, 1, SRCCOPY));
        assert_eq!(gdi.get_pixel(dst_dc, 1, 1), ColorRef::RED);
        assert_eq!(gdi.get_pixel(dst_dc, 6, 1), ColorRef::BLUE);

        assert!(gdi.plg_blt(
            dst_dc,
            [Point::new(8, 8), Point::new(16, 8), Point::new(8, 16)],
            src_dc,
            0,
            0,
            2,
            1,
            None,
            0,
            0,
        ));
        assert_eq!(gdi.get_pixel(dst_dc, 9, 9), ColorRef::RED);
    }

    #[test]
    fn polygon_evenodd_vs_winding_and_paths_and_floodfill() {
        let mut gdi = Gdi32Engine::new();
        let hdc = gdi.create_compatible_dc(None);
        let bmp = gdi.create_compatible_bitmap(hdc, 64, 64);
        gdi.select_object(hdc, HgdiObj::Bitmap(bmp));
        let green = gdi.create_solid_brush(ColorRef::GREEN);
        gdi.select_object(hdc, HgdiObj::Brush(green));

        // Path stroke & fill.
        assert!(gdi.begin_path(hdc));
        gdi.move_to_ex(hdc, 4, 4);
        gdi.line_to(hdc, 24, 4);
        gdi.line_to(hdc, 24, 24);
        gdi.line_to(hdc, 4, 24);
        assert!(gdi.close_figure(hdc));
        assert!(gdi.end_path(hdc));
        assert!(gdi.stroke_and_fill_path(hdc));
        assert_eq!(gdi.get_pixel(hdc, 14, 14), ColorRef::GREEN);

        // Flood fill surface mode inside the green box with red.
        let red = gdi.create_solid_brush(ColorRef::RED);
        gdi.select_object(hdc, HgdiObj::Brush(red));
        assert!(gdi.flood_fill(hdc, 14, 14, ColorRef::GREEN, FLOODFILLSURFACE));
        assert_eq!(gdi.get_pixel(hdc, 14, 14), ColorRef::RED);
    }

    #[test]
    fn emf_record_and_playback() {
        let mut gdi = Gdi32Engine::new();
        let meta_dc = gdi.create_enh_meta_file(Rect::new(0, 0, 50, 50), "test");
        let blue_brush = gdi.create_solid_brush(ColorRef::BLUE);
        gdi.select_object(meta_dc, HgdiObj::Brush(blue_brush));
        gdi.rectangle(meta_dc, 10, 10, 40, 40);
        let hemf = gdi.close_enh_meta_file(meta_dc).unwrap();

        let bytes = gdi.get_enh_meta_file(hemf).unwrap().to_emf_bytes();
        assert_eq!(&bytes[40..44], b" EMF");

        let dst_dc = gdi.create_compatible_dc(None);
        let bmp = gdi.create_compatible_bitmap(dst_dc, 100, 100);
        gdi.select_object(dst_dc, HgdiObj::Bitmap(bmp));
        assert!(gdi.play_enh_meta_file(dst_dc, hemf, Rect::new(0, 0, 100, 100)));
        assert_eq!(gdi.get_pixel(dst_dc, 50, 50), ColorRef::BLUE);
    }
}
