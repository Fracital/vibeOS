use std::fmt;

/// RGBA32 pixel used by the MS Paint canvas and BMP codec.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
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

    pub const fn from_bytes(bytes: [u8; 4]) -> Self {
        Self {
            r: bytes[0],
            g: bytes[1],
            b: bytes[2],
            a: bytes[3],
        }
    }
}

/// Classic 28-color Windows Paint palette (2 rows of 14 colors).
pub const CLASSIC_PALETTE_28: [Rgba; 28] = [
    // Top row: dark and primary tones
    Rgba::rgb(0, 0, 0),       // 0: Black
    Rgba::rgb(128, 128, 128), // 1: Dark Gray
    Rgba::rgb(128, 0, 0),     // 2: Dark Red
    Rgba::rgb(128, 128, 0),   // 3: Olive
    Rgba::rgb(0, 128, 0),     // 4: Dark Green
    Rgba::rgb(0, 128, 128),   // 5: Teal
    Rgba::rgb(0, 0, 128),     // 6: Navy
    Rgba::rgb(128, 0, 128),   // 7: Purple
    Rgba::rgb(128, 128, 64),  // 8: Khaki
    Rgba::rgb(0, 64, 64),     // 9: Pine
    Rgba::rgb(0, 128, 255),   // 10: Medium Blue
    Rgba::rgb(0, 64, 128),    // 11: Slate Blue
    Rgba::rgb(64, 0, 255),    // 12: Indigo
    Rgba::rgb(128, 64, 0),    // 13: Brown
    // Bottom row: light and bright tones
    Rgba::rgb(255, 255, 255), // 14: White
    Rgba::rgb(192, 192, 192), // 15: Light Gray
    Rgba::rgb(255, 0, 0),     // 16: Red
    Rgba::rgb(255, 255, 0),   // 17: Yellow
    Rgba::rgb(0, 255, 0),     // 18: Lime
    Rgba::rgb(0, 255, 255),   // 19: Cyan
    Rgba::rgb(0, 0, 255),     // 20: Blue
    Rgba::rgb(255, 0, 255),   // 21: Magenta
    Rgba::rgb(255, 255, 128), // 22: Pale Yellow
    Rgba::rgb(0, 255, 128),   // 23: Mint Green
    Rgba::rgb(128, 255, 255), // 24: Light Cyan
    Rgba::rgb(128, 128, 255), // 25: Periwinkle
    Rgba::rgb(255, 0, 128),   // 26: Hot Pink
    Rgba::rgb(255, 128, 64),  // 27: Orange
];

/// Brush tip shapes available in classic MS Paint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrushShape {
    Circle,
    Square,
    SlashRight,
    SlashLeft,
}

/// Fill and outline mode for geometric shape tools.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShapeStyle {
    Outline,
    FillAndOutline,
    FillOnly,
}

/// Active drawing tool in `MsPaintEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaintTool {
    Pencil,
    Brush {
        radius: u32,
        shape: BrushShape,
    },
    Eraser {
        size: u32,
    },
    FillBucket,
    Eyedropper,
    Line {
        thickness: u32,
    },
    Rect {
        style: ShapeStyle,
        thickness: u32,
    },
    Ellipse {
        style: ShapeStyle,
        thickness: u32,
    },
    RoundedRect {
        style: ShapeStyle,
        thickness: u32,
        corner_radius: u32,
    },
    RectSelect,
}

/// Floating rectangular selection buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaintSelection {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<Rgba>,
    pub transparent_bg: bool,
}

/// Saved canvas state for multi-level Undo/Redo.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CanvasSnapshot {
    width: u32,
    height: u32,
    pixels: Vec<Rgba>,
}

/// Supported BMP bit depths for encoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BmpBitDepth {
    Bpp8,
    Bpp24,
    Bpp32,
}

/// Errors produced when decoding a BMP image.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BmpError {
    TruncatedData,
    InvalidMagic,
    UnsupportedHeaderSize(u32),
    InvalidDimensions(i32, i32),
    UnsupportedBitDepth(u16),
    UnsupportedCompression(u32),
    InvalidPalette,
    InvalidPixelOffset,
}

impl fmt::Display for BmpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedData => write!(f, "BMP data is truncated"),
            Self::InvalidMagic => write!(f, "BMP signature is not BM"),
            Self::UnsupportedHeaderSize(sz) => write!(f, "unsupported BMP DIB header size: {sz}"),
            Self::InvalidDimensions(w, h) => write!(f, "invalid BMP dimensions: {w}x{h}"),
            Self::UnsupportedBitDepth(bpp) => write!(f, "unsupported BMP bit depth: {bpp}"),
            Self::UnsupportedCompression(c) => write!(f, "unsupported BMP compression: {c}"),
            Self::InvalidPalette => write!(f, "invalid or truncated BMP palette"),
            Self::InvalidPixelOffset => write!(f, "invalid BMP pixel data offset"),
        }
    }
}

/// Stateful MS Paint / Paintbrush engine (`mspaint.exe` / `pbrush.exe`).
#[derive(Debug, Clone)]
pub struct MsPaintEngine {
    width: u32,
    height: u32,
    pixels: Vec<Rgba>,
    pub palette: [Rgba; 28],
    pub fg_color: Rgba,
    pub bg_color: Rgba,
    pub active_tool: PaintTool,
    selection: Option<PaintSelection>,
    clipboard: Option<PaintSelection>,
    undo_stack: Vec<CanvasSnapshot>,
    redo_stack: Vec<CanvasSnapshot>,
    max_undo: usize,
}

impl MsPaintEngine {
    /// Creates a new canvas filled with white background and black foreground.
    pub fn new(width: u32, height: u32) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        let bg = CLASSIC_PALETTE_28[14]; // White
        let fg = CLASSIC_PALETTE_28[0]; // Black
        Self {
            width: w,
            height: h,
            pixels: vec![bg; (w as usize).saturating_mul(h as usize)],
            palette: CLASSIC_PALETTE_28,
            fg_color: fg,
            bg_color: bg,
            active_tool: PaintTool::Pencil,
            selection: None,
            clipboard: None,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            max_undo: 32,
        }
    }

    /// Creates an engine initialized from a decoded BMP file.
    pub fn from_bmp(data: &[u8]) -> Result<Self, BmpError> {
        let (width, height, pixels) = decode_bmp(data)?;
        let mut engine = Self::new(width, height);
        engine.pixels = pixels;
        Ok(engine)
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn pixels(&self) -> &[Rgba] {
        &self.pixels
    }

    pub fn set_max_undo(&mut self, max_undo: usize) {
        self.max_undo = max_undo.max(1);
        while self.undo_stack.len() > self.max_undo {
            self.undo_stack.remove(0);
        }
    }

    pub fn set_fg_palette(&mut self, index: usize) -> bool {
        if let Some(&color) = self.palette.get(index) {
            self.fg_color = color;
            true
        } else {
            false
        }
    }

    pub fn set_bg_palette(&mut self, index: usize) -> bool {
        if let Some(&color) = self.palette.get(index) {
            self.bg_color = color;
            true
        } else {
            false
        }
    }

    pub fn swap_colors(&mut self) {
        std::mem::swap(&mut self.fg_color, &mut self.bg_color);
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> Option<Rgba> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        self.pixels.get(idx).copied()
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        if let Some(slot) = self.pixels.get_mut(idx) {
            *slot = color;
        }
    }

    /// Saves the current canvas to the undo stack and clears redo history.
    pub fn push_undo(&mut self) {
        let snap = CanvasSnapshot {
            width: self.width,
            height: self.height,
            pixels: self.pixels.clone(),
        };
        if self.undo_stack.len() >= self.max_undo {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(snap);
        self.redo_stack.clear();
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        let current = CanvasSnapshot {
            width: self.width,
            height: self.height,
            pixels: std::mem::replace(&mut self.pixels, prev.pixels),
        };
        self.width = prev.width;
        self.height = prev.height;
        self.selection = None;
        self.redo_stack.push(current);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        let current = CanvasSnapshot {
            width: self.width,
            height: self.height,
            pixels: std::mem::replace(&mut self.pixels, next.pixels),
        };
        self.width = next.width;
        self.height = next.height;
        self.selection = None;
        self.undo_stack.push(current);
        true
    }

    /// Resizes the canvas, preserving overlapping pixels and filling new areas with `bg_color`.
    pub fn resize_canvas(&mut self, new_width: u32, new_height: u32) {
        let nw = new_width.max(1);
        let nh = new_height.max(1);
        self.commit_selection();
        self.push_undo();
        let mut new_pixels = vec![self.bg_color; (nw as usize).saturating_mul(nh as usize)];
        let copy_w = self.width.min(nw) as usize;
        let copy_h = self.height.min(nh) as usize;
        for y in 0..copy_h {
            let src_off = y * (self.width as usize);
            let dst_off = y * (nw as usize);
            new_pixels[dst_off..dst_off + copy_w]
                .copy_from_slice(&self.pixels[src_off..src_off + copy_w]);
        }
        self.width = nw;
        self.height = nh;
        self.pixels = new_pixels;
    }

    pub fn clear(&mut self) {
        self.selection = None;
        self.push_undo();
        self.pixels.fill(self.bg_color);
    }

    fn draw_color(&self, use_bg: bool) -> Rgba {
        if use_bg {
            self.bg_color
        } else {
            self.fg_color
        }
    }

    fn alt_color(&self, use_bg: bool) -> Rgba {
        if use_bg {
            self.fg_color
        } else {
            self.bg_color
        }
    }

    /// Draws a single 1px pencil dot.
    pub fn pencil_dot(&mut self, x: i32, y: i32, use_bg: bool) {
        self.commit_selection();
        self.push_undo();
        let c = self.draw_color(use_bg);
        self.set_pixel(x, y, c);
    }

    /// Draws a 1px Bresenham pencil stroke.
    pub fn pencil_stroke(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, use_bg: bool) {
        self.commit_selection();
        self.push_undo();
        let c = self.draw_color(use_bg);
        self.plot_line_raw(x0, y0, x1, y1, 1, c);
    }

    /// Stamps a brush dab at `(cx, cy)` without pushing undo.
    fn stamp_brush_raw(&mut self, cx: i32, cy: i32, radius: u32, shape: BrushShape, color: Rgba) {
        let r = radius as i32;
        if r <= 0 {
            self.set_pixel(cx, cy, color);
            return;
        }
        match shape {
            BrushShape::Circle => {
                let r2 = r * r;
                for dy in -r..=r {
                    for dx in -r..=r {
                        if dx * dx + dy * dy <= r2 {
                            self.set_pixel(cx + dx, cy + dy, color);
                        }
                    }
                }
            }
            BrushShape::Square => {
                for dy in -r..=r {
                    for dx in -r..=r {
                        self.set_pixel(cx + dx, cy + dy, color);
                    }
                }
            }
            BrushShape::SlashRight => {
                for d in -r..=r {
                    self.set_pixel(cx + d, cy - d, color);
                }
            }
            BrushShape::SlashLeft => {
                for d in -r..=r {
                    self.set_pixel(cx + d, cy + d, color);
                }
            }
        }
    }

    /// Draws a brush stroke between two points.
    pub fn brush_stroke(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        radius: u32,
        shape: BrushShape,
        use_bg: bool,
    ) {
        self.commit_selection();
        self.push_undo();
        let c = self.draw_color(use_bg);
        for (px, py) in bresenham_points(x0, y0, x1, y1) {
            self.stamp_brush_raw(px, py, radius, shape, c);
        }
    }

    /// Erases along a stroke using a square eraser filled with `bg_color`.
    pub fn eraser_stroke(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, size: u32) {
        self.commit_selection();
        self.push_undo();
        let half = (size.max(1) / 2) as i32;
        let bg = self.bg_color;
        for (px, py) in bresenham_points(x0, y0, x1, y1) {
            for dy in -half..=half {
                for dx in -half..=half {
                    self.set_pixel(px + dx, py + dy, bg);
                }
            }
        }
    }

    /// Samples the pixel at `(x, y)` and updates foreground (or background) color.
    pub fn eyedropper(&mut self, x: i32, y: i32, set_bg: bool) -> Option<Rgba> {
        let color = self.get_pixel(x, y)?;
        if set_bg {
            self.bg_color = color;
        } else {
            self.fg_color = color;
        }
        Some(color)
    }

    /// Iterative scanline flood-fill (non-recursive) starting at `(start_x, start_y)`.
    /// Returns the number of pixels filled.
    pub fn fill_bucket(&mut self, start_x: i32, start_y: i32, use_bg: bool) -> usize {
        self.commit_selection();
        let Some(target) = self.get_pixel(start_x, start_y) else {
            return 0;
        };
        let replacement = self.draw_color(use_bg);
        if target == replacement {
            return 0;
        }
        self.push_undo();

        let w = self.width as i32;
        let h = self.height as i32;
        let mut stack: Vec<(i32, i32)> = Vec::new();
        stack.push((start_x, start_y));
        let mut filled = 0usize;

        while let Some((sx, y)) = stack.pop() {
            if y < 0 || y >= h || sx < 0 || sx >= w {
                continue;
            }
            if self.get_pixel(sx, y) != Some(target) {
                continue;
            }
            // Scan left to find span start.
            let mut left = sx;
            while left > 0 && self.get_pixel(left - 1, y) == Some(target) {
                left -= 1;
            }
            // Scan right, filling pixels and queueing adjacent scanlines.
            let mut right = sx;
            while right + 1 < w && self.get_pixel(right + 1, y) == Some(target) {
                right += 1;
            }

            let row_off = (y as usize) * (self.width as usize);
            for x in left..=right {
                self.pixels[row_off + x as usize] = replacement;
                filled += 1;
            }

            for ny in [y - 1, y + 1] {
                if ny < 0 || ny >= h {
                    continue;
                }
                let mut in_span = false;
                for x in left..=right {
                    let matches = self.get_pixel(x, ny) == Some(target);
                    if matches && !in_span {
                        stack.push((x, ny));
                        in_span = true;
                    } else if !matches {
                        in_span = false;
                    }
                }
            }
        }

        filled
    }

    fn plot_line_raw(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        thickness: u32,
        color: Rgba,
    ) {
        let radius = thickness.saturating_sub(1) / 2;
        for (px, py) in bresenham_points(x0, y0, x1, y1) {
            if radius == 0 {
                self.set_pixel(px, py, color);
            } else {
                self.stamp_brush_raw(px, py, radius, BrushShape::Circle, color);
            }
        }
    }

    /// Draws a Bresenham line between `(x0, y0)` and `(x1, y1)`.
    pub fn draw_line(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        thickness: u32,
        use_bg: bool,
    ) {
        self.commit_selection();
        self.push_undo();
        let c = self.draw_color(use_bg);
        self.plot_line_raw(x0, y0, x1, y1, thickness.max(1), c);
    }

    /// Draws an axis-aligned rectangle with outline, fill, or both.
    pub fn draw_rect(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        style: ShapeStyle,
        thickness: u32,
        use_bg: bool,
    ) {
        self.commit_selection();
        self.push_undo();
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let outline = self.draw_color(use_bg);
        let fill = match style {
            ShapeStyle::FillOnly => outline,
            ShapeStyle::FillAndOutline => self.alt_color(use_bg),
            ShapeStyle::Outline => outline,
        };

        if matches!(style, ShapeStyle::FillOnly | ShapeStyle::FillAndOutline) {
            for y in top..=bottom {
                for x in left..=right {
                    self.set_pixel(x, y, fill);
                }
            }
        }

        if matches!(style, ShapeStyle::Outline | ShapeStyle::FillAndOutline) {
            let t = thickness.max(1) as i32;
            for step in 0..t {
                let l = left + step;
                let r = right - step;
                let tp = top + step;
                let bt = bottom - step;
                if l > r || tp > bt {
                    break;
                }
                for x in l..=r {
                    self.set_pixel(x, tp, outline);
                    self.set_pixel(x, bt, outline);
                }
                for y in tp..=bt {
                    self.set_pixel(l, y, outline);
                    self.set_pixel(r, y, outline);
                }
            }
        }
    }

    /// Draws an ellipse using the integer midpoint ellipse algorithm.
    pub fn draw_ellipse(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        style: ShapeStyle,
        thickness: u32,
        use_bg: bool,
    ) {
        self.commit_selection();
        self.push_undo();

        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let cx = (left + right) / 2;
        let cy = (top + bottom) / 2;
        let rx = ((right - left) / 2).max(0) as i64;
        let ry = ((bottom - top) / 2).max(0) as i64;

        let outline = self.draw_color(use_bg);
        let fill = match style {
            ShapeStyle::FillOnly => outline,
            ShapeStyle::FillAndOutline => self.alt_color(use_bg),
            ShapeStyle::Outline => outline,
        };

        if rx == 0 && ry == 0 {
            self.set_pixel(cx, cy, outline);
            return;
        }
        if rx == 0 {
            self.plot_line_raw(cx, top, cx, bottom, thickness.max(1), outline);
            return;
        }
        if ry == 0 {
            self.plot_line_raw(left, cy, right, cy, thickness.max(1), outline);
            return;
        }

        let boundary = midpoint_ellipse_quadrant(rx, ry);

        if matches!(style, ShapeStyle::FillOnly | ShapeStyle::FillAndOutline) {
            // Track max x for each y in the first quadrant to draw filled horizontal spans.
            let mut max_x_for_y = vec![0i32; (ry as usize) + 1];
            for &(ex, ey) in &boundary {
                let uy = ey as usize;
                if uy < max_x_for_y.len() && (ex as i32) > max_x_for_y[uy] {
                    max_x_for_y[uy] = ex as i32;
                }
            }
            for (dy, &span_x) in max_x_for_y.iter().enumerate() {
                let dy_i = dy as i32;
                for px in (cx - span_x)..=(cx + span_x) {
                    self.set_pixel(px, cy + dy_i, fill);
                    self.set_pixel(px, cy - dy_i, fill);
                }
            }
        }

        if matches!(style, ShapeStyle::Outline | ShapeStyle::FillAndOutline) {
            let radius = thickness.saturating_sub(1) / 2;
            for &(ex, ey) in &boundary {
                let ex_i = ex as i32;
                let ey_i = ey as i32;
                let pts = [
                    (cx + ex_i, cy + ey_i),
                    (cx - ex_i, cy + ey_i),
                    (cx + ex_i, cy - ey_i),
                    (cx - ex_i, cy - ey_i),
                ];
                for (px, py) in pts {
                    if radius == 0 {
                        self.set_pixel(px, py, outline);
                    } else {
                        self.stamp_brush_raw(px, py, radius, BrushShape::Circle, outline);
                    }
                }
            }
        }
    }

    /// Draws a rounded rectangle with the given corner radius.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_rounded_rect(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        corner_radius: u32,
        style: ShapeStyle,
        thickness: u32,
        use_bg: bool,
    ) {
        self.commit_selection();
        self.push_undo();

        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let max_r = ((right - left) / 2).min((bottom - top) / 2).max(0) as u32;
        let r = corner_radius.min(max_r) as i32;

        let outline = self.draw_color(use_bg);
        let fill = match style {
            ShapeStyle::FillOnly => outline,
            ShapeStyle::FillAndOutline => self.alt_color(use_bg),
            ShapeStyle::Outline => outline,
        };

        let r2 = (r as i64) * (r as i64);

        if matches!(style, ShapeStyle::FillOnly | ShapeStyle::FillAndOutline) {
            for y in top..=bottom {
                for x in left..=right {
                    if point_in_rounded_rect(x, y, left, top, right, bottom, r, r2) {
                        self.set_pixel(x, y, fill);
                    }
                }
            }
        }

        if matches!(style, ShapeStyle::Outline | ShapeStyle::FillAndOutline) {
            let radius = thickness.saturating_sub(1) / 2;
            // Straight edges
            self.plot_line_raw(left + r, top, right - r, top, thickness.max(1), outline);
            self.plot_line_raw(
                left + r,
                bottom,
                right - r,
                bottom,
                thickness.max(1),
                outline,
            );
            self.plot_line_raw(left, top + r, left, bottom - r, thickness.max(1), outline);
            self.plot_line_raw(right, top + r, right, bottom - r, thickness.max(1), outline);

            // Corner arcs using midpoint ellipse with rx = ry = r
            if r > 0 {
                let arc = midpoint_ellipse_quadrant(r as i64, r as i64);
                for &(ax, ay) in &arc {
                    let dx = ax as i32;
                    let dy = ay as i32;
                    let corners = [
                        (left + r - dx, top + r - dy),     // top-left
                        (right - r + dx, top + r - dy),    // top-right
                        (left + r - dx, bottom - r + dy),  // bottom-left
                        (right - r + dx, bottom - r + dy), // bottom-right
                    ];
                    for (px, py) in corners {
                        if radius == 0 {
                            self.set_pixel(px, py, outline);
                        } else {
                            self.stamp_brush_raw(px, py, radius, BrushShape::Circle, outline);
                        }
                    }
                }
            }
        }
    }

    /// Selects a rectangular region on the canvas into a floating selection.
    pub fn select_rect(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        self.commit_selection();
        let x0 = x.clamp(0, self.width as i32);
        let y0 = y.clamp(0, self.height as i32);
        let x1 = (x.saturating_add(width as i32)).clamp(0, self.width as i32);
        let y1 = (y.saturating_add(height as i32)).clamp(0, self.height as i32);
        if x1 <= x0 || y1 <= y0 {
            return false;
        }
        let sw = (x1 - x0) as u32;
        let sh = (y1 - y0) as u32;
        let mut buf = Vec::with_capacity((sw as usize) * (sh as usize));
        for py in y0..y1 {
            for px in x0..x1 {
                buf.push(self.get_pixel(px, py).unwrap_or(self.bg_color));
            }
        }
        self.push_undo();
        // Lift selected area off canvas by clearing source to bg_color.
        for py in y0..y1 {
            for px in x0..x1 {
                self.set_pixel(px, py, self.bg_color);
            }
        }
        self.selection = Some(PaintSelection {
            x: x0,
            y: y0,
            width: sw,
            height: sh,
            pixels: buf,
            transparent_bg: false,
        });
        true
    }

    pub fn selection(&self) -> Option<&PaintSelection> {
        self.selection.as_ref()
    }

    pub fn move_selection(&mut self, new_x: i32, new_y: i32) -> bool {
        if let Some(sel) = &mut self.selection {
            sel.x = new_x;
            sel.y = new_y;
            true
        } else {
            false
        }
    }

    /// Stamps the active floating selection back onto the canvas.
    pub fn commit_selection(&mut self) {
        let Some(sel) = self.selection.take() else {
            return;
        };
        for sy in 0..sel.height {
            for sx in 0..sel.width {
                let color = sel.pixels[(sy as usize) * (sel.width as usize) + (sx as usize)];
                if sel.transparent_bg && color == self.bg_color {
                    continue;
                }
                self.set_pixel(sel.x + sx as i32, sel.y + sy as i32, color);
            }
        }
    }

    /// Copies the active selection (or whole canvas if none) to the internal clipboard.
    pub fn copy_selection(&mut self) -> bool {
        if let Some(sel) = &self.selection {
            self.clipboard = Some(sel.clone());
            true
        } else {
            self.clipboard = Some(PaintSelection {
                x: 0,
                y: 0,
                width: self.width,
                height: self.height,
                pixels: self.pixels.clone(),
                transparent_bg: false,
            });
            true
        }
    }

    /// Cuts the active selection to the clipboard and removes it from the canvas.
    pub fn cut_selection(&mut self) -> bool {
        let Some(sel) = self.selection.take() else {
            return false;
        };
        self.clipboard = Some(sel);
        true
    }

    /// Pastes the clipboard as a new floating selection at `(x, y)`.
    pub fn paste_clipboard(&mut self, x: i32, y: i32) -> bool {
        let Some(mut clip) = self.clipboard.clone() else {
            return false;
        };
        self.commit_selection();
        self.push_undo();
        clip.x = x;
        clip.y = y;
        self.selection = Some(clip);
        true
    }

    /// Flips the active selection horizontally, or the full canvas if no selection is active.
    pub fn flip_horizontal(&mut self) {
        if let Some(sel) = &mut self.selection {
            flip_buffer_h(sel.width as usize, sel.height as usize, &mut sel.pixels);
        } else {
            self.push_undo();
            flip_buffer_h(self.width as usize, self.height as usize, &mut self.pixels);
        }
    }

    /// Flips the active selection vertically, or the full canvas if no selection is active.
    pub fn flip_vertical(&mut self) {
        if let Some(sel) = &mut self.selection {
            flip_buffer_v(sel.width as usize, sel.height as usize, &mut sel.pixels);
        } else {
            self.push_undo();
            flip_buffer_v(self.width as usize, self.height as usize, &mut self.pixels);
        }
    }

    /// Rotates the active selection (or entire canvas) 90 degrees clockwise.
    pub fn rotate_90_cw(&mut self) {
        if let Some(sel) = &mut self.selection {
            let (nw, nh, rotated) =
                rotate_buffer_90_cw(sel.width as usize, sel.height as usize, &sel.pixels);
            sel.width = nw as u32;
            sel.height = nh as u32;
            sel.pixels = rotated;
        } else {
            self.push_undo();
            let (nw, nh, rotated) =
                rotate_buffer_90_cw(self.width as usize, self.height as usize, &self.pixels);
            self.width = nw as u32;
            self.height = nh as u32;
            self.pixels = rotated;
        }
    }

    /// Inverts RGB channels of the active selection, or the entire canvas if none is active.
    pub fn invert_colors(&mut self) {
        if let Some(sel) = &mut self.selection {
            for px in &mut sel.pixels {
                *px = px.invert();
            }
        } else {
            self.push_undo();
            for px in &mut self.pixels {
                *px = px.invert();
            }
        }
    }

    /// Encodes the canvas (including any committed pixels) as a Windows BMP file.
    pub fn encode_bmp(&self, bit_depth: BmpBitDepth) -> Vec<u8> {
        encode_bmp_rgba(self.width, self.height, &self.pixels, bit_depth)
    }
}

fn flip_buffer_h(w: usize, h: usize, buf: &mut [Rgba]) {
    for y in 0..h {
        let row = &mut buf[y * w..(y + 1) * w];
        row.reverse();
    }
}

fn flip_buffer_v(w: usize, h: usize, buf: &mut [Rgba]) {
    for y in 0..(h / 2) {
        let top = y * w;
        let bot = (h - 1 - y) * w;
        for x in 0..w {
            buf.swap(top + x, bot + x);
        }
    }
}

fn rotate_buffer_90_cw(w: usize, h: usize, buf: &[Rgba]) -> (usize, usize, Vec<Rgba>) {
    let nw = h;
    let nh = w;
    let mut out = vec![Rgba::rgb(0, 0, 0); nw * nh];
    for y in 0..h {
        for x in 0..w {
            let dst_x = h - 1 - y;
            let dst_y = x;
            out[dst_y * nw + dst_x] = buf[y * w + x];
        }
    }
    (nw, nh, out)
}

fn point_in_rounded_rect(
    x: i32,
    y: i32,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    r: i32,
    r2: i64,
) -> bool {
    if x < left || x > right || y < top || y > bottom {
        return false;
    }
    if r <= 0 {
        return true;
    }
    if x < left + r && y < top + r {
        let dx = (left + r - x) as i64;
        let dy = (top + r - y) as i64;
        return dx * dx + dy * dy <= r2;
    }
    if x > right - r && y < top + r {
        let dx = (x - (right - r)) as i64;
        let dy = (top + r - y) as i64;
        return dx * dx + dy * dy <= r2;
    }
    if x < left + r && y > bottom - r {
        let dx = (left + r - x) as i64;
        let dy = (y - (bottom - r)) as i64;
        return dx * dx + dy * dy <= r2;
    }
    if x > right - r && y > bottom - r {
        let dx = (x - (right - r)) as i64;
        let dy = (y - (bottom - r)) as i64;
        return dx * dx + dy * dy <= r2;
    }
    true
}

/// Classic integer Bresenham line point generator.
pub fn bresenham_points(x0: i32, y0: i32, x1: i32, y1: i32) -> Vec<(i32, i32)> {
    let mut points = Vec::new();
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let mut x = x0;
    let mut y = y0;

    loop {
        points.push((x, y));
        if x == x1 && y == y1 {
            break;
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
    }
    points
}

/// Integer midpoint ellipse algorithm returning first-quadrant `(x, y)` coordinates.
fn midpoint_ellipse_quadrant(rx: i64, ry: i64) -> Vec<(i64, i64)> {
    let mut pts = Vec::new();
    let rx2 = rx * rx;
    let ry2 = ry * ry;
    let two_rx2 = 2 * rx2;
    let two_ry2 = 2 * ry2;

    let mut x: i64 = 0;
    let mut y: i64 = ry;
    let mut px: i64 = 0;
    let mut py: i64 = two_rx2 * y;

    // Region 1
    let mut d1 = ry2 - (rx2 * ry) + (rx2 / 4);
    while px < py {
        pts.push((x, y));
        x += 1;
        px += two_ry2;
        if d1 < 0 {
            d1 += ry2 + px;
        } else {
            y -= 1;
            py -= two_rx2;
            d1 += ry2 + px - py;
        }
    }

    // Region 2
    let mut d2 = ry2 * (2 * x + 1) * (2 * x + 1) / 4 + rx2 * (y - 1) * (y - 1) - rx2 * ry2;
    while y >= 0 {
        pts.push((x, y));
        y -= 1;
        py -= two_rx2;
        if d2 > 0 {
            d2 += rx2 - py;
        } else {
            x += 1;
            px += two_ry2;
            d2 += rx2 - py + px;
        }
    }

    pts
}

/// Encodes an RGBA32 pixel buffer into an exact Windows BMP (`BM`) file (8bpp, 24bpp, or 32bpp).
pub fn encode_bmp_rgba(width: u32, height: u32, pixels: &[Rgba], bit_depth: BmpBitDepth) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    assert_eq!(pixels.len(), w * h, "pixel buffer size must match width*height");

    match bit_depth {
        BmpBitDepth::Bpp24 => {
            let row_bytes = w * 3;
            let stride = (row_bytes + 3) & !3;
            let image_size = stride * h;
            let pixel_offset = 14 + 40;
            let file_size = pixel_offset + image_size;
            let mut out = Vec::with_capacity(file_size);

            write_bmp_headers(&mut out, file_size as u32, pixel_offset as u32, width, height, 24, image_size as u32, 0);
            let pad = stride - row_bytes;
            for y in (0..h).rev() {
                let row_start = y * w;
                for x in 0..w {
                    let p = pixels[row_start + x];
                    out.push(p.b);
                    out.push(p.g);
                    out.push(p.r);
                }
                for _ in 0..pad {
                    out.push(0);
                }
            }
            out
        }
        BmpBitDepth::Bpp32 => {
            let image_size = w * h * 4;
            let pixel_offset = 14 + 40;
            let file_size = pixel_offset + image_size;
            let mut out = Vec::with_capacity(file_size);

            write_bmp_headers(&mut out, file_size as u32, pixel_offset as u32, width, height, 32, image_size as u32, 0);
            for y in (0..h).rev() {
                let row_start = y * w;
                for x in 0..w {
                    let p = pixels[row_start + x];
                    out.push(p.b);
                    out.push(p.g);
                    out.push(p.r);
                    out.push(p.a);
                }
            }
            out
        }
        BmpBitDepth::Bpp8 => {
            let palette = build_8bpp_palette(pixels);
            let palette_bytes = palette.len() * 4;
            let stride = (w + 3) & !3;
            let image_size = stride * h;
            let pixel_offset = 14 + 40 + palette_bytes;
            let file_size = pixel_offset + image_size;
            let mut out = Vec::with_capacity(file_size);

            write_bmp_headers(
                &mut out,
                file_size as u32,
                pixel_offset as u32,
                width,
                height,
                8,
                image_size as u32,
                palette.len() as u32,
            );
            for c in &palette {
                out.push(c.b);
                out.push(c.g);
                out.push(c.r);
                out.push(0);
            }
            let pad = stride - w;
            for y in (0..h).rev() {
                let row_start = y * w;
                for x in 0..w {
                    let idx = nearest_palette_index(&palette, pixels[row_start + x]);
                    out.push(idx);
                }
                for _ in 0..pad {
                    out.push(0);
                }
            }
            out
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn write_bmp_headers(
    out: &mut Vec<u8>,
    file_size: u32,
    pixel_offset: u32,
    width: u32,
    height: u32,
    bpp: u16,
    image_size: u32,
    colors_used: u32,
) {
    // BITMAPFILEHEADER (14 bytes)
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&file_size.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&pixel_offset.to_le_bytes());

    // BITMAPINFOHEADER (40 bytes)
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    out.extend_from_slice(&bpp.to_le_bytes()); // biBitCount
    out.extend_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    out.extend_from_slice(&image_size.to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI X
    out.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI Y
    out.extend_from_slice(&colors_used.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant
}

fn build_8bpp_palette(pixels: &[Rgba]) -> Vec<Rgba> {
    let mut unique: Vec<Rgba> = Vec::new();
    for &p in pixels {
        let opaque = Rgba::rgb(p.r, p.g, p.b);
        if !unique.contains(&opaque) {
            unique.push(opaque);
            if unique.len() > 256 {
                break;
            }
        }
    }
    if unique.len() <= 256 {
        if unique.is_empty() {
            unique.push(Rgba::rgb(0, 0, 0));
        }
        return unique;
    }

    // Fallback 256-color palette: 6x6x6 RGB cube (216) + 28 classic Paint colors + 12 grays.
    let mut pal = Vec::with_capacity(256);
    for &c in &CLASSIC_PALETTE_28 {
        if !pal.contains(&c) {
            pal.push(c);
        }
    }
    let levels = [0u8, 51, 102, 153, 204, 255];
    for &r in &levels {
        for &g in &levels {
            for &b in &levels {
                if pal.len() == 256 {
                    return pal;
                }
                let c = Rgba::rgb(r, g, b);
                if !pal.contains(&c) {
                    pal.push(c);
                }
            }
        }
    }
    while pal.len() < 256 {
        let v = ((pal.len() - 216) * 6).min(255) as u8;
        pal.push(Rgba::rgb(v, v, v));
    }
    pal
}

fn nearest_palette_index(palette: &[Rgba], color: Rgba) -> u8 {
    let mut best_idx = 0usize;
    let mut best_dist = u32::MAX;
    for (i, &c) in palette.iter().enumerate() {
        if c.r == color.r && c.g == color.g && c.b == color.b {
            return i as u8;
        }
        let dr = c.r as i32 - color.r as i32;
        let dg = c.g as i32 - color.g as i32;
        let db = c.b as i32 - color.b as i32;
        let dist = (dr * dr + dg * dg + db * db) as u32;
        if dist < best_dist {
            best_dist = dist;
            best_idx = i;
        }
    }
    best_idx as u8
}

/// Decodes a Windows BMP (`BM`) file (8bpp, 24bpp, or 32bpp, bottom-up or top-down) into RGBA32.
pub fn decode_bmp(data: &[u8]) -> Result<(u32, u32, Vec<Rgba>), BmpError> {
    if data.len() < 54 {
        return Err(BmpError::TruncatedData);
    }
    if &data[0..2] != b"BM" {
        return Err(BmpError::InvalidMagic);
    }

    let pixel_offset = read_u32_le(data, 10)? as usize;
    let dib_size = read_u32_le(data, 14)?;
    if dib_size < 40 {
        return Err(BmpError::UnsupportedHeaderSize(dib_size));
    }
    if 14usize.saturating_add(dib_size as usize) > data.len() {
        return Err(BmpError::TruncatedData);
    }

    let raw_w = read_i32_le(data, 18)?;
    let raw_h = read_i32_le(data, 22)?;
    if raw_w <= 0 || raw_h == 0 || raw_h == i32::MIN {
        return Err(BmpError::InvalidDimensions(raw_w, raw_h));
    }
    let top_down = raw_h < 0;
    let width = raw_w as u32;
    let height = raw_h.unsigned_abs();

    let bpp = read_u16_le(data, 28)?;
    let compression = read_u32_le(data, 30)?;
    let colors_used = read_u32_le(data, 46)?;

    if compression != 0 {
        return Err(BmpError::UnsupportedCompression(compression));
    }
    if pixel_offset > data.len() {
        return Err(BmpError::InvalidPixelOffset);
    }

    let w = width as usize;
    let h = height as usize;
    let total_pixels = w.checked_mul(h).ok_or(BmpError::InvalidDimensions(raw_w, raw_h))?;
    let mut pixels = vec![Rgba::rgb(0, 0, 0); total_pixels];

    match bpp {
        8 => {
            let pal_offset = 14usize + (dib_size as usize);
            let pal_count = if colors_used == 0 { 256 } else { colors_used as usize };
            if pal_count == 0 || pal_count > 256 {
                return Err(BmpError::InvalidPalette);
            }
            let pal_end = pal_offset
                .checked_add(pal_count * 4)
                .ok_or(BmpError::InvalidPalette)?;
            if pal_end > data.len() || pal_end > pixel_offset {
                return Err(BmpError::InvalidPalette);
            }
            let mut palette = Vec::with_capacity(pal_count);
            for i in 0..pal_count {
                let off = pal_offset + i * 4;
                palette.push(Rgba::rgb(data[off + 2], data[off + 1], data[off]));
            }
            let stride = (w + 3) & !3;
            let needed = stride.checked_mul(h).ok_or(BmpError::TruncatedData)?;
            if pixel_offset.saturating_add(needed) > data.len() {
                return Err(BmpError::TruncatedData);
            }
            for row in 0..h {
                let dst_y = if top_down { row } else { h - 1 - row };
                let src_row = pixel_offset + row * stride;
                let dst_row = dst_y * w;
                for x in 0..w {
                    let idx = data[src_row + x] as usize;
                    pixels[dst_row + x] = palette.get(idx).copied().ok_or(BmpError::InvalidPalette)?;
                }
            }
        }
        24 => {
            let row_bytes = w.checked_mul(3).ok_or(BmpError::TruncatedData)?;
            let stride = (row_bytes + 3) & !3;
            let needed = stride.checked_mul(h).ok_or(BmpError::TruncatedData)?;
            if pixel_offset.saturating_add(needed) > data.len() {
                return Err(BmpError::TruncatedData);
            }
            for row in 0..h {
                let dst_y = if top_down { row } else { h - 1 - row };
                let src_row = pixel_offset + row * stride;
                let dst_row = dst_y * w;
                for x in 0..w {
                    let off = src_row + x * 3;
                    pixels[dst_row + x] = Rgba::rgb(data[off + 2], data[off + 1], data[off]);
                }
            }
        }
        32 => {
            let stride = w.checked_mul(4).ok_or(BmpError::TruncatedData)?;
            let needed = stride.checked_mul(h).ok_or(BmpError::TruncatedData)?;
            if pixel_offset.saturating_add(needed) > data.len() {
                return Err(BmpError::TruncatedData);
            }
            for row in 0..h {
                let dst_y = if top_down { row } else { h - 1 - row };
                let src_row = pixel_offset + row * stride;
                let dst_row = dst_y * w;
                for x in 0..w {
                    let off = src_row + x * 4;
                    pixels[dst_row + x] =
                        Rgba::rgba(data[off + 2], data[off + 1], data[off], data[off + 3]);
                }
            }
        }
        other => return Err(BmpError::UnsupportedBitDepth(other)),
    }

    Ok((width, height, pixels))
}

fn read_u16_le(data: &[u8], offset: usize) -> Result<u16, BmpError> {
    let bytes: [u8; 2] = data
        .get(offset..offset + 2)
        .ok_or(BmpError::TruncatedData)?
        .try_into()
        .map_err(|_| BmpError::TruncatedData)?;
    Ok(u16::from_le_bytes(bytes))
}

fn read_u32_le(data: &[u8], offset: usize) -> Result<u32, BmpError> {
    let bytes: [u8; 4] = data
        .get(offset..offset + 4)
        .ok_or(BmpError::TruncatedData)?
        .try_into()
        .map_err(|_| BmpError::TruncatedData)?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_i32_le(data: &[u8], offset: usize) -> Result<i32, BmpError> {
    let bytes: [u8; 4] = data
        .get(offset..offset + 4)
        .ok_or(BmpError::TruncatedData)?
        .try_into()
        .map_err(|_| BmpError::TruncatedData)?;
    Ok(i32::from_le_bytes(bytes))
}
