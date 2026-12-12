//! GDI object table, Device Context state stack (`SaveDC`/`RestoreDC`), stock objects,
//! clipping operations, and 2D drawing primitives for `gdi32.dll` hot paths.

use std::collections::BTreeMap;

use super::blitter::{
    BlendFunction, CLR_INVALID, ColorRef, DibSurface, GradientMesh, PATCOPY, PixelFormat, Point,
    RGN_AND, RGN_DIFF, RGN_ERROR, Rect, Region, SIMPLEREGION, Size, StretchMode,
    SurfaceOrientation, TriVertex, alpha_blend, alpha_blend_self, bit_blt, bit_blt_self,
    colorref_to_rgba, gradient_fill, rgb, stretch_blt, stretch_blt_self, transparent_blt,
    transparent_blt_self,
};

// ============================================================================
// GDI Handle Types & Constants
// ============================================================================

pub type Hgdiobj = u32;
pub type Hdc = u32;
pub type Hbitmap = u32;
pub type Hbrush = u32;
pub type Hpen = u32;
pub type Hfont = u32;
pub type Hrgn = u32;
pub type Hpalette = u32;

/// High-bit tag marking immutable Win32 stock objects.
const STOCK_OBJECT_BIT: u32 = 0x8000_0000;

/// Win32 `GetStockObject` indices.
pub const WHITE_BRUSH: i32 = 0;
pub const LTGRAY_BRUSH: i32 = 1;
pub const GRAY_BRUSH: i32 = 2;
pub const DKGRAY_BRUSH: i32 = 3;
pub const BLACK_BRUSH: i32 = 4;
pub const NULL_BRUSH: i32 = 5;
pub const HOLLOW_BRUSH: i32 = NULL_BRUSH;
pub const WHITE_PEN: i32 = 6;
pub const BLACK_PEN: i32 = 7;
pub const NULL_PEN: i32 = 8;
pub const OEM_FIXED_FONT: i32 = 10;
pub const ANSI_FIXED_FONT: i32 = 11;
pub const ANSI_VAR_FONT: i32 = 12;
pub const SYSTEM_FONT: i32 = 13;
pub const DEVICE_DEFAULT_FONT: i32 = 14;
pub const DEFAULT_PALETTE: i32 = 15;
pub const SYSTEM_FIXED_FONT: i32 = 16;
pub const DEFAULT_GUI_FONT: i32 = 17;
pub const DC_BRUSH: i32 = 18;
pub const DC_PEN: i32 = 19;

/// Background mix modes (`SetBkMode`).
pub const TRANSPARENT: i32 = 1;
pub const OPAQUE: i32 = 2;

/// Pen styles (`CreatePen`).
pub const PS_SOLID: u32 = 0;
pub const PS_DASH: u32 = 1;
pub const PS_DOT: u32 = 2;
pub const PS_NULL: u32 = 5;

/// `ExtTextOutW` options.
pub const ETO_OPAQUE: u32 = 0x0002;
pub const ETO_CLIPPED: u32 = 0x0004;

/// `BITMAPINFOHEADER` subset for `CreateDIBSection` and `SetDIBitsToDevice`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BitmapInfoHeader {
    pub width: i32,
    /// Positive for bottom-up DIB, negative for top-down DIB (Win32 convention).
    pub height: i32,
    pub bit_count: u16,
}

impl BitmapInfoHeader {
    #[inline]
    pub const fn top_down(width: i32, height: i32, bit_count: u16) -> Self {
        Self {
            width,
            height: -height.abs(),
            bit_count,
        }
    }

    #[inline]
    pub const fn bottom_up(width: i32, height: i32, bit_count: u16) -> Self {
        Self {
            width,
            height: height.abs(),
            bit_count,
        }
    }
}

/// Win32 `LOGFONTW` descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogFontW {
    pub height: i32,
    pub width: i32,
    pub weight: i32,
    pub italic: bool,
    pub underline: bool,
    pub strike_out: bool,
    pub face_name: String,
}

impl Default for LogFontW {
    fn default() -> Self {
        Self {
            height: -12,
            width: 0,
            weight: 400,
            italic: false,
            underline: false,
            strike_out: false,
            face_name: String::from("Segoe UI"),
        }
    }
}

/// Win32 `TEXTMETRICW` subset returned by `GetTextMetricsW`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextMetricW {
    pub height: i32,
    pub ascent: i32,
    pub descent: i32,
    pub internal_leading: i32,
    pub external_leading: i32,
    pub ave_char_width: i32,
    pub max_char_width: i32,
    pub weight: i32,
    pub italic: bool,
    pub underlined: bool,
    pub struck_out: bool,
}

/// Brush backing data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrushStyle {
    Solid(ColorRef),
    Null,
}

/// Pen backing data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PenObject {
    pub style: u32,
    pub width: i32,
    pub color: ColorRef,
}

/// Stored GDI object variants.
#[derive(Debug, Clone)]
pub enum GdiObject {
    Bitmap(DibSurface),
    Brush(BrushStyle),
    Pen(PenObject),
    Font(LogFontW),
    Region(Region),
    Palette(Vec<ColorRef>),
}

/// Snapshot of DC attributes pushed onto `SaveDC` stack.
#[derive(Debug, Clone)]
struct SavedDcState {
    selected_bitmap: Hbitmap,
    selected_brush: Hbrush,
    selected_pen: Hpen,
    selected_font: Hfont,
    selected_palette: Hpalette,
    clip_region: Option<Region>,
    bk_color: ColorRef,
    bk_mode: i32,
    text_color: ColorRef,
    viewport_org: Point,
    window_org: Point,
    current_pos: Point,
    stretch_mode: StretchMode,
    dc_brush_color: ColorRef,
    dc_pen_color: ColorRef,
}

/// Per-DC state in `GdiObjectTable`.
#[derive(Debug, Clone)]
struct DcState {
    selected_bitmap: Hbitmap,
    default_bitmap: Hbitmap,
    selected_brush: Hbrush,
    selected_pen: Hpen,
    selected_font: Hfont,
    selected_palette: Hpalette,
    clip_region: Option<Region>,
    bk_color: ColorRef,
    bk_mode: i32,
    text_color: ColorRef,
    viewport_org: Point,
    window_org: Point,
    current_pos: Point,
    stretch_mode: StretchMode,
    dc_brush_color: ColorRef,
    dc_pen_color: ColorRef,
    saved: Vec<SavedDcState>,
}

impl DcState {
    fn new(default_bitmap: Hbitmap) -> Self {
        Self {
            selected_bitmap: default_bitmap,
            default_bitmap,
            selected_brush: stock_handle(WHITE_BRUSH),
            selected_pen: stock_handle(BLACK_PEN),
            selected_font: stock_handle(SYSTEM_FONT),
            selected_palette: stock_handle(DEFAULT_PALETTE),
            clip_region: None,
            bk_color: rgb(255, 255, 255),
            bk_mode: OPAQUE,
            text_color: rgb(0, 0, 0),
            viewport_org: Point::new(0, 0),
            window_org: Point::new(0, 0),
            current_pos: Point::new(0, 0),
            stretch_mode: StretchMode::ColorOnColor,
            dc_brush_color: rgb(255, 255, 255),
            dc_pen_color: rgb(0, 0, 0),
            saved: Vec::new(),
        }
    }

    fn snapshot(&self) -> SavedDcState {
        SavedDcState {
            selected_bitmap: self.selected_bitmap,
            selected_brush: self.selected_brush,
            selected_pen: self.selected_pen,
            selected_font: self.selected_font,
            selected_palette: self.selected_palette,
            clip_region: self.clip_region.clone(),
            bk_color: self.bk_color,
            bk_mode: self.bk_mode,
            text_color: self.text_color,
            viewport_org: self.viewport_org,
            window_org: self.window_org,
            current_pos: self.current_pos,
            stretch_mode: self.stretch_mode,
            dc_brush_color: self.dc_brush_color,
            dc_pen_color: self.dc_pen_color,
        }
    }

    fn apply_snapshot(&mut self, s: SavedDcState) {
        self.selected_bitmap = s.selected_bitmap;
        self.selected_brush = s.selected_brush;
        self.selected_pen = s.selected_pen;
        self.selected_font = s.selected_font;
        self.selected_palette = s.selected_palette;
        self.clip_region = s.clip_region;
        self.bk_color = s.bk_color;
        self.bk_mode = s.bk_mode;
        self.text_color = s.text_color;
        self.viewport_org = s.viewport_org;
        self.window_org = s.window_org;
        self.current_pos = s.current_pos;
        self.stretch_mode = s.stretch_mode;
        self.dc_brush_color = s.dc_brush_color;
        self.dc_pen_color = s.dc_pen_color;
    }

    #[inline]
    fn lp_to_dp(&self, x: i32, y: i32) -> (i32, i32) {
        (
            x.saturating_sub(self.window_org.x)
                .saturating_add(self.viewport_org.x),
            y.saturating_sub(self.window_org.y)
                .saturating_add(self.viewport_org.y),
        )
    }

    #[inline]
    fn lp_rect_to_dp(&self, r: Rect) -> Rect {
        let (l, t) = self.lp_to_dp(r.left, r.top);
        let (ri, b) = self.lp_to_dp(r.right, r.bottom);
        Rect::new(l, t, ri, b)
    }
}

#[inline]
pub const fn stock_handle(index: i32) -> Hgdiobj {
    STOCK_OBJECT_BIT | (index as u32)
}

#[inline]
pub const fn is_stock_object(handle: Hgdiobj) -> bool {
    (handle & STOCK_OBJECT_BIT) != 0
}

/// Complete GDI handle table owning Device Contexts and GDI objects (including stock objects).
#[derive(Debug, Clone)]
pub struct GdiObjectTable {
    next_handle: u32,
    dcs: BTreeMap<Hdc, DcState>,
    objects: BTreeMap<Hgdiobj, GdiObject>,
}

impl Default for GdiObjectTable {
    fn default() -> Self {
        Self::new()
    }
}

impl GdiObjectTable {
    pub fn new() -> Self {
        let mut table = Self {
            next_handle: 1,
            dcs: BTreeMap::new(),
            objects: BTreeMap::new(),
        };
        table.init_stock_objects();
        table
    }

    fn init_stock_objects(&mut self) {
        let stock_entries: [(i32, GdiObject); 19] = [
            (WHITE_BRUSH, GdiObject::Brush(BrushStyle::Solid(rgb(255, 255, 255)))),
            (LTGRAY_BRUSH, GdiObject::Brush(BrushStyle::Solid(rgb(192, 192, 192)))),
            (GRAY_BRUSH, GdiObject::Brush(BrushStyle::Solid(rgb(128, 128, 128)))),
            (DKGRAY_BRUSH, GdiObject::Brush(BrushStyle::Solid(rgb(64, 64, 64)))),
            (BLACK_BRUSH, GdiObject::Brush(BrushStyle::Solid(rgb(0, 0, 0)))),
            (NULL_BRUSH, GdiObject::Brush(BrushStyle::Null)),
            (
                WHITE_PEN,
                GdiObject::Pen(PenObject {
                    style: PS_SOLID,
                    width: 1,
                    color: rgb(255, 255, 255),
                }),
            ),
            (
                BLACK_PEN,
                GdiObject::Pen(PenObject {
                    style: PS_SOLID,
                    width: 1,
                    color: rgb(0, 0, 0),
                }),
            ),
            (
                NULL_PEN,
                GdiObject::Pen(PenObject {
                    style: PS_NULL,
                    width: 0,
                    color: 0,
                }),
            ),
            (
                OEM_FIXED_FONT,
                GdiObject::Font(LogFontW {
                    height: -12,
                    width: 8,
                    weight: 400,
                    face_name: String::from("Terminal"),
                    ..LogFontW::default()
                }),
            ),
            (
                ANSI_FIXED_FONT,
                GdiObject::Font(LogFontW {
                    height: -12,
                    width: 8,
                    weight: 400,
                    face_name: String::from("Courier"),
                    ..LogFontW::default()
                }),
            ),
            (
                ANSI_VAR_FONT,
                GdiObject::Font(LogFontW {
                    height: -12,
                    width: 0,
                    weight: 400,
                    face_name: String::from("MS Sans Serif"),
                    ..LogFontW::default()
                }),
            ),
            (
                SYSTEM_FONT,
                GdiObject::Font(LogFontW {
                    height: -16,
                    width: 0,
                    weight: 700,
                    face_name: String::from("System"),
                    ..LogFontW::default()
                }),
            ),
            (
                DEVICE_DEFAULT_FONT,
                GdiObject::Font(LogFontW {
                    height: -16,
                    width: 0,
                    weight: 700,
                    face_name: String::from("System"),
                    ..LogFontW::default()
                }),
            ),
            (
                DEFAULT_PALETTE,
                GdiObject::Palette(vec![
                    rgb(0, 0, 0),
                    rgb(128, 0, 0),
                    rgb(0, 128, 0),
                    rgb(128, 128, 0),
                    rgb(0, 0, 128),
                    rgb(128, 0, 128),
                    rgb(0, 128, 128),
                    rgb(192, 192, 192),
                    rgb(128, 128, 128),
                    rgb(255, 0, 0),
                    rgb(0, 255, 0),
                    rgb(255, 255, 0),
                    rgb(0, 0, 255),
                    rgb(255, 0, 255),
                    rgb(0, 255, 255),
                    rgb(255, 255, 255),
                ]),
            ),
            (
                SYSTEM_FIXED_FONT,
                GdiObject::Font(LogFontW {
                    height: -16,
                    width: 8,
                    weight: 400,
                    face_name: String::from("Fixedsys"),
                    ..LogFontW::default()
                }),
            ),
            (
                DEFAULT_GUI_FONT,
                GdiObject::Font(LogFontW {
                    height: -11,
                    width: 0,
                    weight: 400,
                    face_name: String::from("MS Shell Dlg"),
                    ..LogFontW::default()
                }),
            ),
            (DC_BRUSH, GdiObject::Brush(BrushStyle::Solid(rgb(255, 255, 255)))),
            (
                DC_PEN,
                GdiObject::Pen(PenObject {
                    style: PS_SOLID,
                    width: 1,
                    color: rgb(0, 0, 0),
                }),
            ),
        ];

        for (idx, obj) in stock_entries {
            self.objects.insert(stock_handle(idx), obj);
        }
    }

    fn alloc_handle(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1);
        if self.next_handle == 0 || (self.next_handle & STOCK_OBJECT_BIT) != 0 {
            self.next_handle = 1;
        }
        h
    }

    /// Win32 `GetStockObject`.
    pub fn get_stock_object(&self, index: i32) -> Hgdiobj {
        let h = stock_handle(index);
        if self.objects.contains_key(&h) { h } else { 0 }
    }

    /// Win32 `CreateCompatibleDC`: creates a memory DC with a 1x1 default bitmap.
    pub fn create_compatible_dc(&mut self, _hdc: Hdc) -> Hdc {
        let default_bmp = self.alloc_handle();
        self.objects.insert(
            default_bmp,
            GdiObject::Bitmap(DibSurface::new(1, 1, PixelFormat::Bgra32)),
        );
        let hdc = self.alloc_handle();
        self.dcs.insert(hdc, DcState::new(default_bmp));
        hdc
    }

    /// Win32 `DeleteDC`: destroys a DC and its internal 1x1 default bitmap.
    pub fn delete_dc(&mut self, hdc: Hdc) -> bool {
        let Some(dc) = self.dcs.remove(&hdc) else {
            return false;
        };
        self.objects.remove(&dc.default_bitmap);
        true
    }

    /// Win32 `SaveDC`: pushes DC state onto the stack and returns the 1-based save level.
    pub fn save_dc(&mut self, hdc: Hdc) -> i32 {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return 0;
        };
        let snap = dc.snapshot();
        dc.saved.push(snap);
        dc.saved.len() as i32
    }

    /// Win32 `RestoreDC`: restores positive 1-based level or negative relative level (e.g. `-1`).
    pub fn restore_dc(&mut self, hdc: Hdc, saved_dc: i32) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        if dc.saved.is_empty() || saved_dc == 0 {
            return false;
        }
        let target_idx = if saved_dc > 0 {
            let idx = (saved_dc - 1) as usize;
            if idx >= dc.saved.len() {
                return false;
            }
            idx
        } else {
            let back = (-saved_dc) as usize;
            if back > dc.saved.len() {
                return false;
            }
            dc.saved.len() - back
        };
        let state = dc.saved[target_idx].clone();
        dc.saved.truncate(target_idx);
        dc.apply_snapshot(state);
        true
    }

    /// Win32 `CreateCompatibleBitmap`.
    pub fn create_compatible_bitmap(&mut self, _hdc: Hdc, width: i32, height: i32) -> Hbitmap {
        if width <= 0 || height <= 0 {
            return 0;
        }
        let h = self.alloc_handle();
        self.objects.insert(
            h,
            GdiObject::Bitmap(DibSurface::new(
                width as u32,
                height as u32,
                PixelFormat::Bgra32,
            )),
        );
        h
    }

    /// Win32 `CreateDIBSection`.
    pub fn create_dib_section(&mut self, _hdc: Hdc, header: &BitmapInfoHeader) -> Option<Hbitmap> {
        if header.width <= 0 || header.height == 0 {
            return None;
        }
        let orientation = if header.height < 0 {
            SurfaceOrientation::TopDown
        } else {
            SurfaceOrientation::BottomUp
        };
        let w = header.width as u32;
        let h = header.height.unsigned_abs();
        let stride = (w as usize).saturating_mul(4);
        let surf = DibSurface::new_with_layout(w, h, stride, PixelFormat::Bgra32, orientation);
        let handle = self.alloc_handle();
        self.objects.insert(handle, GdiObject::Bitmap(surf));
        Some(handle)
    }

    /// Win32 `CreateSolidBrush`.
    pub fn create_solid_brush(&mut self, color: ColorRef) -> Hbrush {
        let h = self.alloc_handle();
        self.objects
            .insert(h, GdiObject::Brush(BrushStyle::Solid(color & 0x00FF_FFFF)));
        h
    }

    /// Win32 `CreatePen`.
    pub fn create_pen(&mut self, style: u32, width: i32, color: ColorRef) -> Hpen {
        let h = self.alloc_handle();
        self.objects.insert(
            h,
            GdiObject::Pen(PenObject {
                style,
                width: width.max(0),
                color: color & 0x00FF_FFFF,
            }),
        );
        h
    }

    /// Win32 `CreateFontIndirectW`.
    pub fn create_font_indirect_w(&mut self, lf: &LogFontW) -> Hfont {
        let h = self.alloc_handle();
        self.objects.insert(h, GdiObject::Font(lf.clone()));
        h
    }

    /// Win32 `CreateRectRgn`.
    pub fn create_rect_rgn(&mut self, left: i32, top: i32, right: i32, bottom: i32) -> Hrgn {
        let h = self.alloc_handle();
        self.objects.insert(
            h,
            GdiObject::Region(Region::create_rect_rgn(left, top, right, bottom)),
        );
        h
    }

    /// Insert an existing `Region` into the GDI handle table.
    pub fn insert_region(&mut self, region: Region) -> Hrgn {
        let h = self.alloc_handle();
        self.objects.insert(h, GdiObject::Region(region));
        h
    }

    /// Create a palette object.
    pub fn create_palette(&mut self, entries: Vec<ColorRef>) -> Hpalette {
        let h = self.alloc_handle();
        self.objects.insert(h, GdiObject::Palette(entries));
        h
    }

    /// Inspect a bitmap surface by `HBITMAP`.
    pub fn get_bitmap(&self, hbmp: Hbitmap) -> Option<&DibSurface> {
        match self.objects.get(&hbmp) {
            Some(GdiObject::Bitmap(s)) => Some(s),
            _ => None,
        }
    }

    /// Mutably access a bitmap surface by `HBITMAP`.
    pub fn get_bitmap_mut(&mut self, hbmp: Hbitmap) -> Option<&mut DibSurface> {
        match self.objects.get_mut(&hbmp) {
            Some(GdiObject::Bitmap(s)) => Some(s),
            _ => None,
        }
    }

    /// Inspect the bitmap currently selected into `hdc`.
    pub fn get_dc_surface(&self, hdc: Hdc) -> Option<&DibSurface> {
        let hbmp = self.dcs.get(&hdc)?.selected_bitmap;
        self.get_bitmap(hbmp)
    }

    /// Mutably inspect the bitmap currently selected into `hdc`.
    pub fn get_dc_surface_mut(&mut self, hdc: Hdc) -> Option<&mut DibSurface> {
        let hbmp = self.dcs.get(&hdc)?.selected_bitmap;
        self.get_bitmap_mut(hbmp)
    }

    /// Inspect a `Region` object by `HRGN`.
    pub fn get_region(&self, hrgn: Hrgn) -> Option<&Region> {
        match self.objects.get(&hrgn) {
            Some(GdiObject::Region(r)) => Some(r),
            _ => None,
        }
    }

    /// Win32 `SelectObject`: returns previous handle of the same type, or region complexity for `HRGN`.
    pub fn select_object(&mut self, hdc: Hdc, obj: Hgdiobj) -> Hgdiobj {
        if !self.dcs.contains_key(&hdc) {
            return 0;
        }
        enum Kind {
            Bitmap,
            Brush,
            Pen,
            Font,
            Region(Region),
            Palette,
        }
        let kind = match self.objects.get(&obj) {
            Some(GdiObject::Bitmap(_)) => Kind::Bitmap,
            Some(GdiObject::Brush(_)) => Kind::Brush,
            Some(GdiObject::Pen(_)) => Kind::Pen,
            Some(GdiObject::Font(_)) => Kind::Font,
            Some(GdiObject::Region(r)) => Kind::Region(r.clone()),
            Some(GdiObject::Palette(_)) => Kind::Palette,
            None => return 0,
        };
        let dc = self.dcs.get_mut(&hdc).expect("checked above");
        match kind {
            Kind::Bitmap => {
                let prev = dc.selected_bitmap;
                dc.selected_bitmap = obj;
                prev
            }
            Kind::Brush => {
                let prev = dc.selected_brush;
                dc.selected_brush = obj;
                prev
            }
            Kind::Pen => {
                let prev = dc.selected_pen;
                dc.selected_pen = obj;
                prev
            }
            Kind::Font => {
                let prev = dc.selected_font;
                dc.selected_font = obj;
                prev
            }
            Kind::Region(r) => {
                let c = r.complexity() as u32;
                dc.clip_region = Some(r);
                c
            }
            Kind::Palette => {
                let prev = dc.selected_palette;
                dc.selected_palette = obj;
                prev
            }
        }
    }

    /// Win32 `DeleteObject`: safely ignores stock objects (returning `true` without deleting them).
    pub fn delete_object(&mut self, obj: Hgdiobj) -> bool {
        if obj == 0 {
            return false;
        }
        if is_stock_object(obj) {
            return self.objects.contains_key(&obj);
        }
        self.objects.remove(&obj).is_some()
    }

    /// Win32 `SelectClipRgn`: pass `0` to remove clipping region.
    pub fn select_clip_rgn(&mut self, hdc: Hdc, hrgn: Hrgn) -> i32 {
        if !self.dcs.contains_key(&hdc) {
            return RGN_ERROR;
        }
        if hrgn == 0 {
            let dc = self.dcs.get_mut(&hdc).expect("checked above");
            dc.clip_region = None;
            return SIMPLEREGION;
        }
        let Some(GdiObject::Region(r)) = self.objects.get(&hrgn) else {
            return RGN_ERROR;
        };
        let cloned = r.clone();
        let c = cloned.complexity();
        let dc = self.dcs.get_mut(&hdc).expect("checked above");
        dc.clip_region = Some(cloned);
        c
    }

    /// Win32 `IntersectClipRect`.
    pub fn intersect_clip_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> i32 {
        let Some(bounds) = self.get_dc_surface(hdc).map(|s| s.bounds()) else {
            return RGN_ERROR;
        };
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return RGN_ERROR;
        };
        let dp_rect = dc.lp_rect_to_dp(Rect::new(left, top, right, bottom));
        let rect_rgn =
            Region::create_rect_rgn(dp_rect.left, dp_rect.top, dp_rect.right, dp_rect.bottom);
        let base = dc
            .clip_region
            .clone()
            .unwrap_or_else(|| Region::create_rect_rgn(bounds.left, bounds.top, bounds.right, bounds.bottom));
        let (combined, complexity) = Region::combine_rgn(&base, Some(&rect_rgn), RGN_AND);
        dc.clip_region = Some(combined);
        complexity
    }

    /// Win32 `ExcludeClipRect`.
    pub fn exclude_clip_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> i32 {
        let Some(bounds) = self.get_dc_surface(hdc).map(|s| s.bounds()) else {
            return RGN_ERROR;
        };
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return RGN_ERROR;
        };
        let dp_rect = dc.lp_rect_to_dp(Rect::new(left, top, right, bottom));
        let rect_rgn =
            Region::create_rect_rgn(dp_rect.left, dp_rect.top, dp_rect.right, dp_rect.bottom);
        let base = dc
            .clip_region
            .clone()
            .unwrap_or_else(|| Region::create_rect_rgn(bounds.left, bounds.top, bounds.right, bounds.bottom));
        let (combined, complexity) = Region::combine_rgn(&base, Some(&rect_rgn), RGN_DIFF);
        dc.clip_region = Some(combined);
        complexity
    }

    /// Win32 `GetClipBox`.
    pub fn get_clip_box(&self, hdc: Hdc) -> (Rect, i32) {
        let Some(dc) = self.dcs.get(&hdc) else {
            return (Rect::default(), RGN_ERROR);
        };
        let Some(surface) = self.get_bitmap(dc.selected_bitmap) else {
            return (Rect::default(), RGN_ERROR);
        };
        match &dc.clip_region {
            Some(rgn) => {
                let (box_dp, complexity) = rgn.get_rgn_box();
                let dx = dc.window_org.x - dc.viewport_org.x;
                let dy = dc.window_org.y - dc.viewport_org.y;
                (box_dp.offset(dx, dy), complexity)
            }
            None => {
                let b = surface.bounds();
                let dx = dc.window_org.x - dc.viewport_org.x;
                let dy = dc.window_org.y - dc.viewport_org.y;
                (b.offset(dx, dy), SIMPLEREGION)
            }
        }
    }

    /// Win32 `SetBkColor`.
    pub fn set_bk_color(&mut self, hdc: Hdc, color: ColorRef) -> ColorRef {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return CLR_INVALID;
        };
        let prev = dc.bk_color;
        dc.bk_color = color & 0x00FF_FFFF;
        prev
    }

    /// Win32 `SetBkMode`.
    pub fn set_bk_mode(&mut self, hdc: Hdc, mode: i32) -> i32 {
        if mode != TRANSPARENT && mode != OPAQUE {
            return 0;
        }
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return 0;
        };
        let prev = dc.bk_mode;
        dc.bk_mode = mode;
        prev
    }

    /// Win32 `SetTextColor`.
    pub fn set_text_color(&mut self, hdc: Hdc, color: ColorRef) -> ColorRef {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return CLR_INVALID;
        };
        let prev = dc.text_color;
        dc.text_color = color & 0x00FF_FFFF;
        prev
    }

    /// Win32 `SetViewportOrgEx`.
    pub fn set_viewport_org_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.viewport_org;
        dc.viewport_org = Point::new(x, y);
        Some(prev)
    }

    /// Win32 `SetWindowOrgEx`.
    pub fn set_window_org_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.window_org;
        dc.window_org = Point::new(x, y);
        Some(prev)
    }

    /// Win32 `SetStretchBltMode`.
    pub fn set_stretch_blt_mode(&mut self, hdc: Hdc, mode: StretchMode) -> StretchMode {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return StretchMode::ColorOnColor;
        };
        let prev = dc.stretch_mode;
        dc.stretch_mode = mode;
        prev
    }

    fn resolve_brush_color(&self, dc: &DcState, hbrush: Hbrush) -> Option<ColorRef> {
        if hbrush == stock_handle(DC_BRUSH) {
            return Some(dc.dc_brush_color);
        }
        match self.objects.get(&hbrush) {
            Some(GdiObject::Brush(BrushStyle::Solid(c))) => Some(*c),
            Some(GdiObject::Brush(BrushStyle::Null)) => None,
            _ => None,
        }
    }

    fn resolve_pen(&self, dc: &DcState) -> PenObject {
        if dc.selected_pen == stock_handle(DC_PEN) {
            return PenObject {
                style: PS_SOLID,
                width: 1,
                color: dc.dc_pen_color,
            };
        }
        match self.objects.get(&dc.selected_pen) {
            Some(GdiObject::Pen(p)) => *p,
            _ => PenObject {
                style: PS_NULL,
                width: 0,
                color: 0,
            },
        }
    }

    fn resolve_font(&self, dc: &DcState) -> LogFontW {
        match self.objects.get(&dc.selected_font) {
            Some(GdiObject::Font(f)) => f.clone(),
            _ => LogFontW::default(),
        }
    }

    // ========================================================================
    // DC-Level Blitting & Compositing
    // ========================================================================

    /// Win32 `BitBlt` on Device Contexts (handles same-DC / shared-bitmap overlap safely).
    #[allow(clippy::too_many_arguments)]
    pub fn bit_blt(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        width: i32,
        height: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        rop: u32,
    ) -> bool {
        let Some(dst_dc) = self.dcs.get(&dst_hdc) else {
            return false;
        };
        let dst_bmp = dst_dc.selected_bitmap;
        let (dx, dy) = dst_dc.lp_to_dp(dst_x, dst_y);
        let clip = dst_dc.clip_region.clone();
        let pat_rgba = self
            .resolve_brush_color(dst_dc, dst_dc.selected_brush)
            .map(colorref_to_rgba)
            .unwrap_or([0, 0, 0, 255]);

        if src_hdc == 0 {
            let Some(GdiObject::Bitmap(dst_surf)) = self.objects.get_mut(&dst_bmp) else {
                return false;
            };
            return bit_blt(
                dst_surf,
                dx,
                dy,
                width,
                height,
                None,
                0,
                0,
                rop,
                pat_rgba,
                clip.as_ref(),
            );
        }

        let Some(src_dc) = self.dcs.get(&src_hdc) else {
            return false;
        };
        let src_bmp = src_dc.selected_bitmap;
        let (sx, sy) = src_dc.lp_to_dp(src_x, src_y);

        if dst_bmp == src_bmp {
            let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&dst_bmp) else {
                return false;
            };
            return bit_blt_self(
                surf,
                dx,
                dy,
                width,
                height,
                sx,
                sy,
                rop,
                pat_rgba,
                clip.as_ref(),
            );
        }

        let Some(src_clone) = self.get_bitmap(src_bmp).cloned() else {
            return false;
        };
        let Some(GdiObject::Bitmap(dst_surf)) = self.objects.get_mut(&dst_bmp) else {
            return false;
        };
        bit_blt(
            dst_surf,
            dx,
            dy,
            width,
            height,
            Some(&src_clone),
            sx,
            sy,
            rop,
            pat_rgba,
            clip.as_ref(),
        )
    }

    /// Win32 `StretchBlt` on Device Contexts.
    #[allow(clippy::too_many_arguments)]
    pub fn stretch_blt(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        rop: u32,
    ) -> bool {
        let Some(dst_dc) = self.dcs.get(&dst_hdc) else {
            return false;
        };
        let dst_bmp = dst_dc.selected_bitmap;
        let (dx, dy) = dst_dc.lp_to_dp(dst_x, dst_y);
        let clip = dst_dc.clip_region.clone();
        let mode = dst_dc.stretch_mode;
        let pat_rgba = self
            .resolve_brush_color(dst_dc, dst_dc.selected_brush)
            .map(colorref_to_rgba)
            .unwrap_or([0, 0, 0, 255]);

        if src_hdc == 0 {
            let Some(GdiObject::Bitmap(dst_surf)) = self.objects.get_mut(&dst_bmp) else {
                return false;
            };
            return stretch_blt(
                dst_surf,
                dx,
                dy,
                dst_w,
                dst_h,
                None,
                0,
                0,
                0,
                0,
                rop,
                mode,
                pat_rgba,
                clip.as_ref(),
            );
        }

        let Some(src_dc) = self.dcs.get(&src_hdc) else {
            return false;
        };
        let src_bmp = src_dc.selected_bitmap;
        let (sx, sy) = src_dc.lp_to_dp(src_x, src_y);

        if dst_bmp == src_bmp {
            let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&dst_bmp) else {
                return false;
            };
            return stretch_blt_self(
                surf,
                dx,
                dy,
                dst_w,
                dst_h,
                sx,
                sy,
                src_w,
                src_h,
                rop,
                mode,
                pat_rgba,
                clip.as_ref(),
            );
        }

        let Some(src_clone) = self.get_bitmap(src_bmp).cloned() else {
            return false;
        };
        let Some(GdiObject::Bitmap(dst_surf)) = self.objects.get_mut(&dst_bmp) else {
            return false;
        };
        stretch_blt(
            dst_surf,
            dx,
            dy,
            dst_w,
            dst_h,
            Some(&src_clone),
            sx,
            sy,
            src_w,
            src_h,
            rop,
            mode,
            pat_rgba,
            clip.as_ref(),
        )
    }

    /// Win32 `msimg32!AlphaBlend` on Device Contexts.
    #[allow(clippy::too_many_arguments)]
    pub fn alpha_blend(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        blend: BlendFunction,
    ) -> bool {
        let (Some(dst_dc), Some(src_dc)) = (self.dcs.get(&dst_hdc), self.dcs.get(&src_hdc)) else {
            return false;
        };
        let dst_bmp = dst_dc.selected_bitmap;
        let src_bmp = src_dc.selected_bitmap;
        let (dx, dy) = dst_dc.lp_to_dp(dst_x, dst_y);
        let (sx, sy) = src_dc.lp_to_dp(src_x, src_y);
        let clip = dst_dc.clip_region.clone();

        if dst_bmp == src_bmp {
            let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&dst_bmp) else {
                return false;
            };
            return alpha_blend_self(
                surf,
                dx,
                dy,
                dst_w,
                dst_h,
                sx,
                sy,
                src_w,
                src_h,
                blend,
                clip.as_ref(),
            );
        }

        let Some(src_clone) = self.get_bitmap(src_bmp).cloned() else {
            return false;
        };
        let Some(GdiObject::Bitmap(dst_surf)) = self.objects.get_mut(&dst_bmp) else {
            return false;
        };
        alpha_blend(
            dst_surf,
            dx,
            dy,
            dst_w,
            dst_h,
            &src_clone,
            sx,
            sy,
            src_w,
            src_h,
            blend,
            clip.as_ref(),
        )
    }

    /// Win32 `msimg32!TransparentBlt` on Device Contexts.
    #[allow(clippy::too_many_arguments)]
    pub fn transparent_blt(
        &mut self,
        dst_hdc: Hdc,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        cr_transparent: ColorRef,
    ) -> bool {
        let (Some(dst_dc), Some(src_dc)) = (self.dcs.get(&dst_hdc), self.dcs.get(&src_hdc)) else {
            return false;
        };
        let dst_bmp = dst_dc.selected_bitmap;
        let src_bmp = src_dc.selected_bitmap;
        let (dx, dy) = dst_dc.lp_to_dp(dst_x, dst_y);
        let (sx, sy) = src_dc.lp_to_dp(src_x, src_y);
        let clip = dst_dc.clip_region.clone();

        if dst_bmp == src_bmp {
            let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&dst_bmp) else {
                return false;
            };
            return transparent_blt_self(
                surf,
                dx,
                dy,
                dst_w,
                dst_h,
                sx,
                sy,
                src_w,
                src_h,
                cr_transparent,
                clip.as_ref(),
            );
        }

        let Some(src_clone) = self.get_bitmap(src_bmp).cloned() else {
            return false;
        };
        let Some(GdiObject::Bitmap(dst_surf)) = self.objects.get_mut(&dst_bmp) else {
            return false;
        };
        transparent_blt(
            dst_surf,
            dx,
            dy,
            dst_w,
            dst_h,
            &src_clone,
            sx,
            sy,
            src_w,
            src_h,
            cr_transparent,
            clip.as_ref(),
        )
    }

    /// Win32 `msimg32!GradientFill` on a Device Context.
    pub fn gradient_fill(
        &mut self,
        hdc: Hdc,
        vertices: &[TriVertex],
        mesh: GradientMesh<'_>,
        mode: u32,
    ) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let bmp = dc.selected_bitmap;
        let clip = dc.clip_region.clone();
        let ox = dc.viewport_org.x - dc.window_org.x;
        let oy = dc.viewport_org.y - dc.window_org.y;
        let translated: Vec<TriVertex> = vertices
            .iter()
            .map(|v| TriVertex {
                x: v.x.saturating_add(ox),
                y: v.y.saturating_add(oy),
                ..*v
            })
            .collect();
        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };
        gradient_fill(surf, &translated, mesh, mode, clip.as_ref())
    }

    // ========================================================================
    // Drawing Primitives
    // ========================================================================

    /// Win32 `PatBlt`.
    pub fn pat_blt(&mut self, hdc: Hdc, x: i32, y: i32, w: i32, h: i32, rop: u32) -> bool {
        self.bit_blt(hdc, x, y, w, h, 0, 0, 0, rop)
    }

    /// Win32 `FillRect`.
    pub fn fill_rect(&mut self, hdc: Hdc, rect: Rect, hbrush: Hbrush) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let Some(color) = self.resolve_brush_color(dc, hbrush) else {
            return true;
        };
        let bmp = dc.selected_bitmap;
        let dp_rect = dc.lp_rect_to_dp(rect);
        let clip = dc.clip_region.clone();
        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };
        surf.fill_solid_clipped(dp_rect, colorref_to_rgba(color), clip.as_ref());
        true
    }

    /// Win32 `FrameRect`: draws a 1px border inside `rect` with `hbrush`.
    pub fn frame_rect(&mut self, hdc: Hdc, rect: Rect, hbrush: Hbrush) -> bool {
        if rect.is_empty() {
            return true;
        }
        let top = Rect::new(rect.left, rect.top, rect.right, rect.top + 1);
        let bottom = Rect::new(rect.left, rect.bottom - 1, rect.right, rect.bottom);
        let left = Rect::new(rect.left, rect.top, rect.left + 1, rect.bottom);
        let right = Rect::new(rect.right - 1, rect.top, rect.right, rect.bottom);
        self.fill_rect(hdc, top, hbrush)
            && self.fill_rect(hdc, bottom, hbrush)
            && self.fill_rect(hdc, left, hbrush)
            && self.fill_rect(hdc, right, hbrush)
    }

    /// Win32 `Rectangle`: fills interior with selected brush and strokes border with selected pen.
    pub fn rectangle(&mut self, hdc: Hdc, left: i32, top: i32, right: i32, bottom: i32) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let brush_color = self.resolve_brush_color(dc, dc.selected_brush);
        let pen = self.resolve_pen(dc);
        let bmp = dc.selected_bitmap;
        let dp_rect = dc.lp_rect_to_dp(Rect::new(left, top, right, bottom));
        let clip = dc.clip_region.clone();

        if dp_rect.is_empty() {
            return true;
        }

        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };

        if let Some(c) = brush_color {
            surf.fill_solid_clipped(dp_rect, colorref_to_rgba(c), clip.as_ref());
        }

        if pen.style != PS_NULL {
            let pen_rgba = colorref_to_rgba(pen.color);
            let pw = pen.width.max(1);
            let top_r = Rect::new(dp_rect.left, dp_rect.top, dp_rect.right, (dp_rect.top + pw).min(dp_rect.bottom));
            let bot_r = Rect::new(dp_rect.left, (dp_rect.bottom - pw).max(dp_rect.top), dp_rect.right, dp_rect.bottom);
            let left_r = Rect::new(dp_rect.left, dp_rect.top, (dp_rect.left + pw).min(dp_rect.right), dp_rect.bottom);
            let right_r = Rect::new((dp_rect.right - pw).max(dp_rect.left), dp_rect.top, dp_rect.right, dp_rect.bottom);
            surf.fill_solid_clipped(top_r, pen_rgba, clip.as_ref());
            surf.fill_solid_clipped(bot_r, pen_rgba, clip.as_ref());
            surf.fill_solid_clipped(left_r, pen_rgba, clip.as_ref());
            surf.fill_solid_clipped(right_r, pen_rgba, clip.as_ref());
        }
        true
    }

    /// Win32 `RoundRect`: fills and strokes a rounded rectangle using ellipse corner radii.
    pub fn round_rect(
        &mut self,
        hdc: Hdc,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        ellipse_width: i32,
        ellipse_height: i32,
    ) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let brush_color = self.resolve_brush_color(dc, dc.selected_brush);
        let pen = self.resolve_pen(dc);
        let bmp = dc.selected_bitmap;
        let dp_rect = dc.lp_rect_to_dp(Rect::new(left, top, right, bottom));
        let clip = dc.clip_region.clone();

        if dp_rect.is_empty() {
            return true;
        }

        let rx = (ellipse_width.max(0) / 2).min(dp_rect.width() / 2);
        let ry = (ellipse_height.max(0) / 2).min(dp_rect.height() / 2);
        if rx == 0 || ry == 0 {
            return self.rectangle(hdc, left, top, right, bottom);
        }

        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };

        let Some(clamped) = dp_rect.intersect(&surf.bounds()) else {
            return true;
        };
        let rx64 = rx as i64;
        let ry64 = ry as i64;
        let rx2 = rx64 * rx64;
        let ry2 = ry64 * ry64;
        let r2 = rx2 * ry2;

        let inside_round = |x: i32, y: i32| -> bool {
            if x < dp_rect.left || x >= dp_rect.right || y < dp_rect.top || y >= dp_rect.bottom {
                return false;
            }
            let cx = if x < dp_rect.left + rx {
                dp_rect.left + rx
            } else if x >= dp_rect.right - rx {
                dp_rect.right - rx - 1
            } else {
                return true;
            };
            let cy = if y < dp_rect.top + ry {
                dp_rect.top + ry
            } else if y >= dp_rect.bottom - ry {
                dp_rect.bottom - ry - 1
            } else {
                return true;
            };
            let dx = (x - cx) as i64;
            let dy = (y - cy) as i64;
            dx * dx * ry2 + dy * dy * rx2 <= r2
        };

        let fill_rgba = brush_color.map(colorref_to_rgba);
        let pen_rgba = if pen.style != PS_NULL {
            Some(colorref_to_rgba(pen.color))
        } else {
            None
        };

        for y in clamped.top..clamped.bottom {
            for x in clamped.left..clamped.right {
                if let Some(ref rgn) = clip
                    && !rgn.pt_in_region(x, y)
                {
                    continue;
                }
                if !inside_round(x, y) {
                    continue;
                }
                let is_border = !inside_round(x - 1, y)
                    || !inside_round(x + 1, y)
                    || !inside_round(x, y - 1)
                    || !inside_round(x, y + 1);
                if is_border {
                    if let Some(p) = pen_rgba {
                        surf.set_pixel_rgba_raw(x, y, p);
                    } else if let Some(f) = fill_rgba {
                        surf.set_pixel_rgba_raw(x, y, f);
                    }
                } else if let Some(f) = fill_rgba {
                    surf.set_pixel_rgba_raw(x, y, f);
                }
            }
        }
        surf.mark_dirty(clamped);
        true
    }

    /// Win32 `MoveToEx`: sets current pen position and returns the previous logical position.
    pub fn move_to_ex(&mut self, hdc: Hdc, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.current_pos;
        dc.current_pos = Point::new(x, y);
        Some(prev)
    }

    /// Win32 `LineTo`: draws line from `current_pos` to `(x, y)` (excluding endpoint) and updates `current_pos`.
    pub fn line_to(&mut self, hdc: Hdc, x: i32, y: i32) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let start = dc.current_pos;
        let (x0, y0) = dc.lp_to_dp(start.x, start.y);
        let (x1, y1) = dc.lp_to_dp(x, y);
        let pen = self.resolve_pen(dc);
        let bmp = dc.selected_bitmap;
        let clip = dc.clip_region.clone();

        if let Some(dc_mut) = self.dcs.get_mut(&hdc) {
            dc_mut.current_pos = Point::new(x, y);
        }

        if pen.style == PS_NULL {
            return true;
        }
        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };
        draw_bresenham_line(surf, x0, y0, x1, y1, pen, clip.as_ref());
        true
    }

    /// Win32 `Polyline`: connects consecutive points with the selected pen without changing `current_pos`.
    pub fn polyline(&mut self, hdc: Hdc, points: &[Point]) -> bool {
        if points.len() < 2 {
            return false;
        }
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let pen = self.resolve_pen(dc);
        let bmp = dc.selected_bitmap;
        let clip = dc.clip_region.clone();
        let dp_pts: Vec<(i32, i32)> = points.iter().map(|p| dc.lp_to_dp(p.x, p.y)).collect();

        if pen.style == PS_NULL {
            return true;
        }
        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };
        for seg in dp_pts.windows(2) {
            draw_bresenham_line(
                surf,
                seg[0].0,
                seg[0].1,
                seg[1].0,
                seg[1].1,
                pen,
                clip.as_ref(),
            );
        }
        true
    }

    /// Win32 `SetPixel`.
    pub fn set_pixel(&mut self, hdc: Hdc, x: i32, y: i32, color: ColorRef) -> ColorRef {
        let Some(dc) = self.dcs.get(&hdc) else {
            return CLR_INVALID;
        };
        let (dx, dy) = dc.lp_to_dp(x, y);
        if let Some(ref rgn) = dc.clip_region
            && !rgn.pt_in_region(dx, dy)
        {
            return CLR_INVALID;
        }
        let bmp = dc.selected_bitmap;
        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return CLR_INVALID;
        };
        surf.set_colorref(dx, dy, color)
    }

    /// Win32 `GetPixel`.
    pub fn get_pixel(&self, hdc: Hdc, x: i32, y: i32) -> ColorRef {
        let Some(dc) = self.dcs.get(&hdc) else {
            return CLR_INVALID;
        };
        let (dx, dy) = dc.lp_to_dp(x, y);
        let Some(surf) = self.get_bitmap(dc.selected_bitmap) else {
            return CLR_INVALID;
        };
        surf.get_colorref(dx, dy)
    }

    /// Win32 `SetDIBitsToDevice`: copies 24bpp BGR or 32bpp BGRA DIB scanlines into `hdc`.
    #[allow(clippy::too_many_arguments)]
    pub fn set_di_bits_to_device(
        &mut self,
        hdc: Hdc,
        x_dest: i32,
        y_dest: i32,
        width: u32,
        height: u32,
        x_src: i32,
        y_src: i32,
        start_scan: u32,
        scan_lines: u32,
        bits: &[u8],
        bmi: &BitmapInfoHeader,
    ) -> i32 {
        if width == 0 || height == 0 || scan_lines == 0 || bmi.width <= 0 || bmi.height == 0 {
            return 0;
        }
        if bmi.bit_count != 24 && bmi.bit_count != 32 {
            return 0;
        }
        let Some(dc) = self.dcs.get(&hdc) else {
            return 0;
        };
        let bmp = dc.selected_bitmap;
        let (dx0, dy0) = dc.lp_to_dp(x_dest, y_dest);
        let clip = dc.clip_region.clone();

        let bpp = (bmi.bit_count / 8) as usize;
        let src_stride = ((bmi.width as usize * bpp) + 3) & !3;
        let top_down = bmi.height < 0;
        let dib_h = bmi.height.unsigned_abs();

        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return 0;
        };

        let mut lines_copied = 0i32;
        let max_h = height.min(scan_lines);
        for row in 0..max_h {
            let logical_src_y = y_src + row as i32;
            if logical_src_y < 0 || logical_src_y as u32 >= dib_h {
                continue;
            }
            let buf_row = if top_down {
                (logical_src_y as u32).saturating_sub(start_scan) as usize
            } else {
                let bottom_scan = dib_h - 1 - logical_src_y as u32;
                if bottom_scan < start_scan {
                    continue;
                }
                (bottom_scan - start_scan) as usize
            };
            let row_off = buf_row.saturating_mul(src_stride);
            if row_off + src_stride > bits.len() {
                continue;
            }

            let dy = dy0 + row as i32;
            for col in 0..width {
                let sx = x_src + col as i32;
                if sx < 0 || sx >= bmi.width {
                    continue;
                }
                let dx = dx0 + col as i32;
                if let Some(ref rgn) = clip
                    && !rgn.pt_in_region(dx, dy)
                {
                    continue;
                }
                let px_off = row_off + sx as usize * bpp;
                let b = bits[px_off];
                let g = bits[px_off + 1];
                let r = bits[px_off + 2];
                let a = if bpp == 4 { bits[px_off + 3] } else { 255 };
                surf.set_pixel_rgba_raw(dx, dy, [r, g, b, a]);
            }
            lines_copied += 1;
        }

        if lines_copied > 0 {
            surf.mark_dirty(Rect::from_xywh(dx0, dy0, width as i32, max_h as i32));
        }
        lines_copied
    }

    /// Win32 `GetTextMetricsW`: derives metrics from the selected `LOGFONTW`.
    pub fn get_text_metrics_w(&self, hdc: Hdc) -> Option<TextMetricW> {
        let dc = self.dcs.get(&hdc)?;
        let font = self.resolve_font(dc);
        let height = if font.height == 0 {
            16
        } else {
            font.height.abs().max(8)
        };
        let ascent = (height * 4) / 5;
        let descent = height - ascent;
        let ave_w = if font.width > 0 {
            font.width
        } else {
            (height / 2).max(6)
        };
        Some(TextMetricW {
            height,
            ascent,
            descent,
            internal_leading: (height / 8).max(1),
            external_leading: 0,
            ave_char_width: ave_w,
            max_char_width: ave_w + 2,
            weight: font.weight,
            italic: font.italic,
            underlined: font.underline,
            struck_out: font.strike_out,
        })
    }

    /// Win32 `GetTextExtentPoint32W`.
    pub fn get_text_extent_point32_w(&self, hdc: Hdc, text: &str) -> Option<Size> {
        let tm = self.get_text_metrics_w(hdc)?;
        let char_count = text.chars().count() as i32;
        Some(Size::new(char_count.saturating_mul(tm.ave_char_width), tm.height))
    }

    /// Win32 `ExtTextOutW`: supports `ETO_OPAQUE` and `ETO_CLIPPED`, background mode, and clip regions.
    pub fn ext_text_out_w(
        &mut self,
        hdc: Hdc,
        x: i32,
        y: i32,
        options: u32,
        clip_rect: Option<Rect>,
        text: &str,
    ) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return false;
        };
        let Some(tm) = self.get_text_metrics_w(hdc) else {
            return false;
        };
        let bmp = dc.selected_bitmap;
        let (dx0, dy0) = dc.lp_to_dp(x, y);
        let bk_color = dc.bk_color;
        let bk_mode = dc.bk_mode;
        let text_color = dc.text_color;
        let dc_clip = dc.clip_region.clone();
        let dp_rect = clip_rect.map(|r| dc.lp_rect_to_dp(r));

        let eff_clip = match ((options & ETO_CLIPPED) != 0, dp_rect, dc_clip) {
            (true, Some(cr), Some(rgn)) => {
                let cr_rgn = Region::create_rect_rgn(cr.left, cr.top, cr.right, cr.bottom);
                Some(Region::combine_rgn(&rgn, Some(&cr_rgn), RGN_AND).0)
            }
            (true, Some(cr), None) => {
                Some(Region::create_rect_rgn(cr.left, cr.top, cr.right, cr.bottom))
            }
            (_, _, rgn) => rgn,
        };

        let Some(GdiObject::Bitmap(surf)) = self.objects.get_mut(&bmp) else {
            return false;
        };

        if (options & ETO_OPAQUE) != 0
            && let Some(r) = dp_rect
        {
            surf.fill_solid_clipped(r, colorref_to_rgba(bk_color), eff_clip.as_ref());
        }

        let cell_w = tm.ave_char_width.max(6);
        let cell_h = tm.height.max(8);
        let fg = colorref_to_rgba(text_color);
        let bg = colorref_to_rgba(bk_color);

        let mut pen_x = dx0;
        for ch in text.chars() {
            if bk_mode == OPAQUE {
                surf.fill_solid_clipped(
                    Rect::from_xywh(pen_x, dy0, cell_w, cell_h),
                    bg,
                    eff_clip.as_ref(),
                );
            }
            let glyph = builtin_glyph_5x7(ch);
            for gy in 0..7 {
                let row_bits = glyph[gy];
                for gx in 0..5 {
                    if (row_bits & (1 << (4 - gx))) != 0 {
                        let px = pen_x + (gx * cell_w) / 6;
                        let py = dy0 + (gy as i32 * cell_h) / 8;
                        if let Some(ref rgn) = eff_clip
                            && !rgn.pt_in_region(px, py)
                        {
                            continue;
                        }
                        surf.set_pixel_rgba_raw(px, py, fg);
                    }
                }
            }
            surf.mark_dirty(Rect::from_xywh(pen_x, dy0, cell_w, cell_h));
            pen_x = pen_x.saturating_add(cell_w);
        }
        true
    }
}

fn draw_bresenham_line(
    surf: &mut DibSurface,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    pen: PenObject,
    clip: Option<&Region>,
) {
    let mut x = x0;
    let mut y = y0;
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let rgba = colorref_to_rgba(pen.color);
    let mut step = 0u32;

    let min_x = x0.min(x1);
    let max_x = x0.max(x1);
    let min_y = y0.min(y1);
    let max_y = y0.max(y1);

    loop {
        // Win32 GDI LineTo excludes the final endpoint.
        if x == x1 && y == y1 {
            break;
        }
        let draw_this = match pen.style {
            PS_DASH => (step % 8) < 5,
            PS_DOT => (step % 4) < 2,
            _ => true,
        };
        if draw_this && clip.is_none_or(|r| r.pt_in_region(x, y)) {
            surf.set_pixel_rgba_raw(x, y, rgba);
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
        step = step.wrapping_add(1);
    }

    surf.mark_dirty(Rect::new(min_x, min_y, max_x + 1, max_y + 1));
}

/// Minimal 5x7 bitmap glyph fallback for `ExtTextOutW` (zero external font dependencies).
fn builtin_glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0; 7],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
        ':' => [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        'A' | 'a' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' | 'b' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' | 'c' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' | 'd' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' | 'e' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' | 'f' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' | 'g' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' | 'h' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' | 'i' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'L' | 'l' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'O' | 'o' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'R' | 'r' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' | 's' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' | 't' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'W' | 'w' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        _ => [0x1F, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1F],
    }
}

/// Convenience helper for `PatBlt` default copy ROP re-export check.
pub const DEFAULT_PAT_ROP: u32 = PATCOPY;
