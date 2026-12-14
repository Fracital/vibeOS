//! 1:1 port of Windows NT 5.1 `mspaint.exe`.

#![forbid(unsafe_code)]

pub mod canvas;
pub mod rc;
pub mod tools;
pub mod wndproc;

pub use wndproc::{
    apply_flip_rotate, apply_image_attributes, apply_stretch_skew, edit_color_hook,
    help_fix_control_proc, help_fix_dialog_proc, my_afx_comm_dlg_proc, remove_help_fix_hook,
    select_color_hook, set_help_fix_hook, CPageSetupData, ColorDialogHookState, FlipRotateOp,
    HelpFixState, MsPaintAction, MsPaintWindowState, PreviewRect, TextFormatState,
};

use canvas::{PaintCanvas, Rgba};
use rc::{
    COLOR_COLORS_DEF, IDM_TGLOPAQUE, ID_EDIT_CLEAR, ID_EDIT_REDO, ID_EDIT_SELECT_ALL,
    ID_EDIT_UNDO, ID_FILE_NEW, ID_IMAGE_CLEAR_IMAGE, ID_IMAGE_INVERT_COLORS, ID_VIEW_COLOR_BOX,
    ID_VIEW_GRID, ID_VIEW_STATUS_BAR, ID_VIEW_TEXT_TOOLBAR, ID_VIEW_THUMBNAIL, ID_VIEW_TOOL_BOX,
    ID_VIEW_ZOOM_100, ID_VIEW_ZOOM_400,
};
use tools::{SelectionRect, ToolController, ToolKind};

/// Top-level NT 5.1 Paint application state machine.
// PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView
#[derive(Clone, Debug)]
pub struct MsPaintApp {
    pub canvas: PaintCanvas,
    pub tools: ToolController,
    pub palette: [Rgba; 28],
    pub show_toolbox: bool,
    pub show_colorbox: bool,
    pub show_statusbar: bool,
    pub show_text_toolbar: bool,
    pub show_thumbnail: bool,
}

impl MsPaintApp {
    // PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView::OnInitialUpdate
    pub fn new(width: usize, height: usize) -> Self {
        let mut palette = [Rgba::BLACK; 28];
        for (i, rgb) in COLOR_COLORS_DEF.iter().enumerate() {
            palette[i] = Rgba::from_tuple(*rgb);
        }
        Self {
            canvas: PaintCanvas::new(width, height, Rgba::WHITE),
            tools: ToolController::new(),
            palette,
            show_toolbox: true,
            show_colorbox: true,
            show_statusbar: true,
            show_text_toolbar: false,
            show_thumbnail: false,
        }
    }

    // PORT-REF: mspaint.exe:colorsrc.cpp:SetLeftColor
    pub fn set_fg_palette_index(&mut self, index: usize) -> bool {
        if let Some(&color) = self.palette.get(index) {
            self.tools.fg_color = color;
            true
        } else {
            false
        }
    }

    // PORT-REF: mspaint.exe:colorsrc.cpp:SetRightColor
    pub fn set_bg_palette_index(&mut self, index: usize) -> bool {
        if let Some(&color) = self.palette.get(index) {
            self.tools.bg_color = color;
            true
        } else {
            false
        }
    }

    // PORT-REF: mspaint.exe:colorsrc.cpp:CColors::CmdEditColor
    pub fn edit_palette_color(&mut self, index: usize, color: Rgba) -> bool {
        if let Some(slot) = self.palette.get_mut(index) {
            *slot = color;
            true
        } else {
            false
        }
    }

    // PORT-REF: mspaint.exe:pbrusvw.cpp:CPBView
    /// Dispatch a `WM_COMMAND` menu or toolbox ID from `rc.rs`.
    pub fn dispatch_command(&mut self, cmd_id: u16) -> bool {
        if self.tools.select_tool_by_id(cmd_id) {
            return true;
        }
        match cmd_id {
            // PORT-REF: mspaint.exe:ID_FILE_NEW
            ID_FILE_NEW => {
                let w = self.canvas.width;
                let h = self.canvas.height;
                self.canvas = PaintCanvas::new(w, h, self.tools.bg_color);
                self.tools.on_cancel();
                true
            }
            // PORT-REF: mspaint.exe:ID_EDIT_UNDO
            ID_EDIT_UNDO => self.canvas.do_undo(),
            // PORT-REF: mspaint.exe:ID_EDIT_REDO
            ID_EDIT_REDO => self.canvas.do_redo(),
            // PORT-REF: mspaint.exe:ID_EDIT_CLEAR
            ID_EDIT_CLEAR => {
                if let Some(sel) = self.tools.selection.take() {
                    self.canvas.push_undo("Clear Selection");
                    self.canvas.draw_rect(
                        sel.left,
                        sel.top,
                        sel.right,
                        sel.bottom,
                        self.tools.bg_color,
                        self.tools.bg_color,
                        1,
                        false,
                        true,
                    );
                } else {
                    self.canvas.clear_image(self.tools.bg_color);
                }
                true
            }
            // PORT-REF: mspaint.exe:ID_EDIT_SELECT_ALL
            ID_EDIT_SELECT_ALL => {
                self.tools.select_tool(ToolKind::Select);
                self.tools.selection = Some(SelectionRect {
                    left: 0,
                    top: 0,
                    right: self.canvas.width as i32 - 1,
                    bottom: self.canvas.height as i32 - 1,
                });
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_TOOL_BOX
            ID_VIEW_TOOL_BOX => {
                self.show_toolbox = !self.show_toolbox;
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_COLOR_BOX
            ID_VIEW_COLOR_BOX => {
                self.show_colorbox = !self.show_colorbox;
                true
            }
            ID_VIEW_STATUS_BAR => {
                self.show_statusbar = !self.show_statusbar;
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_TEXT_TOOLBAR
            ID_VIEW_TEXT_TOOLBAR => {
                self.show_text_toolbar = !self.show_text_toolbar;
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_THUMBNAIL
            ID_VIEW_THUMBNAIL => {
                self.show_thumbnail = !self.show_thumbnail;
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_ZOOM_100
            ID_VIEW_ZOOM_100 => {
                self.canvas.set_zoom(1);
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_ZOOM_400
            ID_VIEW_ZOOM_400 => {
                self.canvas.set_zoom(4);
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_GRID
            ID_VIEW_GRID => {
                self.canvas.toggle_grid();
                true
            }
            // PORT-REF: mspaint.exe:ID_IMAGE_INVERT_COLORS
            ID_IMAGE_INVERT_COLORS => {
                self.canvas.invert_colors();
                true
            }
            // PORT-REF: mspaint.exe:ID_IMAGE_CLEAR_IMAGE
            ID_IMAGE_CLEAR_IMAGE => {
                self.canvas.clear_image(self.tools.bg_color);
                true
            }
            // PORT-REF: mspaint.exe:IDM_TGLOPAQUE
            IDM_TGLOPAQUE => {
                self.canvas.draw_opaque = !self.canvas.draw_opaque;
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas::{BrushShape, DEFAULT_UNDO_LEVELS};
    use rc::{
        COLOR_COLORS_DEF, IDMB_AIRBTOOL, IDMB_BRUSHTOOL, IDMB_CURVETOOL, IDMB_ELLIPSETOOL,
        IDMB_ERASERTOOL, IDMB_FILLTOOL, IDMB_FREEHANDTOOL, IDMB_LINETOOL, IDMB_PENCILTOOL,
        IDMB_PICKRGNTOOL, IDMB_PICKTOOL, IDMB_POLYGONTOOL, IDMB_RECTTOOL, IDMB_RNDRECTTOOL,
        IDMB_TEXTTOOL, IDMB_ZOOMTOOL, IDMY_PICKCOLOR, MAIN_MENUS, TOOLBOX_TOOL_IDS,
    };
    use tools::{MouseButton, ShapeFillMode};

    #[test]
    fn rc_palette_28_colors_match_nt51() {
        assert_eq!(COLOR_COLORS_DEF.len(), 28);
        assert_eq!(COLOR_COLORS_DEF[0], (0, 0, 0));
        assert_eq!(COLOR_COLORS_DEF[13], (128, 64, 0));
        assert_eq!(COLOR_COLORS_DEF[14], (255, 255, 255));
        assert_eq!(COLOR_COLORS_DEF[16], (255, 0, 0));
        assert_eq!(COLOR_COLORS_DEF[27], (255, 128, 64));
    }

    #[test]
    fn rc_16_tools_and_6_menus_match_nt51() {
        assert_eq!(TOOLBOX_TOOL_IDS.len(), 16);
        let expected_ids = [
            IDMB_FREEHANDTOOL,
            IDMB_PICKTOOL,
            IDMB_ERASERTOOL,
            IDMB_FILLTOOL,
            IDMY_PICKCOLOR,
            IDMB_ZOOMTOOL,
            IDMB_PENCILTOOL,
            IDMB_BRUSHTOOL,
            IDMB_AIRBTOOL,
            IDMB_TEXTTOOL,
            IDMB_LINETOOL,
            IDMB_CURVETOOL,
            IDMB_RECTTOOL,
            IDMB_POLYGONTOOL,
            IDMB_ELLIPSETOOL,
            IDMB_RNDRECTTOOL,
        ];
        assert_eq!(IDMB_FREEHANDTOOL, IDMB_PICKRGNTOOL);
        assert_eq!(TOOLBOX_TOOL_IDS, expected_ids);
        for id in TOOLBOX_TOOL_IDS {
            let kind = ToolKind::from_cmd_id(id).expect("valid tool id");
            assert_eq!(kind.cmd_id(), id);
        }

        let titles: [&str; 6] = MAIN_MENUS.map(|m| m.title);
        assert_eq!(
            titles,
            ["&File", "&Edit", "&View", "&Image", "&Colors", "&Help"]
        );
    }

    #[test]
    fn undo_redo_3_level_stack() {
        let mut app = MsPaintApp::new(8, 8);
        assert_eq!(app.canvas.undo.max_levels(), DEFAULT_UNDO_LEVELS);
        assert_eq!(DEFAULT_UNDO_LEVELS, 3);

        let colors = [
            Rgba::from_rgb(10, 0, 0),
            Rgba::from_rgb(20, 0, 0),
            Rgba::from_rgb(30, 0, 0),
            Rgba::from_rgb(40, 0, 0),
        ];
        for c in colors {
            app.canvas.clear_image(c);
        }
        // Only 3 undo levels retained: 40 -> 30 -> 20 -> 10 (initial white evicted).
        assert_eq!(app.canvas.undo.undo_depth(), 3);
        assert_eq!(app.canvas.get_pixel(0, 0), Some(colors[3]));

        assert!(app.dispatch_command(ID_EDIT_UNDO));
        assert_eq!(app.canvas.get_pixel(0, 0), Some(colors[2]));
        assert!(app.dispatch_command(ID_EDIT_UNDO));
        assert_eq!(app.canvas.get_pixel(0, 0), Some(colors[1]));
        assert!(app.dispatch_command(ID_EDIT_UNDO));
        assert_eq!(app.canvas.get_pixel(0, 0), Some(colors[0]));
        assert!(!app.dispatch_command(ID_EDIT_UNDO));

        assert!(app.dispatch_command(ID_EDIT_REDO));
        assert_eq!(app.canvas.get_pixel(0, 0), Some(colors[1]));
        // New edit clears redo stack.
        app.canvas.clear_image(Rgba::BLACK);
        assert!(!app.canvas.undo.can_redo());
    }

    #[test]
    fn bresenham_line_and_flood_fill() {
        let mut app = MsPaintApp::new(16, 16);
        let red = Rgba::from_rgb(255, 0, 0);
        let blue = Rgba::from_rgb(0, 0, 255);

        app.canvas.draw_rect(2, 2, 10, 10, red, Rgba::WHITE, 1, true, false);
        assert_eq!(app.canvas.get_pixel(2, 2), Some(red));
        assert_eq!(app.canvas.get_pixel(6, 6), Some(Rgba::WHITE));

        let filled = app.canvas.flood_fill(6, 6, blue);
        assert_eq!(filled, 7 * 7);
        assert_eq!(app.canvas.get_pixel(6, 6), Some(blue));
        assert_eq!(app.canvas.get_pixel(0, 0), Some(Rgba::WHITE));
    }

    #[test]
    fn shapes_polygon_curve_airbrush_eraser_picker_magnifier() {
        let mut app = MsPaintApp::new(40, 40);
        let black = Rgba::BLACK;
        let green = Rgba::from_rgb(0, 255, 0);

        // Ellipse
        app.tools.select_tool(ToolKind::Ellipse);
        app.tools.fill_mode = ShapeFillMode::BorderAndFill;
        app.tools.fg_color = black;
        app.tools.bg_color = green;
        app.tools.on_mouse_down(&mut app.canvas, 4, 4, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 20, 20, false);
        assert_eq!(app.canvas.get_pixel(12, 12), Some(green));

        // Rounded rect
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.select_tool(ToolKind::RoundedRectangle);
        app.tools.on_mouse_down(&mut app.canvas, 2, 2, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 30, 30, false);
        assert_eq!(app.canvas.get_pixel(16, 16), Some(green));
        assert_eq!(app.canvas.get_pixel(2, 2), Some(Rgba::WHITE));

        // Polygon
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.select_tool(ToolKind::Polygon);
        app.tools.on_mouse_down(&mut app.canvas, 5, 5, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 25, 5, false);
        app.tools.on_mouse_down(&mut app.canvas, 15, 25, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 15, 25, false);
        app.tools.finish_polygon(&mut app.canvas);
        assert_eq!(app.canvas.get_pixel(15, 10), Some(green));

        // Curve (4-point cubic Bezier)
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.select_tool(ToolKind::Curve);
        app.tools.on_mouse_down(&mut app.canvas, 2, 20, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 36, 20, false);
        app.tools.on_mouse_down(&mut app.canvas, 12, 4, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 12, 4, false);
        app.tools.on_mouse_down(&mut app.canvas, 26, 36, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 26, 36, false);
        assert_eq!(app.canvas.get_pixel(2, 20), Some(black));
        assert_eq!(app.canvas.get_pixel(36, 20), Some(black));

        // Airbrush
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.select_tool(ToolKind::Airbrush);
        app.tools.on_mouse_down(&mut app.canvas, 20, 20, MouseButton::Left, false);
        let sprayed = app.canvas.pixels.iter().filter(|&&p| p == black).count();
        assert!(sprayed > 0 && sprayed <= 10);

        // Color Eraser (right-button only replaces fg_color with bg_color)
        let red = Rgba::from_rgb(255, 0, 0);
        app.canvas.clear_image(Rgba::WHITE);
        app.canvas.set_pixel(10, 10, black);
        app.canvas.set_pixel(11, 10, red);
        app.tools.select_tool(ToolKind::Eraser);
        app.tools.fg_color = black;
        app.tools.bg_color = Rgba::WHITE;
        app.tools.on_mouse_down(&mut app.canvas, 10, 10, MouseButton::Right, false);
        assert_eq!(app.canvas.get_pixel(10, 10), Some(Rgba::WHITE));
        assert_eq!(app.canvas.get_pixel(11, 10), Some(red));

        // PickColor returns to previous tool
        app.tools.select_tool(ToolKind::Brush);
        app.tools.brush_shape = BrushShape::Square;
        app.tools.select_tool(ToolKind::PickColor);
        app.tools.on_mouse_down(&mut app.canvas, 11, 10, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 11, 10, false);
        assert_eq!(app.tools.fg_color, red);
        assert_eq!(app.tools.active_tool, ToolKind::Brush);

        // Magnifier zooms and returns to previous tool
        app.tools.select_tool(ToolKind::Magnifier);
        app.tools.on_mouse_down(&mut app.canvas, 10, 10, MouseButton::Left, false);
        assert_eq!(app.canvas.zoom, 4);
        assert_eq!(app.tools.active_tool, ToolKind::Brush);
        app.dispatch_command(ID_VIEW_GRID);
        assert!(app.canvas.is_grid_visible());
    }

    #[test]
    fn image_transforms_flip_rotate_invert_stretch_skew_attributes() {
        let mut canvas = PaintCanvas::new(4, 2, Rgba::WHITE);
        let r = Rgba::from_rgb(255, 0, 0);
        let g = Rgba::from_rgb(0, 255, 0);
        canvas.set_pixel(0, 0, r);
        canvas.set_pixel(3, 1, g);

        canvas.flip_horizontal();
        assert_eq!(canvas.get_pixel(3, 0), Some(r));
        assert_eq!(canvas.get_pixel(0, 1), Some(g));

        canvas.flip_vertical();
        assert_eq!(canvas.get_pixel(3, 1), Some(r));
        assert_eq!(canvas.get_pixel(0, 0), Some(g));

        // Rotate 90 CW: 4x2 -> 2x4; (0,0)=g moves to (1,0), (3,1)=r moves to (0,3).
        canvas.rotate_90();
        assert_eq!((canvas.width, canvas.height), (2, 4));
        assert_eq!(canvas.get_pixel(1, 0), Some(g));
        assert_eq!(canvas.get_pixel(0, 3), Some(r));

        // Rotate 180 and 270
        canvas.rotate_180();
        assert_eq!(canvas.get_pixel(0, 3), Some(g));
        canvas.rotate_270();
        assert_eq!((canvas.width, canvas.height), (4, 2));

        // Invert colors
        let before = canvas.get_pixel(0, 0).unwrap();
        canvas.invert_colors();
        assert_eq!(canvas.get_pixel(0, 0), Some(before.invert()));

        // Stretch 200% x 200%
        canvas.stretch(200, 200);
        assert_eq!((canvas.width, canvas.height), (8, 4));

        // Skew 45 degrees horizontally: extra width = calc_skew_offset(4, 45) = 4
        canvas.skew(45, 0, Rgba::WHITE);
        assert_eq!((canvas.width, canvas.height), (12, 4));

        // Attributes resize
        canvas.resize_attributes(6, 6, Rgba::BLACK);
        assert_eq!((canvas.width, canvas.height), (6, 6));
        assert_eq!(canvas.get_pixel(5, 5), Some(Rgba::BLACK));
    }

    #[test]
    fn page_setup_and_paint_hooks_match_nt51() {
        use wndproc::*;

        let mut ps = CPageSetupData::default();
        assert_eq!(ps.page_setup_hook(WM_INITDIALOG, 0, 0), 0);
        assert!(ps.dialog_bound);
        assert_eq!(ps.percent_text_limit, 4);
        assert_eq!(ps.pages_wide_limit, 2);
        assert_eq!(ps.pages_tall_limit, 2);

        // Toggle centering and fit-to scaling
        assert_eq!(
            ps.page_setup_hook(WM_COMMAND, IDC_HORIZONTALLY as usize, 0),
            1
        );
        assert!(ps.center_horizontally);
        assert_eq!(
            ps.page_setup_hook(WM_COMMAND, IDC_VERTICALLY as usize, 0),
            1
        );
        assert!(ps.center_vertically);
        assert_eq!(ps.page_setup_hook(WM_COMMAND, IDC_FIT_TO as usize, 0), 1);
        assert!(ps.scale_fit_to);

        let en_change_wide = ((EN_CHANGE as usize) << 16) | (IDC_PAGES_WIDE as usize);
        assert_eq!(ps.page_setup_hook(WM_COMMAND, en_change_wide, 2), 1);
        assert_eq!(ps.fit_to_pages_wide, 2);

        // PagePaintHook computes scaled centered preview rectangle.
        assert_eq!(ps.page_paint_hook(WM_PSD_PAGESETUPDLG, None), 0);
        assert_eq!(
            ps.page_paint_hook(WM_PSD_GREEKTEXTRECT, Some(PreviewRect::new(10, 20, 110, 170))),
            1
        );
        let painted = ps.last_painted_image_rect.expect("preview rect painted");
        assert!(painted.width() > 0 && painted.height() > 0);
    }

    #[test]
    fn color_dialog_and_help_fix_hooks() {
        use wndproc::*;

        // MyAfxCommDlgProc returns 0 for NULL hwnd, forwards WM_SETFONT/WM_INITDIALOG otherwise.
        let mut ch = ColorDialogHookState::default();
        assert_eq!(my_afx_comm_dlg_proc(&mut ch, WM_INITDIALOG, 0, 0), 0);
        ch.hwnd = 0x1000;
        assert_eq!(edit_color_hook(&mut ch, WM_INITDIALOG, 0, 0), 1);
        assert_eq!(ch.window_title, "Edit Colors");
        assert_eq!(ch.afx_dlg_proc_calls, 1);

        assert_eq!(select_color_hook(&mut ch, WM_INITDIALOG, 0, 0), 1);
        assert_eq!(ch.window_title, "Select Color");
        assert_eq!(ch.afx_dlg_proc_calls, 2);

        // HelpFixControlProc and HelpFixDialogProc route WM_HELP appropriately.
        let mut hf = HelpFixState::default();
        set_help_fix_hook(&mut hf);
        assert!(hf.hook_installed);
        assert_eq!(help_fix_control_proc(&mut hf, WM_HELP, 0, 0), 1);
        assert_eq!(hf.def_window_proc_calls, 1);
        assert_eq!(help_fix_control_proc(&mut hf, WM_PAINT, 0, 0), 0);
        assert_eq!(hf.afx_wnd_proc_calls, 1);

        hf.has_permanent_cwnd = true;
        assert_eq!(help_fix_dialog_proc(&mut hf, WM_HELP, 0, 0), 1);
        assert_eq!(hf.call_dwp_calls, 1);
        remove_help_fix_hook(&mut hf);
        assert!(!hf.hook_installed);
    }

    #[test]
    fn mspaint_window_state_clipboard_and_commands() {
        use rc::{ID_EDIT_COPY, ID_EDIT_PASTE};
        use wndproc::*;

        let mut win = MsPaintWindowState::new(16, 16);
        win.handle_message(WM_CREATE, 0, 0);
        assert!(win.help_fix.hook_installed);

        let red = Rgba::from_rgb(255, 0, 0);
        win.app.canvas.set_pixel(0, 0, red);
        win.app.tools.selection = Some(SelectionRect {
            left: 0,
            top: 0,
            right: 3,
            bottom: 3,
        });
        assert_eq!(win.handle_message(WM_COMMAND, ID_EDIT_COPY as usize, 0), 0);
        assert!(win.clipboard.is_some());

        win.app.canvas.clear_image(Rgba::WHITE);
        assert_eq!(win.app.canvas.get_pixel(0, 0), Some(Rgba::WHITE));
        assert_eq!(win.handle_message(WM_COMMAND, ID_EDIT_PASTE as usize, 0), 0);
        assert_eq!(win.app.canvas.get_pixel(0, 0), Some(red));

        assert_eq!(win.handle_message(WM_COMMAND, ID_TEXT_BOLD as usize, 0), 0);
        assert!(win.text_format.bold);
        assert_eq!(win.handle_message(WM_COMMAND, ID_TEXT_PLAIN as usize, 0), 0);
        assert!(!win.text_format.bold);

        win.handle_message(WM_DESTROY, 0, 0);
        assert!(!win.help_fix.hook_installed);
        assert!(win.is_closed);
    }
}
