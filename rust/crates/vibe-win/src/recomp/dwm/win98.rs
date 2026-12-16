//! Windows 98 / 98 SE / Windows ME `user32` desktop window manager port.
//!
//! Direct 1:1 Rust port of `c_ref/dwm_win98.c` modeling:
//! - Classic Win98 / ME non-client frame metrics (4px 3D beveled borders, 18px
//!   caption bar, 16x14 classic caption buttons, `#000080 -> #1084D0` horizontal
//!   titlebar gradient, zero modern Aero/Mica animations).
//! - `TileHorizontally`, `TileVertically`, and `Cascade` (`user32!TileWindows`
//!   and `user32!CascadeWindows`).
//! - Full-window drag (`SPI_GETDRAGFULLWINDOWS`) vs classic XOR wireframe drag.
//! - Magnetic edge docking to workarea and neighbor borders (`<= 8px`).
//! - Automatic adjacent-border split-screen detection (`<= 8px`) and
//!   synchronized divider drag resizing both windows within workarea and
//!   min-size bounds.

#![forbid(unsafe_code)]

pub const DWM_WIN98_BORDER_WIDTH_PX: i32 = 4;
pub const DWM_WIN98_CAPTION_HEIGHT_PX: i32 = 18;
pub const DWM_WIN98_CAPTION_BTN_WIDTH_PX: i32 = 16;
pub const DWM_WIN98_CAPTION_BTN_HEIGHT_PX: i32 = 14;
pub const DWM_WIN98_CASCADE_STEP_PX: i32 = 22;
pub const DWM_WIN98_DEFAULT_MIN_WIDTH_PX: i32 = 112;
pub const DWM_WIN98_DEFAULT_MIN_HEIGHT_PX: i32 = 27;
pub const DWM_WIN98_MAGNETIC_TOLERANCE_PX: i32 = 8;
pub const DWM_WIN98_SPLIT_TOLERANCE_PX: i32 = 8;
pub const DWM_WIN98_SPLIT_MIN_SPAN_PX: i32 = 32;
pub const DWM_WIN98_DIVIDER_HIT_HALF_PX: i32 = 6;

/// Win98 / 98 SE classic palette in `0xAABBGGRR` format.
pub const DWM_WIN98_ACTIVE_LEFT_BGRA: u32 = 0xFF80_0000; // #000080
pub const DWM_WIN98_ACTIVE_RIGHT_BGRA: u32 = 0xFFD0_8410; // #1084D0
pub const DWM_WIN98_INACTIVE_LEFT_BGRA: u32 = 0xFF80_8080; // #808080
pub const DWM_WIN98_INACTIVE_RIGHT_BGRA: u32 = 0xFFB5_B5B5; // #B5B5B5
pub const DWM_WIN98_FACE_3D_BGRA: u32 = 0xFFC0_C0C0; // #C0C0C0
pub const DWM_WIN98_HIGHLIGHT_3D_BGRA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const DWM_WIN98_SHADOW_3D_BGRA: u32 = 0xFF80_8080; // #808080
pub const DWM_WIN98_DARK_SHADOW_3D_BGRA: u32 = 0xFF00_0000; // #000000

/// Windows ME updated Standard scheme palette in `0xAABBGGRR` format.
pub const DWM_WINME_ACTIVE_LEFT_BGRA: u32 = 0xFF6A_240A; // #0A246A
pub const DWM_WINME_ACTIVE_RIGHT_BGRA: u32 = 0xFFF0_CAA6; // #A6CAF0
pub const DWM_WINME_FACE_3D_BGRA: u32 = 0xFFC8_D0D4; // #D4D0C8

pub const DWM_WIN98_MDITILE_VERTICAL: u16 = 0x0000;
pub const DWM_WIN98_MDITILE_HORIZONTAL: u16 = 0x0001;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Win98Variant {
    Win98,
    Win98Se,
    WinMe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmWin98DragMode {
    FullWindow,
    Wireframe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmWin98LayoutAction {
    TileHorizontally,
    TileVertically,
    Cascade,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmWin98SplitAxis {
    Vertical,
    Horizontal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmWin98Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl DwmWin98Rect {
    #[inline]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin98FrameMetrics {
    pub border_width: i32,
    pub caption_height: i32,
    pub caption_btn_width: i32,
    pub caption_btn_height: i32,
    pub active_caption_left: u32,
    pub active_caption_right: u32,
    pub inactive_caption_left: u32,
    pub inactive_caption_right: u32,
    pub face_3d: u32,
    pub highlight_3d: u32,
    pub shadow_3d: u32,
    pub dark_shadow_3d: u32,
    pub gradient_captions: bool,
    pub drag_full_windows: bool,
    pub animations_enabled: bool,
}

impl Default for DwmWin98FrameMetrics {
    fn default() -> Self {
        dwm_win98_default_frame_metrics(Win98Variant::Win98)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin98Window {
    pub hwnd: u32,
    pub rect: DwmWin98Rect,
    pub restore_rect: DwmWin98Rect,
    pub min_width: i32,
    pub min_height: i32,
    pub visible: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub active: bool,
    pub z_order: i32,
}

impl DwmWin98Window {
    pub fn new(hwnd: u32, rect: DwmWin98Rect) -> Self {
        Self {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: DWM_WIN98_DEFAULT_MIN_WIDTH_PX,
            min_height: DWM_WIN98_DEFAULT_MIN_HEIGHT_PX,
            visible: true,
            minimized: false,
            maximized: false,
            active: false,
            z_order: 0,
        }
    }

    pub fn with_min_size(mut self, min_width: i32, min_height: i32) -> Self {
        self.min_width = min_width.max(1);
        self.min_height = min_height.max(1);
        self
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin98SplitPair {
    pub primary_hwnd: u32,
    pub secondary_hwnd: u32,
    pub axis: DwmWin98SplitAxis,
    pub divider_pos: i32,
    pub span_start: i32,
    pub span_end: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin98DockResult {
    pub rect: DwmWin98Rect,
    pub snapped_left: bool,
    pub snapped_right: bool,
    pub snapped_top: bool,
    pub snapped_bottom: bool,
    pub docked_to_hwnd: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin98DragSession {
    pub hwnd: u32,
    pub mode: DwmWin98DragMode,
    pub origin_rect: DwmWin98Rect,
    pub preview_rect: DwmWin98Rect,
    pub pointer_offset_x: i32,
    pub pointer_offset_y: i32,
    pub last_dock: DwmWin98DockResult,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWin98DividerDrag {
    pub pair: DwmWin98SplitPair,
    pub current_pos: i32,
}

#[inline]
fn isqrt_i32(n: i32) -> i32 {
    if n <= 0 {
        return 0;
    }
    let mut r = 1;
    while (r + 1) * (r + 1) <= n {
        r += 1;
    }
    r
}

pub const fn dwm_win98_default_frame_metrics(variant: Win98Variant) -> DwmWin98FrameMetrics {
    let (active_caption_left, active_caption_right, face_3d) = match variant {
        Win98Variant::WinMe => (
            DWM_WINME_ACTIVE_LEFT_BGRA,
            DWM_WINME_ACTIVE_RIGHT_BGRA,
            DWM_WINME_FACE_3D_BGRA,
        ),
        Win98Variant::Win98 | Win98Variant::Win98Se => (
            DWM_WIN98_ACTIVE_LEFT_BGRA,
            DWM_WIN98_ACTIVE_RIGHT_BGRA,
            DWM_WIN98_FACE_3D_BGRA,
        ),
    };
    DwmWin98FrameMetrics {
        border_width: DWM_WIN98_BORDER_WIDTH_PX,
        caption_height: DWM_WIN98_CAPTION_HEIGHT_PX,
        caption_btn_width: DWM_WIN98_CAPTION_BTN_WIDTH_PX,
        caption_btn_height: DWM_WIN98_CAPTION_BTN_HEIGHT_PX,
        active_caption_left,
        active_caption_right,
        inactive_caption_left: DWM_WIN98_INACTIVE_LEFT_BGRA,
        inactive_caption_right: DWM_WIN98_INACTIVE_RIGHT_BGRA,
        face_3d,
        highlight_3d: DWM_WIN98_HIGHLIGHT_3D_BGRA,
        shadow_3d: DWM_WIN98_SHADOW_3D_BGRA,
        dark_shadow_3d: DWM_WIN98_DARK_SHADOW_3D_BGRA,
        gradient_captions: true,
        drag_full_windows: true,
        animations_enabled: false,
    }
}

/// Computes the horizontal linear RGB gradient color for a Windows 98 / ME
/// titlebar column at `x` in `[0, width)`.
pub fn dwm_win98_titlebar_gradient_color(
    left_bgra: u32,
    right_bgra: u32,
    x: i32,
    width: i32,
    gradient_enabled: bool,
) -> u32 {
    if !gradient_enabled || width <= 1 {
        return left_bgra;
    }
    let clamped_x = x.clamp(0, width - 1);
    let denom = width - 1;

    let r0 = (left_bgra & 0xFF) as i32;
    let g0 = ((left_bgra >> 8) & 0xFF) as i32;
    let b0 = ((left_bgra >> 16) & 0xFF) as i32;

    let r1 = (right_bgra & 0xFF) as i32;
    let g1 = ((right_bgra >> 8) & 0xFF) as i32;
    let b1 = ((right_bgra >> 16) & 0xFF) as i32;

    let r = (r0 + ((r1 - r0) * clamped_x) / denom) as u32;
    let g = (g0 + ((g1 - g0) * clamped_x) / denom) as u32;
    let b = (b0 + ((b1 - b0) * clamped_x) / denom) as u32;
    0xFF00_0000 | (b << 16) | (g << 8) | r
}

/// Detects whether two visible, non-minimized, non-maximized windows touch
/// along an adjacent vertical or horizontal border within `tolerance_px`.
pub fn dwm_win98_detect_shared_border(
    a: &DwmWin98Window,
    b: &DwmWin98Window,
    tolerance_px: i32,
) -> Option<DwmWin98SplitPair> {
    if a.hwnd == b.hwnd
        || !a.visible
        || !b.visible
        || a.minimized
        || b.minimized
        || a.maximized
        || b.maximized
    {
        return None;
    }

    let a_right = a.rect.right();
    let b_right = b.rect.right();
    let a_bottom = a.rect.bottom();
    let b_bottom = b.rect.bottom();

    // Vertical shared border: a on left, b on right.
    let v_gap = (b.rect.x - a_right).abs();
    let y_start = a.rect.y.max(b.rect.y);
    let y_end = a_bottom.min(b_bottom);
    if v_gap <= tolerance_px && (y_end - y_start) >= DWM_WIN98_SPLIT_MIN_SPAN_PX {
        return Some(DwmWin98SplitPair {
            primary_hwnd: a.hwnd,
            secondary_hwnd: b.hwnd,
            axis: DwmWin98SplitAxis::Vertical,
            divider_pos: (a_right + b.rect.x) / 2,
            span_start: y_start,
            span_end: y_end,
        });
    }

    // Horizontal shared border: a on top, b on bottom.
    let h_gap = (b.rect.y - a_bottom).abs();
    let x_start = a.rect.x.max(b.rect.x);
    let x_end = a_right.min(b_right);
    if h_gap <= tolerance_px && (x_end - x_start) >= DWM_WIN98_SPLIT_MIN_SPAN_PX {
        return Some(DwmWin98SplitPair {
            primary_hwnd: a.hwnd,
            secondary_hwnd: b.hwnd,
            axis: DwmWin98SplitAxis::Horizontal,
            divider_pos: (a_bottom + b.rect.y) / 2,
            span_start: x_start,
            span_end: x_end,
        });
    }

    None
}

/// Synchronized divider drag: resizes both paired windows proportionally in
/// lockstep while clamping to each window's `min_width`/`min_height` and the
/// desktop `workarea`.
pub fn dwm_win98_apply_split_divider_drag(
    primary: &mut DwmWin98Window,
    secondary: &mut DwmWin98Window,
    axis: DwmWin98SplitAxis,
    requested_pos: i32,
    workarea: DwmWin98Rect,
) -> i32 {
    match axis {
        DwmWin98SplitAxis::Vertical => {
            let left_edge = primary.rect.x.max(workarea.x);
            let right_edge = secondary.rect.right().min(workarea.right());
            let mut min_pos = left_edge + primary.min_width;
            let mut max_pos = right_edge - secondary.min_width;
            if min_pos > max_pos {
                let mid = (left_edge + right_edge) / 2;
                min_pos = mid;
                max_pos = mid;
            }
            let clamped = requested_pos.clamp(min_pos, max_pos);
            primary.rect.x = left_edge;
            primary.rect.width = clamped - left_edge;
            secondary.rect.x = clamped;
            secondary.rect.width = right_edge - clamped;
            clamped
        }
        DwmWin98SplitAxis::Horizontal => {
            let top_edge = primary.rect.y.max(workarea.y);
            let bottom_edge = secondary.rect.bottom().min(workarea.bottom());
            let mut min_pos = top_edge + primary.min_height;
            let mut max_pos = bottom_edge - secondary.min_height;
            if min_pos > max_pos {
                let mid = (top_edge + bottom_edge) / 2;
                min_pos = mid;
                max_pos = mid;
            }
            let clamped = requested_pos.clamp(min_pos, max_pos);
            primary.rect.y = top_edge;
            primary.rect.height = clamped - top_edge;
            secondary.rect.y = clamped;
            secondary.rect.height = bottom_edge - clamped;
            clamped
        }
    }
}

/// Windows 98 / 98 SE / Windows ME `user32` desktop window manager state machine.
#[derive(Clone, Debug)]
pub struct DwmWin98Compositor {
    workarea: DwmWin98Rect,
    variant: Win98Variant,
    metrics: DwmWin98FrameMetrics,
    drag_mode: DwmWin98DragMode,
    magnetic_tolerance_px: i32,
    split_tolerance_px: i32,
    windows: Vec<DwmWin98Window>,
    active_drag: Option<DwmWin98DragSession>,
    active_divider: Option<DwmWin98DividerDrag>,
    next_z_order: i32,
}

impl DwmWin98Compositor {
    pub fn new(workarea: DwmWin98Rect) -> Self {
        Self::with_variant(workarea, Win98Variant::Win98)
    }

    pub fn with_variant(workarea: DwmWin98Rect, variant: Win98Variant) -> Self {
        let metrics = dwm_win98_default_frame_metrics(variant);
        Self {
            workarea,
            variant,
            metrics,
            drag_mode: if metrics.drag_full_windows {
                DwmWin98DragMode::FullWindow
            } else {
                DwmWin98DragMode::Wireframe
            },
            magnetic_tolerance_px: DWM_WIN98_MAGNETIC_TOLERANCE_PX,
            split_tolerance_px: DWM_WIN98_SPLIT_TOLERANCE_PX,
            windows: Vec::new(),
            active_drag: None,
            active_divider: None,
            next_z_order: 1,
        }
    }

    #[inline]
    pub const fn variant(&self) -> Win98Variant {
        self.variant
    }

    #[inline]
    pub const fn workarea(&self) -> DwmWin98Rect {
        self.workarea
    }

    pub fn set_workarea(&mut self, workarea: DwmWin98Rect) {
        self.workarea = workarea;
    }

    #[inline]
    pub const fn metrics(&self) -> &DwmWin98FrameMetrics {
        &self.metrics
    }

    /// Windows 98 / ME has zero modern Aero/Mica window animations.
    #[inline]
    pub const fn animations_enabled(&self) -> bool {
        false
    }

    pub fn set_gradient_captions(&mut self, enabled: bool) {
        self.metrics.gradient_captions = enabled;
    }

    #[inline]
    pub const fn drag_mode(&self) -> DwmWin98DragMode {
        self.drag_mode
    }

    pub fn set_drag_mode(&mut self, mode: DwmWin98DragMode) {
        self.drag_mode = mode;
        self.metrics.drag_full_windows = mode == DwmWin98DragMode::FullWindow;
    }

    #[inline]
    pub const fn active_drag(&self) -> Option<&DwmWin98DragSession> {
        self.active_drag.as_ref()
    }

    #[inline]
    pub const fn active_divider(&self) -> Option<&DwmWin98DividerDrag> {
        self.active_divider.as_ref()
    }

    pub fn windows(&self) -> &[DwmWin98Window] {
        &self.windows
    }

    pub fn window(&self, hwnd: u32) -> Option<&DwmWin98Window> {
        self.windows.iter().find(|w| w.hwnd == hwnd)
    }

    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut DwmWin98Window> {
        self.windows.iter_mut().find(|w| w.hwnd == hwnd)
    }

    pub fn add_window(&mut self, mut win: DwmWin98Window) {
        win.z_order = self.next_z_order;
        self.next_z_order += 1;
        if let Some(existing) = self.windows.iter_mut().find(|w| w.hwnd == win.hwnd) {
            *existing = win;
        } else {
            self.windows.push(win);
        }
    }

    pub fn remove_window(&mut self, hwnd: u32) -> bool {
        let before = self.windows.len();
        self.windows.retain(|w| w.hwnd != hwnd);
        if self.active_drag.map(|d| d.hwnd) == Some(hwnd) {
            self.active_drag = None;
        }
        if let Some(div) = self.active_divider {
            if div.pair.primary_hwnd == hwnd || div.pair.secondary_hwnd == hwnd {
                self.active_divider = None;
            }
        }
        self.windows.len() != before
    }

    pub fn focus_window(&mut self, hwnd: u32) -> bool {
        let mut found = false;
        let z = self.next_z_order;
        for w in &mut self.windows {
            if w.hwnd == hwnd {
                w.active = true;
                w.minimized = false;
                w.z_order = z;
                found = true;
            } else {
                w.active = false;
            }
        }
        if found {
            self.next_z_order += 1;
        }
        found
    }

    pub fn maximize_window(&mut self, hwnd: u32) -> bool {
        let wa = self.workarea;
        if let Some(w) = self.window_mut(hwnd) {
            if !w.maximized {
                w.restore_rect = w.rect;
                w.rect = wa;
                w.maximized = true;
                w.minimized = false;
            }
            true
        } else {
            false
        }
    }

    pub fn restore_window(&mut self, hwnd: u32) -> bool {
        if let Some(w) = self.window_mut(hwnd) {
            if w.maximized {
                w.rect = w.restore_rect;
                w.maximized = false;
            }
            w.minimized = false;
            true
        } else {
            false
        }
    }

    pub fn minimize_window(&mut self, hwnd: u32) -> bool {
        if let Some(w) = self.window_mut(hwnd) {
            w.minimized = true;
            w.active = false;
            true
        } else {
            false
        }
    }

    /// Computes the horizontal gradient color for the titlebar at column `x`.
    pub fn titlebar_gradient_color(&self, active: bool, x: i32, width: i32) -> u32 {
        let (left, right) = if active {
            (
                self.metrics.active_caption_left,
                self.metrics.active_caption_right,
            )
        } else {
            (
                self.metrics.inactive_caption_left,
                self.metrics.inactive_caption_right,
            )
        };
        dwm_win98_titlebar_gradient_color(left, right, x, width, self.metrics.gradient_captions)
    }

    /// Computes classic Win98 16x14 caption button rects inside the 18px caption
    /// bar in `[Close, Maximize/Restore, Minimize]` order.
    pub fn caption_button_rects(&self, win_rect: DwmWin98Rect) -> [DwmWin98Rect; 3] {
        let bw = self.metrics.border_width;
        let btn_w = self.metrics.caption_btn_width;
        let btn_h = self.metrics.caption_btn_height;
        let top = win_rect.y + bw + (self.metrics.caption_height - btn_h) / 2;
        let right_inner = win_rect.right() - bw - 2;

        let close_rect = DwmWin98Rect::new(right_inner - btn_w, top, btn_w, btn_h);
        // Classic Win98 puts a 2px gap between Close and Maximize, and 0px between Maximize and Minimize.
        let max_rect = DwmWin98Rect::new(close_rect.x - 2 - btn_w, top, btn_w, btn_h);
        let min_rect = DwmWin98Rect::new(max_rect.x - btn_w, top, btn_w, btn_h);
        [close_rect, max_rect, min_rect]
    }

    pub fn apply_layout(&mut self, action: DwmWin98LayoutAction) -> usize {
        match action {
            DwmWin98LayoutAction::TileHorizontally => self.tile_horizontally(),
            DwmWin98LayoutAction::TileVertically => self.tile_vertically(),
            DwmWin98LayoutAction::Cascade => self.cascade(),
        }
    }

    /// Windows 98 `user32!TileWindows(MDITILE_HORIZONTAL)`.
    pub fn tile_horizontally(&mut self) -> usize {
        self.tile_windows_impl(DWM_WIN98_MDITILE_HORIZONTAL)
    }

    /// Windows 98 `user32!TileWindows(MDITILE_VERTICAL)`.
    pub fn tile_vertically(&mut self) -> usize {
        self.tile_windows_impl(DWM_WIN98_MDITILE_VERTICAL)
    }

    fn tile_windows_impl(&mut self, flags: u16) -> usize {
        let eligible_indices: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.visible && !w.minimized)
            .map(|(i, _)| i)
            .collect();

        let eligible = eligible_indices.len();
        if eligible == 0 {
            return 0;
        }

        let n = eligible as i32;
        let primary_bands = isqrt_i32(n).max(1);
        let base_per_band = n / primary_bands;
        let extra_bands = n % primary_bands;
        let wa = self.workarea;

        let mut cursor = 0usize;
        if flags == DWM_WIN98_MDITILE_HORIZONTAL {
            let cols = primary_bands;
            let mut cur_x = wa.x;
            for c in 0..cols {
                let col_w = if c == cols - 1 {
                    wa.right() - cur_x
                } else {
                    wa.width / cols
                };
                let rows_in_col = base_per_band + if c >= cols - extra_bands { 1 } else { 0 };
                let mut cur_y = wa.y;
                for r in 0..rows_in_col {
                    let row_h = if r == rows_in_col - 1 {
                        wa.bottom() - cur_y
                    } else {
                        wa.height / rows_in_col
                    };
                    let idx = eligible_indices[cursor];
                    let w = &mut self.windows[idx];
                    w.maximized = false;
                    w.rect = DwmWin98Rect::new(cur_x, cur_y, col_w, row_h);
                    cur_y += row_h;
                    cursor += 1;
                }
                cur_x += col_w;
            }
        } else {
            let rows = primary_bands;
            let mut cur_y = wa.y;
            for r in 0..rows {
                let row_h = if r == rows - 1 {
                    wa.bottom() - cur_y
                } else {
                    wa.height / rows
                };
                let cols_in_row = base_per_band + if r >= rows - extra_bands { 1 } else { 0 };
                let mut cur_x = wa.x;
                for c in 0..cols_in_row {
                    let col_w = if c == cols_in_row - 1 {
                        wa.right() - cur_x
                    } else {
                        wa.width / cols_in_row
                    };
                    let idx = eligible_indices[cursor];
                    let w = &mut self.windows[idx];
                    w.maximized = false;
                    w.rect = DwmWin98Rect::new(cur_x, cur_y, col_w, row_h);
                    cur_x += col_w;
                    cursor += 1;
                }
                cur_y += row_h;
            }
        }

        cursor
    }

    /// Windows 98 `user32!CascadeWindows`: steps each visible non-minimized
    /// window diagonally by `DWM_WIN98_CASCADE_STEP_PX` (22px).
    pub fn cascade(&mut self) -> usize {
        let step = DWM_WIN98_CASCADE_STEP_PX;
        let wa = self.workarea;
        let base_w = (wa.width * 3) / 4;
        let base_h = (wa.height * 3) / 4;
        let max_steps_x = (wa.width - base_w) / step;
        let max_steps_y = (wa.height - base_h) / step;
        let max_steps = max_steps_x.min(max_steps_y).max(1);

        let mut placed = 0usize;
        let mut slot = 0i32;
        for w in &mut self.windows {
            if !w.visible || w.minimized {
                continue;
            }
            let width = base_w.max(w.min_width).min(wa.width);
            let height = base_h.max(w.min_height).min(wa.height);
            let offset = (slot % (max_steps + 1)) * step;
            w.maximized = false;
            w.rect = DwmWin98Rect::new(wa.x + offset, wa.y + offset, width, height);
            w.z_order = (placed as i32) + 1;
            slot += 1;
            placed += 1;
        }
        if placed > 0 {
            self.next_z_order = (placed as i32) + 1;
        }
        placed
    }

    /// Magnetic edge docking: snaps `proposed` to workarea boundaries and to
    /// adjacent visible window borders within `magnetic_tolerance_px` (`<= 8px`).
    pub fn magnetic_dock_rect(
        &self,
        moving_hwnd: u32,
        proposed: DwmWin98Rect,
    ) -> DwmWin98DockResult {
        let tol = self.magnetic_tolerance_px;
        let wa = self.workarea;

        let mut snapped_left = false;
        let mut snapped_right = false;
        let mut snapped_top = false;
        let mut snapped_bottom = false;
        let mut docked_to_hwnd: Option<u32> = None;

        let mut best_dx = tol + 1;
        let mut snap_x = proposed.x;
        let mut best_dy = tol + 1;
        let mut snap_y = proposed.y;

        // Workarea edge snapping.
        let d_wa_left = (proposed.x - wa.x).abs();
        if d_wa_left <= tol && d_wa_left < best_dx {
            best_dx = d_wa_left;
            snap_x = wa.x;
            snapped_left = true;
            snapped_right = false;
        }
        let d_wa_right = (proposed.right() - wa.right()).abs();
        if d_wa_right <= tol && d_wa_right < best_dx {
            best_dx = d_wa_right;
            snap_x = wa.right() - proposed.width;
            snapped_left = false;
            snapped_right = true;
        }

        let d_wa_top = (proposed.y - wa.y).abs();
        if d_wa_top <= tol && d_wa_top < best_dy {
            best_dy = d_wa_top;
            snap_y = wa.y;
            snapped_top = true;
            snapped_bottom = false;
        }
        let d_wa_bottom = (proposed.bottom() - wa.bottom()).abs();
        if d_wa_bottom <= tol && d_wa_bottom < best_dy {
            best_dy = d_wa_bottom;
            snap_y = wa.bottom() - proposed.height;
            snapped_top = false;
            snapped_bottom = true;
        }

        // Neighbor window border docking.
        for other in &self.windows {
            if other.hwnd == moving_hwnd || !other.visible || other.minimized {
                continue;
            }
            let y_overlap = proposed.bottom().min(other.rect.bottom())
                - proposed.y.max(other.rect.y);
            if y_overlap >= DWM_WIN98_SPLIT_MIN_SPAN_PX {
                let d_left_to_right = (proposed.x - other.rect.right()).abs();
                if d_left_to_right <= tol && d_left_to_right < best_dx {
                    best_dx = d_left_to_right;
                    snap_x = other.rect.right();
                    snapped_left = true;
                    snapped_right = false;
                    docked_to_hwnd = Some(other.hwnd);
                }
                let d_right_to_left = (proposed.right() - other.rect.x).abs();
                if d_right_to_left <= tol && d_right_to_left < best_dx {
                    best_dx = d_right_to_left;
                    snap_x = other.rect.x - proposed.width;
                    snapped_left = false;
                    snapped_right = true;
                    docked_to_hwnd = Some(other.hwnd);
                }
            }

            let x_overlap = proposed.right().min(other.rect.right())
                - proposed.x.max(other.rect.x);
            if x_overlap >= DWM_WIN98_SPLIT_MIN_SPAN_PX {
                let d_top_to_bottom = (proposed.y - other.rect.bottom()).abs();
                if d_top_to_bottom <= tol && d_top_to_bottom < best_dy {
                    best_dy = d_top_to_bottom;
                    snap_y = other.rect.bottom();
                    snapped_top = true;
                    snapped_bottom = false;
                    docked_to_hwnd = Some(other.hwnd);
                }
                let d_bottom_to_top = (proposed.bottom() - other.rect.y).abs();
                if d_bottom_to_top <= tol && d_bottom_to_top < best_dy {
                    best_dy = d_bottom_to_top;
                    snap_y = other.rect.y - proposed.height;
                    snapped_top = false;
                    snapped_bottom = true;
                    docked_to_hwnd = Some(other.hwnd);
                }
            }
        }

        DwmWin98DockResult {
            rect: DwmWin98Rect::new(snap_x, snap_y, proposed.width, proposed.height),
            snapped_left,
            snapped_right,
            snapped_top,
            snapped_bottom,
            docked_to_hwnd,
        }
    }

    pub fn begin_window_drag(&mut self, hwnd: u32, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(win) = self.window(hwnd).copied() else {
            return false;
        };
        if !win.visible || win.minimized || win.maximized {
            return false;
        }
        let initial_dock = DwmWin98DockResult {
            rect: win.rect,
            snapped_left: false,
            snapped_right: false,
            snapped_top: false,
            snapped_bottom: false,
            docked_to_hwnd: None,
        };
        self.active_drag = Some(DwmWin98DragSession {
            hwnd,
            mode: self.drag_mode,
            origin_rect: win.rect,
            preview_rect: win.rect,
            pointer_offset_x: pointer_x - win.rect.x,
            pointer_offset_y: pointer_y - win.rect.y,
            last_dock: initial_dock,
        });
        true
    }

    /// Updates an active drag. In `FullWindow` mode the window rect moves live;
    /// in `Wireframe` mode only `preview_rect` moves until `end_window_drag(true)`.
    pub fn update_window_drag(&mut self, pointer_x: i32, pointer_y: i32) -> Option<DwmWin98Rect> {
        let session = self.active_drag?;
        let proposed = DwmWin98Rect::new(
            pointer_x - session.pointer_offset_x,
            pointer_y - session.pointer_offset_y,
            session.origin_rect.width,
            session.origin_rect.height,
        );
        let dock = self.magnetic_dock_rect(session.hwnd, proposed);

        if let Some(drag) = &mut self.active_drag {
            drag.preview_rect = dock.rect;
            drag.last_dock = dock;
        }
        if session.mode == DwmWin98DragMode::FullWindow {
            if let Some(w) = self.window_mut(session.hwnd) {
                w.rect = dock.rect;
            }
        }
        Some(dock.rect)
    }

    pub fn end_window_drag(&mut self, commit: bool) -> Option<DwmWin98Rect> {
        let session = self.active_drag.take()?;
        let final_rect = if commit {
            session.preview_rect
        } else {
            session.origin_rect
        };
        if let Some(w) = self.window_mut(session.hwnd) {
            w.rect = final_rect;
        }
        Some(final_rect)
    }

    /// Automatically detects all pairs of windows whose borders touch within
    /// `split_tolerance_px` (`<= 8px`) with shared orthogonal overlap `>= 32px`.
    pub fn detect_split_pairs(&self) -> Vec<DwmWin98SplitPair> {
        let mut pairs = Vec::new();
        let len = self.windows.len();
        for i in 0..len {
            for j in 0..len {
                if i == j {
                    continue;
                }
                if let Some(pair) = dwm_win98_detect_shared_border(
                    &self.windows[i],
                    &self.windows[j],
                    self.split_tolerance_px,
                ) {
                    pairs.push(pair);
                }
            }
        }
        pairs
    }

    /// Hit-tests whether `(px, py)` lies on any detected split-screen divider.
    pub fn hit_test_split_divider(&self, px: i32, py: i32) -> Option<DwmWin98SplitPair> {
        for pair in self.detect_split_pairs() {
            let hit = match pair.axis {
                DwmWin98SplitAxis::Vertical => {
                    (px - pair.divider_pos).abs() <= DWM_WIN98_DIVIDER_HIT_HALF_PX
                        && py >= pair.span_start
                        && py <= pair.span_end
                }
                DwmWin98SplitAxis::Horizontal => {
                    (py - pair.divider_pos).abs() <= DWM_WIN98_DIVIDER_HIT_HALF_PX
                        && px >= pair.span_start
                        && px <= pair.span_end
                }
            };
            if hit {
                return Some(pair);
            }
        }
        None
    }

    pub fn begin_divider_drag(&mut self, px: i32, py: i32) -> Option<DwmWin98SplitPair> {
        let pair = self.hit_test_split_divider(px, py)?;
        self.active_divider = Some(DwmWin98DividerDrag {
            pair,
            current_pos: pair.divider_pos,
        });
        Some(pair)
    }

    pub fn update_divider_drag(&mut self, pointer_pos: i32) -> Option<i32> {
        let div = self.active_divider?;
        let clamped = self.drag_split_divider(
            div.pair.primary_hwnd,
            div.pair.secondary_hwnd,
            div.pair.axis,
            pointer_pos,
        )?;
        if let Some(active) = &mut self.active_divider {
            active.current_pos = clamped;
            active.pair.divider_pos = clamped;
        }
        Some(clamped)
    }

    pub fn end_divider_drag(&mut self) -> Option<DwmWin98SplitPair> {
        self.active_divider.take().map(|d| d.pair)
    }

    /// Directly resizes a paired split-screen boundary in lockstep while
    /// enforcing both windows' min-size constraints and workarea bounds.
    pub fn drag_split_divider(
        &mut self,
        primary_hwnd: u32,
        secondary_hwnd: u32,
        axis: DwmWin98SplitAxis,
        requested_pos: i32,
    ) -> Option<i32> {
        if primary_hwnd == secondary_hwnd {
            return None;
        }
        let primary_idx = self.windows.iter().position(|w| w.hwnd == primary_hwnd)?;
        let secondary_idx = self.windows.iter().position(|w| w.hwnd == secondary_hwnd)?;
        let wa = self.workarea;

        let clamped = if primary_idx < secondary_idx {
            let (left, right) = self.windows.split_at_mut(secondary_idx);
            dwm_win98_apply_split_divider_drag(
                &mut left[primary_idx],
                &mut right[0],
                axis,
                requested_pos,
                wa,
            )
        } else {
            let (left, right) = self.windows.split_at_mut(primary_idx);
            dwm_win98_apply_split_divider_drag(
                &mut right[0],
                &mut left[secondary_idx],
                axis,
                requested_pos,
                wa,
            )
        };
        Some(clamped)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workarea_800x572() -> DwmWin98Rect {
        // 800x600 screen with 28px Win98 taskbar at bottom.
        DwmWin98Rect::new(0, 0, 800, 572)
    }

    #[test]
    fn win98_and_winme_frame_metrics_and_gradient() {
        let comp98 = DwmWin98Compositor::new(workarea_800x572());
        let m = comp98.metrics();
        assert_eq!(m.border_width, 4);
        assert_eq!(m.caption_height, 18);
        assert_eq!(m.caption_btn_width, 16);
        assert_eq!(m.caption_btn_height, 14);
        assert_eq!(m.active_caption_left, DWM_WIN98_ACTIVE_LEFT_BGRA);
        assert_eq!(m.active_caption_right, DWM_WIN98_ACTIVE_RIGHT_BGRA);
        assert!(!m.animations_enabled);
        assert!(!comp98.animations_enabled());

        // Horizontal gradient endpoints and midpoint (#000080 -> #1084D0).
        assert_eq!(
            comp98.titlebar_gradient_color(true, 0, 101),
            DWM_WIN98_ACTIVE_LEFT_BGRA
        );
        assert_eq!(
            comp98.titlebar_gradient_color(true, 100, 101),
            DWM_WIN98_ACTIVE_RIGHT_BGRA
        );
        // Midpoint at x=50 of width=101: R=8, G=66 (0x42), B=168 (0xA8).
        assert_eq!(
            comp98.titlebar_gradient_color(true, 50, 101),
            0xFFA8_4208
        );

        // Windows ME palette variant.
        let mut comp_me = DwmWin98Compositor::with_variant(workarea_800x572(), Win98Variant::WinMe);
        assert_eq!(comp_me.variant(), Win98Variant::WinMe);
        assert_eq!(comp_me.metrics().face_3d, DWM_WINME_FACE_3D_BGRA);
        assert_eq!(
            comp_me.metrics().active_caption_left,
            DWM_WINME_ACTIVE_LEFT_BGRA
        );

        // Disabling gradient captions falls back to solid left color.
        comp_me.set_gradient_captions(false);
        assert_eq!(
            comp_me.titlebar_gradient_color(true, 50, 101),
            DWM_WINME_ACTIVE_LEFT_BGRA
        );
    }

    #[test]
    fn caption_button_geometry_matches_win98_16x14() {
        let comp = DwmWin98Compositor::new(workarea_800x572());
        let win = DwmWin98Rect::new(100, 50, 320, 240);
        let [close_r, max_r, min_r] = comp.caption_button_rects(win);
        assert_eq!(close_r, DwmWin98Rect::new(398, 56, 16, 14));
        assert_eq!(max_r, DwmWin98Rect::new(380, 56, 16, 14));
        assert_eq!(min_r, DwmWin98Rect::new(364, 56, 16, 14));
    }

    #[test]
    fn tile_vertically_and_horizontally_cover_workarea_with_zero_gap() {
        let mut comp = DwmWin98Compositor::new(DwmWin98Rect::new(0, 0, 801, 573));
        comp.add_window(DwmWin98Window::new(1, DwmWin98Rect::new(10, 10, 200, 150)));
        comp.add_window(DwmWin98Window::new(2, DwmWin98Rect::new(30, 30, 200, 150)));
        let mut minimized = DwmWin98Window::new(3, DwmWin98Rect::new(50, 50, 200, 150));
        minimized.minimized = true;
        comp.add_window(minimized);

        assert_eq!(comp.apply_layout(DwmWin98LayoutAction::TileVertically), 2);
        let w1 = comp.window(1).unwrap().rect;
        let w2 = comp.window(2).unwrap().rect;
        assert_eq!(w1, DwmWin98Rect::new(0, 0, 400, 573));
        assert_eq!(w2, DwmWin98Rect::new(400, 0, 401, 573));
        assert_eq!(w1.right(), w2.x);

        assert_eq!(comp.apply_layout(DwmWin98LayoutAction::TileHorizontally), 2);
        let w1h = comp.window(1).unwrap().rect;
        let w2h = comp.window(2).unwrap().rect;
        assert_eq!(w1h, DwmWin98Rect::new(0, 0, 801, 286));
        assert_eq!(w2h, DwmWin98Rect::new(0, 286, 801, 287));
        assert_eq!(w1h.bottom(), w2h.y);
    }

    #[test]
    fn tile_four_windows_creates_2x2_grid() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        for hwnd in 1..=4 {
            comp.add_window(DwmWin98Window::new(hwnd, DwmWin98Rect::new(0, 0, 200, 200)));
        }
        assert_eq!(comp.tile_vertically(), 4);
        assert_eq!(comp.window(1).unwrap().rect, DwmWin98Rect::new(0, 0, 400, 286));
        assert_eq!(comp.window(2).unwrap().rect, DwmWin98Rect::new(400, 0, 400, 286));
        assert_eq!(comp.window(3).unwrap().rect, DwmWin98Rect::new(0, 286, 400, 286));
        assert_eq!(comp.window(4).unwrap().rect, DwmWin98Rect::new(400, 286, 400, 286));
    }

    #[test]
    fn cascade_windows_steps_by_22px_and_orders_z() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        for hwnd in 1..=3 {
            comp.add_window(DwmWin98Window::new(hwnd, DwmWin98Rect::new(0, 0, 200, 150)));
        }
        assert_eq!(comp.apply_layout(DwmWin98LayoutAction::Cascade), 3);
        let w1 = comp.window(1).unwrap();
        let w2 = comp.window(2).unwrap();
        let w3 = comp.window(3).unwrap();
        assert_eq!(w1.rect, DwmWin98Rect::new(0, 0, 600, 429));
        assert_eq!(w2.rect, DwmWin98Rect::new(22, 22, 600, 429));
        assert_eq!(w3.rect, DwmWin98Rect::new(44, 44, 600, 429));
        assert!(w1.z_order < w2.z_order && w2.z_order < w3.z_order);
    }

    #[test]
    fn full_window_vs_wireframe_drag_and_cancel() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        comp.add_window(DwmWin98Window::new(1, DwmWin98Rect::new(100, 100, 300, 200)));

        // Wireframe mode: window rect stays frozen until commit.
        comp.set_drag_mode(DwmWin98DragMode::Wireframe);
        assert!(comp.begin_window_drag(1, 150, 110));
        let preview = comp.update_window_drag(250, 160).unwrap();
        assert_eq!(preview, DwmWin98Rect::new(200, 150, 300, 200));
        assert_eq!(comp.window(1).unwrap().rect, DwmWin98Rect::new(100, 100, 300, 200));
        assert_eq!(comp.end_window_drag(true), Some(DwmWin98Rect::new(200, 150, 300, 200)));
        assert_eq!(comp.window(1).unwrap().rect, DwmWin98Rect::new(200, 150, 300, 200));

        // Full-window mode: moves live, and cancel restores origin.
        comp.set_drag_mode(DwmWin98DragMode::FullWindow);
        assert!(comp.begin_window_drag(1, 250, 160));
        let live = comp.update_window_drag(300, 210).unwrap();
        assert_eq!(live, DwmWin98Rect::new(250, 200, 300, 200));
        assert_eq!(comp.window(1).unwrap().rect, live);
        assert_eq!(comp.end_window_drag(false), Some(DwmWin98Rect::new(200, 150, 300, 200)));
        assert_eq!(comp.window(1).unwrap().rect, DwmWin98Rect::new(200, 150, 300, 200));
    }

    #[test]
    fn magnetic_edge_docking_to_workarea_and_neighbor_within_8px() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        comp.add_window(DwmWin98Window::new(1, DwmWin98Rect::new(0, 0, 350, 400)));
        comp.add_window(DwmWin98Window::new(2, DwmWin98Rect::new(400, 0, 300, 400)));

        // Within 8px of window 1's right edge (350) and workarea top (0).
        let dock = comp.magnetic_dock_rect(2, DwmWin98Rect::new(357, 6, 300, 400));
        assert_eq!(dock.rect, DwmWin98Rect::new(350, 0, 300, 400));
        assert!(dock.snapped_left);
        assert!(dock.snapped_top);
        assert_eq!(dock.docked_to_hwnd, Some(1));

        // 9px away does not snap.
        let no_dock = comp.magnetic_dock_rect(2, DwmWin98Rect::new(359, 9, 300, 400));
        assert_eq!(no_dock.rect, DwmWin98Rect::new(359, 9, 300, 400));
        assert!(!no_dock.snapped_left);
        assert_eq!(no_dock.docked_to_hwnd, None);
    }

    #[test]
    fn automatic_adjacent_border_split_detection_and_synchronized_divider_drag() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        comp.add_window(
            DwmWin98Window::new(10, DwmWin98Rect::new(0, 0, 396, 572)).with_min_size(150, 100),
        );
        // 6px gap (<= 8px tolerance) triggers automatic split-screen detection.
        comp.add_window(
            DwmWin98Window::new(20, DwmWin98Rect::new(402, 0, 398, 572)).with_min_size(200, 100),
        );

        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].primary_hwnd, 10);
        assert_eq!(pairs[0].secondary_hwnd, 20);
        assert_eq!(pairs[0].axis, DwmWin98SplitAxis::Vertical);
        assert_eq!(pairs[0].divider_pos, 399);

        // Pointer hit-test and synchronized divider drag.
        let hit = comp.begin_divider_drag(400, 250).unwrap();
        assert_eq!(hit.primary_hwnd, 10);

        let pos = comp.update_divider_drag(500).unwrap();
        assert_eq!(pos, 500);
        assert_eq!(comp.window(10).unwrap().rect, DwmWin98Rect::new(0, 0, 500, 572));
        assert_eq!(comp.window(20).unwrap().rect, DwmWin98Rect::new(500, 0, 300, 572));

        // Clamp against secondary min_width (200 => max divider x = 800 - 200 = 600).
        let clamped_hi = comp.update_divider_drag(750).unwrap();
        assert_eq!(clamped_hi, 600);
        assert_eq!(comp.window(10).unwrap().rect.width, 600);
        assert_eq!(comp.window(20).unwrap().rect.width, 200);

        // Clamp against primary min_width (150 => min divider x = 150).
        let clamped_lo = comp.update_divider_drag(50).unwrap();
        assert_eq!(clamped_lo, 150);
        assert_eq!(comp.window(10).unwrap().rect.width, 150);
        assert_eq!(comp.window(20).unwrap().rect.width, 650);

        assert!(comp.end_divider_drag().is_some());
    }

    #[test]
    fn horizontal_split_detection_and_synchronized_drag() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        comp.add_window(
            DwmWin98Window::new(1, DwmWin98Rect::new(0, 0, 800, 200)).with_min_size(120, 80),
        );
        comp.add_window(
            DwmWin98Window::new(2, DwmWin98Rect::new(0, 200, 800, 372)).with_min_size(120, 120),
        );

        assert_eq!(comp.tile_horizontally(), 2);
        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].axis, DwmWin98SplitAxis::Horizontal);
        assert_eq!(pairs[0].divider_pos, 286);

        let moved = comp.begin_divider_drag(400, 286);
        assert!(moved.is_some());
        let new_y = comp.update_divider_drag(350).unwrap();
        assert_eq!(new_y, 350);
        assert_eq!(comp.window(1).unwrap().rect, DwmWin98Rect::new(0, 0, 800, 350));
        assert_eq!(comp.window(2).unwrap().rect, DwmWin98Rect::new(0, 350, 800, 222));

        // Clamp to bottom window min_height (120 => max y = 572 - 120 = 452).
        assert_eq!(comp.update_divider_drag(540), Some(452));
        assert_eq!(comp.window(2).unwrap().rect.height, 120);
        comp.end_divider_drag();
    }

    #[test]
    fn split_detection_rejects_gaps_over_8px_or_small_overlap() {
        let mut comp = DwmWin98Compositor::new(workarea_800x572());
        comp.add_window(DwmWin98Window::new(1, DwmWin98Rect::new(0, 0, 300, 400)));
        // 9px gap exceeds tolerance.
        comp.add_window(DwmWin98Window::new(2, DwmWin98Rect::new(309, 0, 300, 400)));
        assert!(comp.detect_split_pairs().is_empty());

        // Move within 8px, but overlap only 20px (< 32px minimum).
        comp.window_mut(2).unwrap().rect = DwmWin98Rect::new(300, 380, 300, 192);
        assert!(comp.detect_split_pairs().is_empty());
    }
}
