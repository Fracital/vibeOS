//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/user32_wm_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) `user32.dll` window manager geometry,
//! non-client hit-testing, dialog unit conversion, and popup menu placement:
//! - Authentic NT 5.1 constants (`WM_*`, `ID_*`, `HT*`, `WS_*`, `WS_EX_*`,
//!   `SM_*`, `SC_*`, `WMSZ_*`, `IDC_*`, `TPM_*`, `MF_*`, `VK_*`)
//! - Exact `AdjustWindowRectEx` and `WM_NCCALCSIZE` non-client layout
//! - Exact `DefWindowProcW` hit-testing (`HTCAPTION`, `HTLEFT`..`HTBOTTOMRIGHT`
//!   with NT 5.1 corner grab zones, caption buttons, RTL mirroring, scrollbars,
//!   and sizebox) and non-client message dispatch
//! - Exact `MulDiv` (64-bit intermediate, round-half-away-from-zero, overflow
//!   guard), `GetDialogBaseUnits`, font-derived dialog base units, and
//!   `MapDialogRect`
//! - Exact `TrackPopupMenuEx` flip/clamp placement (`TPM_*` alignment,
//!   `TPM_LAYOUTRTL`, `TPMPARAMS` exclusion rect with `TPM_HORIZONTAL` vs
//!   `TPM_VERTICAL`, monitor clamping, cascading submenu placement, and popup
//!   menu tracking state machine)

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* Window messages (WM_*)                                                    */
/* ------------------------------------------------------------------------- */

pub const WM_NULL: u32 = 0x0000;
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_SETCURSOR: u32 = 0x0020;
pub const WM_MOUSEACTIVATE: u32 = 0x0021;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_WINDOWPOSCHANGING: u32 = 0x0046;
pub const WM_WINDOWPOSCHANGED: u32 = 0x0047;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_NCCREATE: u32 = 0x0081;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_NCCALCSIZE: u32 = 0x0083;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_NCPAINT: u32 = 0x0085;
pub const WM_NCACTIVATE: u32 = 0x0086;
pub const WM_NCMOUSEMOVE: u32 = 0x00A0;
pub const WM_NCLBUTTONDOWN: u32 = 0x00A1;
pub const WM_NCLBUTTONUP: u32 = 0x00A2;
pub const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
pub const WM_NCRBUTTONDOWN: u32 = 0x00A4;
pub const WM_NCRBUTTONUP: u32 = 0x00A5;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_MENUSELECT: u32 = 0x011F;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_ENTERMENULOOP: u32 = 0x0211;
pub const WM_EXITMENULOOP: u32 = 0x0212;
pub const WM_SIZING: u32 = 0x0214;
pub const WM_CAPTURECHANGED: u32 = 0x0215;
pub const WM_MOVING: u32 = 0x0216;
pub const WM_ENTERSIZEMOVE: u32 = 0x0231;
pub const WM_EXITSIZEMOVE: u32 = 0x0232;

/* ------------------------------------------------------------------------- */
/* Standard Win32 dialog IDs and internal window manager IDs (ID_*)          */
/* ------------------------------------------------------------------------- */

pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;
pub const ID_ABORT: u32 = 3;
pub const ID_RETRY: u32 = 4;
pub const ID_IGNORE: u32 = 5;
pub const ID_YES: u32 = 6;
pub const ID_NO: u32 = 7;
pub const ID_CLOSE: u32 = 8;
pub const ID_HELP: u32 = 9;

pub const ID_NC_NONE: u32 = 0;
pub const ID_NC_SYSMENU: u32 = 100;
pub const ID_NC_MINIMIZE: u32 = 101;
pub const ID_NC_MAXIMIZE: u32 = 102;
pub const ID_NC_CLOSE: u32 = 103;
pub const ID_NC_HELP: u32 = 104;
pub const ID_NC_MENUBAR: u32 = 105;
pub const ID_NC_HSCROLL: u32 = 106;
pub const ID_NC_VSCROLL: u32 = 107;
pub const ID_NC_SIZEBOX: u32 = 108;
pub const ID_MENU_POPUP_ROOT: u32 = 200;
pub const ID_MENU_SUBMENU_TIMER: u32 = 201;

/* ------------------------------------------------------------------------- */
/* Non-client hit-test codes (HT*)                                           */
/* ------------------------------------------------------------------------- */

pub const HTERROR: i32 = -2;
pub const HTTRANSPARENT: i32 = -1;
pub const HTNOWHERE: i32 = 0;
pub const HTCLIENT: i32 = 1;
pub const HTCAPTION: i32 = 2;
pub const HTSYSMENU: i32 = 3;
pub const HTGROWBOX: i32 = 4;
pub const HTSIZE: i32 = HTGROWBOX;
pub const HTMENU: i32 = 5;
pub const HTHSCROLL: i32 = 6;
pub const HTVSCROLL: i32 = 7;
pub const HTMINBUTTON: i32 = 8;
pub const HTREDUCE: i32 = HTMINBUTTON;
pub const HTMAXBUTTON: i32 = 9;
pub const HTZOOM: i32 = HTMAXBUTTON;
pub const HTLEFT: i32 = 10;
pub const HTRIGHT: i32 = 11;
pub const HTTOP: i32 = 12;
pub const HTTOPLEFT: i32 = 13;
pub const HTTOPRIGHT: i32 = 14;
pub const HTBOTTOM: i32 = 15;
pub const HTBOTTOMLEFT: i32 = 16;
pub const HTBOTTOMRIGHT: i32 = 17;
pub const HTBORDER: i32 = 18;
pub const HTOBJECT: i32 = 19;
pub const HTCLOSE: i32 = 20;
pub const HTHELP: i32 = 21;

/* ------------------------------------------------------------------------- */
/* Window styles (WS_*) and extended styles (WS_EX_*)                        */
/* ------------------------------------------------------------------------- */

pub const WS_OVERLAPPED: u32 = 0x0000_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_MINIMIZE: u32 = 0x2000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_MAXIMIZE: u32 = 0x0100_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_DLGFRAME: u32 = 0x0040_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_HSCROLL: u32 = 0x0010_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_SIZEBOX: u32 = WS_THICKFRAME;
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;

pub const WS_OVERLAPPEDWINDOW: u32 = WS_OVERLAPPED
    | WS_CAPTION
    | WS_SYSMENU
    | WS_THICKFRAME
    | WS_MINIMIZEBOX
    | WS_MAXIMIZEBOX;
pub const WS_POPUPWINDOW: u32 = WS_POPUP | WS_BORDER | WS_SYSMENU;

pub const WS_EX_DLGMODALFRAME: u32 = 0x0000_0001;
pub const WS_EX_NOPARENTNOTIFY: u32 = 0x0000_0004;
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
pub const WS_EX_CONTEXTHELP: u32 = 0x0000_0400;
pub const WS_EX_RIGHT: u32 = 0x0000_1000;
pub const WS_EX_RTLREADING: u32 = 0x0000_2000;
pub const WS_EX_LEFTSCROLLBAR: u32 = 0x0000_4000;
pub const WS_EX_CONTROLPARENT: u32 = 0x0001_0000;
pub const WS_EX_STATICEDGE: u32 = 0x0002_0000;
pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
pub const WS_EX_OVERLAPPEDWINDOW: u32 = WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE;
pub const WS_EX_PALETTEWINDOW: u32 = WS_EX_WINDOWEDGE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
pub const WS_EX_LAYOUTRTL: u32 = 0x0040_0000;

/* ------------------------------------------------------------------------- */
/* System metrics (SM_*)                                                     */
/* ------------------------------------------------------------------------- */

pub const SM_CXVSCROLL: u32 = 2;
pub const SM_CYHSCROLL: u32 = 3;
pub const SM_CYCAPTION: u32 = 4;
pub const SM_CXBORDER: u32 = 5;
pub const SM_CYBORDER: u32 = 6;
pub const SM_CXFIXEDFRAME: u32 = 7;
pub const SM_CYFIXEDFRAME: u32 = 8;
pub const SM_CYMENU: u32 = 15;
pub const SM_CXMIN: u32 = 28;
pub const SM_CYMIN: u32 = 29;
pub const SM_CXSIZE: u32 = 30;
pub const SM_CYSIZE: u32 = 31;
pub const SM_CXSIZEFRAME: u32 = 32;
pub const SM_CYSIZEFRAME: u32 = 33;
pub const SM_CXMINTRACK: u32 = 34;
pub const SM_CYMINTRACK: u32 = 35;
pub const SM_CXEDGE: u32 = 45;
pub const SM_CYEDGE: u32 = 46;
pub const SM_CXSMICON: u32 = 49;
pub const SM_CYSMICON: u32 = 50;
pub const SM_CYSMCAPTION: u32 = 51;
pub const SM_CXSMSIZE: u32 = 52;
pub const SM_CYSMSIZE: u32 = 53;
pub const SM_CXMAXTRACK: u32 = 59;
pub const SM_CYMAXTRACK: u32 = 60;

/* ------------------------------------------------------------------------- */
/* System commands (SC_*), sizing edges (WMSZ_*), and cursor IDs (IDC_*)     */
/* ------------------------------------------------------------------------- */

pub const SC_SIZE: u32 = 0xF000;
pub const SC_MOVE: u32 = 0xF010;
pub const SC_MINIMIZE: u32 = 0xF020;
pub const SC_MAXIMIZE: u32 = 0xF030;
pub const SC_CLOSE: u32 = 0xF060;
pub const SC_VSCROLL: u32 = 0xF070;
pub const SC_HSCROLL: u32 = 0xF080;
pub const SC_MOUSEMENU: u32 = 0xF090;
pub const SC_KEYMENU: u32 = 0xF100;
pub const SC_RESTORE: u32 = 0xF120;
pub const SC_CONTEXTHELP: u32 = 0xF180;

pub const WMSZ_LEFT: u32 = 1;
pub const WMSZ_RIGHT: u32 = 2;
pub const WMSZ_TOP: u32 = 3;
pub const WMSZ_TOPLEFT: u32 = 4;
pub const WMSZ_TOPRIGHT: u32 = 5;
pub const WMSZ_BOTTOM: u32 = 6;
pub const WMSZ_BOTTOMLEFT: u32 = 7;
pub const WMSZ_BOTTOMRIGHT: u32 = 8;

pub const IDC_ARROW: u32 = 32512;
pub const IDC_SIZENWSE: u32 = 32642;
pub const IDC_SIZENESW: u32 = 32643;
pub const IDC_SIZEWE: u32 = 32644;
pub const IDC_SIZENS: u32 = 32645;
pub const IDC_SIZEALL: u32 = 32646;

/* ------------------------------------------------------------------------- */
/* TrackPopupMenuEx flags (TPM_*), menu item flags (MF_*), virtual keys      */
/* ------------------------------------------------------------------------- */

pub const TPM_LEFTBUTTON: u32 = 0x0000;
pub const TPM_RECURSE: u32 = 0x0001;
pub const TPM_RIGHTBUTTON: u32 = 0x0002;
pub const TPM_LEFTALIGN: u32 = 0x0000;
pub const TPM_CENTERALIGN: u32 = 0x0004;
pub const TPM_RIGHTALIGN: u32 = 0x0008;
pub const TPM_TOPALIGN: u32 = 0x0000;
pub const TPM_VCENTERALIGN: u32 = 0x0010;
pub const TPM_BOTTOMALIGN: u32 = 0x0020;
pub const TPM_HORIZONTAL: u32 = 0x0000;
pub const TPM_VERTICAL: u32 = 0x0040;
pub const TPM_NONOTIFY: u32 = 0x0080;
pub const TPM_RETURNCMD: u32 = 0x0100;
pub const TPM_HORPOSANIMATION: u32 = 0x0400;
pub const TPM_HORNEGANIMATION: u32 = 0x0800;
pub const TPM_VERPOSANIMATION: u32 = 0x1000;
pub const TPM_VERNEGANIMATION: u32 = 0x2000;
pub const TPM_NOANIMATION: u32 = 0x4000;
pub const TPM_LAYOUTRTL: u32 = 0x8000;

pub const MF_ENABLED: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_DISABLED: u32 = 0x0002;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;

pub const USER32_MAX_MENU_ITEMS: usize = 64;
pub const USER32_MAX_MENU_DEPTH: usize = 8;
pub const USER32_SUBMENU_OVERLAP_X: i32 = 3;
pub const USER32_MENU_BORDER_Y: i32 = 3;

/* ------------------------------------------------------------------------- */
/* Core Win32 geometry and configuration structures                          */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct U32Metrics {
    pub cx_border: i32,
    pub cy_border: i32,
    pub cx_edge: i32,
    pub cy_edge: i32,
    pub cx_fixedframe: i32,
    pub cy_fixedframe: i32,
    pub cx_sizeframe: i32,
    pub cy_sizeframe: i32,
    pub cy_caption: i32,
    pub cy_smcaption: i32,
    pub cx_size: i32,
    pub cy_size: i32,
    pub cx_smsize: i32,
    pub cy_smsize: i32,
    pub cy_menu: i32,
    pub cx_vscroll: i32,
    pub cy_hscroll: i32,
    pub cx_min: i32,
    pub cy_min: i32,
    pub cx_mintrack: i32,
    pub cy_mintrack: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32WindowSpec {
    pub window_rect: U32Rect,
    pub style: u32,
    pub ex_style: u32,
    pub has_menu: bool,
    pub menu_lines: i32,
    pub has_hscroll: bool,
    pub has_vscroll: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32NonClientLayout {
    pub frame_x: i32,
    pub frame_y: i32,
    pub client_border_x: i32,
    pub client_border_y: i32,
    pub has_caption: bool,
    pub has_menu: bool,
    pub has_hscroll: bool,
    pub has_vscroll: bool,
    pub has_sizebox: bool,
    pub caption_rect: U32Rect,
    pub menu_rect: U32Rect,
    pub vscroll_rect: U32Rect,
    pub hscroll_rect: U32Rect,
    pub sizebox_rect: U32Rect,
    pub client_rect: U32Rect,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32MinMaxInfo {
    pub pt_reserved: U32Point,
    pub pt_max_size: U32Point,
    pub pt_max_position: U32Point,
    pub pt_min_track_size: U32Point,
    pub pt_max_track_size: U32Point,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32DefProcAction {
    pub sys_command: u32,
    pub cursor_id: u32,
    pub hit_test: i32,
    pub handled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32TpmParams {
    pub cb_size: u32,
    pub rc_exclude: U32Rect,
}

pub const U32_TPMPARAMS_SIZE: u32 = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32PopupPlacement {
    pub menu_rect: U32Rect,
    pub flipped_h: bool,
    pub flipped_v: bool,
    pub clamped_h: bool,
    pub clamped_v: bool,
    pub avoided_exclude: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct U32PopupMenuItem {
    pub cmd_id: u32,
    pub flags: u32,
    pub height: i32,
    pub submenu_index: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct U32PopupMenuLevel {
    pub items: [U32PopupMenuItem; USER32_MAX_MENU_ITEMS],
    pub item_count: u32,
    pub width: i32,
    pub selected_index: i32,
    pub screen_rect: U32Rect,
}

impl Default for U32PopupMenuLevel {
    fn default() -> Self {
        Self {
            items: [U32PopupMenuItem::default(); USER32_MAX_MENU_ITEMS],
            item_count: 0,
            width: 0,
            selected_index: -1,
            screen_rect: U32Rect::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct U32PopupMenuTracker {
    pub levels: [U32PopupMenuLevel; USER32_MAX_MENU_DEPTH],
    pub depth: u32,
    pub flags: u32,
    pub active: bool,
    pub dismissed: bool,
    pub result_cmd: u32,
}

impl Default for U32PopupMenuTracker {
    fn default() -> Self {
        Self {
            levels: [U32PopupMenuLevel::default(); USER32_MAX_MENU_DEPTH],
            depth: 0,
            flags: 0,
            active: false,
            dismissed: false,
            result_cmd: 0,
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Small integer and geometry helpers                                        */
/* ------------------------------------------------------------------------- */

fn u32_min_i32(a: i32, b: i32) -> i32 {
    if a < b { a } else { b }
}

fn u32_max_i32(a: i32, b: i32) -> i32 {
    if a > b { a } else { b }
}

fn u32_clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

fn u32_loword_i16(lparam: u32) -> i16 {
    (lparam & 0xFFFF) as u16 as i16
}

fn u32_hiword_i16(lparam: u32) -> i16 {
    ((lparam >> 16) & 0xFFFF) as u16 as i16
}

pub fn u32_make_lparam(x: i32, y: i32) -> u32 {
    ((x as i16 as u16) as u32) | (((y as i16 as u16) as u32) << 16)
}

pub fn u32_rect_is_empty(r: U32Rect) -> bool {
    r.left >= r.right || r.top >= r.bottom
}

pub fn u32_pt_in_rect(r: U32Rect, pt: U32Point) -> bool {
    pt.x >= r.left && pt.x < r.right && pt.y >= r.top && pt.y < r.bottom
}

pub fn u32_rects_intersect(a: U32Rect, b: U32Rect) -> bool {
    if u32_rect_is_empty(a) || u32_rect_is_empty(b) {
        return false;
    }
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

pub fn u32_rect_intersect(a: U32Rect, b: U32Rect) -> U32Rect {
    let left = u32_max_i32(a.left, b.left);
    let top = u32_max_i32(a.top, b.top);
    let right = u32_min_i32(a.right, b.right);
    let bottom = u32_min_i32(a.bottom, b.bottom);
    if left >= right || top >= bottom {
        U32Rect::default()
    } else {
        U32Rect {
            left,
            top,
            right,
            bottom,
        }
    }
}

pub fn u32_clamp_coord(v: i32, lo: i32, hi: i32) -> i32 {
    u32_clamp_i32(v, lo, hi)
}

/* ------------------------------------------------------------------------- */
/* Default NT 5.1 system metrics                                             */
/* ------------------------------------------------------------------------- */

pub fn u32_metrics_xp_classic() -> U32Metrics {
    U32Metrics {
        cx_border: 1,
        cy_border: 1,
        cx_edge: 2,
        cy_edge: 2,
        cx_fixedframe: 3,
        cy_fixedframe: 3,
        cx_sizeframe: 4,
        cy_sizeframe: 4,
        cy_caption: 19,
        cy_smcaption: 16,
        cx_size: 18,
        cy_size: 18,
        cx_smsize: 15,
        cy_smsize: 15,
        cy_menu: 19,
        cx_vscroll: 16,
        cy_hscroll: 16,
        cx_min: 112,
        cy_min: 27,
        cx_mintrack: 112,
        cy_mintrack: 27,
    }
}

pub fn u32_metrics_xp_luna() -> U32Metrics {
    let mut m = u32_metrics_xp_classic();
    m.cy_caption = 25;
    m.cy_smcaption = 18;
    m.cx_size = 25;
    m.cy_size = 25;
    m.cx_smsize = 17;
    m.cy_smsize = 17;
    m.cy_min = 34;
    m.cy_mintrack = 34;
    m
}

/* ------------------------------------------------------------------------- */
/* Border calculation, AdjustWindowRectEx, and WM_NCCALCSIZE                 */
/* ------------------------------------------------------------------------- */

pub fn u32_calc_window_borders(
    style: u32,
    ex_style: u32,
    metrics: &U32Metrics,
) -> (i32, i32, i32, i32) {
    let mut fx = 0;
    let mut fy = 0;
    let mut cx = 0;
    let mut cy = 0;

    if (style & WS_THICKFRAME) != 0 {
        fx = metrics.cx_sizeframe;
        fy = metrics.cy_sizeframe;
    } else if (style & WS_DLGFRAME) != 0 || (ex_style & WS_EX_DLGMODALFRAME) != 0 {
        fx = metrics.cx_fixedframe;
        fy = metrics.cy_fixedframe;
    } else if (ex_style & WS_EX_WINDOWEDGE) != 0 {
        fx = metrics.cx_edge;
        fy = metrics.cy_edge;
    } else if (style & WS_BORDER) != 0 {
        fx = metrics.cx_border;
        fy = metrics.cy_border;
    }

    if (ex_style & WS_EX_CLIENTEDGE) != 0 {
        cx += metrics.cx_edge;
        cy += metrics.cy_edge;
    }
    if (ex_style & WS_EX_STATICEDGE) != 0 {
        cx += metrics.cx_border;
        cy += metrics.cy_border;
    }

    (fx, fy, cx, cy)
}

pub fn u32_adjust_window_rect_ex(
    rect: &mut U32Rect,
    style: u32,
    has_menu: bool,
    ex_style: u32,
    metrics: &U32Metrics,
) -> bool {
    if has_menu {
        rect.top -= metrics.cy_menu;
    }

    if (style & WS_CAPTION) == WS_CAPTION {
        let cap_h = if (ex_style & WS_EX_TOOLWINDOW) != 0 {
            metrics.cy_smcaption
        } else {
            metrics.cy_caption
        };
        rect.top -= cap_h;
    }

    let (fx, fy, cx, cy) = u32_calc_window_borders(style, ex_style, metrics);
    rect.left -= fx + cx;
    rect.right += fx + cx;
    rect.top -= fy + cy;
    rect.bottom += fy + cy;
    true
}

pub fn u32_calc_non_client_layout(
    spec: &U32WindowSpec,
    metrics: &U32Metrics,
) -> U32NonClientLayout {
    let mut lay = U32NonClientLayout::default();

    let (fx, fy, cx, cy) = u32_calc_window_borders(spec.style, spec.ex_style, metrics);
    lay.frame_x = fx;
    lay.frame_y = fy;
    lay.client_border_x = cx;
    lay.client_border_y = cy;

    let wr = spec.window_rect;
    let inner_left = wr.left + lay.frame_x;
    let mut inner_right = wr.right - lay.frame_x;
    let mut inner_top = wr.top + lay.frame_y;
    let mut inner_bottom = wr.bottom - lay.frame_y;

    if inner_left > inner_right {
        inner_right = inner_left;
    }
    if inner_top > inner_bottom {
        inner_bottom = inner_top;
    }

    let is_minimized = (spec.style & WS_MINIMIZE) != 0;

    if (spec.style & WS_CAPTION) == WS_CAPTION {
        let cap_h = if (spec.ex_style & WS_EX_TOOLWINDOW) != 0 {
            metrics.cy_smcaption
        } else {
            metrics.cy_caption
        };
        lay.has_caption = true;
        lay.caption_rect = U32Rect {
            left: inner_left,
            right: inner_right,
            top: inner_top,
            bottom: u32_min_i32(inner_top + cap_h, inner_bottom),
        };
        inner_top = lay.caption_rect.bottom;
    }

    if spec.has_menu && (spec.style & WS_CHILD) == 0 && !is_minimized {
        let lines = if spec.menu_lines > 0 { spec.menu_lines } else { 1 };
        let menu_h = metrics.cy_menu * lines;
        lay.has_menu = true;
        lay.menu_rect = U32Rect {
            left: inner_left,
            right: inner_right,
            top: inner_top,
            bottom: u32_min_i32(inner_top + menu_h, inner_bottom),
        };
        inner_top = lay.menu_rect.bottom;
    }

    let mut c_left = inner_left + lay.client_border_x;
    let mut c_right = inner_right - lay.client_border_x;
    let c_top = inner_top + lay.client_border_y;
    let mut c_bottom = inner_bottom - lay.client_border_y;

    if c_left > c_right {
        c_right = c_left;
    }
    if c_top > c_bottom {
        c_bottom = c_top;
    }

    let want_vscroll = !is_minimized && (((spec.style & WS_VSCROLL) != 0) || spec.has_vscroll);
    let want_hscroll = !is_minimized && (((spec.style & WS_HSCROLL) != 0) || spec.has_hscroll);

    if want_vscroll && (c_right - c_left) >= metrics.cx_vscroll {
        lay.has_vscroll = true;
    }
    if want_hscroll && (c_bottom - c_top) >= metrics.cy_hscroll {
        lay.has_hscroll = true;
    }

    let mut left_vscroll = (spec.ex_style & WS_EX_LEFTSCROLLBAR) != 0;
    if (spec.ex_style & WS_EX_LAYOUTRTL) != 0 {
        left_vscroll = !left_vscroll;
    }

    let sb_bottom = if lay.has_hscroll {
        c_bottom - metrics.cy_hscroll
    } else {
        c_bottom
    };

    if lay.has_vscroll {
        if left_vscroll {
            lay.vscroll_rect = U32Rect {
                left: c_left,
                right: c_left + metrics.cx_vscroll,
                top: c_top,
                bottom: sb_bottom,
            };
            c_left += metrics.cx_vscroll;
        } else {
            lay.vscroll_rect = U32Rect {
                left: c_right - metrics.cx_vscroll,
                right: c_right,
                top: c_top,
                bottom: sb_bottom,
            };
            c_right -= metrics.cx_vscroll;
        }
    }

    if lay.has_hscroll {
        lay.hscroll_rect = U32Rect {
            left: c_left,
            right: c_right,
            top: c_bottom - metrics.cy_hscroll,
            bottom: c_bottom,
        };
        c_bottom -= metrics.cy_hscroll;
    }

    if lay.has_vscroll && lay.has_hscroll {
        lay.has_sizebox = true;
        lay.sizebox_rect = U32Rect {
            left: lay.vscroll_rect.left,
            right: lay.vscroll_rect.right,
            top: lay.hscroll_rect.top,
            bottom: lay.hscroll_rect.bottom,
        };
    }

    lay.client_rect = U32Rect {
        left: c_left,
        top: c_top,
        right: c_right,
        bottom: c_bottom,
    };
    lay
}

/* ------------------------------------------------------------------------- */
/* Exact DefWindowProcW hit-testing (WM_NCHITTEST)                           */
/* ------------------------------------------------------------------------- */

fn u32_hittest_caption(
    spec: &U32WindowSpec,
    metrics: &U32Metrics,
    cap: U32Rect,
    pt: U32Point,
) -> i32 {
    let is_tool = (spec.ex_style & WS_EX_TOOLWINDOW) != 0;
    let is_rtl = (spec.ex_style & WS_EX_LAYOUTRTL) != 0;
    let has_sysmenu = (spec.style & WS_SYSMENU) != 0;
    let has_minbox = (spec.style & WS_MINIMIZEBOX) != 0;
    let has_maxbox = (spec.style & WS_MAXIMIZEBOX) != 0;
    let has_help = (spec.ex_style & WS_EX_CONTEXTHELP) != 0;
    let btn_w = if is_tool {
        metrics.cx_smsize
    } else {
        metrics.cx_size
    };

    let rel_x = if is_rtl {
        cap.right - 1 - pt.x
    } else {
        pt.x - cap.left
    };
    let cap_w = cap.right - cap.left;
    if rel_x < 0 || rel_x >= cap_w {
        return HTCAPTION;
    }

    let mut left_edge = 0;
    let mut right_edge = cap_w;

    let has_sysicon = has_sysmenu && !is_tool && ((spec.ex_style & WS_EX_DLGMODALFRAME) == 0);
    if has_sysicon {
        if rel_x < left_edge + btn_w {
            return HTSYSMENU;
        }
        left_edge += btn_w;
    }

    if has_sysmenu {
        if right_edge - btn_w >= left_edge {
            if rel_x >= right_edge - btn_w && rel_x < right_edge {
                return HTCLOSE;
            }
            right_edge -= btn_w;
        }

        if !is_tool {
            if has_minbox || has_maxbox {
                if right_edge - btn_w >= left_edge {
                    if rel_x >= right_edge - btn_w && rel_x < right_edge {
                        return if has_maxbox { HTMAXBUTTON } else { HTCAPTION };
                    }
                    right_edge -= btn_w;
                }
                if right_edge - btn_w >= left_edge {
                    if rel_x >= right_edge - btn_w && rel_x < right_edge {
                        return if has_minbox { HTMINBUTTON } else { HTCAPTION };
                    }
                }
            } else if has_help && right_edge - btn_w >= left_edge {
                if rel_x >= right_edge - btn_w && rel_x < right_edge {
                    return HTHELP;
                }
            }
        }
    }

    HTCAPTION
}

pub fn u32_def_window_proc_nchittest(
    spec: &U32WindowSpec,
    metrics: &U32Metrics,
    pt: U32Point,
) -> i32 {
    let wr = spec.window_rect;
    if !u32_pt_in_rect(wr, pt) {
        return HTNOWHERE;
    }

    let lay = u32_calc_non_client_layout(spec, metrics);
    let is_minimized = (spec.style & WS_MINIMIZE) != 0;
    let is_maximized = (spec.style & WS_MAXIMIZE) != 0;

    if is_minimized {
        if lay.has_caption && u32_pt_in_rect(lay.caption_rect, pt) {
            return u32_hittest_caption(spec, metrics, lay.caption_rect, pt);
        }
        return HTCAPTION;
    }

    if u32_pt_in_rect(lay.client_rect, pt) {
        return HTCLIENT;
    }

    let bx = lay.frame_x;
    let by = lay.frame_y;
    let in_left = pt.x < wr.left + bx;
    let in_right = pt.x >= wr.right - bx;
    let in_top = pt.y < wr.top + by;
    let in_bottom = pt.y >= wr.bottom - by;

    if in_left || in_right || in_top || in_bottom {
        let resizable = ((spec.style & WS_THICKFRAME) != 0) && !is_maximized;
        if !resizable {
            return HTBORDER;
        }

        let is_tool = (spec.ex_style & WS_EX_TOOLWINDOW) != 0;
        let w = wr.right - wr.left;
        let h = wr.bottom - wr.top;
        let corner_x = u32_min_i32(
            u32_max_i32(
                bx,
                if is_tool {
                    metrics.cx_smsize
                } else {
                    metrics.cx_size
                },
            ),
            w / 2,
        );
        let corner_y = u32_min_i32(
            u32_max_i32(
                by,
                if is_tool {
                    metrics.cy_smsize
                } else {
                    metrics.cy_size
                },
            ),
            h / 2,
        );

        let near_left = pt.x < wr.left + corner_x;
        let near_right = pt.x >= wr.right - corner_x;
        let near_top = pt.y < wr.top + corner_y;
        let near_bottom = pt.y >= wr.bottom - corner_y;

        if in_top {
            if near_left {
                return HTTOPLEFT;
            }
            if near_right {
                return HTTOPRIGHT;
            }
            return HTTOP;
        }
        if in_bottom {
            if near_left {
                return HTBOTTOMLEFT;
            }
            if near_right {
                return HTBOTTOMRIGHT;
            }
            return HTBOTTOM;
        }
        if in_left {
            if near_top {
                return HTTOPLEFT;
            }
            if near_bottom {
                return HTBOTTOMLEFT;
            }
            return HTLEFT;
        }
        if near_top {
            return HTTOPRIGHT;
        }
        if near_bottom {
            return HTBOTTOMRIGHT;
        }
        return HTRIGHT;
    }

    if lay.has_caption && u32_pt_in_rect(lay.caption_rect, pt) {
        return u32_hittest_caption(spec, metrics, lay.caption_rect, pt);
    }

    if lay.has_menu && u32_pt_in_rect(lay.menu_rect, pt) {
        return HTMENU;
    }

    if lay.has_vscroll && u32_pt_in_rect(lay.vscroll_rect, pt) {
        return HTVSCROLL;
    }

    if lay.has_hscroll && u32_pt_in_rect(lay.hscroll_rect, pt) {
        return HTHSCROLL;
    }

    if lay.has_sizebox && u32_pt_in_rect(lay.sizebox_rect, pt) {
        if (spec.style & WS_THICKFRAME) != 0 && !is_maximized {
            return HTGROWBOX;
        }
        return HTNOWHERE;
    }

    HTBORDER
}

/* ------------------------------------------------------------------------- */
/* DefWindowProcW message dispatch helpers                                   */
/* ------------------------------------------------------------------------- */

pub fn u32_hittest_to_cursor(ht: i32) -> u32 {
    match ht {
        HTLEFT | HTRIGHT => IDC_SIZEWE,
        HTTOP | HTBOTTOM => IDC_SIZENS,
        HTTOPLEFT | HTBOTTOMRIGHT => IDC_SIZENWSE,
        HTTOPRIGHT | HTBOTTOMLEFT => IDC_SIZENESW,
        _ => IDC_ARROW,
    }
}

pub fn u32_hittest_to_syscommand(ht: i32, style: u32) -> u32 {
    match ht {
        HTCAPTION => SC_MOVE,
        HTSYSMENU => SC_MOUSEMENU,
        HTCLOSE => SC_CLOSE,
        HTMINBUTTON => {
            if (style & WS_MINIMIZE) != 0 {
                SC_RESTORE
            } else {
                SC_MINIMIZE
            }
        }
        HTMAXBUTTON => {
            if (style & WS_MAXIMIZE) != 0 {
                SC_RESTORE
            } else {
                SC_MAXIMIZE
            }
        }
        HTHELP => SC_CONTEXTHELP,
        HTHSCROLL => SC_HSCROLL,
        HTVSCROLL => SC_VSCROLL,
        HTLEFT => SC_SIZE + WMSZ_LEFT,
        HTRIGHT => SC_SIZE + WMSZ_RIGHT,
        HTTOP => SC_SIZE + WMSZ_TOP,
        HTTOPLEFT => SC_SIZE + WMSZ_TOPLEFT,
        HTTOPRIGHT => SC_SIZE + WMSZ_TOPRIGHT,
        HTBOTTOM => SC_SIZE + WMSZ_BOTTOM,
        HTBOTTOMLEFT => SC_SIZE + WMSZ_BOTTOMLEFT,
        HTBOTTOMRIGHT | HTGROWBOX => SC_SIZE + WMSZ_BOTTOMRIGHT,
        _ => 0,
    }
}

pub fn u32_def_get_minmax_info(
    spec: &U32WindowSpec,
    metrics: &U32Metrics,
    work_area: U32Rect,
) -> U32MinMaxInfo {
    let mut mmi = U32MinMaxInfo::default();
    let (fx, fy, _, _) = u32_calc_window_borders(spec.style, spec.ex_style, metrics);

    let work_w = work_area.right - work_area.left;
    let work_h = work_area.bottom - work_area.top;

    mmi.pt_max_position = U32Point { x: -fx, y: -fy };
    mmi.pt_max_size = U32Point {
        x: work_w + 2 * fx,
        y: work_h + 2 * fy,
    };

    if (spec.style & WS_THICKFRAME) != 0 {
        mmi.pt_min_track_size = U32Point {
            x: metrics.cx_mintrack,
            y: metrics.cy_mintrack,
        };
    } else {
        mmi.pt_min_track_size = U32Point {
            x: 2 * fx,
            y: 2 * fy,
        };
    }
    mmi.pt_max_track_size = U32Point {
        x: work_w + 2 * metrics.cx_sizeframe + 4,
        y: work_h + 2 * metrics.cy_sizeframe + 4,
    };
    mmi
}

pub fn u32_def_window_proc_dispatch(
    spec: &U32WindowSpec,
    metrics: &U32Metrics,
    msg: u32,
    wparam: u32,
    lparam: u32,
) -> U32DefProcAction {
    let mut act = U32DefProcAction::default();

    match msg {
        WM_NCHITTEST => {
            let pt = U32Point {
                x: i32::from(u32_loword_i16(lparam)),
                y: i32::from(u32_hiword_i16(lparam)),
            };
            act.hit_test = u32_def_window_proc_nchittest(spec, metrics, pt);
            act.handled = true;
        }
        WM_NCLBUTTONDOWN => {
            let ht = i32::from((wparam & 0xFFFF) as u16 as i16);
            act.hit_test = ht;
            act.sys_command = u32_hittest_to_syscommand(ht, spec.style);
            act.handled = act.sys_command != 0;
        }
        WM_NCLBUTTONDBLCLK => {
            let ht = i32::from((wparam & 0xFFFF) as u16 as i16);
            act.hit_test = ht;
            if ht == HTCAPTION && (spec.style & WS_MAXIMIZEBOX) != 0 {
                act.sys_command = if (spec.style & WS_MAXIMIZE) != 0 {
                    SC_RESTORE
                } else {
                    SC_MAXIMIZE
                };
                act.handled = true;
            } else if ht == HTSYSMENU && (spec.style & WS_SYSMENU) != 0 {
                act.sys_command = SC_CLOSE;
                act.handled = true;
            }
        }
        WM_SETCURSOR => {
            let ht = i32::from(u32_loword_i16(lparam));
            act.hit_test = ht;
            act.cursor_id = u32_hittest_to_cursor(ht);
            act.handled = true;
        }
        _ => {}
    }

    act
}

/* ------------------------------------------------------------------------- */
/* MulDiv, GetDialogBaseUnits, and MapDialogRect                             */
/* ------------------------------------------------------------------------- */

pub fn u32_mul_div(number: i32, numerator: i32, denominator: i32) -> i32 {
    if denominator == 0 {
        return -1;
    }

    let prod = i64::from(number) * i64::from(numerator);
    let den = i64::from(denominator);
    let negative = (prod < 0) != (den < 0);

    let uprod = prod.unsigned_abs();
    let uden = den.unsigned_abs();

    let half = uden >> 1;
    if uprod > u64::MAX - half {
        return -1;
    }
    let q = (uprod + half) / uden;

    if negative {
        if q > 0x8000_0000 {
            return -1;
        }
        if q == 0x8000_0000 {
            return i32::MIN;
        }
        return -(q as i32);
    }

    if q > 0x7FFF_FFFF {
        return -1;
    }
    q as i32
}

pub fn u32_get_dialog_base_units() -> u32 {
    (16u32 << 16) | 8u32
}

pub fn u32_calc_dialog_base_units_from_font(
    width_52_alpha_chars: i32,
    tm_height: i32,
) -> (i32, i32) {
    let bx = ((width_52_alpha_chars / 26) + 1) / 2;
    (bx, tm_height)
}

pub fn u32_map_dialog_rect(rect: &mut U32Rect, base_unit_x: i32, base_unit_y: i32) -> bool {
    if base_unit_x <= 0 || base_unit_y <= 0 {
        return false;
    }
    rect.left = u32_mul_div(rect.left, base_unit_x, 4);
    rect.right = u32_mul_div(rect.right, base_unit_x, 4);
    rect.top = u32_mul_div(rect.top, base_unit_y, 8);
    rect.bottom = u32_mul_div(rect.bottom, base_unit_y, 8);
    true
}

/* ------------------------------------------------------------------------- */
/* TrackPopupMenuEx flip / clamp placement and submenu cascade               */
/* ------------------------------------------------------------------------- */

pub fn u32_track_popup_menu_place(
    x: i32,
    y: i32,
    mut menu_w: i32,
    mut menu_h: i32,
    flags: u32,
    tpm_params: Option<&U32TpmParams>,
    monitor_rect: U32Rect,
) -> U32PopupPlacement {
    let mut res = U32PopupPlacement::default();

    if menu_w < 0 {
        menu_w = 0;
    }
    if menu_h < 0 {
        menu_h = 0;
    }

    let mut halign = flags & (TPM_CENTERALIGN | TPM_RIGHTALIGN);
    let valign = flags & (TPM_VCENTERALIGN | TPM_BOTTOMALIGN);

    if (flags & TPM_LAYOUTRTL) != 0 {
        if halign == TPM_LEFTALIGN {
            halign = TPM_RIGHTALIGN;
        } else if halign == TPM_RIGHTALIGN {
            halign = TPM_LEFTALIGN;
        }
    }

    let mut px = if halign == TPM_RIGHTALIGN {
        x - menu_w
    } else if halign == TPM_CENTERALIGN {
        x - (menu_w / 2)
    } else {
        x
    };

    let mut py = if valign == TPM_BOTTOMALIGN {
        y - menu_h
    } else if valign == TPM_VCENTERALIGN {
        y - (menu_h / 2)
    } else {
        y
    };

    let mut has_exclude = false;
    let mut excl = U32Rect {
        left: x,
        top: y,
        right: x,
        bottom: y,
    };

    if let Some(params) = tpm_params {
        if params.cb_size >= U32_TPMPARAMS_SIZE && !u32_rect_is_empty(params.rc_exclude) {
            let clipped = u32_rect_intersect(params.rc_exclude, monitor_rect);
            if !u32_rect_is_empty(clipped) {
                excl = clipped;
                has_exclude = true;
            }
        }
    }

    /* Step 1: Horizontal fit / flip / clamp against monitor bounds. */
    if px + menu_w > monitor_rect.right {
        let flipped = excl.left - menu_w;
        if halign != TPM_RIGHTALIGN && flipped >= monitor_rect.left {
            px = flipped;
            res.flipped_h = true;
        } else {
            px = monitor_rect.right - menu_w;
            if px < monitor_rect.left {
                px = monitor_rect.left;
            }
            res.clamped_h = true;
        }
    } else if px < monitor_rect.left {
        let flipped = excl.right;
        if halign != TPM_LEFTALIGN && flipped + menu_w <= monitor_rect.right {
            px = flipped;
            res.flipped_h = true;
        } else {
            px = monitor_rect.left;
            res.clamped_h = true;
        }
    }

    /* Step 2: Vertical fit / flip / clamp against monitor bounds. */
    if py + menu_h > monitor_rect.bottom {
        let flipped = excl.top - menu_h;
        if valign != TPM_BOTTOMALIGN && flipped >= monitor_rect.top {
            py = flipped;
            res.flipped_v = true;
        } else {
            py = monitor_rect.bottom - menu_h;
            if py < monitor_rect.top {
                py = monitor_rect.top;
            }
            res.clamped_v = true;
        }
    } else if py < monitor_rect.top {
        let flipped = excl.bottom;
        if valign != TPM_TOPALIGN && flipped + menu_h <= monitor_rect.bottom {
            py = flipped;
            res.flipped_v = true;
        } else {
            py = monitor_rect.top;
            res.clamped_v = true;
        }
    }

    /* Step 3: Resolve remaining overlap with TPMPARAMS exclusion rect. */
    if has_exclude {
        let cand = U32Rect {
            left: px,
            top: py,
            right: px + menu_w,
            bottom: py + menu_h,
        };

        if u32_rects_intersect(cand, excl) {
            let prefer_vertical = (flags & TPM_VERTICAL) != 0;
            let mut moved = false;

            if prefer_vertical {
                if excl.bottom + menu_h <= monitor_rect.bottom {
                    py = excl.bottom;
                    moved = true;
                } else if excl.top - menu_h >= monitor_rect.top {
                    py = excl.top - menu_h;
                    res.flipped_v = true;
                    moved = true;
                } else if excl.right + menu_w <= monitor_rect.right {
                    px = excl.right;
                    moved = true;
                } else if excl.left - menu_w >= monitor_rect.left {
                    px = excl.left - menu_w;
                    res.flipped_h = true;
                    moved = true;
                }
            } else if excl.right + menu_w <= monitor_rect.right {
                px = excl.right;
                moved = true;
            } else if excl.left - menu_w >= monitor_rect.left {
                px = excl.left - menu_w;
                res.flipped_h = true;
                moved = true;
            } else if excl.bottom + menu_h <= monitor_rect.bottom {
                py = excl.bottom;
                moved = true;
            } else if excl.top - menu_h >= monitor_rect.top {
                py = excl.top - menu_h;
                res.flipped_v = true;
                moved = true;
            }
            res.avoided_exclude = moved;
        }
    }

    /* Step 4: Final safety clamp inside monitor bounds. */
    if px + menu_w > monitor_rect.right {
        px = monitor_rect.right - menu_w;
        res.clamped_h = true;
    }
    if px < monitor_rect.left {
        px = monitor_rect.left;
        res.clamped_h = true;
    }
    if py + menu_h > monitor_rect.bottom {
        py = monitor_rect.bottom - menu_h;
        res.clamped_v = true;
    }
    if py < monitor_rect.top {
        py = monitor_rect.top;
        res.clamped_v = true;
    }

    res.menu_rect = U32Rect {
        left: px,
        top: py,
        right: px + menu_w,
        bottom: py + menu_h,
    };
    res
}

pub fn u32_track_submenu_place(
    parent_menu_rect: U32Rect,
    parent_item_rect: U32Rect,
    mut sub_w: i32,
    mut sub_h: i32,
    rtl: bool,
    monitor_rect: U32Rect,
) -> U32PopupPlacement {
    let mut res = U32PopupPlacement::default();

    if sub_w < 0 {
        sub_w = 0;
    }
    if sub_h < 0 {
        sub_h = 0;
    }

    let mut px;
    if !rtl {
        px = parent_menu_rect.right - USER32_SUBMENU_OVERLAP_X;
        if px + sub_w > monitor_rect.right {
            let flipped = parent_menu_rect.left - sub_w + USER32_SUBMENU_OVERLAP_X;
            if flipped >= monitor_rect.left {
                px = flipped;
                res.flipped_h = true;
            } else {
                px = monitor_rect.right - sub_w;
                if px < monitor_rect.left {
                    px = monitor_rect.left;
                }
                res.clamped_h = true;
            }
        }
    } else {
        px = parent_menu_rect.left - sub_w + USER32_SUBMENU_OVERLAP_X;
        if px < monitor_rect.left {
            let flipped = parent_menu_rect.right - USER32_SUBMENU_OVERLAP_X;
            if flipped + sub_w <= monitor_rect.right {
                px = flipped;
                res.flipped_h = true;
            } else {
                px = monitor_rect.left;
                res.clamped_h = true;
            }
        }
    }

    let mut py = parent_item_rect.top - USER32_MENU_BORDER_Y;
    if py + sub_h > monitor_rect.bottom {
        let flipped = parent_item_rect.bottom + USER32_MENU_BORDER_Y - sub_h;
        if flipped >= monitor_rect.top {
            py = flipped;
            res.flipped_v = true;
        } else {
            py = monitor_rect.bottom - sub_h;
            if py < monitor_rect.top {
                py = monitor_rect.top;
            }
            res.clamped_v = true;
        }
    }
    if py < monitor_rect.top {
        py = monitor_rect.top;
        res.clamped_v = true;
    }

    res.menu_rect = U32Rect {
        left: px,
        top: py,
        right: px + sub_w,
        bottom: py + sub_h,
    };
    res
}

/* ------------------------------------------------------------------------- */
/* Popup menu tracking state machine                                         */
/* ------------------------------------------------------------------------- */

fn u32_menu_item_selectable(item: &U32PopupMenuItem) -> bool {
    (item.flags & (MF_SEPARATOR | MF_GRAYED | MF_DISABLED)) == 0
}

pub fn u32_popup_tracker_init(t: &mut U32PopupMenuTracker, flags: u32) {
    *t = U32PopupMenuTracker::default();
    t.flags = flags;
}

pub fn u32_popup_tracker_push_level(
    t: &mut U32PopupMenuTracker,
    level: &U32PopupMenuLevel,
) -> bool {
    if (t.depth as usize) >= USER32_MAX_MENU_DEPTH {
        return false;
    }
    let idx = t.depth as usize;
    t.levels[idx] = *level;
    t.levels[idx].selected_index = -1;
    t.depth += 1;
    t.active = true;
    t.dismissed = false;
    true
}

pub fn u32_popup_level_hittest(lvl: &U32PopupMenuLevel, pt: U32Point) -> i32 {
    if !u32_pt_in_rect(lvl.screen_rect, pt) {
        return -1;
    }
    let mut y = lvl.screen_rect.top + USER32_MENU_BORDER_Y;
    let count = (lvl.item_count as usize).min(USER32_MAX_MENU_ITEMS);
    for i in 0..count {
        let next_y = y + lvl.items[i].height;
        if pt.y >= y && pt.y < next_y {
            return i as i32;
        }
        y = next_y;
    }
    -1
}

fn u32_popup_step_selection(lvl: &mut U32PopupMenuLevel, delta: i32) {
    if lvl.item_count == 0 {
        lvl.selected_index = -1;
        return;
    }
    let n = lvl.item_count as i32;
    let mut start = lvl.selected_index;
    if start < 0 || start >= n {
        start = if delta > 0 { -1 } else { n };
    }
    for _ in 0..n {
        start += delta;
        if start < 0 {
            start = n - 1;
        } else if start >= n {
            start = 0;
        }
        if u32_menu_item_selectable(&lvl.items[start as usize]) {
            lvl.selected_index = start;
            return;
        }
    }
}

pub fn u32_popup_tracker_on_key(t: &mut U32PopupMenuTracker, vk: u32) -> bool {
    if !t.active || t.depth == 0 {
        return false;
    }
    let top_idx = (t.depth - 1) as usize;

    if vk == VK_ESCAPE {
        if t.depth > 1 {
            t.depth -= 1;
        } else {
            t.active = false;
            t.dismissed = true;
            t.result_cmd = 0;
        }
        return true;
    }
    if vk == VK_LEFT && t.depth > 1 {
        t.depth -= 1;
        return true;
    }
    if vk == VK_DOWN {
        u32_popup_step_selection(&mut t.levels[top_idx], 1);
        return true;
    }
    if vk == VK_UP {
        u32_popup_step_selection(&mut t.levels[top_idx], -1);
        return true;
    }
    if vk == VK_RETURN {
        let sel = t.levels[top_idx].selected_index;
        if sel >= 0 && (sel as u32) < t.levels[top_idx].item_count {
            let item = t.levels[top_idx].items[sel as usize];
            if u32_menu_item_selectable(&item) && (item.flags & MF_POPUP) == 0 {
                t.result_cmd = if (t.flags & TPM_RETURNCMD) != 0 {
                    item.cmd_id
                } else {
                    1
                };
                t.active = false;
                t.dismissed = true;
                return true;
            }
        }
    }
    false
}

pub fn u32_popup_tracker_on_mouse_up(
    t: &mut U32PopupMenuTracker,
    msg: u32,
    pt: U32Point,
) -> bool {
    if !t.active || t.depth == 0 {
        return false;
    }

    let accept_right = (t.flags & TPM_RIGHTBUTTON) != 0;
    if msg == WM_RBUTTONUP && !accept_right {
        return false;
    }
    if msg != WM_LBUTTONUP && msg != WM_RBUTTONUP {
        return false;
    }

    for d in (1..=t.depth).rev() {
        let lvl = &t.levels[(d - 1) as usize];
        let idx = u32_popup_level_hittest(lvl, pt);
        if idx >= 0 {
            let item = lvl.items[idx as usize];
            if u32_menu_item_selectable(&item) && (item.flags & MF_POPUP) == 0 {
                t.result_cmd = if (t.flags & TPM_RETURNCMD) != 0 {
                    item.cmd_id
                } else {
                    1
                };
                t.active = false;
                t.dismissed = true;
                return true;
            }
            return false;
        }
    }

    t.active = false;
    t.dismissed = true;
    t.result_cmd = 0;
    true
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn pt(x: i32, y: i32) -> U32Point {
        U32Point { x, y }
    }

    fn rc(left: i32, top: i32, right: i32, bottom: i32) -> U32Rect {
        U32Rect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn adjust_window_rect_overlapped_classic_and_luna() {
        let classic = u32_metrics_xp_classic();
        let mut r = rc(0, 0, 640, 480);
        assert!(u32_adjust_window_rect_ex(
            &mut r,
            WS_OVERLAPPEDWINDOW,
            false,
            0,
            &classic
        ));
        assert_eq!(r, rc(-4, -23, 644, 484));

        // With single-line menu bar
        let mut rm = rc(0, 0, 640, 480);
        assert!(u32_adjust_window_rect_ex(
            &mut rm,
            WS_OVERLAPPEDWINDOW,
            true,
            0,
            &classic
        ));
        assert_eq!(rm, rc(-4, -42, 644, 484));

        // Round-trip through WM_NCCALCSIZE layout yields exact client rect
        let spec = U32WindowSpec {
            window_rect: rm,
            style: WS_OVERLAPPEDWINDOW,
            ex_style: 0,
            has_menu: true,
            menu_lines: 1,
            has_hscroll: false,
            has_vscroll: false,
        };
        let lay = u32_calc_non_client_layout(&spec, &classic);
        assert_eq!(lay.client_rect, rc(0, 0, 640, 480));

        // Luna metrics have 25px caption
        let luna = u32_metrics_xp_luna();
        let mut rl = rc(100, 100, 500, 400);
        assert!(u32_adjust_window_rect_ex(
            &mut rl,
            WS_OVERLAPPEDWINDOW,
            false,
            0,
            &luna
        ));
        assert_eq!(rl, rc(96, 71, 504, 404));
    }

    #[test]
    fn adjust_window_rect_borders_tool_and_client_edges() {
        let m = u32_metrics_xp_classic();

        // Fixed dialog frame (WS_CAPTION without WS_THICKFRAME)
        let mut dlg = rc(0, 0, 200, 100);
        u32_adjust_window_rect_ex(&mut dlg, WS_CAPTION | WS_SYSMENU, false, 0, &m);
        assert_eq!(dlg, rc(-3, -22, 203, 103));

        // Tool window with client edge + static edge
        let mut tool = rc(0, 0, 200, 100);
        u32_adjust_window_rect_ex(
            &mut tool,
            WS_CAPTION | WS_THICKFRAME,
            false,
            WS_EX_TOOLWINDOW | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE,
            &m,
        );
        // frame=4, client_edge=2, static_edge=1 => total border 7; smcaption=16
        assert_eq!(tool, rc(-7, -23, 207, 107));

        // Pure WS_BORDER
        let mut border = rc(10, 20, 110, 120);
        u32_adjust_window_rect_ex(&mut border, WS_POPUP | WS_BORDER, false, 0, &m);
        assert_eq!(border, rc(9, 19, 111, 121));

        // WS_VSCROLL / WS_HSCROLL do not affect AdjustWindowRectEx
        let mut sb = rc(0, 0, 100, 100);
        u32_adjust_window_rect_ex(&mut sb, WS_POPUP | WS_VSCROLL | WS_HSCROLL, false, 0, &m);
        assert_eq!(sb, rc(0, 0, 100, 100));
    }

    #[test]
    fn nchittest_all_sizing_edges_and_corners() {
        let m = u32_metrics_xp_classic();
        let spec = U32WindowSpec {
            window_rect: rc(100, 100, 500, 400),
            style: WS_OVERLAPPEDWINDOW,
            ex_style: 0,
            has_menu: false,
            menu_lines: 0,
            has_hscroll: false,
            has_vscroll: false,
        };

        // Outside
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(99, 200)), HTNOWHERE);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(500, 200)), HTNOWHERE);

        // Top border: corner zone is 18px (SM_CXSIZE) from left/right
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(100, 100)), HTTOPLEFT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(117, 102)), HTTOPLEFT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(118, 102)), HTTOP);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(300, 101)), HTTOP);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(481, 102)), HTTOP);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(482, 102)), HTTOPRIGHT);

        // Bottom border
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(110, 398)), HTBOTTOMLEFT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(300, 398)), HTBOTTOM);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(490, 398)), HTBOTTOMRIGHT);

        // Left border
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(102, 115)), HTTOPLEFT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(102, 250)), HTLEFT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(102, 390)), HTBOTTOMLEFT);

        // Right border
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(498, 115)), HTTOPRIGHT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(498, 250)), HTRIGHT);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(498, 390)), HTBOTTOMRIGHT);

        // Client area
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(200, 200)), HTCLIENT);
    }

    #[test]
    fn nchittest_caption_buttons_ltr_and_rtl_and_help() {
        let m = u32_metrics_xp_classic();
        // Window [0..400, 0..300], frame=4 => caption x in [4..396), y in [4..23), btn_w=18
        let spec = U32WindowSpec {
            window_rect: rc(0, 0, 400, 300),
            style: WS_OVERLAPPEDWINDOW,
            ex_style: 0,
            has_menu: true,
            menu_lines: 1,
            has_hscroll: true,
            has_vscroll: true,
        };

        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(10, 12)), HTSYSMENU);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(100, 12)), HTCAPTION);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(390, 12)), HTCLOSE);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(370, 12)), HTMAXBUTTON);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(350, 12)), HTMINBUTTON);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(330, 12)), HTCAPTION);

        // Menu bar y in [23..42)
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(50, 30)), HTMENU);

        // Scrollbars and sizebox
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(388, 150)), HTVSCROLL);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(200, 288)), HTHSCROLL);
        assert_eq!(u32_def_window_proc_nchittest(&spec, &m, pt(388, 288)), HTGROWBOX);

        // RTL mirrors caption buttons and moves vertical scrollbar to left
        let mut rtl = spec;
        rtl.ex_style = WS_EX_LAYOUTRTL;
        assert_eq!(u32_def_window_proc_nchittest(&rtl, &m, pt(390, 12)), HTSYSMENU);
        assert_eq!(u32_def_window_proc_nchittest(&rtl, &m, pt(10, 12)), HTCLOSE);
        assert_eq!(u32_def_window_proc_nchittest(&rtl, &m, pt(30, 12)), HTMAXBUTTON);
        assert_eq!(u32_def_window_proc_nchittest(&rtl, &m, pt(50, 12)), HTMINBUTTON);
        assert_eq!(u32_def_window_proc_nchittest(&rtl, &m, pt(10, 150)), HTVSCROLL);

        // Context help dialog (WS_EX_CONTEXTHELP, no min/max boxes, modal frame omits sysicon)
        let help_dlg = U32WindowSpec {
            window_rect: rc(0, 0, 300, 200),
            style: WS_CAPTION | WS_SYSMENU,
            ex_style: WS_EX_DLGMODALFRAME | WS_EX_CONTEXTHELP,
            has_menu: false,
            menu_lines: 0,
            has_hscroll: false,
            has_vscroll: false,
        };
        // No sysmenu icon on modal dialog
        assert_eq!(u32_def_window_proc_nchittest(&help_dlg, &m, pt(10, 12)), HTCAPTION);
        // Close at [279..297), Help at [261..279)
        assert_eq!(u32_def_window_proc_nchittest(&help_dlg, &m, pt(290, 12)), HTCLOSE);
        assert_eq!(u32_def_window_proc_nchittest(&help_dlg, &m, pt(270, 12)), HTHELP);
        // Fixed frame border returns HTBORDER, not sizing hit codes
        assert_eq!(u32_def_window_proc_nchittest(&help_dlg, &m, pt(1, 100)), HTBORDER);
    }

    #[test]
    fn nchittest_maximized_and_minimized_and_dispatch() {
        let m = u32_metrics_xp_classic();
        let max_spec = U32WindowSpec {
            window_rect: rc(-4, -4, 1028, 742),
            style: WS_OVERLAPPEDWINDOW | WS_MAXIMIZE,
            ex_style: 0,
            has_menu: false,
            menu_lines: 0,
            has_hscroll: false,
            has_vscroll: false,
        };
        // Maximized window border cannot be dragged to resize
        assert_eq!(u32_def_window_proc_nchittest(&max_spec, &m, pt(-2, 200)), HTBORDER);

        // Double-click caption on maximized window yields SC_RESTORE
        let act = u32_def_window_proc_dispatch(&max_spec, &m, WM_NCLBUTTONDBLCLK, HTCAPTION as u32, 0);
        assert!(act.handled);
        assert_eq!(act.sys_command, SC_RESTORE);

        // WM_NCHITTEST dispatch unpacks signed negative coords from lparam
        let lp = u32_make_lparam(-2, 200);
        let ht_act = u32_def_window_proc_dispatch(&max_spec, &m, WM_NCHITTEST, 0, lp);
        assert!(ht_act.handled);
        assert_eq!(ht_act.hit_test, HTBORDER);

        // WM_SETCURSOR maps sizing edges to resize cursors
        let cur = u32_def_window_proc_dispatch(&max_spec, &m, WM_SETCURSOR, 0, HTTOPLEFT as u32);
        assert_eq!(cur.cursor_id, IDC_SIZENWSE);

        // Minimized window returns HTCAPTION in body
        let min_spec = U32WindowSpec {
            window_rect: rc(0, 700, 160, 727),
            style: WS_OVERLAPPEDWINDOW | WS_MINIMIZE,
            ex_style: 0,
            has_menu: false,
            menu_lines: 0,
            has_hscroll: false,
            has_vscroll: false,
        };
        assert_eq!(u32_def_window_proc_nchittest(&min_spec, &m, pt(50, 710)), HTCAPTION);

        // WM_GETMINMAXINFO
        let mmi = u32_def_get_minmax_info(&max_spec, &m, rc(0, 0, 1024, 738));
        assert_eq!(mmi.pt_max_position, pt(-4, -4));
        assert_eq!(mmi.pt_max_size, pt(1032, 746));
        assert_eq!(mmi.pt_min_track_size, pt(112, 27));
    }

    #[test]
    fn mul_div_and_map_dialog_rect_exact() {
        // Round half away from zero
        assert_eq!(u32_mul_div(1, 3, 2), 2);
        assert_eq!(u32_mul_div(-1, 3, 2), -2);
        assert_eq!(u32_mul_div(5, 6, 4), 8);
        assert_eq!(u32_mul_div(-5, 6, 4), -8);
        assert_eq!(u32_mul_div(100, 1, 0), -1);
        assert_eq!(u32_mul_div(i32::MAX, 2, 1), -1);
        assert_eq!(u32_mul_div(i32::MIN, 1, 1), i32::MIN);

        assert_eq!(u32_get_dialog_base_units(), (16 << 16) | 8);

        // MS Shell Dlg (8pt Tahoma: 52-char width ~312 => (12 + 1)/2 = 6, height = 13)
        let (bx, by) = u32_calc_dialog_base_units_from_font(312, 13);
        assert_eq!((bx, by), (6, 13));

        let mut dlu = rc(7, 7, 200, 100);
        assert!(u32_map_dialog_rect(&mut dlu, bx, by));
        // left = MulDiv(7, 6, 4) = 11, top = MulDiv(7, 13, 8) = 11
        // right = MulDiv(200, 6, 4) = 300, bottom = MulDiv(100, 13, 8) = 163
        assert_eq!(dlu, rc(11, 11, 300, 163));

        // Invalid base units fail
        assert!(!u32_map_dialog_rect(&mut dlu, 0, 13));
    }

    #[test]
    fn track_popup_menu_flip_and_clamp() {
        let mon = rc(0, 0, 1024, 768);

        // Normal fit
        let p0 = u32_track_popup_menu_place(100, 100, 180, 220, TPM_LEFTALIGN | TPM_TOPALIGN, None, mon);
        assert_eq!(p0.menu_rect, rc(100, 100, 280, 320));
        assert!(!p0.flipped_h && !p0.flipped_v && !p0.clamped_h && !p0.clamped_v);

        // Overflow right + bottom -> flips left and above anchor
        let p1 = u32_track_popup_menu_place(950, 700, 180, 220, TPM_LEFTALIGN | TPM_TOPALIGN, None, mon);
        assert_eq!(p1.menu_rect, rc(770, 480, 950, 700));
        assert!(p1.flipped_h && p1.flipped_v);

        // Right-aligned near left edge -> flips right of anchor
        let p2 = u32_track_popup_menu_place(50, 40, 180, 220, TPM_RIGHTALIGN | TPM_BOTTOMALIGN, None, mon);
        assert_eq!(p2.menu_rect, rc(50, 40, 230, 260));
        assert!(p2.flipped_h && p2.flipped_v);

        // TPM_LAYOUTRTL turns LEFTALIGN into RIGHTALIGN
        let p_rtl = u32_track_popup_menu_place(400, 100, 180, 220, TPM_LEFTALIGN | TPM_LAYOUTRTL, None, mon);
        assert_eq!(p_rtl.menu_rect, rc(220, 100, 400, 320));

        // Narrow monitor clamps cleanly when neither side fits
        let tiny_mon = rc(0, 0, 200, 150);
        let p_clamp = u32_track_popup_menu_place(100, 75, 180, 140, TPM_LEFTALIGN | TPM_TOPALIGN, None, tiny_mon);
        assert_eq!(p_clamp.menu_rect, rc(20, 10, 200, 150));
        assert!(p_clamp.clamped_h && p_clamp.clamped_v);

        // Negative secondary monitor coordinates
        let neg_mon = rc(-1920, 0, 0, 1080);
        let p_neg = u32_track_popup_menu_place(-50, 1000, 200, 150, TPM_LEFTALIGN | TPM_TOPALIGN, None, neg_mon);
        assert_eq!(p_neg.menu_rect, rc(-250, 850, -50, 1000));
        assert!(p_neg.flipped_h && p_neg.flipped_v);
    }

    #[test]
    fn track_popup_menu_exclude_rect_and_submenu() {
        let mon = rc(0, 0, 1024, 768);
        let params = U32TpmParams {
            cb_size: U32_TPMPARAMS_SIZE,
            rc_exclude: rc(400, 300, 500, 340),
        };

        // Anchor inside exclude rect: TPM_VERTICAL prefers shifting below exclude
        let pv = u32_track_popup_menu_place(420, 310, 160, 200, TPM_VERTICAL, Some(&params), mon);
        assert_eq!(pv.menu_rect, rc(420, 340, 580, 540));
        assert!(pv.avoided_exclude);

        // TPM_HORIZONTAL prefers shifting right of exclude
        let ph = u32_track_popup_menu_place(420, 310, 160, 200, TPM_HORIZONTAL, Some(&params), mon);
        assert_eq!(ph.menu_rect, rc(500, 310, 660, 510));
        assert!(ph.avoided_exclude);

        // Cascading submenu near right edge flips to left of parent with 3px overlap
        let parent_rc = rc(860, 100, 1010, 300);
        let item_rc = rc(863, 140, 1007, 162);
        let sub = u32_track_submenu_place(parent_rc, item_rc, 160, 180, false, mon);
        assert_eq!(sub.menu_rect, rc(703, 137, 863, 317));
        assert!(sub.flipped_h && !sub.flipped_v);
    }

    #[test]
    fn popup_menu_tracker_keyboard_and_mouse() {
        let mut tracker = U32PopupMenuTracker::default();
        u32_popup_tracker_init(&mut tracker, TPM_RETURNCMD | TPM_LEFTBUTTON);

        let mut lvl = U32PopupMenuLevel::default();
        lvl.screen_rect = rc(100, 100, 260, 190);
        lvl.width = 160;
        lvl.item_count = 4;
        lvl.items[0] = U32PopupMenuItem { cmd_id: 101, flags: MF_ENABLED, height: 20, submenu_index: -1 };
        lvl.items[1] = U32PopupMenuItem { cmd_id: 0, flags: MF_SEPARATOR, height: 8, submenu_index: -1 };
        lvl.items[2] = U32PopupMenuItem { cmd_id: 102, flags: MF_GRAYED, height: 20, submenu_index: -1 };
        lvl.items[3] = U32PopupMenuItem { cmd_id: 103, flags: MF_ENABLED, height: 20, submenu_index: -1 };

        assert!(u32_popup_tracker_push_level(&mut tracker, &lvl));

        // Down selects item 0, next Down skips separator (1) and grayed (2) to item 3
        assert!(u32_popup_tracker_on_key(&mut tracker, VK_DOWN));
        assert_eq!(tracker.levels[0].selected_index, 0);
        assert!(u32_popup_tracker_on_key(&mut tracker, VK_DOWN));
        assert_eq!(tracker.levels[0].selected_index, 3);

        // Right-button release ignored when TPM_RIGHTBUTTON not set
        assert!(!u32_popup_tracker_on_mouse_up(&mut tracker, WM_RBUTTONUP, pt(120, 110)));
        assert!(tracker.active);

        // Enter selects item 3 (cmd 103)
        assert!(u32_popup_tracker_on_key(&mut tracker, VK_RETURN));
        assert!(!tracker.active && tracker.dismissed);
        assert_eq!(tracker.result_cmd, 103);

        // Click outside dismisses with cmd 0
        u32_popup_tracker_init(&mut tracker, TPM_RETURNCMD);
        assert!(u32_popup_tracker_push_level(&mut tracker, &lvl));
        assert!(u32_popup_tracker_on_mouse_up(&mut tracker, WM_LBUTTONUP, pt(10, 10)));
        assert!(!tracker.active && tracker.dismissed && tracker.result_cmd == 0);
    }
}
