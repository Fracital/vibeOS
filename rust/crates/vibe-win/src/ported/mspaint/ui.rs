//! NT 5.1 Paint UI layout, crisp 16x16 toolbar icons, exact text baseline
//! alignment, interactive hit-testing, and RGBA chrome renderer.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::canvas::{
    align_text_in_rect, measure_text, BrushShape, PaintCanvas, Rgba, TextAlignH, TextAlignV,
    TextPlacement, TextStyle,
};
use super::rc::{MAIN_MENUS, TOOLBOX_TOOL_IDS};
use super::tools::{ShapeFillMode, ToolKind};
use super::MsPaintApp;

pub const MENUBAR_HEIGHT: i32 = 20;
pub const TOOLBOX_WIDTH: i32 = 56;
pub const TOOL_BTN_SIZE: i32 = 24;
pub const TOOL_ICON_SIZE: i32 = 16;
pub const COLORBOX_HEIGHT: i32 = 44;
pub const STATUSBAR_HEIGHT: i32 = 20;
pub const SWATCH_SIZE: i32 = 16;
pub const SCROLLBAR_SIZE: i32 = 17;

/// Classic Win32 UI colors (NT 5.1 Classic Silver / 3D face).
pub const UI_BG: Rgba = Rgba::from_rgb(212, 208, 200);
pub const UI_WORKSPACE: Rgba = Rgba::from_rgb(128, 128, 128);
pub const UI_HIGHLIGHT: Rgba = Rgba::from_rgb(255, 255, 255);
pub const UI_SHADOW: Rgba = Rgba::from_rgb(128, 128, 128);
pub const UI_DARK_SHADOW: Rgba = Rgba::from_rgb(64, 64, 64);
pub const UI_ACTIVE_BG: Rgba = Rgba::from_rgb(236, 233, 216);
pub const UI_SCROLL_TRACK: Rgba = Rgba::from_rgb(243, 241, 232);
pub const UI_SELECTION_BG: Rgba = Rgba::from_rgb(10, 36, 106);
pub const UI_TEXT: Rgba = Rgba::from_rgb(0, 0, 0);

/// Inclusive integer rectangle for UI chrome elements.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct UiRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl UiRect {
    pub const fn new(left: i32, top: i32, width: i32, height: i32) -> Self {
        Self {
            left,
            top,
            right: left + width - 1,
            bottom: top + height - 1,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left + 1
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top + 1
    }

    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x <= self.right && y >= self.top && y <= self.bottom
    }
}

/// Strip Win32 `&` accelerator markers from menu labels for display.
pub fn strip_mnemonic(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut chars = label.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if let Some('&') = chars.peek() {
                out.push('&');
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Human-readable NT 5.1 Paint tool label for tooltips and status bar.
pub const fn tool_label(tool: ToolKind) -> &'static str {
    match tool {
        ToolKind::FreeFormSelect => "Free-Form Select",
        ToolKind::Select => "Select",
        ToolKind::Eraser => "Eraser/Color Eraser",
        ToolKind::Fill => "Fill With Color",
        ToolKind::PickColor => "Pick Color",
        ToolKind::Magnifier => "Magnifier",
        ToolKind::Pencil => "Pencil",
        ToolKind::Brush => "Brush",
        ToolKind::Airbrush => "Airbrush",
        ToolKind::Text => "Text",
        ToolKind::Line => "Line",
        ToolKind::Curve => "Curve",
        ToolKind::Rectangle => "Rectangle",
        ToolKind::Polygon => "Polygon",
        ToolKind::Ellipse => "Ellipse",
        ToolKind::RoundedRectangle => "Rounded Rectangle",
    }
}

/// Crisp 16x16 monochrome icon bitmap for each of the 16 NT 5.1 Paint tools.
/// `'#'` = dark foreground pixel, `'+'` = accent/midtone pixel, `'.'` = transparent.
pub const fn tool_icon_16x16(tool: ToolKind) -> &'static [&'static str; 16] {
    match tool {
        ToolKind::FreeFormSelect => &[
            "................",
            ".......##.......",
            "......#..#......",
            ".....#....#.....",
            "..###......###..",
            ".#............#.",
            "..#..........#..",
            "...#........#...",
            "..#..........#..",
            ".#....####....#.",
            "..###......###..",
            "....#......#....",
            ".....#....#.....",
            "......#..#......",
            ".......##.......",
            "................",
        ],
        ToolKind::Select => &[
            "................",
            "................",
            "..##.##.##.##...",
            "..#.........#...",
            "............#...",
            "..#.............",
            "..#.........#...",
            "............#...",
            "..#.............",
            "..#.........#...",
            "............#...",
            "..#.............",
            "..##.##.##.##...",
            "................",
            "................",
            "................",
        ],
        ToolKind::Eraser => &[
            "................",
            "................",
            ".......######...",
            "......#++++++#..",
            ".....#+++++++#..",
            "....#+++++++#...",
            "...#+++++++#....",
            "..#+++++++#.....",
            "..#++++++#......",
            "..#######.......",
            "..#.....#.......",
            "..#.....#.......",
            "..#######.......",
            "................",
            "................",
            "................",
        ],
        ToolKind::Fill => &[
            "................",
            "......##........",
            ".....#..#.......",
            "....#....#......",
            "...#..##..#.....",
            "..#..#..#..#....",
            ".#..#++++#..#...",
            "..#.#++++#.#....",
            "...##++++##.#...",
            "....#++++#..#...",
            ".....####...#...",
            "...........###..",
            "...........###..",
            "............#...",
            "................",
            "................",
        ],
        ToolKind::PickColor => &[
            "................",
            "...........###..",
            "..........#####.",
            ".........######.",
            "........####....",
            ".......##+#.....",
            "......#++#......",
            ".....#++#.......",
            "....#++#........",
            "...#++#.........",
            "..#++#..........",
            "..#+#...........",
            ".###............",
            ".#..............",
            "................",
            "................",
        ],
        ToolKind::Magnifier => &[
            "................",
            "....#####.......",
            "...#.....#......",
            "..#..++...#.....",
            "..#.+.....#.....",
            "..#.......#.....",
            "..#.......#.....",
            "...#.....#......",
            "....#####.......",
            "........##......",
            ".........##.....",
            "..........##....",
            "...........##...",
            "............##..",
            "................",
            "................",
        ],
        ToolKind::Pencil => &[
            "................",
            "...........##...",
            "..........#++#..",
            ".........#++++#.",
            "........#++++#..",
            ".......#++++#...",
            "......#++++#....",
            ".....#++++#.....",
            "....#++++#......",
            "...#++++#.......",
            "..#+++##........",
            "..#++#..........",
            "..###...........",
            ".##.............",
            "................",
            "................",
        ],
        ToolKind::Brush => &[
            "................",
            "........###.....",
            ".......#+++#....",
            ".......#+++#....",
            ".......#####....",
            "......#######...",
            "......#+++++#...",
            "......#######...",
            ".......#####....",
            ".......#...#....",
            "......#....#....",
            ".....#....#.....",
            "....##...#......",
            "...#####........",
            "................",
            "................",
        ],
        ToolKind::Airbrush => &[
            "................",
            ".#.#.#..........",
            "..#.#..###......",
            ".#.#..#+++#.....",
            "..#...#####.....",
            "......#...#.....",
            ".....#######....",
            ".....#+++++#....",
            ".....#+++++#....",
            ".....#+++++#....",
            ".....#+++++#....",
            ".....#+++++#....",
            ".....#######....",
            "................",
            "................",
            "................",
        ],
        ToolKind::Text => &[
            "................",
            "................",
            "......###.......",
            ".....#...#......",
            ".....#...#......",
            "....#.....#.....",
            "....#.....#.....",
            "...#########....",
            "...#.......#....",
            "..#.........#...",
            "..#.........#...",
            ".###.......###..",
            "................",
            "................",
            "................",
            "................",
        ],
        ToolKind::Line => &[
            "................",
            "................",
            "..##............",
            "...##...........",
            "....##..........",
            ".....##.........",
            "......##........",
            ".......##.......",
            "........##......",
            ".........##.....",
            "..........##....",
            "...........##...",
            "............##..",
            "................",
            "................",
            "................",
        ],
        ToolKind::Curve => &[
            "................",
            "................",
            "....####........",
            "...#....#.......",
            "..#......#......",
            "..#.......#.....",
            "..........#.....",
            "...........#....",
            "...........#....",
            "............#...",
            "......#......#..",
            ".......#....#...",
            "........####....",
            "................",
            "................",
            "................",
        ],
        ToolKind::Rectangle => &[
            "................",
            "................",
            "................",
            "..############..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..############..",
            "................",
            "................",
            "................",
            "................",
        ],
        ToolKind::Polygon => &[
            "................",
            "................",
            ".......##.......",
            "......#..#......",
            ".....#....#.....",
            "....#......#....",
            "...#........#...",
            "..#..........#..",
            "..#.......###...",
            "..#......#......",
            "..#.......####..",
            "..############..",
            "................",
            "................",
            "................",
            "................",
        ],
        ToolKind::Ellipse => &[
            "................",
            "................",
            "................",
            ".....######.....",
            "...##......##...",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "...##......##...",
            ".....######.....",
            "................",
            "................",
            "................",
            "................",
        ],
        ToolKind::RoundedRectangle => &[
            "................",
            "................",
            "................",
            "....########....",
            "...#........#...",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "..#..........#..",
            "...#........#...",
            "....########....",
            "................",
            "................",
            "................",
            "................",
        ],
    }
}

/// Interactive option item shown in the lower toolbox well for the active tool.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ToolOptionValue {
    StrokeWidth(u32),
    FillMode(ShapeFillMode),
    BrushPreset { shape: BrushShape, width: u32 },
    EraserSize(u32),
    AirbrushDiameter(u32),
    ZoomLevel(u8),
    DrawOpaque(bool),
}

/// Layout for one menu item in the top menu bar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MenuBarItemLayout {
    pub index: usize,
    pub label: String,
    pub rect: UiRect,
    pub text: TextPlacement,
}

/// Layout for one button in the 2x8 Paint toolbox.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct ToolButtonLayout {
    pub tool: ToolKind,
    pub cmd_id: u16,
    pub label: &'static str,
    pub rect: UiRect,
    pub icon_rect: UiRect,
}

/// Layout for one interactive option item in the toolbox option well.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct OptionButtonLayout {
    pub value: ToolOptionValue,
    pub rect: UiRect,
    pub selected: bool,
}

/// Layout for one color swatch in the 28-color palette bar.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct ColorSwatchLayout {
    pub index: usize,
    pub color: Rgba,
    pub rect: UiRect,
}

/// Layout for one status bar pane with exact text baseline placement.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusPaneLayout {
    pub rect: UiRect,
    pub label: String,
    pub text: TextPlacement,
}

/// Hit-test target returned by `PaintUiLayout::hit_test`.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum UiHit {
    MenuBar(usize),
    ToolButton(ToolKind),
    OptionItem(ToolOptionValue),
    ColorSwatch(usize),
    Canvas { x: i32, y: i32 },
    None,
}

/// Complete computed chrome layout for the NT 5.1 Paint window.
#[derive(Clone, Debug)]
pub struct PaintUiLayout {
    pub window_w: i32,
    pub window_h: i32,
    pub menubar_rect: UiRect,
    pub menu_items: Vec<MenuBarItemLayout>,
    pub toolbox_rect: Option<UiRect>,
    pub tool_buttons: Vec<ToolButtonLayout>,
    pub option_well_rect: Option<UiRect>,
    pub option_items: Vec<OptionButtonLayout>,
    pub colorbox_rect: Option<UiRect>,
    pub fg_bg_well_rect: Option<UiRect>,
    pub color_swatches: Vec<ColorSwatchLayout>,
    pub statusbar_rect: Option<UiRect>,
    pub status_panes: Vec<StatusPaneLayout>,
    pub workspace_rect: UiRect,
    pub vscroll_rect: Option<UiRect>,
    pub hscroll_rect: Option<UiRect>,
    pub scroll_corner_rect: Option<UiRect>,
    pub canvas_rect: UiRect,
    pub canvas_zoom: u8,
}

impl PaintUiLayout {
    /// Compute crisp, aligned chrome geometry for a Paint window of `(window_w, window_h)`.
    pub fn compute(
        window_w: i32,
        window_h: i32,
        app: &MsPaintApp,
        cursor_pos: Option<(i32, i32)>,
    ) -> Self {
        let w = window_w.max(120);
        let h = window_h.max(120);

        // 1. Menu bar (top row)
        let menubar_rect = UiRect::new(0, 0, w, MENUBAR_HEIGHT);
        let mut menu_items = Vec::with_capacity(MAIN_MENUS.len());
        let mut mx = 4;
        for (idx, top_menu) in MAIN_MENUS.iter().enumerate() {
            let label = strip_mnemonic(top_menu.title);
            let (tw, _) = measure_text(&label, 1);
            let item_w = tw + 12;
            let rect = UiRect::new(mx, 0, item_w, MENUBAR_HEIGHT);
            let text = align_text_in_rect(
                rect.left,
                rect.top,
                rect.right,
                rect.bottom,
                &label,
                1,
                TextAlignH::Center,
                TextAlignV::Middle,
                0,
            );
            menu_items.push(MenuBarItemLayout {
                index: idx,
                label,
                rect,
                text,
            });
            mx += item_w;
        }

        // 2. Status bar (bottom row)
        let status_h = if app.show_statusbar { STATUSBAR_HEIGHT } else { 0 };
        let statusbar_rect = if app.show_statusbar {
            Some(UiRect::new(0, h - STATUSBAR_HEIGHT, w, STATUSBAR_HEIGHT))
        } else {
            None
        };

        let mut status_panes = Vec::new();
        if let Some(sb) = statusbar_rect {
            let max_side = ((w - 40) / 3).max(48);
            let right_w = 104.min(max_side);
            let mid_w = 104.min(max_side);
            let left_w = (w - mid_w - right_w - 10).max(20);

            let p0 = UiRect::new(sb.left + 2, sb.top + 2, left_w, sb.height() - 4);
            let p1 = UiRect::new(p0.right + 4, sb.top + 2, mid_w, sb.height() - 4);
            let p2 = UiRect::new(p1.right + 4, sb.top + 2, right_w, sb.height() - 4);

            let help_str = String::from(tool_label(app.tools.active_tool));
            let coord_str = match cursor_pos {
                Some((cx, cy)) => format!("{}, {}", cx, cy),
                None => String::new(),
            };
            let size_str = if let Some(sel) = app.tools.selection {
                format!("{}x{}", sel.width().abs() + 1, sel.height().abs() + 1)
            } else if let Some(tb) = app.tools.text_box {
                format!("{}x{}", tb.width().abs() + 1, tb.height().abs() + 1)
            } else {
                format!("{}x{}", app.canvas.width, app.canvas.height)
            };

            let t0 = align_text_in_rect(
                p0.left,
                p0.top,
                p0.right,
                p0.bottom,
                &help_str,
                1,
                TextAlignH::Left,
                TextAlignV::Middle,
                6,
            );
            let t1 = align_text_in_rect(
                p1.left,
                p1.top,
                p1.right,
                p1.bottom,
                &coord_str,
                1,
                TextAlignH::Center,
                TextAlignV::Middle,
                6,
            );
            let t2 = align_text_in_rect(
                p2.left,
                p2.top,
                p2.right,
                p2.bottom,
                &size_str,
                1,
                TextAlignH::Center,
                TextAlignV::Middle,
                6,
            );
            status_panes.push(StatusPaneLayout { rect: p0, label: help_str, text: t0 });
            status_panes.push(StatusPaneLayout { rect: p1, label: coord_str, text: t1 });
            status_panes.push(StatusPaneLayout { rect: p2, label: size_str, text: t2 });
        }

        // 3. Color box (above status bar)
        let color_h = if app.show_colorbox { COLORBOX_HEIGHT } else { 0 };
        let colorbox_rect = if app.show_colorbox {
            Some(UiRect::new(0, h - status_h - COLORBOX_HEIGHT, w, COLORBOX_HEIGHT))
        } else {
            None
        };
        let mut fg_bg_well_rect = None;
        let mut color_swatches = Vec::with_capacity(28);
        if let Some(cb) = colorbox_rect {
            let well = UiRect::new(cb.left + 6, cb.top + 6, 32, 32);
            fg_bg_well_rect = Some(well);
            let start_x = well.right + 4;
            let start_y = cb.top + 6;
            for idx in 0..28 {
                let row = (idx / 14) as i32;
                let col = (idx % 14) as i32;
                let rect = UiRect::new(
                    start_x + col * SWATCH_SIZE,
                    start_y + row * SWATCH_SIZE,
                    SWATCH_SIZE,
                    SWATCH_SIZE,
                );
                color_swatches.push(ColorSwatchLayout {
                    index: idx,
                    color: app.palette[idx],
                    rect,
                });
            }
        }

        // 4. Toolbox (left side between menu bar and color box)
        let body_top = MENUBAR_HEIGHT;
        let body_h = (h - MENUBAR_HEIGHT - color_h - status_h).max(1);
        let toolbox_w = if app.show_toolbox { TOOLBOX_WIDTH } else { 0 };
        let toolbox_rect = if app.show_toolbox {
            Some(UiRect::new(0, body_top, TOOLBOX_WIDTH, body_h))
        } else {
            None
        };

        let mut tool_buttons = Vec::with_capacity(16);
        let mut option_well_rect = None;
        let mut option_items = Vec::new();
        if let Some(tb) = toolbox_rect {
            let pad_x = (TOOLBOX_WIDTH - TOOL_BTN_SIZE * 2) / 2; // 4px
            let pad_y = 4;
            for (idx, &cmd_id) in TOOLBOX_TOOL_IDS.iter().enumerate() {
                if let Some(tool) = ToolKind::from_cmd_id(cmd_id) {
                    let row = (idx / 2) as i32;
                    let col = (idx % 2) as i32;
                    let bx = tb.left + pad_x + col * TOOL_BTN_SIZE;
                    let by = tb.top + pad_y + row * TOOL_BTN_SIZE;
                    let rect = UiRect::new(bx, by, TOOL_BTN_SIZE, TOOL_BTN_SIZE);
                    let icon_off = (TOOL_BTN_SIZE - TOOL_ICON_SIZE) / 2; // 4px exact center
                    let icon_rect = UiRect::new(
                        rect.left + icon_off,
                        rect.top + icon_off,
                        TOOL_ICON_SIZE,
                        TOOL_ICON_SIZE,
                    );
                    tool_buttons.push(ToolButtonLayout {
                        tool,
                        cmd_id,
                        label: tool_label(tool),
                        rect,
                        icon_rect,
                    });
                }
            }

            let well_top = tb.top + pad_y + 8 * TOOL_BTN_SIZE + 6;
            let well_h = 66.min((tb.bottom - well_top - 4).max(0));
            if well_h >= 24 {
                let well = UiRect::new(tb.left + 4, well_top, TOOLBOX_WIDTH - 8, well_h);
                option_well_rect = Some(well);
                option_items = compute_option_items(well, app);
            }
        }

        // 5. Workspace, authentic scrollbars, & canvas viewport
        let workspace_rect = UiRect::new(toolbox_w, body_top, (w - toolbox_w).max(1), body_h);
        let show_scrollbars = workspace_rect.width() > SCROLLBAR_SIZE + 24
            && workspace_rect.height() > SCROLLBAR_SIZE + 24;
        let (vscroll_rect, hscroll_rect, scroll_corner_rect) = if show_scrollbars {
            let vs = UiRect::new(
                workspace_rect.right - SCROLLBAR_SIZE + 1,
                workspace_rect.top,
                SCROLLBAR_SIZE,
                workspace_rect.height() - SCROLLBAR_SIZE,
            );
            let hs = UiRect::new(
                workspace_rect.left,
                workspace_rect.bottom - SCROLLBAR_SIZE + 1,
                workspace_rect.width() - SCROLLBAR_SIZE,
                SCROLLBAR_SIZE,
            );
            let corner = UiRect::new(
                workspace_rect.right - SCROLLBAR_SIZE + 1,
                workspace_rect.bottom - SCROLLBAR_SIZE + 1,
                SCROLLBAR_SIZE,
                SCROLLBAR_SIZE,
            );
            (Some(vs), Some(hs), Some(corner))
        } else {
            (None, None, None)
        };
        let sb_w = if show_scrollbars { SCROLLBAR_SIZE } else { 0 };
        let sb_h = if show_scrollbars { SCROLLBAR_SIZE } else { 0 };
        let zoom = app.canvas.zoom.max(1);
        let avail_w = (workspace_rect.width() - sb_w).saturating_sub(8).max(1);
        let avail_h = (workspace_rect.height() - sb_h).saturating_sub(8).max(1);
        let cw = (app.canvas.width as i32 * zoom as i32).min(avail_w);
        let ch = (app.canvas.height as i32 * zoom as i32).min(avail_h);
        let canvas_rect = UiRect::new(workspace_rect.left + 4, workspace_rect.top + 4, cw, ch);

        Self {
            window_w: w,
            window_h: h,
            menubar_rect,
            menu_items,
            toolbox_rect,
            tool_buttons,
            option_well_rect,
            option_items,
            colorbox_rect,
            fg_bg_well_rect,
            color_swatches,
            statusbar_rect,
            status_panes,
            workspace_rect,
            vscroll_rect,
            hscroll_rect,
            scroll_corner_rect,
            canvas_rect,
            canvas_zoom: zoom,
        }
    }

    /// Hit-test a window coordinate `(x, y)` against menus, toolbox, options, palette, and canvas.
    pub fn hit_test(&self, x: i32, y: i32, scroll_x: i32, scroll_y: i32) -> UiHit {
        if self.menubar_rect.contains(x, y) {
            for item in &self.menu_items {
                if item.rect.contains(x, y) {
                    return UiHit::MenuBar(item.index);
                }
            }
        }
        for btn in &self.tool_buttons {
            if btn.rect.contains(x, y) {
                return UiHit::ToolButton(btn.tool);
            }
        }
        for opt in &self.option_items {
            if opt.rect.contains(x, y) {
                return UiHit::OptionItem(opt.value);
            }
        }
        for sw in &self.color_swatches {
            if sw.rect.contains(x, y) {
                return UiHit::ColorSwatch(sw.index);
            }
        }
        if self.canvas_rect.contains(x, y) {
            let z = self.canvas_zoom.max(1) as i32;
            let cx = (x - self.canvas_rect.left + scroll_x) / z;
            let cy = (y - self.canvas_rect.top + scroll_y) / z;
            return UiHit::Canvas { x: cx, y: cy };
        }
        UiHit::None
    }
}

fn compute_option_items(well: UiRect, app: &MsPaintApp) -> Vec<OptionButtonLayout> {
    let mut items = Vec::new();
    let inner_x = well.left + 2;
    let inner_w = (well.width() - 4).max(1);
    let inner_y = well.top + 2;
    let inner_h = (well.height() - 4).max(1);

    match app.tools.active_tool {
        ToolKind::Line | ToolKind::Curve => {
            let widths: [u32; 5] = [1, 2, 3, 4, 5];
            let row_h = (inner_h / 5).max(8);
            for (i, &w) in widths.iter().enumerate() {
                let rect = UiRect::new(inner_x, inner_y + i as i32 * row_h, inner_w, row_h);
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::StrokeWidth(w),
                    rect,
                    selected: app.tools.stroke_width == w,
                });
            }
        }
        ToolKind::Rectangle
        | ToolKind::RoundedRectangle
        | ToolKind::Ellipse
        | ToolKind::Polygon => {
            let modes = [
                ShapeFillMode::BorderOnly,
                ShapeFillMode::BorderAndFill,
                ShapeFillMode::FillOnly,
            ];
            let row_h = (inner_h / 3).max(12);
            for (i, &mode) in modes.iter().enumerate() {
                let rect = UiRect::new(inner_x, inner_y + i as i32 * row_h, inner_w, row_h);
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::FillMode(mode),
                    rect,
                    selected: app.tools.fill_mode == mode,
                });
            }
        }
        ToolKind::Brush => {
            let presets: [(BrushShape, u32); 12] = [
                (BrushShape::Round, 7),
                (BrushShape::Round, 4),
                (BrushShape::Round, 2),
                (BrushShape::Square, 8),
                (BrushShape::Square, 5),
                (BrushShape::Square, 2),
                (BrushShape::SlantedLeft, 8),
                (BrushShape::SlantedLeft, 5),
                (BrushShape::SlantedLeft, 3),
                (BrushShape::SlantedRight, 8),
                (BrushShape::SlantedRight, 5),
                (BrushShape::SlantedRight, 3),
            ];
            let cell_w = (inner_w / 3).max(8);
            let cell_h = (inner_h / 4).max(8);
            for (i, &(shape, width)) in presets.iter().enumerate() {
                let row = (i / 3) as i32;
                let col = (i % 3) as i32;
                let rect = UiRect::new(
                    inner_x + col * cell_w,
                    inner_y + row * cell_h,
                    cell_w,
                    cell_h,
                );
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::BrushPreset { shape, width },
                    rect,
                    selected: app.tools.brush_shape == shape && app.tools.brush_width == width,
                });
            }
        }
        ToolKind::Eraser => {
            let sizes: [u32; 4] = [4, 6, 8, 10];
            let row_h = (inner_h / 4).max(10);
            for (i, &s) in sizes.iter().enumerate() {
                let rect = UiRect::new(inner_x, inner_y + i as i32 * row_h, inner_w, row_h);
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::EraserSize(s),
                    rect,
                    selected: app.tools.eraser_size == s,
                });
            }
        }
        ToolKind::Airbrush => {
            let diams: [u32; 3] = [8, 16, 24];
            let row_h = (inner_h / 3).max(12);
            for (i, &d) in diams.iter().enumerate() {
                let rect = UiRect::new(inner_x, inner_y + i as i32 * row_h, inner_w, row_h);
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::AirbrushDiameter(d),
                    rect,
                    selected: app.tools.airbrush_diameter == d,
                });
            }
        }
        ToolKind::Magnifier => {
            let zooms: [u8; 4] = [1, 2, 6, 8];
            let row_h = (inner_h / 4).max(10);
            for (i, &z) in zooms.iter().enumerate() {
                let rect = UiRect::new(inner_x, inner_y + i as i32 * row_h, inner_w, row_h);
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::ZoomLevel(z),
                    rect,
                    selected: app.tools.zoom_option == z,
                });
            }
        }
        ToolKind::Select | ToolKind::FreeFormSelect | ToolKind::Text => {
            let row_h = (inner_h / 2).max(16);
            for (i, opaque) in [true, false].iter().enumerate() {
                let rect = UiRect::new(inner_x, inner_y + i as i32 * row_h, inner_w, row_h);
                items.push(OptionButtonLayout {
                    value: ToolOptionValue::DrawOpaque(*opaque),
                    rect,
                    selected: app.canvas.draw_opaque == *opaque,
                });
            }
        }
        ToolKind::Pencil | ToolKind::Fill | ToolKind::PickColor => {}
    }
    items
}

/// Apply a clicked option item from the toolbox well onto `MsPaintApp`.
pub fn apply_tool_option(app: &mut MsPaintApp, option: ToolOptionValue) {
    match option {
        ToolOptionValue::StrokeWidth(w) => app.tools.stroke_width = w,
        ToolOptionValue::FillMode(m) => app.tools.fill_mode = m,
        ToolOptionValue::BrushPreset { shape, width } => {
            app.tools.brush_shape = shape;
            app.tools.brush_width = width;
        }
        ToolOptionValue::EraserSize(s) => app.tools.eraser_size = s,
        ToolOptionValue::AirbrushDiameter(d) => app.tools.airbrush_diameter = d,
        ToolOptionValue::ZoomLevel(z) => {
            app.tools.zoom_option = z;
            app.canvas.set_zoom(z);
        }
        ToolOptionValue::DrawOpaque(opaque) => app.canvas.draw_opaque = opaque,
    }
}

fn fill_ui_rect(surface: &mut PaintCanvas, r: UiRect, color: Rgba) {
    surface.draw_rect(r.left, r.top, r.right, r.bottom, color, color, 1, false, true);
}

fn draw_bevel(surface: &mut PaintCanvas, r: UiRect, sunken: bool) {
    let (tl, br) = if sunken {
        (UI_SHADOW, UI_HIGHLIGHT)
    } else {
        (UI_HIGHLIGHT, UI_DARK_SHADOW)
    };
    surface.draw_line_bresenham(r.left, r.top, r.right, r.top, tl, 1);
    surface.draw_line_bresenham(r.left, r.top, r.left, r.bottom, tl, 1);
    surface.draw_line_bresenham(r.left, r.bottom, r.right, r.bottom, br, 1);
    surface.draw_line_bresenham(r.right, r.top, r.right, r.bottom, br, 1);
}

fn draw_arrow_triangle(surface: &mut PaintCanvas, btn: UiRect, dir: u8) {
    let cx = (btn.left + btn.right) / 2;
    let cy = (btn.top + btn.bottom) / 2;
    match dir {
        0 => {
            // Up
            for row in 0..4 {
                surface.draw_line_bresenham(cx - row, cy - 1 + row, cx + row, cy - 1 + row, UI_TEXT, 1);
            }
        }
        1 => {
            // Down
            for row in 0..4 {
                surface.draw_line_bresenham(cx - row, cy + 2 - row, cx + row, cy + 2 - row, UI_TEXT, 1);
            }
        }
        2 => {
            // Left
            for col in 0..4 {
                surface.draw_line_bresenham(cx - 1 + col, cy - col, cx - 1 + col, cy + col, UI_TEXT, 1);
            }
        }
        _ => {
            // Right
            for col in 0..4 {
                surface.draw_line_bresenham(cx + 2 - col, cy - col, cx + 2 - col, cy + col, UI_TEXT, 1);
            }
        }
    }
}

fn draw_paint_vscrollbar(
    surface: &mut PaintCanvas,
    rect: UiRect,
    scroll_y: i32,
    content_h: i32,
    viewport_h: i32,
) {
    fill_ui_rect(surface, rect, UI_SCROLL_TRACK);
    let arrow_h = SCROLLBAR_SIZE.min(rect.height() / 2);
    let up_btn = UiRect::new(rect.left, rect.top, rect.width(), arrow_h);
    let dn_btn = UiRect::new(rect.left, rect.bottom - arrow_h + 1, rect.width(), arrow_h);
    fill_ui_rect(surface, up_btn, UI_BG);
    draw_bevel(surface, up_btn, false);
    draw_arrow_triangle(surface, up_btn, 0);

    fill_ui_rect(surface, dn_btn, UI_BG);
    draw_bevel(surface, dn_btn, false);
    draw_arrow_triangle(surface, dn_btn, 1);

    let track_top = up_btn.bottom + 1;
    let track_h = (dn_btn.top - track_top).max(0);
    if track_h >= 8 {
        let total = content_h.max(viewport_h).max(1);
        let max_scroll = (total - viewport_h).max(0);
        let thumb_h = if max_scroll == 0 {
            track_h
        } else {
            (((viewport_h as i64) * (track_h as i64)) / (total as i64))
                .clamp(16, track_h as i64) as i32
        };
        let travel = (track_h - thumb_h).max(0);
        let thumb_y = if max_scroll == 0 {
            track_top
        } else {
            track_top + (((scroll_y.clamp(0, max_scroll) as i64) * (travel as i64)) / (max_scroll as i64)) as i32
        };
        let thumb = UiRect::new(rect.left, thumb_y, rect.width(), thumb_h);
        fill_ui_rect(surface, thumb, UI_BG);
        draw_bevel(surface, thumb, false);
    }
}

fn draw_paint_hscrollbar(
    surface: &mut PaintCanvas,
    rect: UiRect,
    scroll_x: i32,
    content_w: i32,
    viewport_w: i32,
) {
    fill_ui_rect(surface, rect, UI_SCROLL_TRACK);
    let arrow_w = SCROLLBAR_SIZE.min(rect.width() / 2);
    let left_btn = UiRect::new(rect.left, rect.top, arrow_w, rect.height());
    let right_btn = UiRect::new(rect.right - arrow_w + 1, rect.top, arrow_w, rect.height());
    fill_ui_rect(surface, left_btn, UI_BG);
    draw_bevel(surface, left_btn, false);
    draw_arrow_triangle(surface, left_btn, 2);

    fill_ui_rect(surface, right_btn, UI_BG);
    draw_bevel(surface, right_btn, false);
    draw_arrow_triangle(surface, right_btn, 3);

    let track_left = left_btn.right + 1;
    let track_w = (right_btn.left - track_left).max(0);
    if track_w >= 8 {
        let total = content_w.max(viewport_w).max(1);
        let max_scroll = (total - viewport_w).max(0);
        let thumb_w = if max_scroll == 0 {
            track_w
        } else {
            (((viewport_w as i64) * (track_w as i64)) / (total as i64))
                .clamp(16, track_w as i64) as i32
        };
        let travel = (track_w - thumb_w).max(0);
        let thumb_x = if max_scroll == 0 {
            track_left
        } else {
            track_left + (((scroll_x.clamp(0, max_scroll) as i64) * (travel as i64)) / (max_scroll as i64)) as i32
        };
        let thumb = UiRect::new(thumb_x, rect.top, thumb_w, rect.height());
        fill_ui_rect(surface, thumb, UI_BG);
        draw_bevel(surface, thumb, false);
    }
}

/// Render a complete crisp NT 5.1 Paint UI frame (menu bar, 16-tool box with
/// centered 16x16 icons, option well, 28-color palette, scrollbars, status bar, and canvas).
pub fn render_ui_frame(
    window_w: i32,
    window_h: i32,
    app: &MsPaintApp,
    cursor_pos: Option<(i32, i32)>,
) -> PaintCanvas {
    render_ui_frame_scrolled(window_w, window_h, app, cursor_pos, 0, 0)
}

/// Render a complete crisp NT 5.1 Paint UI frame with explicit canvas scroll offsets.
pub fn render_ui_frame_scrolled(
    window_w: i32,
    window_h: i32,
    app: &MsPaintApp,
    cursor_pos: Option<(i32, i32)>,
    scroll_x: i32,
    scroll_y: i32,
) -> PaintCanvas {
    let layout = PaintUiLayout::compute(window_w, window_h, app, cursor_pos);
    let mut surface = PaintCanvas::new(layout.window_w as usize, layout.window_h as usize, UI_BG);

    // Workspace background
    fill_ui_rect(&mut surface, layout.workspace_rect, UI_WORKSPACE);

    // Menu bar
    fill_ui_rect(&mut surface, layout.menubar_rect, UI_BG);
    surface.draw_line_bresenham(
        layout.menubar_rect.left,
        layout.menubar_rect.bottom,
        layout.menubar_rect.right,
        layout.menubar_rect.bottom,
        UI_SHADOW,
        1,
    );
    let menu_style = TextStyle {
        fg_color: UI_TEXT,
        bg_color: UI_BG,
        scale: 1,
        bold: false,
        italic: false,
        underline: false,
        opaque_bg: false,
    };
    for item in &layout.menu_items {
        surface.draw_text_in_rect(
            item.rect.left,
            item.rect.top,
            item.rect.right,
            item.rect.bottom,
            &item.label,
            menu_style,
            TextAlignH::Center,
            TextAlignV::Middle,
            0,
        );
    }

    // Toolbox buttons + centered 16x16 icons
    if let Some(tb) = layout.toolbox_rect {
        fill_ui_rect(&mut surface, tb, UI_BG);
        for btn in &layout.tool_buttons {
            let active = app.tools.active_tool == btn.tool;
            fill_ui_rect(&mut surface, btn.rect, if active { UI_ACTIVE_BG } else { UI_BG });
            draw_bevel(&mut surface, btn.rect, active);
            let icon = tool_icon_16x16(btn.tool);
            for (ry, row) in icon.iter().enumerate() {
                for (rx, ch) in row.bytes().enumerate() {
                    let px = btn.icon_rect.left + rx as i32;
                    let py = btn.icon_rect.top + ry as i32;
                    match ch {
                        b'#' => surface.set_pixel(px, py, UI_TEXT),
                        b'+' => surface.set_pixel(px, py, UI_SHADOW),
                        _ => {}
                    }
                }
            }
        }
    }

    // Toolbox option well
    if let Some(well) = layout.option_well_rect {
        fill_ui_rect(&mut surface, well, UI_BG);
        draw_bevel(&mut surface, well, true);
        for opt in &layout.option_items {
            if opt.selected {
                fill_ui_rect(&mut surface, opt.rect, UI_SELECTION_BG);
            }
            let fg = if opt.selected { UI_HIGHLIGHT } else { UI_TEXT };
            let cx = (opt.rect.left + opt.rect.right) / 2;
            let cy = (opt.rect.top + opt.rect.bottom) / 2;
            match opt.value {
                ToolOptionValue::StrokeWidth(sw) => {
                    surface.draw_rect(
                        opt.rect.left + 4,
                        cy - (sw as i32 / 2),
                        opt.rect.right - 4,
                        cy - (sw as i32 / 2) + sw as i32 - 1,
                        fg,
                        fg,
                        1,
                        false,
                        true,
                    );
                }
                ToolOptionValue::FillMode(mode) => {
                    surface.draw_rect(
                        opt.rect.left + 5,
                        opt.rect.top + 3,
                        opt.rect.right - 5,
                        opt.rect.bottom - 3,
                        fg,
                        if opt.selected { UI_ACTIVE_BG } else { UI_SHADOW },
                        1,
                        mode.has_border(),
                        mode.is_filled(),
                    );
                }
                ToolOptionValue::BrushPreset { shape, width } => {
                    surface.draw_brush_stamp(cx, cy, fg, width.min(6), shape);
                }
                ToolOptionValue::EraserSize(sz) => {
                    let half = (sz as i32 / 2).min(4);
                    surface.draw_rect(cx - half, cy - half, cx + half, cy + half, fg, fg, 1, false, true);
                }
                ToolOptionValue::AirbrushDiameter(d) => {
                    let label = match d {
                        8 => "S",
                        16 => "M",
                        _ => "L",
                    };
                    let st = TextStyle { fg_color: fg, ..TextStyle::default() };
                    surface.draw_text_in_rect(
                        opt.rect.left,
                        opt.rect.top,
                        opt.rect.right,
                        opt.rect.bottom,
                        label,
                        st,
                        TextAlignH::Center,
                        TextAlignV::Middle,
                        0,
                    );
                }
                ToolOptionValue::ZoomLevel(z) => {
                    let label = format!("{}x", z);
                    let st = TextStyle { fg_color: fg, ..TextStyle::default() };
                    surface.draw_text_in_rect(
                        opt.rect.left,
                        opt.rect.top,
                        opt.rect.right,
                        opt.rect.bottom,
                        &label,
                        st,
                        TextAlignH::Center,
                        TextAlignV::Middle,
                        0,
                    );
                }
                ToolOptionValue::DrawOpaque(opaque) => {
                    let label = if opaque { "Opq" } else { "Trn" };
                    let st = TextStyle { fg_color: fg, ..TextStyle::default() };
                    surface.draw_text_in_rect(
                        opt.rect.left,
                        opt.rect.top,
                        opt.rect.right,
                        opt.rect.bottom,
                        label,
                        st,
                        TextAlignH::Center,
                        TextAlignV::Middle,
                        0,
                    );
                }
            }
        }
    }

    // Color box
    if let Some(cb) = layout.colorbox_rect {
        fill_ui_rect(&mut surface, cb, UI_BG);
        if let Some(well) = layout.fg_bg_well_rect {
            fill_ui_rect(&mut surface, well, UI_ACTIVE_BG);
            draw_bevel(&mut surface, well, true);
            let bg_sq = UiRect::new(well.left + 12, well.top + 12, 14, 14);
            let fg_sq = UiRect::new(well.left + 5, well.top + 5, 14, 14);
            fill_ui_rect(&mut surface, bg_sq, app.tools.bg_color);
            draw_bevel(&mut surface, bg_sq, false);
            fill_ui_rect(&mut surface, fg_sq, app.tools.fg_color);
            draw_bevel(&mut surface, fg_sq, false);
        }
        for sw in &layout.color_swatches {
            fill_ui_rect(&mut surface, sw.rect, sw.color);
            draw_bevel(&mut surface, sw.rect, true);
        }
    }

    // Canvas pixels (zoomed and scrolled)
    let zoom = layout.canvas_zoom.max(1) as i32;
    let cr = layout.canvas_rect;
    let sx_off = scroll_x.max(0);
    let sy_off = scroll_y.max(0);
    for py in 0..cr.height() {
        let sy = ((py + sy_off) / zoom) as usize;
        if sy >= app.canvas.height {
            break;
        }
        for px in 0..cr.width() {
            let sx = ((px + sx_off) / zoom) as usize;
            if sx >= app.canvas.width {
                break;
            }
            let c = app.canvas.pixels[sy * app.canvas.width + sx];
            surface.set_pixel(cr.left + px, cr.top + py, c);
        }
    }

    // Authentic canvas scrollbars around the drawing viewport
    let content_w = (app.canvas.width as i32) * zoom;
    let content_h = (app.canvas.height as i32) * zoom;
    if let Some(vs) = layout.vscroll_rect {
        draw_paint_vscrollbar(&mut surface, vs, sy_off, content_h, cr.height());
    }
    if let Some(hs) = layout.hscroll_rect {
        draw_paint_hscrollbar(&mut surface, hs, sx_off, content_w, cr.width());
    }
    if let Some(corner) = layout.scroll_corner_rect {
        fill_ui_rect(&mut surface, corner, UI_BG);
    }

    // Active selection or text box marquee
    if let Some(sel) = app.tools.selection {
        surface.draw_dashed_rect(
            cr.left + sel.left * zoom,
            cr.top + sel.top * zoom,
            cr.left + (sel.right + 1) * zoom - 1,
            cr.top + (sel.bottom + 1) * zoom - 1,
            Rgba::BLACK,
            Rgba::WHITE,
            3,
        );
    }
    if let Some(tb) = app.tools.text_box {
        surface.draw_dashed_rect(
            cr.left + tb.left * zoom,
            cr.top + tb.top * zoom,
            cr.left + (tb.right + 1) * zoom - 1,
            cr.top + (tb.bottom + 1) * zoom - 1,
            UI_SELECTION_BG,
            Rgba::WHITE,
            3,
        );
    }

    // Status bar with exact aligned text panes
    if let Some(sb) = layout.statusbar_rect {
        fill_ui_rect(&mut surface, sb, UI_BG);
        for (idx, pane) in layout.status_panes.iter().enumerate() {
            draw_bevel(&mut surface, pane.rect, true);
            let h_align = if idx == 0 {
                TextAlignH::Left
            } else {
                TextAlignH::Center
            };
            let pad = 6;
            surface.draw_text_in_rect(
                pane.rect.left,
                pane.rect.top,
                pane.rect.right,
                pane.rect.bottom,
                &pane.label,
                menu_style,
                h_align,
                TextAlignV::Middle,
                pad,
            );
        }
    }

    surface
}
