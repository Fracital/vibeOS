//! Exact 1:1 Rust port of `dwm_win31.c` (Windows 3.1 / 3.11 `USER.EXE` window manager).
//!
//! Models authentic Windows 3.1 / 3.11 desktop window management:
//! - Solid `#000080` active titlebar with centered caption text (`#FFFFFF` inactive)
//! - Left `[-]` system menu box (`18x19` px; no right-side close button)
//! - Right down-triangle minimize and up-triangle maximize/restore buttons (`18x19` px)
//! - 3px resizable border frame with 1px black outer outline and `#C0C0C0` fill
//! - `TileHorizontally` (`MDITILE_HORIZONTAL`), `TileVertically` (`MDITILE_VERTICAL`),
//!   and `Cascade` (`CascadeWindows`)
//! - Wireframe drag outline (3px XOR outline committed on drop, client untouched mid-drag)
//! - Minimized desktop icon parking along the bottom workarea edge (no taskbar)
//! - Magnetic border docking (`<= 8px`) to workarea and sibling window edges
//! - Automatic adjacent-border split-screen detection (`<= 8px`) and synchronized
//!   divider drag resizing both paired windows in lockstep within min-size and workarea bounds.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// 1:1 constants from dwm_win31.c
// ---------------------------------------------------------------------------

pub const DWM_WIN31_CORNER_RADIUS_PX: i32 = 0;
pub const DWM_WIN31_BORDER_WIDTH_PX: i32 = 3;
pub const DWM_WIN31_OUTER_OUTLINE_PX: i32 = 1;
pub const DWM_WIN31_TITLEBAR_HEIGHT_PX: i32 = 19;
pub const DWM_WIN31_SYS_MENU_BTN_WIDTH_PX: i32 = 18;
pub const DWM_WIN31_SYS_MENU_BTN_HEIGHT_PX: i32 = 19;
pub const DWM_WIN31_CAPTION_BTN_WIDTH_PX: i32 = 18;
pub const DWM_WIN31_CAPTION_BTN_HEIGHT_PX: i32 = 19;
pub const DWM_WIN31_WIREFRAME_WIDTH_PX: i32 = 3;
pub const DWM_WIN31_CASCADE_STEP_X_PX: i32 = 22;
pub const DWM_WIN31_CASCADE_STEP_Y_PX: i32 = 22;
pub const DWM_WIN31_ICON_SIZE_PX: i32 = 32;
pub const DWM_WIN31_ICON_CELL_WIDTH_PX: i32 = 75;
pub const DWM_WIN31_ICON_CELL_HEIGHT_PX: i32 = 75;
pub const DWM_WIN31_SPLIT_TOLERANCE_PX: i32 = 8;
pub const DWM_WIN31_MAGNETIC_DOCK_PX: i32 = 8;
pub const DWM_WIN31_DIVIDER_HIT_HALF_PX: i32 = 6;
pub const DWM_WIN31_DEFAULT_MIN_WIDTH_PX: i32 = 112;
pub const DWM_WIN31_DEFAULT_MIN_HEIGHT_PX: i32 = 48;

/// Classic Windows 3.1 RGBA8 colors (`0xRRGGBBAA`).
pub const DWM_WIN31_ACTIVE_TITLE_RGBA: u32 = 0x0000_80FF; // Solid #000080 navy
pub const DWM_WIN31_ACTIVE_TEXT_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF white
pub const DWM_WIN31_INACTIVE_TITLE_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF white
pub const DWM_WIN31_INACTIVE_TEXT_RGBA: u32 = 0x0000_00FF; // #000000 black
pub const DWM_WIN31_OUTER_OUTLINE_RGBA: u32 = 0x0000_00FF; // #000000 black
pub const DWM_WIN31_BORDER_FILL_RGBA: u32 = 0xC0C0_C0FF; // #C0C0C0 silver
pub const DWM_WIN31_BUTTON_FACE_RGBA: u32 = 0xC0C0_C0FF; // #C0C0C0 silver
pub const DWM_WIN31_BUTTON_HIGHLIGHT_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF white
pub const DWM_WIN31_BUTTON_SHADOW_RGBA: u32 = 0x8080_80FF; // #808080 dark gray
pub const DWM_WIN31_DESKTOP_BG_RGBA: u32 = 0xC0C0_C0FF; // #C0C0C0 default

// ---------------------------------------------------------------------------
// Geometry & frame metrics
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Win31Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Win31Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn from_ltrb(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            x: left,
            y: top,
            width: if right > left { right - left } else { 0 },
            height: if bottom > top { bottom - top } else { 0 },
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31FrameMetrics {
    pub corner_radius: i32,
    pub border_width: i32,
    pub outer_outline_width: i32,
    pub titlebar_height: i32,
    pub sys_menu_btn_width: i32,
    pub sys_menu_btn_height: i32,
    pub caption_btn_width: i32,
    pub caption_btn_height: i32,
    pub wireframe_width: i32,
    pub cascade_step_x: i32,
    pub cascade_step_y: i32,
    pub icon_size: i32,
    pub icon_cell_width: i32,
    pub icon_cell_height: i32,
    pub split_tolerance: i32,
    pub magnetic_dock_threshold: i32,
    pub active_title_rgba: u32,
    pub active_text_rgba: u32,
    pub inactive_title_rgba: u32,
    pub inactive_text_rgba: u32,
    pub outer_outline_rgba: u32,
    pub border_fill_rgba: u32,
    pub caption_centered: bool,
    pub has_right_close_button: bool,
}

impl Default for Win31FrameMetrics {
    fn default() -> Self {
        Self::authentic()
    }
}

impl Win31FrameMetrics {
    pub const fn authentic() -> Self {
        Self {
            corner_radius: DWM_WIN31_CORNER_RADIUS_PX,
            border_width: DWM_WIN31_BORDER_WIDTH_PX,
            outer_outline_width: DWM_WIN31_OUTER_OUTLINE_PX,
            titlebar_height: DWM_WIN31_TITLEBAR_HEIGHT_PX,
            sys_menu_btn_width: DWM_WIN31_SYS_MENU_BTN_WIDTH_PX,
            sys_menu_btn_height: DWM_WIN31_SYS_MENU_BTN_HEIGHT_PX,
            caption_btn_width: DWM_WIN31_CAPTION_BTN_WIDTH_PX,
            caption_btn_height: DWM_WIN31_CAPTION_BTN_HEIGHT_PX,
            wireframe_width: DWM_WIN31_WIREFRAME_WIDTH_PX,
            cascade_step_x: DWM_WIN31_CASCADE_STEP_X_PX,
            cascade_step_y: DWM_WIN31_CASCADE_STEP_Y_PX,
            icon_size: DWM_WIN31_ICON_SIZE_PX,
            icon_cell_width: DWM_WIN31_ICON_CELL_WIDTH_PX,
            icon_cell_height: DWM_WIN31_ICON_CELL_HEIGHT_PX,
            split_tolerance: DWM_WIN31_SPLIT_TOLERANCE_PX,
            magnetic_dock_threshold: DWM_WIN31_MAGNETIC_DOCK_PX,
            active_title_rgba: DWM_WIN31_ACTIVE_TITLE_RGBA,
            active_text_rgba: DWM_WIN31_ACTIVE_TEXT_RGBA,
            inactive_title_rgba: DWM_WIN31_INACTIVE_TITLE_RGBA,
            inactive_text_rgba: DWM_WIN31_INACTIVE_TEXT_RGBA,
            outer_outline_rgba: DWM_WIN31_OUTER_OUTLINE_RGBA,
            border_fill_rgba: DWM_WIN31_BORDER_FILL_RGBA,
            caption_centered: true,
            has_right_close_button: false,
        }
    }
}

// ---------------------------------------------------------------------------
// Window, layout, chrome, wireframe, icon parking, and split-divider types
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31WindowState {
    Normal,
    Minimized,
    Maximized,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31TileMode {
    /// `MDITILE_HORIZONTAL`: stacked horizontal rows across the workarea.
    TileHorizontally,
    /// `MDITILE_VERTICAL`: side-by-side vertical columns across the workarea.
    TileVertically,
    /// `CascadeWindows`: staggered diagonal overlap with 22px step.
    Cascade,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31SplitAxis {
    /// Left | Right shared vertical border.
    Vertical,
    /// Top / Bottom shared horizontal border.
    Horizontal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31WireframeDragMode {
    Move,
    ResizeLeft,
    ResizeRight,
    ResizeTop,
    ResizeBottom,
    ResizeTopLeft,
    ResizeTopRight,
    ResizeBottomLeft,
    ResizeBottomRight,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31ChromeHitTest {
    None,
    Client,
    Caption,
    /// Left `[-]` system menu box (single-click opens menu, double-click closes).
    SysMenuBox,
    /// Right down-triangle minimize button.
    MinimizeButton,
    /// Right up-triangle (or double-arrow when maximized) button.
    MaximizeButton,
    BorderLeft,
    BorderRight,
    BorderTop,
    BorderBottom,
    CornerTopLeft,
    CornerTopRight,
    CornerBottomLeft,
    CornerBottomRight,
    SharedDivider,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31ChromeRects {
    pub sys_menu_box: Option<Win31Rect>,
    pub caption_bar: Win31Rect,
    pub minimize_button: Option<Win31Rect>,
    pub maximize_button: Option<Win31Rect>,
    pub client_area: Win31Rect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win31Window {
    pub hwnd: u32,
    pub title: String,
    pub rect: Win31Rect,
    pub restore_rect: Win31Rect,
    pub min_width: i32,
    pub min_height: i32,
    pub state: Win31WindowState,
    pub visible: bool,
    pub active: bool,
    pub has_sys_menu: bool,
    pub has_min_box: bool,
    pub has_max_box: bool,
    pub resizable: bool,
    pub z_order: i32,
    pub icon_slot: Option<usize>,
    pub icon_pos: Option<(i32, i32)>,
}

impl Win31Window {
    pub fn new(hwnd: u32, title: impl Into<String>, rect: Win31Rect) -> Self {
        Self {
            hwnd,
            title: title.into(),
            rect,
            restore_rect: rect,
            min_width: DWM_WIN31_DEFAULT_MIN_WIDTH_PX,
            min_height: DWM_WIN31_DEFAULT_MIN_HEIGHT_PX,
            state: Win31WindowState::Normal,
            visible: true,
            active: false,
            has_sys_menu: true,
            has_min_box: true,
            has_max_box: true,
            resizable: true,
            z_order: 0,
            icon_slot: None,
            icon_pos: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31SplitPair {
    /// Left window (`Vertical`) or Top window (`Horizontal`).
    pub primary_hwnd: u32,
    /// Right window (`Vertical`) or Bottom window (`Horizontal`).
    pub secondary_hwnd: u32,
    pub axis: Win31SplitAxis,
    /// X coordinate for `Vertical`, Y coordinate for `Horizontal`.
    pub divider_pos: i32,
    /// Start of the shared perpendicular overlap.
    pub span_start: i32,
    /// End of the shared perpendicular overlap.
    pub span_end: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31WireframeDrag {
    pub hwnd: u32,
    pub mode: Win31WireframeDragMode,
    pub origin_rect: Win31Rect,
    pub outline_rect: Win31Rect,
    pub anchor_x: i32,
    pub anchor_y: i32,
    pub border_width: i32,
    pub active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31DividerDrag {
    pub pair: Win31SplitPair,
    pub initial_primary_rect: Win31Rect,
    pub initial_secondary_rect: Win31Rect,
    pub current_divider_pos: i32,
    pub active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31ParkedIcon {
    pub hwnd: u32,
    pub slot_index: usize,
    pub icon_rect: Win31Rect,
    pub label_rect: Win31Rect,
}

// ---------------------------------------------------------------------------
// DwmWin31Compositor (USER.EXE window manager state machine)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct DwmWin31Compositor {
    workarea: Win31Rect,
    metrics: Win31FrameMetrics,
    windows: BTreeMap<u32, Win31Window>,
    next_z_order: i32,
    wireframe_drag: Option<Win31WireframeDrag>,
    divider_drag: Option<Win31DividerDrag>,
}

impl DwmWin31Compositor {
    pub fn new(workarea: Win31Rect) -> Self {
        Self {
            workarea,
            metrics: Win31FrameMetrics::authentic(),
            windows: BTreeMap::new(),
            next_z_order: 1,
            wireframe_drag: None,
            divider_drag: None,
        }
    }

    pub const fn frame_metrics(&self) -> Win31FrameMetrics {
        self.metrics
    }

    pub const fn workarea(&self) -> Win31Rect {
        self.workarea
    }

    pub fn set_workarea(&mut self, workarea: Win31Rect) {
        self.workarea = workarea;
        self.arrange_iconic_windows();
    }

    pub fn add_window(&mut self, mut window: Win31Window) {
        if window.z_order == 0 {
            window.z_order = self.next_z_order;
            self.next_z_order += 1;
        } else if window.z_order >= self.next_z_order {
            self.next_z_order = window.z_order + 1;
        }
        let hwnd = window.hwnd;
        let was_active = window.active;
        self.windows.insert(hwnd, window);
        if was_active {
            self.set_active(hwnd);
        }
    }

    pub fn remove_window(&mut self, hwnd: u32) -> Option<Win31Window> {
        if self
            .wireframe_drag
            .as_ref()
            .is_some_and(|d| d.hwnd == hwnd)
        {
            self.wireframe_drag = None;
        }
        if self.divider_drag.as_ref().is_some_and(|d| {
            d.pair.primary_hwnd == hwnd || d.pair.secondary_hwnd == hwnd
        }) {
            self.divider_drag = None;
        }
        let removed = self.windows.remove(&hwnd);
        if removed.as_ref().is_some_and(|w| w.state == Win31WindowState::Minimized) {
            self.arrange_iconic_windows();
        }
        removed
    }

    pub fn window(&self, hwnd: u32) -> Option<&Win31Window> {
        self.windows.get(&hwnd)
    }

    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut Win31Window> {
        self.windows.get_mut(&hwnd)
    }

    pub fn windows(&self) -> impl Iterator<Item = &Win31Window> {
        self.windows.values()
    }

    pub fn set_active(&mut self, hwnd: u32) -> bool {
        if !self.windows.contains_key(&hwnd) {
            return false;
        }
        for win in self.windows.values_mut() {
            win.active = win.hwnd == hwnd;
        }
        if let Some(win) = self.windows.get_mut(&hwnd) {
            win.z_order = self.next_z_order;
            self.next_z_order += 1;
        }
        true
    }

    // -----------------------------------------------------------------------
    // Maximize, Minimize (Desktop Icon Parking), and Restore
    // -----------------------------------------------------------------------

    pub fn maximize_window(&mut self, hwnd: u32) -> bool {
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        if win.state == Win31WindowState::Normal {
            win.restore_rect = win.rect;
        }
        win.state = Win31WindowState::Maximized;
        win.icon_slot = None;
        win.icon_pos = None;
        win.rect = self.workarea;
        self.set_active(hwnd);
        self.arrange_iconic_windows();
        true
    }

    pub fn restore_window(&mut self, hwnd: u32) -> bool {
        let was_minimized = match self.windows.get_mut(&hwnd) {
            Some(win) => {
                let min = win.state == Win31WindowState::Minimized;
                win.state = Win31WindowState::Normal;
                win.rect = win.restore_rect;
                win.icon_slot = None;
                win.icon_pos = None;
                min
            }
            None => return false,
        };
        self.set_active(hwnd);
        if was_minimized {
            self.arrange_iconic_windows();
        }
        true
    }

    /// Minimizes a window to a parked desktop icon along the bottom of the
    /// workarea (Windows 3.1 has no taskbar).
    pub fn minimize_window(&mut self, hwnd: u32) -> Option<Win31ParkedIcon> {
        let win = self.windows.get_mut(&hwnd)?;
        if win.state == Win31WindowState::Normal {
            win.restore_rect = win.rect;
        }
        win.state = Win31WindowState::Minimized;
        win.active = false;
        self.arrange_iconic_windows();
        self.parked_icons().into_iter().find(|icon| icon.hwnd == hwnd)
    }

    /// Recomputes deterministic icon slots for all minimized windows along the
    /// bottom edge of the desktop workarea (`USER.EXE ArrangeIconicWindows`).
    pub fn arrange_iconic_windows(&mut self) -> Vec<Win31ParkedIcon> {
        let mut minimized_hwnds: Vec<u32> = self
            .windows
            .values()
            .filter(|w| w.visible && w.state == Win31WindowState::Minimized)
            .map(|w| w.hwnd)
            .collect();
        minimized_hwnds.sort_unstable();

        let mut parked = Vec::with_capacity(minimized_hwnds.len());
        for (slot_index, hwnd) in minimized_hwnds.into_iter().enumerate() {
            let (ix, iy) = compute_icon_slot_pos(self.workarea, slot_index as i32);
            if let Some(win) = self.windows.get_mut(&hwnd) {
                win.icon_slot = Some(slot_index);
                win.icon_pos = Some((ix, iy));
            }
            let icon_rect = Win31Rect::new(ix, iy, self.metrics.icon_size, self.metrics.icon_size);
            let label_rect = Win31Rect::new(
                ix - (self.metrics.icon_cell_width - self.metrics.icon_size) / 2,
                iy + self.metrics.icon_size + 4,
                self.metrics.icon_cell_width,
                16,
            );
            parked.push(Win31ParkedIcon {
                hwnd,
                slot_index,
                icon_rect,
                label_rect,
            });
        }
        parked
    }

    pub fn parked_icons(&self) -> Vec<Win31ParkedIcon> {
        let mut icons: Vec<Win31ParkedIcon> = self
            .windows
            .values()
            .filter(|w| w.visible && w.state == Win31WindowState::Minimized)
            .filter_map(|w| {
                let slot_index = w.icon_slot?;
                let (ix, iy) = w.icon_pos?;
                let icon_rect =
                    Win31Rect::new(ix, iy, self.metrics.icon_size, self.metrics.icon_size);
                let label_rect = Win31Rect::new(
                    ix - (self.metrics.icon_cell_width - self.metrics.icon_size) / 2,
                    iy + self.metrics.icon_size + 4,
                    self.metrics.icon_cell_width,
                    16,
                );
                Some(Win31ParkedIcon {
                    hwnd: w.hwnd,
                    slot_index,
                    icon_rect,
                    label_rect,
                })
            })
            .collect();
        icons.sort_by_key(|i| i.slot_index);
        icons
    }

    /// Returns the effective workarea available for tiling/cascading: reserves
    /// the bottom icon parking strip when minimized icons are present.
    pub fn effective_layout_area(&self) -> Win31Rect {
        let parked_count = self
            .windows
            .values()
            .filter(|w| w.visible && w.state == Win31WindowState::Minimized)
            .count();
        if parked_count == 0 {
            return self.workarea;
        }
        let cols = (self.workarea.width / self.metrics.icon_cell_width).max(1) as usize;
        let rows = (parked_count + cols - 1) / cols;
        let reserved_h = (rows as i32) * self.metrics.icon_cell_height;
        let avail_h = (self.workarea.height - reserved_h).max(self.metrics.titlebar_height * 2);
        Win31Rect::new(self.workarea.x, self.workarea.y, self.workarea.width, avail_h)
    }

    // -----------------------------------------------------------------------
    // Authentic Windows 3.1 Chrome Geometry & Hit Testing
    // -----------------------------------------------------------------------

    /// Computes exact Windows 3.1 chrome sub-rectangles for a window:
    /// left `[-]` system menu box, centered caption bar, right down-triangle
    /// minimize button, right up-triangle maximize button, and client area.
    pub fn chrome_rects(&self, hwnd: u32) -> Option<Win31ChromeRects> {
        let win = self.windows.get(&hwnd)?;
        let r = win.rect;
        let bw = if win.state == Win31WindowState::Maximized {
            0
        } else {
            self.metrics.border_width
        };
        let inner_x = r.x + bw;
        let inner_y = r.y + bw;
        let inner_w = (r.width - bw * 2).max(0);
        let inner_h = (r.height - bw * 2).max(0);
        let tb_h = self.metrics.titlebar_height.min(inner_h);

        let sys_menu_box = if win.has_sys_menu {
            Some(Win31Rect::new(
                inner_x,
                inner_y,
                self.metrics.sys_menu_btn_width.min(inner_w),
                tb_h,
            ))
        } else {
            None
        };

        let mut right_edge = inner_x + inner_w;
        let maximize_button = if win.has_max_box {
            let w = self.metrics.caption_btn_width.min(inner_w);
            right_edge -= w;
            Some(Win31Rect::new(right_edge, inner_y, w, tb_h))
        } else {
            None
        };

        let minimize_button = if win.has_min_box {
            let w = self.metrics.caption_btn_width.min((right_edge - inner_x).max(0));
            right_edge -= w;
            Some(Win31Rect::new(right_edge, inner_y, w, tb_h))
        } else {
            None
        };

        let caption_left = sys_menu_box.map_or(inner_x, |b| b.right());
        let caption_bar = Win31Rect::from_ltrb(caption_left, inner_y, right_edge, inner_y + tb_h);
        let client_area = Win31Rect::new(
            inner_x,
            inner_y + tb_h,
            inner_w,
            (inner_h - tb_h).max(0),
        );

        Some(Win31ChromeRects {
            sys_menu_box,
            caption_bar,
            minimize_button,
            maximize_button,
            client_area,
        })
    }

    pub fn hit_test_window_chrome(&self, hwnd: u32, px: i32, py: i32) -> Win31ChromeHitTest {
        let Some(win) = self.windows.get(&hwnd) else {
            return Win31ChromeHitTest::None;
        };
        if !win.visible || win.state == Win31WindowState::Minimized || !win.rect.contains_point(px, py)
        {
            return Win31ChromeHitTest::None;
        }

        // Check 3px resize border & corner notches on normal resizable windows.
        if win.state == Win31WindowState::Normal && win.resizable {
            let bw = self.metrics.border_width;
            let corner_zone = self.metrics.titlebar_height + bw;
            let on_left = px < win.rect.x + bw;
            let on_right = px >= win.rect.right() - bw;
            let on_top = py < win.rect.y + bw;
            let on_bottom = py >= win.rect.bottom() - bw;

            if on_left || on_right || on_top || on_bottom {
                let near_top = py < win.rect.y + corner_zone;
                let near_bottom = py >= win.rect.bottom() - corner_zone;
                let near_left = px < win.rect.x + corner_zone;
                let near_right = px >= win.rect.right() - corner_zone;

                if (on_left && near_top) || (on_top && near_left) {
                    return Win31ChromeHitTest::CornerTopLeft;
                }
                if (on_right && near_top) || (on_top && near_right) {
                    return Win31ChromeHitTest::CornerTopRight;
                }
                if (on_left && near_bottom) || (on_bottom && near_left) {
                    return Win31ChromeHitTest::CornerBottomLeft;
                }
                if (on_right && near_bottom) || (on_bottom && near_right) {
                    return Win31ChromeHitTest::CornerBottomRight;
                }
                if on_left {
                    return Win31ChromeHitTest::BorderLeft;
                }
                if on_right {
                    return Win31ChromeHitTest::BorderRight;
                }
                if on_top {
                    return Win31ChromeHitTest::BorderTop;
                }
                return Win31ChromeHitTest::BorderBottom;
            }
        }

        if let Some(rects) = self.chrome_rects(hwnd) {
            if rects.sys_menu_box.is_some_and(|r| r.contains_point(px, py)) {
                return Win31ChromeHitTest::SysMenuBox;
            }
            if rects
                .maximize_button
                .is_some_and(|r| r.contains_point(px, py))
            {
                return Win31ChromeHitTest::MaximizeButton;
            }
            if rects
                .minimize_button
                .is_some_and(|r| r.contains_point(px, py))
            {
                return Win31ChromeHitTest::MinimizeButton;
            }
            if rects.caption_bar.contains_point(px, py) {
                return Win31ChromeHitTest::Caption;
            }
            if rects.client_area.contains_point(px, py) {
                return Win31ChromeHitTest::Client;
            }
        }

        Win31ChromeHitTest::None
    }

    // -----------------------------------------------------------------------
    // USER.EXE TileHorizontally, TileVertically, and Cascade
    // -----------------------------------------------------------------------

    fn layout_candidate_hwnds(&self) -> Vec<u32> {
        let mut items: Vec<(i32, u32)> = self
            .windows
            .values()
            .filter(|w| w.visible && w.state != Win31WindowState::Minimized)
            .map(|w| (w.z_order, w.hwnd))
            .collect();
        items.sort_by_key(|&(z, hwnd)| (z, hwnd));
        items.into_iter().map(|(_, hwnd)| hwnd).collect()
    }

    /// `USER.EXE TileWindows(..., MDITILE_HORIZONTAL)`: stacks visible
    /// non-minimized windows in horizontal rows across the effective workarea.
    pub fn tile_horizontally(&mut self) -> Vec<(u32, Win31Rect)> {
        self.apply_layout(Win31TileMode::TileHorizontally)
    }

    /// `USER.EXE TileWindows(..., MDITILE_VERTICAL)`: places visible
    /// non-minimized windows side-by-side in vertical columns.
    pub fn tile_vertically(&mut self) -> Vec<(u32, Win31Rect)> {
        self.apply_layout(Win31TileMode::TileVertically)
    }

    /// `USER.EXE CascadeWindows`: staggers visible non-minimized windows
    /// diagonally by `(22px, 22px)`.
    pub fn cascade(&mut self) -> Vec<(u32, Win31Rect)> {
        self.apply_layout(Win31TileMode::Cascade)
    }

    pub fn apply_layout(&mut self, mode: Win31TileMode) -> Vec<(u32, Win31Rect)> {
        let hwnds = self.layout_candidate_hwnds();
        let count = hwnds.len() as i32;
        if count == 0 {
            return Vec::new();
        }
        let area = self.effective_layout_area();
        let mut results = Vec::with_capacity(hwnds.len());

        for (idx, hwnd) in hwnds.into_iter().enumerate() {
            let rect = match mode {
                Win31TileMode::TileHorizontally | Win31TileMode::TileVertically => {
                    compute_tile_rect(area, mode, idx as i32, count)
                }
                Win31TileMode::Cascade => compute_cascade_rect(area, idx as i32),
            };
            if let Some(win) = self.windows.get_mut(&hwnd) {
                win.state = Win31WindowState::Normal;
                win.rect = rect;
                win.restore_rect = rect;
                win.icon_slot = None;
                win.icon_pos = None;
                win.z_order = self.next_z_order;
                self.next_z_order += 1;
            }
            results.push((hwnd, rect));
        }

        if let Some(&(top_hwnd, _)) = results.last() {
            for win in self.windows.values_mut() {
                win.active = win.hwnd == top_hwnd;
            }
        }
        results
    }

    // -----------------------------------------------------------------------
    // Wireframe Drag Outline & Magnetic Border Docking
    // -----------------------------------------------------------------------

    /// Begins a Windows 3.1 XOR wireframe move or resize operation.
    /// The window's live `rect` remains unchanged until `commit_wireframe_drag`.
    pub fn begin_wireframe_drag(
        &mut self,
        hwnd: u32,
        mode: Win31WireframeDragMode,
        cursor_x: i32,
        cursor_y: i32,
    ) -> Option<Win31WireframeDrag> {
        let win = self.windows.get(&hwnd)?;
        if !win.visible || win.state != Win31WindowState::Normal {
            return None;
        }
        if mode != Win31WireframeDragMode::Move && !win.resizable {
            return None;
        }
        let drag = Win31WireframeDrag {
            hwnd,
            mode,
            origin_rect: win.rect,
            outline_rect: win.rect,
            anchor_x: cursor_x,
            anchor_y: cursor_y,
            border_width: self.metrics.wireframe_width,
            active: true,
        };
        self.wireframe_drag = Some(drag);
        Some(drag)
    }

    /// Updates the XOR wireframe outline with magnetic border docking applied.
    pub fn update_wireframe_drag(&mut self, cursor_x: i32, cursor_y: i32) -> Option<Win31Rect> {
        let drag = self.wireframe_drag?;
        if !drag.active {
            return None;
        }
        let win = self.windows.get(&drag.hwnd)?;
        let dx = cursor_x - drag.anchor_x;
        let dy = cursor_y - drag.anchor_y;
        let orig = drag.origin_rect;
        let min_w = win.min_width;
        let min_h = win.min_height;

        let candidate = match drag.mode {
            Win31WireframeDragMode::Move => {
                Win31Rect::new(orig.x + dx, orig.y + dy, orig.width, orig.height)
            }
            Win31WireframeDragMode::ResizeLeft => {
                let new_left = (orig.x + dx).min(orig.right() - min_w);
                Win31Rect::from_ltrb(new_left, orig.y, orig.right(), orig.bottom())
            }
            Win31WireframeDragMode::ResizeRight => {
                let new_right = (orig.right() + dx).max(orig.x + min_w);
                Win31Rect::from_ltrb(orig.x, orig.y, new_right, orig.bottom())
            }
            Win31WireframeDragMode::ResizeTop => {
                let new_top = (orig.y + dy).min(orig.bottom() - min_h);
                Win31Rect::from_ltrb(orig.x, new_top, orig.right(), orig.bottom())
            }
            Win31WireframeDragMode::ResizeBottom => {
                let new_bottom = (orig.bottom() + dy).max(orig.y + min_h);
                Win31Rect::from_ltrb(orig.x, orig.y, orig.right(), new_bottom)
            }
            Win31WireframeDragMode::ResizeTopLeft => {
                let new_left = (orig.x + dx).min(orig.right() - min_w);
                let new_top = (orig.y + dy).min(orig.bottom() - min_h);
                Win31Rect::from_ltrb(new_left, new_top, orig.right(), orig.bottom())
            }
            Win31WireframeDragMode::ResizeTopRight => {
                let new_right = (orig.right() + dx).max(orig.x + min_w);
                let new_top = (orig.y + dy).min(orig.bottom() - min_h);
                Win31Rect::from_ltrb(orig.x, new_top, new_right, orig.bottom())
            }
            Win31WireframeDragMode::ResizeBottomLeft => {
                let new_left = (orig.x + dx).min(orig.right() - min_w);
                let new_bottom = (orig.bottom() + dy).max(orig.y + min_h);
                Win31Rect::from_ltrb(new_left, orig.y, orig.right(), new_bottom)
            }
            Win31WireframeDragMode::ResizeBottomRight => {
                let new_right = (orig.right() + dx).max(orig.x + min_w);
                let new_bottom = (orig.bottom() + dy).max(orig.y + min_h);
                Win31Rect::from_ltrb(orig.x, orig.y, new_right, new_bottom)
            }
        };

        let docked = self.apply_magnetic_docking(drag.hwnd, drag.mode, candidate);
        if let Some(active_drag) = self.wireframe_drag.as_mut() {
            active_drag.outline_rect = docked;
        }
        Some(docked)
    }

    /// Commits the wireframe outline rect to the window and ends the drag.
    pub fn commit_wireframe_drag(&mut self) -> Option<Win31Rect> {
        let drag = self.wireframe_drag.take()?;
        let final_rect = drag.outline_rect;
        if let Some(win) = self.windows.get_mut(&drag.hwnd) {
            win.rect = final_rect;
            win.restore_rect = final_rect;
        }
        Some(final_rect)
    }

    /// Cancels the active wireframe drag without altering the window's rect.
    pub fn cancel_wireframe_drag(&mut self) -> bool {
        self.wireframe_drag.take().is_some()
    }

    pub fn wireframe_outline(&self) -> Option<Win31Rect> {
        self.wireframe_drag
            .filter(|d| d.active)
            .map(|d| d.outline_rect)
    }

    /// Magnetic border docking: snaps `candidate` edges flush against workarea
    /// boundaries or other visible normal window borders within `<= 8px`.
    pub fn apply_magnetic_docking(
        &self,
        hwnd: u32,
        mode: Win31WireframeDragMode,
        candidate: Win31Rect,
    ) -> Win31Rect {
        let thresh = self.metrics.magnetic_dock_threshold;
        let wa = self.workarea;
        let mut r = candidate;

        if mode == Win31WireframeDragMode::Move {
            let mut best_dx: Option<i32> = None;
            let mut best_dy: Option<i32> = None;

            let mut consider_dx = |delta: i32| {
                if delta.abs() <= thresh
                    && best_dx.is_none_or(|cur| delta.abs() < cur.abs())
                {
                    best_dx = Some(delta);
                }
            };
            let mut consider_dy = |delta: i32| {
                if delta.abs() <= thresh
                    && best_dy.is_none_or(|cur| delta.abs() < cur.abs())
                {
                    best_dy = Some(delta);
                }
            };

            // Workarea edges
            consider_dx(wa.x - r.x);
            consider_dx(wa.right() - r.right());
            consider_dy(wa.y - r.y);
            consider_dy(wa.bottom() - r.bottom());

            // Sibling visible normal window borders
            for other in self.windows.values() {
                if other.hwnd == hwnd
                    || !other.visible
                    || other.state != Win31WindowState::Normal
                {
                    continue;
                }
                let o = other.rect;
                let y_overlap = r.y < o.bottom() + thresh && r.bottom() > o.y - thresh;
                let x_overlap = r.x < o.right() + thresh && r.right() > o.x - thresh;

                if y_overlap {
                    // Flush left-to-right or right-to-left, plus aligned edges
                    consider_dx(o.right() - r.x);
                    consider_dx(o.x - r.right());
                    consider_dx(o.x - r.x);
                    consider_dx(o.right() - r.right());
                }
                if x_overlap {
                    // Flush top-to-bottom or bottom-to-top, plus aligned edges
                    consider_dy(o.bottom() - r.y);
                    consider_dy(o.y - r.bottom());
                    consider_dy(o.y - r.y);
                    consider_dy(o.bottom() - r.bottom());
                }
            }

            if let Some(dx) = best_dx {
                r.x += dx;
            }
            if let Some(dy) = best_dy {
                r.y += dy;
            }
            return r;
        }

        // Resize mode: dock only the actively dragged edge(s)
        let (min_w, min_h) = self
            .windows
            .get(&hwnd)
            .map_or((DWM_WIN31_DEFAULT_MIN_WIDTH_PX, DWM_WIN31_DEFAULT_MIN_HEIGHT_PX), |w| {
                (w.min_width, w.min_height)
            });

        let mut left = r.x;
        let mut top = r.y;
        let mut right = r.right();
        let mut bottom = r.bottom();

        let resize_left = matches!(
            mode,
            Win31WireframeDragMode::ResizeLeft
                | Win31WireframeDragMode::ResizeTopLeft
                | Win31WireframeDragMode::ResizeBottomLeft
        );
        let resize_right = matches!(
            mode,
            Win31WireframeDragMode::ResizeRight
                | Win31WireframeDragMode::ResizeTopRight
                | Win31WireframeDragMode::ResizeBottomRight
        );
        let resize_top = matches!(
            mode,
            Win31WireframeDragMode::ResizeTop
                | Win31WireframeDragMode::ResizeTopLeft
                | Win31WireframeDragMode::ResizeTopRight
        );
        let resize_bottom = matches!(
            mode,
            Win31WireframeDragMode::ResizeBottom
                | Win31WireframeDragMode::ResizeBottomLeft
                | Win31WireframeDragMode::ResizeBottomRight
        );

        let mut snap_x_targets = vec![wa.x, wa.right()];
        let mut snap_y_targets = vec![wa.y, wa.bottom()];
        for other in self.windows.values() {
            if other.hwnd == hwnd
                || !other.visible
                || other.state != Win31WindowState::Normal
            {
                continue;
            }
            let o = other.rect;
            if top < o.bottom() + thresh && bottom > o.y - thresh {
                snap_x_targets.push(o.x);
                snap_x_targets.push(o.right());
            }
            if left < o.right() + thresh && right > o.x - thresh {
                snap_y_targets.push(o.y);
                snap_y_targets.push(o.bottom());
            }
        }

        if resize_left {
            if let Some(target) = nearest_within(left, &snap_x_targets, thresh) {
                if right - target >= min_w {
                    left = target;
                }
            }
        }
        if resize_right {
            if let Some(target) = nearest_within(right, &snap_x_targets, thresh) {
                if target - left >= min_w {
                    right = target;
                }
            }
        }
        if resize_top {
            if let Some(target) = nearest_within(top, &snap_y_targets, thresh) {
                if bottom - target >= min_h {
                    top = target;
                }
            }
        }
        if resize_bottom {
            if let Some(target) = nearest_within(bottom, &snap_y_targets, thresh) {
                if target - top >= min_h {
                    bottom = target;
                }
            }
        }

        Win31Rect::from_ltrb(left, top, right, bottom)
    }

    // -----------------------------------------------------------------------
    // Automatic Adjacent-Border Split-Screen Detection & Synchronized Divider Drag
    // -----------------------------------------------------------------------

    /// Detects all adjacent-border split pairs among visible normal windows
    /// whose borders touch within `<= 8px` (`DWM_WIN31_SPLIT_TOLERANCE_PX`).
    pub fn detect_split_pairs(&self) -> Vec<Win31SplitPair> {
        let wins: Vec<&Win31Window> = self
            .windows
            .values()
            .filter(|w| w.visible && w.state == Win31WindowState::Normal)
            .collect();
        let mut pairs = Vec::new();
        for i in 0..wins.len() {
            for j in (i + 1)..wins.len() {
                if let Some(pair) =
                    detect_shared_border(wins[i], wins[j], self.metrics.split_tolerance)
                {
                    pairs.push(pair);
                }
            }
        }
        pairs
    }

    /// Hit-tests cursor `(px, py)` against all detected adjacent split borders.
    pub fn hit_test_split_divider(&self, px: i32, py: i32) -> Option<Win31SplitPair> {
        let half = DWM_WIN31_DIVIDER_HIT_HALF_PX;
        self.detect_split_pairs().into_iter().find(|pair| match pair.axis {
            Win31SplitAxis::Vertical => {
                (px - pair.divider_pos).abs() <= half
                    && py >= pair.span_start
                    && py <= pair.span_end
            }
            Win31SplitAxis::Horizontal => {
                (py - pair.divider_pos).abs() <= half
                    && px >= pair.span_start
                    && px <= pair.span_end
            }
        })
    }

    /// Begins a synchronized divider drag if `(px, py)` hits a shared split border.
    pub fn begin_divider_drag(&mut self, px: i32, py: i32) -> Option<Win31SplitPair> {
        let pair = self.hit_test_split_divider(px, py)?;
        if self.begin_divider_drag_pair(pair) {
            Some(pair)
        } else {
            None
        }
    }

    /// Begins a synchronized divider drag for an explicitly chosen split pair.
    pub fn begin_divider_drag_pair(&mut self, pair: Win31SplitPair) -> bool {
        let (Some(primary), Some(secondary)) = (
            self.windows.get(&pair.primary_hwnd),
            self.windows.get(&pair.secondary_hwnd),
        ) else {
            return false;
        };
        if !primary.resizable || !secondary.resizable {
            return false;
        }
        self.divider_drag = Some(Win31DividerDrag {
            pair,
            initial_primary_rect: primary.rect,
            initial_secondary_rect: secondary.rect,
            current_divider_pos: pair.divider_pos,
            active: true,
        });
        true
    }

    /// Updates the synchronized divider drag, resizing BOTH paired windows in
    /// lockstep while enforcing `min_width`/`min_height` and workarea bounds.
    pub fn update_divider_drag(
        &mut self,
        cursor_x: i32,
        cursor_y: i32,
    ) -> Option<(Win31Rect, Win31Rect)> {
        let drag = self.divider_drag?;
        if !drag.active {
            return None;
        }
        let pair = drag.pair;
        let desired = match pair.axis {
            Win31SplitAxis::Vertical => cursor_x,
            Win31SplitAxis::Horizontal => cursor_y,
        };

        let (p_rect, s_rect, p_min_w, p_min_h, s_min_w, s_min_h) = {
            let primary = self.windows.get(&pair.primary_hwnd)?;
            let secondary = self.windows.get(&pair.secondary_hwnd)?;
            (
                primary.rect,
                secondary.rect,
                primary.min_width,
                primary.min_height,
                secondary.min_width,
                secondary.min_height,
            )
        };

        let (new_primary, new_secondary, clamped_pos) = apply_synchronized_divider(
            p_rect,
            s_rect,
            p_min_w,
            p_min_h,
            s_min_w,
            s_min_h,
            pair.axis,
            self.workarea,
            desired,
        );

        if let Some(primary) = self.windows.get_mut(&pair.primary_hwnd) {
            primary.rect = new_primary;
            primary.restore_rect = new_primary;
        }
        if let Some(secondary) = self.windows.get_mut(&pair.secondary_hwnd) {
            secondary.rect = new_secondary;
            secondary.restore_rect = new_secondary;
        }
        if let Some(active_drag) = self.divider_drag.as_mut() {
            active_drag.current_divider_pos = clamped_pos;
            active_drag.pair.divider_pos = clamped_pos;
        }

        Some((new_primary, new_secondary))
    }

    pub fn end_divider_drag(&mut self) -> bool {
        self.divider_drag.take().is_some()
    }

    pub fn active_divider_drag(&self) -> Option<&Win31DividerDrag> {
        self.divider_drag.as_ref().filter(|d| d.active)
    }
}

// ---------------------------------------------------------------------------
// 1:1 pure helper functions matching dwm_win31.c
// ---------------------------------------------------------------------------

pub fn compute_icon_slot_pos(workarea: Win31Rect, slot_index: i32) -> (i32, i32) {
    let cols = (workarea.width / DWM_WIN31_ICON_CELL_WIDTH_PX).max(1);
    let col = slot_index % cols;
    let row = slot_index / cols;
    let cell_x = workarea.x + col * DWM_WIN31_ICON_CELL_WIDTH_PX;
    let cell_y = ((workarea.y + workarea.height) - (row + 1) * DWM_WIN31_ICON_CELL_HEIGHT_PX)
        .max(workarea.y);
    let icon_x = cell_x + (DWM_WIN31_ICON_CELL_WIDTH_PX - DWM_WIN31_ICON_SIZE_PX) / 2;
    let icon_y = cell_y + 8;
    (icon_x, icon_y)
}

pub fn compute_tile_rect(
    area: Win31Rect,
    mode: Win31TileMode,
    index: i32,
    count: i32,
) -> Win31Rect {
    if count <= 1 {
        return area;
    }
    match mode {
        Win31TileMode::TileHorizontally => {
            let base_h = area.height / count;
            let y0 = area.y + index * base_h;
            let y1 = if index == count - 1 {
                area.y + area.height
            } else {
                y0 + base_h
            };
            Win31Rect::new(area.x, y0, area.width, y1 - y0)
        }
        Win31TileMode::TileVertically | Win31TileMode::Cascade => {
            let base_w = area.width / count;
            let x0 = area.x + index * base_w;
            let x1 = if index == count - 1 {
                area.x + area.width
            } else {
                x0 + base_w
            };
            Win31Rect::new(x0, area.y, x1 - x0, area.height)
        }
    }
}

pub fn compute_cascade_rect(area: Win31Rect, index: i32) -> Win31Rect {
    let win_w = ((area.width * 3) / 4).max(area.width.min(DWM_WIN31_DEFAULT_MIN_WIDTH_PX));
    let win_h = ((area.height * 3) / 4).max(area.height.min(DWM_WIN31_DEFAULT_MIN_HEIGHT_PX));
    let max_steps_x = (area.width - win_w) / DWM_WIN31_CASCADE_STEP_X_PX;
    let max_steps_y = (area.height - win_h) / DWM_WIN31_CASCADE_STEP_Y_PX;
    let max_steps = max_steps_x.min(max_steps_y);
    let cycle = if max_steps >= 1 { max_steps + 1 } else { 1 };
    let step = index % cycle;
    Win31Rect::new(
        area.x + step * DWM_WIN31_CASCADE_STEP_X_PX,
        area.y + step * DWM_WIN31_CASCADE_STEP_Y_PX,
        win_w,
        win_h,
    )
}

pub fn detect_shared_border(
    a: &Win31Window,
    b: &Win31Window,
    tolerance_px: i32,
) -> Option<Win31SplitPair> {
    if a.hwnd == b.hwnd || !a.visible || !b.visible {
        return None;
    }
    if a.state != Win31WindowState::Normal || b.state != Win31WindowState::Normal {
        return None;
    }

    let a_right = a.rect.right();
    let a_bottom = a.rect.bottom();
    let b_right = b.rect.right();
    let b_bottom = b.rect.bottom();

    // Vertical shared border: Left | Right
    let y_overlap_start = a.rect.y.max(b.rect.y);
    let y_overlap_end = a_bottom.min(b_bottom);
    if y_overlap_end > y_overlap_start {
        if (a_right - b.rect.x).abs() <= tolerance_px {
            return Some(Win31SplitPair {
                primary_hwnd: a.hwnd,
                secondary_hwnd: b.hwnd,
                axis: Win31SplitAxis::Vertical,
                divider_pos: (a_right + b.rect.x) / 2,
                span_start: y_overlap_start,
                span_end: y_overlap_end,
            });
        }
        if (b_right - a.rect.x).abs() <= tolerance_px {
            return Some(Win31SplitPair {
                primary_hwnd: b.hwnd,
                secondary_hwnd: a.hwnd,
                axis: Win31SplitAxis::Vertical,
                divider_pos: (b_right + a.rect.x) / 2,
                span_start: y_overlap_start,
                span_end: y_overlap_end,
            });
        }
    }

    // Horizontal shared border: Top / Bottom
    let x_overlap_start = a.rect.x.max(b.rect.x);
    let x_overlap_end = a_right.min(b_right);
    if x_overlap_end > x_overlap_start {
        if (a_bottom - b.rect.y).abs() <= tolerance_px {
            return Some(Win31SplitPair {
                primary_hwnd: a.hwnd,
                secondary_hwnd: b.hwnd,
                axis: Win31SplitAxis::Horizontal,
                divider_pos: (a_bottom + b.rect.y) / 2,
                span_start: x_overlap_start,
                span_end: x_overlap_end,
            });
        }
        if (b_bottom - a.rect.y).abs() <= tolerance_px {
            return Some(Win31SplitPair {
                primary_hwnd: b.hwnd,
                secondary_hwnd: a.hwnd,
                axis: Win31SplitAxis::Horizontal,
                divider_pos: (b_bottom + a.rect.y) / 2,
                span_start: x_overlap_start,
                span_end: x_overlap_end,
            });
        }
    }

    None
}

#[allow(clippy::too_many_arguments)]
pub fn apply_synchronized_divider(
    mut primary: Win31Rect,
    mut secondary: Win31Rect,
    primary_min_w: i32,
    primary_min_h: i32,
    secondary_min_w: i32,
    secondary_min_h: i32,
    axis: Win31SplitAxis,
    workarea: Win31Rect,
    desired_divider_pos: i32,
) -> (Win31Rect, Win31Rect, i32) {
    match axis {
        Win31SplitAxis::Vertical => {
            let sec_right = secondary.right();
            let min_div = workarea.x.max(primary.x + primary_min_w);
            let max_div = workarea.right().min(sec_right - secondary_min_w);
            let div_x = clamp_i32(desired_divider_pos, min_div, max_div);
            primary.width = div_x - primary.x;
            secondary.x = div_x;
            secondary.width = sec_right - div_x;
            (primary, secondary, div_x)
        }
        Win31SplitAxis::Horizontal => {
            let sec_bottom = secondary.bottom();
            let min_div = workarea.y.max(primary.y + primary_min_h);
            let max_div = workarea.bottom().min(sec_bottom - secondary_min_h);
            let div_y = clamp_i32(desired_divider_pos, min_div, max_div);
            primary.height = div_y - primary.y;
            secondary.y = div_y;
            secondary.height = sec_bottom - div_y;
            (primary, secondary, div_y)
        }
    }
}

fn clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if lo > hi {
        lo
    } else if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

fn nearest_within(value: i32, targets: &[i32], threshold: i32) -> Option<i32> {
    let mut best: Option<i32> = None;
    for &t in targets {
        let dist = (t - value).abs();
        if dist <= threshold && best.is_none_or(|b| dist < (b - value).abs()) {
            best = Some(t);
        }
    }
    best
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn workarea_640x480() -> Win31Rect {
        Win31Rect::new(0, 0, 640, 480)
    }

    #[test]
    fn authentic_win31_frame_metrics_and_chrome_hit_test() {
        let mut comp = DwmWin31Compositor::new(workarea_640x480());
        let m = comp.frame_metrics();
        assert_eq!(m.active_title_rgba, 0x0000_80FF);
        assert_eq!(m.inactive_title_rgba, 0xFFFF_FFFF);
        assert_eq!(m.border_width, 3);
        assert_eq!(m.titlebar_height, 19);
        assert_eq!(m.corner_radius, 0);
        assert!(m.caption_centered);
        assert!(!m.has_right_close_button);

        comp.add_window(Win31Window::new(
            1,
            "Program Manager",
            Win31Rect::new(50, 40, 300, 200),
        ));

        let rects = comp.chrome_rects(1).expect("chrome rects");
        let sys = rects.sys_menu_box.expect("left [-] system menu box");
        let min_btn = rects.minimize_button.expect("down-triangle minimize button");
        let max_btn = rects.maximize_button.expect("up-triangle maximize button");

        assert_eq!(sys, Win31Rect::new(53, 43, 18, 19));
        assert_eq!(max_btn, Win31Rect::new(329, 43, 18, 19));
        assert_eq!(min_btn, Win31Rect::new(311, 43, 18, 19));
        assert_eq!(rects.caption_bar, Win31Rect::new(71, 43, 240, 19));

        assert_eq!(
            comp.hit_test_window_chrome(1, 55, 50),
            Win31ChromeHitTest::SysMenuBox
        );
        assert_eq!(
            comp.hit_test_window_chrome(1, 180, 50),
            Win31ChromeHitTest::Caption
        );
        assert_eq!(
            comp.hit_test_window_chrome(1, 315, 50),
            Win31ChromeHitTest::MinimizeButton
        );
        assert_eq!(
            comp.hit_test_window_chrome(1, 335, 50),
            Win31ChromeHitTest::MaximizeButton
        );
        assert_eq!(
            comp.hit_test_window_chrome(1, 51, 140),
            Win31ChromeHitTest::BorderLeft
        );
        assert_eq!(
            comp.hit_test_window_chrome(1, 51, 41),
            Win31ChromeHitTest::CornerTopLeft
        );
        assert_eq!(
            comp.hit_test_window_chrome(1, 150, 140),
            Win31ChromeHitTest::Client
        );
    }

    #[test]
    fn tile_horizontally_vertically_and_cascade() {
        let mut comp = DwmWin31Compositor::new(workarea_640x480());
        comp.add_window(Win31Window::new(1, "Write", Win31Rect::new(10, 10, 200, 150)));
        comp.add_window(Win31Window::new(2, "Paintbrush", Win31Rect::new(30, 30, 200, 150)));

        let horiz = comp.tile_horizontally();
        assert_eq!(horiz.len(), 2);
        assert_eq!(comp.window(1).unwrap().rect, Win31Rect::new(0, 0, 640, 240));
        assert_eq!(comp.window(2).unwrap().rect, Win31Rect::new(0, 240, 640, 240));

        let vert = comp.tile_vertically();
        assert_eq!(vert.len(), 2);
        assert_eq!(comp.window(1).unwrap().rect, Win31Rect::new(0, 0, 320, 480));
        assert_eq!(comp.window(2).unwrap().rect, Win31Rect::new(320, 0, 320, 480));

        let casc = comp.cascade();
        assert_eq!(casc.len(), 2);
        assert_eq!(comp.window(1).unwrap().rect, Win31Rect::new(0, 0, 480, 360));
        assert_eq!(
            comp.window(2).unwrap().rect,
            Win31Rect::new(22, 22, 480, 360)
        );
    }

    #[test]
    fn wireframe_drag_move_resize_and_cancel() {
        let mut comp = DwmWin31Compositor::new(workarea_640x480());
        let orig = Win31Rect::new(100, 80, 220, 160);
        comp.add_window(Win31Window::new(1, "Notepad", orig));

        comp.begin_wireframe_drag(1, Win31WireframeDragMode::Move, 150, 90)
            .expect("begin wireframe move");
        let outline = comp.update_wireframe_drag(200, 130).expect("update outline");
        assert_eq!(outline, Win31Rect::new(150, 120, 220, 160));
        // Live window rect stays untouched until commit!
        assert_eq!(comp.window(1).unwrap().rect, orig);

        let committed = comp.commit_wireframe_drag().expect("commit");
        assert_eq!(committed, Win31Rect::new(150, 120, 220, 160));
        assert_eq!(comp.window(1).unwrap().rect, committed);
        assert!(comp.wireframe_outline().is_none());

        // Start a resize and cancel: rect must remain unchanged
        comp.begin_wireframe_drag(1, Win31WireframeDragMode::ResizeRight, 370, 160)
            .expect("begin resize");
        let resized = comp.update_wireframe_drag(420, 160).expect("update resize");
        assert_eq!(resized.width, 270);
        assert!(comp.cancel_wireframe_drag());
        assert_eq!(comp.window(1).unwrap().rect, committed);
    }

    #[test]
    fn magnetic_border_docking_snaps_within_8px() {
        let mut comp = DwmWin31Compositor::new(workarea_640x480());
        comp.add_window(Win31Window::new(1, "Left", Win31Rect::new(0, 0, 300, 400)));
        comp.add_window(Win31Window::new(2, "Mover", Win31Rect::new(350, 40, 200, 300)));

        comp.begin_wireframe_drag(2, Win31WireframeDragMode::Move, 400, 50)
            .expect("begin move");
        // Move left edge to x=306 (6px from window 1's right edge 300) and top to y=5 (5px from workarea top 0)
        let docked = comp.update_wireframe_drag(356, 15).expect("update");
        assert_eq!(docked.x, 300);
        assert_eq!(docked.y, 0);
        comp.commit_wireframe_drag();

        // After magnetic docking, split-screen border detection automatically sees the shared pair!
        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].primary_hwnd, 1);
        assert_eq!(pairs[0].secondary_hwnd, 2);
        assert_eq!(pairs[0].axis, Win31SplitAxis::Vertical);
        assert_eq!(pairs[0].divider_pos, 300);
    }

    #[test]
    fn automatic_split_detection_and_synchronized_divider_drag_vertical_and_horizontal() {
        let mut comp = DwmWin31Compositor::new(workarea_640x480());
        // Two windows within 6px gap (<= 8px tolerance)
        comp.add_window(Win31Window::new(1, "File Manager", Win31Rect::new(0, 0, 317, 480)));
        comp.add_window(Win31Window::new(2, "Write", Win31Rect::new(323, 0, 317, 480)));

        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].axis, Win31SplitAxis::Vertical);
        assert_eq!(pairs[0].divider_pos, 320);

        // Drag divider from 320 -> 400
        let hit = comp.begin_divider_drag(320, 200).expect("hit shared vertical divider");
        assert_eq!(hit.primary_hwnd, 1);
        let (p_rect, s_rect) = comp.update_divider_drag(400, 200).expect("drag divider");
        assert_eq!(p_rect, Win31Rect::new(0, 0, 400, 480));
        assert_eq!(s_rect, Win31Rect::new(400, 0, 240, 480));

        // Clamp against secondary min_width (112px -> max divider = 640 - 112 = 528)
        let (p_clamped, s_clamped) = comp.update_divider_drag(610, 200).expect("clamped drag");
        assert_eq!(p_clamped.width, 528);
        assert_eq!(s_clamped.x, 528);
        assert_eq!(s_clamped.width, 112);
        assert!(comp.end_divider_drag());

        // Now test horizontal tiling + synchronized horizontal divider drag
        comp.tile_horizontally();
        let h_pairs = comp.detect_split_pairs();
        assert_eq!(h_pairs.len(), 1);
        assert_eq!(h_pairs[0].axis, Win31SplitAxis::Horizontal);
        assert_eq!(h_pairs[0].divider_pos, 240);

        comp.begin_divider_drag(200, 240)
            .expect("hit shared horizontal divider");
        let (top_r, bot_r) = comp.update_divider_drag(200, 160).expect("drag horizontal");
        assert_eq!(top_r, Win31Rect::new(0, 0, 640, 160));
        assert_eq!(bot_r, Win31Rect::new(0, 160, 640, 320));

        // Clamp against primary min_height (48px)
        let (top_min, bot_max) = comp.update_divider_drag(200, 10).expect("min_height clamp");
        assert_eq!(top_min.height, 48);
        assert_eq!(bot_max.y, 48);
        assert_eq!(bot_max.height, 432);
        assert!(comp.end_divider_drag());
    }

    #[test]
    fn minimized_desktop_icon_parking_and_restore() {
        let mut comp = DwmWin31Compositor::new(workarea_640x480());
        let orig_a = Win31Rect::new(20, 20, 260, 180);
        let orig_b = Win31Rect::new(80, 60, 260, 180);
        comp.add_window(Win31Window::new(1, "Clock", orig_a));
        comp.add_window(Win31Window::new(2, "Calculator", orig_b));

        let icon_a = comp.minimize_window(1).expect("park icon 1");
        let icon_b = comp.minimize_window(2).expect("park icon 2");

        assert_eq!(icon_a.slot_index, 0);
        assert_eq!(icon_b.slot_index, 1);
        assert!(icon_a.icon_rect.y >= 480 - DWM_WIN31_ICON_CELL_HEIGHT_PX);
        assert_eq!(icon_a.icon_rect.y, icon_b.icon_rect.y);
        assert_eq!(
            icon_b.icon_rect.x - icon_a.icon_rect.x,
            DWM_WIN31_ICON_CELL_WIDTH_PX
        );

        // Effective layout area reserves the bottom icon row
        assert_eq!(
            comp.effective_layout_area(),
            Win31Rect::new(0, 0, 640, 480 - DWM_WIN31_ICON_CELL_HEIGHT_PX)
        );

        // Restoring window 1 restores its original rect and compacts window 2 to slot 0
        assert!(comp.restore_window(1));
        assert_eq!(comp.window(1).unwrap().state, Win31WindowState::Normal);
        assert_eq!(comp.window(1).unwrap().rect, orig_a);
        let remaining = comp.parked_icons();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].hwnd, 2);
        assert_eq!(remaining[0].slot_index, 0);
    }
}
