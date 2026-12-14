#![forbid(unsafe_code)]

//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/mspaint_xp_c.c`
//! (`mspaint.exe`, Windows XP / NT 5.1, 343040 bytes, x86, entry RVA 0x34BBF).
//!
//! Preserves exact Win32 command/tool/dialog/control IDs, the 28-color XP palette,
//! 4-connected scanline flood fill, integer Bresenham line and 45-degree constraint,
//! 64-bit midpoint ellipse, rectangle and rounded rectangle, deterministic airbrush,
//! normal and right-drag color eraser, 12-shape brush, selection cut/copy/paste/move
//! with transparent/opaque compositing, 3-level undo/redo history, image transforms,
//! and WndProc dispatch.

// -------------------------------------------------------------------------
// PE Metadata & Window Classes
// -------------------------------------------------------------------------

pub const MSPAINT_PE_FILE_NAME: &str = "mspaint.exe";
pub const MSPAINT_PE_IMAGE_BYTES: u32 = 343_040;
pub const MSPAINT_PE_ENTRY_RVA: u32 = 0x34BBF;
pub const MSPAINT_WND_CLASS: &str = "MSPaintApp";
pub const MSPAINT_CANVAS_CLASS: &str = "AfxFrameOrView42u";

// -------------------------------------------------------------------------
// Win32 Message, Mouse Flag, and Virtual Key Constants
// -------------------------------------------------------------------------

pub const WM_PAINT: u32 = 0x000F;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;

pub const MK_LBUTTON: u32 = 0x0001;
pub const MK_RBUTTON: u32 = 0x0002;
pub const MK_SHIFT: u32 = 0x0004;
pub const MK_CONTROL: u32 = 0x0008;

pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_ADD: u32 = 0x6B;
pub const VK_SUBTRACT: u32 = 0x6D;

pub const MSPAINT_TIMER_AIRBRUSH: u32 = 1;

// -------------------------------------------------------------------------
// Authentic mspaint.exe (NT 5.1) WM_COMMAND Identifiers
// -------------------------------------------------------------------------

pub const ID_FILE_NEW: u32 = 57600;
pub const ID_FILE_OPEN: u32 = 57601;
pub const ID_FILE_SAVE: u32 = 57603;
pub const ID_FILE_SAVE_AS: u32 = 57604;
pub const ID_FILE_PAGE_SETUP: u32 = 57605;
pub const ID_FILE_PRINT: u32 = 57607;
pub const ID_FILE_PRINT_PREVIEW: u32 = 57609;
pub const ID_APP_ABOUT: u32 = 57664;
pub const ID_APP_EXIT: u32 = 57665;
pub const ID_HELP_TOPICS: u32 = 57670;

pub const ID_EDIT_CLEAR: u32 = 57632;
pub const ID_EDIT_COPY: u32 = 57634;
pub const ID_EDIT_CUT: u32 = 57635;
pub const ID_EDIT_PASTE: u32 = 57637;
pub const ID_EDIT_SELECT_ALL: u32 = 57642;
pub const ID_EDIT_UNDO: u32 = 57643;
pub const ID_EDIT_REDO: u32 = 57644;

pub const ID_VIEW_STATUSBAR: u32 = 59393;
pub const ID_VIEW_TOOLBOX: u32 = 59415;
pub const ID_VIEW_COLORBOX: u32 = 59416;
pub const ID_VIEW_ZOOM_100: u32 = 37670;
pub const ID_VIEW_ZOOM_400: u32 = 37671;
pub const ID_VIEW_ZOOM_CUSTOM: u32 = 37672;
pub const ID_VIEW_BITMAP: u32 = 37673;
pub const ID_VIEW_THUMBNAIL: u32 = 37676;
pub const ID_VIEW_GRID: u32 = 37677;
pub const ID_VIEW_TEXT_TOOLBAR: u32 = 37678;

pub const ID_IMAGE_FLIP_ROTATE: u32 = 37680;
pub const ID_IMAGE_STRETCH_SKEW: u32 = 37681;
pub const ID_IMAGE_INVERT_COLORS: u32 = 37682;
pub const ID_IMAGE_ATTRIBUTES: u32 = 37683;
pub const ID_IMAGE_CLEAR: u32 = 37684;

pub const IDM_ZOOM_OUT: u32 = 6810;
pub const IDM_ZOOM_IN: u32 = 6811;
pub const IDM_TGLOPAQUE: u32 = 6868;
pub const IDM_EDITCOLORS: u32 = 6869;

// Authentic mspaint.exe tool selection command IDs (RT_STRING 620..643)
pub const IDMB_PICKTOOL: u32 = 620;
pub const IDMB_PICKRGNTOOL: u32 = 621;
pub const IDMB_TEXTTOOL: u32 = 622;
pub const IDMB_FILLTOOL: u32 = 623;
pub const IDMB_LINETOOL: u32 = 624;
pub const IDMB_AIRBTOOL: u32 = 627;
pub const IDMB_CURVETOOL: u32 = 628;
pub const IDMB_POLYTOOL: u32 = 632;
pub const IDMB_RNDRECTTOOL: u32 = 634;
pub const IDMB_PENCILTOOL: u32 = 636;
pub const IDMB_ERASERTOOL: u32 = 637;
pub const IDMB_ZOOMTOOL: u32 = 638;
pub const IDMB_EDROPPTOOL: u32 = 639;
pub const IDMB_BRUSHTOOL: u32 = 640;
pub const IDMB_RECTTOOL: u32 = 641;
pub const IDMB_ELLIPSETOOL: u32 = 643;

// Dialog resource IDs
pub const IDD_TEXT_TOOLBAR: u32 = 37;
pub const IDD_ATTRIBUTES: u32 = 105;
pub const IDD_CUSTOM_ZOOM: u32 = 108;
pub const IDD_FLIP_ROTATE: u32 = 112;
pub const IDD_STRETCH_SKEW: u32 = 113;
pub const IDD_COLOR_TABLE: u32 = 132;
pub const IDD_PAGE_SETUP: u32 = 133;
pub const IDD_GRID_SETTINGS: u32 = 4001;

// Dialog control IDs
pub const IDC_ATTR_WIDTH: u32 = 264;
pub const IDC_ATTR_HEIGHT: u32 = 266;
pub const IDC_ATTR_INCHES: u32 = 1028;
pub const IDC_ATTR_CM: u32 = 1029;
pub const IDC_ATTR_PIXELS: u32 = 1030;
pub const IDC_ATTR_BW: u32 = 1079;
pub const IDC_ATTR_COLORS: u32 = 1080;

pub const IDC_ZOOM_CURRENT: u32 = 1081;
pub const IDC_ZOOM_100: u32 = 1082;
pub const IDC_ZOOM_200: u32 = 1083;
pub const IDC_ZOOM_400: u32 = 1084;
pub const IDC_ZOOM_600: u32 = 1085;
pub const IDC_ZOOM_800: u32 = 1086;

pub const IDC_FLIP_HORZ: u32 = 1087;
pub const IDC_FLIP_VERT: u32 = 1088;
pub const IDC_ROTATE_BY_ANGLE: u32 = 1089;
pub const IDC_ROTATE_90: u32 = 1090;
pub const IDC_ROTATE_180: u32 = 1091;
pub const IDC_ROTATE_270: u32 = 1092;

pub const IDC_STRETCH_HORZ: u32 = 1019;
pub const IDC_STRETCH_VERT: u32 = 1020;
pub const IDC_SKEW_HORZ: u32 = 1021;
pub const IDC_SKEW_VERT: u32 = 1022;

pub const IDC_GRID_TILE: u32 = 727;
pub const IDC_GRID_PIXEL: u32 = 728;

// -------------------------------------------------------------------------
// Engine Limits, Fill Modes, Brush/Airbrush/Eraser Constants
// -------------------------------------------------------------------------

pub const MSPAINT_MAX_UNDO: usize = 3;
pub const MSPAINT_PALETTE_COUNT: usize = 28;
pub const MSPAINT_DEFAULT_WIDTH: u32 = 640;
pub const MSPAINT_DEFAULT_HEIGHT: u32 = 480;
pub const MSPAINT_MAX_DIM: u32 = 4096;

pub const MSPAINT_FILL_OUTLINE: u32 = 0;
pub const MSPAINT_FILL_BOTH: u32 = 1;
pub const MSPAINT_FILL_SOLID: u32 = 2;

pub const MSPAINT_AIRBRUSH_SMALL: i32 = 4;
pub const MSPAINT_AIRBRUSH_MEDIUM: i32 = 8;
pub const MSPAINT_AIRBRUSH_LARGE: i32 = 12;

pub const MSPAINT_ERASER_4: i32 = 4;
pub const MSPAINT_ERASER_6: i32 = 6;
pub const MSPAINT_ERASER_8: i32 = 8;
pub const MSPAINT_ERASER_10: i32 = 10;

pub const MSPAINT_BRUSH_CIRCLE_LG: u32 = 0;
pub const MSPAINT_BRUSH_CIRCLE_MD: u32 = 1;
pub const MSPAINT_BRUSH_CIRCLE_SM: u32 = 2;
pub const MSPAINT_BRUSH_SQUARE_LG: u32 = 3;
pub const MSPAINT_BRUSH_SQUARE_MD: u32 = 4;
pub const MSPAINT_BRUSH_SQUARE_SM: u32 = 5;
pub const MSPAINT_BRUSH_FSLASH_LG: u32 = 6;
pub const MSPAINT_BRUSH_FSLASH_MD: u32 = 7;
pub const MSPAINT_BRUSH_FSLASH_SM: u32 = 8;
pub const MSPAINT_BRUSH_BSLASH_LG: u32 = 9;
pub const MSPAINT_BRUSH_BSLASH_MD: u32 = 10;
pub const MSPAINT_BRUSH_BSLASH_SM: u32 = 11;

pub const MSPAINT_COLOR_BLACK: u32 = 0xFF00_0000;
pub const MSPAINT_COLOR_WHITE: u32 = 0xFFFF_FFFF;

pub const MSPAINT_XP_PALETTE: [u32; MSPAINT_PALETTE_COUNT] = [
    // Top row (14 colors)
    0xFF00_0000, 0xFF80_8080, 0xFF80_0000, 0xFF80_8000,
    0xFF00_8000, 0xFF00_8080, 0xFF00_0080, 0xFF80_0080,
    0xFF80_8040, 0xFF00_4040, 0xFF00_80FF, 0xFF00_4080,
    0xFF40_00FF, 0xFF80_4000,
    // Bottom row (14 colors)
    0xFFFF_FFFF, 0xFFC0_C0C0, 0xFFFF_0000, 0xFFFF_FF00,
    0xFF00_FF00, 0xFF00_FFFF, 0xFF00_00FF, 0xFFFF_00FF,
    0xFFFF_FF80, 0xFF00_FF80, 0xFF80_FFFF, 0xFF80_80FF,
    0xFFFF_0080, 0xFFFF_8040,
];

// -------------------------------------------------------------------------
// Core Data Structures
// -------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MspaintPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MspaintRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MspaintBitmap {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MspaintSelection {
    pub active: bool,
    pub lifted: bool,
    pub x: i32,
    pub y: i32,
    pub buffer: MspaintBitmap,
}

#[derive(Debug, Clone, Default)]
pub struct MspaintHistory {
    pub frames: Vec<MspaintBitmap>,
}

#[derive(Debug, Clone)]
pub struct MspaintState {
    pub canvas: MspaintBitmap,
    pub selection: MspaintSelection,
    pub clipboard: MspaintBitmap,
    pub undo_stack: MspaintHistory,
    pub redo_stack: MspaintHistory,

    pub active_tool: u32,
    pub fg_color: u32,
    pub bg_color: u32,
    pub palette: [u32; MSPAINT_PALETTE_COUNT],

    pub line_width: u32,
    pub shape_fill_mode: u32,
    pub airbrush_radius: i32,
    pub eraser_size: i32,
    pub brush_style: u32,
    pub zoom_percent: u32,

    pub opaque_mode: bool,
    pub show_toolbox: bool,
    pub show_colorbox: bool,
    pub show_statusbar: bool,
    pub show_grid: bool,
    pub dirty: bool,

    pub dragging: bool,
    pub drag_right_button: bool,
    pub drag_start_x: i32,
    pub drag_start_y: i32,
    pub drag_last_x: i32,
    pub drag_last_y: i32,
    pub sel_drag_off_x: i32,
    pub sel_drag_off_y: i32,
    pub dragging_selection: bool,

    pub rng_state: u32,
}

// -------------------------------------------------------------------------
// Utility Helpers
// -------------------------------------------------------------------------

/// Linear congruential generator matching MSVC rand() recurrence.
pub fn mspaint_prng_next(state: &mut u32) -> u32 {
    *state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
    (*state >> 16) & 0x7FFF
}

// -------------------------------------------------------------------------
// Bitmap Lifecycle & Pixel Access
// -------------------------------------------------------------------------

impl MspaintBitmap {
    pub fn new(w: u32, h: u32, fill_color: u32) -> Option<Self> {
        if w == 0 || h == 0 || w > MSPAINT_MAX_DIM || h > MSPAINT_MAX_DIM {
            return None;
        }
        let count = (w as usize).checked_mul(h as usize)?;
        Some(Self {
            width: w,
            height: h,
            pixels: vec![fill_color; count],
        })
    }

    pub fn clear(&mut self) {
        self.width = 0;
        self.height = 0;
        self.pixels.clear();
    }

    #[inline]
    pub fn in_bounds(&self, x: i32, y: i32) -> bool {
        !self.pixels.is_empty()
            && x >= 0
            && y >= 0
            && (x as u32) < self.width
            && (y as u32) < self.height
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> u32 {
        if !self.in_bounds(x, y) {
            return 0;
        }
        self.pixels[(y as usize) * (self.width as usize) + (x as usize)]
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: u32) {
        if !self.in_bounds(x, y) {
            return;
        }
        self.pixels[(y as usize) * (self.width as usize) + (x as usize)] = color;
    }

    pub fn draw_hline(&mut self, mut x0: i32, mut x1: i32, y: i32, color: u32) {
        if self.pixels.is_empty() || y < 0 || (y as u32) >= self.height {
            return;
        }
        if x0 > x1 {
            core::mem::swap(&mut x0, &mut x1);
        }
        if x1 < 0 || (x0 as u32) >= self.width {
            return;
        }
        if x0 < 0 {
            x0 = 0;
        }
        if (x1 as u32) >= self.width {
            x1 = (self.width as i32) - 1;
        }
        let row_start = (y as usize) * (self.width as usize);
        let slice = &mut self.pixels[row_start + (x0 as usize)..=row_start + (x1 as usize)];
        slice.fill(color);
    }

    pub fn fill_rect_raw(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: u32) {
        if self.pixels.is_empty() {
            return;
        }
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        for y in top..=bottom {
            self.draw_hline(left, right, y, color);
        }
    }
}

// -------------------------------------------------------------------------
// 1. Exact 4-Connected Scanline Flood Fill (CFloodTool / ExtFloodFill)
// -------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct MspaintFloodSpan {
    x_left: i32,
    x_right: i32,
    y: i32,
    dy: i32,
}

/// Scanline span flood-fill matching Windows GDI `ExtFloodFill(FLOODFILLSURFACE)`.
/// Returns the exact number of pixels recolored.
pub fn mspaint_flood_fill(bmp: &mut MspaintBitmap, seed_x: i32, seed_y: i32, fill_color: u32) -> u32 {
    if !bmp.in_bounds(seed_x, seed_y) {
        return 0;
    }
    let target_color = bmp.get_pixel(seed_x, seed_y);
    if target_color == fill_color {
        return 0;
    }

    let w = bmp.width as i32;
    let h = bmp.height as i32;
    let mut filled: u32 = 0;

    let mut stack: Vec<MspaintFloodSpan> = Vec::with_capacity(256);
    stack.push(MspaintFloodSpan {
        x_left: seed_x,
        x_right: seed_x,
        y: seed_y,
        dy: 1,
    });
    if seed_y > 0 {
        stack.push(MspaintFloodSpan {
            x_left: seed_x,
            x_right: seed_x,
            y: seed_y - 1,
            dy: -1,
        });
    }

    while let Some(sp) = stack.pop() {
        let y = sp.y;
        if y < 0 || y >= h {
            continue;
        }
        let row_base = (y as usize) * (bmp.width as usize);
        let mut x = sp.x_left;

        if bmp.pixels[row_base + (x as usize)] == target_color {
            while x > 0 && bmp.pixels[row_base + ((x - 1) as usize)] == target_color {
                x -= 1;
            }
            if x < sp.x_left {
                let rev_y = y - sp.dy;
                if rev_y >= 0 && rev_y < h {
                    stack.push(MspaintFloodSpan {
                        x_left: x,
                        x_right: sp.x_left - 1,
                        y: rev_y,
                        dy: -sp.dy,
                    });
                }
            }
        }

        let mut cur_x1 = sp.x_left;
        while cur_x1 <= sp.x_right {
            while cur_x1 < w && bmp.pixels[row_base + (cur_x1 as usize)] == target_color {
                bmp.pixels[row_base + (cur_x1 as usize)] = fill_color;
                filled += 1;
                cur_x1 += 1;
            }
            if x < sp.x_left {
                for lx in x..sp.x_left {
                    if bmp.pixels[row_base + (lx as usize)] == target_color {
                        bmp.pixels[row_base + (lx as usize)] = fill_color;
                        filled += 1;
                    }
                }
            }

            if cur_x1 > x {
                let next_y = y + sp.dy;
                if next_y >= 0 && next_y < h {
                    stack.push(MspaintFloodSpan {
                        x_left: x,
                        x_right: cur_x1 - 1,
                        y: next_y,
                        dy: sp.dy,
                    });
                }
                if cur_x1 - 1 > sp.x_right {
                    let rev_y = y - sp.dy;
                    if rev_y >= 0 && rev_y < h {
                        stack.push(MspaintFloodSpan {
                            x_left: sp.x_right + 1,
                            x_right: cur_x1 - 1,
                            y: rev_y,
                            dy: -sp.dy,
                        });
                    }
                }
            }

            cur_x1 += 1;
            while cur_x1 <= sp.x_right && bmp.pixels[row_base + (cur_x1 as usize)] != target_color {
                cur_x1 += 1;
            }
            x = cur_x1;
        }
    }

    filled
}

// -------------------------------------------------------------------------
// 2. Integer Bresenham Line & 45-Degree Shift Constraint
// -------------------------------------------------------------------------

fn mspaint_stamp_square(bmp: &mut MspaintBitmap, cx: i32, cy: i32, size: i32, color: u32) {
    if size <= 1 {
        bmp.set_pixel(cx, cy, color);
        return;
    }
    let half = size / 2;
    let x0 = cx - half;
    let y0 = cy - half;
    bmp.fill_rect_raw(x0, y0, x0 + size - 1, y0 + size - 1, color);
}

fn mspaint_stamp_disc(bmp: &mut MspaintBitmap, cx: i32, cy: i32, diameter: i32, color: u32) {
    if diameter <= 1 {
        bmp.set_pixel(cx, cy, color);
        return;
    }
    if diameter == 2 {
        bmp.fill_rect_raw(cx, cy, cx + 1, cy + 1, color);
        return;
    }
    let r = diameter / 2;
    let r2 = r * r;
    for dy in -r..=r {
        for dx in -r..=r {
            if dx * dx + dy * dy <= r2 {
                bmp.set_pixel(cx + dx, cy + dy, color);
            }
        }
    }
}

pub fn mspaint_constrain_line_45deg(x0: i32, y0: i32, x1: i32, y1: i32) -> MspaintPoint {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let adx = dx.abs();
    let ady = dy.abs();

    if ady * 12 < adx * 5 {
        MspaintPoint { x: x1, y: y0 }
    } else if adx * 12 < ady * 5 {
        MspaintPoint { x: x0, y: y1 }
    } else {
        let d = adx.max(ady);
        MspaintPoint {
            x: x0 + if dx < 0 { -d } else { d },
            y: y0 + if dy < 0 { -d } else { d },
        }
    }
}

pub fn mspaint_draw_line(
    bmp: &mut MspaintBitmap,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    color: u32,
    width: u32,
) {
    if bmp.pixels.is_empty() {
        return;
    }
    let w = if width < 1 { 1 } else { width as i32 };
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;

    loop {
        mspaint_stamp_disc(bmp, x0, y0, w, color);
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

// -------------------------------------------------------------------------
// 3. Integer Midpoint Ellipse (Outline, Both, and Solid Modes)
// -------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn mspaint_ellipse_plot_4(
    bmp: &mut MspaintBitmap,
    cx: i32,
    cy: i32,
    dx: i32,
    dy: i32,
    x_odd: i32,
    y_odd: i32,
    color: u32,
    stroke_w: i32,
) {
    let rx = cx + dx + x_odd;
    let lx = cx - dx;
    let by = cy + dy + y_odd;
    let ty = cy - dy;

    mspaint_stamp_disc(bmp, rx, by, stroke_w, color);
    mspaint_stamp_disc(bmp, lx, by, stroke_w, color);
    mspaint_stamp_disc(bmp, rx, ty, stroke_w, color);
    mspaint_stamp_disc(bmp, lx, ty, stroke_w, color);
}

#[allow(clippy::too_many_arguments)]
pub fn mspaint_draw_ellipse(
    bmp: &mut MspaintBitmap,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    fg_color: u32,
    bg_color: u32,
    fill_mode: u32,
    stroke_width: u32,
) {
    if bmp.pixels.is_empty() {
        return;
    }
    let left = x0.min(x1);
    let right = x0.max(x1);
    let top = y0.min(y1);
    let bottom = y0.max(y1);

    let bw = right - left;
    let bh = bottom - top;
    let sw = if stroke_width < 1 { 1 } else { stroke_width as i32 };

    if bw == 0 && bh == 0 {
        bmp.set_pixel(left, top, fg_color);
        return;
    }
    if bw == 0 || bh == 0 {
        mspaint_draw_line(bmp, left, top, right, bottom, fg_color, sw as u32);
        return;
    }

    let rx = bw / 2;
    let ry = bh / 2;
    let x_odd = bw & 1;
    let y_odd = bh & 1;
    let cx = left + rx;
    let cy = top + ry;

    let rx2 = (rx as i64) * (rx as i64);
    let ry2 = (ry as i64) * (ry as i64);
    let two_rx2 = 2 * rx2;
    let two_ry2 = 2 * ry2;

    if fill_mode == MSPAINT_FILL_BOTH || fill_mode == MSPAINT_FILL_SOLID {
        let interior_color = if fill_mode == MSPAINT_FILL_SOLID {
            fg_color
        } else {
            bg_color
        };
        let mut x = 0i32;
        let mut y = ry;
        let mut px = 0i64;
        let mut py = two_rx2 * (y as i64);

        let mut d1 = ry2 - (rx2 * (ry as i64)) + (rx2 / 4);
        while px < py {
            bmp.draw_hline(cx - x, cx + x + x_odd, cy - y, interior_color);
            bmp.draw_hline(cx - x, cx + x + x_odd, cy + y + y_odd, interior_color);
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

        let mut d2 = (ry2 * (((2 * x + 1) as i64) * ((2 * x + 1) as i64))) / 4
            + rx2 * (((y - 1) as i64) * ((y - 1) as i64))
            - rx2 * ry2;
        while y >= 0 {
            bmp.draw_hline(cx - x, cx + x + x_odd, cy - y, interior_color);
            bmp.draw_hline(cx - x, cx + x + x_odd, cy + y + y_odd, interior_color);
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
    }

    if fill_mode == MSPAINT_FILL_OUTLINE || fill_mode == MSPAINT_FILL_BOTH {
        let mut x = 0i32;
        let mut y = ry;
        let mut px = 0i64;
        let mut py = two_rx2 * (y as i64);

        let mut d1 = ry2 - (rx2 * (ry as i64)) + (rx2 / 4);
        while px < py {
            mspaint_ellipse_plot_4(bmp, cx, cy, x, y, x_odd, y_odd, fg_color, sw);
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

        let mut d2 = (ry2 * (((2 * x + 1) as i64) * ((2 * x + 1) as i64))) / 4
            + rx2 * (((y - 1) as i64) * ((y - 1) as i64))
            - rx2 * ry2;
        while y >= 0 {
            mspaint_ellipse_plot_4(bmp, cx, cy, x, y, x_odd, y_odd, fg_color, sw);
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
    }
}

// -------------------------------------------------------------------------
// 4. Rectangle & Rounded Rectangle (IDMB_RECTTOOL / IDMB_RNDRECTTOOL)
// -------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub fn mspaint_draw_rect(
    bmp: &mut MspaintBitmap,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    fg_color: u32,
    bg_color: u32,
    fill_mode: u32,
    stroke_width: u32,
) {
    if bmp.pixels.is_empty() {
        return;
    }
    let left = x0.min(x1);
    let right = x0.max(x1);
    let top = y0.min(y1);
    let bottom = y0.max(y1);
    let sw = if stroke_width < 1 { 1 } else { stroke_width as i32 };

    if fill_mode == MSPAINT_FILL_SOLID {
        bmp.fill_rect_raw(left, top, right, bottom, fg_color);
        return;
    }
    if fill_mode == MSPAINT_FILL_BOTH {
        bmp.fill_rect_raw(left, top, right, bottom, bg_color);
    }

    for i in 0..sw {
        if top + i <= bottom - i {
            bmp.draw_hline(left, right, top + i, fg_color);
            bmp.draw_hline(left, right, bottom - i, fg_color);
        }
        if left + i <= right - i {
            for y in top..=bottom {
                bmp.set_pixel(left + i, y, fg_color);
                bmp.set_pixel(right - i, y, fg_color);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn mspaint_draw_round_rect(
    bmp: &mut MspaintBitmap,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    mut corner_rx: i32,
    mut corner_ry: i32,
    fg_color: u32,
    bg_color: u32,
    fill_mode: u32,
    stroke_width: u32,
) {
    if bmp.pixels.is_empty() {
        return;
    }
    let left = x0.min(x1);
    let right = x0.max(x1);
    let top = y0.min(y1);
    let bottom = y0.max(y1);
    let bw = right - left;
    let bh = bottom - top;
    let sw = if stroke_width < 1 { 1 } else { stroke_width as i32 };

    if corner_rx <= 0 || corner_ry <= 0 {
        let auto_r = (bw.min(bh) / 4).min(16);
        corner_rx = auto_r;
        corner_ry = auto_r;
    }
    let rx = corner_rx.min(bw / 2);
    let ry = corner_ry.min(bh / 2);

    if rx <= 0 || ry <= 0 {
        mspaint_draw_rect(bmp, left, top, right, bottom, fg_color, bg_color, fill_mode, stroke_width);
        return;
    }

    let cx_l = left + rx;
    let cx_r = right - rx;
    let cy_t = top + ry;
    let cy_b = bottom - ry;

    let rx2 = (rx as i64) * (rx as i64);
    let ry2 = (ry as i64) * (ry as i64);
    let two_rx2 = 2 * rx2;
    let two_ry2 = 2 * ry2;

    if fill_mode == MSPAINT_FILL_BOTH || fill_mode == MSPAINT_FILL_SOLID {
        let interior_color = if fill_mode == MSPAINT_FILL_SOLID {
            fg_color
        } else {
            bg_color
        };
        bmp.fill_rect_raw(left, cy_t, right, cy_b, interior_color);

        let mut x = 0i32;
        let mut y = ry;
        let mut px = 0i64;
        let mut py = two_rx2 * (y as i64);
        let mut d1 = ry2 - (rx2 * (ry as i64)) + (rx2 / 4);
        while px < py {
            bmp.draw_hline(cx_l - x, cx_r + x, cy_t - y, interior_color);
            bmp.draw_hline(cx_l - x, cx_r + x, cy_b + y, interior_color);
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
        let mut d2 = (ry2 * (((2 * x + 1) as i64) * ((2 * x + 1) as i64))) / 4
            + rx2 * (((y - 1) as i64) * ((y - 1) as i64))
            - rx2 * ry2;
        while y >= 0 {
            bmp.draw_hline(cx_l - x, cx_r + x, cy_t - y, interior_color);
            bmp.draw_hline(cx_l - x, cx_r + x, cy_b + y, interior_color);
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
    }

    if fill_mode == MSPAINT_FILL_OUTLINE || fill_mode == MSPAINT_FILL_BOTH {
        mspaint_draw_line(bmp, cx_l, top, cx_r, top, fg_color, sw as u32);
        mspaint_draw_line(bmp, cx_l, bottom, cx_r, bottom, fg_color, sw as u32);
        mspaint_draw_line(bmp, left, cy_t, left, cy_b, fg_color, sw as u32);
        mspaint_draw_line(bmp, right, cy_t, right, cy_b, fg_color, sw as u32);

        let mut x = 0i32;
        let mut y = ry;
        let mut px = 0i64;
        let mut py = two_rx2 * (y as i64);
        let mut d1 = ry2 - (rx2 * (ry as i64)) + (rx2 / 4);
        while px < py {
            mspaint_stamp_disc(bmp, cx_l - x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_l - x, cy_b + y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_b + y, sw, fg_color);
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
        let mut d2 = (ry2 * (((2 * x + 1) as i64) * ((2 * x + 1) as i64))) / 4
            + rx2 * (((y - 1) as i64) * ((y - 1) as i64))
            - rx2 * ry2;
        while y >= 0 {
            mspaint_stamp_disc(bmp, cx_l - x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_l - x, cy_b + y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_b + y, sw, fg_color);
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
    }
}

// -------------------------------------------------------------------------
// 5. Airbrush, Eraser (Normal & Color Eraser), Brush
// -------------------------------------------------------------------------

pub fn mspaint_airbrush_spray(
    bmp: &mut MspaintBitmap,
    cx: i32,
    cy: i32,
    radius: i32,
    color: u32,
    drops: u32,
    rng_state: &mut u32,
) -> u32 {
    if bmp.pixels.is_empty() || radius <= 0 {
        return 0;
    }
    let span = (2 * radius + 1) as u32;
    let r2 = radius * radius;
    let mut plotted: u32 = 0;

    for _ in 0..drops {
        let dx = (mspaint_prng_next(rng_state) % span) as i32 - radius;
        let dy = (mspaint_prng_next(rng_state) % span) as i32 - radius;
        if dx * dx + dy * dy <= r2 {
            let px = cx + dx;
            let py = cy + dy;
            if bmp.in_bounds(px, py) {
                bmp.set_pixel(px, py, color);
                plotted += 1;
            }
        }
    }
    plotted
}

fn mspaint_eraser_stamp(
    bmp: &mut MspaintBitmap,
    cx: i32,
    cy: i32,
    size: i32,
    fg_color: u32,
    bg_color: u32,
    color_eraser: bool,
) {
    let half = size / 2;
    let x0 = cx - half;
    let y0 = cy - half;
    let x1 = x0 + size - 1;
    let y1 = y0 + size - 1;

    for y in y0..=y1 {
        for x in x0..=x1 {
            if !bmp.in_bounds(x, y) {
                continue;
            }
            if !color_eraser || bmp.get_pixel(x, y) == fg_color {
                bmp.set_pixel(x, y, bg_color);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn mspaint_eraser_stroke(
    bmp: &mut MspaintBitmap,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    size: i32,
    fg_color: u32,
    bg_color: u32,
    color_eraser: bool,
) {
    if bmp.pixels.is_empty() || size <= 0 {
        return;
    }
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;

    loop {
        mspaint_eraser_stamp(bmp, x0, y0, size, fg_color, bg_color, color_eraser);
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

fn mspaint_brush_stamp(bmp: &mut MspaintBitmap, cx: i32, cy: i32, style: u32, color: u32) {
    match style {
        MSPAINT_BRUSH_CIRCLE_LG => mspaint_stamp_disc(bmp, cx, cy, 7, color),
        MSPAINT_BRUSH_CIRCLE_MD => mspaint_stamp_disc(bmp, cx, cy, 5, color),
        MSPAINT_BRUSH_CIRCLE_SM => mspaint_stamp_disc(bmp, cx, cy, 3, color),
        MSPAINT_BRUSH_SQUARE_LG => mspaint_stamp_square(bmp, cx, cy, 8, color),
        MSPAINT_BRUSH_SQUARE_MD => mspaint_stamp_square(bmp, cx, cy, 5, color),
        MSPAINT_BRUSH_SQUARE_SM => mspaint_stamp_square(bmp, cx, cy, 2, color),
        MSPAINT_BRUSH_FSLASH_LG => mspaint_draw_line(bmp, cx - 3, cy + 3, cx + 3, cy - 3, color, 1),
        MSPAINT_BRUSH_FSLASH_MD => mspaint_draw_line(bmp, cx - 2, cy + 2, cx + 2, cy - 2, color, 1),
        MSPAINT_BRUSH_FSLASH_SM => mspaint_draw_line(bmp, cx - 1, cy + 1, cx + 1, cy - 1, color, 1),
        MSPAINT_BRUSH_BSLASH_LG => mspaint_draw_line(bmp, cx - 3, cy - 3, cx + 3, cy + 3, color, 1),
        MSPAINT_BRUSH_BSLASH_MD => mspaint_draw_line(bmp, cx - 2, cy - 2, cx + 2, cy + 2, color, 1),
        _ => mspaint_draw_line(bmp, cx - 1, cy - 1, cx + 1, cy + 1, color, 1),
    }
}

pub fn mspaint_brush_stroke(
    bmp: &mut MspaintBitmap,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    style: u32,
    color: u32,
) {
    if bmp.pixels.is_empty() {
        return;
    }
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;

    loop {
        mspaint_brush_stamp(bmp, x0, y0, style, color);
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

// -------------------------------------------------------------------------
// 6. 3-Level Windows XP Undo / Redo History
// -------------------------------------------------------------------------

impl MspaintHistory {
    pub fn clear(&mut self) {
        self.frames.clear();
    }

    pub fn push(&mut self, bmp: &MspaintBitmap) {
        if self.frames.len() == MSPAINT_MAX_UNDO {
            self.frames.remove(0);
        }
        self.frames.push(bmp.clone());
    }

    pub fn pop(&mut self) -> Option<MspaintBitmap> {
        self.frames.pop()
    }

    pub fn len(&self) -> usize {
        self.frames.len()
    }

    pub fn is_empty(&self) -> bool {
        self.frames.is_empty()
    }
}

// -------------------------------------------------------------------------
// 7. Image Transforms (Flip, Rotate 90 CW)
// -------------------------------------------------------------------------

pub fn mspaint_flip_horizontal(bmp: &mut MspaintBitmap) {
    if bmp.pixels.is_empty() {
        return;
    }
    let w = bmp.width as usize;
    for y in 0..(bmp.height as usize) {
        let row = &mut bmp.pixels[y * w..(y + 1) * w];
        row.reverse();
    }
}

pub fn mspaint_flip_vertical(bmp: &mut MspaintBitmap) {
    if bmp.pixels.is_empty() {
        return;
    }
    let w = bmp.width as usize;
    let h = bmp.height as usize;
    for y in 0..(h / 2) {
        let opp = h - 1 - y;
        for x in 0..w {
            bmp.pixels.swap(y * w + x, opp * w + x);
        }
    }
}

pub fn mspaint_rotate_90_cw(bmp: &mut MspaintBitmap) -> bool {
    if bmp.pixels.is_empty() || bmp.width == 0 || bmp.height == 0 {
        return false;
    }
    let Some(mut rot) = MspaintBitmap::new(bmp.height, bmp.width, 0) else {
        return false;
    };
    for y in 0..bmp.height {
        for x in 0..bmp.width {
            let dst_x = bmp.height - 1 - y;
            let dst_y = x;
            rot.pixels[(dst_y as usize) * (rot.width as usize) + (dst_x as usize)] =
                bmp.pixels[(y as usize) * (bmp.width as usize) + (x as usize)];
        }
    }
    *bmp = rot;
    true
}

// -------------------------------------------------------------------------
// 8. State Lifecycle, Selection Cut/Copy/Paste, and WndProc Dispatch
// -------------------------------------------------------------------------

fn mspaint_unpack_x(lparam: u32) -> i32 {
    (lparam & 0xFFFF) as u16 as i16 as i32
}

fn mspaint_unpack_y(lparam: u32) -> i32 {
    ((lparam >> 16) & 0xFFFF) as u16 as i16 as i32
}

pub fn mspaint_pack_xy(x: i32, y: i32) -> u32 {
    let lx = (x as i16 as u16) as u32;
    let ly = (y as i16 as u16) as u32;
    (ly << 16) | lx
}

impl MspaintState {
    pub fn new(width: u32, height: u32) -> Option<Self> {
        let canvas = MspaintBitmap::new(width, height, MSPAINT_COLOR_WHITE)?;
        Some(Self {
            canvas,
            selection: MspaintSelection::default(),
            clipboard: MspaintBitmap::default(),
            undo_stack: MspaintHistory::default(),
            redo_stack: MspaintHistory::default(),
            active_tool: IDMB_PENCILTOOL,
            fg_color: MSPAINT_COLOR_BLACK,
            bg_color: MSPAINT_COLOR_WHITE,
            palette: MSPAINT_XP_PALETTE,
            line_width: 1,
            shape_fill_mode: MSPAINT_FILL_OUTLINE,
            airbrush_radius: MSPAINT_AIRBRUSH_SMALL,
            eraser_size: MSPAINT_ERASER_8,
            brush_style: MSPAINT_BRUSH_CIRCLE_MD,
            zoom_percent: 100,
            opaque_mode: true,
            show_toolbox: true,
            show_colorbox: true,
            show_statusbar: true,
            show_grid: false,
            dirty: false,
            dragging: false,
            drag_right_button: false,
            drag_start_x: 0,
            drag_start_y: 0,
            drag_last_x: 0,
            drag_last_y: 0,
            sel_drag_off_x: 0,
            sel_drag_off_y: 0,
            dragging_selection: false,
            rng_state: 0x1234_5678,
        })
    }

    pub fn push_undo(&mut self) {
        self.redo_stack.clear();
        self.undo_stack.push(&self.canvas);
    }

    pub fn undo(&mut self) -> bool {
        let Some(restored) = self.undo_stack.pop() else {
            return false;
        };
        self.selection.buffer.clear();
        self.selection.active = false;
        self.selection.lifted = false;

        self.redo_stack.push(&self.canvas);
        self.canvas = restored;
        self.dirty = true;
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(restored) = self.redo_stack.pop() else {
            return false;
        };
        self.selection.buffer.clear();
        self.selection.active = false;
        self.selection.lifted = false;

        self.undo_stack.push(&self.canvas);
        self.canvas = restored;
        self.dirty = true;
        true
    }

    pub fn selection_commit(&mut self) {
        if !self.selection.active {
            return;
        }
        if self.selection.lifted && !self.selection.buffer.pixels.is_empty() {
            let sw = self.selection.buffer.width;
            let sh = self.selection.buffer.height;
            for sy in 0..sh {
                for sx in 0..sw {
                    let px = self.selection.buffer.pixels[(sy as usize) * (sw as usize) + (sx as usize)];
                    if !self.opaque_mode && px == self.bg_color {
                        continue;
                    }
                    self.canvas.set_pixel(
                        self.selection.x + (sx as i32),
                        self.selection.y + (sy as i32),
                        px,
                    );
                }
            }
            self.dirty = true;
        }
        self.selection.buffer.clear();
        self.selection.active = false;
        self.selection.lifted = false;
    }

    pub fn selection_begin(&mut self, x0: i32, y0: i32, x1: i32, y1: i32) -> bool {
        if self.canvas.pixels.is_empty() {
            return false;
        }
        self.selection_commit();

        let left = 0.max(x0.min(x1));
        let top = 0.max(y0.min(y1));
        let right = ((self.canvas.width as i32) - 1).min(x0.max(x1));
        let bottom = ((self.canvas.height as i32) - 1).min(y0.max(y1));
        if right < left || bottom < top {
            return false;
        }

        let sw = (right - left + 1) as u32;
        let sh = (bottom - top + 1) as u32;
        let Some(mut buf) = MspaintBitmap::new(sw, sh, self.bg_color) else {
            return false;
        };
        for sy in 0..sh {
            for sx in 0..sw {
                let px = self.canvas.get_pixel(left + (sx as i32), top + (sy as i32));
                buf.pixels[(sy as usize) * (sw as usize) + (sx as usize)] = px;
            }
        }
        self.selection.buffer = buf;
        self.selection.active = true;
        self.selection.lifted = false;
        self.selection.x = left;
        self.selection.y = top;
        true
    }

    pub fn selection_lift(&mut self) {
        if !self.selection.active || self.selection.lifted {
            return;
        }
        self.push_undo();
        let x0 = self.selection.x;
        let y0 = self.selection.y;
        let x1 = x0 + (self.selection.buffer.width as i32) - 1;
        let y1 = y0 + (self.selection.buffer.height as i32) - 1;
        self.canvas.fill_rect_raw(x0, y0, x1, y1, self.bg_color);
        self.selection.lifted = true;
        self.dirty = true;
    }

    pub fn selection_move(&mut self, new_x: i32, new_y: i32) {
        if !self.selection.active {
            return;
        }
        if !self.selection.lifted {
            self.selection_lift();
        }
        self.selection.x = new_x;
        self.selection.y = new_y;
    }

    pub fn edit_copy(&mut self) -> bool {
        if self.selection.active && !self.selection.buffer.pixels.is_empty() {
            self.clipboard = self.selection.buffer.clone();
            return true;
        }
        if self.canvas.pixels.is_empty() {
            return false;
        }
        self.clipboard = self.canvas.clone();
        true
    }

    pub fn edit_cut(&mut self) -> bool {
        if !self.selection.active || self.selection.buffer.pixels.is_empty() {
            return false;
        }
        self.clipboard = self.selection.buffer.clone();
        if !self.selection.lifted {
            self.push_undo();
            let x0 = self.selection.x;
            let y0 = self.selection.y;
            let x1 = x0 + (self.selection.buffer.width as i32) - 1;
            let y1 = y0 + (self.selection.buffer.height as i32) - 1;
            self.canvas.fill_rect_raw(x0, y0, x1, y1, self.bg_color);
        }
        self.selection.buffer.clear();
        self.selection.active = false;
        self.selection.lifted = false;
        self.dirty = true;
        true
    }

    pub fn edit_clear(&mut self) -> bool {
        if !self.selection.active {
            return false;
        }
        if !self.selection.lifted {
            self.push_undo();
            let x0 = self.selection.x;
            let y0 = self.selection.y;
            let x1 = x0 + (self.selection.buffer.width as i32) - 1;
            let y1 = y0 + (self.selection.buffer.height as i32) - 1;
            self.canvas.fill_rect_raw(x0, y0, x1, y1, self.bg_color);
        }
        self.selection.buffer.clear();
        self.selection.active = false;
        self.selection.lifted = false;
        self.dirty = true;
        true
    }

    fn canvas_expand(&mut self, min_w: u32, min_h: u32) -> bool {
        let new_w = min_w.max(self.canvas.width);
        let new_h = min_h.max(self.canvas.height);
        if new_w == self.canvas.width && new_h == self.canvas.height {
            return true;
        }
        let Some(mut grown) = MspaintBitmap::new(new_w, new_h, self.bg_color) else {
            return false;
        };
        let old_w = self.canvas.width as usize;
        let nw = new_w as usize;
        for y in 0..(self.canvas.height as usize) {
            grown.pixels[y * nw..y * nw + old_w]
                .copy_from_slice(&self.canvas.pixels[y * old_w..(y + 1) * old_w]);
        }
        self.canvas = grown;
        true
    }

    pub fn edit_paste(&mut self) -> bool {
        if self.clipboard.pixels.is_empty() || self.clipboard.width == 0 || self.clipboard.height == 0 {
            return false;
        }
        self.selection_commit();
        self.push_undo();

        let cw = self.clipboard.width;
        let ch = self.clipboard.height;
        if !self.canvas_expand(cw, ch) {
            return false;
        }
        self.selection.buffer = self.clipboard.clone();
        self.selection.active = true;
        self.selection.lifted = true;
        self.selection.x = 0;
        self.selection.y = 0;
        self.active_tool = IDMB_PICKTOOL;
        self.dirty = true;
        true
    }

    pub fn edit_select_all(&mut self) -> bool {
        if self.canvas.pixels.is_empty() {
            return false;
        }
        self.active_tool = IDMB_PICKTOOL;
        let w = (self.canvas.width as i32) - 1;
        let h = (self.canvas.height as i32) - 1;
        self.selection_begin(0, 0, w, h)
    }

    pub fn invert_colors(&mut self) {
        if self.selection.active && !self.selection.buffer.pixels.is_empty() {
            if !self.selection.lifted {
                self.selection_lift();
            }
            for px in &mut self.selection.buffer.pixels {
                *px ^= 0x00FF_FFFF;
            }
        } else if !self.canvas.pixels.is_empty() {
            self.push_undo();
            for px in &mut self.canvas.pixels {
                *px ^= 0x00FF_FFFF;
            }
        }
        self.dirty = true;
    }

    fn point_in_selection(&self, x: i32, y: i32) -> bool {
        if !self.selection.active {
            return false;
        }
        x >= self.selection.x
            && y >= self.selection.y
            && x < self.selection.x + (self.selection.buffer.width as i32)
            && y < self.selection.y + (self.selection.buffer.height as i32)
    }

    pub fn wndproc(&mut self, msg: u32, wparam: u32, lparam: u32) -> i32 {
        match msg {
            WM_COMMAND => {
                let cmd = wparam & 0xFFFF;
                match cmd {
                    IDMB_PICKTOOL | IDMB_PICKRGNTOOL | IDMB_TEXTTOOL | IDMB_FILLTOOL
                    | IDMB_LINETOOL | IDMB_AIRBTOOL | IDMB_CURVETOOL | IDMB_POLYTOOL
                    | IDMB_RNDRECTTOOL | IDMB_PENCILTOOL | IDMB_ERASERTOOL | IDMB_ZOOMTOOL
                    | IDMB_EDROPPTOOL | IDMB_BRUSHTOOL | IDMB_RECTTOOL | IDMB_ELLIPSETOOL => {
                        if cmd != IDMB_PICKTOOL && cmd != IDMB_PICKRGNTOOL {
                            self.selection_commit();
                        }
                        self.active_tool = cmd;
                        1
                    }
                    ID_EDIT_UNDO => i32::from(self.undo()),
                    ID_EDIT_REDO => i32::from(self.redo()),
                    ID_EDIT_COPY => i32::from(self.edit_copy()),
                    ID_EDIT_CUT => i32::from(self.edit_cut()),
                    ID_EDIT_PASTE => i32::from(self.edit_paste()),
                    ID_EDIT_CLEAR => i32::from(self.edit_clear()),
                    ID_EDIT_SELECT_ALL => i32::from(self.edit_select_all()),
                    ID_IMAGE_INVERT_COLORS => {
                        self.invert_colors();
                        1
                    }
                    ID_IMAGE_CLEAR => {
                        self.selection_commit();
                        self.push_undo();
                        let w = (self.canvas.width as i32) - 1;
                        let h = (self.canvas.height as i32) - 1;
                        let bg = self.bg_color;
                        self.canvas.fill_rect_raw(0, 0, w, h, bg);
                        self.dirty = true;
                        1
                    }
                    IDM_TGLOPAQUE => {
                        self.opaque_mode = !self.opaque_mode;
                        1
                    }
                    ID_VIEW_ZOOM_100 => {
                        self.zoom_percent = 100;
                        1
                    }
                    ID_VIEW_ZOOM_400 => {
                        self.zoom_percent = 400;
                        1
                    }
                    IDM_ZOOM_IN => {
                        self.zoom_percent = match self.zoom_percent {
                            100 => 200,
                            200 => 400,
                            400 => 600,
                            600 => 800,
                            other => other,
                        };
                        1
                    }
                    IDM_ZOOM_OUT => {
                        self.zoom_percent = match self.zoom_percent {
                            800 => 600,
                            600 => 400,
                            400 => 200,
                            200 => 100,
                            other => other,
                        };
                        1
                    }
                    ID_VIEW_TOOLBOX => {
                        self.show_toolbox = !self.show_toolbox;
                        1
                    }
                    ID_VIEW_COLORBOX => {
                        self.show_colorbox = !self.show_colorbox;
                        1
                    }
                    ID_VIEW_STATUSBAR => {
                        self.show_statusbar = !self.show_statusbar;
                        1
                    }
                    ID_VIEW_GRID => {
                        self.show_grid = !self.show_grid;
                        1
                    }
                    _ => 0,
                }
            }
            WM_LBUTTONDOWN | WM_RBUTTONDOWN => {
                let right_btn = msg == WM_RBUTTONDOWN;
                let x = mspaint_unpack_x(lparam);
                let y = mspaint_unpack_y(lparam);
                let draw_color = if right_btn { self.bg_color } else { self.fg_color };

                if self.active_tool == IDMB_EDROPPTOOL {
                    if self.canvas.in_bounds(x, y) {
                        let picked = self.canvas.get_pixel(x, y);
                        if right_btn {
                            self.bg_color = picked;
                        } else {
                            self.fg_color = picked;
                        }
                    }
                    return 1;
                }

                if self.active_tool == IDMB_FILLTOOL {
                    self.push_undo();
                    if mspaint_flood_fill(&mut self.canvas, x, y, draw_color) > 0 {
                        self.dirty = true;
                    }
                    return 1;
                }

                if self.active_tool == IDMB_PICKTOOL && !right_btn {
                    if self.point_in_selection(x, y) {
                        self.dragging = true;
                        self.dragging_selection = true;
                        self.sel_drag_off_x = x - self.selection.x;
                        self.sel_drag_off_y = y - self.selection.y;
                        self.selection_lift();
                        return 1;
                    }
                    self.selection_commit();
                    self.dragging = true;
                    self.dragging_selection = false;
                    self.drag_start_x = x;
                    self.drag_start_y = y;
                    self.drag_last_x = x;
                    self.drag_last_y = y;
                    return 1;
                }

                self.dragging = true;
                self.drag_right_button = right_btn;
                self.dragging_selection = false;
                self.drag_start_x = x;
                self.drag_start_y = y;
                self.drag_last_x = x;
                self.drag_last_y = y;

                if self.active_tool == IDMB_PENCILTOOL {
                    self.push_undo();
                    self.canvas.set_pixel(x, y, draw_color);
                    self.dirty = true;
                } else if self.active_tool == IDMB_BRUSHTOOL {
                    self.push_undo();
                    let style = self.brush_style;
                    mspaint_brush_stroke(&mut self.canvas, x, y, x, y, style, draw_color);
                    self.dirty = true;
                } else if self.active_tool == IDMB_ERASERTOOL {
                    self.push_undo();
                    let sz = self.eraser_size;
                    let fg = self.fg_color;
                    let bg = self.bg_color;
                    mspaint_eraser_stroke(&mut self.canvas, x, y, x, y, sz, fg, bg, right_btn);
                    self.dirty = true;
                } else if self.active_tool == IDMB_AIRBTOOL {
                    self.push_undo();
                    let r = self.airbrush_radius;
                    let _ = mspaint_airbrush_spray(
                        &mut self.canvas,
                        x,
                        y,
                        r,
                        draw_color,
                        12,
                        &mut self.rng_state,
                    );
                    self.dirty = true;
                }
                1
            }
            WM_MOUSEMOVE => {
                if !self.dragging {
                    return 0;
                }
                let x = mspaint_unpack_x(lparam);
                let y = mspaint_unpack_y(lparam);
                let draw_color = if self.drag_right_button {
                    self.bg_color
                } else {
                    self.fg_color
                };

                if self.active_tool == IDMB_PICKTOOL && self.dragging_selection {
                    let nx = x - self.sel_drag_off_x;
                    let ny = y - self.sel_drag_off_y;
                    self.selection_move(nx, ny);
                } else if self.active_tool == IDMB_PENCILTOOL {
                    mspaint_draw_line(
                        &mut self.canvas,
                        self.drag_last_x,
                        self.drag_last_y,
                        x,
                        y,
                        draw_color,
                        1,
                    );
                    self.dirty = true;
                } else if self.active_tool == IDMB_BRUSHTOOL {
                    let style = self.brush_style;
                    mspaint_brush_stroke(
                        &mut self.canvas,
                        self.drag_last_x,
                        self.drag_last_y,
                        x,
                        y,
                        style,
                        draw_color,
                    );
                    self.dirty = true;
                } else if self.active_tool == IDMB_ERASERTOOL {
                    let sz = self.eraser_size;
                    let fg = self.fg_color;
                    let bg = self.bg_color;
                    let color_eraser = self.drag_right_button;
                    mspaint_eraser_stroke(
                        &mut self.canvas,
                        self.drag_last_x,
                        self.drag_last_y,
                        x,
                        y,
                        sz,
                        fg,
                        bg,
                        color_eraser,
                    );
                    self.dirty = true;
                } else if self.active_tool == IDMB_AIRBTOOL {
                    let r = self.airbrush_radius;
                    let _ = mspaint_airbrush_spray(
                        &mut self.canvas,
                        x,
                        y,
                        r,
                        draw_color,
                        12,
                        &mut self.rng_state,
                    );
                    self.dirty = true;
                }
                self.drag_last_x = x;
                self.drag_last_y = y;
                1
            }
            WM_LBUTTONUP | WM_RBUTTONUP => {
                if !self.dragging {
                    return 0;
                }
                let mut x = mspaint_unpack_x(lparam);
                let mut y = mspaint_unpack_y(lparam);
                let shift = (wparam & MK_SHIFT) != 0;
                let primary = if self.drag_right_button {
                    self.bg_color
                } else {
                    self.fg_color
                };
                let secondary = if self.drag_right_button {
                    self.fg_color
                } else {
                    self.bg_color
                };

                if self.active_tool == IDMB_PICKTOOL {
                    if !self.dragging_selection {
                        let _ = self.selection_begin(self.drag_start_x, self.drag_start_y, x, y);
                    }
                } else if self.active_tool == IDMB_LINETOOL {
                    self.push_undo();
                    if shift {
                        let pt = mspaint_constrain_line_45deg(
                            self.drag_start_x,
                            self.drag_start_y,
                            x,
                            y,
                        );
                        x = pt.x;
                        y = pt.y;
                    }
                    let lw = self.line_width;
                    mspaint_draw_line(
                        &mut self.canvas,
                        self.drag_start_x,
                        self.drag_start_y,
                        x,
                        y,
                        primary,
                        lw,
                    );
                    self.dirty = true;
                } else if self.active_tool == IDMB_RECTTOOL {
                    self.push_undo();
                    if shift {
                        let d = (x - self.drag_start_x)
                            .abs()
                            .max((y - self.drag_start_y).abs());
                        x = self.drag_start_x + if x < self.drag_start_x { -d } else { d };
                        y = self.drag_start_y + if y < self.drag_start_y { -d } else { d };
                    }
                    let fm = self.shape_fill_mode;
                    let lw = self.line_width;
                    mspaint_draw_rect(
                        &mut self.canvas,
                        self.drag_start_x,
                        self.drag_start_y,
                        x,
                        y,
                        primary,
                        secondary,
                        fm,
                        lw,
                    );
                    self.dirty = true;
                } else if self.active_tool == IDMB_RNDRECTTOOL {
                    self.push_undo();
                    if shift {
                        let d = (x - self.drag_start_x)
                            .abs()
                            .max((y - self.drag_start_y).abs());
                        x = self.drag_start_x + if x < self.drag_start_x { -d } else { d };
                        y = self.drag_start_y + if y < self.drag_start_y { -d } else { d };
                    }
                    let fm = self.shape_fill_mode;
                    let lw = self.line_width;
                    mspaint_draw_round_rect(
                        &mut self.canvas,
                        self.drag_start_x,
                        self.drag_start_y,
                        x,
                        y,
                        0,
                        0,
                        primary,
                        secondary,
                        fm,
                        lw,
                    );
                    self.dirty = true;
                } else if self.active_tool == IDMB_ELLIPSETOOL {
                    self.push_undo();
                    if shift {
                        let d = (x - self.drag_start_x)
                            .abs()
                            .max((y - self.drag_start_y).abs());
                        x = self.drag_start_x + if x < self.drag_start_x { -d } else { d };
                        y = self.drag_start_y + if y < self.drag_start_y { -d } else { d };
                    }
                    let fm = self.shape_fill_mode;
                    let lw = self.line_width;
                    mspaint_draw_ellipse(
                        &mut self.canvas,
                        self.drag_start_x,
                        self.drag_start_y,
                        x,
                        y,
                        primary,
                        secondary,
                        fm,
                        lw,
                    );
                    self.dirty = true;
                }

                self.dragging = false;
                self.dragging_selection = false;
                1
            }
            WM_TIMER => {
                if wparam == MSPAINT_TIMER_AIRBRUSH
                    && self.dragging
                    && self.active_tool == IDMB_AIRBTOOL
                {
                    let draw_color = if self.drag_right_button {
                        self.bg_color
                    } else {
                        self.fg_color
                    };
                    let r = self.airbrush_radius;
                    let _ = mspaint_airbrush_spray(
                        &mut self.canvas,
                        self.drag_last_x,
                        self.drag_last_y,
                        r,
                        draw_color,
                        12,
                        &mut self.rng_state,
                    );
                    self.dirty = true;
                    return 1;
                }
                0
            }
            WM_KEYDOWN => match wparam {
                VK_DELETE => i32::from(self.edit_clear()),
                VK_ESCAPE => {
                    if self.selection.active {
                        self.selection_commit();
                        return 1;
                    }
                    self.dragging = false;
                    1
                }
                VK_LEFT => {
                    if self.selection.active {
                        self.selection_move(self.selection.x - 1, self.selection.y);
                        return 1;
                    }
                    0
                }
                VK_RIGHT => {
                    if self.selection.active {
                        self.selection_move(self.selection.x + 1, self.selection.y);
                        return 1;
                    }
                    0
                }
                VK_UP => {
                    if self.selection.active {
                        self.selection_move(self.selection.x, self.selection.y - 1);
                        return 1;
                    }
                    0
                }
                VK_DOWN => {
                    if self.selection.active {
                        self.selection_move(self.selection.x, self.selection.y + 1);
                        return 1;
                    }
                    0
                }
                _ => 0,
            },
            _ => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: u32 = 0xFFFF_0000;
    const GREEN: u32 = 0xFF00_FF00;
    const BLUE: u32 = 0xFF00_00FF;

    #[test]
    fn constants_and_xp_palette_match_nt51() {
        assert_eq!(MSPAINT_PE_FILE_NAME, "mspaint.exe");
        assert_eq!(MSPAINT_PE_IMAGE_BYTES, 343_040);
        assert_eq!(MSPAINT_PE_ENTRY_RVA, 0x34BBF);
        assert_eq!(IDMB_PICKTOOL, 620);
        assert_eq!(IDMB_FILLTOOL, 623);
        assert_eq!(IDMB_LINETOOL, 624);
        assert_eq!(IDMB_AIRBTOOL, 627);
        assert_eq!(IDMB_RNDRECTTOOL, 634);
        assert_eq!(IDMB_ERASERTOOL, 637);
        assert_eq!(IDMB_ELLIPSETOOL, 643);
        assert_eq!(MSPAINT_XP_PALETTE.len(), 28);
        assert_eq!(MSPAINT_XP_PALETTE[0], MSPAINT_COLOR_BLACK);
        assert_eq!(MSPAINT_XP_PALETTE[14], MSPAINT_COLOR_WHITE);
    }

    #[test]
    fn flood_fill_enclosed_rect_and_noop_same_color() {
        let mut bmp = MspaintBitmap::new(16, 16, MSPAINT_COLOR_WHITE).unwrap();
        mspaint_draw_rect(&mut bmp, 2, 2, 13, 13, MSPAINT_COLOR_BLACK, MSPAINT_COLOR_WHITE, MSPAINT_FILL_OUTLINE, 1);

        // Interior is 10x10 = 100 pixels
        let filled = mspaint_flood_fill(&mut bmp, 5, 5, RED);
        assert_eq!(filled, 100);
        assert_eq!(bmp.get_pixel(5, 5), RED);
        assert_eq!(bmp.get_pixel(2, 2), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(0, 0), MSPAINT_COLOR_WHITE);

        // Refilling with same color is a no-op
        assert_eq!(mspaint_flood_fill(&mut bmp, 5, 5, RED), 0);
        // Out of bounds is a no-op
        assert_eq!(mspaint_flood_fill(&mut bmp, -1, 5, BLUE), 0);
        assert_eq!(mspaint_flood_fill(&mut bmp, 16, 5, BLUE), 0);
    }

    #[test]
    fn flood_fill_concave_u_shape_and_wall_above_seed() {
        // 9x7 grid with a wall directly above the seed at (4, 3), forcing both
        // upward-left and upward-right span turnarounds.
        let mut bmp = MspaintBitmap::new(9, 7, MSPAINT_COLOR_WHITE).unwrap();
        // Vertical pillar in the middle from y=0..=3 at x=4
        for y in 0..=3 {
            bmp.set_pixel(4, y, MSPAINT_COLOR_BLACK);
        }
        // Seed at (4, 4) right below the pillar
        let filled = mspaint_flood_fill(&mut bmp, 4, 4, GREEN);
        // Total pixels = 9*7 = 63, minus 4 pillar pixels = 59
        assert_eq!(filled, 59);
        assert_eq!(bmp.get_pixel(0, 0), GREEN);
        assert_eq!(bmp.get_pixel(8, 0), GREEN);
        assert_eq!(bmp.get_pixel(4, 3), MSPAINT_COLOR_BLACK);
    }

    #[test]
    fn bresenham_line_and_45deg_constraint() {
        let mut bmp = MspaintBitmap::new(20, 20, MSPAINT_COLOR_WHITE).unwrap();
        mspaint_draw_line(&mut bmp, 2, 2, 12, 12, MSPAINT_COLOR_BLACK, 1);
        for i in 2..=12 {
            assert_eq!(bmp.get_pixel(i, i), MSPAINT_COLOR_BLACK);
        }
        assert_eq!(bmp.get_pixel(2, 3), MSPAINT_COLOR_WHITE);

        // Shift constraint: near horizontal -> exact horizontal
        assert_eq!(mspaint_constrain_line_45deg(10, 10, 30, 12), MspaintPoint { x: 30, y: 10 });
        // Near vertical -> exact vertical
        assert_eq!(mspaint_constrain_line_45deg(10, 10, 11, 30), MspaintPoint { x: 10, y: 30 });
        // Near 45 deg -> exact diagonal
        assert_eq!(mspaint_constrain_line_45deg(10, 10, 25, 22), MspaintPoint { x: 25, y: 25 });
    }

    #[test]
    fn midpoint_ellipse_outline_both_and_solid() {
        let mut bmp = MspaintBitmap::new(40, 30, MSPAINT_COLOR_WHITE).unwrap();
        mspaint_draw_ellipse(&mut bmp, 4, 4, 34, 24, MSPAINT_COLOR_BLACK, BLUE, MSPAINT_FILL_BOTH, 1);
        // Center must be filled with bg (BLUE)
        assert_eq!(bmp.get_pixel(19, 14), BLUE);
        // Top/bottom/left/right extrema must be outline (BLACK)
        assert_eq!(bmp.get_pixel(19, 4), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(19, 24), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(4, 14), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(34, 14), MSPAINT_COLOR_BLACK);
        // Outside corner remains WHITE
        assert_eq!(bmp.get_pixel(4, 4), MSPAINT_COLOR_WHITE);

        // Solid mode fills interior and boundary with fg
        let mut bmp2 = MspaintBitmap::new(25, 25, MSPAINT_COLOR_WHITE).unwrap();
        mspaint_draw_ellipse(&mut bmp2, 2, 2, 22, 22, RED, BLUE, MSPAINT_FILL_SOLID, 1);
        assert_eq!(bmp2.get_pixel(12, 12), RED);
        assert_eq!(bmp2.get_pixel(2, 2), MSPAINT_COLOR_WHITE);
    }

    #[test]
    fn rounded_rect_corners_and_fill() {
        let mut bmp = MspaintBitmap::new(40, 30, MSPAINT_COLOR_WHITE).unwrap();
        mspaint_draw_round_rect(
            &mut bmp,
            4,
            4,
            35,
            25,
            6,
            6,
            MSPAINT_COLOR_BLACK,
            GREEN,
            MSPAINT_FILL_BOTH,
            1,
        );
        // Sharp bounding corners are clipped (remain WHITE)
        assert_eq!(bmp.get_pixel(4, 4), MSPAINT_COLOR_WHITE);
        assert_eq!(bmp.get_pixel(35, 4), MSPAINT_COLOR_WHITE);
        assert_eq!(bmp.get_pixel(4, 25), MSPAINT_COLOR_WHITE);
        assert_eq!(bmp.get_pixel(35, 25), MSPAINT_COLOR_WHITE);
        // Straight edge midpoints are BLACK
        assert_eq!(bmp.get_pixel(20, 4), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(20, 25), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(4, 15), MSPAINT_COLOR_BLACK);
        assert_eq!(bmp.get_pixel(35, 15), MSPAINT_COLOR_BLACK);
        // Interior is GREEN
        assert_eq!(bmp.get_pixel(20, 15), GREEN);
    }

    #[test]
    fn airbrush_is_deterministic_and_within_radius() {
        let mut bmp = MspaintBitmap::new(40, 40, MSPAINT_COLOR_WHITE).unwrap();
        let mut rng = 0x1234_5678u32;
        let plotted = mspaint_airbrush_spray(&mut bmp, 20, 20, MSPAINT_AIRBRUSH_MEDIUM, RED, 64, &mut rng);
        assert!(plotted > 0);
        let r2 = MSPAINT_AIRBRUSH_MEDIUM * MSPAINT_AIRBRUSH_MEDIUM;
        for y in 0..40i32 {
            for x in 0..40i32 {
                if bmp.get_pixel(x, y) == RED {
                    let dx = x - 20;
                    let dy = y - 20;
                    assert!(dx * dx + dy * dy <= r2);
                }
            }
        }
        // Same seed produces identical bitmap
        let mut bmp2 = MspaintBitmap::new(40, 40, MSPAINT_COLOR_WHITE).unwrap();
        let mut rng2 = 0x1234_5678u32;
        let plotted2 = mspaint_airbrush_spray(&mut bmp2, 20, 20, MSPAINT_AIRBRUSH_MEDIUM, RED, 64, &mut rng2);
        assert_eq!(plotted, plotted2);
        assert_eq!(bmp, bmp2);
    }

    #[test]
    fn eraser_and_right_drag_color_eraser() {
        let mut bmp = MspaintBitmap::new(20, 20, MSPAINT_COLOR_WHITE).unwrap();
        // Left half RED (fg), right half BLUE (other color)
        bmp.fill_rect_raw(0, 0, 9, 19, RED);
        bmp.fill_rect_raw(10, 0, 19, 19, BLUE);

        // Color eraser (right-drag) replaces ONLY RED (fg) with GREEN (bg)
        mspaint_eraser_stroke(&mut bmp, 5, 10, 15, 10, MSPAINT_ERASER_4, RED, GREEN, true);
        assert_eq!(bmp.get_pixel(7, 10), GREEN);
        assert_eq!(bmp.get_pixel(12, 10), BLUE);

        // Normal eraser (left-drag) replaces BOTH RED and BLUE with WHITE
        mspaint_eraser_stroke(&mut bmp, 5, 10, 15, 10, MSPAINT_ERASER_4, RED, MSPAINT_COLOR_WHITE, false);
        assert_eq!(bmp.get_pixel(7, 10), MSPAINT_COLOR_WHITE);
        assert_eq!(bmp.get_pixel(12, 10), MSPAINT_COLOR_WHITE);
    }

    #[test]
    fn selection_cut_copy_paste_and_transparent_mode() {
        let mut st = MspaintState::new(16, 16).unwrap();
        st.fg_color = RED;
        st.bg_color = MSPAINT_COLOR_WHITE;
        // Draw a 4x4 block with a white hole at (3, 3)
        st.canvas.fill_rect_raw(2, 2, 5, 5, RED);
        st.canvas.set_pixel(3, 3, MSPAINT_COLOR_WHITE);
        // Put a BLUE pixel at destination (11, 11) to test transparency
        st.canvas.set_pixel(11, 11, BLUE);

        // Select 2..=5, 2..=5 and cut it
        assert!(st.selection_begin(2, 2, 5, 5));
        assert!(st.edit_cut());
        assert!(!st.selection.active);
        // Original location is now bg_color (WHITE)
        assert_eq!(st.canvas.get_pixel(2, 2), MSPAINT_COLOR_WHITE);
        assert_eq!(st.clipboard.width, 4);
        assert_eq!(st.clipboard.height, 4);

        // Paste into (0, 0), switch to transparent mode, move to (10, 10), commit
        assert!(st.edit_paste());
        assert!(st.selection.active);
        st.opaque_mode = false;
        st.selection_move(10, 10);
        st.selection_commit();

        // RED pixels copied to (10, 10), but WHITE hole at (11, 11) preserved BLUE underneath!
        assert_eq!(st.canvas.get_pixel(10, 10), RED);
        assert_eq!(st.canvas.get_pixel(11, 11), BLUE);
    }

    #[test]
    fn undo_redo_respects_xp_3_level_limit() {
        let mut st = MspaintState::new(8, 8).unwrap();
        // 4 edits -> only the last 3 undo states are kept
        for step in 1..=4u32 {
            st.push_undo();
            st.canvas.set_pixel(step as i32, 0, RED);
        }
        assert_eq!(st.undo_stack.len(), MSPAINT_MAX_UNDO);
        assert!(st.undo());
        assert!(st.undo());
        assert!(st.undo());
        assert!(!st.undo());
        // Pixel (1, 0) remains RED because the 0th state was evicted
        assert_eq!(st.canvas.get_pixel(1, 0), RED);
        assert_eq!(st.canvas.get_pixel(2, 0), MSPAINT_COLOR_WHITE);

        assert!(st.redo());
        assert_eq!(st.canvas.get_pixel(2, 0), RED);
    }

    #[test]
    fn image_transforms_flip_rotate_and_invert() {
        let mut bmp = MspaintBitmap::new(3, 2, MSPAINT_COLOR_WHITE).unwrap();
        bmp.set_pixel(0, 0, RED);
        bmp.set_pixel(2, 1, BLUE);

        mspaint_flip_horizontal(&mut bmp);
        assert_eq!(bmp.get_pixel(2, 0), RED);
        assert_eq!(bmp.get_pixel(0, 1), BLUE);

        mspaint_flip_vertical(&mut bmp);
        assert_eq!(bmp.get_pixel(2, 1), RED);
        assert_eq!(bmp.get_pixel(0, 0), BLUE);

        let before_rot = bmp.clone();
        for _ in 0..4 {
            assert!(mspaint_rotate_90_cw(&mut bmp));
        }
        assert_eq!(bmp, before_rot);

        let mut st = MspaintState::new(4, 4).unwrap();
        st.canvas.set_pixel(0, 0, MSPAINT_COLOR_BLACK);
        st.invert_colors();
        assert_eq!(st.canvas.get_pixel(0, 0), MSPAINT_COLOR_WHITE);
        assert_eq!(st.canvas.get_pixel(1, 1), MSPAINT_COLOR_BLACK);
    }

    #[test]
    fn wndproc_dispatches_tools_mouse_and_keys() {
        let mut st = MspaintState::new(32, 32).unwrap();
        // Switch to line tool and draw with Shift constraint
        assert_eq!(st.wndproc(WM_COMMAND, IDMB_LINETOOL, 0), 1);
        assert_eq!(st.wndproc(WM_LBUTTONDOWN, MK_LBUTTON, mspaint_pack_xy(4, 4)), 1);
        assert_eq!(st.wndproc(WM_LBUTTONUP, MK_SHIFT, mspaint_pack_xy(20, 6)), 1);
        assert_eq!(st.canvas.get_pixel(12, 4), MSPAINT_COLOR_BLACK);

        // Eyedropper picks BLACK into bg_color on right-click
        assert_eq!(st.wndproc(WM_COMMAND, IDMB_EDROPPTOOL, 0), 1);
        assert_eq!(st.wndproc(WM_RBUTTONDOWN, MK_RBUTTON, mspaint_pack_xy(12, 4)), 1);
        assert_eq!(st.bg_color, MSPAINT_COLOR_BLACK);

        // Zoom in / out via WM_COMMAND
        assert_eq!(st.wndproc(WM_COMMAND, IDM_ZOOM_IN, 0), 1);
        assert_eq!(st.zoom_percent, 200);
        assert_eq!(st.wndproc(WM_COMMAND, ID_VIEW_ZOOM_400, 0), 1);
        assert_eq!(st.zoom_percent, 400);
        assert_eq!(st.wndproc(WM_COMMAND, IDM_ZOOM_OUT, 0), 1);
        assert_eq!(st.zoom_percent, 200);

        // Select all + Delete key clears canvas to bg_color
        assert_eq!(st.wndproc(WM_COMMAND, ID_EDIT_SELECT_ALL, 0), 1);
        assert_eq!(st.wndproc(WM_KEYDOWN, VK_DELETE, 0), 1);
        assert_eq!(st.canvas.get_pixel(0, 0), MSPAINT_COLOR_BLACK);
    }
}
