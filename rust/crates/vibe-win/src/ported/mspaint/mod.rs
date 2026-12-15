//! 1:1 port of Windows NT 5.1 `mspaint.exe`.

#![forbid(unsafe_code)]

pub mod canvas;
pub mod rc;
pub mod tools;
pub mod ui;
pub mod wndproc;

pub use ui::{
    apply_tool_option, render_ui_frame, render_ui_frame_scrolled, strip_mnemonic, tool_icon_16x16,
    tool_label, ColorSwatchLayout, MenuBarItemLayout, OptionButtonLayout, PaintUiLayout,
    StatusPaneLayout, ToolButtonLayout, ToolOptionValue, UiHit, UiRect, SCROLLBAR_SIZE,
};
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
        if let Some(tool) = ToolKind::from_cmd_id(cmd_id) {
            self.tools.select_tool_with_canvas(tool, &mut self.canvas);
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
                if !self.tools.delete_selection(&mut self.canvas) {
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

    #[test]
    fn rubber_band_live_preview_and_commit_for_all_shapes() {
        let mut app = MsPaintApp::new(48, 48);
        let black = Rgba::BLACK;
        let red = Rgba::from_rgb(255, 0, 0);
        let blue = Rgba::from_rgb(0, 0, 255);
        app.tools.fg_color = red;
        app.tools.bg_color = blue;

        // 1. Line: live preview moves without leaving trails, commits on mouse-up
        app.tools.select_tool(ToolKind::Line);
        app.tools.on_mouse_down(&mut app.canvas, 4, 4, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 20, 4, false);
        assert_eq!(app.canvas.get_pixel(12, 4), Some(red));
        // Move to vertical line: old horizontal preview at (12, 4) must be erased!
        app.tools.on_mouse_move(&mut app.canvas, 4, 20, false);
        assert_eq!(app.canvas.get_pixel(12, 4), Some(Rgba::WHITE));
        assert_eq!(app.canvas.get_pixel(4, 12), Some(red));
        assert_eq!(app.canvas.undo.undo_depth(), 0);
        app.tools.on_mouse_up(&mut app.canvas, 4, 20, false);
        assert_eq!(app.canvas.get_pixel(4, 12), Some(red));
        assert_eq!(app.canvas.undo.undo_depth(), 1);
        assert!(app.canvas.do_undo());
        assert_eq!(app.canvas.get_pixel(4, 12), Some(Rgba::WHITE));

        // 2. Rectangle: BorderOnly, BorderAndFill, FillOnly + rubber-band preview
        app.tools.select_tool(ToolKind::Rectangle);
        app.tools.fill_mode = ShapeFillMode::BorderOnly;
        app.tools.on_mouse_down(&mut app.canvas, 2, 2, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 12, 12, false);
        assert_eq!(app.canvas.get_pixel(2, 2), Some(red));
        assert_eq!(app.canvas.get_pixel(7, 7), Some(Rgba::WHITE));
        // Resize larger: old right edge at (12, 7) must disappear
        app.tools.on_mouse_move(&mut app.canvas, 22, 12, false);
        assert_eq!(app.canvas.get_pixel(12, 7), Some(Rgba::WHITE));
        assert_eq!(app.canvas.get_pixel(22, 7), Some(red));
        app.tools.on_mouse_up(&mut app.canvas, 22, 12, false);
        assert_eq!(app.canvas.get_pixel(22, 7), Some(red));

        // FillOnly fills with primary (fg) color and no border
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.fill_mode = ShapeFillMode::FillOnly;
        app.tools.on_mouse_down(&mut app.canvas, 5, 5, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 15, 15, false);
        assert_eq!(app.canvas.get_pixel(5, 5), Some(red));
        assert_eq!(app.canvas.get_pixel(10, 10), Some(red));

        // BorderAndFill uses fg border and bg fill
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.fill_mode = ShapeFillMode::BorderAndFill;
        app.tools.on_mouse_down(&mut app.canvas, 5, 5, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 15, 15, false);
        assert_eq!(app.canvas.get_pixel(5, 5), Some(red));
        assert_eq!(app.canvas.get_pixel(10, 10), Some(blue));

        // 3. RoundedRectangle: live preview + cancel restores clean canvas
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.select_tool(ToolKind::RoundedRectangle);
        app.tools.on_mouse_down(&mut app.canvas, 4, 4, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 30, 30, false);
        assert_eq!(app.canvas.get_pixel(17, 17), Some(blue));
        // Opposite button cancels rubber-band drag cleanly
        app.tools.on_mouse_down(&mut app.canvas, 30, 30, MouseButton::Right, false);
        assert_eq!(app.canvas.get_pixel(17, 17), Some(Rgba::WHITE));
        assert!(!app.tools.dragging);

        // 4. Ellipse: live rubber-band move + commit
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.select_tool(ToolKind::Ellipse);
        app.tools.on_mouse_down(&mut app.canvas, 6, 6, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 26, 26, false);
        assert_eq!(app.canvas.get_pixel(16, 16), Some(blue));
        app.tools.on_mouse_move(&mut app.canvas, 16, 16, false);
        assert_eq!(app.canvas.get_pixel(20, 20), Some(Rgba::WHITE));
        app.tools.on_mouse_up(&mut app.canvas, 16, 16, false);
        assert_eq!(app.canvas.get_pixel(11, 11), Some(blue));

        // 5. Curve: 3-stage live preview and permanent commit on 4th point
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.fg_color = black;
        app.tools.select_tool(ToolKind::Curve);
        app.tools.on_mouse_down(&mut app.canvas, 4, 24, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 40, 24, false);
        assert_eq!(app.canvas.get_pixel(22, 24), Some(black));
        app.tools.on_mouse_up(&mut app.canvas, 40, 24, false);
        // Pull first control point upward: curve bows upward, away from y=24
        app.tools.on_mouse_down(&mut app.canvas, 22, 2, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 22, 2, false);
        assert_eq!(app.canvas.get_pixel(22, 24), Some(Rgba::WHITE));
        app.tools.on_mouse_up(&mut app.canvas, 22, 2, false);
        // Second control point commits permanently
        app.tools.on_mouse_down(&mut app.canvas, 30, 44, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 30, 44, false);
        assert!(!app.tools.has_live_preview());
        assert_eq!(app.canvas.get_pixel(4, 24), Some(black));
        assert_eq!(app.canvas.get_pixel(40, 24), Some(black));

        // 6. Polygon: live preview on move + double-click permanent commit
        app.canvas.clear_image(Rgba::WHITE);
        app.tools.fg_color = red;
        app.tools.bg_color = blue;
        app.tools.fill_mode = ShapeFillMode::BorderAndFill;
        app.tools.select_tool(ToolKind::Polygon);
        app.tools.on_mouse_down(&mut app.canvas, 5, 5, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 35, 5, false);
        assert_eq!(app.canvas.get_pixel(20, 5), Some(red));
        app.tools.on_mouse_up(&mut app.canvas, 35, 5, false);
        app.tools.on_mouse_down(&mut app.canvas, 20, 35, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 20, 35, false);
        app.tools.double_click(&mut app.canvas, 20, 35, false);
        assert_eq!(app.canvas.get_pixel(20, 15), Some(blue));
        assert!(!app.tools.has_live_preview());
    }

    #[test]
    fn select_cutout_move_opaque_transparent_and_delete() {
        let mut app = MsPaintApp::new(32, 32);
        let red = Rgba::from_rgb(255, 0, 0);
        let green = Rgba::from_rgb(0, 255, 0);

        // Paint a 4x4 red square at (2..=5, 2..=5)
        app.canvas.draw_rect(2, 2, 5, 5, red, red, 1, false, true);
        // Paint a green background marker at (12, 12)
        app.canvas.set_pixel(12, 12, green);

        // Select (2..=5, 2..=5)
        app.tools.select_tool(ToolKind::Select);
        app.tools.on_mouse_down(&mut app.canvas, 2, 2, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 5, 5, false);
        app.tools.on_mouse_up(&mut app.canvas, 5, 5, false);
        assert!(app.tools.selection.is_some());

        // Drag inside selection from (3, 3) to (13, 13) -> delta (+10, +10) -> (12..=15, 12..=15)
        app.tools.on_mouse_down(&mut app.canvas, 3, 3, MouseButton::Left, false);
        assert!(app.tools.floating_selection.is_some());
        app.tools.on_mouse_move(&mut app.canvas, 13, 13, false);
        // Original location is now white (vacated hole), new location has red!
        assert_eq!(app.canvas.get_pixel(2, 2), Some(Rgba::WHITE));
        assert_eq!(app.canvas.get_pixel(12, 12), Some(red));
        assert_eq!(app.canvas.get_pixel(15, 15), Some(red));
        app.tools.on_mouse_up(&mut app.canvas, 13, 13, false);

        // Click outside to commit permanently
        app.tools.on_mouse_down(&mut app.canvas, 0, 0, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 0, 0, false);
        assert!(app.tools.floating_selection.is_none());
        assert_eq!(app.canvas.get_pixel(12, 12), Some(red));

        // Undo restores the original pre-move canvas!
        assert!(app.canvas.do_undo());
        assert_eq!(app.canvas.get_pixel(2, 2), Some(red));
        assert_eq!(app.canvas.get_pixel(12, 12), Some(green));
    }

    #[test]
    fn brush_calligraphy_airbrush_timer_and_fill_noop_undo() {
        let mut win = MsPaintWindowState::new(32, 32);
        let black = Rgba::BLACK;

        // Calligraphy SlantedLeft and SlantedRight brushes
        win.app.tools.select_tool(ToolKind::Brush);
        win.app.tools.brush_width = 5;
        win.app.tools.brush_shape = BrushShape::SlantedLeft;
        win.app.tools.on_mouse_down(&mut win.app.canvas, 8, 8, MouseButton::Left, false);
        win.app.tools.on_mouse_move(&mut win.app.canvas, 14, 8, false);
        win.app.tools.on_mouse_up(&mut win.app.canvas, 14, 8, false);
        assert_eq!(win.app.canvas.get_pixel(8, 8), Some(black));
        assert_eq!(win.app.canvas.get_pixel(14, 8), Some(black));

        win.app.canvas.clear_image(Rgba::WHITE);
        win.app.tools.brush_shape = BrushShape::SlantedRight;
        win.app.tools.on_mouse_down(&mut win.app.canvas, 10, 10, MouseButton::Left, false);
        win.app.tools.on_mouse_up(&mut win.app.canvas, 10, 10, false);
        assert_eq!(win.app.canvas.get_pixel(10, 10), Some(black));
        assert_eq!(win.app.canvas.get_pixel(11, 11), Some(black));

        // Flood-Fill clicking same color must NOT waste an undo slot
        win.app.canvas.undo.flush();
        win.app.tools.fg_color = Rgba::WHITE;
        win.app.tools.select_tool(ToolKind::Fill);
        win.app.tools.on_mouse_down(&mut win.app.canvas, 0, 0, MouseButton::Left, false);
        assert_eq!(win.app.canvas.undo.undo_depth(), 0);

        // Airbrush WM_TIMER continuous spray
        win.app.canvas.clear_image(Rgba::WHITE);
        win.app.tools.fg_color = black;
        win.app.tools.select_tool(ToolKind::Airbrush);
        let lparam = ((16isize & 0xFFFF) << 16) | (16isize & 0xFFFF);
        win.handle_message(wndproc::WM_LBUTTONDOWN, 0, lparam);
        let before = win.app.canvas.pixels.iter().filter(|&&p| p == black).count();
        win.handle_message(wndproc::WM_TIMER, 1, 0);
        win.handle_message(wndproc::WM_TIMER, 1, 0);
        let after = win.app.canvas.pixels.iter().filter(|&&p| p == black).count();
        assert!(after >= before && after > 0);
        win.handle_message(wndproc::WM_LBUTTONUP, 0, lparam);
    }

    #[test]
    fn text_tool_interactive_typing_backspace_commit_and_ctrl_z_y() {
        use wndproc::*;

        let mut win = MsPaintWindowState::new(64, 32);
        win.app.tools.select_tool(ToolKind::Text);
        win.app.tools.fg_color = Rgba::BLACK;

        // Drag a text box (4, 4) -> (56, 26)
        let p0 = ((4isize & 0xFFFF) << 16) | (4isize & 0xFFFF);
        let p1 = ((26isize & 0xFFFF) << 16) | (56isize & 0xFFFF);
        win.handle_message(WM_LBUTTONDOWN, 0, p0);
        win.handle_message(WM_MOUSEMOVE, 0, p1);
        win.handle_message(WM_LBUTTONUP, 0, p1);

        // Type "Hi!" then Backspace -> "Hi"
        win.handle_message(WM_CHAR, b'H' as usize, 0);
        win.handle_message(WM_CHAR, b'i' as usize, 0);
        win.handle_message(WM_CHAR, b'!' as usize, 0);
        assert_eq!(win.app.tools.text_buffer, "Hi!");
        win.handle_message(WM_CHAR, 0x08, 0);
        assert_eq!(win.app.tools.text_buffer, "Hi");
        assert!(win.app.canvas.pixels.iter().any(|&p| p == Rgba::BLACK));

        // Commit text by switching tool
        win.dispatch_command(IDMB_PENCILTOOL);
        assert!(win.app.tools.text_box.is_none());
        assert!(win.app.canvas.pixels.iter().any(|&p| p == Rgba::BLACK));

        // Ctrl+Z via WM_KEYDOWN undoes the committed text!
        win.handle_message(WM_KEYDOWN, 0x11, 0); // VK_CONTROL down
        win.handle_message(WM_KEYDOWN, b'Z' as usize, 0);
        win.handle_message(WM_KEYUP, 0x11, 0);
        assert!(win.app.canvas.pixels.iter().all(|&p| p == Rgba::WHITE));

        // Ctrl+Y via WM_KEYDOWN redoes the committed text!
        win.handle_message(WM_KEYDOWN, 0x11, 0);
        win.handle_message(WM_KEYDOWN, b'Y' as usize, 0);
        win.handle_message(WM_KEYUP, 0x11, 0);
        assert!(win.app.canvas.pixels.iter().any(|&p| p == Rgba::BLACK));
    }

    #[test]
    fn toolbar_icons_labels_hit_testing_and_exact_text_baselines() {
        use canvas::{align_text_in_rect, TextAlignH, TextAlignV, FONT_ASCENT, FONT_GLYPH_H};

        let mut win = MsPaintWindowState::new(160, 120);
        win.client_size = (360, 320);

        let layout = win.ui_layout();
        // 1. All 16 tools have crisp 16x16 icons centered exactly inside 24x24 buttons
        assert_eq!(layout.tool_buttons.len(), 16);
        for btn in &layout.tool_buttons {
            assert_eq!(btn.rect.width(), 24);
            assert_eq!(btn.rect.height(), 24);
            assert_eq!(btn.icon_rect.width(), 16);
            assert_eq!(btn.icon_rect.height(), 16);
            assert_eq!(btn.icon_rect.left - btn.rect.left, 4);
            assert_eq!(btn.rect.right - btn.icon_rect.right, 4);
            assert_eq!(btn.icon_rect.top - btn.rect.top, 4);
            assert_eq!(btn.rect.bottom - btn.icon_rect.bottom, 4);
            assert!(!btn.label.is_empty());
            let icon = tool_icon_16x16(btn.tool);
            assert_eq!(icon.len(), 16);
            for row in icon {
                assert_eq!(row.len(), 16);
            }
        }

        // 2. All 6 menu bar items are non-overlapping, vertically centered, never clipped, exact baseline
        assert_eq!(layout.menu_items.len(), 6);
        for pair in layout.menu_items.windows(2) {
            assert!(pair[0].rect.right < pair[1].rect.left);
        }
        for item in &layout.menu_items {
            assert!(item.text.x >= item.rect.left);
            assert!(item.text.x + item.text.width - 1 <= item.rect.right);
            assert!(item.text.y >= item.rect.top);
            assert!(item.text.y + item.text.height - 1 <= item.rect.bottom);
            assert_eq!(item.text.baseline_y, item.text.y + FONT_ASCENT);
            let top_gap = item.text.y - item.rect.top;
            let bot_gap = item.rect.bottom - (item.text.y + item.text.height - 1);
            assert!((top_gap - bot_gap).abs() <= 1);
        }

        // 3. Status bar panes have exact baseline alignment and stay strictly inside pane bounds
        assert_eq!(layout.status_panes.len(), 3);
        for pane in &layout.status_panes {
            assert!(pane.text.y >= pane.rect.top);
            assert!(pane.text.y + FONT_GLYPH_H as i32 - 1 <= pane.rect.bottom);
            assert_eq!(pane.text.baseline_y, pane.text.y + FONT_ASCENT);
        }

        // 4. Interactive UI clicks select Rectangle tool, FillMode::BorderAndFill, red FG, blue BG, and draw
        let rect_btn = layout
            .tool_buttons
            .iter()
            .find(|b| b.tool == ToolKind::Rectangle)
            .unwrap();
        let hit = win.handle_ui_mouse_down(
            rect_btn.rect.left + 12,
            rect_btn.rect.top + 12,
            MouseButton::Left,
            false,
        );
        assert_eq!(hit, UiHit::ToolButton(ToolKind::Rectangle));
        assert_eq!(win.app.tools.active_tool, ToolKind::Rectangle);

        // Select BorderAndFill option from option well
        let layout2 = win.ui_layout();
        let fill_opt = layout2
            .option_items
            .iter()
            .find(|o| o.value == ToolOptionValue::FillMode(ShapeFillMode::BorderAndFill))
            .unwrap();
        win.handle_ui_mouse_down(
            fill_opt.rect.left + 4,
            fill_opt.rect.top + 4,
            MouseButton::Left,
            false,
        );
        assert_eq!(win.app.tools.fill_mode, ShapeFillMode::BorderAndFill);

        // Click bright red swatch (index 16) with Left, bright blue swatch (index 20) with Right
        let red_sw = layout2.color_swatches[16];
        let blue_sw = layout2.color_swatches[20];
        win.handle_ui_mouse_down(red_sw.rect.left + 4, red_sw.rect.top + 4, MouseButton::Left, false);
        win.handle_ui_mouse_down(blue_sw.rect.left + 4, blue_sw.rect.top + 4, MouseButton::Right, false);
        assert_eq!(win.app.tools.fg_color, Rgba::from_rgb(255, 0, 0));
        assert_eq!(win.app.tools.bg_color, Rgba::from_rgb(0, 0, 255));

        // Drag on canvas through window coordinates
        let cr = layout2.canvas_rect;
        win.handle_ui_mouse_down(cr.left + 4, cr.top + 4, MouseButton::Left, false);
        win.handle_ui_mouse_move(cr.left + 20, cr.top + 20, false);
        assert_eq!(win.app.canvas.get_pixel(12, 12), Some(Rgba::from_rgb(0, 0, 255)));
        win.handle_ui_mouse_up(cr.left + 20, cr.top + 20, false);
        assert_eq!(win.app.canvas.get_pixel(4, 4), Some(Rgba::from_rgb(255, 0, 0)));
        assert_eq!(win.app.canvas.get_pixel(12, 12), Some(Rgba::from_rgb(0, 0, 255)));

        // Render full UI frame and verify exact dimensions and non-blank chrome
        let frame = win.render_frame();
        assert_eq!((frame.width, frame.height), (360, 320));

        // Direct text alignment helper check for Left/Center/Right + Top/Middle/Bottom
        let p = align_text_in_rect(10, 20, 109, 39, "Paint", 1, TextAlignH::Center, TextAlignV::Middle, 0);
        assert_eq!(p.width, 29);
        assert_eq!(p.height, 7);
        assert_eq!(p.x, 10 + (100 - 29) / 2);
        assert_eq!(p.y, 20 + (20 - 7) / 2);
        assert_eq!(p.baseline_y, p.y + FONT_ASCENT);
    }

    #[test]
    fn pencil_hides_line_width_options_scrollbars_and_status_bar_spacing() {
        let mut win = MsPaintWindowState::new(640, 480);
        win.client_size = (520, 380);
        win.last_cursor = Some((128, 96));

        // Pencil tool has an empty tool options box (always 1px in MS Paint).
        win.app.tools.select_tool(ToolKind::Pencil);
        let pencil_layout = win.ui_layout();
        assert!(pencil_layout.option_well_rect.is_some());
        assert!(
            pencil_layout.option_items.is_empty(),
            "Pencil must not show line-width options in the tool options well"
        );

        // Line tool shows stroke-width options; Rectangle shows fill-mode options.
        win.app.tools.select_tool(ToolKind::Line);
        let line_layout = win.ui_layout();
        assert_eq!(line_layout.option_items.len(), 5);
        assert!(matches!(
            line_layout.option_items[0].value,
            ToolOptionValue::StrokeWidth(1)
        ));

        win.app.tools.select_tool(ToolKind::Rectangle);
        let rect_layout = win.ui_layout();
        assert_eq!(rect_layout.option_items.len(), 3);

        // Authentic canvas scrollbars surround the drawing viewport.
        let vs = pencil_layout.vscroll_rect.expect("vertical canvas scrollbar");
        let hs = pencil_layout.hscroll_rect.expect("horizontal canvas scrollbar");
        assert_eq!(vs.width(), SCROLLBAR_SIZE);
        assert_eq!(hs.height(), SCROLLBAR_SIZE);
        assert!(pencil_layout.scroll_corner_rect.is_some());
        assert!(pencil_layout.canvas_rect.right < vs.left);
        assert!(pencil_layout.canvas_rect.bottom < hs.top);

        // Status bar panes have clear inter-pane spacing and non-overlapping coordinate/dimension text.
        assert_eq!(pencil_layout.status_panes.len(), 3);
        let p0 = &pencil_layout.status_panes[0];
        let p1 = &pencil_layout.status_panes[1];
        let p2 = &pencil_layout.status_panes[2];
        assert!(p1.rect.left - p0.rect.right >= 3);
        assert!(p2.rect.left - p1.rect.right >= 3);
        assert_eq!(p1.label, "128, 96");
        assert_eq!(p2.label, "640x480");
        assert!(p1.text.x >= p1.rect.left + 2);
        assert!(p1.text.x + p1.text.width - 1 <= p1.rect.right - 2);
        assert!(p2.text.x >= p2.rect.left + 2);
        assert!(p2.text.x + p2.text.width - 1 <= p2.rect.right - 2);

        // Rendered frame draws scrollbars and status bar cleanly.
        let frame = win.render_frame();
        assert_eq!((frame.width, frame.height), (520, 380));
    }

    #[test]
    fn all_12_tools_geometry_and_undo_redo_parity() {
        let red = Rgba::from_rgb(255, 0, 0);
        let blue = Rgba::from_rgb(0, 0, 255);
        let white = Rgba::WHITE;

        let mut app = MsPaintApp::new(64, 64);
        app.tools.fg_color = red;
        app.tools.bg_color = blue;
        app.tools.stroke_width = 1;

        // Helper: verify undo restores exact pre-state and redo restores exact post-state.
        let assert_undo_redo = |app: &mut MsPaintApp, before: &[Rgba], label: &str| {
            let after = app.canvas.pixels.clone();
            assert_ne!(after.as_slice(), before, "{label} should modify canvas");
            assert!(app.canvas.do_undo(), "{label} should push onto undo stack");
            assert_eq!(app.canvas.pixels.as_slice(), before, "{label} undo mismatch");
            assert!(app.canvas.do_redo(), "{label} redo should succeed");
            assert_eq!(app.canvas.pixels.as_slice(), after.as_slice(), "{label} redo mismatch");
        };

        // 1. Pencil
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Pencil);
        app.tools.on_mouse_down(&mut app.canvas, 2, 2, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 10, 2, false);
        app.tools.on_mouse_up(&mut app.canvas, 10, 2, false);
        assert_eq!(app.canvas.get_pixel(6, 2), Some(red));
        assert_undo_redo(&mut app, &before, "Pencil");

        // 2. Brush
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Brush);
        app.tools.brush_shape = BrushShape::Square;
        app.tools.brush_width = 4;
        app.tools.on_mouse_down(&mut app.canvas, 16, 6, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 24, 6, false);
        app.tools.on_mouse_up(&mut app.canvas, 24, 6, false);
        assert_eq!(app.canvas.get_pixel(20, 6), Some(red));
        assert_undo_redo(&mut app, &before, "Brush");

        // 3. Eraser (paints bg_color)
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Eraser);
        app.tools.eraser_size = 4;
        app.tools.on_mouse_down(&mut app.canvas, 20, 6, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 20, 6, false);
        assert_eq!(app.canvas.get_pixel(20, 6), Some(blue));
        assert_undo_redo(&mut app, &before, "Eraser");

        // 4. Airbrush
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Airbrush);
        app.tools.airbrush_diameter = 8;
        app.tools.on_mouse_down(&mut app.canvas, 50, 10, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 50, 10, false);
        assert_undo_redo(&mut app, &before, "Airbrush");

        // 5. Line
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Line);
        app.tools.on_mouse_down(&mut app.canvas, 4, 4, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 20, 20, false);
        app.tools.on_mouse_up(&mut app.canvas, 20, 20, false);
        assert_eq!(app.canvas.get_pixel(12, 12), Some(red));
        assert_undo_redo(&mut app, &before, "Line");

        // 6. Curve (4-point cubic Bezier)
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Curve);
        app.tools.on_mouse_down(&mut app.canvas, 4, 30, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 56, 30, false);
        app.tools.on_mouse_up(&mut app.canvas, 56, 30, false);
        app.tools.on_mouse_down(&mut app.canvas, 20, 6, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 20, 6, false);
        app.tools.on_mouse_down(&mut app.canvas, 40, 54, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 40, 54, false);
        assert_eq!(app.canvas.get_pixel(4, 30), Some(red));
        assert_eq!(app.canvas.get_pixel(56, 30), Some(red));
        assert_undo_redo(&mut app, &before, "Curve");

        // 7. Rectangle (BorderAndFill)
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.fill_mode = ShapeFillMode::BorderAndFill;
        app.tools.select_tool(ToolKind::Rectangle);
        app.tools.on_mouse_down(&mut app.canvas, 6, 6, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 26, 22, false);
        app.tools.on_mouse_up(&mut app.canvas, 26, 22, false);
        assert_eq!(app.canvas.get_pixel(6, 6), Some(red));
        assert_eq!(app.canvas.get_pixel(16, 14), Some(blue));
        assert_undo_redo(&mut app, &before, "Rectangle");

        // 8. Polygon (filled triangle)
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.fill_mode = ShapeFillMode::BorderAndFill;
        app.tools.select_tool(ToolKind::Polygon);
        app.tools.on_mouse_down(&mut app.canvas, 32, 6, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 12, 50, false);
        app.tools.on_mouse_up(&mut app.canvas, 12, 50, false);
        app.tools.on_mouse_down(&mut app.canvas, 52, 50, MouseButton::Left, false);
        app.tools.on_mouse_up(&mut app.canvas, 52, 50, false);
        app.tools.double_click(&mut app.canvas, 52, 50, false);
        assert_eq!(app.canvas.get_pixel(32, 36), Some(blue));
        assert_undo_redo(&mut app, &before, "Polygon");

        // 9. Ellipse (BorderAndFill)
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::Ellipse);
        app.tools.on_mouse_down(&mut app.canvas, 8, 8, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 48, 38, false);
        app.tools.on_mouse_up(&mut app.canvas, 48, 38, false);
        assert_eq!(app.canvas.get_pixel(28, 23), Some(blue));
        assert_eq!(app.canvas.get_pixel(28, 8), Some(red));
        assert_undo_redo(&mut app, &before, "Ellipse");

        // 10. RoundedRectangle (BorderAndFill)
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.select_tool(ToolKind::RoundedRectangle);
        app.tools.on_mouse_down(&mut app.canvas, 6, 6, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 54, 46, false);
        app.tools.on_mouse_up(&mut app.canvas, 54, 46, false);
        assert_eq!(app.canvas.get_pixel(6, 6), Some(white)); // rounded corner cut
        assert_eq!(app.canvas.get_pixel(30, 6), Some(red)); // top edge border
        assert_eq!(app.canvas.get_pixel(30, 26), Some(blue)); // interior fill
        assert_undo_redo(&mut app, &before, "RoundedRectangle");

        // 11. Fill (Flood Fill inside the rounded rect)
        let before = app.canvas.pixels.clone();
        app.tools.fg_color = Rgba::from_rgb(0, 200, 0);
        app.tools.select_tool(ToolKind::Fill);
        app.tools.on_mouse_down(&mut app.canvas, 30, 26, MouseButton::Left, false);
        assert_eq!(app.canvas.get_pixel(30, 26), Some(Rgba::from_rgb(0, 200, 0)));
        assert_undo_redo(&mut app, &before, "Fill");

        // 12. Text
        app.canvas.clear_image(white);
        let before = app.canvas.pixels.clone();
        app.tools.fg_color = Rgba::BLACK;
        app.tools.select_tool(ToolKind::Text);
        app.tools.on_mouse_down(&mut app.canvas, 4, 4, MouseButton::Left, false);
        app.tools.on_mouse_move(&mut app.canvas, 58, 28, false);
        app.tools.on_mouse_up(&mut app.canvas, 58, 28, false);
        app.tools.on_text_char(&mut app.canvas, 'O');
        app.tools.on_text_char(&mut app.canvas, 'K');
        let placement = app.tools.active_text_placement(&app.canvas).expect("text placement");
        assert!(placement.x >= 5 && placement.y >= 5, "text must inset inside box border");
        assert!(app.tools.commit_text(&mut app.canvas));
        assert_undo_redo(&mut app, &before, "Text");
    }

    #[test]
    fn text_tool_alignment_and_host_truetype_zero_5x7_fallback() {
        use canvas::{align_text_in_rect_styled, TextAlignH, TextAlignV, TextStyle};
        use std::sync::atomic::{AtomicUsize, Ordering};

        static MOCK_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        static MOCK_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            MOCK_MEASURE_CALLS.fetch_add(1, Ordering::Relaxed);
            // Distinct width (9px per char) so we can distinguish from 5x7 (6px per char).
            (text.chars().count() as i32) * 9
        }

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            max_x: i32,
        ) {
            MOCK_DRAW_CALLS.fetch_add(1, Ordering::Relaxed);
            let w = (text.chars().count() as i32) * 9;
            let h = 11;
            let total_rows = buf.len() / (stride_px.max(1) * 4);
            for dy in 0..h {
                let py = y + dy;
                if py < 0 || py as usize >= total_rows {
                    continue;
                }
                for dx in 0..w {
                    let px = x + dx;
                    if px < 0 || px >= max_x || px as usize >= stride_px {
                        continue;
                    }
                    let idx = (py as usize * stride_px + px as usize) * 4;
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }

        MOCK_DRAW_CALLS.store(0, Ordering::Relaxed);
        MOCK_MEASURE_CALLS.store(0, Ordering::Relaxed);
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);

        let style = TextStyle {
            fg_color: Rgba::from_rgb(10, 20, 30),
            bg_color: Rgba::from_rgb(240, 230, 220),
            scale: 1,
            bold: false,
            italic: false,
            underline: false,
            opaque_bg: true,
        };

        // Host TrueType measurement must be used instead of 5x7 (4 chars * 9px = 36px, height = 11px).
        let placement = align_text_in_rect_styled(
            0,
            0,
            99,
            29,
            "Test",
            style,
            TextAlignH::Center,
            TextAlignV::Middle,
            0,
        );
        assert_eq!(placement.width, 36);
        assert_eq!(placement.height, 11);
        assert_eq!(placement.x, (100 - 36) / 2);
        assert_eq!(placement.y, (30 - 11) / 2);
        assert_eq!(placement.baseline_y, placement.y + 9); // round(11.0 * 0.82) = 9

        // Drawing inside rect must call the host TrueType callback and fill opaque_bg to exact TrueType width.
        let mut canvas = PaintCanvas::new(100, 30, Rgba::WHITE);
        let drawn = canvas.draw_text_in_rect(
            0,
            0,
            99,
            29,
            "Test",
            style,
            TextAlignH::Center,
            TextAlignV::Middle,
            0,
        );
        assert_eq!(drawn, placement);
        assert!(MOCK_DRAW_CALLS.load(Ordering::Relaxed) >= 1);
        assert!(MOCK_MEASURE_CALLS.load(Ordering::Relaxed) >= 1);
        assert_eq!(
            canvas.get_pixel(placement.x + 35, placement.y + 5),
            Some(Rgba::from_rgb(10, 20, 30))
        );
        // Outside the 36px TrueType box stays white.
        assert_eq!(canvas.get_pixel(placement.x - 1, placement.y + 5), Some(Rgba::WHITE));
        assert_eq!(canvas.get_pixel(placement.x + 36, placement.y + 5), Some(Rgba::WHITE));
    }
}
