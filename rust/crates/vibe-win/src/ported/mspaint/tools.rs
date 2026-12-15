//! All 16 NT 5.1 Paint tools and interactive mouse drag state machine ported
//! 1:1 from `imgtools.cpp`, `t_curve.cpp`, `t_poly.cpp`, `t_fhsel.cpp`, and
//! `t_text.cpp`.

use alloc::string::String;
use alloc::vec::Vec;

use super::canvas::{BrushShape, PaintCanvas, Rgba, TextAlignH, TextAlignV, TextStyle};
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

    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x <= self.right && y >= self.top && y <= self.bottom
    }
}

/// Floating cutout pixel buffer lifted during interactive Select / Move.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FloatingSelection {
    pub orig_rect: SelectionRect,
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<Rgba>,
    pub drag_offset: (i32, i32),
    pub moving: bool,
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
    pub floating_selection: Option<FloatingSelection>,
    pub freehand_selection: Vec<(i32, i32)>,
    pub polygon_points: Vec<(i32, i32)>,
    pub curve_points: Vec<(i32, i32)>,
    pub text_box: Option<SelectionRect>,
    pub text_buffer: String,
    pub text_bold: bool,
    pub text_italic: bool,
    pub text_underline: bool,
    pub text_scale: u32,
    pub airbrush_rng: u32,
    preview_backup: Option<Vec<Rgba>>,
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
            floating_selection: None,
            freehand_selection: Vec::new(),
            polygon_points: Vec::new(),
            curve_points: Vec::new(),
            text_box: None,
            text_buffer: String::new(),
            text_bold: false,
            text_italic: false,
            text_underline: false,
            text_scale: 1,
            airbrush_rng: 0x1337_5151,
            preview_backup: None,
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
        self.preview_backup = None;
        self.floating_selection = None;
    }

    /// Select a tool while cleanly committing any floating selection or text edit,
    /// or restoring any uncommitted rubber-band shape preview on `canvas`.
    pub fn select_tool_with_canvas(&mut self, tool: ToolKind, canvas: &mut PaintCanvas) {
        if self.active_tool == tool && tool.is_transient() {
            self.active_tool = self.prev_tool;
            return;
        }
        self.commit_active(canvas);
        self.select_tool(tool);
    }

    /// True if a live rubber-band preview or floating selection backup is currently active.
    pub fn has_live_preview(&self) -> bool {
        self.preview_backup.is_some()
    }

    fn restore_preview_keep(&self, canvas: &mut PaintCanvas) {
        if let Some(ref backup) = self.preview_backup {
            if backup.len() == canvas.pixels.len() {
                canvas.pixels.copy_from_slice(backup);
            }
        }
    }

    fn restore_preview_take(&mut self, canvas: &mut PaintCanvas) {
        if let Some(backup) = self.preview_backup.take() {
            if backup.len() == canvas.pixels.len() {
                canvas.pixels = backup;
            }
        }
    }

    /// Commit any active floating selection or text edit, or cancel incomplete shape previews.
    pub fn commit_active(&mut self, canvas: &mut PaintCanvas) {
        if self.floating_selection.is_some() {
            // Floating cutout is already blitted at its final position on canvas.
            self.floating_selection = None;
            self.preview_backup = None;
            self.dragging = false;
            return;
        }
        if self.text_box.is_some() && !self.text_buffer.is_empty() {
            self.commit_text(canvas);
            return;
        }
        if !self.polygon_points.is_empty() {
            self.finish_polygon(canvas);
            return;
        }
        if self.preview_backup.is_some() {
            self.restore_preview_take(canvas);
            self.curve_points.clear();
            self.dragging = false;
        }
    }

    fn render_shape_preview(&self, canvas: &mut PaintCanvas, x: i32, y: i32, shift: bool) {
        let (primary, secondary) = self.colors_for_button(self.drag_button);
        let fill_color = if self.fill_mode == ShapeFillMode::FillOnly {
            primary
        } else {
            secondary
        };
        match self.active_tool {
            ToolKind::Line => {
                let end = if shift {
                    constrain_line(self.drag_start, (x, y))
                } else {
                    (x, y)
                };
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
            ToolKind::Curve => match self.curve_points.len() {
                2 => {
                    let p0 = self.curve_points[0];
                    let p3 = self.curve_points[1];
                    canvas.draw_line_bresenham(p0.0, p0.1, p3.0, p3.1, primary, self.stroke_width);
                }
                3 => {
                    let p0 = self.curve_points[0];
                    let p3 = self.curve_points[1];
                    let p1 = self.curve_points[2];
                    canvas.draw_cubic_bezier(p0, p1, p1, p3, primary, self.stroke_width);
                }
                4 => {
                    let p0 = self.curve_points[0];
                    let p3 = self.curve_points[1];
                    let p1 = self.curve_points[2];
                    let p2 = self.curve_points[3];
                    canvas.draw_cubic_bezier(p0, p1, p2, p3, primary, self.stroke_width);
                }
                _ => {}
            },
            ToolKind::Polygon => {
                if self.polygon_points.len() >= 2 {
                    let sw = self.stroke_width.max(1);
                    for pair in self.polygon_points.windows(2) {
                        canvas.draw_line_bresenham(
                            pair[0].0, pair[0].1, pair[1].0, pair[1].1, primary, sw,
                        );
                    }
                }
            }
            _ => {}
        }
    }

    fn current_text_style(&self, canvas: &PaintCanvas) -> TextStyle {
        TextStyle {
            fg_color: self.fg_color,
            bg_color: self.bg_color,
            scale: self.text_scale.max(1),
            bold: self.text_bold,
            italic: self.text_italic,
            underline: self.text_underline,
            opaque_bg: canvas.draw_opaque,
        }
    }

    /// Computes the exact text placement inside `text_box` for live preview and commit.
    pub fn active_text_placement(&self, canvas: &PaintCanvas) -> Option<super::canvas::TextPlacement> {
        let tb = self.text_box?;
        let style = self.current_text_style(canvas);
        if tb.width() >= 6 && tb.height() >= 7 {
            let inner_left = tb.left + 1;
            let inner_top = tb.top + 1;
            let inner_right = (tb.right - 1).max(inner_left);
            let inner_bottom = (tb.bottom - 1).max(inner_top);
            Some(super::canvas::align_text_in_rect_styled(
                inner_left,
                inner_top,
                inner_right,
                inner_bottom,
                &self.text_buffer,
                style,
                TextAlignH::Left,
                TextAlignV::Top,
                1,
            ))
        } else {
            Some(super::canvas::align_text_in_rect_styled(
                tb.left,
                tb.top,
                tb.right.max(tb.left),
                tb.bottom.max(tb.top),
                &self.text_buffer,
                style,
                TextAlignH::Left,
                TextAlignV::Top,
                0,
            ))
        }
    }

    /// Re-render live text preview inside `text_box` without pushing undo.
    pub fn render_text_preview(&self, canvas: &mut PaintCanvas) {
        let Some(tb) = self.text_box else {
            return;
        };
        self.restore_preview_keep(canvas);
        if self.text_buffer.is_empty() {
            return;
        }
        let style = self.current_text_style(canvas);
        if tb.width() >= 6 && tb.height() >= 7 {
            let inner_left = tb.left + 1;
            let inner_top = tb.top + 1;
            let inner_right = (tb.right - 1).max(inner_left);
            let inner_bottom = (tb.bottom - 1).max(inner_top);
            canvas.draw_text_in_rect(
                inner_left,
                inner_top,
                inner_right,
                inner_bottom,
                &self.text_buffer,
                style,
                TextAlignH::Left,
                TextAlignV::Top,
                1,
            );
        } else {
            canvas.draw_text(tb.left, tb.top, &self.text_buffer, style);
        }
    }

    /// Append a typed character to the active Text tool buffer and update live preview.
    pub fn on_text_char(&mut self, canvas: &mut PaintCanvas, ch: char) -> bool {
        if self.active_tool != ToolKind::Text || self.text_box.is_none() {
            return false;
        }
        if self.preview_backup.is_none() {
            self.preview_backup = Some(canvas.pixels.clone());
        }
        self.text_buffer.push(ch);
        self.render_text_preview(canvas);
        true
    }

    /// Remove the last character from the active Text tool buffer and update live preview.
    pub fn on_text_backspace(&mut self, canvas: &mut PaintCanvas) -> bool {
        if self.active_tool != ToolKind::Text || self.text_box.is_none() {
            return false;
        }
        if self.text_buffer.pop().is_some() {
            self.render_text_preview(canvas);
            true
        } else {
            false
        }
    }

    /// Insert a newline in the active Text tool buffer and update live preview.
    pub fn on_text_newline(&mut self, canvas: &mut PaintCanvas) -> bool {
        self.on_text_char(canvas, '\n')
    }

    /// Permanently commit the active Text tool buffer to the canvas with an Undo snapshot.
    pub fn commit_text(&mut self, canvas: &mut PaintCanvas) -> bool {
        let Some(tb) = self.text_box.take() else {
            return false;
        };
        let text = core::mem::take(&mut self.text_buffer);
        self.restore_preview_take(canvas);
        if text.is_empty() {
            return false;
        }
        canvas.push_undo("Text");
        let style = self.current_text_style(canvas);
        if tb.width() >= 6 && tb.height() >= 7 {
            let inner_left = tb.left + 1;
            let inner_top = tb.top + 1;
            let inner_right = (tb.right - 1).max(inner_left);
            let inner_bottom = (tb.bottom - 1).max(inner_top);
            canvas.draw_text_in_rect(
                inner_left,
                inner_top,
                inner_right,
                inner_bottom,
                &text,
                style,
                TextAlignH::Left,
                TextAlignV::Top,
                1,
            );
        } else {
            canvas.draw_text(tb.left, tb.top, &text, style);
        }
        true
    }

    /// Delete the current selection (floating or stationary) and fill its area with `bg_color`.
    pub fn delete_selection(&mut self, canvas: &mut PaintCanvas) -> bool {
        if self.floating_selection.take().is_some() {
            self.restore_preview_take(canvas);
            self.selection = None;
            self.dragging = false;
            return true;
        }
        if let Some(sel) = self.selection.take() {
            canvas.push_undo("Clear Selection");
            canvas.draw_rect(
                sel.left,
                sel.top,
                sel.right,
                sel.bottom,
                self.bg_color,
                self.bg_color,
                1,
                false,
                true,
            );
            return true;
        }
        false
    }

    /// Trigger one continuous Airbrush spray tick at the current cursor position (`WM_TIMER`).
    pub fn on_airbrush_tick(&mut self, canvas: &mut PaintCanvas) -> bool {
        if !self.dragging || self.active_tool != ToolKind::Airbrush {
            return false;
        }
        let (primary, _) = self.colors_for_button(self.drag_button);
        canvas.draw_airbrush(
            self.drag_prev.0,
            self.drag_prev.1,
            primary,
            self.airbrush_diameter,
            &mut self.airbrush_rng,
        );
        true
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
        // Opposite button during an active rubber-band drag cancels the operation (NT 5.1 behavior).
        if self.dragging
            && self.drag_button != button
            && matches!(
                self.active_tool,
                ToolKind::Line
                    | ToolKind::Rectangle
                    | ToolKind::RoundedRectangle
                    | ToolKind::Ellipse
                    | ToolKind::Curve
                    | ToolKind::Polygon
            )
        {
            self.cancel_with_canvas(canvas);
            return;
        }

        self.dragging = true;
        self.drag_button = button;
        self.drag_start = (x, y);
        self.drag_prev = (x, y);
        let (primary, _secondary) = self.colors_for_button(button);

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
                if let Some(cur) = canvas.get_pixel(x, y) {
                    if cur != primary {
                        canvas.push_undo("Flood Fill");
                        canvas.flood_fill(x, y, primary);
                    }
                }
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
                if let Some(sel) = self.selection {
                    if sel.contains(x, y) && (sel.width() > 0 || sel.height() > 0) {
                        if let Some(ref mut fl) = self.floating_selection {
                            fl.drag_offset = (x - sel.left, y - sel.top);
                            fl.moving = true;
                            return;
                        }
                        if let Some((cw, ch, pixels)) =
                            canvas.copy_region(sel.left, sel.top, sel.right, sel.bottom)
                        {
                            canvas.push_undo("Move Selection");
                            canvas.draw_rect(
                                sel.left,
                                sel.top,
                                sel.right,
                                sel.bottom,
                                self.bg_color,
                                self.bg_color,
                                1,
                                false,
                                true,
                            );
                            self.preview_backup = Some(canvas.pixels.clone());
                            canvas.blit_region(
                                sel.left,
                                sel.top,
                                cw,
                                ch,
                                &pixels,
                                canvas.draw_opaque,
                                self.bg_color,
                            );
                            self.floating_selection = Some(FloatingSelection {
                                orig_rect: sel,
                                width: cw,
                                height: ch,
                                pixels,
                                drag_offset: (x - sel.left, y - sel.top),
                                moving: true,
                            });
                            return;
                        }
                    }
                }
                // Clicking outside an active floating selection commits it and starts a new marquee.
                self.floating_selection = None;
                self.preview_backup = None;
                self.selection = Some(SelectionRect::from_points((x, y), (x, y)));
            }
            ToolKind::FreeFormSelect => {
                if let Some(sel) = self.selection {
                    if sel.contains(x, y) && (sel.width() > 0 || sel.height() > 0) {
                        if let Some(ref mut fl) = self.floating_selection {
                            fl.drag_offset = (x - sel.left, y - sel.top);
                            fl.moving = true;
                            return;
                        }
                        if let Some((cw, ch, pixels)) =
                            canvas.copy_region(sel.left, sel.top, sel.right, sel.bottom)
                        {
                            canvas.push_undo("Move Selection");
                            canvas.draw_rect(
                                sel.left,
                                sel.top,
                                sel.right,
                                sel.bottom,
                                self.bg_color,
                                self.bg_color,
                                1,
                                false,
                                true,
                            );
                            self.preview_backup = Some(canvas.pixels.clone());
                            canvas.blit_region(
                                sel.left,
                                sel.top,
                                cw,
                                ch,
                                &pixels,
                                canvas.draw_opaque,
                                self.bg_color,
                            );
                            self.floating_selection = Some(FloatingSelection {
                                orig_rect: sel,
                                width: cw,
                                height: ch,
                                pixels,
                                drag_offset: (x - sel.left, y - sel.top),
                                moving: true,
                            });
                            return;
                        }
                    }
                }
                self.floating_selection = None;
                self.preview_backup = None;
                self.freehand_selection.clear();
                self.freehand_selection.push((x, y));
            }
            ToolKind::Text => {
                if let Some(tb) = self.text_box {
                    if !self.text_buffer.is_empty() && !tb.contains(x, y) {
                        self.commit_text(canvas);
                    }
                }
                if self.preview_backup.is_none() {
                    self.preview_backup = Some(canvas.pixels.clone());
                }
                self.text_box = Some(SelectionRect::from_points((x, y), (x, y)));
            }
            ToolKind::Polygon => {
                if self.polygon_points.is_empty() {
                    self.preview_backup = Some(canvas.pixels.clone());
                    self.polygon_points.push((x, y));
                    self.polygon_points.push((x, y));
                } else {
                    let prev = *self.polygon_points.last().unwrap_or(&(x, y));
                    let pt = if shift { constrain_line(prev, (x, y)) } else { (x, y) };
                    self.polygon_points.push(pt);
                }
                self.restore_preview_keep(canvas);
                self.render_shape_preview(canvas, x, y, shift);
            }
            ToolKind::Curve => {
                if self.curve_points.is_empty() {
                    self.preview_backup = Some(canvas.pixels.clone());
                    self.curve_points.push((x, y));
                    self.curve_points.push((x, y));
                } else if self.curve_points.len() == 2 {
                    self.curve_points.push((x, y));
                } else if self.curve_points.len() == 3 {
                    self.curve_points.push((x, y));
                }
                self.restore_preview_keep(canvas);
                self.render_shape_preview(canvas, x, y, shift);
            }
            ToolKind::Line
            | ToolKind::Rectangle
            | ToolKind::Ellipse
            | ToolKind::RoundedRectangle => {
                self.preview_backup = Some(canvas.pixels.clone());
                self.render_shape_preview(canvas, x, y, shift);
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
                let pt = if shift { constrain_line((px, py), (x, y)) } else { (x, y) };
                canvas.draw_brush_line(
                    px,
                    py,
                    pt.0,
                    pt.1,
                    primary,
                    self.brush_width,
                    self.brush_shape,
                );
                self.drag_prev = pt;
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
            ToolKind::Select | ToolKind::FreeFormSelect => {
                if let Some(ref fl) = self.floating_selection {
                    if fl.moving {
                        let new_left = x - fl.drag_offset.0;
                        let new_top = y - fl.drag_offset.1;
                        let new_right = new_left + fl.width as i32 - 1;
                        let new_bottom = new_top + fl.height as i32 - 1;
                        self.selection = Some(SelectionRect {
                            left: new_left,
                            top: new_top,
                            right: new_right,
                            bottom: new_bottom,
                        });
                        self.restore_preview_keep(canvas);
                        canvas.blit_region(
                            new_left,
                            new_top,
                            fl.width,
                            fl.height,
                            &fl.pixels,
                            canvas.draw_opaque,
                            self.bg_color,
                        );
                        self.drag_prev = (x, y);
                        return;
                    }
                }
                if self.active_tool == ToolKind::Select {
                    self.selection = Some(SelectionRect::from_points(self.drag_start, (x, y)));
                } else {
                    self.freehand_selection.push((x, y));
                }
                self.drag_prev = (x, y);
            }
            ToolKind::Text => {
                self.text_box = Some(SelectionRect::from_points(self.drag_start, (x, y)));
                if !self.text_buffer.is_empty() {
                    self.render_text_preview(canvas);
                }
                self.drag_prev = (x, y);
            }
            ToolKind::Polygon => {
                let pt = if shift && self.polygon_points.len() >= 2 {
                    let anchor = self.polygon_points[self.polygon_points.len() - 2];
                    constrain_line(anchor, (x, y))
                } else {
                    (x, y)
                };
                if let Some(last) = self.polygon_points.last_mut() {
                    *last = pt;
                }
                self.restore_preview_keep(canvas);
                self.render_shape_preview(canvas, pt.0, pt.1, shift);
                self.drag_prev = pt;
            }
            ToolKind::Curve => {
                if let Some(last) = self.curve_points.last_mut() {
                    *last = (x, y);
                }
                self.restore_preview_keep(canvas);
                self.render_shape_preview(canvas, x, y, shift);
                self.drag_prev = (x, y);
            }
            ToolKind::Line
            | ToolKind::Rectangle
            | ToolKind::Ellipse
            | ToolKind::RoundedRectangle => {
                self.restore_preview_keep(canvas);
                self.render_shape_preview(canvas, x, y, shift);
                self.drag_prev = (x, y);
            }
            ToolKind::Fill | ToolKind::Magnifier => {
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
                self.restore_preview_take(canvas);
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
                self.restore_preview_take(canvas);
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
                self.restore_preview_take(canvas);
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
                self.restore_preview_take(canvas);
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
                    self.restore_preview_take(canvas);
                    canvas.push_undo("Curve");
                    canvas.draw_cubic_bezier(p0, p1, p2, p3, primary, self.stroke_width);
                    self.curve_points.clear();
                } else {
                    self.restore_preview_keep(canvas);
                    self.render_shape_preview(canvas, x, y, shift);
                }
            }
            ToolKind::Polygon => {
                let pt = if shift && self.polygon_points.len() >= 2 {
                    let anchor = self.polygon_points[self.polygon_points.len() - 2];
                    constrain_line(anchor, (x, y))
                } else {
                    (x, y)
                };
                if let Some(last) = self.polygon_points.last_mut() {
                    *last = pt;
                }
                // Closing near the first vertex finishes the polygon.
                if self.polygon_points.len() >= 3 {
                    let first = self.polygon_points[0];
                    if (first.0 - pt.0).abs() <= 2 && (first.1 - pt.1).abs() <= 2 {
                        self.finish_polygon(canvas);
                        return;
                    }
                }
                self.restore_preview_keep(canvas);
                self.render_shape_preview(canvas, pt.0, pt.1, shift);
            }
            ToolKind::Select => {
                if let Some(ref mut fl) = self.floating_selection {
                    if fl.moving {
                        fl.moving = false;
                        return;
                    }
                }
                self.selection = Some(SelectionRect::from_points(self.drag_start, (x, y)));
            }
            ToolKind::FreeFormSelect => {
                if let Some(ref mut fl) = self.floating_selection {
                    if fl.moving {
                        fl.moving = false;
                        return;
                    }
                }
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
                if !self.text_buffer.is_empty() {
                    self.render_text_preview(canvas);
                }
            }
            ToolKind::Pencil
            | ToolKind::Brush
            | ToolKind::Eraser
            | ToolKind::Airbrush
            | ToolKind::Fill
            | ToolKind::Magnifier => {}
        }
    }

    /// Double-click handler: closes and commits an active Polygon, otherwise delegates to `on_mouse_up`.
    pub fn double_click(&mut self, canvas: &mut PaintCanvas, x: i32, y: i32, shift: bool) {
        if self.active_tool == ToolKind::Polygon && self.polygon_points.len() >= 2 {
            self.finish_polygon(canvas);
        } else {
            self.on_mouse_up(canvas, x, y, shift);
        }
    }

    // PORT-REF: mspaint.exe:t_poly.cpp:CPolygonTool::EndMultiptOperation
    pub fn finish_polygon(&mut self, canvas: &mut PaintCanvas) {
        self.restore_preview_take(canvas);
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
        self.floating_selection = None;
        self.freehand_selection.clear();
        self.text_box = None;
        self.text_buffer.clear();
        self.preview_backup = None;
    }

    /// Cancel any active rubber-band preview, text edit, or floating selection,
    /// restoring the canvas to its clean pre-preview state.
    pub fn cancel_with_canvas(&mut self, canvas: &mut PaintCanvas) {
        if let Some(fl) = self.floating_selection.take() {
            self.restore_preview_take(canvas);
            canvas.blit_region(
                fl.orig_rect.left,
                fl.orig_rect.top,
                fl.width,
                fl.height,
                &fl.pixels,
                true,
                self.bg_color,
            );
            self.selection = None;
            self.dragging = false;
            return;
        }
        self.restore_preview_take(canvas);
        self.on_cancel();
    }
}
