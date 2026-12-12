//! High-performance Win32 HWND tree, O(1) handle lookup, dirty-region tracking,
//! `DeferWindowPos` atomic layout batches, DPI-aware system metrics, and multi-monitor APIs.

use std::collections::HashMap;

use super::msg_queue::{Hinstance, Hwnd, Point, ThreadId};

pub type Hdwp = u64;
pub type Hmonitor = u64;

/// 2D integer rectangle matching Win32 `RECT` (half-open `[left, right) x [top, bottom)`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x.saturating_add(w),
            bottom: y.saturating_add(h),
        }
    }

    pub const fn width(&self) -> i32 {
        self.right.saturating_sub(self.left)
    }

    pub const fn height(&self) -> i32 {
        self.bottom.saturating_sub(self.top)
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn contains_point(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }

    pub fn offset(&self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left.saturating_add(dx),
            top: self.top.saturating_add(dy),
            right: self.right.saturating_add(dx),
            bottom: self.bottom.saturating_add(dy),
        }
    }

    pub fn intersect(&self, other: &Self) -> Option<Self> {
        let r = Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        };
        if r.is_empty() { None } else { Some(r) }
    }

    pub fn union(&self, other: &Self) -> Self {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    pub fn area(&self) -> i64 {
        if self.is_empty() {
            0
        } else {
            i64::from(self.width()) * i64::from(self.height())
        }
    }

    /// Squared Euclidean distance from `pt` to the closest point inside `self` (0 if contained).
    pub fn distance_sq_to_point(&self, pt: Point) -> i64 {
        let dx = if pt.x < self.left {
            i64::from(self.left - pt.x)
        } else if pt.x >= self.right {
            i64::from(pt.x - (self.right - 1))
        } else {
            0
        };
        let dy = if pt.y < self.top {
            i64::from(self.top - pt.y)
        } else if pt.y >= self.bottom {
            i64::from(pt.y - (self.bottom - 1))
        } else {
            0
        };
        dx * dx + dy * dy
    }

    /// Squared Euclidean distance between two rectangles (0 if overlapping).
    pub fn distance_sq_to_rect(&self, other: &Self) -> i64 {
        let dx = if self.right <= other.left {
            i64::from(other.left - self.right)
        } else if other.right <= self.left {
            i64::from(self.left - other.right)
        } else {
            0
        };
        let dy = if self.bottom <= other.top {
            i64::from(other.top - self.bottom)
        } else if other.bottom <= self.top {
            i64::from(self.top - other.bottom)
        } else {
            0
        };
        dx * dx + dy * dy
    }
}

// Window styles (WS_*).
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
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_OVERLAPPEDWINDOW: u32 =
    WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
pub const WS_POPUPWINDOW: u32 = WS_POPUP | WS_BORDER | WS_SYSMENU;

// Extended window styles (WS_EX_*).
pub const WS_EX_DLGMODALFRAME: u32 = 0x0000_0001;
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
pub const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
pub const WS_EX_LAYERED: u32 = 0x0008_0000;
pub const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

// ShowWindow commands (SW_*).
pub const SW_HIDE: i32 = 0;
pub const SW_SHOWNORMAL: i32 = 1;
pub const SW_SHOWMINIMIZED: i32 = 2;
pub const SW_SHOWMAXIMIZED: i32 = 3;
pub const SW_SHOWNOACTIVATE: i32 = 4;
pub const SW_SHOW: i32 = 5;
pub const SW_MINIMIZE: i32 = 6;
pub const SW_SHOWMINNOACTIVE: i32 = 7;
pub const SW_SHOWNA: i32 = 8;
pub const SW_RESTORE: i32 = 9;
pub const SW_SHOWDEFAULT: i32 = 10;

// GetWindowLongPtrW / SetWindowLongPtrW indices.
pub const GWLP_WNDPROC: i32 = -4;
pub const GWLP_HINSTANCE: i32 = -6;
pub const GWLP_HWNDPARENT: i32 = -8;
pub const GWLP_ID: i32 = -12;
pub const GWL_STYLE: i32 = -16;
pub const GWL_EXSTYLE: i32 = -20;
pub const GWLP_USERDATA: i32 = -21;

// SetWindowPos flags (SWP_*).
pub const SWP_NOSIZE: u32 = 0x0001;
pub const SWP_NOMOVE: u32 = 0x0002;
pub const SWP_NOZORDER: u32 = 0x0004;
pub const SWP_NOREDRAW: u32 = 0x0008;
pub const SWP_NOACTIVATE: u32 = 0x0010;
pub const SWP_FRAMECHANGED: u32 = 0x0020;
pub const SWP_SHOWWINDOW: u32 = 0x0040;
pub const SWP_HIDEWINDOW: u32 = 0x0080;
pub const SWP_NOCOPYBITS: u32 = 0x0100;
pub const SWP_NOOWNERZORDER: u32 = 0x0200;
pub const SWP_NOSENDCHANGING: u32 = 0x0400;

// Z-order pseudo-handles for SetWindowPos / DeferWindowPos.
pub const HWND_DESKTOP: Hwnd = 0;
pub const HWND_TOP: Hwnd = 0;
pub const HWND_BOTTOM: Hwnd = 1;
pub const HWND_TOPMOST: Hwnd = u64::MAX;
pub const HWND_NOTOPMOST: Hwnd = u64::MAX - 1;

// ChildWindowFromPointEx flags (CWP_*).
pub const CWP_ALL: u32 = 0x0000;
pub const CWP_SKIPINVISIBLE: u32 = 0x0001;
pub const CWP_SKIPDISABLED: u32 = 0x0002;
pub const CWP_SKIPTRANSPARENT: u32 = 0x0004;

// RedrawWindow flags (RDW_*).
pub const RDW_INVALIDATE: u32 = 0x0001;
pub const RDW_INTERNALPAINT: u32 = 0x0002;
pub const RDW_ERASE: u32 = 0x0004;
pub const RDW_VALIDATE: u32 = 0x0008;
pub const RDW_NOINTERNALPAINT: u32 = 0x0010;
pub const RDW_NOERASE: u32 = 0x0020;
pub const RDW_NOCHILDREN: u32 = 0x0040;
pub const RDW_ALLCHILDREN: u32 = 0x0080;
pub const RDW_UPDATENOW: u32 = 0x0100;
pub const RDW_ERASENOW: u32 = 0x0200;
pub const RDW_FRAME: u32 = 0x0400;
pub const RDW_NOFRAME: u32 = 0x0800;

// System metrics indices (SM_*).
pub const SM_CXSCREEN: i32 = 0;
pub const SM_CYSCREEN: i32 = 1;
pub const SM_CXVSCROLL: i32 = 2;
pub const SM_CYHSCROLL: i32 = 3;
pub const SM_CYCAPTION: i32 = 4;
pub const SM_CXBORDER: i32 = 5;
pub const SM_CYBORDER: i32 = 6;
pub const SM_CXDLGFRAME: i32 = 7;
pub const SM_CYDLGFRAME: i32 = 8;
pub const SM_CXICON: i32 = 11;
pub const SM_CYICON: i32 = 12;
pub const SM_CXCURSOR: i32 = 13;
pub const SM_CYCURSOR: i32 = 14;
pub const SM_CYMENU: i32 = 15;
pub const SM_CXFULLSCREEN: i32 = 16;
pub const SM_CYFULLSCREEN: i32 = 17;
pub const SM_CXMIN: i32 = 28;
pub const SM_CYMIN: i32 = 29;
pub const SM_CXSIZE: i32 = 30;
pub const SM_CYSIZE: i32 = 31;
pub const SM_CXFRAME: i32 = 32;
pub const SM_CYFRAME: i32 = 33;
pub const SM_CXMINTRACK: i32 = 34;
pub const SM_CYMINTRACK: i32 = 35;
pub const SM_CXDOUBLECLK: i32 = 36;
pub const SM_CYDOUBLECLK: i32 = 37;
pub const SM_CXEDGE: i32 = 45;
pub const SM_CYEDGE: i32 = 46;
pub const SM_CXSMICON: i32 = 49;
pub const SM_CYSMICON: i32 = 50;
pub const SM_CYSMCAPTION: i32 = 51;
pub const SM_CXSMSIZE: i32 = 52;
pub const SM_CYSMSIZE: i32 = 53;
pub const SM_XVIRTUALSCREEN: i32 = 76;
pub const SM_YVIRTUALSCREEN: i32 = 77;
pub const SM_CXVIRTUALSCREEN: i32 = 78;
pub const SM_CYVIRTUALSCREEN: i32 = 79;
pub const SM_CMONITORS: i32 = 80;
pub const SM_SAMEDISPLAYFORMAT: i32 = 81;
pub const SM_CXPADDEDBORDER: i32 = 92;

// Multi-monitor flags.
pub const MONITOR_DEFAULTTONULL: u32 = 0;
pub const MONITOR_DEFAULTTOPRIMARY: u32 = 1;
pub const MONITOR_DEFAULTTONEAREST: u32 = 2;
pub const MONITORINFOF_PRIMARY: u32 = 1;

/// Win32 `PAINTSTRUCT` subset returned by `BeginPaint`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PaintStruct {
    pub hwnd: Hwnd,
    pub erase: bool,
    pub rc_paint: Rect,
}

/// Win32 `MONITORINFOEXW` data returned by `GetMonitorInfoW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonitorInfo {
    pub handle: Hmonitor,
    pub rc_monitor: Rect,
    pub rc_work: Rect,
    pub flags: u32,
    pub dpi_x: u32,
    pub dpi_y: u32,
    pub device_name: String,
}

/// Parameters for `CreateWindowExW`.
#[derive(Debug, Clone)]
pub struct CreateWindowParams<'a> {
    pub ex_style: u32,
    pub class_name: &'a str,
    pub window_name: &'a str,
    pub style: u32,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub parent: Hwnd,
    pub menu_or_id: usize,
    pub instance: Hinstance,
    pub thread_id: ThreadId,
    pub wndproc: usize,
    pub user_data: isize,
}

impl<'a> CreateWindowParams<'a> {
    pub fn new(class_name: &'a str, window_name: &'a str) -> Self {
        Self {
            ex_style: 0,
            class_name,
            window_name,
            style: WS_OVERLAPPEDWINDOW,
            x: 0,
            y: 0,
            width: 640,
            height: 480,
            parent: 0,
            menu_or_id: 0,
            instance: 0,
            thread_id: 1,
            wndproc: 0,
            user_data: 0,
        }
    }
}

/// Internal per-HWND node stored in the O(1) lookup table.
#[derive(Debug, Clone)]
pub struct WindowNode {
    pub hwnd: Hwnd,
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    /// Window rectangle in screen coordinates.
    pub rect: Rect,
    /// Saved normal rectangle used when restoring from minimized or maximized state.
    pub normal_rect: Rect,
    pub parent: Hwnd,
    /// Immediate children in z-order (index 0 is frontmost).
    pub children: Vec<Hwnd>,
    pub menu_or_id: usize,
    pub instance: Hinstance,
    pub thread_id: ThreadId,
    pub wndproc: usize,
    pub user_data: isize,
    pub dpi: u32,
    pub props: HashMap<String, usize>,
    /// Dirty update rectangle in client coordinates.
    pub update_rect: Option<Rect>,
    pub erase_bkgnd: bool,
}

#[derive(Debug, Clone, Copy)]
struct DeferredWindowPosEntry {
    hwnd: Hwnd,
    hwnd_insert_after: Hwnd,
    x: i32,
    y: i32,
    cx: i32,
    cy: i32,
    flags: u32,
}

/// Win32 `MulDiv(number, numerator, denominator)` with half-away-from-zero rounding.
#[inline]
pub fn mul_div(number: i32, numerator: i32, denominator: i32) -> i32 {
    if denominator == 0 {
        return -1;
    }
    let prod = i64::from(number) * i64::from(numerator);
    let denom = i64::from(denominator);
    if (prod >= 0) == (denom >= 0) {
        ((prod + denom / 2) / denom) as i32
    } else {
        ((prod - denom / 2) / denom) as i32
    }
}

/// Computes DPI-scaled Win32 non-client frame insets `(left, top, right, bottom)` for a style.
pub fn calc_frame_insets(style: u32, has_menu: bool, ex_style: u32, dpi: u32) -> (i32, i32, i32, i32) {
    let scale = |base_96: i32| mul_div(base_96, dpi.max(1) as i32, 96);
    let mut left = 0;
    let mut top = 0;
    let mut right = 0;
    let mut bottom = 0;

    if (style & WS_THICKFRAME) != 0 {
        let frame_x = scale(4) + scale(4); // SM_CXFRAME + SM_CXPADDEDBORDER
        let frame_y = scale(4) + scale(4);
        left += frame_x;
        right += frame_x;
        top += frame_y;
        bottom += frame_y;
    } else if (style & WS_DLGFRAME) != 0 || (ex_style & WS_EX_DLGMODALFRAME) != 0 {
        let dlg_x = scale(3);
        let dlg_y = scale(3);
        left += dlg_x;
        right += dlg_x;
        top += dlg_y;
        bottom += dlg_y;
    } else if (style & WS_BORDER) != 0 {
        let b_x = scale(1).max(1);
        let b_y = scale(1).max(1);
        left += b_x;
        right += b_x;
        top += b_y;
        bottom += b_y;
    }

    if (style & WS_CAPTION) == WS_CAPTION {
        let cap_h = if (ex_style & WS_EX_TOOLWINDOW) != 0 {
            scale(22)
        } else {
            scale(23)
        };
        top += cap_h;
    }

    if has_menu {
        top += scale(20);
    }

    if (ex_style & WS_EX_CLIENTEDGE) != 0 {
        let edge_x = scale(2);
        let edge_y = scale(2);
        left += edge_x;
        right += edge_x;
        top += edge_y;
        bottom += edge_y;
    }

    if (ex_style & WS_EX_WINDOWEDGE) != 0 && (style & WS_THICKFRAME) == 0 && (style & WS_DLGFRAME) == 0 {
        let edge_x = scale(2);
        let edge_y = scale(2);
        left += edge_x;
        right += edge_x;
        top += edge_y;
        bottom += edge_y;
    }

    (left, top, right, bottom)
}

/// Implements `AdjustWindowRectExForDpi`.
pub fn adjust_window_rect_ex_for_dpi(
    rect: &mut Rect,
    style: u32,
    has_menu: bool,
    ex_style: u32,
    dpi: u32,
) -> bool {
    if dpi == 0 {
        return false;
    }
    let (l, t, r, b) = calc_frame_insets(style, has_menu, ex_style, dpi);
    rect.left = rect.left.saturating_sub(l);
    rect.top = rect.top.saturating_sub(t);
    rect.right = rect.right.saturating_add(r);
    rect.bottom = rect.bottom.saturating_add(b);
    true
}

/// Implements `AdjustWindowRectEx` at 96 DPI.
pub fn adjust_window_rect_ex(rect: &mut Rect, style: u32, has_menu: bool, ex_style: u32) -> bool {
    adjust_window_rect_ex_for_dpi(rect, style, has_menu, ex_style, 96)
}

/// O(1) HWND tree, layout manager, dirty-region tracker, and multi-monitor table.
#[derive(Debug, Clone)]
pub struct WindowTree {
    next_hwnd: Hwnd,
    next_hdwp: Hdwp,
    next_hmon: Hmonitor,
    windows: HashMap<Hwnd, WindowNode>,
    /// Top-level windows in z-order (index 0 is frontmost).
    top_level_z: Vec<Hwnd>,
    /// Active `BeginDeferWindowPos` batches.
    defer_batches: HashMap<Hdwp, Vec<DeferredWindowPosEntry>>,
    /// Single unioned screen dirty rectangle produced by the most recent `EndDeferWindowPos`.
    last_batch_dirty_union: Option<Rect>,
    /// Display monitors in enumeration order.
    monitors: Vec<MonitorInfo>,
}

impl Default for WindowTree {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowTree {
    /// Creates a new `WindowTree` with a default 1920x1080 primary monitor at 96 DPI.
    pub fn new() -> Self {
        let mut tree = Self {
            next_hwnd: 0x0001_0000,
            next_hdwp: 1,
            next_hmon: 0x0001_0001,
            windows: HashMap::new(),
            top_level_z: Vec::new(),
            defer_batches: HashMap::new(),
            last_batch_dirty_union: None,
            monitors: Vec::new(),
        };
        tree.add_monitor(
            Rect::new(0, 0, 1920, 1080),
            Rect::new(0, 0, 1920, 1040),
            true,
            96,
            "\\\\.\\DISPLAY1",
        );
        tree
    }

    pub fn last_batch_dirty_union(&self) -> Option<Rect> {
        self.last_batch_dirty_union
    }

    pub fn clear_monitors(&mut self) {
        self.monitors.clear();
    }

    /// Registers a display monitor and returns its `HMONITOR`.
    pub fn add_monitor(
        &mut self,
        rc_monitor: Rect,
        rc_work: Rect,
        is_primary: bool,
        dpi: u32,
        device_name: &str,
    ) -> Hmonitor {
        let handle = self.next_hmon;
        self.next_hmon += 1;
        if is_primary {
            for m in &mut self.monitors {
                m.flags &= !MONITORINFOF_PRIMARY;
            }
        }
        self.monitors.push(MonitorInfo {
            handle,
            rc_monitor,
            rc_work,
            flags: if is_primary { MONITORINFOF_PRIMARY } else { 0 },
            dpi_x: dpi.max(1),
            dpi_y: dpi.max(1),
            device_name: device_name.to_string(),
        });
        handle
    }

    pub fn get_node(&self, hwnd: Hwnd) -> Option<&WindowNode> {
        self.windows.get(&hwnd)
    }

    pub fn window_count(&self) -> usize {
        self.windows.len()
    }

    /// Returns all windows owned by `thread_id` that currently have a non-empty update region.
    pub fn dirty_hwnds_for_thread(&self, thread_id: ThreadId) -> Vec<Hwnd> {
        let mut out = Vec::new();
        for &hwnd in &self.top_level_z {
            self.collect_dirty_recursive(hwnd, thread_id, &mut out);
        }
        out
    }

    fn collect_dirty_recursive(&self, hwnd: Hwnd, thread_id: ThreadId, out: &mut Vec<Hwnd>) {
        let Some(node) = self.windows.get(&hwnd) else {
            return;
        };
        if node.thread_id == thread_id
            && node.update_rect.as_ref().is_some_and(|r| !r.is_empty())
            && self.is_window_visible(hwnd)
        {
            out.push(hwnd);
        }
        for &child in &node.children {
            self.collect_dirty_recursive(child, thread_id, out);
        }
    }

    /// Implements `CreateWindowExW`.
    pub fn create_window_ex_w(&mut self, params: CreateWindowParams<'_>) -> Hwnd {
        let is_child = (params.style & WS_CHILD) != 0;
        if is_child && (params.parent == 0 || !self.windows.contains_key(&params.parent)) {
            return 0;
        }
        let parent = if is_child { params.parent } else { 0 };
        let screen_origin = if is_child {
            self.client_origin_screen(parent).unwrap_or_default()
        } else {
            Point::default()
        };
        let rect = Rect::from_xywh(
            screen_origin.x.saturating_add(params.x),
            screen_origin.y.saturating_add(params.y),
            params.width.max(0),
            params.height.max(0),
        );
        let mon = self.monitor_from_rect(rect, MONITOR_DEFAULTTOPRIMARY);
        let dpi = self
            .get_monitor_info_w(mon)
            .map_or(96, |info| info.dpi_x);

        let hwnd = self.next_hwnd;
        self.next_hwnd += 4;

        let mut node = WindowNode {
            hwnd,
            class_name: params.class_name.to_string(),
            title: params.window_name.to_string(),
            style: params.style,
            ex_style: params.ex_style,
            rect,
            normal_rect: rect,
            parent,
            children: Vec::new(),
            menu_or_id: params.menu_or_id,
            instance: params.instance,
            thread_id: params.thread_id,
            wndproc: params.wndproc,
            user_data: params.user_data,
            dpi,
            props: HashMap::new(),
            update_rect: None,
            erase_bkgnd: false,
        };

        if (params.style & WS_VISIBLE) != 0 {
            let client = Self::client_rect_for_node(&node);
            if !client.is_empty() {
                node.update_rect = Some(client);
                node.erase_bkgnd = true;
            }
        }

        self.windows.insert(hwnd, node);
        if parent != 0 {
            if let Some(p) = self.windows.get_mut(&parent) {
                p.children.insert(0, hwnd);
            }
        } else if (params.ex_style & WS_EX_TOPMOST) != 0 {
            self.top_level_z.insert(0, hwnd);
        } else {
            let insert_idx = self.first_non_topmost_index();
            self.top_level_z.insert(insert_idx, hwnd);
        }
        hwnd
    }

    fn first_non_topmost_index(&self) -> usize {
        self.top_level_z
            .iter()
            .position(|&h| {
                self.windows
                    .get(&h)
                    .is_some_and(|n| (n.ex_style & WS_EX_TOPMOST) == 0)
            })
            .unwrap_or(self.top_level_z.len())
    }

    /// Implements `DestroyWindow`, recursively destroying child windows.
    pub fn destroy_window(&mut self, hwnd: Hwnd) -> bool {
        let Some(node) = self.windows.get(&hwnd).cloned() else {
            return false;
        };
        for child in node.children {
            self.destroy_window(child);
        }
        if node.parent != 0 {
            if let Some(p) = self.windows.get_mut(&node.parent) {
                p.children.retain(|&c| c != hwnd);
            }
        } else {
            self.top_level_z.retain(|&h| h != hwnd);
        }
        self.windows.remove(&hwnd);
        true
    }

    /// Implements `IsWindow`.
    pub fn is_window(&self, hwnd: Hwnd) -> bool {
        hwnd != 0 && self.windows.contains_key(&hwnd)
    }

    /// Implements `IsWindowVisible` (checks `WS_VISIBLE` along the entire ancestor chain).
    pub fn is_window_visible(&self, hwnd: Hwnd) -> bool {
        let mut cur = hwnd;
        while cur != 0 {
            let Some(node) = self.windows.get(&cur) else {
                return false;
            };
            if (node.style & WS_VISIBLE) == 0 {
                return false;
            }
            cur = node.parent;
        }
        hwnd != 0
    }

    /// Implements `IsIconic`.
    pub fn is_iconic(&self, hwnd: Hwnd) -> bool {
        self.windows
            .get(&hwnd)
            .is_some_and(|n| (n.style & WS_MINIMIZE) != 0)
    }

    /// Implements `IsZoomed`.
    pub fn is_zoomed(&self, hwnd: Hwnd) -> bool {
        self.windows
            .get(&hwnd)
            .is_some_and(|n| (n.style & WS_MAXIMIZE) != 0)
    }

    /// Implements `ShowWindow`. Returns `true` if the window was previously visible.
    pub fn show_window(&mut self, hwnd: Hwnd, cmd_show: i32) -> bool {
        let Some(prev_visible) = self.windows.get(&hwnd).map(|n| (n.style & WS_VISIBLE) != 0) else {
            return false;
        };
        let mon = self.monitor_from_window(hwnd, MONITOR_DEFAULTTOPRIMARY);
        let work_rect = self
            .get_monitor_info_w(mon)
            .map_or(Rect::new(0, 0, 1920, 1040), |m| m.rc_work);

        if let Some(node) = self.windows.get_mut(&hwnd) {
            match cmd_show {
                SW_HIDE => {
                    node.style &= !WS_VISIBLE;
                }
                SW_SHOWMINIMIZED | SW_MINIMIZE | SW_SHOWMINNOACTIVE => {
                    if (node.style & (WS_MINIMIZE | WS_MAXIMIZE)) == 0 {
                        node.normal_rect = node.rect;
                    }
                    node.style |= WS_VISIBLE | WS_MINIMIZE;
                    node.style &= !WS_MAXIMIZE;
                }
                SW_SHOWMAXIMIZED => {
                    if (node.style & (WS_MINIMIZE | WS_MAXIMIZE)) == 0 {
                        node.normal_rect = node.rect;
                    }
                    node.style |= WS_VISIBLE | WS_MAXIMIZE;
                    node.style &= !WS_MINIMIZE;
                    if node.parent == 0 {
                        node.rect = work_rect;
                    }
                }
                SW_SHOWNORMAL | SW_RESTORE | SW_SHOWDEFAULT => {
                    if (node.style & (WS_MINIMIZE | WS_MAXIMIZE)) != 0 {
                        node.rect = node.normal_rect;
                    }
                    node.style |= WS_VISIBLE;
                    node.style &= !(WS_MINIMIZE | WS_MAXIMIZE);
                }
                SW_SHOW | SW_SHOWNOACTIVATE | SW_SHOWNA => {
                    node.style |= WS_VISIBLE;
                }
                _ => {}
            }
        }
        if cmd_show != SW_HIDE {
            self.invalidate_rect(hwnd, None, true);
        }
        prev_visible
    }

    /// Implements `EnableWindow`. Returns `true` if the window was previously disabled.
    pub fn enable_window(&mut self, hwnd: Hwnd, enable: bool) -> bool {
        let Some(node) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        let was_disabled = (node.style & WS_DISABLED) != 0;
        if enable {
            node.style &= !WS_DISABLED;
        } else {
            node.style |= WS_DISABLED;
        }
        was_disabled
    }

    /// Implements `GetWindowLongPtrW`.
    pub fn get_window_long_ptr_w(&self, hwnd: Hwnd, index: i32) -> isize {
        let Some(node) = self.windows.get(&hwnd) else {
            return 0;
        };
        match index {
            GWL_STYLE => node.style as isize,
            GWL_EXSTYLE => node.ex_style as isize,
            GWLP_USERDATA => node.user_data,
            GWLP_WNDPROC => node.wndproc as isize,
            GWLP_ID => node.menu_or_id as isize,
            GWLP_HINSTANCE => node.instance as isize,
            GWLP_HWNDPARENT => node.parent as isize,
            _ => 0,
        }
    }

    /// Implements `SetWindowLongPtrW`. Returns the previous value.
    pub fn set_window_long_ptr_w(&mut self, hwnd: Hwnd, index: i32, new_val: isize) -> isize {
        let Some(node) = self.windows.get_mut(&hwnd) else {
            return 0;
        };
        match index {
            GWL_STYLE => {
                let prev = node.style as isize;
                node.style = new_val as u32;
                prev
            }
            GWL_EXSTYLE => {
                let prev = node.ex_style as isize;
                node.ex_style = new_val as u32;
                prev
            }
            GWLP_USERDATA => {
                let prev = node.user_data;
                node.user_data = new_val;
                prev
            }
            GWLP_WNDPROC => {
                let prev = node.wndproc as isize;
                node.wndproc = new_val as usize;
                prev
            }
            GWLP_ID => {
                let prev = node.menu_or_id as isize;
                node.menu_or_id = new_val as usize;
                prev
            }
            GWLP_HINSTANCE => {
                let prev = node.instance as isize;
                node.instance = new_val as u64;
                prev
            }
            _ => 0,
        }
    }

    /// Implements `SetPropW` (case-insensitive key per Win32).
    pub fn set_prop_w(&mut self, hwnd: Hwnd, name: &str, data: usize) -> bool {
        let Some(node) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        node.props.insert(name.to_ascii_lowercase(), data);
        true
    }

    /// Implements `GetPropW` (case-insensitive key per Win32).
    pub fn get_prop_w(&self, hwnd: Hwnd, name: &str) -> Option<usize> {
        self.windows
            .get(&hwnd)?
            .props
            .get(&name.to_ascii_lowercase())
            .copied()
    }

    /// Implements `RemovePropW` (case-insensitive key per Win32).
    pub fn remove_prop_w(&mut self, hwnd: Hwnd, name: &str) -> Option<usize> {
        self.windows
            .get_mut(&hwnd)?
            .props
            .remove(&name.to_ascii_lowercase())
    }

    fn apply_window_pos_inner(
        &mut self,
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> Option<Rect> {
        let (old_rect, parent) = {
            let n = self.windows.get(&hwnd)?;
            (n.rect, n.parent)
        };
        let parent_client_origin = if parent != 0 {
            self.client_origin_screen(parent).unwrap_or_default()
        } else {
            Point::default()
        };

        let new_left = if (flags & SWP_NOMOVE) != 0 {
            old_rect.left
        } else {
            parent_client_origin.x.saturating_add(x)
        };
        let new_top = if (flags & SWP_NOMOVE) != 0 {
            old_rect.top
        } else {
            parent_client_origin.y.saturating_add(y)
        };
        let new_w = if (flags & SWP_NOSIZE) != 0 {
            old_rect.width()
        } else {
            cx.max(0)
        };
        let new_h = if (flags & SWP_NOSIZE) != 0 {
            old_rect.height()
        } else {
            cy.max(0)
        };
        let new_rect = Rect::from_xywh(new_left, new_top, new_w, new_h);
        let dx = new_rect.left - old_rect.left;
        let dy = new_rect.top - old_rect.top;

        if let Some(node) = self.windows.get_mut(&hwnd) {
            node.rect = new_rect;
            if (flags & SWP_SHOWWINDOW) != 0 {
                node.style |= WS_VISIBLE;
            }
            if (flags & SWP_HIDEWINDOW) != 0 {
                node.style &= !WS_VISIBLE;
            }
        }
        if dx != 0 || dy != 0 {
            self.offset_children_recursive(hwnd, dx, dy);
        }

        if (flags & SWP_NOZORDER) == 0 {
            self.reorder_z(hwnd, parent, hwnd_insert_after);
        }

        if (flags & SWP_NOREDRAW) == 0 {
            Some(old_rect.union(&new_rect))
        } else {
            None
        }
    }

    fn offset_children_recursive(&mut self, parent: Hwnd, dx: i32, dy: i32) {
        let children = match self.windows.get(&parent) {
            Some(n) => n.children.clone(),
            None => return,
        };
        for child in children {
            if let Some(c) = self.windows.get_mut(&child) {
                c.rect = c.rect.offset(dx, dy);
            }
            self.offset_children_recursive(child, dx, dy);
        }
    }

    fn reorder_z(&mut self, hwnd: Hwnd, parent: Hwnd, hwnd_insert_after: Hwnd) {
        if parent == 0 {
            if hwnd_insert_after == HWND_TOPMOST {
                if let Some(n) = self.windows.get_mut(&hwnd) {
                    n.ex_style |= WS_EX_TOPMOST;
                }
            } else if hwnd_insert_after == HWND_NOTOPMOST {
                if let Some(n) = self.windows.get_mut(&hwnd) {
                    n.ex_style &= !WS_EX_TOPMOST;
                }
            }
            let is_topmost = self
                .windows
                .get(&hwnd)
                .is_some_and(|n| (n.ex_style & WS_EX_TOPMOST) != 0);
            self.top_level_z.retain(|&h| h != hwnd);
            match hwnd_insert_after {
                HWND_TOPMOST => self.top_level_z.insert(0, hwnd),
                HWND_TOP => {
                    let idx = if is_topmost {
                        0
                    } else {
                        self.first_non_topmost_index()
                    };
                    self.top_level_z.insert(idx, hwnd);
                }
                HWND_NOTOPMOST => {
                    let idx = self.first_non_topmost_index();
                    self.top_level_z.insert(idx, hwnd);
                }
                HWND_BOTTOM => self.top_level_z.push(hwnd),
                other => {
                    if let Some(pos) = self.top_level_z.iter().position(|&h| h == other) {
                        self.top_level_z.insert(pos + 1, hwnd);
                    } else {
                        let idx = if is_topmost {
                            0
                        } else {
                            self.first_non_topmost_index()
                        };
                        self.top_level_z.insert(idx, hwnd);
                    }
                }
            }
        } else if let Some(p) = self.windows.get_mut(&parent) {
            p.children.retain(|&h| h != hwnd);
            match hwnd_insert_after {
                HWND_TOP | HWND_TOPMOST | HWND_NOTOPMOST => p.children.insert(0, hwnd),
                HWND_BOTTOM => p.children.push(hwnd),
                other => {
                    if let Some(pos) = p.children.iter().position(|&h| h == other) {
                        p.children.insert(pos + 1, hwnd);
                    } else {
                        p.children.insert(0, hwnd);
                    }
                }
            }
        }
    }

    /// Implements `SetWindowPos`.
    #[allow(clippy::too_many_arguments)]
    pub fn set_window_pos(
        &mut self,
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> bool {
        if !self.is_window(hwnd) {
            return false;
        }
        let dirty = self.apply_window_pos_inner(hwnd, hwnd_insert_after, x, y, cx, cy, flags);
        if dirty.is_some() {
            self.invalidate_rect(hwnd, None, true);
        }
        true
    }

    /// Implements `MoveWindow`.
    pub fn move_window(
        &mut self,
        hwnd: Hwnd,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        repaint: bool,
    ) -> bool {
        let mut flags = SWP_NOZORDER | SWP_NOACTIVATE;
        if !repaint {
            flags |= SWP_NOREDRAW;
        }
        self.set_window_pos(hwnd, 0, x, y, width, height, flags)
    }

    /// Implements `BeginDeferWindowPos`.
    pub fn begin_defer_window_pos(&mut self, num_windows: usize) -> Hdwp {
        let hdwp = self.next_hdwp;
        self.next_hdwp += 1;
        self.defer_batches
            .insert(hdwp, Vec::with_capacity(num_windows));
        hdwp
    }

    /// Implements `DeferWindowPos`.
    #[allow(clippy::too_many_arguments)]
    pub fn defer_window_pos(
        &mut self,
        hdwp: Hdwp,
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> Hdwp {
        if !self.is_window(hwnd) {
            return 0;
        }
        let Some(batch) = self.defer_batches.get_mut(&hdwp) else {
            return 0;
        };
        batch.push(DeferredWindowPosEntry {
            hwnd,
            hwnd_insert_after,
            x,
            y,
            cx,
            cy,
            flags,
        });
        hdwp
    }

    /// Implements `EndDeferWindowPos`: atomically commits every deferred move/resize/z-order
    /// update and computes a single unioned dirty region across all affected windows.
    pub fn end_defer_window_pos(&mut self, hdwp: Hdwp) -> bool {
        let Some(entries) = self.defer_batches.remove(&hdwp) else {
            return false;
        };
        let mut dirty_union: Option<Rect> = None;
        let mut touched_redraw = Vec::new();
        for entry in entries {
            if let Some(r) = self.apply_window_pos_inner(
                entry.hwnd,
                entry.hwnd_insert_after,
                entry.x,
                entry.y,
                entry.cx,
                entry.cy,
                entry.flags,
            ) {
                dirty_union = Some(match dirty_union {
                    Some(acc) => acc.union(&r),
                    None => r,
                });
                if !touched_redraw.contains(&entry.hwnd) {
                    touched_redraw.push(entry.hwnd);
                }
            }
        }
        for hwnd in touched_redraw {
            self.invalidate_rect(hwnd, None, true);
        }
        self.last_batch_dirty_union = dirty_union;
        true
    }

    fn client_origin_screen(&self, hwnd: Hwnd) -> Option<Point> {
        let node = self.windows.get(&hwnd)?;
        let (l, t, _, _) = calc_frame_insets(node.style, false, node.ex_style, node.dpi);
        Some(Point::new(
            node.rect.left.saturating_add(l),
            node.rect.top.saturating_add(t),
        ))
    }

    fn client_rect_for_node(node: &WindowNode) -> Rect {
        let (l, t, r, b) = calc_frame_insets(node.style, false, node.ex_style, node.dpi);
        let cw = node.rect.width().saturating_sub(l + r).max(0);
        let ch = node.rect.height().saturating_sub(t + b).max(0);
        Rect::new(0, 0, cw, ch)
    }

    /// Implements `GetWindowRect` (screen coordinates).
    pub fn get_window_rect(&self, hwnd: Hwnd) -> Option<Rect> {
        self.windows.get(&hwnd).map(|n| n.rect)
    }

    /// Implements `GetClientRect` (client-relative `(0, 0, w, h)`).
    pub fn get_client_rect(&self, hwnd: Hwnd) -> Option<Rect> {
        self.windows.get(&hwnd).map(Self::client_rect_for_node)
    }

    /// Implements `ClientToScreen`.
    pub fn client_to_screen(&self, hwnd: Hwnd, pt: Point) -> Option<Point> {
        let origin = self.client_origin_screen(hwnd)?;
        Some(Point::new(
            pt.x.saturating_add(origin.x),
            pt.y.saturating_add(origin.y),
        ))
    }

    /// Implements `ScreenToClient`.
    pub fn screen_to_client(&self, hwnd: Hwnd, pt: Point) -> Option<Point> {
        let origin = self.client_origin_screen(hwnd)?;
        Some(Point::new(
            pt.x.saturating_sub(origin.x),
            pt.y.saturating_sub(origin.y),
        ))
    }

    /// Implements `MapWindowPoints`. `hwnd == 0` represents screen/desktop coordinates.
    /// Returns `Some((dx, dy))` applied to every point in `pts`.
    pub fn map_window_points(
        &self,
        hwnd_from: Hwnd,
        hwnd_to: Hwnd,
        pts: &mut [Point],
    ) -> Option<(i32, i32)> {
        let from_origin = if hwnd_from == 0 {
            Point::default()
        } else {
            self.client_origin_screen(hwnd_from)?
        };
        let to_origin = if hwnd_to == 0 {
            Point::default()
        } else {
            self.client_origin_screen(hwnd_to)?
        };
        let dx = from_origin.x.saturating_sub(to_origin.x);
        let dy = from_origin.y.saturating_sub(to_origin.y);
        for p in pts.iter_mut() {
            p.x = p.x.saturating_add(dx);
            p.y = p.y.saturating_add(dy);
        }
        Some((dx, dy))
    }

    /// Implements `WindowFromPoint` using front-to-back z-order hit testing.
    ///
    /// Skips invisible, disabled, and `WS_EX_TRANSPARENT` windows and descends
    /// into visible enabled children.
    pub fn window_from_point(&self, pt: Point) -> Hwnd {
        for &hwnd in &self.top_level_z {
            if let Some(hit) = self.hit_test_recursive(hwnd, pt) {
                return hit;
            }
        }
        0
    }

    fn hit_test_recursive(&self, hwnd: Hwnd, pt: Point) -> Option<Hwnd> {
        let node = self.windows.get(&hwnd)?;
        if (node.style & WS_VISIBLE) == 0
            || (node.style & WS_DISABLED) != 0
            || (node.style & WS_MINIMIZE) != 0
            || (node.ex_style & WS_EX_TRANSPARENT) != 0
        {
            return None;
        }
        if !node.rect.contains_point(pt) {
            return None;
        }
        for &child in &node.children {
            if let Some(hit) = self.hit_test_recursive(child, pt) {
                return Some(hit);
            }
        }
        Some(hwnd)
    }

    /// Implements `ChildWindowFromPointEx` (`pt_client` is in `parent`'s client coordinates).
    pub fn child_window_from_point_ex(&self, parent: Hwnd, pt_client: Point, flags: u32) -> Hwnd {
        let Some(client_rect) = self.get_client_rect(parent) else {
            return 0;
        };
        if !client_rect.contains_point(pt_client) {
            return 0;
        }
        let Some(pt_screen) = self.client_to_screen(parent, pt_client) else {
            return 0;
        };
        let Some(p_node) = self.windows.get(&parent) else {
            return 0;
        };
        for &child in &p_node.children {
            let Some(c_node) = self.windows.get(&child) else {
                continue;
            };
            if (flags & CWP_SKIPINVISIBLE) != 0 && (c_node.style & WS_VISIBLE) == 0 {
                continue;
            }
            if (flags & CWP_SKIPDISABLED) != 0 && (c_node.style & WS_DISABLED) != 0 {
                continue;
            }
            if (flags & CWP_SKIPTRANSPARENT) != 0 && (c_node.ex_style & WS_EX_TRANSPARENT) != 0 {
                continue;
            }
            if c_node.rect.contains_point(pt_screen) {
                return child;
            }
        }
        parent
    }

    /// Implements `EnumWindows` in z-order.
    pub fn enum_windows<F>(&self, mut callback: F) -> bool
    where
        F: FnMut(Hwnd) -> bool,
    {
        for &hwnd in &self.top_level_z {
            if !callback(hwnd) {
                return false;
            }
        }
        true
    }

    /// Implements `EnumChildWindows` recursively in z-order.
    pub fn enum_child_windows<F>(&self, parent: Hwnd, mut callback: F) -> bool
    where
        F: FnMut(Hwnd) -> bool,
    {
        if parent == 0 {
            return self.enum_windows(callback);
        }
        let mut stack = Vec::new();
        self.collect_children_preorder(parent, &mut stack);
        for hwnd in stack {
            if !callback(hwnd) {
                return false;
            }
        }
        true
    }

    fn collect_children_preorder(&self, parent: Hwnd, out: &mut Vec<Hwnd>) {
        let Some(node) = self.windows.get(&parent) else {
            return;
        };
        for &child in &node.children {
            out.push(child);
            self.collect_children_preorder(child, out);
        }
    }

    /// Implements `FindWindowW` (case-insensitive class match, exact title match).
    pub fn find_window_w(&self, class_name: Option<&str>, window_name: Option<&str>) -> Hwnd {
        self.find_window_ex_w(0, 0, class_name, window_name)
    }

    /// Implements `FindWindowExW`.
    pub fn find_window_ex_w(
        &self,
        hwnd_parent: Hwnd,
        hwnd_child_after: Hwnd,
        class_name: Option<&str>,
        window_name: Option<&str>,
    ) -> Hwnd {
        let list: &[Hwnd] = if hwnd_parent == 0 {
            &self.top_level_z
        } else {
            match self.windows.get(&hwnd_parent) {
                Some(n) => &n.children,
                None => return 0,
            }
        };
        let start = if hwnd_child_after == 0 {
            0
        } else {
            match list.iter().position(|&h| h == hwnd_child_after) {
                Some(pos) => pos + 1,
                None => return 0,
            }
        };
        for &hwnd in &list[start..] {
            let Some(node) = self.windows.get(&hwnd) else {
                continue;
            };
            let class_ok =
                class_name.is_none_or(|c| node.class_name.eq_ignore_ascii_case(c));
            let title_ok = window_name.is_none_or(|t| node.title == t);
            if class_ok && title_ok {
                return hwnd;
            }
        }
        0
    }

    /// Implements `InvalidateRect`.
    pub fn invalidate_rect(&mut self, hwnd: Hwnd, rect: Option<Rect>, erase: bool) -> bool {
        let Some(node) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        let client = Self::client_rect_for_node(node);
        if client.is_empty() {
            return true;
        }
        let target = match rect {
            Some(r) => match r.intersect(&client) {
                Some(clipped) => clipped,
                None => return true,
            },
            None => client,
        };
        node.update_rect = Some(match node.update_rect {
            Some(existing) => existing.union(&target),
            None => target,
        });
        if erase {
            node.erase_bkgnd = true;
        }
        true
    }

    /// Implements `ValidateRect`.
    pub fn validate_rect(&mut self, hwnd: Hwnd, rect: Option<Rect>) -> bool {
        let Some(node) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        let Some(cur) = node.update_rect else {
            return true;
        };
        match rect {
            None => {
                node.update_rect = None;
                node.erase_bkgnd = false;
            }
            Some(val) => {
                if val.left <= cur.left
                    && val.top <= cur.top
                    && val.right >= cur.right
                    && val.bottom >= cur.bottom
                {
                    node.update_rect = None;
                    node.erase_bkgnd = false;
                } else if val.left <= cur.left && val.right >= cur.right {
                    // Horizontal strip subtraction.
                    if val.top <= cur.top && val.bottom > cur.top {
                        let next = Rect::new(cur.left, val.bottom, cur.right, cur.bottom);
                        node.update_rect = if next.is_empty() { None } else { Some(next) };
                    } else if val.bottom >= cur.bottom && val.top < cur.bottom {
                        let next = Rect::new(cur.left, cur.top, cur.right, val.top);
                        node.update_rect = if next.is_empty() { None } else { Some(next) };
                    }
                } else if val.top <= cur.top && val.bottom >= cur.bottom {
                    // Vertical strip subtraction.
                    if val.left <= cur.left && val.right > cur.left {
                        let next = Rect::new(val.right, cur.top, cur.right, cur.bottom);
                        node.update_rect = if next.is_empty() { None } else { Some(next) };
                    } else if val.right >= cur.right && val.left < cur.right {
                        let next = Rect::new(cur.left, cur.top, val.left, cur.bottom);
                        node.update_rect = if next.is_empty() { None } else { Some(next) };
                    }
                }
            }
        }
        true
    }

    /// Implements `GetUpdateRect`. Returns `Some(rect)` if a non-empty update region exists.
    pub fn get_update_rect(&mut self, hwnd: Hwnd, erase: bool) -> Option<Rect> {
        let node = self.windows.get_mut(&hwnd)?;
        let r = node.update_rect?;
        if r.is_empty() {
            return None;
        }
        if erase {
            node.erase_bkgnd = false;
        }
        Some(r)
    }

    /// Implements `BeginPaint`: returns `PaintStruct` and clears the window's update region.
    pub fn begin_paint(&mut self, hwnd: Hwnd) -> Option<PaintStruct> {
        let node = self.windows.get_mut(&hwnd)?;
        let rc_paint = node.update_rect.take().unwrap_or_default();
        let erase = node.erase_bkgnd;
        node.erase_bkgnd = false;
        Some(PaintStruct {
            hwnd,
            erase,
            rc_paint,
        })
    }

    /// Implements `EndPaint`.
    pub fn end_paint(&mut self, hwnd: Hwnd, ps: &PaintStruct) -> bool {
        self.is_window(hwnd) && ps.hwnd == hwnd
    }

    /// Implements `RedrawWindow`.
    pub fn redraw_window(&mut self, hwnd: Hwnd, rect: Option<Rect>, flags: u32) -> bool {
        if !self.is_window(hwnd) {
            return false;
        }
        if (flags & RDW_INVALIDATE) != 0 {
            let erase = (flags & RDW_ERASE) != 0 && (flags & RDW_NOERASE) == 0;
            self.invalidate_rect(hwnd, rect, erase);
        }
        if (flags & RDW_VALIDATE) != 0 {
            self.validate_rect(hwnd, rect);
        }
        if (flags & RDW_ALLCHILDREN) != 0 && (flags & RDW_NOCHILDREN) == 0 {
            let children = self
                .windows
                .get(&hwnd)
                .map(|n| n.children.clone())
                .unwrap_or_default();
            for child in children {
                self.redraw_window(child, None, flags);
            }
        }
        true
    }

    /// Implements `GetSystemMetrics` at 96 DPI using the active monitor layout.
    pub fn get_system_metrics(&self, index: i32) -> i32 {
        self.get_system_metrics_for_dpi(index, 96)
    }

    /// Implements `GetSystemMetricsForDpi`.
    pub fn get_system_metrics_for_dpi(&self, index: i32, dpi: u32) -> i32 {
        let dpi = dpi.max(1) as i32;
        let scale = |base_96: i32| mul_div(base_96, dpi, 96);
        let primary = self.primary_monitor();
        let virtual_rect = self.virtual_screen_rect();

        match index {
            SM_CXSCREEN => primary.map_or(1920, |m| m.rc_monitor.width()),
            SM_CYSCREEN => primary.map_or(1080, |m| m.rc_monitor.height()),
            SM_CXFULLSCREEN => primary.map_or(1920, |m| m.rc_work.width()),
            SM_CYFULLSCREEN => primary.map_or(1040, |m| m.rc_work.height()),
            SM_XVIRTUALSCREEN => virtual_rect.left,
            SM_YVIRTUALSCREEN => virtual_rect.top,
            SM_CXVIRTUALSCREEN => virtual_rect.width(),
            SM_CYVIRTUALSCREEN => virtual_rect.height(),
            SM_CMONITORS => self.monitors.len() as i32,
            SM_SAMEDISPLAYFORMAT => 1,
            SM_CXVSCROLL => scale(17),
            SM_CYHSCROLL => scale(17),
            SM_CYCAPTION => scale(23),
            SM_CXBORDER => scale(1).max(1),
            SM_CYBORDER => scale(1).max(1),
            SM_CXDLGFRAME => scale(3),
            SM_CYDLGFRAME => scale(3),
            SM_CXICON => scale(32),
            SM_CYICON => scale(32),
            SM_CXCURSOR => scale(32),
            SM_CYCURSOR => scale(32),
            SM_CYMENU => scale(20),
            SM_CXMIN => scale(136),
            SM_CYMIN => scale(39),
            SM_CXSIZE => scale(36),
            SM_CYSIZE => scale(22),
            SM_CXFRAME => scale(4),
            SM_CYFRAME => scale(4),
            SM_CXMINTRACK => scale(136),
            SM_CYMINTRACK => scale(39),
            SM_CXDOUBLECLK => scale(4),
            SM_CYDOUBLECLK => scale(4),
            SM_CXEDGE => scale(2),
            SM_CYEDGE => scale(2),
            SM_CXSMICON => scale(16),
            SM_CYSMICON => scale(16),
            SM_CYSMCAPTION => scale(22),
            SM_CXSMSIZE => scale(22),
            SM_CYSMSIZE => scale(22),
            SM_CXPADDEDBORDER => scale(4),
            _ => 0,
        }
    }

    fn primary_monitor(&self) -> Option<&MonitorInfo> {
        self.monitors
            .iter()
            .find(|m| (m.flags & MONITORINFOF_PRIMARY) != 0)
            .or_else(|| self.monitors.first())
    }

    fn virtual_screen_rect(&self) -> Rect {
        let mut acc = Rect::default();
        for m in &self.monitors {
            acc = acc.union(&m.rc_monitor);
        }
        acc
    }

    /// Implements `MonitorFromPoint`.
    pub fn monitor_from_point(&self, pt: Point, flags: u32) -> Hmonitor {
        for m in &self.monitors {
            if m.rc_monitor.contains_point(pt) {
                return m.handle;
            }
        }
        match flags {
            MONITOR_DEFAULTTOPRIMARY => self.primary_monitor().map_or(0, |m| m.handle),
            MONITOR_DEFAULTTONEAREST => self
                .monitors
                .iter()
                .min_by_key(|m| m.rc_monitor.distance_sq_to_point(pt))
                .map_or(0, |m| m.handle),
            _ => 0,
        }
    }

    /// Implements `MonitorFromRect` (chooses monitor with largest intersection area).
    pub fn monitor_from_rect(&self, rect: Rect, flags: u32) -> Hmonitor {
        let mut best_handle: Hmonitor = 0;
        let mut best_area: i64 = 0;
        for m in &self.monitors {
            if let Some(inter) = m.rc_monitor.intersect(&rect) {
                let area = inter.area();
                if area > best_area {
                    best_area = area;
                    best_handle = m.handle;
                }
            }
        }
        if best_handle != 0 {
            return best_handle;
        }
        match flags {
            MONITOR_DEFAULTTOPRIMARY => self.primary_monitor().map_or(0, |m| m.handle),
            MONITOR_DEFAULTTONEAREST => self
                .monitors
                .iter()
                .min_by_key(|m| m.rc_monitor.distance_sq_to_rect(&rect))
                .map_or(0, |m| m.handle),
            _ => 0,
        }
    }

    /// Implements `MonitorFromWindow`.
    pub fn monitor_from_window(&self, hwnd: Hwnd, flags: u32) -> Hmonitor {
        match self.get_window_rect(hwnd) {
            Some(rect) => self.monitor_from_rect(rect, flags),
            None => match flags {
                MONITOR_DEFAULTTOPRIMARY | MONITOR_DEFAULTTONEAREST => {
                    self.primary_monitor().map_or(0, |m| m.handle)
                }
                _ => 0,
            },
        }
    }

    /// Implements `GetMonitorInfoW`.
    pub fn get_monitor_info_w(&self, hmon: Hmonitor) -> Option<MonitorInfo> {
        self.monitors.iter().find(|m| m.handle == hmon).cloned()
    }

    /// Implements `EnumDisplayMonitors`.
    pub fn enum_display_monitors<F>(&self, clip_rect: Option<Rect>, mut callback: F) -> bool
    where
        F: FnMut(Hmonitor, Rect) -> bool,
    {
        for m in &self.monitors {
            let visible_rect = match clip_rect {
                Some(clip) => match m.rc_monitor.intersect(&clip) {
                    Some(inter) => inter,
                    None => continue,
                },
                None => m.rc_monitor,
            };
            if !callback(m.handle, visible_rect) {
                return false;
            }
        }
        true
    }
}
