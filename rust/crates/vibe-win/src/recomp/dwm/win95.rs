//! 1:1 Rust port of the Windows 95 / Windows NT 4.0 `user32.dll` / `win32k.sys`
//! classic window manager (`c_ref/dwm_win95.c`).
//!
//! Models authentic Windows 95 (4.00.950) and Windows NT 4.0 (4.00.1381)
//! desktop window management:
//! - Solid `#000080` active and `#808080` inactive caption bar (no gradient)
//! - 18px caption height (`SM_CYCAPTION`), 16x14 classic 3D buttons (`SM_CXSIZE` / `SM_CYSIZE`)
//! - 4px beveled sizing borders (`SM_CXSIZEFRAME` / `SM_CYSIZEFRAME`), 0px square corners
//! - Zero modern DWM / Aero / Mica animations
//! - Classic `TileHorizontally`, `TileVertically`, and `Cascade` window arrangement
//! - XOR wireframe `DrawDragRect` tracking (3px `PATINVERT` outline)
//! - Magnetic edge docking to workarea and sibling window borders (`<= 8px`)
//! - Automatic adjacent-border split-screen detection (`<= 8px`) and synchronized
//!   divider drag resizing both windows proportionally within workarea and min-size bounds.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Authentic Windows 95 / NT 4.0 GetSystemMetrics & system color constants
// ---------------------------------------------------------------------------

pub const DWM_WIN95_CORNER_RADIUS_PX: i32 = 0;
pub const DWM_WIN95_BORDER_WIDTH_PX: i32 = 4;
pub const DWM_WIN95_CAPTION_HEIGHT_PX: i32 = 18;
pub const DWM_WIN95_CAPTION_BTN_WIDTH_PX: i32 = 16;
pub const DWM_WIN95_CAPTION_BTN_HEIGHT_PX: i32 = 14;
pub const DWM_WIN95_CAPTION_BTN_PAD_Y_PX: i32 = 2;
pub const DWM_WIN95_CAPTION_BTN_CLOSE_GAP_PX: i32 = 2;
pub const DWM_WIN95_XOR_FRAME_THICKNESS_PX: i32 = 3;
pub const DWM_WIN95_CASCADE_STEP_PX: i32 = 22;
pub const DWM_WIN95_SPLIT_TOLERANCE_PX: i32 = 8;
pub const DWM_WIN95_DOCK_TOLERANCE_PX: i32 = 8;
pub const DWM_WIN95_DIVIDER_HIT_HALF_PX: i32 = 6;
pub const DWM_WIN95_DEFAULT_MIN_WIDTH_PX: i32 = 112;
pub const DWM_WIN95_DEFAULT_MIN_HEIGHT_PX: i32 = 27;

pub const DWM_WIN95_COLOR_ACTIVECAPTION: u32 = 0xFF00_0080;
pub const DWM_WIN95_COLOR_INACTIVECAPTION: u32 = 0xFF80_8080;
pub const DWM_WIN95_COLOR_CAPTIONTEXT: u32 = 0xFFFF_FFFF;
pub const DWM_WIN95_COLOR_INACTIVECAPTIONTEXT: u32 = 0xFFC0_C0C0;
pub const DWM_WIN95_COLOR_BTNFACE: u32 = 0xFFC0_C0C0;
pub const DWM_WIN95_COLOR_3DLIGHT: u32 = 0xFFDF_DFDF;
pub const DWM_WIN95_COLOR_3DHILIGHT: u32 = 0xFFFF_FFFF;
pub const DWM_WIN95_COLOR_3DSHADOW: u32 = 0xFF80_8080;
pub const DWM_WIN95_COLOR_3DDKSHADOW: u32 = 0xFF00_0000;
pub const DWM_WIN95_COLOR_DESKTOP: u32 = 0xFF00_8080;

pub const DWM_WIN95_MDITILE_VERTICAL: u32 = 0x0000;
pub const DWM_WIN95_MDITILE_HORIZONTAL: u32 = 0x0001;
pub const DWM_WIN95_MDITILE_SKIPDISABLED: u32 = 0x0002;

/// Win32 window handle identifier.
pub type Win95Hwnd = u32;

// ---------------------------------------------------------------------------
// Core geometry, frame metrics, and state structs
// ---------------------------------------------------------------------------

/// Integer pixel rectangle matching `DwmWin95Rect` in `dwm_win95.c`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Win95Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Win95Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[inline]
    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    #[inline]
    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    #[inline]
    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Classic Windows 95 / NT 4.0 window arrangement mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95TileMode {
    TileHorizontally,
    TileVertically,
    Cascade,
}

/// Shared border orientation between two adjacent split-screen windows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95SplitAxis {
    /// Left | Right windows sharing a vertical divider line (constant X).
    Vertical,
    /// Top / Bottom windows sharing a horizontal divider line (constant Y).
    Horizontal,
}

/// Classic 3D beveled frame metrics matching `DwmWin95FrameMetrics`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin95FrameMetrics {
    pub corner_radius: i32,
    pub border_width: i32,
    pub caption_height: i32,
    pub caption_btn_width: i32,
    pub caption_btn_height: i32,
    pub xor_frame_thickness: i32,
    pub active_caption_color: u32,
    pub inactive_caption_color: u32,
    pub active_caption_text_color: u32,
    pub inactive_caption_text_color: u32,
    pub btn_face_color: u32,
    pub bevel_outer_light: u32,
    pub bevel_inner_light: u32,
    pub bevel_inner_shadow: u32,
    pub bevel_outer_shadow: u32,
    pub caption_gradient_enabled: bool,
    pub animations_enabled: bool,
}

impl Default for DwmWin95FrameMetrics {
    fn default() -> Self {
        Self {
            corner_radius: DWM_WIN95_CORNER_RADIUS_PX,
            border_width: DWM_WIN95_BORDER_WIDTH_PX,
            caption_height: DWM_WIN95_CAPTION_HEIGHT_PX,
            caption_btn_width: DWM_WIN95_CAPTION_BTN_WIDTH_PX,
            caption_btn_height: DWM_WIN95_CAPTION_BTN_HEIGHT_PX,
            xor_frame_thickness: DWM_WIN95_XOR_FRAME_THICKNESS_PX,
            active_caption_color: DWM_WIN95_COLOR_ACTIVECAPTION,
            inactive_caption_color: DWM_WIN95_COLOR_INACTIVECAPTION,
            active_caption_text_color: DWM_WIN95_COLOR_CAPTIONTEXT,
            inactive_caption_text_color: DWM_WIN95_COLOR_INACTIVECAPTIONTEXT,
            btn_face_color: DWM_WIN95_COLOR_BTNFACE,
            bevel_outer_light: DWM_WIN95_COLOR_3DLIGHT,
            bevel_inner_light: DWM_WIN95_COLOR_3DHILIGHT,
            bevel_inner_shadow: DWM_WIN95_COLOR_3DSHADOW,
            bevel_outer_shadow: DWM_WIN95_COLOR_3DDKSHADOW,
            caption_gradient_enabled: false,
            animations_enabled: false,
        }
    }
}

/// Computed rectangles for the classic 18px caption bar and 16x14 3D buttons.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95CaptionLayout {
    pub caption_bar: Win95Rect,
    pub minimize_btn: Win95Rect,
    pub maximize_btn: Win95Rect,
    pub close_btn: Win95Rect,
    pub client_rect: Win95Rect,
}

impl DwmWin95FrameMetrics {
    /// Computes the caption bar, classic 16x14 Minimize/Maximize/Close buttons,
    /// and interior client area for a window rectangle.
    pub fn compute_caption_layout(&self, window_rect: Win95Rect) -> Win95CaptionLayout {
        let b = self.border_width;
        let inner_x = window_rect.x + b;
        let inner_y = window_rect.y + b;
        let inner_w = (window_rect.width - 2 * b).max(0);
        let inner_h = (window_rect.height - 2 * b).max(0);

        let caption_bar = Win95Rect::new(inner_x, inner_y, inner_w, self.caption_height);
        let btn_y = inner_y + DWM_WIN95_CAPTION_BTN_PAD_Y_PX;
        let btn_w = self.caption_btn_width;
        let btn_h = self.caption_btn_height;

        let close_x = caption_bar.right() - 2 - btn_w;
        let max_x = close_x - DWM_WIN95_CAPTION_BTN_CLOSE_GAP_PX - btn_w;
        let min_x = max_x - btn_w;

        let client_y = inner_y + self.caption_height;
        let client_h = (inner_h - self.caption_height).max(0);

        Win95CaptionLayout {
            caption_bar,
            minimize_btn: Win95Rect::new(min_x, btn_y, btn_w, btn_h),
            maximize_btn: Win95Rect::new(max_x, btn_y, btn_w, btn_h),
            close_btn: Win95Rect::new(close_x, btn_y, btn_w, btn_h),
            client_rect: Win95Rect::new(inner_x, client_y, inner_w, client_h),
        }
    }

    /// Returns the solid caption fill color (`#000080` active, `#808080` inactive).
    #[inline]
    pub const fn caption_fill_color(&self, active: bool) -> u32 {
        if active {
            self.active_caption_color
        } else {
            self.inactive_caption_color
        }
    }
}

/// Managed top-level classic window entry matching `DwmWin95Window`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95Window {
    pub hwnd: Win95Hwnd,
    pub rect: Win95Rect,
    pub restore_rect: Win95Rect,
    pub min_width: i32,
    pub min_height: i32,
    pub visible: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub active: bool,
    pub z_order: i32,
}

impl Win95Window {
    pub fn new(hwnd: Win95Hwnd, rect: Win95Rect) -> Self {
        Self {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: DWM_WIN95_DEFAULT_MIN_WIDTH_PX,
            min_height: DWM_WIN95_DEFAULT_MIN_HEIGHT_PX,
            visible: true,
            minimized: false,
            maximized: false,
            active: false,
            z_order: 0,
        }
    }

    #[inline]
    pub const fn is_eligible_for_layout(&self) -> bool {
        self.visible && !self.minimized
    }

    #[inline]
    pub const fn is_eligible_for_split(&self) -> bool {
        self.visible && !self.minimized && !self.maximized
    }
}

/// Active XOR wireframe drag-rect state (`user32!DrawDragRect`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95XorDragRect {
    pub hwnd: Win95Hwnd,
    pub origin_rect: Win95Rect,
    pub current_rect: Win95Rect,
    pub grab_offset_x: i32,
    pub grab_offset_y: i32,
    pub frame_thickness: i32,
    pub drag_full_windows: bool,
    pub docked_x: bool,
    pub docked_y: bool,
}

impl Win95XorDragRect {
    /// Returns the 4 non-overlapping XOR wireframe border rectangles
    /// (top, bottom, left, right) matching `dwm_win95_draw_drag_rect_edges`.
    pub fn wireframe_edges(&self) -> [Win95Rect; 4] {
        draw_drag_rect_edges(self.current_rect, self.frame_thickness)
    }
}

/// Detected adjacent-border split-screen window pair matching `DwmWin95SplitPair`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95SplitPair {
    /// Left window (Vertical) or Top window (Horizontal).
    pub primary_hwnd: Win95Hwnd,
    /// Right window (Vertical) or Bottom window (Horizontal).
    pub secondary_hwnd: Win95Hwnd,
    pub axis: Win95SplitAxis,
    /// Shared divider coordinate (X for Vertical, Y for Horizontal).
    pub divider_pos: i32,
    /// Initial pixel gap between borders (`-8..=8`).
    pub gap_px: i32,
    /// Perpendicular overlap start (Y for Vertical, X for Horizontal).
    pub span_start: i32,
    /// Perpendicular overlap end (Y for Vertical, X for Horizontal).
    pub span_end: i32,
}

/// Active synchronized divider drag session between a split pair.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95DividerDragSession {
    pub pair: Win95SplitPair,
    pub start_divider_pos: i32,
    pub current_divider_pos: i32,
    pub combined_start: i32,
    pub combined_end: i32,
}

impl Win95DividerDragSession {
    /// Returns the primary window's proportional share in `[0.0, 1.0]`.
    pub fn split_ratio(&self) -> f32 {
        let total = (self.combined_end - self.combined_start).max(1);
        ((self.current_divider_pos - self.combined_start) as f32) / (total as f32)
    }
}

/// Magnetic edge docking result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95DockResult {
    pub rect: Win95Rect,
    pub snapped_x: bool,
    pub snapped_y: bool,
}

// ---------------------------------------------------------------------------
// Pure C-reference geometry helpers
// ---------------------------------------------------------------------------

/// Computes the 4 XOR wireframe border strips for `DrawDragRect` (`PATINVERT`),
/// keeping left/right strips inside top/bottom so corners are not double-XORed.
pub fn draw_drag_rect_edges(bounds: Win95Rect, thickness: i32) -> [Win95Rect; 4] {
    let t = if thickness > 0 {
        thickness
    } else {
        DWM_WIN95_XOR_FRAME_THICKNESS_PX
    };
    let h_strip = t.min(bounds.height.max(0));
    let v_strip = t.min(bounds.width.max(0));
    let inner_h = (bounds.height - 2 * h_strip).max(0);

    let top = Win95Rect::new(bounds.x, bounds.y, bounds.width, h_strip);
    let bottom = Win95Rect::new(
        bounds.x,
        bounds.y + bounds.height - h_strip,
        bounds.width,
        h_strip,
    );
    let left = Win95Rect::new(bounds.x, bounds.y + h_strip, v_strip, inner_h);
    let right = Win95Rect::new(
        bounds.x + bounds.width - v_strip,
        bounds.y + h_strip,
        v_strip,
        inner_h,
    );
    [top, bottom, left, right]
}

/// Detects whether two windows share an adjacent vertical or horizontal border
/// within `tolerance_px` (default 8px) with a positive perpendicular overlap.
pub fn detect_adjacent_pair(
    a: &Win95Window,
    b: &Win95Window,
    tolerance_px: i32,
) -> Option<Win95SplitPair> {
    if !a.is_eligible_for_split() || !b.is_eligible_for_split() || a.hwnd == b.hwnd {
        return None;
    }

    let a_right = a.rect.right();
    let a_bottom = a.rect.bottom();
    let b_right = b.rect.right();
    let b_bottom = b.rect.bottom();

    // Vertical split: A left of B
    let v_span_start = a.rect.y.max(b.rect.y);
    let v_span_end = a_bottom.min(b_bottom);
    if v_span_end > v_span_start {
        let v_gap_ab = b.rect.x - a_right;
        if v_gap_ab.abs() <= tolerance_px {
            return Some(Win95SplitPair {
                primary_hwnd: a.hwnd,
                secondary_hwnd: b.hwnd,
                axis: Win95SplitAxis::Vertical,
                divider_pos: (a_right + b.rect.x) / 2,
                gap_px: v_gap_ab,
                span_start: v_span_start,
                span_end: v_span_end,
            });
        }

        let v_gap_ba = a.rect.x - b_right;
        if v_gap_ba.abs() <= tolerance_px {
            return Some(Win95SplitPair {
                primary_hwnd: b.hwnd,
                secondary_hwnd: a.hwnd,
                axis: Win95SplitAxis::Vertical,
                divider_pos: (b_right + a.rect.x) / 2,
                gap_px: v_gap_ba,
                span_start: v_span_start,
                span_end: v_span_end,
            });
        }
    }

    // Horizontal split: A above B
    let h_span_start = a.rect.x.max(b.rect.x);
    let h_span_end = a_right.min(b_right);
    if h_span_end > h_span_start {
        let h_gap_ab = b.rect.y - a_bottom;
        if h_gap_ab.abs() <= tolerance_px {
            return Some(Win95SplitPair {
                primary_hwnd: a.hwnd,
                secondary_hwnd: b.hwnd,
                axis: Win95SplitAxis::Horizontal,
                divider_pos: (a_bottom + b.rect.y) / 2,
                gap_px: h_gap_ab,
                span_start: h_span_start,
                span_end: h_span_end,
            });
        }

        let h_gap_ba = a.rect.y - b_bottom;
        if h_gap_ba.abs() <= tolerance_px {
            return Some(Win95SplitPair {
                primary_hwnd: b.hwnd,
                secondary_hwnd: a.hwnd,
                axis: Win95SplitAxis::Horizontal,
                divider_pos: (b_bottom + a.rect.y) / 2,
                gap_px: h_gap_ba,
                span_start: h_span_start,
                span_end: h_span_end,
            });
        }
    }

    None
}

#[inline]
fn clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if lo > hi {
        lo
    } else {
        v.clamp(lo, hi)
    }
}

// ---------------------------------------------------------------------------
// DwmWin95Compositor state machine
// ---------------------------------------------------------------------------

/// Windows 95 / NT 4.0 classic window manager & compositor state machine.
#[derive(Clone, Debug)]
pub struct DwmWin95Compositor {
    pub workarea: Win95Rect,
    pub metrics: DwmWin95FrameMetrics,
    pub drag_full_windows: bool,
    pub split_tolerance_px: i32,
    pub dock_tolerance_px: i32,
    pub divider_hit_half_px: i32,
    windows: BTreeMap<Win95Hwnd, Win95Window>,
    next_z_order: i32,
    active_drag: Option<Win95XorDragRect>,
    active_divider: Option<Win95DividerDragSession>,
}

impl DwmWin95Compositor {
    /// Creates a new Windows 95 / NT 4.0 compositor for the given desktop workarea.
    pub fn new(workarea: Win95Rect) -> Self {
        Self {
            workarea,
            metrics: DwmWin95FrameMetrics::default(),
            drag_full_windows: false,
            split_tolerance_px: DWM_WIN95_SPLIT_TOLERANCE_PX,
            dock_tolerance_px: DWM_WIN95_DOCK_TOLERANCE_PX,
            divider_hit_half_px: DWM_WIN95_DIVIDER_HIT_HALF_PX,
            windows: BTreeMap::new(),
            next_z_order: 1,
            active_drag: None,
            active_divider: None,
        }
    }

    /// Registers or replaces a window in the classic window manager.
    pub fn add_window(&mut self, mut win: Win95Window) {
        if win.z_order == 0 {
            win.z_order = self.next_z_order;
            self.next_z_order += 1;
        }
        self.windows.insert(win.hwnd, win);
    }

    /// Removes a window and cancels any active drag or divider session referencing it.
    pub fn remove_window(&mut self, hwnd: Win95Hwnd) -> Option<Win95Window> {
        if let Some(drag) = self.active_drag {
            if drag.hwnd == hwnd {
                self.active_drag = None;
            }
        }
        if let Some(div) = self.active_divider {
            if div.pair.primary_hwnd == hwnd || div.pair.secondary_hwnd == hwnd {
                self.active_divider = None;
            }
        }
        self.windows.remove(&hwnd)
    }

    pub fn window(&self, hwnd: Win95Hwnd) -> Option<&Win95Window> {
        self.windows.get(&hwnd)
    }

    pub fn window_mut(&mut self, hwnd: Win95Hwnd) -> Option<&mut Win95Window> {
        self.windows.get_mut(&hwnd)
    }

    pub fn windows(&self) -> impl Iterator<Item = &Win95Window> {
        self.windows.values()
    }

    /// Marks `hwnd` as the single active window and raises its Z-order.
    pub fn set_active_window(&mut self, hwnd: Win95Hwnd) -> bool {
        if !self.windows.contains_key(&hwnd) {
            return false;
        }
        for w in self.windows.values_mut() {
            w.active = w.hwnd == hwnd;
        }
        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.z_order = self.next_z_order;
            self.next_z_order += 1;
        }
        true
    }

    /// Maximizes a window instantaneously to the desktop workarea (zero animation).
    pub fn maximize_window(&mut self, hwnd: Win95Hwnd) -> Option<Win95Rect> {
        let workarea = self.workarea;
        let w = self.windows.get_mut(&hwnd)?;
        if !w.maximized {
            w.restore_rect = w.rect;
        }
        w.minimized = false;
        w.maximized = true;
        w.rect = workarea;
        Some(w.rect)
    }

    /// Restores a maximized or minimized window instantaneously (zero animation).
    pub fn restore_window(&mut self, hwnd: Win95Hwnd) -> Option<Win95Rect> {
        let w = self.windows.get_mut(&hwnd)?;
        w.minimized = false;
        w.maximized = false;
        w.rect = w.restore_rect;
        Some(w.rect)
    }

    /// Returns the classic caption layout (18px caption, 16x14 buttons, client rect)
    /// for a managed window.
    pub fn caption_layout(&self, hwnd: Win95Hwnd) -> Option<Win95CaptionLayout> {
        let w = self.windows.get(&hwnd)?;
        Some(self.metrics.compute_caption_layout(w.rect))
    }

    /// Arranges eligible windows using `TileHorizontally`, `TileVertically`, or `Cascade`.
    pub fn arrange(&mut self, mode: Win95TileMode) -> usize {
        match mode {
            Win95TileMode::TileHorizontally => self.tile_horizontally(),
            Win95TileMode::TileVertically => self.tile_vertically(),
            Win95TileMode::Cascade => self.cascade(),
        }
    }

    /// Classic `TileWindows(MDITILE_HORIZONTAL)`: stacks eligible windows as
    /// horizontal bands filling the workarea top-to-bottom with zero animations.
    pub fn tile_horizontally(&mut self) -> usize {
        self.tile_windows_impl(DWM_WIN95_MDITILE_HORIZONTAL)
    }

    /// Classic `TileWindows(MDITILE_VERTICAL)`: arranges eligible windows as
    /// side-by-side vertical columns filling the workarea left-to-right.
    pub fn tile_vertically(&mut self) -> usize {
        self.tile_windows_impl(DWM_WIN95_MDITILE_VERTICAL)
    }

    fn tile_windows_impl(&mut self, how: u32) -> usize {
        let mut eligible: Vec<Win95Hwnd> = self
            .windows
            .values()
            .filter(|w| w.is_eligible_for_layout())
            .map(|w| w.hwnd)
            .collect();
        eligible.sort_by_key(|hwnd| {
            let w = &self.windows[hwnd];
            (w.z_order, w.hwnd)
        });

        let count = eligible.len();
        if count == 0 {
            return 0;
        }

        let horizontal = (how & DWM_WIN95_MDITILE_HORIZONTAL) != 0;
        let wa = self.workarea;
        for (idx, hwnd) in eligible.iter().enumerate() {
            let idx_i32 = idx as i32;
            let count_i32 = count as i32;
            let rect = if horizontal {
                let y0 = wa.y + (wa.height * idx_i32) / count_i32;
                let y1 = wa.y + (wa.height * (idx_i32 + 1)) / count_i32;
                Win95Rect::new(wa.x, y0, wa.width, y1 - y0)
            } else {
                let x0 = wa.x + (wa.width * idx_i32) / count_i32;
                let x1 = wa.x + (wa.width * (idx_i32 + 1)) / count_i32;
                Win95Rect::new(x0, wa.y, x1 - x0, wa.height)
            };
            if let Some(w) = self.windows.get_mut(hwnd) {
                w.maximized = false;
                w.rect = rect;
                w.restore_rect = rect;
            }
        }
        count
    }

    /// Classic `CascadeWindows`: arranges eligible windows in a stair-stepped
    /// diagonal across the workarea at 75% workarea size (clamped to min size).
    pub fn cascade(&mut self) -> usize {
        let mut eligible: Vec<Win95Hwnd> = self
            .windows
            .values()
            .filter(|w| w.is_eligible_for_layout())
            .map(|w| w.hwnd)
            .collect();
        eligible.sort_by_key(|hwnd| {
            let w = &self.windows[hwnd];
            (w.z_order, w.hwnd)
        });

        if eligible.is_empty() {
            return 0;
        }

        let wa = self.workarea;
        let base_w = (wa.width * 3) / 4;
        let base_h = (wa.height * 3) / 4;
        let max_steps_x = (wa.width - base_w).max(0) / DWM_WIN95_CASCADE_STEP_PX;
        let max_steps_y = (wa.height - base_h).max(0) / DWM_WIN95_CASCADE_STEP_PX;
        let wrap_steps = (max_steps_x.min(max_steps_y) + 1).max(1);

        for (idx, hwnd) in eligible.iter().enumerate() {
            let step = (idx as i32) % wrap_steps;
            if let Some(w) = self.windows.get_mut(hwnd) {
                let width = base_w.max(w.min_width).min(wa.width);
                let height = base_h.max(w.min_height).min(wa.height);
                let rect = Win95Rect::new(
                    wa.x + step * DWM_WIN95_CASCADE_STEP_PX,
                    wa.y + step * DWM_WIN95_CASCADE_STEP_PX,
                    width,
                    height,
                );
                w.maximized = false;
                w.rect = rect;
                w.restore_rect = rect;
            }
        }
        eligible.len()
    }

    // -----------------------------------------------------------------------
    // Magnetic edge docking (workarea + sibling window borders <= 8px)
    // -----------------------------------------------------------------------

    /// Magnetically snaps a moving window rectangle to workarea boundaries and
    /// adjacent visible sibling window borders within `dock_tolerance_px` (<= 8px).
    pub fn dock_rect_to_edges(
        &self,
        moving_hwnd: Win95Hwnd,
        candidate: Win95Rect,
    ) -> Win95DockResult {
        let tol = self.dock_tolerance_px;
        let mut best_dx: Option<i32> = None;
        let mut best_dy: Option<i32> = None;

        let mut consider_dx = |delta: i32| {
            if delta.abs() <= tol {
                match best_dx {
                    None => best_dx = Some(delta),
                    Some(prev) if delta.abs() < prev.abs() => best_dx = Some(delta),
                    _ => {}
                }
            }
        };
        let mut consider_dy = |delta: i32| {
            if delta.abs() <= tol {
                match best_dy {
                    None => best_dy = Some(delta),
                    Some(prev) if delta.abs() < prev.abs() => best_dy = Some(delta),
                    _ => {}
                }
            }
        };

        // 1. Workarea edges.
        consider_dx(self.workarea.x - candidate.x);
        consider_dx(self.workarea.right() - candidate.right());
        consider_dy(self.workarea.y - candidate.y);
        consider_dy(self.workarea.bottom() - candidate.bottom());

        // 2. Sibling visible non-minimized window edges.
        for other in self.windows.values() {
            if other.hwnd == moving_hwnd || !other.is_eligible_for_split() {
                continue;
            }
            let v_overlap = candidate.bottom().min(other.rect.bottom())
                > candidate.y.max(other.rect.y) - tol;
            let h_overlap = candidate.right().min(other.rect.right())
                > candidate.x.max(other.rect.x) - tol;

            if v_overlap {
                // Flush left-to-right or right-to-left docking.
                consider_dx(other.rect.right() - candidate.x);
                consider_dx(other.rect.x - candidate.right());
                // Edge-to-edge alignment.
                consider_dx(other.rect.x - candidate.x);
                consider_dx(other.rect.right() - candidate.right());
            }
            if h_overlap {
                // Flush top-to-bottom or bottom-to-top docking.
                consider_dy(other.rect.bottom() - candidate.y);
                consider_dy(other.rect.y - candidate.bottom());
                // Edge-to-edge alignment.
                consider_dy(other.rect.y - candidate.y);
                consider_dy(other.rect.bottom() - candidate.bottom());
            }
        }

        let snapped_x = best_dx.is_some();
        let snapped_y = best_dy.is_some();
        let rect = Win95Rect::new(
            candidate.x + best_dx.unwrap_or(0),
            candidate.y + best_dy.unwrap_or(0),
            candidate.width,
            candidate.height,
        );
        Win95DockResult {
            rect,
            snapped_x,
            snapped_y,
        }
    }

    // -----------------------------------------------------------------------
    // XOR wireframe DrawDragRect tracking
    // -----------------------------------------------------------------------

    /// Begins a classic XOR wireframe drag (`DrawDragRect`) for `hwnd`.
    pub fn begin_drag_rect(
        &mut self,
        hwnd: Win95Hwnd,
        cursor_x: i32,
        cursor_y: i32,
    ) -> Option<Win95XorDragRect> {
        let win = self.windows.get(&hwnd)?;
        if !win.visible || win.minimized {
            return None;
        }
        let drag = Win95XorDragRect {
            hwnd,
            origin_rect: win.rect,
            current_rect: win.rect,
            grab_offset_x: cursor_x - win.rect.x,
            grab_offset_y: cursor_y - win.rect.y,
            frame_thickness: self.metrics.xor_frame_thickness,
            drag_full_windows: self.drag_full_windows,
            docked_x: false,
            docked_y: false,
        };
        self.active_drag = Some(drag);
        Some(drag)
    }

    /// Updates the active XOR drag rectangle with magnetic edge docking.
    /// In default Win95 wireframe mode (`drag_full_windows == false`), the
    /// underlying window's rect stays at `origin_rect` until `commit_drag_rect`.
    pub fn update_drag_rect(&mut self, cursor_x: i32, cursor_y: i32) -> Option<Win95XorDragRect> {
        let drag = self.active_drag?;
        let candidate = Win95Rect::new(
            cursor_x - drag.grab_offset_x,
            cursor_y - drag.grab_offset_y,
            drag.origin_rect.width,
            drag.origin_rect.height,
        );
        let docked = self.dock_rect_to_edges(drag.hwnd, candidate);
        let updated = Win95XorDragRect {
            current_rect: docked.rect,
            docked_x: docked.snapped_x,
            docked_y: docked.snapped_y,
            ..drag
        };
        self.active_drag = Some(updated);

        if updated.drag_full_windows {
            if let Some(w) = self.windows.get_mut(&updated.hwnd) {
                w.maximized = false;
                w.rect = updated.current_rect;
                w.restore_rect = updated.current_rect;
            }
        }
        Some(updated)
    }

    /// Commits the active XOR wireframe drag rectangle to the window's live rect.
    pub fn commit_drag_rect(&mut self) -> Option<Win95Rect> {
        let drag = self.active_drag.take()?;
        let w = self.windows.get_mut(&drag.hwnd)?;
        w.maximized = false;
        w.rect = drag.current_rect;
        w.restore_rect = drag.current_rect;
        Some(w.rect)
    }

    /// Cancels the active drag (e.g. Escape key) and restores the original rect.
    pub fn cancel_drag_rect(&mut self) -> Option<Win95Rect> {
        let drag = self.active_drag.take()?;
        let w = self.windows.get_mut(&drag.hwnd)?;
        w.rect = drag.origin_rect;
        Some(w.rect)
    }

    pub fn active_drag_rect(&self) -> Option<&Win95XorDragRect> {
        self.active_drag.as_ref()
    }

    // -----------------------------------------------------------------------
    // Automatic adjacent-border split-screen detection & synchronized divider
    // -----------------------------------------------------------------------

    /// Scans all visible, non-minimized, non-maximized windows and returns every
    /// pair whose borders touch within `split_tolerance_px` (`<= 8px`) with a
    /// positive perpendicular overlap.
    pub fn detect_split_pairs(&self) -> Vec<Win95SplitPair> {
        let wins: Vec<&Win95Window> = self.windows.values().collect();
        let mut pairs = Vec::new();
        for i in 0..wins.len() {
            for j in (i + 1)..wins.len() {
                if let Some(pair) = detect_adjacent_pair(wins[i], wins[j], self.split_tolerance_px)
                {
                    pairs.push(pair);
                }
            }
        }
        pairs
    }

    /// Hit-tests a cursor position against all detected adjacent-border split
    /// dividers within `divider_hit_half_px`.
    pub fn hit_test_split_divider(&self, cursor_x: i32, cursor_y: i32) -> Option<Win95SplitPair> {
        let hit_tol = self.divider_hit_half_px.max(self.split_tolerance_px / 2);
        let mut best: Option<(i32, Win95SplitPair)> = None;

        for pair in self.detect_split_pairs() {
            let (dist, in_span) = match pair.axis {
                Win95SplitAxis::Vertical => (
                    (cursor_x - pair.divider_pos).abs(),
                    cursor_y >= pair.span_start && cursor_y <= pair.span_end,
                ),
                Win95SplitAxis::Horizontal => (
                    (cursor_y - pair.divider_pos).abs(),
                    cursor_x >= pair.span_start && cursor_x <= pair.span_end,
                ),
            };
            if in_span && dist <= hit_tol {
                match best {
                    None => best = Some((dist, pair)),
                    Some((prev_dist, _)) if dist < prev_dist => best = Some((dist, pair)),
                    _ => {}
                }
            }
        }
        best.map(|(_, pair)| pair)
    }

    /// Begins a synchronized split-divider drag if `(cursor_x, cursor_y)` hits a
    /// detected adjacent-border divider.
    pub fn begin_divider_drag(
        &mut self,
        cursor_x: i32,
        cursor_y: i32,
    ) -> Option<Win95DividerDragSession> {
        let pair = self.hit_test_split_divider(cursor_x, cursor_y)?;
        self.begin_divider_drag_for_pair(pair)
    }

    /// Begins a synchronized split-divider drag for an explicit `Win95SplitPair`.
    pub fn begin_divider_drag_for_pair(
        &mut self,
        pair: Win95SplitPair,
    ) -> Option<Win95DividerDragSession> {
        let primary = *self.windows.get(&pair.primary_hwnd)?;
        let secondary = *self.windows.get(&pair.secondary_hwnd)?;
        if !primary.is_eligible_for_split() || !secondary.is_eligible_for_split() {
            return None;
        }
        let (combined_start, combined_end) = match pair.axis {
            Win95SplitAxis::Vertical => (
                primary.rect.x.max(self.workarea.x),
                secondary.rect.right().min(self.workarea.right()),
            ),
            Win95SplitAxis::Horizontal => (
                primary.rect.y.max(self.workarea.y),
                secondary.rect.bottom().min(self.workarea.bottom()),
            ),
        };
        let session = Win95DividerDragSession {
            pair,
            start_divider_pos: pair.divider_pos,
            current_divider_pos: pair.divider_pos,
            combined_start,
            combined_end,
        };
        self.active_divider = Some(session);
        Some(session)
    }

    /// Updates the active synchronized divider drag, resizing both paired windows
    /// proportionally in lockstep within workarea and `min_width`/`min_height` bounds.
    pub fn update_divider_drag(
        &mut self,
        cursor_x: i32,
        cursor_y: i32,
    ) -> Option<(Win95Rect, Win95Rect)> {
        let mut session = self.active_divider?;
        let primary = *self.windows.get(&session.pair.primary_hwnd)?;
        let secondary = *self.windows.get(&session.pair.secondary_hwnd)?;

        let (primary_rect, secondary_rect, clamped_pos) = match session.pair.axis {
            Win95SplitAxis::Vertical => {
                let left_bound = session.combined_start.max(self.workarea.x);
                let right_bound = session.combined_end.min(self.workarea.right());
                let min_div = left_bound + primary.min_width;
                let max_div = right_bound - secondary.min_width;
                let clamped = clamp_i32(cursor_x, min_div, max_div);

                let p_rect = Win95Rect::new(
                    left_bound,
                    primary.rect.y,
                    clamped - left_bound,
                    primary.rect.height,
                );
                let s_rect = Win95Rect::new(
                    clamped,
                    secondary.rect.y,
                    right_bound - clamped,
                    secondary.rect.height,
                );
                (p_rect, s_rect, clamped)
            }
            Win95SplitAxis::Horizontal => {
                let top_bound = session.combined_start.max(self.workarea.y);
                let bottom_bound = session.combined_end.min(self.workarea.bottom());
                let min_div = top_bound + primary.min_height;
                let max_div = bottom_bound - secondary.min_height;
                let clamped = clamp_i32(cursor_y, min_div, max_div);

                let p_rect = Win95Rect::new(
                    primary.rect.x,
                    top_bound,
                    primary.rect.width,
                    clamped - top_bound,
                );
                let s_rect = Win95Rect::new(
                    secondary.rect.x,
                    clamped,
                    secondary.rect.width,
                    bottom_bound - clamped,
                );
                (p_rect, s_rect, clamped)
            }
        };

        if let Some(w) = self.windows.get_mut(&session.pair.primary_hwnd) {
            w.rect = primary_rect;
            w.restore_rect = primary_rect;
        }
        if let Some(w) = self.windows.get_mut(&session.pair.secondary_hwnd) {
            w.rect = secondary_rect;
            w.restore_rect = secondary_rect;
        }

        session.current_divider_pos = clamped_pos;
        session.pair.divider_pos = clamped_pos;
        session.pair.gap_px = 0;
        self.active_divider = Some(session);

        Some((primary_rect, secondary_rect))
    }

    /// Ends the active synchronized divider drag and returns the final split pair.
    pub fn end_divider_drag(&mut self) -> Option<Win95SplitPair> {
        self.active_divider.take().map(|s| s.pair)
    }

    pub fn active_divider_session(&self) -> Option<&Win95DividerDragSession> {
        self.active_divider.as_ref()
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn workarea_1024x740() -> Win95Rect {
        // 1024x768 desktop minus 28px Win95 taskbar.
        Win95Rect::new(0, 0, 1024, 740)
    }

    #[test]
    fn frame_metrics_match_win95_nt4_spec() {
        let m = DwmWin95FrameMetrics::default();
        assert_eq!(m.corner_radius, 0);
        assert_eq!(m.border_width, 4);
        assert_eq!(m.caption_height, 18);
        assert_eq!(m.caption_btn_width, 16);
        assert_eq!(m.caption_btn_height, 14);
        assert_eq!(m.active_caption_color, 0xFF00_0080);
        assert_eq!(m.inactive_caption_color, 0xFF80_8080);
        assert_eq!(m.caption_fill_color(true), 0xFF00_0080);
        assert_eq!(m.caption_fill_color(false), 0xFF80_8080);
        assert!(!m.caption_gradient_enabled);
        assert!(!m.animations_enabled);

        let layout = m.compute_caption_layout(Win95Rect::new(100, 50, 320, 240));
        assert_eq!(layout.caption_bar, Win95Rect::new(104, 54, 312, 18));
        assert_eq!(layout.close_btn, Win95Rect::new(398, 56, 16, 14));
        assert_eq!(layout.maximize_btn, Win95Rect::new(380, 56, 16, 14));
        assert_eq!(layout.minimize_btn, Win95Rect::new(364, 56, 16, 14));
        assert_eq!(layout.client_rect, Win95Rect::new(104, 72, 312, 214));
    }

    #[test]
    fn tile_vertically_and_horizontally_cover_workarea_and_skip_minimized() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        comp.add_window(Win95Window::new(1, Win95Rect::new(10, 10, 300, 200)));
        comp.add_window(Win95Window::new(2, Win95Rect::new(40, 40, 300, 200)));
        let mut minimized = Win95Window::new(3, Win95Rect::new(80, 80, 300, 200));
        minimized.minimized = true;
        comp.add_window(minimized);

        assert_eq!(comp.arrange(Win95TileMode::TileVertically), 2);
        assert_eq!(comp.window(1).unwrap().rect, Win95Rect::new(0, 0, 512, 740));
        assert_eq!(
            comp.window(2).unwrap().rect,
            Win95Rect::new(512, 0, 512, 740)
        );
        // Minimized window untouched.
        assert_eq!(
            comp.window(3).unwrap().rect,
            Win95Rect::new(80, 80, 300, 200)
        );

        assert_eq!(comp.arrange(Win95TileMode::TileHorizontally), 2);
        assert_eq!(
            comp.window(1).unwrap().rect,
            Win95Rect::new(0, 0, 1024, 370)
        );
        assert_eq!(
            comp.window(2).unwrap().rect,
            Win95Rect::new(0, 370, 1024, 370)
        );
    }

    #[test]
    fn cascade_arranges_stair_step_windows_within_workarea() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        comp.add_window(Win95Window::new(10, Win95Rect::new(0, 0, 200, 200)));
        comp.add_window(Win95Window::new(20, Win95Rect::new(0, 0, 200, 200)));
        comp.add_window(Win95Window::new(30, Win95Rect::new(0, 0, 200, 200)));

        assert_eq!(comp.arrange(Win95TileMode::Cascade), 3);
        let r1 = comp.window(10).unwrap().rect;
        let r2 = comp.window(20).unwrap().rect;
        let r3 = comp.window(30).unwrap().rect;

        assert_eq!(r1, Win95Rect::new(0, 0, 768, 555));
        assert_eq!(r2, Win95Rect::new(22, 22, 768, 555));
        assert_eq!(r3, Win95Rect::new(44, 44, 768, 555));
    }

    #[test]
    fn xor_drag_rect_tracks_wireframe_and_commits_or_cancels() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        comp.add_window(Win95Window::new(1, Win95Rect::new(100, 100, 300, 200)));

        let started = comp.begin_drag_rect(1, 150, 110).unwrap();
        assert!(!started.drag_full_windows);
        assert_eq!(started.origin_rect, Win95Rect::new(100, 100, 300, 200));

        // Move by (+120, +60); window itself does not move yet in wireframe mode.
        let updated = comp.update_drag_rect(270, 170).unwrap();
        assert_eq!(updated.current_rect, Win95Rect::new(220, 160, 300, 200));
        assert_eq!(
            comp.window(1).unwrap().rect,
            Win95Rect::new(100, 100, 300, 200)
        );

        let edges = updated.wireframe_edges();
        assert_eq!(edges[0], Win95Rect::new(220, 160, 300, 3));
        assert_eq!(edges[1], Win95Rect::new(220, 357, 300, 3));
        assert_eq!(edges[2], Win95Rect::new(220, 163, 3, 194));
        assert_eq!(edges[3], Win95Rect::new(517, 163, 3, 194));

        // Commit applies the wireframe rect to the window.
        let committed = comp.commit_drag_rect().unwrap();
        assert_eq!(committed, Win95Rect::new(220, 160, 300, 200));
        assert_eq!(comp.window(1).unwrap().rect, committed);

        // Cancel restores the original rect even in full-window drag mode.
        comp.drag_full_windows = true;
        comp.begin_drag_rect(1, 250, 170).unwrap();
        comp.update_drag_rect(350, 270).unwrap();
        assert_eq!(
            comp.window(1).unwrap().rect,
            Win95Rect::new(320, 260, 300, 200)
        );
        let canceled = comp.cancel_drag_rect().unwrap();
        assert_eq!(canceled, Win95Rect::new(220, 160, 300, 200));
        assert_eq!(comp.window(1).unwrap().rect, canceled);
    }

    #[test]
    fn magnetic_edge_docking_snaps_within_8px_to_workarea_and_sibling() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        comp.add_window(Win95Window::new(1, Win95Rect::new(0, 0, 400, 600)));
        comp.add_window(Win95Window::new(2, Win95Rect::new(500, 50, 300, 400)));

        // Within 6px of window 1's right edge (400) and 5px of workarea top (0).
        let docked = comp.dock_rect_to_edges(2, Win95Rect::new(406, 5, 300, 400));
        assert!(docked.snapped_x);
        assert!(docked.snapped_y);
        assert_eq!(docked.rect, Win95Rect::new(400, 0, 300, 400));

        // Beyond 8px tolerance (9px away) does not snap.
        let free = comp.dock_rect_to_edges(2, Win95Rect::new(409, 25, 300, 400));
        assert!(!free.snapped_x);
        assert!(!free.snapped_y);
        assert_eq!(free.rect, Win95Rect::new(409, 25, 300, 400));
    }

    #[test]
    fn automatic_split_detection_finds_touching_borders_within_8px() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        comp.add_window(Win95Window::new(1, Win95Rect::new(0, 0, 400, 500)));
        // 6px gap from window 1's right border (<= 8px) with vertical overlap 50..450.
        comp.add_window(Win95Window::new(2, Win95Rect::new(406, 50, 400, 400)));
        // 12px gap from window 2's right border (> 8px) should not pair.
        comp.add_window(Win95Window::new(3, Win95Rect::new(818, 50, 200, 400)));

        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].primary_hwnd, 1);
        assert_eq!(pairs[0].secondary_hwnd, 2);
        assert_eq!(pairs[0].axis, Win95SplitAxis::Vertical);
        assert_eq!(pairs[0].gap_px, 6);
        assert_eq!(pairs[0].divider_pos, 403);
        assert_eq!(pairs[0].span_start, 50);
        assert_eq!(pairs[0].span_end, 450);

        // Hit-test on the shared border succeeds; outside vertical span fails.
        assert!(comp.hit_test_split_divider(403, 200).is_some());
        assert!(comp.hit_test_split_divider(403, 10).is_none());
    }

    #[test]
    fn synchronized_vertical_divider_drag_resizes_both_windows_with_min_size_clamping() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        let mut left = Win95Window::new(1, Win95Rect::new(0, 0, 512, 740));
        left.min_width = 200;
        let mut right = Win95Window::new(2, Win95Rect::new(512, 0, 512, 740));
        right.min_width = 224;
        comp.add_window(left);
        comp.add_window(right);

        let session = comp.begin_divider_drag(512, 300).unwrap();
        assert_eq!(session.pair.axis, Win95SplitAxis::Vertical);
        assert!((session.split_ratio() - 0.5).abs() < 1e-5);

        // Drag divider right to x = 640 -> left=640, right=384.
        let (l_rect, r_rect) = comp.update_divider_drag(640, 300).unwrap();
        assert_eq!(l_rect, Win95Rect::new(0, 0, 640, 740));
        assert_eq!(r_rect, Win95Rect::new(640, 0, 384, 740));
        assert_eq!(l_rect.width + r_rect.width, 1024);

        // Drag far right beyond right window's min_width (1024 - 224 = 800).
        let (l_clamped, r_clamped) = comp.update_divider_drag(980, 300).unwrap();
        assert_eq!(l_clamped, Win95Rect::new(0, 0, 800, 740));
        assert_eq!(r_clamped, Win95Rect::new(800, 0, 224, 740));

        // Drag far left beyond left window's min_width (200).
        let (l_min, r_max) = comp.update_divider_drag(50, 300).unwrap();
        assert_eq!(l_min, Win95Rect::new(0, 0, 200, 740));
        assert_eq!(r_max, Win95Rect::new(200, 0, 824, 740));

        let final_pair = comp.end_divider_drag().unwrap();
        assert_eq!(final_pair.divider_pos, 200);
        assert!(comp.active_divider_session().is_none());
    }

    #[test]
    fn synchronized_horizontal_divider_drag_after_tile_horizontally() {
        let mut comp = DwmWin95Compositor::new(workarea_1024x740());
        let mut top = Win95Window::new(1, Win95Rect::new(0, 0, 400, 200));
        top.min_height = 140;
        let mut bottom = Win95Window::new(2, Win95Rect::new(100, 100, 400, 200));
        bottom.min_height = 160;
        comp.add_window(top);
        comp.add_window(bottom);

        assert_eq!(comp.tile_horizontally(), 2);
        let session = comp.begin_divider_drag(500, 370).unwrap();
        assert_eq!(session.pair.axis, Win95SplitAxis::Horizontal);

        // Drag divider up to y = 240.
        let (t_rect, b_rect) = comp.update_divider_drag(500, 240).unwrap();
        assert_eq!(t_rect, Win95Rect::new(0, 0, 1024, 240));
        assert_eq!(b_rect, Win95Rect::new(0, 240, 1024, 500));

        // Clamp against bottom min_height (740 - 160 = 580).
        let (t_clamped, b_clamped) = comp.update_divider_drag(500, 700).unwrap();
        assert_eq!(t_clamped, Win95Rect::new(0, 0, 1024, 580));
        assert_eq!(b_clamped, Win95Rect::new(0, 580, 1024, 160));
    }
}
