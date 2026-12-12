//! `gdi32` Software Graphics Device Interface: HGDIOBJ table (`Pen`, `Brush`,
//! `Bitmap`, `Font`, `Region`, `Palette`), `DeviceContext` state stack,
//! clipping, logical-to-device coordinate mapping, and RGBA32 rasterizer.

use std::collections::HashMap;

use super::{ColorRef, Point, Rect, Size};

// Stock object indices (GetStockObject)
pub const WHITE_BRUSH: u32 = 0;
pub const LTGRAY_BRUSH: u32 = 1;
pub const GRAY_BRUSH: u32 = 2;
pub const DKGRAY_BRUSH: u32 = 3;
pub const BLACK_BRUSH: u32 = 4;
pub const NULL_BRUSH: u32 = 5;
pub const WHITE_PEN: u32 = 6;
pub const BLACK_PEN: u32 = 7;
pub const NULL_PEN: u32 = 8;
pub const OEM_FIXED_FONT: u32 = 10;
pub const ANSI_FIXED_FONT: u32 = 11;
pub const ANSI_VAR_FONT: u32 = 12;
pub const SYSTEM_FONT: u32 = 13;
pub const DEVICE_DEFAULT_FONT: u32 = 14;
pub const DEFAULT_PALETTE: u32 = 15;
pub const SYSTEM_FIXED_FONT: u32 = 16;
pub const DEFAULT_GUI_FONT: u32 = 17;

// Pen styles (PS_*)
pub const PS_SOLID: u32 = 0;
pub const PS_DASH: u32 = 1;
pub const PS_DOT: u32 = 2;
pub const PS_NULL: u32 = 5;

// Brush styles (BS_*)
pub const BS_SOLID: u32 = 0;
pub const BS_NULL: u32 = 1;
pub const BS_HATCHED: u32 = 2;
pub const BS_PATTERN: u32 = 3;

// Background modes
pub const TRANSPARENT: i32 = 1;
pub const OPAQUE: i32 = 2;

// Mapping modes (MM_*)
pub const MM_TEXT: i32 = 1;
pub const MM_LOMETRIC: i32 = 2;
pub const MM_HIMETRIC: i32 = 3;
pub const MM_LOENGLISH: i32 = 4;
pub const MM_HIENGLISH: i32 = 5;
pub const MM_TWIPS: i32 = 6;
pub const MM_ISOTROPIC: i32 = 7;
pub const MM_ANISOTROPIC: i32 = 8;

// Region combine modes (RGN_*)
pub const RGN_AND: i32 = 1;
pub const RGN_OR: i32 = 2;
pub const RGN_XOR: i32 = 3;
pub const RGN_DIFF: i32 = 4;
pub const RGN_COPY: i32 = 5;

// Region complexity return values
pub const RGN_ERROR: i32 = 0;
pub const NULLREGION: i32 = 1;
pub const SIMPLEREGION: i32 = 2;
pub const COMPLEXREGION: i32 = 3;

// Ternary raster operations (ROP3)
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

// AlphaBlend format flags
pub const AC_SRC_OVER: u8 = 0x00;
pub const AC_SRC_ALPHA: u8 = 0x01;

const STOCK_HANDLE_BASE: u32 = 0x8000_0000;

/// GDI Pen object (`HPEN`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pen {
    pub style: u32,
    pub width: i32,
    pub color: ColorRef,
}

/// GDI Brush object (`HBRUSH`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Brush {
    pub style: u32,
    pub color: ColorRef,
    pub hatch: u32,
}

/// GDI RGBA32 Bitmap object (`HBITMAP`).
#[derive(Debug, Clone)]
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub bpp: u16,
    /// Tightly packed RGBA32 pixels (`width * height * 4`).
    pub pixels: Vec<u8>,
}

impl Bitmap {
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        Self {
            width,
            height,
            bpp: 32,
            pixels: vec![0; len],
        }
    }

    pub fn fill_rgba(&mut self, rgba: [u8; 4]) {
        for px in self.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
    }

    #[inline]
    pub fn get_rgba(&self, x: i32, y: i32) -> Option<[u8; 4]> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Some([
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ])
    }

    #[inline]
    pub fn set_rgba(&mut self, x: i32, y: i32, rgba: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        self.pixels[idx..idx + 4].copy_from_slice(&rgba);
    }
}

/// GDI Logical Font object (`HFONT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Font {
    pub face_name: String,
    pub height: i32,
    pub width: i32,
    pub weight: i32,
    pub italic: bool,
    pub underline: bool,
    pub strikeout: bool,
    pub charset: u8,
}

/// GDI Region object (`HRGN`), represented as a list of rectangles.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Region {
    pub rects: Vec<Rect>,
}

impl Region {
    pub fn from_rect(r: Rect) -> Self {
        let nr = r.normalize();
        if nr.is_empty() {
            Self { rects: Vec::new() }
        } else {
            Self { rects: vec![nr] }
        }
    }

    pub fn complexity(&self) -> i32 {
        match self.rects.len() {
            0 => NULLREGION,
            1 => SIMPLEREGION,
            _ => COMPLEXREGION,
        }
    }

    pub fn bounding_box(&self) -> Rect {
        let mut iter = self.rects.iter().copied();
        let Some(first) = iter.next() else {
            return Rect::default();
        };
        iter.fold(first, Rect::union)
    }

    pub fn contains_point(&self, pt: Point) -> bool {
        self.rects.iter().any(|r| r.contains_point(pt))
    }

    pub fn combine(&self, other: &Region, mode: i32) -> Region {
        match mode {
            RGN_COPY => self.clone(),
            RGN_AND => {
                let mut out = Vec::new();
                for &a in &self.rects {
                    for &b in &other.rects {
                        if let Some(inter) = a.intersect(b) {
                            out.push(inter);
                        }
                    }
                }
                Region { rects: out }
            }
            RGN_OR => {
                let mut out = self.rects.clone();
                out.extend(other.rects.iter().copied());
                Region { rects: out }
            }
            RGN_DIFF => {
                let mut current = self.rects.clone();
                for &cut in &other.rects {
                    let mut next = Vec::new();
                    for r in current {
                        subtract_rect(r, cut, &mut next);
                    }
                    current = next;
                }
                Region { rects: current }
            }
            RGN_XOR => {
                let a_minus_b = self.combine(other, RGN_DIFF);
                let b_minus_a = other.combine(self, RGN_DIFF);
                a_minus_b.combine(&b_minus_a, RGN_OR)
            }
            _ => self.clone(),
        }
    }
}

fn subtract_rect(r: Rect, cut: Rect, out: &mut Vec<Rect>) {
    let Some(inter) = r.intersect(cut) else {
        out.push(r);
        return;
    };
    if inter.top > r.top {
        out.push(Rect::new(r.left, r.top, r.right, inter.top));
    }
    if inter.bottom < r.bottom {
        out.push(Rect::new(r.left, inter.bottom, r.right, r.bottom));
    }
    if inter.left > r.left {
        out.push(Rect::new(r.left, inter.top, inter.left, inter.bottom));
    }
    if inter.right < r.right {
        out.push(Rect::new(inter.right, inter.top, r.right, inter.bottom));
    }
}

/// GDI Palette object (`HPALETTE`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Palette {
    pub entries: Vec<ColorRef>,
}

/// Any object stored in the GDI handle table (`HGDIOBJ`).
#[derive(Debug, Clone)]
pub enum GdiObject {
    Pen(Pen),
    Brush(Brush),
    Bitmap(Bitmap),
    Font(Font),
    Region(Region),
    Palette(Palette),
}

/// Saved snapshot of a [`DeviceContext`]'s mutable graphics state.
#[derive(Debug, Clone)]
pub struct DcState {
    pub selected_pen: u32,
    pub selected_brush: u32,
    pub selected_bitmap: u32,
    pub selected_font: u32,
    pub selected_palette: u32,
    pub text_color: ColorRef,
    pub bk_color: ColorRef,
    pub bk_mode: i32,
    pub current_pos: Point,
    pub clip_region: Option<Region>,
    pub map_mode: i32,
    pub window_org: Point,
    pub window_ext: Size,
    pub viewport_org: Point,
    pub viewport_ext: Size,
}

/// GDI Device Context (`HDC`).
#[derive(Debug, Clone)]
pub struct DeviceContext {
    pub hdc: u32,
    pub hwnd: u32,
    pub state: DcState,
    pub saved_stack: Vec<DcState>,
}

impl DeviceContext {
    /// Convert a logical point to device coordinates using the DC's mapping transform.
    pub fn lp_to_dp(&self, pt: Point) -> Point {
        if self.state.map_mode == MM_TEXT {
            return Point::new(
                pt.x - self.state.window_org.x + self.state.viewport_org.x,
                pt.y - self.state.window_org.y + self.state.viewport_org.y,
            );
        }
        let wex = self.state.window_ext.cx.max(1) as i64;
        let wey = self.state.window_ext.cy.max(1) as i64;
        let vex = self.state.viewport_ext.cx as i64;
        let vey = self.state.viewport_ext.cy as i64;
        let dx = ((pt.x - self.state.window_org.x) as i64 * vex) / wex + self.state.viewport_org.x as i64;
        let dy = ((pt.y - self.state.window_org.y) as i64 * vey) / wey + self.state.viewport_org.y as i64;
        Point::new(dx as i32, dy as i32)
    }

    /// Convert a device point back to logical coordinates.
    pub fn dp_to_lp(&self, pt: Point) -> Point {
        if self.state.map_mode == MM_TEXT {
            return Point::new(
                pt.x - self.state.viewport_org.x + self.state.window_org.x,
                pt.y - self.state.viewport_org.y + self.state.window_org.y,
            );
        }
        let wex = self.state.window_ext.cx as i64;
        let wey = self.state.window_ext.cy as i64;
        let vex = if self.state.viewport_ext.cx == 0 { 1 } else { self.state.viewport_ext.cx as i64 };
        let vey = if self.state.viewport_ext.cy == 0 { 1 } else { self.state.viewport_ext.cy as i64 };
        let lx = ((pt.x - self.state.viewport_org.x) as i64 * wex) / vex + self.state.window_org.x as i64;
        let ly = ((pt.y - self.state.viewport_org.y) as i64 * wey) / vey + self.state.window_org.y as i64;
        Point::new(lx as i32, ly as i32)
    }

    pub fn lp_rect_to_dp(&self, r: Rect) -> Rect {
        let tl = self.lp_to_dp(Point::new(r.left, r.top));
        let br = self.lp_to_dp(Point::new(r.right, r.bottom));
        Rect::new(tl.x, tl.y, br.x, br.y).normalize()
    }
}

/// Complete Win32 `gdi32` Subsystem.
pub struct GdiSubsystem {
    next_obj: u32,
    next_hdc: u32,
    objects: HashMap<u32, GdiObject>,
    dcs: HashMap<u32, DeviceContext>,
}

impl Default for GdiSubsystem {
    fn default() -> Self {
        Self::new()
    }
}

impl GdiSubsystem {
    pub fn new() -> Self {
        let mut gdi = Self {
            next_obj: 0x0010_0000,
            next_hdc: 0x0020_0000,
            objects: HashMap::new(),
            dcs: HashMap::new(),
        };
        gdi.init_stock_objects();
        gdi
    }

    fn init_stock_objects(&mut self) {
        let insert_stock = |objs: &mut HashMap<u32, GdiObject>, idx: u32, obj: GdiObject| {
            objs.insert(STOCK_HANDLE_BASE | idx, obj);
        };
        insert_stock(&mut self.objects, WHITE_BRUSH, GdiObject::Brush(Brush { style: BS_SOLID, color: ColorRef::WHITE, hatch: 0 }));
        insert_stock(&mut self.objects, LTGRAY_BRUSH, GdiObject::Brush(Brush { style: BS_SOLID, color: ColorRef::rgb(192, 192, 192), hatch: 0 }));
        insert_stock(&mut self.objects, GRAY_BRUSH, GdiObject::Brush(Brush { style: BS_SOLID, color: ColorRef::rgb(128, 128, 128), hatch: 0 }));
        insert_stock(&mut self.objects, DKGRAY_BRUSH, GdiObject::Brush(Brush { style: BS_SOLID, color: ColorRef::rgb(64, 64, 64), hatch: 0 }));
        insert_stock(&mut self.objects, BLACK_BRUSH, GdiObject::Brush(Brush { style: BS_SOLID, color: ColorRef::BLACK, hatch: 0 }));
        insert_stock(&mut self.objects, NULL_BRUSH, GdiObject::Brush(Brush { style: BS_NULL, color: ColorRef::BLACK, hatch: 0 }));
        insert_stock(&mut self.objects, WHITE_PEN, GdiObject::Pen(Pen { style: PS_SOLID, width: 1, color: ColorRef::WHITE }));
        insert_stock(&mut self.objects, BLACK_PEN, GdiObject::Pen(Pen { style: PS_SOLID, width: 1, color: ColorRef::BLACK }));
        insert_stock(&mut self.objects, NULL_PEN, GdiObject::Pen(Pen { style: PS_NULL, width: 0, color: ColorRef::BLACK }));
        insert_stock(
            &mut self.objects,
            SYSTEM_FONT,
            GdiObject::Font(Font {
                face_name: "System".into(),
                height: 16,
                width: 0,
                weight: 700,
                italic: false,
                underline: false,
                strikeout: false,
                charset: 0,
            }),
        );
        insert_stock(
            &mut self.objects,
            DEFAULT_GUI_FONT,
            GdiObject::Font(Font {
                face_name: "Tahoma".into(),
                height: 11,
                width: 0,
                weight: 400,
                italic: false,
                underline: false,
                strikeout: false,
                charset: 0,
            }),
        );
        insert_stock(
            &mut self.objects,
            DEFAULT_PALETTE,
            GdiObject::Palette(Palette {
                entries: vec![ColorRef::BLACK, ColorRef::WHITE],
            }),
        );
    }

    pub fn get_stock_object(&self, index: u32) -> Option<u32> {
        let handle = STOCK_HANDLE_BASE | index;
        self.objects.contains_key(&handle).then_some(handle)
    }

    fn alloc_object(&mut self, obj: GdiObject) -> u32 {
        let h = self.next_obj;
        self.next_obj = self.next_obj.wrapping_add(4);
        self.objects.insert(h, obj);
        h
    }

    pub fn create_pen(&mut self, style: u32, width: i32, color: ColorRef) -> u32 {
        self.alloc_object(GdiObject::Pen(Pen {
            style,
            width: width.max(1),
            color,
        }))
    }

    pub fn create_solid_brush(&mut self, color: ColorRef) -> u32 {
        self.alloc_object(GdiObject::Brush(Brush {
            style: BS_SOLID,
            color,
            hatch: 0,
        }))
    }

    pub fn create_hatch_brush(&mut self, hatch: u32, color: ColorRef) -> u32 {
        self.alloc_object(GdiObject::Brush(Brush {
            style: BS_HATCHED,
            color,
            hatch,
        }))
    }

    pub fn create_bitmap(&mut self, width: u32, height: u32) -> u32 {
        self.alloc_object(GdiObject::Bitmap(Bitmap::new(width.max(1), height.max(1))))
    }

    pub fn create_font(&mut self, font: Font) -> u32 {
        self.alloc_object(GdiObject::Font(font))
    }

    pub fn create_rect_rgn(&mut self, left: i32, top: i32, right: i32, bottom: i32) -> u32 {
        self.alloc_object(GdiObject::Region(Region::from_rect(Rect::new(
            left, top, right, bottom,
        ))))
    }

    pub fn create_palette(&mut self, entries: Vec<ColorRef>) -> u32 {
        self.alloc_object(GdiObject::Palette(Palette { entries }))
    }

    pub fn combine_rgn(&mut self, dst: u32, src1: u32, src2: u32, mode: i32) -> i32 {
        let r1 = match self.objects.get(&src1) {
            Some(GdiObject::Region(r)) => r.clone(),
            _ => return RGN_ERROR,
        };
        let r2 = if mode == RGN_COPY {
            Region::default()
        } else {
            match self.objects.get(&src2) {
                Some(GdiObject::Region(r)) => r.clone(),
                _ => return RGN_ERROR,
            }
        };
        let combined = r1.combine(&r2, mode);
        let complexity = combined.complexity();
        if let Some(GdiObject::Region(slot)) = self.objects.get_mut(&dst) {
            *slot = combined;
            complexity
        } else {
            RGN_ERROR
        }
    }

    pub fn get_object(&self, handle: u32) -> Option<&GdiObject> {
        self.objects.get(&handle)
    }

    pub fn get_bitmap(&self, hbitmap: u32) -> Option<&Bitmap> {
        match self.objects.get(&hbitmap) {
            Some(GdiObject::Bitmap(b)) => Some(b),
            _ => None,
        }
    }

    pub fn get_bitmap_mut(&mut self, hbitmap: u32) -> Option<&mut Bitmap> {
        match self.objects.get_mut(&hbitmap) {
            Some(GdiObject::Bitmap(b)) => Some(b),
            _ => None,
        }
    }

    pub fn delete_object(&mut self, handle: u32) -> bool {
        if (handle & STOCK_HANDLE_BASE) != 0 {
            return true; // Stock objects cannot be deleted, Win32 returns TRUE.
        }
        self.objects.remove(&handle).is_some()
    }

    // -----------------------------------------------------------------------
    // Device Context management & state stack
    // -----------------------------------------------------------------------

    pub fn create_compatible_dc(&mut self, hwnd: u32) -> u32 {
        let default_bmp = self.create_bitmap(1, 1);
        let hdc = self.next_hdc;
        self.next_hdc = self.next_hdc.wrapping_add(4);
        let state = DcState {
            selected_pen: STOCK_HANDLE_BASE | BLACK_PEN,
            selected_brush: STOCK_HANDLE_BASE | WHITE_BRUSH,
            selected_bitmap: default_bmp,
            selected_font: STOCK_HANDLE_BASE | SYSTEM_FONT,
            selected_palette: STOCK_HANDLE_BASE | DEFAULT_PALETTE,
            text_color: ColorRef::BLACK,
            bk_color: ColorRef::WHITE,
            bk_mode: OPAQUE,
            current_pos: Point::new(0, 0),
            clip_region: None,
            map_mode: MM_TEXT,
            window_org: Point::new(0, 0),
            window_ext: Size::new(1, 1),
            viewport_org: Point::new(0, 0),
            viewport_ext: Size::new(1, 1),
        };
        self.dcs.insert(
            hdc,
            DeviceContext {
                hdc,
                hwnd,
                state,
                saved_stack: Vec::new(),
            },
        );
        hdc
    }

    pub fn delete_dc(&mut self, hdc: u32) -> bool {
        self.dcs.remove(&hdc).is_some()
    }

    pub fn get_dc(&self, hdc: u32) -> Option<&DeviceContext> {
        self.dcs.get(&hdc)
    }

    pub fn get_dc_mut(&mut self, hdc: u32) -> Option<&mut DeviceContext> {
        self.dcs.get_mut(&hdc)
    }

    pub fn save_dc(&mut self, hdc: u32) -> i32 {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return 0;
        };
        dc.saved_stack.push(dc.state.clone());
        dc.saved_stack.len() as i32
    }

    pub fn restore_dc(&mut self, hdc: u32, saved_index: i32) -> bool {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return false;
        };
        if dc.saved_stack.is_empty() || saved_index == 0 {
            return false;
        }
        let target_idx = if saved_index < 0 {
            let back = (-saved_index) as usize;
            if back > dc.saved_stack.len() {
                return false;
            }
            dc.saved_stack.len() - back
        } else {
            let idx = (saved_index - 1) as usize;
            if idx >= dc.saved_stack.len() {
                return false;
            }
            idx
        };
        dc.state = dc.saved_stack[target_idx].clone();
        dc.saved_stack.truncate(target_idx);
        true
    }

    pub fn select_object(&mut self, hdc: u32, handle: u32) -> Option<u32> {
        let obj = self.objects.get(&handle)?;
        let dc = self.dcs.get_mut(&hdc)?;
        match obj {
            GdiObject::Pen(_) => {
                let prev = dc.state.selected_pen;
                dc.state.selected_pen = handle;
                Some(prev)
            }
            GdiObject::Brush(_) => {
                let prev = dc.state.selected_brush;
                dc.state.selected_brush = handle;
                Some(prev)
            }
            GdiObject::Bitmap(_) => {
                let prev = dc.state.selected_bitmap;
                dc.state.selected_bitmap = handle;
                Some(prev)
            }
            GdiObject::Font(_) => {
                let prev = dc.state.selected_font;
                dc.state.selected_font = handle;
                Some(prev)
            }
            GdiObject::Palette(_) => {
                let prev = dc.state.selected_palette;
                dc.state.selected_palette = handle;
                Some(prev)
            }
            GdiObject::Region(rgn) => {
                let c = rgn.complexity() as u32;
                dc.state.clip_region = Some(rgn.clone());
                Some(c)
            }
        }
    }

    pub fn select_clip_rgn(&mut self, hdc: u32, hrgn: Option<u32>) -> i32 {
        let rgn = match hrgn {
            None => None,
            Some(h) => match self.objects.get(&h) {
                Some(GdiObject::Region(r)) => Some(r.clone()),
                _ => return RGN_ERROR,
            },
        };
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return RGN_ERROR;
        };
        let c = rgn.as_ref().map_or(SIMPLEREGION, Region::complexity);
        dc.state.clip_region = rgn;
        c
    }

    pub fn intersect_clip_rect(&mut self, hdc: u32, rect: Rect) -> i32 {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return RGN_ERROR;
        };
        let dp_rect = dc.lp_rect_to_dp(rect);
        let incoming = Region::from_rect(dp_rect);
        let merged = match &dc.state.clip_region {
            Some(existing) => existing.combine(&incoming, RGN_AND),
            None => incoming,
        };
        let c = merged.complexity();
        dc.state.clip_region = Some(merged);
        c
    }

    pub fn exclude_clip_rect(&mut self, hdc: u32, rect: Rect) -> i32 {
        let Some((dp_rect, surf_rect)) = self.dc_surface_bounds(hdc).map(|b| {
            let dc = &self.dcs[&hdc];
            (dc.lp_rect_to_dp(rect), b)
        }) else {
            return RGN_ERROR;
        };
        let dc = self.dcs.get_mut(&hdc).unwrap();
        let base = dc
            .state
            .clip_region
            .clone()
            .unwrap_or_else(|| Region::from_rect(surf_rect));
        let cut = Region::from_rect(dp_rect);
        let merged = base.combine(&cut, RGN_DIFF);
        let c = merged.complexity();
        dc.state.clip_region = Some(merged);
        c
    }

    pub fn get_clip_box(&self, hdc: u32) -> Option<Rect> {
        let surf = self.dc_surface_bounds(hdc)?;
        let dc = self.dcs.get(&hdc)?;
        match &dc.state.clip_region {
            Some(rgn) => rgn.bounding_box().intersect(surf).or(Some(Rect::default())),
            None => Some(surf),
        }
    }

    pub fn set_map_mode(&mut self, hdc: u32, mode: i32) -> i32 {
        let Some(dc) = self.dcs.get_mut(&hdc) else {
            return 0;
        };
        let prev = dc.state.map_mode;
        dc.state.map_mode = mode;
        prev
    }

    pub fn set_window_org(&mut self, hdc: u32, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.window_org;
        dc.state.window_org = Point::new(x, y);
        Some(prev)
    }

    pub fn set_viewport_org(&mut self, hdc: u32, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.viewport_org;
        dc.state.viewport_org = Point::new(x, y);
        Some(prev)
    }

    pub fn set_window_ext(&mut self, hdc: u32, cx: i32, cy: i32) -> Option<Size> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.window_ext;
        dc.state.window_ext = Size::new(cx, cy);
        Some(prev)
    }

    pub fn set_viewport_ext(&mut self, hdc: u32, cx: i32, cy: i32) -> Option<Size> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.viewport_ext;
        dc.state.viewport_ext = Size::new(cx, cy);
        Some(prev)
    }

    fn dc_surface_bounds(&self, hdc: u32) -> Option<Rect> {
        let dc = self.dcs.get(&hdc)?;
        let bmp = self.get_bitmap(dc.state.selected_bitmap)?;
        Some(Rect::from_xywh(0, 0, bmp.width as i32, bmp.height as i32))
    }

    fn is_clipped_out(&self, hdc: u32, dx: i32, dy: i32) -> bool {
        let Some(dc) = self.dcs.get(&hdc) else {
            return true;
        };
        match &dc.state.clip_region {
            Some(rgn) => !rgn.contains_point(Point::new(dx, dy)),
            None => false,
        }
    }

    // -----------------------------------------------------------------------
    // Software pixel rasterizer
    // -----------------------------------------------------------------------

    pub fn set_pixel(&mut self, hdc: u32, x: i32, y: i32, color: ColorRef) -> ColorRef {
        let Some((hbitmap, dp)) = self
            .dcs
            .get(&hdc)
            .map(|dc| (dc.state.selected_bitmap, dc.lp_to_dp(Point::new(x, y))))
        else {
            return ColorRef::INVALID;
        };
        if self.is_clipped_out(hdc, dp.x, dp.y) {
            return ColorRef::INVALID;
        }
        if let Some(bmp) = self.get_bitmap_mut(hbitmap) {
            bmp.set_rgba(dp.x, dp.y, color.to_rgba(255));
            color
        } else {
            ColorRef::INVALID
        }
    }

    pub fn get_pixel(&self, hdc: u32, x: i32, y: i32) -> ColorRef {
        let Some(dc) = self.dcs.get(&hdc) else {
            return ColorRef::INVALID;
        };
        let dp = dc.lp_to_dp(Point::new(x, y));
        let Some(bmp) = self.get_bitmap(dc.state.selected_bitmap) else {
            return ColorRef::INVALID;
        };
        match bmp.get_rgba(dp.x, dp.y) {
            Some([r, g, b, _]) => ColorRef::rgb(r, g, b),
            None => ColorRef::INVALID,
        }
    }

    pub fn fill_rect(&mut self, hdc: u32, rect: Rect, hbrush: u32) -> bool {
        let brush = match self.objects.get(&hbrush) {
            Some(GdiObject::Brush(b)) => b.clone(),
            _ => return false,
        };
        if brush.style == BS_NULL {
            return true;
        }
        let Some((hbitmap, dp_rect, clip)) = self.dcs.get(&hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.lp_rect_to_dp(rect),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        let Some(bmp) = self.get_bitmap_mut(hbitmap) else {
            return false;
        };
        let rgba = brush.color.to_rgba(255);
        fill_bitmap_rect_clipped(bmp, dp_rect, clip.as_ref(), rgba);
        true
    }

    pub fn move_to(&mut self, hdc: u32, x: i32, y: i32) -> Option<Point> {
        let dc = self.dcs.get_mut(&hdc)?;
        let prev = dc.state.current_pos;
        dc.state.current_pos = Point::new(x, y);
        Some(prev)
    }

    pub fn line_to(&mut self, hdc: u32, x: i32, y: i32) -> bool {
        let Some(start) = self.dcs.get(&hdc).map(|dc| dc.state.current_pos) else {
            return false;
        };
        let ok = self.line(hdc, start.x, start.y, x, y);
        if let Some(dc) = self.dcs.get_mut(&hdc) {
            dc.state.current_pos = Point::new(x, y);
        }
        ok
    }

    pub fn line(&mut self, hdc: u32, x0: i32, y0: i32, x1: i32, y1: i32) -> bool {
        let Some((hbitmap, pen_handle, p0, p1, clip)) = self.dcs.get(&hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.state.selected_pen,
                dc.lp_to_dp(Point::new(x0, y0)),
                dc.lp_to_dp(Point::new(x1, y1)),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        let pen = match self.objects.get(&pen_handle) {
            Some(GdiObject::Pen(p)) => p.clone(),
            _ => return false,
        };
        if pen.style == PS_NULL {
            return true;
        }
        let Some(bmp) = self.get_bitmap_mut(hbitmap) else {
            return false;
        };
        draw_line_bresenham(bmp, p0, p1, &pen, clip.as_ref());
        true
    }

    pub fn rectangle(&mut self, hdc: u32, left: i32, top: i32, right: i32, bottom: i32) -> bool {
        let Some((hbrush, hpen, dp_rect, hbitmap, clip)) = self.dcs.get(&hdc).map(|dc| {
            (
                dc.state.selected_brush,
                dc.state.selected_pen,
                dc.lp_rect_to_dp(Rect::new(left, top, right, bottom)),
                dc.state.selected_bitmap,
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        if dp_rect.is_empty() {
            return true;
        }
        let _ = self.fill_rect(hdc, Rect::new(left, top, right, bottom), hbrush);

        let pen = match self.objects.get(&hpen) {
            Some(GdiObject::Pen(p)) => p.clone(),
            _ => return false,
        };
        if pen.style == PS_NULL {
            return true;
        }
        let Some(bmp) = self.get_bitmap_mut(hbitmap) else {
            return false;
        };
        let r = dp_rect.right - 1;
        let b = dp_rect.bottom - 1;
        draw_line_bresenham(bmp, Point::new(dp_rect.left, dp_rect.top), Point::new(r, dp_rect.top), &pen, clip.as_ref());
        draw_line_bresenham(bmp, Point::new(r, dp_rect.top), Point::new(r, b), &pen, clip.as_ref());
        draw_line_bresenham(bmp, Point::new(r, b), Point::new(dp_rect.left, b), &pen, clip.as_ref());
        draw_line_bresenham(bmp, Point::new(dp_rect.left, b), Point::new(dp_rect.left, dp_rect.top), &pen, clip.as_ref());
        true
    }

    pub fn ellipse(&mut self, hdc: u32, left: i32, top: i32, right: i32, bottom: i32) -> bool {
        let Some((hbitmap, hbrush, hpen, dp_rect, clip)) = self.dcs.get(&hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.state.selected_brush,
                dc.state.selected_pen,
                dc.lp_rect_to_dp(Rect::new(left, top, right, bottom)),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        if dp_rect.is_empty() {
            return true;
        }
        let brush = match self.objects.get(&hbrush) {
            Some(GdiObject::Brush(b)) => b.clone(),
            _ => return false,
        };
        let pen = match self.objects.get(&hpen) {
            Some(GdiObject::Pen(p)) => p.clone(),
            _ => return false,
        };
        let Some(bmp) = self.get_bitmap_mut(hbitmap) else {
            return false;
        };

        let cx = (dp_rect.left as f64 + dp_rect.right as f64 - 1.0) * 0.5;
        let cy = (dp_rect.top as f64 + dp_rect.bottom as f64 - 1.0) * 0.5;
        let rx = ((dp_rect.width() as f64) * 0.5).max(0.5);
        let ry = ((dp_rect.height() as f64) * 0.5).max(0.5);
        let fill_rgba = brush.color.to_rgba(255);
        let pen_rgba = pen.color.to_rgba(255);

        let inner_rx = (rx - pen.width as f64).max(0.0);
        let inner_ry = (ry - pen.width as f64).max(0.0);

        for y in dp_rect.top..dp_rect.bottom {
            for x in dp_rect.left..dp_rect.right {
                if let Some(ref rgn) = clip {
                    if !rgn.contains_point(Point::new(x, y)) {
                        continue;
                    }
                }
                let nx = (x as f64 - cx) / rx;
                let ny = (y as f64 - cy) / ry;
                let dist = nx * nx + ny * ny;
                if dist <= 1.0 {
                    let on_border = if pen.style == PS_NULL {
                        false
                    } else if inner_rx <= 0.0 || inner_ry <= 0.0 {
                        true
                    } else {
                        let inx = (x as f64 - cx) / inner_rx;
                        let iny = (y as f64 - cy) / inner_ry;
                        inx * inx + iny * iny > 1.0
                    };
                    if on_border {
                        bmp.set_rgba(x, y, pen_rgba);
                    } else if brush.style != BS_NULL {
                        bmp.set_rgba(x, y, fill_rgba);
                    }
                }
            }
        }
        true
    }

    pub fn pat_blt(&mut self, hdc: u32, x: i32, y: i32, w: i32, h: i32, rop: u32) -> bool {
        self.bit_blt(hdc, x, y, w, h, hdc, 0, 0, rop)
    }

    /// Ternary ROP3 `BitBlt` (`SRCCOPY`, `PATCOPY`, `SRCINVERT`, `DSTINVERT`,
    /// `BLACKNESS`, `WHITENESS`, and all 256 ternary raster codes).
    #[allow(clippy::too_many_arguments)]
    pub fn bit_blt(
        &mut self,
        dst_hdc: u32,
        dx: i32,
        dy: i32,
        w: i32,
        h: i32,
        src_hdc: u32,
        sx: i32,
        sy: i32,
        rop: u32,
    ) -> bool {
        if w <= 0 || h <= 0 {
            return true;
        }
        let Some((dst_bmp_h, brush_h, dst_origin, clip)) = self.dcs.get(&dst_hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.state.selected_brush,
                dc.lp_to_dp(Point::new(dx, dy)),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };

        let pat_rgba = match self.objects.get(&brush_h) {
            Some(GdiObject::Brush(b)) => b.color.to_rgba(255),
            _ => [255, 255, 255, 255],
        };

        let dst_rect = Rect::from_xywh(dst_origin.x, dst_origin.y, w, h);

        // Fast row-slice paths for solid fill ROPs (BLACKNESS, WHITENESS, PATCOPY).
        match rop {
            BLACKNESS => {
                let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
                    return false;
                };
                fill_bitmap_rect_clipped(dst_bmp, dst_rect, clip.as_ref(), [0, 0, 0, 255]);
                return true;
            }
            WHITENESS => {
                let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
                    return false;
                };
                fill_bitmap_rect_clipped(dst_bmp, dst_rect, clip.as_ref(), [255, 255, 255, 255]);
                return true;
            }
            PATCOPY => {
                let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
                    return false;
                };
                fill_bitmap_rect_clipped(
                    dst_bmp,
                    dst_rect,
                    clip.as_ref(),
                    [pat_rgba[0], pat_rgba[1], pat_rgba[2], 255],
                );
                return true;
            }
            SRCCOPY => {
                let Some((src_bmp_h, src_origin)) = self
                    .dcs
                    .get(&src_hdc)
                    .map(|dc| (dc.state.selected_bitmap, dc.lp_to_dp(Point::new(sx, sy))))
                else {
                    return false;
                };
                if dst_bmp_h != src_bmp_h {
                    // Temporarily take dst bitmap out of the handle map so we can
                    // borrow src immutably and blit row-by-row with zero cloning.
                    let Some(GdiObject::Bitmap(mut dst_bmp)) = self.objects.remove(&dst_bmp_h)
                    else {
                        return false;
                    };
                    let ok = if let Some(GdiObject::Bitmap(src_bmp)) = self.objects.get(&src_bmp_h)
                    {
                        copy_bitmap_rect_clipped(
                            &mut dst_bmp,
                            dst_rect,
                            src_bmp,
                            dst_origin,
                            src_origin,
                            clip.as_ref(),
                        );
                        true
                    } else {
                        false
                    };
                    self.objects.insert(dst_bmp_h, GdiObject::Bitmap(dst_bmp));
                    return ok;
                }
                // Same-bitmap SRCCOPY fast path using copy_within when unclipped or single clip rect.
                let simple_clip = match &clip {
                    None => Some(None),
                    Some(rgn) if rgn.rects.is_empty() => return true,
                    Some(rgn) if rgn.rects.len() == 1 => Some(Some(rgn.rects[0])),
                    _ => None,
                };
                if let Some(opt_clip) = simple_clip {
                    let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
                        return false;
                    };
                    let bounds = Rect::from_xywh(0, 0, dst_bmp.width as i32, dst_bmp.height as i32);
                    let vis = match opt_clip {
                        Some(cr) => dst_rect.intersect(bounds).and_then(|r| r.intersect(cr)),
                        None => dst_rect.intersect(bounds),
                    };
                    if let Some(vis) = vis {
                        copy_bitmap_self_unclipped(dst_bmp, vis, dst_origin, src_origin);
                    }
                    return true;
                }
            }
            _ => {}
        }

        let rop_code = ((rop >> 16) & 0xFF) as u8;
        let uses_src = rop3_uses_src(rop_code);

        let src_snapshot = if uses_src {
            let Some((src_bmp_h, src_origin)) = self
                .dcs
                .get(&src_hdc)
                .map(|dc| (dc.state.selected_bitmap, dc.lp_to_dp(Point::new(sx, sy))))
            else {
                return false;
            };
            let Some(sb) = self.get_bitmap(src_bmp_h) else {
                return false;
            };
            Some((sb.clone(), src_origin))
        } else {
            None
        };

        let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
            return false;
        };

        for row in 0..h {
            let py = dst_origin.y + row;
            if py < 0 || py >= dst_bmp.height as i32 {
                continue;
            }
            for col in 0..w {
                let px = dst_origin.x + col;
                if px < 0 || px >= dst_bmp.width as i32 {
                    continue;
                }
                if let Some(ref rgn) = clip {
                    if !rgn.contains_point(Point::new(px, py)) {
                        continue;
                    }
                }
                let d = dst_bmp.get_rgba(px, py).unwrap_or([0, 0, 0, 255]);
                let s = if let Some((ref sb, src_origin)) = src_snapshot {
                    sb.get_rgba(src_origin.x + col, src_origin.y + row)
                        .unwrap_or([0, 0, 0, 255])
                } else {
                    [0, 0, 0, 255]
                };
                let out = [
                    eval_rop3_channel(rop_code, pat_rgba[0], s[0], d[0]),
                    eval_rop3_channel(rop_code, pat_rgba[1], s[1], d[1]),
                    eval_rop3_channel(rop_code, pat_rgba[2], s[2], d[2]),
                    if rop == SRCCOPY { s[3] } else { 255 },
                ];
                dst_bmp.set_rgba(px, py, out);
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn stretch_blt(
        &mut self,
        dst_hdc: u32,
        dx: i32,
        dy: i32,
        dw: i32,
        dh: i32,
        src_hdc: u32,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        rop: u32,
    ) -> bool {
        if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
            return true;
        }
        let Some((dst_bmp_h, brush_h, dst_origin, clip)) = self.dcs.get(&dst_hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.state.selected_brush,
                dc.lp_to_dp(Point::new(dx, dy)),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        let Some((src_bmp_h, src_origin)) = self
            .dcs
            .get(&src_hdc)
            .map(|dc| (dc.state.selected_bitmap, dc.lp_to_dp(Point::new(sx, sy))))
        else {
            return false;
        };
        let Some(src_bmp) = self.get_bitmap(src_bmp_h).cloned() else {
            return false;
        };
        let pat_rgba = match self.objects.get(&brush_h) {
            Some(GdiObject::Brush(b)) => b.color.to_rgba(255),
            _ => [255, 255, 255, 255],
        };
        let rop_code = ((rop >> 16) & 0xFF) as u8;
        let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
            return false;
        };

        for row in 0..dh {
            let py = dst_origin.y + row;
            if py < 0 || py >= dst_bmp.height as i32 {
                continue;
            }
            let src_y = src_origin.y + ((row as i64 * sh as i64) / dh as i64) as i32;
            for col in 0..dw {
                let px = dst_origin.x + col;
                if px < 0 || px >= dst_bmp.width as i32 {
                    continue;
                }
                if let Some(ref rgn) = clip {
                    if !rgn.contains_point(Point::new(px, py)) {
                        continue;
                    }
                }
                let src_x = src_origin.x + ((col as i64 * sw as i64) / dw as i64) as i32;
                let s = src_bmp.get_rgba(src_x, src_y).unwrap_or([0, 0, 0, 255]);
                let d = dst_bmp.get_rgba(px, py).unwrap_or([0, 0, 0, 255]);
                let out = [
                    eval_rop3_channel(rop_code, pat_rgba[0], s[0], d[0]),
                    eval_rop3_channel(rop_code, pat_rgba[1], s[1], d[1]),
                    eval_rop3_channel(rop_code, pat_rgba[2], s[2], d[2]),
                    if rop == SRCCOPY { s[3] } else { 255 },
                ];
                dst_bmp.set_rgba(px, py, out);
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn alpha_blend(
        &mut self,
        dst_hdc: u32,
        dx: i32,
        dy: i32,
        dw: i32,
        dh: i32,
        src_hdc: u32,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        source_constant_alpha: u8,
        alpha_format: u8,
    ) -> bool {
        if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
            return true;
        }
        let Some((dst_bmp_h, dst_origin, clip)) = self.dcs.get(&dst_hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.lp_to_dp(Point::new(dx, dy)),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        let Some((src_bmp_h, src_origin)) = self
            .dcs
            .get(&src_hdc)
            .map(|dc| (dc.state.selected_bitmap, dc.lp_to_dp(Point::new(sx, sy))))
        else {
            return false;
        };
        let Some(src_bmp) = self.get_bitmap(src_bmp_h).cloned() else {
            return false;
        };
        let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
            return false;
        };

        let use_src_alpha = (alpha_format & AC_SRC_ALPHA) != 0;
        let sca = source_constant_alpha as u32;

        for row in 0..dh {
            let py = dst_origin.y + row;
            if py < 0 || py >= dst_bmp.height as i32 {
                continue;
            }
            let src_y = src_origin.y + ((row as i64 * sh as i64) / dh as i64) as i32;
            for col in 0..dw {
                let px = dst_origin.x + col;
                if px < 0 || px >= dst_bmp.width as i32 {
                    continue;
                }
                if let Some(ref rgn) = clip {
                    if !rgn.contains_point(Point::new(px, py)) {
                        continue;
                    }
                }
                let src_x = src_origin.x + ((col as i64 * sw as i64) / dw as i64) as i32;
                let s = src_bmp.get_rgba(src_x, src_y).unwrap_or([0, 0, 0, 0]);
                let d = dst_bmp.get_rgba(px, py).unwrap_or([0, 0, 0, 255]);

                let alpha = if use_src_alpha {
                    ((s[3] as u32) * sca + 127) / 255
                } else {
                    sca
                };
                let inv = 255 - alpha;
                let blend = |sc: u8, dc: u8| -> u8 {
                    (((sc as u32) * alpha + (dc as u32) * inv + 127) / 255).min(255) as u8
                };
                let out_a = (alpha + ((d[3] as u32) * inv + 127) / 255).min(255) as u8;
                dst_bmp.set_rgba(px, py, [blend(s[0], d[0]), blend(s[1], d[1]), blend(s[2], d[2]), out_a]);
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn transparent_blt(
        &mut self,
        dst_hdc: u32,
        dx: i32,
        dy: i32,
        dw: i32,
        dh: i32,
        src_hdc: u32,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        transparent_color: ColorRef,
    ) -> bool {
        if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
            return true;
        }
        let Some((dst_bmp_h, dst_origin, clip)) = self.dcs.get(&dst_hdc).map(|dc| {
            (
                dc.state.selected_bitmap,
                dc.lp_to_dp(Point::new(dx, dy)),
                dc.state.clip_region.clone(),
            )
        }) else {
            return false;
        };
        let Some((src_bmp_h, src_origin)) = self
            .dcs
            .get(&src_hdc)
            .map(|dc| (dc.state.selected_bitmap, dc.lp_to_dp(Point::new(sx, sy))))
        else {
            return false;
        };
        let Some(src_bmp) = self.get_bitmap(src_bmp_h).cloned() else {
            return false;
        };
        let Some(dst_bmp) = self.get_bitmap_mut(dst_bmp_h) else {
            return false;
        };

        let key = [transparent_color.r(), transparent_color.g(), transparent_color.b()];
        for row in 0..dh {
            let py = dst_origin.y + row;
            if py < 0 || py >= dst_bmp.height as i32 {
                continue;
            }
            let src_y = src_origin.y + ((row as i64 * sh as i64) / dh as i64) as i32;
            for col in 0..dw {
                let px = dst_origin.x + col;
                if px < 0 || px >= dst_bmp.width as i32 {
                    continue;
                }
                if let Some(ref rgn) = clip {
                    if !rgn.contains_point(Point::new(px, py)) {
                        continue;
                    }
                }
                let src_x = src_origin.x + ((col as i64 * sw as i64) / dw as i64) as i32;
                let s = src_bmp.get_rgba(src_x, src_y).unwrap_or([0, 0, 0, 255]);
                if [s[0], s[1], s[2]] == key {
                    continue;
                }
                dst_bmp.set_rgba(px, py, [s[0], s[1], s[2], 255]);
            }
        }
        true
    }
}

fn draw_line_bresenham(
    bmp: &mut Bitmap,
    p0: Point,
    p1: Point,
    pen: &Pen,
    clip: Option<&Region>,
) {
    let mut x0 = p0.x;
    let mut y0 = p0.y;
    let x1 = p1.x;
    let y1 = p1.y;
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let rgba = pen.color.to_rgba(255);
    let half = (pen.width - 1) / 2;
    let mut step: u32 = 0;

    loop {
        let draw_step = match pen.style {
            PS_DASH => (step % 8) < 5,
            PS_DOT => (step % 4) < 2,
            _ => true,
        };
        if draw_step {
            for oy in -half..=(pen.width - 1 - half) {
                for ox in -half..=(pen.width - 1 - half) {
                    let px = x0 + ox;
                    let py = y0 + oy;
                    if let Some(rgn) = clip {
                        if !rgn.contains_point(Point::new(px, py)) {
                            continue;
                        }
                    }
                    bmp.set_rgba(px, py, rgba);
                }
            }
        }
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
        step = step.wrapping_add(1);
    }
}

/// Fill a rectangle in `bmp` with a solid RGBA color using row-slice writes
/// and `copy_within` (compiles to memset/memcpy).
fn fill_bitmap_rect_unclipped(bmp: &mut Bitmap, rect: Rect, rgba: [u8; 4]) {
    let bounds = Rect::from_xywh(0, 0, bmp.width as i32, bmp.height as i32);
    let Some(vis) = rect.intersect(bounds) else {
        return;
    };
    let span_px = (vis.right - vis.left) as usize;
    let span_bytes = span_px * 4;
    let stride = (bmp.width as usize) * 4;
    let x_off = (vis.left as usize) * 4;

    if rgba[0] == rgba[1] && rgba[1] == rgba[2] && rgba[2] == rgba[3] {
        let byte = rgba[0];
        for y in vis.top..vis.bottom {
            let row_off = (y as usize) * stride + x_off;
            bmp.pixels[row_off..row_off + span_bytes].fill(byte);
        }
        return;
    }

    let first_off = (vis.top as usize) * stride + x_off;
    for px in bmp.pixels[first_off..first_off + span_bytes].chunks_exact_mut(4) {
        px.copy_from_slice(&rgba);
    }
    for y in (vis.top + 1)..vis.bottom {
        let row_off = (y as usize) * stride + x_off;
        bmp.pixels
            .copy_within(first_off..first_off + span_bytes, row_off);
    }
}

fn fill_bitmap_rect_clipped(
    bmp: &mut Bitmap,
    rect: Rect,
    clip: Option<&Region>,
    rgba: [u8; 4],
) {
    match clip {
        None => fill_bitmap_rect_unclipped(bmp, rect, rgba),
        Some(rgn) => {
            for &cr in &rgn.rects {
                if let Some(sub) = rect.intersect(cr) {
                    fill_bitmap_rect_unclipped(bmp, sub, rgba);
                }
            }
        }
    }
}

/// Fast row-slice `SRCCOPY` between two distinct bitmaps. Out-of-bounds source
/// pixels are filled with opaque black `[0, 0, 0, 255]` to match `get_rgba`.
fn copy_bitmap_rect_unclipped(
    dst: &mut Bitmap,
    dst_rect: Rect,
    src: &Bitmap,
    dst_origin: Point,
    src_origin: Point,
) {
    let dst_bounds = Rect::from_xywh(0, 0, dst.width as i32, dst.height as i32);
    let Some(vis) = dst_rect.intersect(dst_bounds) else {
        return;
    };
    let mapped_src = Rect::from_xywh(
        dst_origin.x - src_origin.x,
        dst_origin.y - src_origin.y,
        src.width as i32,
        src.height as i32,
    );
    let in_src = vis.intersect(mapped_src);
    if in_src != Some(vis) {
        fill_bitmap_rect_unclipped(dst, vis, [0, 0, 0, 255]);
    }
    let Some(copy_rect) = in_src else {
        return;
    };
    let dst_stride = (dst.width as usize) * 4;
    let src_stride = (src.width as usize) * 4;
    let span_bytes = ((copy_rect.right - copy_rect.left) as usize) * 4;
    let dst_x_off = (copy_rect.left as usize) * 4;
    let src_x_off = ((copy_rect.left - dst_origin.x + src_origin.x) as usize) * 4;
    for y in copy_rect.top..copy_rect.bottom {
        let sy = (y - dst_origin.y + src_origin.y) as usize;
        let dst_off = (y as usize) * dst_stride + dst_x_off;
        let src_off = sy * src_stride + src_x_off;
        dst.pixels[dst_off..dst_off + span_bytes]
            .copy_from_slice(&src.pixels[src_off..src_off + span_bytes]);
    }
}

fn copy_bitmap_rect_clipped(
    dst: &mut Bitmap,
    dst_rect: Rect,
    src: &Bitmap,
    dst_origin: Point,
    src_origin: Point,
    clip: Option<&Region>,
) {
    match clip {
        None => copy_bitmap_rect_unclipped(dst, dst_rect, src, dst_origin, src_origin),
        Some(rgn) => {
            for &cr in &rgn.rects {
                if let Some(sub) = dst_rect.intersect(cr) {
                    copy_bitmap_rect_unclipped(dst, sub, src, dst_origin, src_origin);
                }
            }
        }
    }
}

/// Fast overlap-safe row-slice `SRCCOPY` within the same bitmap.
fn copy_bitmap_self_unclipped(bmp: &mut Bitmap, vis: Rect, dst_origin: Point, src_origin: Point) {
    let mapped_src = Rect::from_xywh(
        dst_origin.x - src_origin.x,
        dst_origin.y - src_origin.y,
        bmp.width as i32,
        bmp.height as i32,
    );
    let in_src = vis.intersect(mapped_src);
    let Some(copy_rect) = in_src else {
        fill_bitmap_rect_unclipped(bmp, vis, [0, 0, 0, 255]);
        return;
    };
    let stride = (bmp.width as usize) * 4;
    let span_bytes = ((copy_rect.right - copy_rect.left) as usize) * 4;
    let dst_x_off = (copy_rect.left as usize) * 4;
    let src_x_off = ((copy_rect.left - dst_origin.x + src_origin.x) as usize) * 4;
    let dy = dst_origin.y - src_origin.y;
    if dy > 0 {
        for y in (copy_rect.top..copy_rect.bottom).rev() {
            let sy = (y - dy) as usize;
            let dst_off = (y as usize) * stride + dst_x_off;
            let src_off = sy * stride + src_x_off;
            bmp.pixels
                .copy_within(src_off..src_off + span_bytes, dst_off);
        }
    } else {
        for y in copy_rect.top..copy_rect.bottom {
            let sy = (y - dy) as usize;
            let dst_off = (y as usize) * stride + dst_x_off;
            let src_off = sy * stride + src_x_off;
            bmp.pixels
                .copy_within(src_off..src_off + span_bytes, dst_off);
        }
    }
    if copy_rect != vis {
        // Fill any out-of-bounds strips around copy_rect with opaque black.
        if copy_rect.top > vis.top {
            fill_bitmap_rect_unclipped(
                bmp,
                Rect::new(vis.left, vis.top, vis.right, copy_rect.top),
                [0, 0, 0, 255],
            );
        }
        if copy_rect.bottom < vis.bottom {
            fill_bitmap_rect_unclipped(
                bmp,
                Rect::new(vis.left, copy_rect.bottom, vis.right, vis.bottom),
                [0, 0, 0, 255],
            );
        }
        if copy_rect.left > vis.left {
            fill_bitmap_rect_unclipped(
                bmp,
                Rect::new(vis.left, copy_rect.top, copy_rect.left, copy_rect.bottom),
                [0, 0, 0, 255],
            );
        }
        if copy_rect.right < vis.right {
            fill_bitmap_rect_unclipped(
                bmp,
                Rect::new(copy_rect.right, copy_rect.top, vis.right, copy_rect.bottom),
                [0, 0, 0, 255],
            );
        }
    }
}

#[inline]
fn rop3_uses_src(rop_code: u8) -> bool {
    ((rop_code >> 2) & 0x33) != (rop_code & 0x33)
}

/// Evaluate any of the 256 Win32 ternary ROP3 codes bitwise across all 8 bits in parallel.
#[inline]
pub fn eval_rop3_channel(rop_code: u8, pat: u8, src: u8, dst: u8) -> u8 {
    let mut out = 0u8;
    if (rop_code & 0x01) != 0 {
        out |= !pat & !src & !dst;
    }
    if (rop_code & 0x02) != 0 {
        out |= !pat & !src & dst;
    }
    if (rop_code & 0x04) != 0 {
        out |= !pat & src & !dst;
    }
    if (rop_code & 0x08) != 0 {
        out |= !pat & src & dst;
    }
    if (rop_code & 0x10) != 0 {
        out |= pat & !src & !dst;
    }
    if (rop_code & 0x20) != 0 {
        out |= pat & !src & dst;
    }
    if (rop_code & 0x40) != 0 {
        out |= pat & src & !dst;
    }
    if (rop_code & 0x80) != 0 {
        out |= pat & src & dst;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_dc(gdi: &mut GdiSubsystem, w: u32, h: u32) -> (u32, u32) {
        let hdc = gdi.create_compatible_dc(0);
        let bmp = gdi.create_bitmap(w, h);
        gdi.select_object(hdc, bmp);
        (hdc, bmp)
    }

    #[test]
    fn dc_save_restore_and_coordinate_mapping() {
        let mut gdi = GdiSubsystem::new();
        let (hdc, _) = setup_dc(&mut gdi, 100, 100);

        let red_pen = gdi.create_pen(PS_SOLID, 1, ColorRef::rgb(255, 0, 0));
        gdi.select_object(hdc, red_pen);
        gdi.set_map_mode(hdc, MM_ANISOTROPIC);
        gdi.set_window_org(hdc, 10, 20);
        gdi.set_window_ext(hdc, 100, 100);
        gdi.set_viewport_org(hdc, 5, 5);
        gdi.set_viewport_ext(hdc, 200, 200);

        let dp = gdi.get_dc(hdc).unwrap().lp_to_dp(Point::new(20, 30));
        assert_eq!(dp, Point::new(25, 25));
        assert_eq!(gdi.get_dc(hdc).unwrap().dp_to_lp(dp), Point::new(20, 30));

        let saved = gdi.save_dc(hdc);
        assert_eq!(saved, 1);
        let blue_pen = gdi.create_pen(PS_SOLID, 2, ColorRef::rgb(0, 0, 255));
        gdi.select_object(hdc, blue_pen);
        assert_eq!(gdi.get_dc(hdc).unwrap().state.selected_pen, blue_pen);

        assert!(gdi.restore_dc(hdc, -1));
        assert_eq!(gdi.get_dc(hdc).unwrap().state.selected_pen, red_pen);
    }

    #[test]
    fn primitives_clipping_and_regions() {
        let mut gdi = GdiSubsystem::new();
        let (hdc, _) = setup_dc(&mut gdi, 64, 64);

        let bg = gdi.create_solid_brush(ColorRef::rgb(10, 20, 30));
        assert!(gdi.fill_rect(hdc, Rect::from_xywh(0, 0, 64, 64), bg));
        assert_eq!(gdi.get_pixel(hdc, 5, 5), ColorRef::rgb(10, 20, 30));

        // Intersect clip rect to [10,10,30,30)
        gdi.intersect_clip_rect(hdc, Rect::new(10, 10, 30, 30));
        let red_brush = gdi.create_solid_brush(ColorRef::rgb(255, 0, 0));
        let green_pen = gdi.create_pen(PS_SOLID, 1, ColorRef::rgb(0, 255, 0));
        gdi.select_object(hdc, red_brush);
        gdi.select_object(hdc, green_pen);
        gdi.rectangle(hdc, 0, 0, 50, 50);

        // Outside clip remains background; inside clip is filled red
        assert_eq!(gdi.get_pixel(hdc, 5, 5), ColorRef::rgb(10, 20, 30));
        assert_eq!(gdi.get_pixel(hdc, 15, 15), ColorRef::rgb(255, 0, 0));

        // Clear clip and draw line + ellipse
        gdi.select_clip_rgn(hdc, None);
        gdi.line(hdc, 0, 0, 10, 0);
        assert_eq!(gdi.get_pixel(hdc, 5, 0), ColorRef::rgb(0, 255, 0));

        gdi.ellipse(hdc, 32, 32, 52, 52);
        assert_eq!(gdi.get_pixel(hdc, 42, 42), ColorRef::rgb(255, 0, 0));

        // Region combine
        let r1 = gdi.create_rect_rgn(0, 0, 20, 20);
        let r2 = gdi.create_rect_rgn(10, 10, 30, 30);
        let out = gdi.create_rect_rgn(0, 0, 0, 0);
        assert_eq!(gdi.combine_rgn(out, r1, r2, RGN_AND), SIMPLEREGION);
        if let Some(GdiObject::Region(rgn)) = gdi.get_object(out) {
            assert_eq!(rgn.bounding_box(), Rect::new(10, 10, 20, 20));
        } else {
            panic!("expected region");
        }
    }

    #[test]
    fn rop3_bitblt_stretch_alpha_and_transparent_blt() {
        let mut gdi = GdiSubsystem::new();
        let (src_dc, _) = setup_dc(&mut gdi, 16, 16);
        let (dst_dc, _) = setup_dc(&mut gdi, 32, 32);

        let cyan = ColorRef::rgb(0, 200, 255);
        let magenta = ColorRef::rgb(255, 0, 255);
        let cyan_brush = gdi.create_solid_brush(cyan);
        let dst_brush = gdi.create_solid_brush(ColorRef::rgb(100, 100, 100));
        gdi.fill_rect(src_dc, Rect::from_xywh(0, 0, 16, 16), cyan_brush);
        gdi.set_pixel(src_dc, 0, 0, magenta);
        gdi.fill_rect(dst_dc, Rect::from_xywh(0, 0, 32, 32), dst_brush);

        // SRCCOPY
        assert!(gdi.bit_blt(dst_dc, 0, 0, 16, 16, src_dc, 0, 0, SRCCOPY));
        assert_eq!(gdi.get_pixel(dst_dc, 4, 4), cyan);

        // BLACKNESS and WHITENESS
        assert!(gdi.bit_blt(dst_dc, 0, 0, 4, 4, 0, 0, 0, BLACKNESS));
        assert_eq!(gdi.get_pixel(dst_dc, 1, 1), ColorRef::BLACK);
        assert!(gdi.bit_blt(dst_dc, 0, 0, 4, 4, 0, 0, 0, WHITENESS));
        assert_eq!(gdi.get_pixel(dst_dc, 1, 1), ColorRef::WHITE);

        // DSTINVERT
        assert!(gdi.bit_blt(dst_dc, 0, 0, 4, 4, 0, 0, 0, DSTINVERT));
        assert_eq!(gdi.get_pixel(dst_dc, 1, 1), ColorRef::BLACK);

        // PATCOPY
        let pat_brush = gdi.create_solid_brush(ColorRef::rgb(12, 34, 56));
        gdi.select_object(dst_dc, pat_brush);
        assert!(gdi.bit_blt(dst_dc, 0, 0, 4, 4, 0, 0, 0, PATCOPY));
        assert_eq!(gdi.get_pixel(dst_dc, 1, 1), ColorRef::rgb(12, 34, 56));

        // SRCINVERT (XOR)
        assert!(gdi.bit_blt(dst_dc, 4, 4, 4, 4, src_dc, 4, 4, SRCINVERT));
        assert_eq!(gdi.get_pixel(dst_dc, 4, 4), ColorRef::BLACK);

        // StretchBlt 16x16 -> 32x32
        assert!(gdi.stretch_blt(dst_dc, 0, 0, 32, 32, src_dc, 0, 0, 16, 16, SRCCOPY));
        assert_eq!(gdi.get_pixel(dst_dc, 1, 1), magenta);
        assert_eq!(gdi.get_pixel(dst_dc, 20, 20), cyan);

        // TransparentBlt skipping magenta key
        gdi.fill_rect(dst_dc, Rect::from_xywh(0, 0, 16, 16), dst_brush);
        assert!(gdi.transparent_blt(dst_dc, 0, 0, 16, 16, src_dc, 0, 0, 16, 16, magenta));
        assert_eq!(gdi.get_pixel(dst_dc, 0, 0), ColorRef::rgb(100, 100, 100));
        assert_eq!(gdi.get_pixel(dst_dc, 2, 2), cyan);

        // AlphaBlend ~50% constant alpha
        gdi.fill_rect(dst_dc, Rect::from_xywh(0, 0, 16, 16), dst_brush);
        assert!(gdi.alpha_blend(dst_dc, 0, 0, 16, 16, src_dc, 0, 0, 16, 16, 128, AC_SRC_OVER));
        let blended = gdi.get_pixel(dst_dc, 4, 4);
        assert!(blended.r() < 60 && blended.g() > 140 && blended.b() > 170);
    }

    #[test]
    fn fast_path_blits_and_rop3_bit_exactness() {
        // 1. Verify all 256 ROP3 codes against the reference 8-bit loop.
        fn ref_rop3(rop_code: u8, pat: u8, src: u8, dst: u8) -> u8 {
            let mut out = 0u8;
            for bit in 0..8 {
                let idx = (((pat >> bit) & 1) << 2) | (((src >> bit) & 1) << 1) | ((dst >> bit) & 1);
                if ((rop_code >> idx) & 1) != 0 {
                    out |= 1 << bit;
                }
            }
            out
        }
        for rop in 0u8..=255 {
            for &(p, s, d) in &[(0xA5, 0x3C, 0xF0), (0x00, 0xFF, 0x55), (0x12, 0x34, 0x56)] {
                assert_eq!(eval_rop3_channel(rop, p, s, d), ref_rop3(rop, p, s, d));
            }
        }

        // 2. Verify overlapping self-blit SRCCOPY in all 4 shift directions.
        let mut gdi = GdiSubsystem::new();
        let (dc, bmp_h) = setup_dc(&mut gdi, 32, 32);
        {
            let bmp = gdi.get_bitmap_mut(bmp_h).unwrap();
            for y in 0..32i32 {
                for x in 0..32i32 {
                    bmp.set_rgba(x, y, [(x * 7) as u8, (y * 7) as u8, ((x + y) * 3) as u8, 255]);
                }
            }
        }
        for &(dx, dy, sx, sy) in &[(6, 6, 2, 2), (2, 2, 6, 6), (6, 2, 2, 6), (2, 6, 6, 2)] {
            let before = gdi.get_bitmap(bmp_h).unwrap().clone();
            let mut expected = before.clone();
            for row in 0..16 {
                for col in 0..16 {
                    let s = before.get_rgba(sx + col, sy + row).unwrap_or([0, 0, 0, 255]);
                    expected.set_rgba(dx + col, dy + row, s);
                }
            }
            assert!(gdi.bit_blt(dc, dx, dy, 16, 16, dc, sx, sy, SRCCOPY));
            assert_eq!(gdi.get_bitmap(bmp_h).unwrap().pixels, expected.pixels);
        }
    }

    #[test]
    fn bench_gdi_fullscreen_1080p_srccopy_and_fill() {
        let mut gdi = GdiSubsystem::new();
        let (src_dc, src_bmp) = setup_dc(&mut gdi, 1920, 1080);
        let (dst_dc, _) = setup_dc(&mut gdi, 1920, 1080);
        let brush = gdi.create_solid_brush(ColorRef::rgb(32, 96, 192));
        gdi.select_object(dst_dc, brush);
        gdi.get_bitmap_mut(src_bmp)
            .unwrap()
            .fill_rgba([12, 34, 56, 255]);

        let iters = 20u32;
        let t0 = std::time::Instant::now();
        for _ in 0..iters {
            assert!(gdi.fill_rect(dst_dc, Rect::from_xywh(0, 0, 1920, 1080), brush));
        }
        let dt_fill = t0.elapsed();

        let t1 = std::time::Instant::now();
        for _ in 0..iters {
            assert!(gdi.bit_blt(dst_dc, 0, 0, 1920, 1080, src_dc, 0, 0, SRCCOPY));
        }
        let dt_blit = t1.elapsed();

        let bytes = (iters as f64) * 1920.0 * 1080.0 * 4.0;
        eprintln!(
            "[bench] GDI 1080p ({iters} frames): fill_rect {:?} ({:.2} GB/s), SRCCOPY {:?} ({:.2} GB/s)",
            dt_fill,
            bytes / dt_fill.as_secs_f64() / 1e9,
            dt_blit,
            bytes / dt_blit.as_secs_f64() / 1e9,
        );
    }
}
