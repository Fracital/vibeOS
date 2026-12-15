//! RGBA bitmap canvas, 3-level NT 5.1 Undo/Redo stack (`CUndoBmObj`), raster
//! drawing primitives, and Image menu transforms ported 1:1 from `imgwnd.cpp`,
//! `undo.cpp`, `rotate.cpp`, `skew.cpp`, `imgsuprt.cpp`, and `pbrusvw.cpp`.

use alloc::collections::VecDeque;
use alloc::vec;
use alloc::vec::Vec;

/// 32-bit RGBA pixel.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const BLACK: Self = Self { r: 0, g: 0, b: 0, a: 255 };
    pub const WHITE: Self = Self { r: 255, g: 255, b: 255, a: 255 };

    pub const fn from_rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_tuple(rgb: (u8, u8, u8)) -> Self {
        Self { r: rgb.0, g: rgb.1, b: rgb.2, a: 255 }
    }

    pub const fn invert(self) -> Self {
        Self {
            r: 255 - self.r,
            g: 255 - self.g,
            b: 255 - self.b,
            a: self.a,
        }
    }

    pub const fn to_bytes(self) -> [u8; 4] {
        [self.r, self.g, self.b, self.a]
    }
}

// PORT-REF: mspaint.exe:imgsuprt.h:roundBrush
/// Four brush tip shapes from `imgsuprt.h`.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum BrushShape {
    Round,
    Square,
    SlantedLeft,
    SlantedRight,
}

// PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView::OnInitialUpdate
/// NT 5.1 `mspaint.exe` configures `theUndo.SetMaxLevels(3)`.
pub const DEFAULT_UNDO_LEVELS: usize = 3;

/// Snapshot of bitmap dimensions and RGBA pixels stored by `UndoStack`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UndoSnapshot {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<Rgba>,
    pub description: &'static str,
}

// PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj
/// 3-level NT 5.1 Undo/Redo stack (`CUndoBmObj`).
#[derive(Clone, Debug)]
pub struct UndoStack {
    max_levels: usize,
    undo_stack: VecDeque<UndoSnapshot>,
    redo_stack: Vec<UndoSnapshot>,
}

impl UndoStack {
    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::CUndoBmObj
    pub fn new(max_levels: usize) -> Self {
        Self {
            max_levels: max_levels.max(1),
            undo_stack: VecDeque::new(),
            redo_stack: Vec::new(),
        }
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::SetMaxLevels
    pub fn set_max_levels(&mut self, levels: usize) {
        if levels < 1 {
            return;
        }
        self.max_levels = levels;
        while self.undo_stack.len() > self.max_levels {
            self.undo_stack.pop_front();
        }
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::GetMaxLevels
    pub fn max_levels(&self) -> usize {
        self.max_levels
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::CanUndo
    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::CanRedo
    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo_depth(&self) -> usize {
        self.undo_stack.len()
    }

    pub fn redo_depth(&self) -> usize {
        self.redo_stack.len()
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::BeginUndo
    pub fn push_undo(&mut self, snapshot: UndoSnapshot) {
        self.redo_stack.clear();
        if self.undo_stack.len() >= self.max_levels {
            self.undo_stack.pop_front();
        }
        self.undo_stack.push_back(snapshot);
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::Flush
    pub fn flush(&mut self) {
        self.undo_stack.clear();
        self.redo_stack.clear();
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::DoUndo
    pub fn pop_undo(&mut self, current: UndoSnapshot) -> Option<UndoSnapshot> {
        let prev = self.undo_stack.pop_back()?;
        self.redo_stack.push(current);
        Some(prev)
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::DoRedo
    pub fn pop_redo(&mut self, current: UndoSnapshot) -> Option<UndoSnapshot> {
        let next = self.redo_stack.pop()?;
        if self.undo_stack.len() >= self.max_levels {
            self.undo_stack.pop_front();
        }
        self.undo_stack.push_back(current);
        Some(next)
    }
}

// PORT-REF: mspaint.exe:skew.cpp:CalcOffset
/// `100000 / tan(angle)` lookup table for angles 1..=89 degrees from `skew.cpp`.
const INVTAN: [i64; 90] = [
    -1, 5728996, 2863625, 1908114, 1430067,
    1143005, 951436, 814436, 711537, 631375,
    567128, 514455, 470463, 433148, 401078,
    373205, 348741, 327085, 307768, 290421,
    274748, 260509, 247509, 235585, 224604,
    214451, 205030, 196261, 188073, 180405,
    173205, 166428, 160034, 153987, 148256,
    142815, 137638, 132705, 127994, 123490,
    119175, 115037, 111061, 107237, 103553,
    100000, 96569, 93252, 90040, 86929,
    83910, 80978, 78129, 75355, 72654,
    70021, 67451, 64941, 62487, 60086,
    57735, 55431, 53171, 50953, 48773,
    46631, 44523, 42448, 40403, 38386,
    36397, 34433, 32492, 30573, 28675,
    26795, 24933, 23087, 21256, 19438,
    17633, 15838, 14054, 12279, 10510,
    8749, 6993, 5241, 3492, 1746,
];

// PORT-REF: mspaint.exe:skew.cpp:CalcOffset
fn calc_skew_offset(value: i64, abs_angle: usize) -> i64 {
    if abs_angle == 0 || abs_angle >= INVTAN.len() {
        return 0;
    }
    ((value * 1_000_000 / INVTAN[abs_angle]) + 5) / 10
}

// PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd
/// Core Paint bitmap surface, zoom/grid state, and undo history.
#[derive(Clone, Debug)]
pub struct PaintCanvas {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<Rgba>,
    pub zoom: u8,
    pub prev_zoom: u8,
    pub show_grid: bool,
    pub draw_opaque: bool,
    pub dirty: bool,
    pub undo: UndoStack,
}

impl PaintCanvas {
    pub fn new(width: usize, height: usize, fill: Rgba) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        Self {
            width: w,
            height: h,
            pixels: vec![fill; w * h],
            zoom: 1,
            prev_zoom: 4,
            show_grid: false,
            draw_opaque: true,
            dirty: false,
            undo: UndoStack::new(DEFAULT_UNDO_LEVELS),
        }
    }

    pub fn in_bounds(&self, x: i32, y: i32) -> bool {
        x >= 0 && y >= 0 && (x as usize) < self.width && (y as usize) < self.height
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> Option<Rgba> {
        if self.in_bounds(x, y) {
            Some(self.pixels[y as usize * self.width + x as usize])
        } else {
            None
        }
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if self.in_bounds(x, y) {
            self.pixels[y as usize * self.width + x as usize] = color;
            self.dirty = true;
        }
    }

    pub fn as_rgba_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.pixels.len() * 4);
        for px in &self.pixels {
            out.extend_from_slice(&px.to_bytes());
        }
        out
    }

    pub fn snapshot(&self, description: &'static str) -> UndoSnapshot {
        UndoSnapshot {
            width: self.width,
            height: self.height,
            pixels: self.pixels.clone(),
            description,
        }
    }

    pub fn push_undo(&mut self, description: &'static str) {
        let snap = self.snapshot(description);
        self.undo.push_undo(snap);
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::DoUndo
    pub fn do_undo(&mut self) -> bool {
        let current = self.snapshot("Redo");
        if let Some(prev) = self.undo.pop_undo(current) {
            self.width = prev.width;
            self.height = prev.height;
            self.pixels = prev.pixels;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    // PORT-REF: mspaint.exe:undo.cpp:CUndoBmObj::DoRedo
    pub fn do_redo(&mut self) -> bool {
        let current = self.snapshot("Undo");
        if let Some(next) = self.undo.pop_redo(current) {
            self.width = next.width;
            self.height = next.height;
            self.pixels = next.pixels;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    // PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd::SetZoom
    pub fn set_zoom(&mut self, new_zoom: u8) {
        let clamped = match new_zoom {
            1 | 2 | 4 | 6 | 8 => new_zoom,
            0 => 1,
            3 => 2,
            5 => 4,
            7 => 6,
            _ => 8,
        };
        if self.zoom > 1 {
            self.prev_zoom = self.zoom;
        }
        self.zoom = clamped;
    }

    // PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd::CmdShowGrid
    pub fn toggle_grid(&mut self) {
        self.show_grid = !self.show_grid;
    }

    /// In NT 5.1 Paint, the pixel grid renders only at 400% zoom or higher.
    pub fn is_grid_visible(&self) -> bool {
        self.show_grid && self.zoom >= 4
    }

    // PORT-REF: mspaint.exe:imgsuprt.cpp:BrushLine
    pub fn draw_brush_stamp(
        &mut self,
        cx: i32,
        cy: i32,
        color: Rgba,
        width: u32,
        shape: BrushShape,
    ) {
        let w = width.max(1) as i32;
        if w == 1 {
            self.set_pixel(cx, cy, color);
            return;
        }
        let half = w / 2;
        match shape {
            BrushShape::Square => {
                for dy in -half..(w - half) {
                    for dx in -half..(w - half) {
                        self.set_pixel(cx + dx, cy + dy, color);
                    }
                }
            }
            BrushShape::Round => {
                let r2 = (w * w) / 4;
                for dy in -half..=half {
                    for dx in -half..=half {
                        if dx * dx + dy * dy <= r2 {
                            self.set_pixel(cx + dx, cy + dy, color);
                        }
                    }
                }
            }
            BrushShape::SlantedLeft => {
                // Forward slash `/` stroke
                for i in -half..(w - half) {
                    self.set_pixel(cx + i, cy - i, color);
                    self.set_pixel(cx + i + 1, cy - i, color);
                }
            }
            BrushShape::SlantedRight => {
                // Backslash `\` stroke
                for i in -half..(w - half) {
                    self.set_pixel(cx + i, cy + i, color);
                    self.set_pixel(cx + i + 1, cy + i, color);
                }
            }
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CLineTool::Render
    /// Integer Bresenham line rasterizer with brush stamp for `width > 1`.
    pub fn draw_line_bresenham(
        &mut self,
        mut x0: i32,
        mut y0: i32,
        x1: i32,
        y1: i32,
        color: Rgba,
        width: u32,
    ) {
        self.draw_brush_line(x0, y0, x1, y1, color, width, BrushShape::Round);
        let _ = (&mut x0, &mut y0);
    }

    // PORT-REF: mspaint.exe:imgsuprt.cpp:DrawImgLine
    pub fn draw_brush_line(
        &mut self,
        mut x0: i32,
        mut y0: i32,
        x1: i32,
        y1: i32,
        color: Rgba,
        width: u32,
        shape: BrushShape,
    ) {
        let dx = (x1 - x0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let dy = -(y1 - y0).abs();
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;

        loop {
            self.draw_brush_stamp(x0, y0, color, width, shape);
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

    // PORT-REF: mspaint.exe:imgtools.cpp:CEraserTool::OnDrag
    /// Eraser stroke: normal mode paints `bg_color`; color-eraser mode (right
    /// mouse button) replaces only pixels equal to `fg_color` with `bg_color`.
    pub fn erase_line(
        &mut self,
        mut x0: i32,
        mut y0: i32,
        x1: i32,
        y1: i32,
        bg_color: Rgba,
        fg_color: Rgba,
        size: u32,
        color_eraser: bool,
    ) {
        let s = size.max(1) as i32;
        let half = s / 2;
        let dx = (x1 - x0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let dy = -(y1 - y0).abs();
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;

        loop {
            for oy in -half..(s - half) {
                for ox in -half..(s - half) {
                    let px = x0 + ox;
                    let py = y0 + oy;
                    if let Some(cur) = self.get_pixel(px, py) {
                        if !color_eraser || cur == fg_color {
                            self.set_pixel(px, py, bg_color);
                        }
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
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CFloodTool::OnStartDrag
    /// Iterative 4-connected `ExtFloodFill(FLOODFILLSURFACE)`.
    pub fn flood_fill(&mut self, start_x: i32, start_y: i32, fill_color: Rgba) -> usize {
        let Some(target) = self.get_pixel(start_x, start_y) else {
            return 0;
        };
        if target == fill_color {
            return 0;
        }
        let mut stack = Vec::with_capacity(256);
        stack.push((start_x, start_y));
        let mut filled = 0usize;

        while let Some((x, y)) = stack.pop() {
            if !self.in_bounds(x, y) {
                continue;
            }
            if self.pixels[y as usize * self.width + x as usize] != target {
                continue;
            }
            // Scan left and right on this row.
            let mut lx = x;
            while lx > 0 && self.pixels[y as usize * self.width + (lx - 1) as usize] == target {
                lx -= 1;
            }
            let mut rx = x;
            while (rx as usize + 1) < self.width
                && self.pixels[y as usize * self.width + (rx + 1) as usize] == target
            {
                rx += 1;
            }
            let mut above_added = false;
            let mut below_added = false;
            for cx in lx..=rx {
                self.pixels[y as usize * self.width + cx as usize] = fill_color;
                filled += 1;

                if y > 0 {
                    let matches =
                        self.pixels[(y - 1) as usize * self.width + cx as usize] == target;
                    if matches && !above_added {
                        stack.push((cx, y - 1));
                        above_added = true;
                    } else if !matches {
                        above_added = false;
                    }
                }
                if (y as usize + 1) < self.height {
                    let matches =
                        self.pixels[(y + 1) as usize * self.width + cx as usize] == target;
                    if matches && !below_added {
                        stack.push((cx, y + 1));
                        below_added = true;
                    } else if !matches {
                        below_added = false;
                    }
                }
            }
        }
        if filled > 0 {
            self.dirty = true;
        }
        filled
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CRubberTool::Render
    #[allow(clippy::too_many_arguments)]
    pub fn draw_rect(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        border_color: Rgba,
        fill_color: Rgba,
        stroke_width: u32,
        border: bool,
        filled: bool,
    ) {
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);

        if filled {
            for y in top..=bottom {
                for x in left..=right {
                    self.set_pixel(x, y, fill_color);
                }
            }
        }
        if border {
            let sw = stroke_width.max(1) as i32;
            if sw == 1 {
                self.draw_line_bresenham(left, top, right, top, border_color, 1);
                self.draw_line_bresenham(right, top, right, bottom, border_color, 1);
                self.draw_line_bresenham(right, bottom, left, bottom, border_color, 1);
                self.draw_line_bresenham(left, bottom, left, top, border_color, 1);
            } else {
                for y in top..=bottom {
                    let on_top_or_bot = y < top + sw || y > bottom - sw;
                    for x in left..=right {
                        if on_top_or_bot || x < left + sw || x > right - sw {
                            self.set_pixel(x, y, border_color);
                        }
                    }
                }
            }
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CRubberTool::Render
    /// Rounded rectangle (NT 5.1 uses corner diameter 16x16 -> radius 8x8).
    #[allow(clippy::too_many_arguments)]
    pub fn draw_round_rect(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        corner_w: i32,
        corner_h: i32,
        border_color: Rgba,
        fill_color: Rgba,
        stroke_width: u32,
        border: bool,
        filled: bool,
    ) {
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let w = (right - left + 1).max(1);
        let h = (bottom - top + 1).max(1);
        let rx = (corner_w / 2).clamp(0, w / 2);
        let ry = (corner_h / 2).clamp(0, h / 2);
        let sw = stroke_width.max(1) as i32;

        let inside = |x: i32, y: i32, inset: i32| -> bool {
            let l = left + inset;
            let r = right - inset;
            let t = top + inset;
            let b = bottom - inset;
            if x < l || x > r || y < t || y > b {
                return false;
            }
            let irx = (rx - inset).max(0);
            let iry = (ry - inset).max(0);
            if irx == 0 || iry == 0 {
                return true;
            }
            let cx = if x < l + irx {
                l + irx
            } else if x > r - irx {
                r - irx
            } else {
                return true;
            };
            let cy = if y < t + iry {
                t + iry
            } else if y > b - iry {
                b - iry
            } else {
                return true;
            };
            let dx = (x - cx) as i64;
            let dy = (y - cy) as i64;
            let rx64 = irx as i64;
            let ry64 = iry as i64;
            dx * dx * ry64 * ry64 + dy * dy * rx64 * rx64 <= rx64 * rx64 * ry64 * ry64
        };

        for y in top..=bottom {
            for x in left..=right {
                if !inside(x, y, 0) {
                    continue;
                }
                let is_inner = inside(x, y, sw);
                if border && !is_inner {
                    self.set_pixel(x, y, border_color);
                } else if filled {
                    self.set_pixel(x, y, fill_color);
                }
            }
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CRubberTool::Render
    #[allow(clippy::too_many_arguments)]
    pub fn draw_ellipse(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        border_color: Rgba,
        fill_color: Rgba,
        stroke_width: u32,
        border: bool,
        filled: bool,
    ) {
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let rx = (right - left) as f64 / 2.0;
        let ry = (bottom - top) as f64 / 2.0;
        if rx <= 0.0 || ry <= 0.0 {
            if border || filled {
                let c = if border { border_color } else { fill_color };
                self.draw_line_bresenham(left, top, right, bottom, c, stroke_width);
            }
            return;
        }
        let cx = left as f64 + rx;
        let cy = top as f64 + ry;
        let sw = stroke_width.max(1) as f64;
        let irx = (rx - sw).max(0.0);
        let iry = (ry - sw).max(0.0);

        for y in top..=bottom {
            for x in left..=right {
                let dx = x as f64 - cx;
                let dy = y as f64 - cy;
                let outer = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
                if outer > 1.0 {
                    continue;
                }
                let is_inner = if irx > 0.0 && iry > 0.0 {
                    (dx * dx) / (irx * irx) + (dy * dy) / (iry * iry) <= 1.0
                } else {
                    false
                };
                if border && !is_inner {
                    self.set_pixel(x, y, border_color);
                } else if filled {
                    self.set_pixel(x, y, fill_color);
                }
            }
        }
    }

    // PORT-REF: mspaint.exe:t_poly.cpp:CPolygonTool::RenderFinal
    /// Scanline even-odd polygon fill plus closed Bresenham outline.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_polygon(
        &mut self,
        points: &[(i32, i32)],
        border_color: Rgba,
        fill_color: Rgba,
        stroke_width: u32,
        border: bool,
        filled: bool,
    ) {
        if points.len() < 2 {
            if let Some(&(x, y)) = points.first() {
                self.set_pixel(x, y, if border { border_color } else { fill_color });
            }
            return;
        }
        if filled && points.len() >= 3 {
            let min_y = points.iter().map(|p| p.1).min().unwrap_or(0).max(0);
            let max_y = points
                .iter()
                .map(|p| p.1)
                .max()
                .unwrap_or(0)
                .min(self.height as i32 - 1);
            let mut nodes = Vec::new();
            for y in min_y..=max_y {
                nodes.clear();
                let mut j = points.len() - 1;
                for i in 0..points.len() {
                    let (xi, yi) = points[i];
                    let (xj, yj) = points[j];
                    if (yi < y && yj >= y) || (yj < y && yi >= y) {
                        let x = xi + ((y - yi) * (xj - xi)) / (yj - yi);
                        nodes.push(x);
                    }
                    j = i;
                }
                nodes.sort_unstable();
                let mut idx = 0;
                while idx + 1 < nodes.len() {
                    let x_start = nodes[idx].max(0);
                    let x_end = nodes[idx + 1].min(self.width as i32 - 1);
                    for x in x_start..=x_end {
                        self.set_pixel(x, y, fill_color);
                    }
                    idx += 2;
                }
            }
        }
        if border {
            let sw = stroke_width.max(1);
            for i in 0..points.len() {
                let (x0, y0) = points[i];
                let (x1, y1) = points[(i + 1) % points.len()];
                self.draw_line_bresenham(x0, y0, x1, y1, border_color, sw);
            }
        }
    }

    // PORT-REF: mspaint.exe:t_curve.cpp:CCurveTool::DrawCurve
    /// 4-point cubic Bezier curve rasterized as polyline segments.
    pub fn draw_cubic_bezier(
        &mut self,
        p0: (i32, i32),
        p1: (i32, i32),
        p2: (i32, i32),
        p3: (i32, i32),
        color: Rgba,
        stroke_width: u32,
    ) {
        let seg_len = |a: (i32, i32), b: (i32, i32)| -> i32 {
            (b.0 - a.0).abs().max((b.1 - a.1).abs())
        };
        let poly_len = seg_len(p0, p1) + seg_len(p1, p2) + seg_len(p2, p3);
        let steps = (poly_len / 4).clamp(32, 256);
        let mut prev = p0;
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let u = 1.0 - t;
            let x = u * u * u * p0.0 as f64
                + 3.0 * u * u * t * p1.0 as f64
                + 3.0 * u * t * t * p2.0 as f64
                + t * t * t * p3.0 as f64;
            let y = u * u * u * p0.1 as f64
                + 3.0 * u * u * t * p1.1 as f64
                + 3.0 * u * t * t * p2.1 as f64
                + t * t * t * p3.1 as f64;
            let cur = (x.round() as i32, y.round() as i32);
            self.draw_line_bresenham(prev.0, prev.1, cur.0, cur.1, color, stroke_width);
            prev = cur;
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CAirBrushTool::OnDrag
    /// Circular airbrush spray matching NT 5.1 (10 dots per tick inside circle
    /// of diameter `8`, `16`, or `24`).
    pub fn draw_airbrush(
        &mut self,
        cx: i32,
        cy: i32,
        color: Rgba,
        diameter: u32,
        rng_state: &mut u32,
    ) {
        let diam = ((diameter + 1) & !1).max(4) as i32;
        let radius = diam / 2;
        let r2 = radius * radius;

        for _ in 0..10 {
            for _ in 0..12 {
                // MSVC LCG matching rand() in NT 5.1 CRT.
                *rng_state = rng_state.wrapping_mul(214013).wrapping_add(2531011);
                let r1 = ((*rng_state >> 16) & 0x7FFF) as i32;
                *rng_state = rng_state.wrapping_mul(214013).wrapping_add(2531011);
                let r2_val = ((*rng_state >> 16) & 0x7FFF) as i32;

                let dx = (r1 % (diam + 1)) - radius;
                let dy = (r2_val % (diam + 1)) - radius;
                if dx * dx + dy * dy <= r2 {
                    self.set_pixel(cx + dx, cy + dy, color);
                    break;
                }
            }
        }
    }

    // PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd::CmdFlipBshH
    pub fn flip_horizontal(&mut self) {
        self.push_undo("Flip Horizontal");
        self.flip_horizontal_raw();
    }

    fn flip_horizontal_raw(&mut self) {
        for y in 0..self.height {
            let row = y * self.width;
            for x in 0..(self.width / 2) {
                self.pixels.swap(row + x, row + (self.width - 1 - x));
            }
        }
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd::CmdFlipBshV
    pub fn flip_vertical(&mut self) {
        self.push_undo("Flip Vertical");
        self.flip_vertical_raw();
    }

    fn flip_vertical_raw(&mut self) {
        for y in 0..(self.height / 2) {
            let top = y * self.width;
            let bot = (self.height - 1 - y) * self.width;
            for x in 0..self.width {
                self.pixels.swap(top + x, bot + x);
            }
        }
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:rotate.cpp:CImgWnd::CmdRot90
    /// Rotate 90 degrees clockwise: `dst(height - 1 - y, x) = src(x, y)`.
    pub fn rotate_90(&mut self) {
        self.push_undo("Rotate 90");
        self.rotate_90_raw();
    }

    fn rotate_90_raw(&mut self) {
        let new_w = self.height;
        let new_h = self.width;
        let mut out = vec![Rgba::WHITE; new_w * new_h];
        for y in 0..self.height {
            let dst_x = self.height - 1 - y;
            for x in 0..self.width {
                out[x * new_w + dst_x] = self.pixels[y * self.width + x];
            }
        }
        self.width = new_w;
        self.height = new_h;
        self.pixels = out;
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView::OnImageFlipRotate
    pub fn rotate_180(&mut self) {
        self.push_undo("Rotate 180");
        self.flip_horizontal_raw();
        self.flip_vertical_raw();
    }

    // PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView::OnImageFlipRotate
    pub fn rotate_270(&mut self) {
        self.push_undo("Rotate 270");
        self.rotate_90_raw();
        self.flip_horizontal_raw();
        self.flip_vertical_raw();
    }

    // PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd::CmdInvertColors
    pub fn invert_colors(&mut self) {
        self.push_undo("Invert Colors");
        for px in &mut self.pixels {
            *px = px.invert();
        }
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:imgwnd.cpp:CImgWnd::CmdClear
    pub fn clear_image(&mut self, bg_color: Rgba) {
        self.push_undo("Clear Image");
        for px in &mut self.pixels {
            *px = bg_color;
        }
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView::OnImageStretchSkew
    /// Stretch canvas by percentages (`100` = unchanged, `200` = double, `50` = half).
    pub fn stretch(&mut self, horz_percent: u32, vert_percent: u32) {
        let hp = horz_percent.clamp(1, 500);
        let vp = vert_percent.clamp(1, 500);
        if hp == 100 && vp == 100 {
            return;
        }
        self.push_undo("Stretch");
        let new_w = ((self.width as u64 * hp as u64) / 100).max(1) as usize;
        let new_h = ((self.height as u64 * vp as u64) / 100).max(1) as usize;
        let mut out = vec![Rgba::WHITE; new_w * new_h];
        for y in 0..new_h {
            let sy = (y * self.height) / new_h;
            for x in 0..new_w {
                let sx = (x * self.width) / new_w;
                out[y * new_w + x] = self.pixels[sy * self.width + sx];
            }
        }
        self.width = new_w;
        self.height = new_h;
        self.pixels = out;
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:skew.cpp:CImgWnd::CmdSkewBrush
    /// Skew canvas horizontally and/or vertically by `-89..=89` degrees using
    /// the exact `INVTAN` lookup table from `skew.cpp`.
    pub fn skew(&mut self, horz_degrees: i32, vert_degrees: i32, bg_color: Rgba) {
        let h_deg = horz_degrees.clamp(-89, 89);
        let v_deg = vert_degrees.clamp(-89, 89);
        if h_deg == 0 && v_deg == 0 {
            return;
        }
        self.push_undo("Skew");
        if h_deg != 0 {
            let abs_a = h_deg.unsigned_abs() as usize;
            let extra = calc_skew_offset(self.height as i64, abs_a).max(0) as usize;
            let new_w = self.width + extra;
            let mut out = vec![bg_color; new_w * self.height];
            for y in 0..self.height {
                let off = calc_skew_offset((self.height - y) as i64, abs_a);
                let mx = if h_deg > 0 {
                    off
                } else {
                    extra as i64 - off
                };
                for x in 0..self.width {
                    let dx = mx + x as i64;
                    if dx >= 0 && (dx as usize) < new_w {
                        out[y * new_w + dx as usize] = self.pixels[y * self.width + x];
                    }
                }
            }
            self.width = new_w;
            self.pixels = out;
        }
        if v_deg != 0 {
            let abs_a = v_deg.unsigned_abs() as usize;
            let extra = calc_skew_offset(self.width as i64, abs_a).max(0) as usize;
            let new_h = self.height + extra;
            let mut out = vec![bg_color; self.width * new_h];
            for x in 0..self.width {
                let off = calc_skew_offset((self.width - x) as i64, abs_a);
                let my = if v_deg > 0 {
                    off
                } else {
                    extra as i64 - off
                };
                for y in 0..self.height {
                    let dy = my + y as i64;
                    if dy >= 0 && (dy as usize) < new_h {
                        out[dy as usize * self.width + x] = self.pixels[y * self.width + x];
                    }
                }
            }
            self.height = new_h;
            self.pixels = out;
        }
        self.dirty = true;
    }

    // PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView::OnImageAttributes
    /// Resize canvas via Image -> Attributes (crops or pads with `bg_color`).
    pub fn resize_attributes(&mut self, new_width: usize, new_height: usize, bg_color: Rgba) {
        let nw = new_width.max(1);
        let nh = new_height.max(1);
        if nw == self.width && nh == self.height {
            return;
        }
        self.push_undo("Attributes");
        let mut out = vec![bg_color; nw * nh];
        let copy_w = nw.min(self.width);
        let copy_h = nh.min(self.height);
        for y in 0..copy_h {
            for x in 0..copy_w {
                out[y * nw + x] = self.pixels[y * self.width + x];
            }
        }
        self.width = nw;
        self.height = nh;
        self.pixels = out;
        self.dirty = true;
    }

    /// Copy a rectangular region `(left..=right, top..=bottom)` clamped to canvas bounds.
    /// Returns `(width, height, pixels)` or `None` if empty.
    pub fn copy_region(
        &self,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> Option<(usize, usize, Vec<Rgba>)> {
        let l = left.min(right).max(0) as usize;
        let t = top.min(bottom).max(0) as usize;
        let r = left.max(right).min(self.width as i32 - 1);
        let b = top.max(bottom).min(self.height as i32 - 1);
        if r < l as i32 || b < t as i32 {
            return None;
        }
        let ru = r as usize;
        let bu = b as usize;
        let cw = ru - l + 1;
        let ch = bu - t + 1;
        let mut buf = Vec::with_capacity(cw * ch);
        for y in t..=bu {
            for x in l..=ru {
                buf.push(self.pixels[y * self.width + x]);
            }
        }
        Some((cw, ch, buf))
    }

    /// Blit a pixel buffer onto the canvas at `(dst_x, dst_y)`.
    /// When `opaque` is false, pixels equal to `transparent_color` are skipped.
    pub fn blit_region(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        src_w: usize,
        src_h: usize,
        src_pixels: &[Rgba],
        opaque: bool,
        transparent_color: Rgba,
    ) {
        if src_w == 0 || src_h == 0 || src_pixels.len() < src_w * src_h {
            return;
        }
        for sy in 0..src_h {
            let dy = dst_y + sy as i32;
            if dy < 0 || dy >= self.height as i32 {
                continue;
            }
            for sx in 0..src_w {
                let dx = dst_x + sx as i32;
                if dx < 0 || dx >= self.width as i32 {
                    continue;
                }
                let px = src_pixels[sy * src_w + sx];
                if opaque || px != transparent_color {
                    self.set_pixel(dx, dy, px);
                }
            }
        }
    }

    /// Draw a 1px alternating dashed rectangle (used for selection / text box marquee).
    pub fn draw_dashed_rect(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color_a: Rgba,
        color_b: Rgba,
        dash_len: i32,
    ) {
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let step = dash_len.max(1);
        for x in left..=right {
            let c = if ((x - left) / step) % 2 == 0 { color_a } else { color_b };
            self.set_pixel(x, top, c);
            self.set_pixel(x, bottom, c);
        }
        for y in top..=bottom {
            let c = if ((y - top) / step) % 2 == 0 { color_a } else { color_b };
            self.set_pixel(left, y, c);
            self.set_pixel(right, y, c);
        }
    }

    /// Draw text at `(x, y)` (top-left of first glyph cell) using the built-in
    /// crisp 5x7 bitmap font. Returns `(width, height)` in pixels.
    pub fn draw_text(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        style: TextStyle,
    ) -> (i32, i32) {
        self.draw_text_clipped(x, y, text, style, None)
    }

    /// Draw text aligned horizontally and vertically inside `(left, top, right, bottom)`
    /// with exact baseline metrics, clipped to the container rectangle.
    /// Returns the computed `TextPlacement` (origin + baseline).
    #[allow(clippy::too_many_arguments)]
    pub fn draw_text_in_rect(
        &mut self,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        text: &str,
        style: TextStyle,
        h_align: TextAlignH,
        v_align: TextAlignV,
        padding_x: i32,
    ) -> TextPlacement {
        let placement = align_text_in_rect_styled(
            left,
            top,
            right,
            bottom,
            text,
            style,
            h_align,
            v_align,
            padding_x,
        );
        self.draw_text_clipped(
            placement.x,
            placement.y,
            text,
            style,
            Some((left, top, right, bottom)),
        );
        placement
    }

    /// Internal text rasterizer with optional clip rectangle `(left, top, right, bottom)`.
    /// Uses the host TrueType text renderer when installed, falling back to 5x7 bitmap glyphs.
    pub fn draw_text_clipped(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        style: TextStyle,
        clip: Option<(i32, i32, i32, i32)>,
    ) -> (i32, i32) {
        let scale = style.scale.max(1) as i32;
        let metrics = TextMetrics::for_scale(style.scale);
        let (measured_w, measured_h) = measure_text_styled(text, style);

        if style.opaque_bg && measured_w > 0 && measured_h > 0 {
            let bg_left = x;
            let bg_top = y;
            let bg_right = x + measured_w.saturating_sub(1);
            let bg_bottom = y + measured_h.saturating_sub(1);
            for py in bg_top..=bg_bottom {
                for px in bg_left..=bg_right {
                    if let Some((cl, ct, cr, cb)) = clip {
                        if px < cl || px > cr || py < ct || py > cb {
                            continue;
                        }
                    }
                    self.set_pixel(px, py, style.bg_color);
                }
            }
        }

        if crate::ported::text_render::has_host_text_renderer() {
            let host_style = host_text_style_for(style);
            let line_h = host_line_height_for(host_style);
            let mut max_line_w = 0i32;
            let mut total_h = 0i32;
            let mut cursor_y = y;

            for raw_line in text.split('\n') {
                let line = raw_line.trim_end_matches('\r');
                let lw = crate::ported::text_render::measure_text_px(line, host_style).max(0);
                max_line_w = max_line_w.max(lw);
                if !line.is_empty() && lw > 0 {
                    let sw = (lw + 8).min(self.width as i32 + 8).max(1) as usize;
                    let sh = (line_h + 4).max(1) as usize;
                    let mut scratch = vec![0u8; sw * sh * 4];
                    crate::ported::text_render::draw_text_rgba32(
                        &mut scratch,
                        sw,
                        0,
                        0,
                        line,
                        style.fg_color.to_bytes(),
                        host_style,
                        sw as i32,
                    );
                    for sy in 0..sh {
                        let py = cursor_y + sy as i32;
                        for sx in 0..sw {
                            let idx = (sy * sw + sx) * 4;
                            let sa = scratch[idx + 3];
                            if sa == 0 {
                                continue;
                            }
                            let px = x + sx as i32;
                            if let Some((cl, ct, cr, cb)) = clip {
                                if px < cl || px > cr || py < ct || py > cb {
                                    continue;
                                }
                            }
                            if let Some(dst) = self.get_pixel(px, py) {
                                let a = sa as u32;
                                let inv = 255 - a;
                                let blended = Rgba {
                                    r: ((scratch[idx] as u32 * a + dst.r as u32 * inv + 127) / 255)
                                        as u8,
                                    g: ((scratch[idx + 1] as u32 * a
                                        + dst.g as u32 * inv
                                        + 127)
                                        / 255) as u8,
                                    b: ((scratch[idx + 2] as u32 * a
                                        + dst.b as u32 * inv
                                        + 127)
                                        / 255) as u8,
                                    a: dst.a.max(sa),
                                };
                                self.set_pixel(px, py, blended);
                            }
                        }
                    }
                    if style.underline {
                        let uy = cursor_y + host_ascent_for(host_style);
                        for ux in x..(x + lw) {
                            for sy in 0..scale {
                                let py = uy + sy;
                                if let Some((cl, ct, cr, cb)) = clip {
                                    if ux < cl || ux > cr || py < ct || py > cb {
                                        continue;
                                    }
                                }
                                self.set_pixel(ux, py, style.fg_color);
                            }
                        }
                    }
                }
                cursor_y += line_h;
                total_h += line_h;
            }
            return (max_line_w, total_h.max(measured_h));
        }

        let mut cursor_x = x;
        let mut cursor_y = y;

        for ch in text.chars() {
            if ch == '\n' {
                cursor_x = x;
                cursor_y += metrics.line_height;
                continue;
            }
            if ch == '\r' {
                continue;
            }
            let glyph = glyph_5x7(ch);
            for (row_idx, &row_bits) in glyph.iter().enumerate() {
                let shear = if style.italic {
                    ((FONT_GLYPH_H as i32 - 1 - row_idx as i32) / 3) * scale
                } else {
                    0
                };
                for col in 0..FONT_GLYPH_W {
                    if (row_bits >> (FONT_GLYPH_W - 1 - col)) & 1 != 0 {
                        let gx = cursor_x + col as i32 * scale + shear;
                        let gy = cursor_y + row_idx as i32 * scale;
                        for sy in 0..scale {
                            for sx in 0..scale {
                                let px = gx + sx;
                                let py = gy + sy;
                                if let Some((cl, ct, cr, cb)) = clip {
                                    if px < cl || px > cr || py < ct || py > cb {
                                        continue;
                                    }
                                }
                                self.set_pixel(px, py, style.fg_color);
                                if style.bold {
                                    let bpx = px + scale;
                                    let in_clip = match clip {
                                        Some((cl, ct, cr, cb)) => {
                                            bpx >= cl && bpx <= cr && py >= ct && py <= cb
                                        }
                                        None => true,
                                    };
                                    if in_clip {
                                        self.set_pixel(bpx, py, style.fg_color);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if style.underline {
                let uy = cursor_y + metrics.ascent;
                for ux in cursor_x..(cursor_x + metrics.advance_x) {
                    for sy in 0..scale {
                        let py = uy + sy;
                        if let Some((cl, ct, cr, cb)) = clip {
                            if ux < cl || ux > cr || py < ct || py > cb {
                                continue;
                            }
                        }
                        self.set_pixel(ux, py, style.fg_color);
                    }
                }
            }
            cursor_x += metrics.advance_x;
        }
        (measured_w, measured_h)
    }
}

/// Base bitmap glyph width in pixels (5x7 pixel font).
pub const FONT_GLYPH_W: usize = 5;
/// Base bitmap glyph height in pixels (5x7 pixel font).
pub const FONT_GLYPH_H: usize = 7;
/// Base horizontal advance per character (5px glyph + 1px gap).
pub const FONT_ADVANCE_X: i32 = 6;
/// Base baseline offset from top of glyph cell (ascent = 6, descent = 1).
pub const FONT_ASCENT: i32 = 6;
/// Base line height including vertical leading.
pub const FONT_LINE_HEIGHT: i32 = 9;

/// Horizontal text alignment inside a container rectangle.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum TextAlignH {
    Left,
    Center,
    Right,
}

/// Vertical text alignment inside a container rectangle.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum TextAlignV {
    Top,
    Middle,
    Bottom,
}

/// Exact integer font metrics for a given integer scale factor.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct TextMetrics {
    pub scale: u32,
    pub glyph_w: i32,
    pub glyph_h: i32,
    pub advance_x: i32,
    pub ascent: i32,
    pub descent: i32,
    pub line_height: i32,
}

impl TextMetrics {
    pub const fn for_scale(scale: u32) -> Self {
        let s = if scale == 0 { 1 } else { scale } as i32;
        Self {
            scale: s as u32,
            glyph_w: FONT_GLYPH_W as i32 * s,
            glyph_h: FONT_GLYPH_H as i32 * s,
            advance_x: FONT_ADVANCE_X * s,
            ascent: FONT_ASCENT * s,
            descent: (FONT_GLYPH_H as i32 - FONT_ASCENT) * s,
            line_height: FONT_LINE_HEIGHT * s,
        }
    }
}

/// Rendering style for bitmap text rasterization.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct TextStyle {
    pub fg_color: Rgba,
    pub bg_color: Rgba,
    pub scale: u32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub opaque_bg: bool,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            fg_color: Rgba::BLACK,
            bg_color: Rgba::WHITE,
            scale: 1,
            bold: false,
            italic: false,
            underline: false,
            opaque_bg: false,
        }
    }
}

/// Computed text origin, dimensions, and exact baseline coordinate.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct TextPlacement {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub baseline_y: i32,
}

fn host_text_style_for(style: TextStyle) -> crate::ported::text_render::TextStyle {
    let scale = style.scale.max(1) as f32;
    crate::ported::text_render::TextStyle::new(
        (11.0 * scale).clamp(8.0, 72.0),
        style.bold,
        style.italic,
        false,
    )
}

fn host_glyph_height_for(host_style: crate::ported::text_render::TextStyle) -> i32 {
    (host_style.size_px.round() as i32).max(8)
}

fn host_line_height_for(host_style: crate::ported::text_render::TextStyle) -> i32 {
    (host_style.size_px * 1.25).ceil() as i32
}

fn host_ascent_for(host_style: crate::ported::text_render::TextStyle) -> i32 {
    ((host_style.size_px * 0.82).round() as i32).max(6)
}

/// Measure pixel `(width, height)` of single-line or multi-line text using the
/// host TrueType renderer when installed, or the built-in 5x7 bitmap font otherwise.
pub fn measure_text_styled(text: &str, style: TextStyle) -> (i32, i32) {
    if crate::ported::text_render::has_host_text_renderer() {
        let host_style = host_text_style_for(style);
        let glyph_h = host_glyph_height_for(host_style);
        let line_h = host_line_height_for(host_style);
        if text.is_empty() {
            return (0, glyph_h);
        }
        let mut max_w = 0i32;
        let mut lines = 0i32;
        for raw_line in text.split('\n') {
            let line = raw_line.trim_end_matches('\r');
            let lw = crate::ported::text_render::measure_text_px(line, host_style).max(0);
            if lw > max_w {
                max_w = lw;
            }
            lines += 1;
        }
        let height = if lines <= 1 {
            glyph_h
        } else {
            (lines - 1) * line_h + glyph_h
        };
        return (max_w, height);
    }
    measure_text_5x7(text, style.scale)
}

/// Measure pixel `(width, height)` of single-line or multi-line text at integer scale.
/// Uses the host TrueType renderer when installed, falling back to 5x7 bitmap metrics.
pub fn measure_text(text: &str, scale: u32) -> (i32, i32) {
    measure_text_styled(
        text,
        TextStyle {
            scale: scale.max(1),
            ..TextStyle::default()
        },
    )
}

fn measure_text_5x7(text: &str, scale: u32) -> (i32, i32) {
    let m = TextMetrics::for_scale(scale);
    if text.is_empty() {
        return (0, m.glyph_h);
    }
    let mut max_cols: i32 = 0;
    let mut cur_cols: i32 = 0;
    let mut lines: i32 = 1;
    for ch in text.chars() {
        if ch == '\n' {
            if cur_cols > max_cols {
                max_cols = cur_cols;
            }
            cur_cols = 0;
            lines += 1;
        } else if ch != '\r' {
            cur_cols += 1;
        }
    }
    if cur_cols > max_cols {
        max_cols = cur_cols;
    }
    let width = if max_cols == 0 {
        0
    } else {
        (max_cols - 1) * m.advance_x + m.glyph_w
    };
    let height = if lines <= 1 {
        m.glyph_h
    } else {
        (lines - 1) * m.line_height + m.glyph_h
    };
    (width, height)
}

/// Compute exact horizontally and vertically aligned origin and baseline for `text`
/// with explicit `TextStyle` inside rectangle `(left, top, right, bottom)` (inclusive).
#[allow(clippy::too_many_arguments)]
pub fn align_text_in_rect_styled(
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    text: &str,
    style: TextStyle,
    h_align: TextAlignH,
    v_align: TextAlignV,
    padding_x: i32,
) -> TextPlacement {
    let (tw, th) = measure_text_styled(text, style);
    let ascent = if crate::ported::text_render::has_host_text_renderer() {
        host_ascent_for(host_text_style_for(style))
    } else {
        TextMetrics::for_scale(style.scale).ascent
    };
    let rect_w = (right - left + 1).max(0);
    let rect_h = (bottom - top + 1).max(0);

    let x = match h_align {
        TextAlignH::Left => left + padding_x,
        TextAlignH::Center => left + (rect_w - tw) / 2,
        TextAlignH::Right => right - padding_x - tw + 1,
    };
    let y = match v_align {
        TextAlignV::Top => top,
        TextAlignV::Middle => top + (rect_h - th) / 2,
        TextAlignV::Bottom => bottom - th + 1,
    };
    TextPlacement {
        x,
        y,
        width: tw,
        height: th,
        baseline_y: y + ascent,
    }
}

/// Compute exact horizontally and vertically aligned origin and baseline for `text`
/// inside rectangle `(left, top, right, bottom)` (inclusive coordinates).
#[allow(clippy::too_many_arguments)]
pub fn align_text_in_rect(
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    text: &str,
    scale: u32,
    h_align: TextAlignH,
    v_align: TextAlignV,
    padding_x: i32,
) -> TextPlacement {
    align_text_in_rect_styled(
        left,
        top,
        right,
        bottom,
        text,
        TextStyle {
            scale: scale.max(1),
            ..TextStyle::default()
        },
        h_align,
        v_align,
        padding_x,
    )
}

/// Built-in crisp 5x7 monochrome bitmap glyphs for ASCII `0x20..=0x7E`.
/// Each `[u8; 7]` stores 7 rows, MSB-aligned in the lower 5 bits (`0b10000` = leftmost pixel).
pub fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x0A, 0x1F, 0x0A, 0x1F, 0x0A, 0x0A],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x04, 0x15, 0x0E, 0x15, 0x04, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '/' => [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x00],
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
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        ';' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '@' => [0x0E, 0x11, 0x01, 0x0D, 0x15, 0x15, 0x0E],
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
        'N' => [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11],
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
        'Y' => [0x11, 0x11, 0x11, 0x0A, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        '\\' => [0x00, 0x10, 0x08, 0x04, 0x02, 0x01, 0x00],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '`' => [0x08, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0D, 0x13, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x09, 0x08, 0x1C, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x11, 0x11],
        'n' => [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x00, 0x0D, 0x13, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0E, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1C, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x00, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        '{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        '~' => [0x00, 0x00, 0x08, 0x15, 0x02, 0x00, 0x00],
        _ => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
    }
}
