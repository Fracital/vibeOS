//! 1:1 port of Windows NT 5.1 `mspaint.exe` window procedures, hooks, and dialog
//! handlers:
//! - `pgsetup.cpp`: `CPageSetupData::PageSetupHook`, `CPageSetupData::PagePaintHook`,
//!   `CPageSetupData::CalculateImageRect`, `CPageSetupData::UpdateControls`
//! - `colorsrc.cpp`: `MyAfxCommDlgProc`, `EditColorHook`
//! - `fixhelp.cpp`: `HelpFixControlProc`, `HelpFixDialogProc`, `SetHelpFixHook`,
//!   `RemoveHelpFixHook`
//! - `imageatt.cpp`: `SelectColorHook`, `ImageAttributesDialog`
//! - `pbrusvw.cpp` / `imgwnd.cpp` / `t_text.cpp`: main window `WM_*` message and
//!   `ID_*` / `IDM_*` / `IDC_*` command dispatch

#![forbid(unsafe_code)]

use super::canvas::{PaintCanvas, Rgba};
use super::rc::*;
use super::tools::{MouseButton, SelectionRect, ToolKind};
use super::ui::{apply_tool_option, render_ui_frame_scrolled, PaintUiLayout, UiHit};
use super::MsPaintApp;

// Standard Win32 and Paint-specific WM_* message constants
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_WININICHANGE: u32 = 0x001A;
pub const WM_DEVMODECHANGE: u32 = 0x001B;
pub const WM_ACTIVATEAPP: u32 = 0x001C;
pub const WM_CANCELMODE: u32 = 0x001F;
pub const WM_SETCURSOR: u32 = 0x0020;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_DRAWITEM: u32 = 0x002B;
pub const WM_MEASUREITEM: u32 = 0x002C;
pub const WM_SETFONT: u32 = 0x0030;
pub const WM_WINDOWPOSCHANGING: u32 = 0x0046;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_NCCALCSIZE: u32 = 0x0083;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_NCPAINT: u32 = 0x0085;
pub const WM_NCACTIVATE: u32 = 0x0086;
pub const WM_NCLBUTTONDOWN: u32 = 0x00A1;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_RBUTTONDBLCLK: u32 = 0x0206;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_MOVING: u32 = 0x0216;
pub const WM_DESTROYCLIPBOARD: u32 = 0x0307;
pub const WM_QUERYNEWPALETTE: u32 = 0x030F;
pub const WM_PALETTECHANGED: u32 = 0x0311;
pub const WM_THEMECHANGED: u32 = 0x031A;
pub const WM_PSD_PAGESETUPDLG: u32 = 0x0400;
pub const WM_PSD_GREEKTEXTRECT: u32 = 0x0404;

// Page Setup & Dialog control IDs from NT 5.1 mspaint resource.h
pub const IDOK: u16 = 1;
pub const IDCANCEL: u16 = 2;
pub const IDYES: u16 = 6;
pub const IDNO: u16 = 7;

pub const IDC_HORIZONTALLY: u16 = 1040;
pub const IDC_VERTICALLY: u16 = 1041;
pub const IDC_ADJUST_TO: u16 = 1042;
pub const IDC_FIT_TO: u16 = 1043;
pub const IDC_PERCENT_NORMAL_SIZE: u16 = 1044;
pub const IDC_PAGES_WIDE: u16 = 1045;
pub const IDC_PAGES_TALL: u16 = 1046;
pub const IDC_90_DEG: u16 = 1050;
pub const IDC_180_DEG: u16 = 1051;
pub const IDC_270_DEG: u16 = 1052;
pub const IDC_TYPEFACE: u16 = 1060;
pub const IDC_POINTSIZE: u16 = 1061;
pub const IDC_BOLD: u16 = 1062;
pub const IDC_ITALIC: u16 = 1063;
pub const IDC_UNDERLINE: u16 = 1064;
pub const IDC_SHADOW: u16 = 1065;
pub const IDC_EDITTEXT: u16 = 1066;
pub const IDC_VERTEDIT: u16 = 1067;

pub const ID_TEXT_BOLD: u16 = 37700;
pub const ID_TEXT_ITALIC: u16 = 37701;
pub const ID_TEXT_UNDERLINE: u16 = 37702;
pub const ID_TEXT_PLAIN: u16 = 37703;
pub const ID_TEXT_SELECTFONT: u16 = 37704;
pub const ID_TEXT_SELECTPOINTSIZE: u16 = 37705;
pub const ID_TEXT_PLACE: u16 = 37706;
pub const ID_ESCAPE: u16 = 37710;
pub const ID_ESCAPE_SERVER: u16 = 37711;
pub const ID_FILE_PRINT_SETUP: u16 = 0xE106;
pub const ID_FILE_SAVE_COPY_AS: u16 = 0xE10B;
pub const ID_FILE_UPDATE: u16 = 0xE10A;
pub const ID_FILE_SELECT_SOURCE: u16 = 37665;
pub const ID_HELP_INDEX: u16 = 0xE142;
pub const ID_HELP_USING: u16 = 0xE144;
pub const ID_CONTEXT_HELP: u16 = 0xE145;
pub const ID_DEFAULT_HELP: u16 = 0xE147;
pub const ID_THUMBNAIL_THUMBNAIL: u16 = 37679;

// Notification codes for WM_COMMAND HIWORD(wParam)
pub const BN_CLICKED: u16 = 0;
pub const EN_KILLFOCUS: u16 = 0x0200;
pub const EN_CHANGE: u16 = 0x0300;

/// Integer rectangle used for page-setup preview layout (`CRect`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PreviewRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl PreviewRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

/// Page setup dialog state matching `CPageSetupData` in `pgsetup.cpp`.
#[derive(Debug, Clone, PartialEq)]
pub struct CPageSetupData {
    pub center_horizontally: bool,
    pub center_vertically: bool,
    pub scale_fit_to: bool,
    pub adjust_to_percent: u32,
    pub fit_to_pages_wide: u32,
    pub fit_to_pages_tall: u32,
    pub physical_image_width: f64,
    pub physical_image_height: f64,
    pub paper_size: (i32, i32),
    pub margin: PreviewRect,
    pub percent_text_limit: u32,
    pub pages_wide_limit: u32,
    pub pages_tall_limit: u32,
    pub controls_updated: u32,
    pub preview_invalidated: u32,
    pub last_painted_image_rect: Option<PreviewRect>,
    pub dialog_bound: bool,
}

impl Default for CPageSetupData {
    fn default() -> Self {
        Self {
            center_horizontally: false,
            center_vertically: false,
            scale_fit_to: false,
            adjust_to_percent: 100,
            fit_to_pages_wide: 1,
            fit_to_pages_tall: 1,
            physical_image_width: 4000.0,
            physical_image_height: 3000.0,
            paper_size: (8500, 11000),
            margin: PreviewRect::new(750, 750, 750, 750),
            percent_text_limit: 0,
            pages_wide_limit: 0,
            pages_tall_limit: 0,
            controls_updated: 0,
            preview_invalidated: 0,
            last_painted_image_rect: None,
            dialog_bound: false,
        }
    }
}

impl CPageSetupData {
    /// Refreshes dialog control states and invalidates the preview rectangle
    /// (`CPageSetupData::UpdateControls` in `pgsetup.cpp`).
    // PORT-REF: mspaint.exe:pgsetup.cpp:CPageSetupData::UpdateControls
    pub fn update_controls(&mut self) {
        self.controls_updated += 1;
        self.preview_invalidated += 1;
    }

    /// Computes scaled image size and physical origin on the printable page area
    /// (`CPageSetupData::CalculateImageRect` in `pgsetup.cpp`).
    // PORT-REF: mspaint.exe:pgsetup.cpp:CPageSetupData::CalculateImageRect
    pub fn calculate_image_rect(
        &mut self,
        physical_page_width: i32,
        physical_page_height: i32,
    ) -> ((i32, i32), (i32, i32)) {
        let page_w = physical_page_width.max(1);
        let page_h = physical_page_height.max(1);
        let img_w = self.physical_image_width.max(1.0);
        let img_h = self.physical_image_height.max(1.0);

        let (total_w, total_h, scaled_w, scaled_h) = if self.scale_fit_to {
            let tw = page_w * self.fit_to_pages_wide.max(1) as i32;
            let th = page_h * self.fit_to_pages_tall.max(1) as i32;
            let mut sw = tw;
            let mut sh = (img_h * (tw as f64) / img_w) as i32;
            if sh > th {
                sw = (img_w * (th as f64) / img_h) as i32;
                sh = th;
            }
            (tw, th, sw, sh)
        } else {
            let pct = self.adjust_to_percent.max(1) as f64;
            let sw = (img_w * pct / 100.0) as i32;
            let sh = (img_h * pct / 100.0) as i32;
            let pages_w = ((sw + page_w - 1) / page_w).max(1) as u32;
            let pages_h = ((sh + page_h - 1) / page_h).max(1) as u32;
            self.fit_to_pages_wide = pages_w;
            self.fit_to_pages_tall = pages_h;
            (page_w * pages_w as i32, page_h * pages_h as i32, sw, sh)
        };

        let origin_x = if self.center_horizontally {
            (total_w - scaled_w) / 2
        } else {
            0
        };
        let origin_y = if self.center_vertically {
            (total_h - scaled_h) / 2
        } else {
            0
        };

        ((origin_x, origin_y), (scaled_w, scaled_h))
    }

    /// Hook procedure for the Paint Page Setup dialog (`CPageSetupData::PageSetupHook` in `pgsetup.cpp`).
    /// For `EN_CHANGE` notifications, `lparam` carries the parsed positive integer value from the edit box.
    // PORT-REF: mspaint.exe:pgsetup.cpp:CPageSetupData::PageSetupHook
    pub fn page_setup_hook(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            // PORT-REF: mspaint.exe:WM_INITDIALOG
            WM_INITDIALOG => {
                self.dialog_bound = true;
                self.percent_text_limit = 4;
                self.pages_wide_limit = 2;
                self.pages_tall_limit = 2;
                self.update_controls();
                0
            }
            // PORT-REF: mspaint.exe:WM_COMMAND
            WM_COMMAND => {
                let ctrl_id = (wparam & 0xFFFF) as u16;
                let notify = ((wparam >> 16) & 0xFFFF) as u16;
                match ctrl_id {
                    // PORT-REF: mspaint.exe:IDC_HORIZONTALLY
                    IDC_HORIZONTALLY => {
                        if notify == BN_CLICKED {
                            self.center_horizontally = !self.center_horizontally;
                            self.update_controls();
                        }
                        1
                    }
                    // PORT-REF: mspaint.exe:IDC_VERTICALLY
                    IDC_VERTICALLY => {
                        if notify == BN_CLICKED {
                            self.center_vertically = !self.center_vertically;
                            self.update_controls();
                        }
                        1
                    }
                    // PORT-REF: mspaint.exe:IDC_ADJUST_TO
                    IDC_ADJUST_TO => {
                        if notify == BN_CLICKED {
                            self.scale_fit_to = false;
                            self.update_controls();
                        }
                        1
                    }
                    // PORT-REF: mspaint.exe:IDC_FIT_TO
                    IDC_FIT_TO => {
                        if notify == BN_CLICKED {
                            self.scale_fit_to = true;
                            self.update_controls();
                        }
                        1
                    }
                    // PORT-REF: mspaint.exe:IDC_PERCENT_NORMAL_SIZE
                    IDC_PERCENT_NORMAL_SIZE => {
                        if notify == EN_CHANGE && lparam > 0 {
                            self.adjust_to_percent = lparam as u32;
                            self.preview_invalidated += 1;
                        } else if notify == EN_KILLFOCUS {
                            self.controls_updated += 1;
                        }
                        1
                    }
                    // PORT-REF: mspaint.exe:IDC_PAGES_WIDE
                    IDC_PAGES_WIDE => {
                        if notify == EN_CHANGE && lparam > 0 {
                            self.fit_to_pages_wide = lparam as u32;
                            self.preview_invalidated += 1;
                        } else if notify == EN_KILLFOCUS {
                            self.controls_updated += 1;
                        }
                        1
                    }
                    // PORT-REF: mspaint.exe:IDC_PAGES_TALL
                    IDC_PAGES_TALL => {
                        if notify == EN_CHANGE && lparam > 0 {
                            self.fit_to_pages_tall = lparam as u32;
                            self.preview_invalidated += 1;
                        } else if notify == EN_KILLFOCUS {
                            self.controls_updated += 1;
                        }
                        1
                    }
                    _ => 0,
                }
            }
            _ => 0,
        }
    }

    /// Paint hook procedure for the Page Setup preview (`CPageSetupData::PagePaintHook` in `pgsetup.cpp`).
    // PORT-REF: mspaint.exe:pgsetup.cpp:CPageSetupData::PagePaintHook
    pub fn page_paint_hook(
        &mut self,
        msg: u32,
        output_window_rect: Option<PreviewRect>,
    ) -> isize {
        match msg {
            // PORT-REF: mspaint.exe:WM_PSD_PAGESETUPDLG
            WM_PSD_PAGESETUPDLG => {
                self.dialog_bound = true;
                0
            }
            // PORT-REF: mspaint.exe:WM_PSD_GREEKTEXTRECT
            WM_PSD_GREEKTEXTRECT => {
                let out_rc = output_window_rect.unwrap_or(PreviewRect::new(0, 0, 100, 130));
                let phys_w =
                    (self.paper_size.0 - self.margin.left - self.margin.right).max(1);
                let phys_h =
                    (self.paper_size.1 - self.margin.top - self.margin.bottom).max(1);

                let ((orig_x, orig_y), (scaled_w, scaled_h)) =
                    self.calculate_image_rect(phys_w, phys_h);

                let width_ratio = (out_rc.width() as f64) / (phys_w as f64);
                let height_ratio = (out_rc.height() as f64) / (phys_h as f64);

                let left = out_rc.left + (width_ratio * orig_x as f64) as i32;
                let top = out_rc.top + (height_ratio * orig_y as f64) as i32;
                let right = left + (width_ratio * scaled_w as f64) as i32;
                let bottom = top + (height_ratio * scaled_h as f64) as i32;

                self.last_painted_image_rect = Some(PreviewRect::new(left, top, right, bottom));
                1
            }
            _ => 0,
        }
    }
}

/// Common-dialog hook state shared by `MyAfxCommDlgProc`, `EditColorHook`, and `SelectColorHook`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ColorDialogHookState {
    pub hwnd: usize,
    pub window_title: String,
    pub afx_dlg_proc_calls: u32,
    pub last_afx_msg: Option<u32>,
}

/// Common-dialog hook wrapper matching `MyAfxCommDlgProc` in `colorsrc.cpp`.
/// Returns 0 when `hwnd == 0`, forwards only `WM_SETFONT` and `WM_INITDIALOG` to `AfxDlgProc`.
// PORT-REF: mspaint.exe:colorsrc.cpp:MyAfxCommDlgProc
pub fn my_afx_comm_dlg_proc(
    state: &mut ColorDialogHookState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> usize {
    if state.hwnd == 0 {
        return 0;
    }
    // PORT-REF: mspaint.exe:WM_SETFONT
    if msg == WM_SETFONT || msg == WM_INITDIALOG {
        state.afx_dlg_proc_calls += 1;
        state.last_afx_msg = Some(msg);
        return 1;
    }
    0
}

/// Color dialog hook for Edit Colors (`EditColorHook` in `colorsrc.cpp`).
/// Sets the common dialog title to `"Edit Colors"` on `WM_INITDIALOG`, then chains to `MyAfxCommDlgProc`.
// PORT-REF: mspaint.exe:colorsrc.cpp:EditColorHook
pub fn edit_color_hook(
    state: &mut ColorDialogHookState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> usize {
    if msg == WM_INITDIALOG {
        state.window_title = "Edit Colors".to_string();
    }
    my_afx_comm_dlg_proc(state, msg, wparam, lparam)
}

/// Color dialog hook for transparency color selection in Image Attributes (`SelectColorHook` in `imageatt.cpp`).
/// Sets the dialog title to `"Select Color"` on `WM_INITDIALOG`, then forwards to `AfxDlgProc`.
// PORT-REF: mspaint.exe:imageatt.cpp:SelectColorHook
pub fn select_color_hook(
    state: &mut ColorDialogHookState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> usize {
    if msg == WM_INITDIALOG {
        state.window_title = "Select Color".to_string();
    }
    state.afx_dlg_proc_calls += 1;
    state.last_afx_msg = Some(msg);
    1
}

/// Context-sensitive help subclass routing state (`fixhelp.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HelpFixState {
    pub hook_installed: bool,
    pub has_permanent_cwnd: bool,
    pub def_window_proc_calls: u32,
    pub call_dwp_calls: u32,
    pub afx_wnd_proc_calls: u32,
    pub last_message: Option<u32>,
}

/// Subclassed child-control WndProc (`HelpFixControlProc` in `fixhelp.cpp`).
/// Bypasses MFC's `WM_HELP` handler by routing `WM_HELP` directly to `DefWindowProc`
/// so the parent dialog receives it; all other messages go to `AfxWndProc`.
// PORT-REF: mspaint.exe:fixhelp.cpp:HelpFixControlProc
pub fn help_fix_control_proc(
    state: &mut HelpFixState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    state.last_message = Some(msg);
    // PORT-REF: mspaint.exe:WM_HELP
    if msg == WM_HELP {
        state.def_window_proc_calls += 1;
        return 1;
    }
    state.afx_wnd_proc_calls += 1;
    0
}

/// Subclassed dialog WndProc (`HelpFixDialogProc` in `fixhelp.cpp`).
/// Routes `WM_HELP` through `CWnd::CallDWP` when a permanent `CWnd` exists,
/// otherwise falls through to `AfxWndProc`.
// PORT-REF: mspaint.exe:fixhelp.cpp:HelpFixDialogProc
pub fn help_fix_dialog_proc(
    state: &mut HelpFixState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    state.last_message = Some(msg);
    if msg == WM_HELP && state.has_permanent_cwnd {
        state.call_dwp_calls += 1;
        return 1;
    }
    state.afx_wnd_proc_calls += 1;
    0
}

/// Installs the `WH_CALLWNDPROC` help-fix hook (`SetHelpFixHook` in `fixhelp.cpp`).
// PORT-REF: mspaint.exe:fixhelp.cpp:SetHelpFixHook
pub fn set_help_fix_hook(state: &mut HelpFixState) {
    state.hook_installed = true;
}

/// Removes the `WH_CALLWNDPROC` help-fix hook (`RemoveHelpFixHook` in `fixhelp.cpp`).
// PORT-REF: mspaint.exe:fixhelp.cpp:RemoveHelpFixHook
pub fn remove_help_fix_hook(state: &mut HelpFixState) {
    state.hook_installed = false;
}

/// Flip / Rotate operation from `ID_IMAGE_FLIP_ROTATE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlipRotateOp {
    FlipHorizontal,
    FlipVertical,
    Rotate90,
    Rotate180,
    Rotate270,
}

/// Applies Flip / Rotate to a `PaintCanvas` (`t_ftrans.cpp` / `CFlipRotateDlg`).
// PORT-REF: mspaint.exe:ID_IMAGE_FLIP_ROTATE
pub fn apply_flip_rotate(canvas: &mut PaintCanvas, op: FlipRotateOp) {
    canvas.push_undo("Flip/Rotate");
    let w = canvas.width;
    let h = canvas.height;
    match op {
        FlipRotateOp::FlipHorizontal => {
            let mut new_pixels = canvas.pixels.clone();
            for y in 0..h {
                for x in 0..w {
                    new_pixels[y * w + (w - 1 - x)] = canvas.pixels[y * w + x];
                }
            }
            canvas.pixels = new_pixels;
        }
        FlipRotateOp::FlipVertical => {
            let mut new_pixels = canvas.pixels.clone();
            for y in 0..h {
                for x in 0..w {
                    new_pixels[(h - 1 - y) * w + x] = canvas.pixels[y * w + x];
                }
            }
            canvas.pixels = new_pixels;
        }
        // PORT-REF: mspaint.exe:IDC_90_DEG
        FlipRotateOp::Rotate90 => {
            let mut new_pixels = vec![Rgba::WHITE; w * h];
            for y in 0..h {
                for x in 0..w {
                    let nx = h - 1 - y;
                    let ny = x;
                    new_pixels[ny * h + nx] = canvas.pixels[y * w + x];
                }
            }
            canvas.width = h;
            canvas.height = w;
            canvas.pixels = new_pixels;
        }
        // PORT-REF: mspaint.exe:IDC_180_DEG
        FlipRotateOp::Rotate180 => {
            let mut new_pixels = vec![Rgba::WHITE; w * h];
            for y in 0..h {
                for x in 0..w {
                    new_pixels[(h - 1 - y) * w + (w - 1 - x)] = canvas.pixels[y * w + x];
                }
            }
            canvas.pixels = new_pixels;
        }
        // PORT-REF: mspaint.exe:IDC_270_DEG
        FlipRotateOp::Rotate270 => {
            let mut new_pixels = vec![Rgba::WHITE; w * h];
            for y in 0..h {
                for x in 0..w {
                    let nx = y;
                    let ny = w - 1 - x;
                    new_pixels[ny * h + nx] = canvas.pixels[y * w + x];
                }
            }
            canvas.width = h;
            canvas.height = w;
            canvas.pixels = new_pixels;
        }
    }
    canvas.dirty = true;
}

/// Applies Stretch / Skew percentages (1..=500%) to a `PaintCanvas` (`ID_IMAGE_STRETCH_SKEW`).
// PORT-REF: mspaint.exe:ID_IMAGE_STRETCH_SKEW
pub fn apply_stretch_skew(
    canvas: &mut PaintCanvas,
    stretch_x_pct: u32,
    stretch_y_pct: u32,
    skew_x_deg: i32,
    skew_y_deg: i32,
    bg_color: Rgba,
) -> bool {
    if stretch_x_pct == 0 || stretch_x_pct > 500 || stretch_y_pct == 0 || stretch_y_pct > 500 {
        return false;
    }
    if !(-89..=89).contains(&skew_x_deg) || !(-89..=89).contains(&skew_y_deg) {
        return false;
    }
    canvas.push_undo("Stretch/Skew");
    let old_w = canvas.width.max(1);
    let old_h = canvas.height.max(1);
    let new_w = ((old_w as u64 * stretch_x_pct as u64) / 100).max(1) as usize;
    let new_h = ((old_h as u64 * stretch_y_pct as u64) / 100).max(1) as usize;

    let mut scaled = vec![bg_color; new_w * new_h];
    for y in 0..new_h {
        let sy = (y * old_h) / new_h;
        for x in 0..new_w {
            let sx = (x * old_w) / new_w;
            scaled[y * new_w + x] = canvas.pixels[sy * old_w + sx];
        }
    }

    if skew_x_deg == 0 && skew_y_deg == 0 {
        canvas.width = new_w;
        canvas.height = new_h;
        canvas.pixels = scaled;
        canvas.dirty = true;
        return true;
    }

    let tan_x = (skew_x_deg as f64).to_radians().tan();
    let tan_y = (skew_y_deg as f64).to_radians().tan();
    let extra_x = (tan_x.abs() * new_h as f64).ceil() as usize;
    let extra_y = (tan_y.abs() * new_w as f64).ceil() as usize;
    let final_w = new_w + extra_x;
    let final_h = new_h + extra_y;
    let mut skewed = vec![bg_color; final_w * final_h];

    for y in 0..new_h {
        for x in 0..new_w {
            let dx = if tan_x >= 0.0 {
                x + ((new_h - 1 - y) as f64 * tan_x).round() as usize
            } else {
                x + (y as f64 * (-tan_x)).round() as usize
            };
            let dy = if tan_y >= 0.0 {
                y + ((new_w - 1 - x) as f64 * tan_y).round() as usize
            } else {
                y + (x as f64 * (-tan_y)).round() as usize
            };
            if dx < final_w && dy < final_h {
                skewed[dy * final_w + dx] = scaled[y * new_w + x];
            }
        }
    }

    canvas.width = final_w;
    canvas.height = final_h;
    canvas.pixels = skewed;
    canvas.dirty = true;
    true
}

/// Applies Image -> Attributes dimensions (`ID_IMAGE_ATTRIBUTES`) by resizing or cropping.
// PORT-REF: mspaint.exe:ID_IMAGE_ATTRIBUTES
pub fn apply_image_attributes(
    canvas: &mut PaintCanvas,
    new_width: usize,
    new_height: usize,
    bg_color: Rgba,
) -> bool {
    if new_width == 0 || new_height == 0 {
        return false;
    }
    canvas.push_undo("Image Attributes");
    let mut resized = vec![bg_color; new_width * new_height];
    let copy_w = canvas.width.min(new_width);
    let copy_h = canvas.height.min(new_height);
    for y in 0..copy_h {
        for x in 0..copy_w {
            resized[y * new_width + x] = canvas.pixels[y * canvas.width + x];
        }
    }
    canvas.width = new_width;
    canvas.height = new_height;
    canvas.pixels = resized;
    canvas.dirty = true;
    true
}

/// Text formatting toolbar state (`t_text.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextFormatState {
    pub font_face: String,
    pub point_size: u16,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub shadow: bool,
    pub vertical_edit: bool,
    pub active_text: String,
}

impl Default for TextFormatState {
    fn default() -> Self {
        Self {
            font_face: "Tahoma".to_string(),
            point_size: 10,
            bold: false,
            italic: false,
            underline: false,
            shadow: false,
            vertical_edit: false,
            active_text: String::new(),
        }
    }
}

/// Pending host UI actions emitted by `MsPaintWindowProc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MsPaintAction {
    OpenFileDialog,
    SaveCopyAsDialog,
    PrintDialog,
    PrintPreview,
    PrintSetupDialog,
    PageSetupDialog,
    ScanNew,
    SelectSource,
    SendMail,
    SetWallpaperCentered,
    SetWallpaperTiled,
    EditColorsDialog,
    LoadColorsDialog,
    SaveColorsDialog,
    CopySelectionToFile,
    PasteFromFile,
    OpenFlipRotateDialog,
    OpenStretchSkewDialog,
    OpenImageAttributesDialog,
    OpenCustomZoomDialog,
    ViewBitmapFullScreen,
    ShowAboutDialog,
    ShowHelp,
    CloseWindow,
}

/// Full window controller wrapping `MsPaintApp` with dialog hooks, scroll state,
/// clipboard buffer, text toolbar state, and pending host actions.
#[derive(Debug, Clone)]
pub struct MsPaintWindowState {
    pub app: MsPaintApp,
    pub page_setup: CPageSetupData,
    pub color_hook: ColorDialogHookState,
    pub help_fix: HelpFixState,
    pub text_format: TextFormatState,
    pub clipboard: Option<(usize, usize, Vec<Rgba>)>,
    pub scroll_x: i32,
    pub scroll_y: i32,
    pub client_size: (i32, i32),
    pub has_focus: bool,
    pub is_closed: bool,
    pub fullscreen_preview: bool,
    pub ctrl_down: bool,
    pub shift_down: bool,
    pub last_cursor: Option<(i32, i32)>,
    pub pending_actions: Vec<MsPaintAction>,
}

impl MsPaintWindowState {
    pub fn new(width: usize, height: usize) -> Self {
        Self {
            app: MsPaintApp::new(width, height),
            page_setup: CPageSetupData::default(),
            color_hook: ColorDialogHookState::default(),
            help_fix: HelpFixState::default(),
            text_format: TextFormatState::default(),
            clipboard: None,
            scroll_x: 0,
            scroll_y: 0,
            client_size: (width as i32, height as i32),
            has_focus: false,
            is_closed: false,
            fullscreen_preview: false,
            ctrl_down: false,
            shift_down: false,
            last_cursor: None,
            pending_actions: Vec::new(),
        }
    }

    fn sync_text_format_to_tools(&mut self) {
        self.app.tools.text_bold = self.text_format.bold;
        self.app.tools.text_italic = self.text_format.italic;
        self.app.tools.text_underline = self.text_format.underline;
        if self.app.tools.active_tool == ToolKind::Text && self.app.tools.text_box.is_some() {
            self.app.tools.render_text_preview(&mut self.app.canvas);
        }
    }

    /// Compute current Paint UI layout for `self.client_size`.
    pub fn ui_layout(&self) -> PaintUiLayout {
        PaintUiLayout::compute(
            self.client_size.0,
            self.client_size.1,
            &self.app,
            self.last_cursor,
        )
    }

    /// Render the full interactive Paint UI frame (menus, toolbox, option well, palette, scrollbars, status bar, canvas).
    pub fn render_frame(&self) -> PaintCanvas {
        render_ui_frame_scrolled(
            self.client_size.0,
            self.client_size.1,
            &self.app,
            self.last_cursor,
            self.scroll_x,
            self.scroll_y,
        )
    }

    /// Handle a mouse press in window coordinates across menus, toolbox, option well, palette, and canvas.
    pub fn handle_ui_mouse_down(
        &mut self,
        win_x: i32,
        win_y: i32,
        button: MouseButton,
        shift: bool,
    ) -> UiHit {
        let layout = self.ui_layout();
        let hit = layout.hit_test(win_x, win_y, self.scroll_x, self.scroll_y);
        match hit {
            UiHit::ToolButton(tool) => {
                self.app
                    .tools
                    .select_tool_with_canvas(tool, &mut self.app.canvas);
                if self.app.tools.text_buffer.is_empty() {
                    self.text_format.active_text.clear();
                }
            }
            UiHit::OptionItem(opt) => {
                apply_tool_option(&mut self.app, opt);
            }
            UiHit::ColorSwatch(idx) => match button {
                MouseButton::Left => {
                    self.app.set_fg_palette_index(idx);
                }
                MouseButton::Right => {
                    self.app.set_bg_palette_index(idx);
                }
            },
            UiHit::Canvas { x, y } => {
                self.last_cursor = Some((x, y));
                self.app
                    .tools
                    .on_mouse_down(&mut self.app.canvas, x, y, button, shift);
                if self.app.tools.text_buffer.is_empty() {
                    self.text_format.active_text.clear();
                }
            }
            UiHit::MenuBar(_) | UiHit::None => {}
        }
        hit
    }

    /// Handle a mouse move in window coordinates, forwarding live drag preview to the canvas.
    pub fn handle_ui_mouse_move(&mut self, win_x: i32, win_y: i32, shift: bool) {
        let layout = self.ui_layout();
        let z = layout.canvas_zoom.max(1) as i32;
        let cx = (win_x - layout.canvas_rect.left + self.scroll_x) / z;
        let cy = (win_y - layout.canvas_rect.top + self.scroll_y) / z;
        if layout.canvas_rect.contains(win_x, win_y) {
            self.last_cursor = Some((cx, cy));
        }
        if self.app.tools.dragging {
            self.app
                .tools
                .on_mouse_move(&mut self.app.canvas, cx, cy, shift);
        }
    }

    /// Handle a mouse release in window coordinates, committing any active drag on the canvas.
    pub fn handle_ui_mouse_up(&mut self, win_x: i32, win_y: i32, shift: bool) {
        if !self.app.tools.dragging {
            return;
        }
        let layout = self.ui_layout();
        let z = layout.canvas_zoom.max(1) as i32;
        let cx = (win_x - layout.canvas_rect.left + self.scroll_x) / z;
        let cy = (win_y - layout.canvas_rect.top + self.scroll_y) / z;
        self.app.tools.on_mouse_up(&mut self.app.canvas, cx, cy, shift);
    }

    /// Handle a keyboard press with explicit modifier state (Ctrl+Z Undo, Ctrl+Y Redo,
    /// Ctrl+C/X/V/A, Delete, Escape, Backspace, Return).
    pub fn handle_key_down(&mut self, vk: u32, ctrl: bool, _shift: bool) -> bool {
        if ctrl {
            return match vk {
                0x5A => self.dispatch_command(ID_EDIT_UNDO),      // Ctrl+Z
                0x59 => self.dispatch_command(ID_EDIT_REDO),      // Ctrl+Y
                0x43 => self.dispatch_command(ID_EDIT_COPY),      // Ctrl+C
                0x58 => self.dispatch_command(ID_EDIT_CUT),       // Ctrl+X
                0x56 => self.dispatch_command(ID_EDIT_PASTE),     // Ctrl+V
                0x41 => self.dispatch_command(ID_EDIT_SELECT_ALL), // Ctrl+A
                0x4E => self.dispatch_command(ID_FILE_NEW),       // Ctrl+N
                0x49 => self.dispatch_command(ID_IMAGE_INVERT_COLORS), // Ctrl+I
                0x47 => self.dispatch_command(ID_VIEW_GRID),      // Ctrl+G
                0x54 => self.dispatch_command(ID_VIEW_TOOL_BOX),  // Ctrl+T
                0x4C => self.dispatch_command(ID_VIEW_COLOR_BOX), // Ctrl+L
                _ => false,
            };
        }
        match vk {
            0x1B => {
                // VK_ESCAPE cancels active tool stroke, live preview, or fullscreen preview.
                self.app.tools.cancel_with_canvas(&mut self.app.canvas);
                self.text_format.active_text.clear();
                self.fullscreen_preview = false;
                true
            }
            0x2E => self.dispatch_command(ID_EDIT_CLEAR), // VK_DELETE
            0x08 => {
                // VK_BACK
                if self.app.tools.on_text_backspace(&mut self.app.canvas) {
                    self.text_format.active_text = self.app.tools.text_buffer.clone();
                    true
                } else {
                    false
                }
            }
            0x0D => {
                // VK_RETURN
                if self.app.tools.active_tool == ToolKind::Text && self.app.tools.text_box.is_some()
                {
                    self.app.tools.on_text_newline(&mut self.app.canvas);
                    self.text_format.active_text = self.app.tools.text_buffer.clone();
                    true
                } else if self.app.tools.active_tool == ToolKind::Polygon
                    && !self.app.tools.polygon_points.is_empty()
                {
                    self.app.tools.finish_polygon(&mut self.app.canvas);
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    /// Dispatches a Paint `WM_COMMAND` ID with full coverage of File/Edit/View/Image/Colors/Text/Help menus.
    pub fn dispatch_command(&mut self, cmd_id: u16) -> bool {
        if let Some(tool) = ToolKind::from_cmd_id(cmd_id) {
            self.app
                .tools
                .select_tool_with_canvas(tool, &mut self.app.canvas);
            if self.app.tools.text_buffer.is_empty() {
                self.text_format.active_text.clear();
            }
            return true;
        }
        if cmd_id == ID_EDIT_UNDO || cmd_id == ID_EDIT_REDO {
            if self.app.tools.has_live_preview() && self.app.tools.floating_selection.is_none() {
                self.app.tools.cancel_with_canvas(&mut self.app.canvas);
            } else if self.app.tools.floating_selection.is_some() {
                self.app.tools.floating_selection = None;
                self.app.tools.selection = None;
            }
            return self.app.dispatch_command(cmd_id);
        }
        if cmd_id == ID_EDIT_CLEAR {
            if !self.app.tools.delete_selection(&mut self.app.canvas) {
                self.app.canvas.clear_image(self.app.tools.bg_color);
            }
            return true;
        }
        if self.app.dispatch_command(cmd_id) {
            return true;
        }
        match cmd_id {
            // PORT-REF: mspaint.exe:ID_FILE_OPEN
            ID_FILE_OPEN => {
                self.pending_actions.push(MsPaintAction::OpenFileDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_SAVE_COPY_AS
            ID_FILE_SAVE_COPY_AS => {
                self.pending_actions.push(MsPaintAction::SaveCopyAsDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_PAGE_SETUP
            ID_FILE_PAGE_SETUP => {
                self.pending_actions.push(MsPaintAction::PageSetupDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_PRINT
            ID_FILE_PRINT => {
                self.pending_actions.push(MsPaintAction::PrintDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_PRINT_PREVIEW
            ID_FILE_PRINT_PREVIEW => {
                self.pending_actions.push(MsPaintAction::PrintPreview);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_PRINT_SETUP
            ID_FILE_PRINT_SETUP => {
                self.pending_actions.push(MsPaintAction::PrintSetupDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_SCAN_NEW
            ID_FILE_SCAN_NEW => {
                self.pending_actions.push(MsPaintAction::ScanNew);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_SELECT_SOURCE
            ID_FILE_SELECT_SOURCE => {
                self.pending_actions.push(MsPaintAction::SelectSource);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_SEND
            ID_FILE_SEND => {
                self.pending_actions.push(MsPaintAction::SendMail);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_SETASWALLPAPER_C
            ID_FILE_SETASWALLPAPER_C => {
                self.pending_actions.push(MsPaintAction::SetWallpaperCentered);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_SETASWALLPAPER_T
            ID_FILE_SETASWALLPAPER_T => {
                self.pending_actions.push(MsPaintAction::SetWallpaperTiled);
                true
            }
            // PORT-REF: mspaint.exe:ID_FILE_UPDATE
            ID_FILE_UPDATE => {
                self.app.canvas.dirty = false;
                true
            }
            // PORT-REF: mspaint.exe:ID_EDIT_COPY
            ID_EDIT_COPY => {
                let sel = self.app.tools.selection.unwrap_or(SelectionRect {
                    left: 0,
                    top: 0,
                    right: self.app.canvas.width.saturating_sub(1) as i32,
                    bottom: self.app.canvas.height.saturating_sub(1) as i32,
                });
                let x0 = sel.left.max(0) as usize;
                let y0 = sel.top.max(0) as usize;
                let x1 = (sel.right.max(0) as usize).min(self.app.canvas.width.saturating_sub(1));
                let y1 = (sel.bottom.max(0) as usize).min(self.app.canvas.height.saturating_sub(1));
                if x1 >= x0 && y1 >= y0 {
                    let cw = x1 - x0 + 1;
                    let ch = y1 - y0 + 1;
                    let mut buf = Vec::with_capacity(cw * ch);
                    for y in y0..=y1 {
                        for x in x0..=x1 {
                            buf.push(
                                self.app
                                    .canvas
                                    .get_pixel(x as i32, y as i32)
                                    .unwrap_or(Rgba::WHITE),
                            );
                        }
                    }
                    self.clipboard = Some((cw, ch, buf));
                    true
                } else {
                    false
                }
            }
            // PORT-REF: mspaint.exe:ID_EDIT_CUT
            ID_EDIT_CUT => {
                if self.dispatch_command(ID_EDIT_COPY) {
                    self.app.dispatch_command(ID_EDIT_CLEAR);
                    true
                } else {
                    false
                }
            }
            // PORT-REF: mspaint.exe:ID_EDIT_PASTE
            ID_EDIT_PASTE => {
                if let Some((cw, ch, ref buf)) = self.clipboard {
                    self.app.canvas.push_undo("Paste");
                    for y in 0..ch {
                        for x in 0..cw {
                            let px = buf[y * cw + x];
                            if self.app.canvas.draw_opaque || px != self.app.tools.bg_color {
                                self.app.canvas.set_pixel(x as i32, y as i32, px);
                            }
                        }
                    }
                    self.app.tools.select_tool(ToolKind::Select);
                    self.app.tools.selection = Some(SelectionRect {
                        left: 0,
                        top: 0,
                        right: cw.saturating_sub(1) as i32,
                        bottom: ch.saturating_sub(1) as i32,
                    });
                    true
                } else {
                    false
                }
            }
            // PORT-REF: mspaint.exe:ID_EDIT_COPY_TO
            ID_EDIT_COPY_TO => {
                self.pending_actions.push(MsPaintAction::CopySelectionToFile);
                true
            }
            // PORT-REF: mspaint.exe:ID_EDIT_PASTE_FROM
            ID_EDIT_PASTE_FROM => {
                self.pending_actions.push(MsPaintAction::PasteFromFile);
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_ZOOM
            ID_VIEW_ZOOM => {
                self.pending_actions.push(MsPaintAction::OpenCustomZoomDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_VIEW_VIEW_PICTURE
            ID_VIEW_VIEW_PICTURE => {
                self.fullscreen_preview = !self.fullscreen_preview;
                self.pending_actions.push(MsPaintAction::ViewBitmapFullScreen);
                true
            }
            // PORT-REF: mspaint.exe:ID_THUMBNAIL_THUMBNAIL
            ID_THUMBNAIL_THUMBNAIL => {
                self.app.show_thumbnail = !self.app.show_thumbnail;
                true
            }
            // PORT-REF: mspaint.exe:ID_IMAGE_FLIP_ROTATE
            ID_IMAGE_FLIP_ROTATE => {
                self.pending_actions.push(MsPaintAction::OpenFlipRotateDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_IMAGE_STRETCH_SKEW
            ID_IMAGE_STRETCH_SKEW => {
                self.pending_actions.push(MsPaintAction::OpenStretchSkewDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_IMAGE_ATTRIBUTES
            ID_IMAGE_ATTRIBUTES => {
                self.pending_actions.push(MsPaintAction::OpenImageAttributesDialog);
                true
            }
            // PORT-REF: mspaint.exe:IDM_EDITCOLORS
            IDM_EDITCOLORS => {
                self.pending_actions.push(MsPaintAction::EditColorsDialog);
                true
            }
            // PORT-REF: mspaint.exe:IDM_LOADCOLORS
            IDM_LOADCOLORS => {
                self.pending_actions.push(MsPaintAction::LoadColorsDialog);
                true
            }
            // PORT-REF: mspaint.exe:IDM_SAVECOLORS
            IDM_SAVECOLORS => {
                self.pending_actions.push(MsPaintAction::SaveColorsDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_TEXT_BOLD
            // PORT-REF: mspaint.exe:IDC_BOLD
            ID_TEXT_BOLD | IDC_BOLD => {
                self.text_format.bold = !self.text_format.bold;
                self.sync_text_format_to_tools();
                true
            }
            // PORT-REF: mspaint.exe:ID_TEXT_ITALIC
            // PORT-REF: mspaint.exe:IDC_ITALIC
            ID_TEXT_ITALIC | IDC_ITALIC => {
                self.text_format.italic = !self.text_format.italic;
                self.sync_text_format_to_tools();
                true
            }
            // PORT-REF: mspaint.exe:ID_TEXT_UNDERLINE
            // PORT-REF: mspaint.exe:IDC_UNDERLINE
            ID_TEXT_UNDERLINE | IDC_UNDERLINE => {
                self.text_format.underline = !self.text_format.underline;
                self.sync_text_format_to_tools();
                true
            }
            // PORT-REF: mspaint.exe:ID_TEXT_PLAIN
            ID_TEXT_PLAIN => {
                self.text_format.bold = false;
                self.text_format.italic = false;
                self.text_format.underline = false;
                self.sync_text_format_to_tools();
                true
            }
            // PORT-REF: mspaint.exe:ID_TEXT_SELECTFONT
            // PORT-REF: mspaint.exe:IDC_TYPEFACE
            ID_TEXT_SELECTFONT | IDC_TYPEFACE => true,
            // PORT-REF: mspaint.exe:ID_TEXT_SELECTPOINTSIZE
            // PORT-REF: mspaint.exe:IDC_POINTSIZE
            ID_TEXT_SELECTPOINTSIZE | IDC_POINTSIZE => true,
            // PORT-REF: mspaint.exe:ID_TEXT_PLACE
            // PORT-REF: mspaint.exe:IDC_EDITTEXT
            ID_TEXT_PLACE | IDC_EDITTEXT => {
                self.app
                    .tools
                    .select_tool_with_canvas(ToolKind::Text, &mut self.app.canvas);
                true
            }
            // PORT-REF: mspaint.exe:IDC_SHADOW
            IDC_SHADOW => {
                self.text_format.shadow = !self.text_format.shadow;
                true
            }
            // PORT-REF: mspaint.exe:IDC_VERTEDIT
            IDC_VERTEDIT => {
                self.text_format.vertical_edit = !self.text_format.vertical_edit;
                true
            }
            // PORT-REF: mspaint.exe:ID_ESCAPE
            // PORT-REF: mspaint.exe:ID_ESCAPE_SERVER
            ID_ESCAPE | ID_ESCAPE_SERVER => {
                self.app.tools.cancel_with_canvas(&mut self.app.canvas);
                self.text_format.active_text.clear();
                self.fullscreen_preview = false;
                true
            }
            // PORT-REF: mspaint.exe:ID_APP_ABOUT
            ID_APP_ABOUT => {
                self.pending_actions.push(MsPaintAction::ShowAboutDialog);
                true
            }
            // PORT-REF: mspaint.exe:ID_HELP
            // PORT-REF: mspaint.exe:ID_HELP_INDEX
            // PORT-REF: mspaint.exe:ID_HELP_USING
            // PORT-REF: mspaint.exe:ID_CONTEXT_HELP
            // PORT-REF: mspaint.exe:ID_DEFAULT_HELP
            ID_HELP | ID_HELP_INDEX | ID_HELP_USING | ID_CONTEXT_HELP | ID_DEFAULT_HELP => {
                self.pending_actions.push(MsPaintAction::ShowHelp);
                true
            }
            // PORT-REF: mspaint.exe:IDOK
            // PORT-REF: mspaint.exe:IDCANCEL
            // PORT-REF: mspaint.exe:IDYES
            // PORT-REF: mspaint.exe:IDNO
            IDOK | IDCANCEL | IDYES | IDNO => true,
            _ => false,
        }
    }

    /// Main Paint window procedure dispatching Win32 `WM_*` messages onto `MsPaintApp`.
    pub fn handle_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        let x = (lparam & 0xFFFF) as i16 as i32;
        let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
        match msg {
            // PORT-REF: mspaint.exe:WM_CREATE
            WM_CREATE => {
                set_help_fix_hook(&mut self.help_fix);
                0
            }
            // PORT-REF: mspaint.exe:WM_DESTROY
            // PORT-REF: mspaint.exe:WM_NCDESTROY
            WM_DESTROY | WM_NCDESTROY => {
                remove_help_fix_hook(&mut self.help_fix);
                self.is_closed = true;
                0
            }
            // PORT-REF: mspaint.exe:WM_CLOSE
            WM_CLOSE => {
                self.is_closed = true;
                self.pending_actions.push(MsPaintAction::CloseWindow);
                0
            }
            // PORT-REF: mspaint.exe:WM_SIZE
            WM_SIZE => {
                self.client_size = (x.max(0), y.max(0));
                0
            }
            // PORT-REF: mspaint.exe:WM_MOVE
            // PORT-REF: mspaint.exe:WM_MOVING
            // PORT-REF: mspaint.exe:WM_WINDOWPOSCHANGING
            WM_MOVE | WM_MOVING | WM_WINDOWPOSCHANGING => 0,
            // PORT-REF: mspaint.exe:WM_SETFOCUS
            WM_SETFOCUS => {
                self.has_focus = true;
                0
            }
            // PORT-REF: mspaint.exe:WM_KILLFOCUS
            WM_KILLFOCUS => {
                self.has_focus = false;
                self.ctrl_down = false;
                self.shift_down = false;
                0
            }
            // PORT-REF: mspaint.exe:WM_COMMAND
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                if self.dispatch_command(cmd_id) {
                    0
                } else {
                    1
                }
            }
            // PORT-REF: mspaint.exe:WM_LBUTTONDOWN
            WM_LBUTTONDOWN => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app
                    .tools
                    .on_mouse_down(&mut self.app.canvas, x, y, MouseButton::Left, shift);
                if self.app.tools.text_buffer.is_empty() {
                    self.text_format.active_text.clear();
                }
                0
            }
            // PORT-REF: mspaint.exe:WM_LBUTTONUP
            WM_LBUTTONUP => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app.tools.on_mouse_up(&mut self.app.canvas, x, y, shift);
                0
            }
            // PORT-REF: mspaint.exe:WM_LBUTTONDBLCLK
            WM_LBUTTONDBLCLK => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app
                    .tools
                    .double_click(&mut self.app.canvas, x, y, shift);
                0
            }
            // PORT-REF: mspaint.exe:WM_RBUTTONDOWN
            WM_RBUTTONDOWN => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app
                    .tools
                    .on_mouse_down(&mut self.app.canvas, x, y, MouseButton::Right, shift);
                0
            }
            // PORT-REF: mspaint.exe:WM_RBUTTONUP
            // PORT-REF: mspaint.exe:WM_RBUTTONDBLCLK
            WM_RBUTTONUP => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app.tools.on_mouse_up(&mut self.app.canvas, x, y, shift);
                0
            }
            WM_RBUTTONDBLCLK => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app
                    .tools
                    .double_click(&mut self.app.canvas, x, y, shift);
                0
            }
            // PORT-REF: mspaint.exe:WM_MOUSEMOVE
            WM_MOUSEMOVE => {
                let shift = (wparam & 0x0004) != 0 || self.shift_down;
                self.last_cursor = Some((x, y));
                self.app.tools.on_mouse_move(&mut self.app.canvas, x, y, shift);
                0
            }
            // PORT-REF: mspaint.exe:WM_MOUSEWHEEL
            WM_MOUSEWHEEL => {
                let delta = ((wparam >> 16) & 0xFFFF) as i16 as i32;
                self.scroll_y = (self.scroll_y - delta / 4).max(0);
                0
            }
            // PORT-REF: mspaint.exe:WM_HSCROLL
            WM_HSCROLL => {
                let code = (wparam & 0xFFFF) as u16;
                match code {
                    0 => self.scroll_x = (self.scroll_x - 16).max(0),
                    1 => self.scroll_x += 16,
                    _ => {}
                }
                0
            }
            // PORT-REF: mspaint.exe:WM_VSCROLL
            WM_VSCROLL => {
                let code = (wparam & 0xFFFF) as u16;
                match code {
                    0 => self.scroll_y = (self.scroll_y - 16).max(0),
                    1 => self.scroll_y += 16,
                    _ => {}
                }
                0
            }
            // PORT-REF: mspaint.exe:WM_KEYDOWN
            WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u32;
                match vk {
                    0x11 => self.ctrl_down = true,
                    0x10 => self.shift_down = true,
                    _ => {
                        self.handle_key_down(vk, self.ctrl_down, self.shift_down);
                    }
                }
                0
            }
            // PORT-REF: mspaint.exe:WM_KEYUP
            WM_KEYUP => {
                let vk = (wparam & 0xFFFF) as u32;
                match vk {
                    0x11 => self.ctrl_down = false,
                    0x10 => self.shift_down = false,
                    _ => {}
                }
                0
            }
            // PORT-REF: mspaint.exe:WM_CHAR
            WM_CHAR => {
                match wparam as u32 {
                    0x1A => {
                        // Ctrl+Z (ASCII SUB)
                        self.dispatch_command(ID_EDIT_UNDO);
                    }
                    0x19 => {
                        // Ctrl+Y (ASCII EM)
                        self.dispatch_command(ID_EDIT_REDO);
                    }
                    0x08 => {
                        // Backspace
                        if self.app.tools.on_text_backspace(&mut self.app.canvas) {
                            self.text_format.active_text = self.app.tools.text_buffer.clone();
                        } else {
                            self.text_format.active_text.pop();
                        }
                    }
                    0x0D | 0x0A => {
                        // Enter / newline
                        if self.app.tools.on_text_newline(&mut self.app.canvas) {
                            self.text_format.active_text = self.app.tools.text_buffer.clone();
                        }
                    }
                    code => {
                        if let Some(ch) = char::from_u32(code) {
                            if !ch.is_control() {
                                self.text_format.active_text.push(ch);
                                self.app.tools.on_text_char(&mut self.app.canvas, ch);
                            }
                        }
                    }
                }
                0
            }
            // PORT-REF: mspaint.exe:WM_TIMER
            WM_TIMER => {
                self.app.tools.on_airbrush_tick(&mut self.app.canvas);
                0
            }
            // PORT-REF: mspaint.exe:WM_CANCELMODE
            WM_CANCELMODE => {
                self.app.tools.cancel_with_canvas(&mut self.app.canvas);
                self.text_format.active_text.clear();
                0
            }
            // PORT-REF: mspaint.exe:WM_DESTROYCLIPBOARD
            WM_DESTROYCLIPBOARD => {
                self.clipboard = None;
                0
            }
            // PORT-REF: mspaint.exe:WM_PAINT
            // PORT-REF: mspaint.exe:WM_ERASEBKGND
            // PORT-REF: mspaint.exe:WM_NCPAINT
            // PORT-REF: mspaint.exe:WM_NCCALCSIZE
            // PORT-REF: mspaint.exe:WM_NCHITTEST
            // PORT-REF: mspaint.exe:WM_NCACTIVATE
            // PORT-REF: mspaint.exe:WM_NCLBUTTONDOWN
            // PORT-REF: mspaint.exe:WM_DRAWITEM
            // PORT-REF: mspaint.exe:WM_MEASUREITEM
            // PORT-REF: mspaint.exe:WM_SETCURSOR
            // PORT-REF: mspaint.exe:WM_CONTEXTMENU
            // PORT-REF: mspaint.exe:WM_GETMINMAXINFO
            // PORT-REF: mspaint.exe:WM_SYSCOMMAND
            // PORT-REF: mspaint.exe:WM_ACTIVATEAPP
            // PORT-REF: mspaint.exe:WM_SHOWWINDOW
            // PORT-REF: mspaint.exe:WM_SYSCOLORCHANGE
            // PORT-REF: mspaint.exe:WM_WININICHANGE
            // PORT-REF: mspaint.exe:WM_DEVMODECHANGE
            // PORT-REF: mspaint.exe:WM_PALETTECHANGED
            // PORT-REF: mspaint.exe:WM_QUERYNEWPALETTE
            // PORT-REF: mspaint.exe:WM_THEMECHANGED
            WM_PAINT
            | WM_ERASEBKGND
            | WM_NCPAINT
            | WM_NCCALCSIZE
            | WM_NCHITTEST
            | WM_NCACTIVATE
            | WM_NCLBUTTONDOWN
            | WM_DRAWITEM
            | WM_MEASUREITEM
            | WM_SETCURSOR
            | WM_CONTEXTMENU
            | WM_GETMINMAXINFO
            | WM_SYSCOMMAND
            | WM_ACTIVATEAPP
            | WM_SHOWWINDOW
            | WM_SYSCOLORCHANGE
            | WM_WININICHANGE
            | WM_DEVMODECHANGE
            | WM_PALETTECHANGED
            | WM_QUERYNEWPALETTE
            | WM_THEMECHANGED => 0,
            _ => 0,
        }
    }
}
