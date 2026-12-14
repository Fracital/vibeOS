//! All 16 NT 5.1 Paint tools and interactive mouse drag state machine ported
//! 1:1 from `imgtools.cpp`, `t_curve.cpp`, `t_poly.cpp`, `t_fhsel.cpp`, and
//! `t_text.cpp`.

use alloc::string::String;
use alloc::vec::Vec;

use super::canvas::{BrushShape, PaintCanvas, Rgba};
use super::rc::{
    IDMB_AIRBSHTOOL, IDMB_CBRUSHTOOL, IDMB_CURVETOOL, IDMB_ELLIPSETOOL, IDMB_ERASERTOOL,
    IDMB_FELLIPSETOOL, IDMB_FILLTOOL, IDMB_FRECTTOOL, IDMB_FRNDRECTTOOL, IDMB_LINETOOL,
    IDMB_PENCILTOOL, IDMB_PICKRGNTOOL, IDMB_PICKTOOL, IDMB_POLYGONTOOL, IDMB_RECTTOOL,
    IDMB_RNDRECTTOOL, IDMB_ZOOMTOOL, IDMX_TEXTTOOL, IDMY_PICKCOLOR,
};

// PORT-REF: mspaint.exe:toolbox.cpp:rgidm
/// All 16 NT 5.1 Paint tools in toolbox order.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ToolKind {
    FreeFormSelect,
    Select,
    Eraser,
    Fill,
    PickColor,
    Magnifier,
    Pencil,
    Brush,
    Airbrush,
    Text,
    Line,
    Curve,
    Rectangle,
    Polygon,
    Ellipse,
    RoundedRectangle,
}

impl ToolKind {
    // PORT-REF: mspaint.exe:imgtools.cpp:CImgTool::FromID
    pub const fn from_cmd_id(cmd_id: u16) -> Option<Self> {
        match cmd_id {
            IDMB_PICKRGNTOOL => Some(Self::FreeFormSelect),
            IDMB_PICKTOOL => Some(Self::Select),
            IDMB_ERASERTOOL => Some(Self::Eraser),
            IDMB_FILLTOOL => Some(Self::Fill),
            IDMY_PICKCOLOR => Some(Self::PickColor),
            IDMB_ZOOMTOOL => Some(Self::Magnifier),
            IDMB_PENCILTOOL => Some(Self::Pencil),
            IDMB_CBRUSHTOOL => Some(Self::Brush),
            IDMB_AIRBSHTOOL => Some(Self::Airbrush),
            IDMX_TEXTTOOL => Some(Self::Text),
            IDMB_LINETOOL => Some(Self::Line),
            IDMB_CURVETOOL => Some(Self::Curve),
            IDMB_RECTTOOL | IDMB_FRECTTOOL => Some(Self::Rectangle),
            IDMB_POLYGONTOOL => Some(Self::Polygon),
            IDMB_ELLIPSETOOL | IDMB_FELLIPSETOOL => Some(Self::Ellipse),
            IDMB_RNDRECTTOOL | IDMB_FRNDRECTTOOL => Some(Self::RoundedRectangle),
            _ => None,
        }
    }

    // PORT-REF: mspaint.exe:imgtools.h:CImgTool::GetCmdID
    pub const fn cmd_id(self) -> u16 {
        match self {
            Self::FreeFormSelect => IDMB_PICKRGNTOOL,
            Self::Select => IDMB_PICKTOOL,
            Self::Eraser => IDMB_ERASERTOOL,
            Self::Fill => IDMB_FILLTOOL,
            Self::PickColor => IDMY_PICKCOLOR,
            Self::Magnifier => IDMB_ZOOMTOOL,
            Self::Pencil => IDMB_PENCILTOOL,
            Self::Brush => IDMB_CBRUSHTOOL,
            Self::Airbrush => IDMB_AIRBSHTOOL,
            Self::Text => IDMX_TEXTTOOL,
            Self::Line => IDMB_LINETOOL,
            Self::Curve => IDMB_CURVETOOL,
            Self::Rectangle => IDMB_RECTTOOL,
            Self::Polygon => IDMB_POLYGONTOOL,
            Self::Ellipse => IDMB_ELLIPSETOOL,
            Self::RoundedRectangle => IDMB_RNDRECTTOOL,
        }
    }

    /// True if selecting this tool preserves `prev_tool` and auto-returns after
    /// one click (`CPickColorTool` and `CZoomTool` in `imgtools.cpp`).
    pub const fn is_transient(self) -> bool {
        matches!(self, Self::PickColor | Self::Magnifier)
    }
}

// PORT-REF: mspaint.exe:imgtools.cpp:CClosedFormTool::OnClickOptions
/// Closed-shape border/fill options box (3 entries in NT 5.1 toolbox).
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ShapeFillMode {
    BorderOnly,
    BorderAndFill,
    FillOnly,
}

impl ShapeFillMode {
    pub const fn has_border(self) -> bool {
        matches!(self, Self::BorderOnly | Self::BorderAndFill)
    }

    pub const fn is_filled(self) -> bool {
        matches!(self, Self::BorderAndFill | Self::FillOnly)
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Right,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct SelectionRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl SelectionRect {
    pub fn from_points(a: (i32, i32), b: (i32, i32)) -> Self {
        Self {
            left: a.0.min(b.0),
            top: a.1.min(b.1),
            right: a.0.max(b.0),
            bottom: a.1.max(b.1),
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

// PORT-REF: mspaint.exe:imgtools.cpp:CLineTool::AdjustPointsForConstraint
/// Constrain a line endpoint to horizontal, vertical, or 45-degree diagonal
/// when Shift is held.
pub fn constrain_line(start: (i32, i32), end: (i32, i32)) -> (i32, i32) {
    let dx = end.0 - start.0;
    let dy = end.1 - start.1;
    let adx = dx.abs();
    let ady = dy.abs();
    if adx > ady * 2 {
        (end.0, start.1)
    } else if ady > adx * 2 {
        (start.0, end.1)
    } else {
        let d = adx.max(ady);
        (
            start.0 + if dx >= 0 { d } else { -d },
            start.1 + if dy >= 0 { d } else { -d },
        )
    }
}

// PORT-REF: mspaint.exe:imgtools.cpp:CRubberTool::AdjustPointsForConstraint
/// Constrain a bounding box to a square when Shift is held.
pub fn constrain_square(start: (i32, i32), end: (i32, i32)) -> (i32, i32) {
    let dx = end.0 - start.0;
    let dy = end.1 - start.1;
    let d = dx.abs().max(dy.abs());
    (
        start.0 + if dx >= 0 { d } else { -d },
        start.1 + if dy >= 0 { d } else { -d },
    )
}

// PORT-REF: mspaint.exe:imgtools.cpp:CImgTool
/// Active tool state and drag controller for NT 5.1 Paint.
#[derive(Clone, Debug)]
pub struct ToolController {
    pub active_tool: ToolKind,
    pub prev_tool: ToolKind,
    pub fg_color: Rgba,
    pub bg_color: Rgba,
    pub stroke_width: u32,
    pub brush_shape: BrushShape,
    pub brush_width: u32,
    pub eraser_size: u32,
    pub airbrush_diameter: u32,
    pub fill_mode: ShapeFillMode,
    pub zoom_option: u8,
    pub dragging: bool,
    pub drag_button: MouseButton,
    pub drag_start: (i32, i32),
    pub drag_prev: (i32, i32),
    pub selection: Option<SelectionRect>,
    pub freehand_selection: Vec<(i32, i32)>,
    pub polygon_points: Vec<(i32, i32)>,
    pub curve_points: Vec<(i32, i32)>,
    pub text_box: Option<SelectionRect>,
    pub text_buffer: String,
    pub airbrush_rng: u32,
}

impl Default for ToolController {
    fn default() -> Self {
        Self::new()
    }
}

impl ToolController {
    // PORT-REF: mspaint.exe:imgtools.cpp:c_pCurrentImgTool
    pub fn new() -> Self {
        Self {
            active_tool: ToolKind::Pencil,
            prev_tool: ToolKind::Pencil,
            fg_color: Rgba::BLACK,
            bg_color: Rgba::WHITE,
            stroke_width: 1,
            brush_shape: BrushShape::Round,
            brush_width: 4,
            eraser_size: 8,
            airbrush_diameter: 8,
            fill_mode: ShapeFillMode::BorderOnly,
            zoom_option: 4,
            dragging: false,
            drag_button: MouseButton::Left,
            drag_start: (0, 0),
            drag_prev: (0, 0),
            selection: None,
            freehand_selection: Vec::new(),
            polygon_points: Vec::new(),
            curve_points: Vec::new(),
            text_box: None,
            text_buffer: String::new(),
            airbrush_rng: 0x1337_5151,
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CImgTool::Select
    pub fn select_tool(&mut self, tool: ToolKind) {
        if self.active_tool == tool && tool.is_transient() {
            self.active_tool = self.prev_tool;
            return;
        }
        if !self.active_tool.is_transient() && self.active_tool != tool {
            self.prev_tool = self.active_tool;
        }
        self.active_tool = tool;
        self.dragging = false;
        self.polygon_points.clear();
        self.curve_points.clear();
    }

    pub fn select_tool_by_id(&mut self, cmd_id: u16) -> bool {
        if let Some(tool) = ToolKind::from_cmd_id(cmd_id) {
            self.select_tool(tool);
            true
        } else {
            false
        }
    }

    fn colors_for_button(&self, button: MouseButton) -> (Rgba, Rgba) {
        match button {
            MouseButton::Left => (self.fg_color, self.bg_color),
            MouseButton::Right => (self.bg_color, self.fg_color),
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CImgTool::OnStartDrag
    pub fn on_mouse_down(
        &mut self,
        canvas: &mut PaintCanvas,
        x: i32,
        y: i32,
        button: MouseButton,
        shift: bool,
    ) {
        self.dragging = true;
        self.drag_button = button;
        self.drag_start = (x, y);
        self.drag_prev = (x, y);
        let (primary, secondary) = self.colors_for_button(button);

        match self.active_tool {
            ToolKind::Pencil => {
                canvas.push_undo("Pencil");
                canvas.set_pixel(x, y, primary);
            }
            ToolKind::Brush => {
                canvas.push_undo("Brush");
                canvas.draw_brush_stamp(x, y, primary, self.brush_width, self.brush_shape);
            }
            ToolKind::Eraser => {
                canvas.push_undo("Eraser");
                let color_eraser = matches!(button, MouseButton::Right);
                canvas.erase_line(
                    x,
                    y,
                    x,
                    y,
                    self.bg_color,
                    self.fg_color,
                    self.eraser_size,
                    color_eraser,
                );
            }
            ToolKind::Airbrush => {
                canvas.push_undo("Airbrush");
                canvas.draw_airbrush(x, y, primary, self.airbrush_diameter, &mut self.airbrush_rng);
            }
            ToolKind::Fill => {
                canvas.push_undo("Flood Fill");
                canvas.flood_fill(x, y, primary);
                self.dragging = false;
            }
            ToolKind::PickColor => {
                if let Some(picked) = canvas.get_pixel(x, y) {
                    match button {
                        MouseButton::Left => self.fg_color = picked,
                        MouseButton::Right => self.bg_color = picked,
                    }
                }
            }
            ToolKind::Magnifier => {
                if canvas.zoom > 1 {
                    canvas.set_zoom(1);
                } else {
                    canvas.set_zoom(self.zoom_option);
                }
                self.dragging = false;
                self.active_tool = self.prev_tool;
            }
            ToolKind::Select => {
                self.selection = Some(SelectionRect::from_points((x, y), (x, y)));
            }
            ToolKind::FreeFormSelect => {
                self.freehand_selection.clear();
                self.freehand_selection.push((x, y));
            }
            ToolKind::Text => {
                self.text_box = Some(SelectionRect::from_points((x, y), (x, y)));
            }
            ToolKind::Polygon => {
                if self.polygon_points.is_empty() {
                    self.polygon_points.push((x, y));
                    self.polygon_points.push((x, y));
                } else {
                    let prev = *self.polygon_points.last().unwrap_or(&(x, y));
                    let pt = if shift { constrain_line(prev, (x, y)) } else { (x, y) };
                    self.polygon_points.push(pt);
                }
            }
            ToolKind::Curve => {
                if self.curve_points.is_empty() {
                    self.curve_points.push((x, y));
                    self.curve_points.push((x, y));
                } else if self.curve_points.len() == 2 {
                    self.curve_points.push((x, y));
                } else if self.curve_points.len() == 3 {
                    self.curve_points.push((x, y));
                }
            }
            ToolKind::Line
            | ToolKind::Rectangle
            | ToolKind::Ellipse
            | ToolKind::RoundedRectangle => {
                let _ = secondary;
            }
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CImgTool::OnDrag
    pub fn on_mouse_move(
        &mut self,
        canvas: &mut PaintCanvas,
        x: i32,
        y: i32,
        shift: bool,
    ) {
        if !self.dragging {
            return;
        }
        let (primary, _) = self.colors_for_button(self.drag_button);
        let (px, py) = self.drag_prev;

        match self.active_tool {
            ToolKind::Pencil => {
                let pt = if shift { constrain_line((px, py), (x, y)) } else { (x, y) };
                canvas.draw_line_bresenham(px, py, pt.0, pt.1, primary, 1);
                self.drag_prev = pt;
            }
            ToolKind::Brush => {
                canvas.draw_brush_line(px, py, x, y, primary, self.brush_width, self.brush_shape);
                self.drag_prev = (x, y);
            }
            ToolKind::Eraser => {
                let color_eraser = matches!(self.drag_button, MouseButton::Right);
                canvas.erase_line(
                    px,
                    py,
                    x,
                    y,
                    self.bg_color,
                    self.fg_color,
                    self.eraser_size,
                    color_eraser,
                );
                self.drag_prev = (x, y);
            }
            ToolKind::Airbrush => {
                canvas.draw_airbrush(x, y, primary, self.airbrush_diameter, &mut self.airbrush_rng);
                self.drag_prev = (x, y);
            }
            ToolKind::PickColor => {
                if let Some(picked) = canvas.get_pixel(x, y) {
                    match self.drag_button {
                        MouseButton::Left => self.fg_color = picked,
                        MouseButton::Right => self.bg_color = picked,
                    }
                }
                self.drag_prev = (x, y);
            }
            ToolKind::Select => {
                self.selection = Some(SelectionRect::from_points(self.drag_start, (x, y)));
                self.drag_prev = (x, y);
            }
            ToolKind::FreeFormSelect => {
                self.freehand_selection.push((x, y));
                self.drag_prev = (x, y);
            }
            ToolKind::Text => {
                self.text_box = Some(SelectionRect::from_points(self.drag_start, (x, y)));
                self.drag_prev = (x, y);
            }
            ToolKind::Polygon => {
                if let Some(last) = self.polygon_points.last_mut() {
                    *last = (x, y);
                }
                self.drag_prev = (x, y);
            }
            ToolKind::Curve => {
                if let Some(last) = self.curve_points.last_mut() {
                    *last = (x, y);
                }
                self.drag_prev = (x, y);
            }
            ToolKind::Line
            | ToolKind::Rectangle
            | ToolKind::Ellipse
            | ToolKind::RoundedRectangle
            | ToolKind::Fill
            | ToolKind::Magnifier => {
                self.drag_prev = (x, y);
            }
        }
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CImgTool::OnEndDrag
    pub fn on_mouse_up(
        &mut self,
        canvas: &mut PaintCanvas,
        x: i32,
        y: i32,
        shift: bool,
    ) {
        if !self.dragging {
            return;
        }
        self.dragging = false;
        let (primary, secondary) = self.colors_for_button(self.drag_button);
        let fill_color = if self.fill_mode == ShapeFillMode::FillOnly {
            primary
        } else {
            secondary
        };

        match self.active_tool {
            ToolKind::PickColor => {
                if let Some(picked) = canvas.get_pixel(x, y) {
                    match self.drag_button {
                        MouseButton::Left => self.fg_color = picked,
                        MouseButton::Right => self.bg_color = picked,
                    }
                }
                // PORT-REF: mspaint.exe:imgtools.cpp:CPickColorTool::OnEndDrag
                self.active_tool = self.prev_tool;
            }
            ToolKind::Line => {
                let end = if shift {
                    constrain_line(self.drag_start, (x, y))
                } else {
                    (x, y)
                };
                canvas.push_undo("Line");
                canvas.draw_line_bresenham(
                    self.drag_start.0,
                    self.drag_start.1,
                    end.0,
                    end.1,
                    primary,
                    self.stroke_width,
                );
            }
            ToolKind::Rectangle => {
                let end = if shift {
                    constrain_square(self.drag_start, (x, y))
                } else {
                    (x, y)
                };
                canvas.push_undo("Rectangle");
                canvas.draw_rect(
                    self.drag_start.0,
                    self.drag_start.1,
                    end.0,
                    end.1,
                    primary,
                    fill_color,
                    self.stroke_width,
                    self.fill_mode.has_border(),
                    self.fill_mode.is_filled(),
                );
            }
            ToolKind::RoundedRectangle => {
                let end = if shift {
                    constrain_square(self.drag_start, (x, y))
                } else {
                    (x, y)
                };
                canvas.push_undo("Rounded Rectangle");
                canvas.draw_round_rect(
                    self.drag_start.0,
                    self.drag_start.1,
                    end.0,
                    end.1,
                    16,
                    16,
                    primary,
                    fill_color,
                    self.stroke_width,
                    self.fill_mode.has_border(),
                    self.fill_mode.is_filled(),
                );
            }
            ToolKind::Ellipse => {
                let end = if shift {
                    constrain_square(self.drag_start, (x, y))
                } else {
                    (x, y)
                };
                canvas.push_undo("Ellipse");
                canvas.draw_ellipse(
                    self.drag_start.0,
                    self.drag_start.1,
                    end.0,
                    end.1,
                    primary,
                    fill_color,
                    self.stroke_width,
                    self.fill_mode.has_border(),
                    self.fill_mode.is_filled(),
                );
            }
            ToolKind::Curve => {
                if let Some(last) = self.curve_points.last_mut() {
                    *last = (x, y);
                }
                if self.curve_points.len() == 4 {
                    let p0 = self.curve_points[0];
                    let p3 = self.curve_points[1];
                    let p1 = self.curve_points[2];
                    let p2 = self.curve_points[3];
                    canvas.push_undo("Curve");
                    canvas.draw_cubic_bezier(p0, p1, p2, p3, primary, self.stroke_width);
                    self.curve_points.clear();
                }
            }
            ToolKind::Polygon => {
                if let Some(last) = self.polygon_points.last_mut() {
                    *last = (x, y);
                }
                // Closing near the first vertex finishes the polygon.
                if self.polygon_points.len() >= 3 {
                    let first = self.polygon_points[0];
                    if (first.0 - x).abs() <= 2 && (first.1 - y).abs() <= 2 {
                        self.finish_polygon(canvas);
                    }
                }
            }
            ToolKind::Select => {
                self.selection = Some(SelectionRect::from_points(self.drag_start, (x, y)));
            }
            ToolKind::FreeFormSelect => {
                if !self.freehand_selection.is_empty() {
                    let min_x = self.freehand_selection.iter().map(|p| p.0).min().unwrap_or(x);
                    let max_x = self.freehand_selection.iter().map(|p| p.0).max().unwrap_or(x);
                    let min_y = self.freehand_selection.iter().map(|p| p.1).min().unwrap_or(y);
                    let max_y = self.freehand_selection.iter().map(|p| p.1).max().unwrap_or(y);
                    self.selection = Some(SelectionRect {
                        left: min_x,
                        top: min_y,
                        right: max_x,
                        bottom: max_y,
                    });
                }
            }
            ToolKind::Text => {
                self.text_box = Some(SelectionRect::from_points(self.drag_start, (x, y)));
            }
            ToolKind::Pencil
            | ToolKind::Brush
            | ToolKind::Eraser
            | ToolKind::Airbrush
            | ToolKind::Fill
            | ToolKind::Magnifier => {}
        }
    }

    // PORT-REF: mspaint.exe:t_poly.cpp:CPolygonTool::EndMultiptOperation
    pub fn finish_polygon(&mut self, canvas: &mut PaintCanvas) {
        if self.polygon_points.len() >= 2 {
            let (primary, secondary) = self.colors_for_button(self.drag_button);
            let fill_color = if self.fill_mode == ShapeFillMode::FillOnly {
                primary
            } else {
                secondary
            };
            canvas.push_undo("Polygon");
            canvas.draw_polygon(
                &self.polygon_points,
                primary,
                fill_color,
                self.stroke_width,
                self.fill_mode.has_border(),
                self.fill_mode.is_filled(),
            );
        }
        self.polygon_points.clear();
        self.dragging = false;
    }

    // PORT-REF: mspaint.exe:imgtools.cpp:CImgTool::OnCancel
    pub fn on_cancel(&mut self) {
        self.dragging = false;
        self.polygon_points.clear();
        self.curve_points.clear();
        self.selection = None;
        self.freehand_selection.clear();
    }
}
