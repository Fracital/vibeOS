//! Reassembled Windows Vista `dwm.exe` / `uDWM.dll` 1.0 compositor port.
//!
//! Direct 1:1 Rust port of `c_ref/dwm_vista.c` modeling Windows Vista
//! Desktop Window Manager (6.0.6000 through 6.0.6002):
//! - Aero Glass blur + diagonal specular reflection with 8px rounded top corners
//!   and 8px visible glass border.
//! - Iconic Vista opaque-black maximized window titlebar (square 0px corners,
//!   translucency disabled on maximized chrome).
//! - Glass glow caption buttons (Close 45x19 red glow, Min/Max 26x19 cyan-blue
//!   glass glow).
//! - Flip 3D (`Win+Tab`) cyclic Z-order perspective stack.
//! - Magnetic edge docking to workarea and neighbor window borders (`<= 8px`).
//! - Automatic adjacent-border split-screen detection (`<= 8px` tolerance) and
//!   synchronized divider drag resizing both paired windows in lockstep within
//!   `min_width`/`min_height` and workarea bounds.

#![forbid(unsafe_code)]

// ---------------------------------------------------------------------------
// Authentic Windows Vista uDWM.dll 1.0 constants (1:1 with dwm_vista.c)
// ---------------------------------------------------------------------------

pub const DWM_VISTA_TOP_CORNER_RADIUS_PX: i32 = 8;
pub const DWM_VISTA_BOTTOM_CORNER_RADIUS_PX: i32 = 0;
pub const DWM_VISTA_MAXIMIZED_CORNER_RADIUS_PX: i32 = 0;
pub const DWM_VISTA_BORDER_WIDTH_PX: i32 = 8;
pub const DWM_VISTA_CAPTION_HEIGHT_PX: i32 = 29;
pub const DWM_VISTA_CLOSE_BTN_WIDTH_PX: i32 = 45;
pub const DWM_VISTA_MINMAX_BTN_WIDTH_PX: i32 = 26;
pub const DWM_VISTA_CAPTION_BTN_HEIGHT_PX: i32 = 19;
pub const DWM_VISTA_CAPTION_BTN_GAP_PX: i32 = 1;
pub const DWM_VISTA_CAPTION_BTN_TOP_INSET_PX: i32 = 1;
pub const DWM_VISTA_CAPTION_BTN_RIGHT_INSET_PX: i32 = 6;

pub const DWM_VISTA_GLASS_BLUR_RADIUS_PX: i32 = 20;
pub const DWM_VISTA_GLASS_COLORIZATION_BGRA: u32 = 0xA64B_89B8;
pub const DWM_VISTA_GLASS_INACTIVE_BGRA: u32 = 0x6692_B8D4;
pub const DWM_VISTA_GLASS_SPECULAR_INTENSITY: u8 = 72;
pub const DWM_VISTA_GLASS_SPECULAR_ANGLE_DEG: i32 = 45;

pub const DWM_VISTA_MAXIMIZED_TITLEBAR_BGRA: u32 = 0xFF00_0000;
pub const DWM_VISTA_MAXIMIZED_INACTIVE_BGRA: u32 = 0xFF1A_1A1A;
pub const DWM_VISTA_MAXIMIZED_SHEEN_BGRA: u32 = 0x28FF_FFFF;

pub const DWM_VISTA_CLOSE_GLOW_BGRA: u32 = 0xE024_24E0;
pub const DWM_VISTA_MINMAX_GLOW_BGRA: u32 = 0xC8F0_B446;
pub const DWM_VISTA_BTN_IDLE_GLASS_BGRA: u32 = 0x55FF_FFFF;

pub const DWM_VISTA_DOCK_TOLERANCE_PX: i32 = 8;
pub const DWM_VISTA_SPLIT_TOLERANCE_PX: i32 = 8;
pub const DWM_VISTA_SPLIT_MIN_OVERLAP_PX: i32 = 32;
pub const DWM_VISTA_DIVIDER_HIT_HALF_PX: i32 = 6;
pub const DWM_VISTA_DIVIDER_BAR_WIDTH_PX: i32 = 8;

pub const DWM_VISTA_FLIP3D_TILT_DEG: i32 = 35;
pub const DWM_VISTA_FLIP3D_Z_STEP: i32 = 120;
pub const DWM_VISTA_FLIP3D_X_STEP_PX: i32 = 48;
pub const DWM_VISTA_FLIP3D_Y_STEP_PX: i32 = 24;
pub const DWM_VISTA_FLIP3D_MAX_VISIBLE_SLOTS: usize = 12;

// ---------------------------------------------------------------------------
// Core geometry and state structures
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmVistaRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl DwmVistaRect {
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
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmVistaWindowState {
    Normal = 0,
    Maximized = 1,
    Minimized = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmVistaSplitAxis {
    /// Left | Right shared vertical border.
    Vertical = 0,
    /// Top / Bottom shared horizontal border.
    Horizontal = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmVistaTitlebarMode {
    /// Translucent Aero Glass blur + diagonal specular reflection.
    AeroGlass = 0,
    /// Maximized window opaque black chrome (Vista uDWM.dll 1.0 behavior).
    OpaqueBlack = 1,
    /// Vista Basic fallback when DWM composition is disabled.
    Basic = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmVistaCaptionButtonKind {
    Minimize,
    MaximizeRestore,
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmVistaCaptionButtonState {
    Idle,
    Hover,
    Pressed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaCaptionButtonLayout {
    pub minimize: DwmVistaRect,
    pub maximize_restore: DwmVistaRect,
    pub close: DwmVistaRect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaResolvedTitlebar {
    pub mode: DwmVistaTitlebarMode,
    pub top_corner_radius: i32,
    pub bottom_corner_radius: i32,
    pub fill_bgra: u32,
    pub blur_radius: i32,
    pub specular_intensity: u8,
    pub specular_angle_deg: i32,
    pub opaque_black: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaFrameMetrics {
    pub top_corner_radius: i32,
    pub bottom_corner_radius: i32,
    pub border_width: i32,
    pub caption_height: i32,
    pub close_btn_width: i32,
    pub minmax_btn_width: i32,
    pub caption_btn_height: i32,
    pub glass_blur_radius: i32,
    pub specular_intensity: u8,
    pub specular_angle_deg: i32,
    pub active_glass_color: u32,
    pub inactive_glass_color: u32,
    pub maximized_active_color: u32,
    pub maximized_inactive_color: u32,
    pub close_glow_color: u32,
    pub minmax_glow_color: u32,
}

impl Default for DwmVistaFrameMetrics {
    fn default() -> Self {
        dwm_vista_default_frame_metrics()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaTopLevelWindow {
    pub hwnd: u32,
    pub rect: DwmVistaRect,
    pub restore_rect: DwmVistaRect,
    pub min_width: i32,
    pub min_height: i32,
    pub state: DwmVistaWindowState,
    pub visible: bool,
    pub active: bool,
    pub glass_enabled: bool,
    pub z_order: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaSplitPair {
    /// Left (vertical) or Top (horizontal) window handle.
    pub primary_hwnd: u32,
    /// Right (vertical) or Bottom (horizontal) window handle.
    pub secondary_hwnd: u32,
    pub axis: DwmVistaSplitAxis,
    /// X coordinate for vertical split, Y coordinate for horizontal split.
    pub divider_pos: i32,
    pub span_start: i32,
    pub span_end: i32,
}

impl DwmVistaSplitPair {
    /// Returns the visual divider bar rectangle for rendering or hit testing.
    pub const fn divider_rect(&self) -> DwmVistaRect {
        let half = DWM_VISTA_DIVIDER_BAR_WIDTH_PX / 2;
        match self.axis {
            DwmVistaSplitAxis::Vertical => DwmVistaRect::new(
                self.divider_pos - half,
                self.span_start,
                DWM_VISTA_DIVIDER_BAR_WIDTH_PX,
                self.span_end - self.span_start,
            ),
            DwmVistaSplitAxis::Horizontal => DwmVistaRect::new(
                self.span_start,
                self.divider_pos - half,
                self.span_end - self.span_start,
                DWM_VISTA_DIVIDER_BAR_WIDTH_PX,
            ),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaActiveDividerDrag {
    pub primary_hwnd: u32,
    pub secondary_hwnd: u32,
    pub axis: DwmVistaSplitAxis,
    pub divider_pos: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmVistaFlip3dSlot {
    pub hwnd: u32,
    /// 0 = front-most selected candidate in the Win+Tab stack.
    pub slot_index: u32,
    pub offset_x: i32,
    pub offset_y: i32,
    pub z_depth: i32,
    pub tilt_deg: i32,
    /// 1000 = 1.0x scale.
    pub scale_permille: u16,
    pub opacity: u8,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct DwmVistaFlip3dState {
    pub active: bool,
    /// Ordered list of eligible window handles (front-most first when Flip 3D began).
    pub order: Vec<u32>,
    /// Index into `order` currently rotated to the front of the 3D stack.
    pub selected_index: usize,
}

// ---------------------------------------------------------------------------
// Direct 1:1 C reference port functions
// ---------------------------------------------------------------------------

pub const fn dwm_vista_default_frame_metrics() -> DwmVistaFrameMetrics {
    DwmVistaFrameMetrics {
        top_corner_radius: DWM_VISTA_TOP_CORNER_RADIUS_PX,
        bottom_corner_radius: DWM_VISTA_BOTTOM_CORNER_RADIUS_PX,
        border_width: DWM_VISTA_BORDER_WIDTH_PX,
        caption_height: DWM_VISTA_CAPTION_HEIGHT_PX,
        close_btn_width: DWM_VISTA_CLOSE_BTN_WIDTH_PX,
        minmax_btn_width: DWM_VISTA_MINMAX_BTN_WIDTH_PX,
        caption_btn_height: DWM_VISTA_CAPTION_BTN_HEIGHT_PX,
        glass_blur_radius: DWM_VISTA_GLASS_BLUR_RADIUS_PX,
        specular_intensity: DWM_VISTA_GLASS_SPECULAR_INTENSITY,
        specular_angle_deg: DWM_VISTA_GLASS_SPECULAR_ANGLE_DEG,
        active_glass_color: DWM_VISTA_GLASS_COLORIZATION_BGRA,
        inactive_glass_color: DWM_VISTA_GLASS_INACTIVE_BGRA,
        maximized_active_color: DWM_VISTA_MAXIMIZED_TITLEBAR_BGRA,
        maximized_inactive_color: DWM_VISTA_MAXIMIZED_INACTIVE_BGRA,
        close_glow_color: DWM_VISTA_CLOSE_GLOW_BGRA,
        minmax_glow_color: DWM_VISTA_MINMAX_GLOW_BGRA,
    }
}

pub const fn dwm_vista_resolve_titlebar_mode(
    win: &DwmVistaTopLevelWindow,
    composition_enabled: bool,
) -> DwmVistaTitlebarMode {
    if !composition_enabled || !win.glass_enabled {
        return DwmVistaTitlebarMode::Basic;
    }
    if matches!(win.state, DwmVistaWindowState::Maximized) {
        return DwmVistaTitlebarMode::OpaqueBlack;
    }
    DwmVistaTitlebarMode::AeroGlass
}

pub const fn dwm_vista_effective_top_corner_radius(win: &DwmVistaTopLevelWindow) -> i32 {
    if matches!(win.state, DwmVistaWindowState::Maximized) {
        DWM_VISTA_MAXIMIZED_CORNER_RADIUS_PX
    } else {
        DWM_VISTA_TOP_CORNER_RADIUS_PX
    }
}

pub const fn dwm_vista_compute_flip3d_slot(hwnd: u32, slot_index: u32) -> DwmVistaFlip3dSlot {
    let idx = slot_index as i32;
    let raw_scale = 1000 - idx * 55;
    let scale = if raw_scale < 450 { 450 } else { raw_scale };
    let raw_alpha = 255 - idx * 18;
    let alpha = if raw_alpha < 75 { 75 } else { raw_alpha };

    DwmVistaFlip3dSlot {
        hwnd,
        slot_index,
        offset_x: idx * DWM_VISTA_FLIP3D_X_STEP_PX,
        offset_y: -idx * DWM_VISTA_FLIP3D_Y_STEP_PX,
        z_depth: idx * DWM_VISTA_FLIP3D_Z_STEP,
        tilt_deg: DWM_VISTA_FLIP3D_TILT_DEG,
        scale_permille: scale as u16,
        opacity: alpha as u8,
    }
}

pub fn dwm_vista_magnetic_dock(
    candidate: DwmVistaRect,
    moving_hwnd: u32,
    workarea: DwmVistaRect,
    neighbors: &[DwmVistaTopLevelWindow],
) -> DwmVistaRect {
    let mut out = candidate;
    let tol = DWM_VISTA_DOCK_TOLERANCE_PX;

    let wa_right = workarea.right();
    let wa_bottom = workarea.bottom();

    if (out.x - workarea.x).abs() <= tol {
        out.x = workarea.x;
    } else if (out.right() - wa_right).abs() <= tol {
        out.x = wa_right - out.width;
    }

    if (out.y - workarea.y).abs() <= tol {
        out.y = workarea.y;
    } else if (out.bottom() - wa_bottom).abs() <= tol {
        out.y = wa_bottom - out.height;
    }

    for n in neighbors {
        if n.hwnd == moving_hwnd || !n.visible || n.state == DwmVistaWindowState::Minimized {
            continue;
        }
        let n_right = n.rect.right();
        let n_bottom = n.rect.bottom();

        let ov_y_start = out.y.max(n.rect.y);
        let ov_y_end = out.bottom().min(n_bottom);
        if (ov_y_end - ov_y_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX {
            if (out.x - n_right).abs() <= tol {
                out.x = n_right;
            } else if (out.right() - n.rect.x).abs() <= tol {
                out.x = n.rect.x - out.width;
            }
        }

        let ov_x_start = out.x.max(n.rect.x);
        let ov_x_end = out.right().min(n_right);
        if (ov_x_end - ov_x_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX {
            if (out.y - n_bottom).abs() <= tol {
                out.y = n_bottom;
            } else if (out.bottom() - n.rect.y).abs() <= tol {
                out.y = n.rect.y - out.height;
            }
        }
    }

    out
}

pub fn dwm_vista_detect_shared_border(
    a: &DwmVistaTopLevelWindow,
    b: &DwmVistaTopLevelWindow,
) -> Option<DwmVistaSplitPair> {
    if a.hwnd == b.hwnd || !a.visible || !b.visible {
        return None;
    }
    if a.state == DwmVistaWindowState::Minimized || b.state == DwmVistaWindowState::Minimized {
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
    if v_gap <= DWM_VISTA_SPLIT_TOLERANCE_PX && (y_end - y_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX
    {
        return Some(DwmVistaSplitPair {
            primary_hwnd: a.hwnd,
            secondary_hwnd: b.hwnd,
            axis: DwmVistaSplitAxis::Vertical,
            divider_pos: (a_right + b.rect.x) / 2,
            span_start: y_start,
            span_end: y_end,
        });
    }

    // Horizontal shared border: a on top, b on bottom.
    let h_gap = (b.rect.y - a_bottom).abs();
    let x_start = a.rect.x.max(b.rect.x);
    let x_end = a_right.min(b_right);
    if h_gap <= DWM_VISTA_SPLIT_TOLERANCE_PX && (x_end - x_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX
    {
        return Some(DwmVistaSplitPair {
            primary_hwnd: a.hwnd,
            secondary_hwnd: b.hwnd,
            axis: DwmVistaSplitAxis::Horizontal,
            divider_pos: (a_bottom + b.rect.y) / 2,
            span_start: x_start,
            span_end: x_end,
        });
    }

    None
}

pub fn dwm_vista_apply_split_divider_drag(
    primary: &mut DwmVistaTopLevelWindow,
    secondary: &mut DwmVistaTopLevelWindow,
    axis: DwmVistaSplitAxis,
    requested_pos: i32,
    workarea: DwmVistaRect,
) -> i32 {
    match axis {
        DwmVistaSplitAxis::Vertical => {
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
            primary.rect.width = clamped - primary.rect.x;
            secondary.rect.x = clamped;
            secondary.rect.width = right_edge - clamped;
            clamped
        }
        DwmVistaSplitAxis::Horizontal => {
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
            primary.rect.height = clamped - primary.rect.y;
            secondary.rect.y = clamped;
            secondary.rect.height = bottom_edge - clamped;
            clamped
        }
    }
}

// ---------------------------------------------------------------------------
// Stateful Windows Vista uDWM.dll 1.0 compositor
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct DwmVistaCompositor {
    workarea: DwmVistaRect,
    metrics: DwmVistaFrameMetrics,
    composition_enabled: bool,
    windows: Vec<DwmVistaTopLevelWindow>,
    next_z_order: i32,
    flip3d: DwmVistaFlip3dState,
    active_divider_drag: Option<DwmVistaActiveDividerDrag>,
}

impl DwmVistaCompositor {
    pub fn new(workarea: DwmVistaRect) -> Self {
        Self {
            workarea,
            metrics: dwm_vista_default_frame_metrics(),
            composition_enabled: true,
            windows: Vec::new(),
            next_z_order: 1,
            flip3d: DwmVistaFlip3dState::default(),
            active_divider_drag: None,
        }
    }

    pub const fn workarea(&self) -> DwmVistaRect {
        self.workarea
    }

    pub fn set_workarea(&mut self, workarea: DwmVistaRect) {
        self.workarea = workarea;
        for win in &mut self.windows {
            if win.state == DwmVistaWindowState::Maximized {
                win.rect = workarea;
            }
        }
    }

    pub const fn metrics(&self) -> DwmVistaFrameMetrics {
        self.metrics
    }

    pub fn set_colorization(&mut self, active_glass_bgra: u32, inactive_glass_bgra: u32) {
        self.metrics.active_glass_color = active_glass_bgra;
        self.metrics.inactive_glass_color = inactive_glass_bgra;
    }

    pub const fn composition_enabled(&self) -> bool {
        self.composition_enabled
    }

    pub fn set_composition_enabled(&mut self, enabled: bool) {
        self.composition_enabled = enabled;
        if !enabled {
            self.exit_flip3d();
        }
    }

    pub fn add_window(
        &mut self,
        hwnd: u32,
        rect: DwmVistaRect,
        min_width: i32,
        min_height: i32,
    ) -> &DwmVistaTopLevelWindow {
        for w in &mut self.windows {
            w.active = false;
        }
        let z = self.next_z_order;
        self.next_z_order += 1;
        let win = DwmVistaTopLevelWindow {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: min_width.max(1),
            min_height: min_height.max(1),
            state: DwmVistaWindowState::Normal,
            visible: true,
            active: true,
            glass_enabled: true,
            z_order: z,
        };
        if let Some(pos) = self.windows.iter().position(|w| w.hwnd == hwnd) {
            self.windows[pos] = win;
            &self.windows[pos]
        } else {
            self.windows.push(win);
            self.windows.last().expect("window was just pushed")
        }
    }

    pub fn remove_window(&mut self, hwnd: u32) -> Option<DwmVistaTopLevelWindow> {
        let idx = self.windows.iter().position(|w| w.hwnd == hwnd)?;
        if let Some(drag) = self.active_divider_drag {
            if drag.primary_hwnd == hwnd || drag.secondary_hwnd == hwnd {
                self.active_divider_drag = None;
            }
        }
        if self.flip3d.active {
            self.flip3d.order.retain(|&h| h != hwnd);
            if self.flip3d.order.is_empty() {
                self.flip3d.active = false;
                self.flip3d.selected_index = 0;
            } else if self.flip3d.selected_index >= self.flip3d.order.len() {
                self.flip3d.selected_index = 0;
            }
        }
        Some(self.windows.remove(idx))
    }

    pub fn window(&self, hwnd: u32) -> Option<&DwmVistaTopLevelWindow> {
        self.windows.iter().find(|w| w.hwnd == hwnd)
    }

    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut DwmVistaTopLevelWindow> {
        self.windows.iter_mut().find(|w| w.hwnd == hwnd)
    }

    pub fn windows(&self) -> &[DwmVistaTopLevelWindow] {
        &self.windows
    }

    pub fn focus_window(&mut self, hwnd: u32) -> bool {
        if !self.windows.iter().any(|w| w.hwnd == hwnd) {
            return false;
        }
        let z = self.next_z_order;
        self.next_z_order += 1;
        for w in &mut self.windows {
            if w.hwnd == hwnd {
                w.active = true;
                w.z_order = z;
                if w.state == DwmVistaWindowState::Minimized {
                    w.state = DwmVistaWindowState::Normal;
                }
            } else {
                w.active = false;
            }
        }
        true
    }

    /// Maximizes a window, switching its Vista titlebar into opaque-black mode
    /// with 0px square corners.
    pub fn maximize_window(&mut self, hwnd: u32) -> bool {
        let workarea = self.workarea;
        let Some(win) = self.window_mut(hwnd) else {
            return false;
        };
        if win.state == DwmVistaWindowState::Normal {
            win.restore_rect = win.rect;
        }
        win.rect = workarea;
        win.state = DwmVistaWindowState::Maximized;
        self.focus_window(hwnd);
        true
    }

    /// Restores a maximized or minimized window to its saved `restore_rect`,
    /// re-enabling Aero Glass and 8px rounded top corners.
    pub fn restore_window(&mut self, hwnd: u32) -> bool {
        let Some(win) = self.window_mut(hwnd) else {
            return false;
        };
        if win.state != DwmVistaWindowState::Normal {
            win.rect = win.restore_rect;
            win.state = DwmVistaWindowState::Normal;
        }
        self.focus_window(hwnd);
        true
    }

    pub fn minimize_window(&mut self, hwnd: u32) -> bool {
        let Some(win) = self.window_mut(hwnd) else {
            return false;
        };
        if win.state == DwmVistaWindowState::Normal {
            win.restore_rect = win.rect;
        }
        win.state = DwmVistaWindowState::Minimized;
        win.active = false;
        true
    }

    /// Resolves the effective Vista titlebar appearance for `hwnd`, including
    /// Aero Glass blur + specular reflection vs opaque-black maximized state.
    pub fn resolve_titlebar(&self, hwnd: u32) -> Option<DwmVistaResolvedTitlebar> {
        let win = self.window(hwnd)?;
        let mode = dwm_vista_resolve_titlebar_mode(win, self.composition_enabled);
        let top_corner_radius = dwm_vista_effective_top_corner_radius(win);

        let (fill_bgra, blur_radius, specular_intensity, opaque_black) = match mode {
            DwmVistaTitlebarMode::AeroGlass => {
                let color = if win.active {
                    self.metrics.active_glass_color
                } else {
                    self.metrics.inactive_glass_color
                };
                (
                    color,
                    self.metrics.glass_blur_radius,
                    self.metrics.specular_intensity,
                    false,
                )
            }
            DwmVistaTitlebarMode::OpaqueBlack => {
                let color = if win.active {
                    self.metrics.maximized_active_color
                } else {
                    self.metrics.maximized_inactive_color
                };
                (color, 0, self.metrics.specular_intensity / 2, true)
            }
            DwmVistaTitlebarMode::Basic => {
                let color = if win.active { 0xFF99_B4D1 } else { 0xFFBF_CDDB };
                (color, 0, 0, false)
            }
        };

        Some(DwmVistaResolvedTitlebar {
            mode,
            top_corner_radius,
            bottom_corner_radius: self.metrics.bottom_corner_radius,
            fill_bgra,
            blur_radius,
            specular_intensity,
            specular_angle_deg: self.metrics.specular_angle_deg,
            opaque_black,
        })
    }

    /// Computes Vista glass caption button rectangles (`Close` 45x19,
    /// `MaximizeRestore` 26x19, `Minimize` 26x19) anchored to the top-right
    /// of the window frame.
    pub fn caption_button_layout(&self, hwnd: u32) -> Option<DwmVistaCaptionButtonLayout> {
        let win = self.window(hwnd)?;
        let top = win.rect.y + DWM_VISTA_CAPTION_BTN_TOP_INSET_PX;
        let btn_h = self.metrics.caption_btn_height;
        let gap = DWM_VISTA_CAPTION_BTN_GAP_PX;

        let close_x =
            win.rect.right() - DWM_VISTA_CAPTION_BTN_RIGHT_INSET_PX - self.metrics.close_btn_width;
        let close = DwmVistaRect::new(close_x, top, self.metrics.close_btn_width, btn_h);

        let max_x = close_x - gap - self.metrics.minmax_btn_width;
        let maximize_restore =
            DwmVistaRect::new(max_x, top, self.metrics.minmax_btn_width, btn_h);

        let min_x = max_x - gap - self.metrics.minmax_btn_width;
        let minimize = DwmVistaRect::new(min_x, top, self.metrics.minmax_btn_width, btn_h);

        Some(DwmVistaCaptionButtonLayout {
            minimize,
            maximize_restore,
            close,
        })
    }

    /// Returns the Vista glass glow BGRA color for a caption button state.
    pub const fn caption_button_glow_color(
        &self,
        kind: DwmVistaCaptionButtonKind,
        state: DwmVistaCaptionButtonState,
    ) -> u32 {
        match (kind, state) {
            (_, DwmVistaCaptionButtonState::Idle) => DWM_VISTA_BTN_IDLE_GLASS_BGRA,
            (DwmVistaCaptionButtonKind::Close, DwmVistaCaptionButtonState::Hover) => {
                self.metrics.close_glow_color
            }
            (DwmVistaCaptionButtonKind::Close, DwmVistaCaptionButtonState::Pressed) => 0xFF1A_1AC0,
            (
                DwmVistaCaptionButtonKind::Minimize | DwmVistaCaptionButtonKind::MaximizeRestore,
                DwmVistaCaptionButtonState::Hover,
            ) => self.metrics.minmax_glow_color,
            (
                DwmVistaCaptionButtonKind::Minimize | DwmVistaCaptionButtonKind::MaximizeRestore,
                DwmVistaCaptionButtonState::Pressed,
            ) => 0xE8C8_8E28,
        }
    }

    // -----------------------------------------------------------------------
    // Flip 3D (Win+Tab) Z-order perspective stack
    // -----------------------------------------------------------------------

    /// Enters Windows Vista Flip 3D mode (requires composition enabled).
    /// Orders visible non-minimized windows by descending `z_order` (front-most first).
    pub fn enter_flip3d(&mut self) -> &[u32] {
        self.flip3d.order.clear();
        self.flip3d.selected_index = 0;

        if !self.composition_enabled {
            self.flip3d.active = false;
            return &self.flip3d.order;
        }

        let mut eligible: Vec<(i32, u32)> = self
            .windows
            .iter()
            .filter(|w| w.visible && w.state != DwmVistaWindowState::Minimized)
            .map(|w| (w.z_order, w.hwnd))
            .collect();
        eligible.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

        self.flip3d.order = eligible.into_iter().map(|(_, hwnd)| hwnd).collect();
        self.flip3d.active = !self.flip3d.order.is_empty();
        &self.flip3d.order
    }

    pub fn exit_flip3d(&mut self) {
        self.flip3d.active = false;
        self.flip3d.order.clear();
        self.flip3d.selected_index = 0;
    }

    pub fn flip3d_state(&self) -> &DwmVistaFlip3dState {
        &self.flip3d
    }

    /// Cycles forward (`Win+Tab`) through the Flip 3D stack and returns the
    /// newly front-most window handle.
    pub fn flip3d_cycle_next(&mut self) -> Option<u32> {
        if !self.flip3d.active || self.flip3d.order.is_empty() {
            return None;
        }
        self.flip3d.selected_index = (self.flip3d.selected_index + 1) % self.flip3d.order.len();
        self.flip3d_selected_hwnd()
    }

    /// Cycles backward (`Win+Shift+Tab`) through the Flip 3D stack.
    pub fn flip3d_cycle_prev(&mut self) -> Option<u32> {
        if !self.flip3d.active || self.flip3d.order.is_empty() {
            return None;
        }
        let len = self.flip3d.order.len();
        self.flip3d.selected_index = (self.flip3d.selected_index + len - 1) % len;
        self.flip3d_selected_hwnd()
    }

    pub fn flip3d_selected_hwnd(&self) -> Option<u32> {
        if !self.flip3d.active {
            return None;
        }
        self.flip3d.order.get(self.flip3d.selected_index).copied()
    }

    /// Commits the currently selected Flip 3D window, bringing it to the top
    /// of the Z-order and exiting Flip 3D.
    pub fn flip3d_commit_selection(&mut self) -> Option<u32> {
        let hwnd = self.flip3d_selected_hwnd()?;
        self.exit_flip3d();
        self.focus_window(hwnd);
        Some(hwnd)
    }

    /// Computes the rotated 3D perspective slot layout for all visible windows
    /// in Flip 3D, with `selected_index` at slot 0 (front-most).
    pub fn flip3d_stack_layout(&self) -> Vec<DwmVistaFlip3dSlot> {
        if !self.flip3d.active || self.flip3d.order.is_empty() {
            return Vec::new();
        }
        let len = self.flip3d.order.len();
        let visible_count = len.min(DWM_VISTA_FLIP3D_MAX_VISIBLE_SLOTS);
        let mut slots = Vec::with_capacity(visible_count);
        for slot_idx in 0..visible_count {
            let order_idx = (self.flip3d.selected_index + slot_idx) % len;
            let hwnd = self.flip3d.order[order_idx];
            slots.push(dwm_vista_compute_flip3d_slot(hwnd, slot_idx as u32));
        }
        slots
    }

    // -----------------------------------------------------------------------
    // Magnetic edge docking & adjacent-border split-screen divider drag
    // -----------------------------------------------------------------------

    /// Moves `hwnd` to `candidate` after applying magnetic docking against the
    /// desktop workarea and all other visible non-minimized window borders.
    pub fn move_window_with_magnetic_dock(
        &mut self,
        hwnd: u32,
        candidate: DwmVistaRect,
    ) -> Option<DwmVistaRect> {
        let idx = self.windows.iter().position(|w| w.hwnd == hwnd)?;
        let docked = dwm_vista_magnetic_dock(candidate, hwnd, self.workarea, &self.windows);
        let win = &mut self.windows[idx];
        win.rect = docked;
        if win.state == DwmVistaWindowState::Normal {
            win.restore_rect = docked;
        }
        Some(docked)
    }

    /// Automatically detects all pairs of visible non-minimized windows whose
    /// adjacent borders touch within `DWM_VISTA_SPLIT_TOLERANCE_PX` (`<= 8px`).
    pub fn detect_split_pairs(&self) -> Vec<DwmVistaSplitPair> {
        let mut pairs = Vec::new();
        let n = self.windows.len();
        for i in 0..n {
            for j in (i + 1)..n {
                let a = &self.windows[i];
                let b = &self.windows[j];
                if let Some(pair) = dwm_vista_detect_shared_border(a, b) {
                    pairs.push(pair);
                } else if let Some(pair) = dwm_vista_detect_shared_border(b, a) {
                    pairs.push(pair);
                }
            }
        }
        pairs
    }

    /// Hit-tests `(px, py)` against all detected shared split dividers within
    /// `DWM_VISTA_DIVIDER_HIT_HALF_PX`.
    pub fn hit_test_split_divider(&self, px: i32, py: i32) -> Option<DwmVistaSplitPair> {
        let half = DWM_VISTA_DIVIDER_HIT_HALF_PX;
        for pair in self.detect_split_pairs() {
            let hit = match pair.axis {
                DwmVistaSplitAxis::Vertical => {
                    (px - pair.divider_pos).abs() <= half
                        && py >= pair.span_start
                        && py <= pair.span_end
                }
                DwmVistaSplitAxis::Horizontal => {
                    (py - pair.divider_pos).abs() <= half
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

    pub fn begin_split_divider_drag(&mut self, px: i32, py: i32) -> Option<DwmVistaActiveDividerDrag> {
        let pair = self.hit_test_split_divider(px, py)?;
        let drag = DwmVistaActiveDividerDrag {
            primary_hwnd: pair.primary_hwnd,
            secondary_hwnd: pair.secondary_hwnd,
            axis: pair.axis,
            divider_pos: pair.divider_pos,
        };
        self.active_divider_drag = Some(drag);
        Some(drag)
    }

    pub fn update_split_divider_drag(&mut self, requested_pos: i32) -> Option<i32> {
        let drag = self.active_divider_drag?;
        let new_pos = self.apply_split_divider_drag(
            drag.primary_hwnd,
            drag.secondary_hwnd,
            drag.axis,
            requested_pos,
        )?;
        if let Some(active) = &mut self.active_divider_drag {
            active.divider_pos = new_pos;
        }
        Some(new_pos)
    }

    pub fn end_split_divider_drag(&mut self) -> Option<DwmVistaActiveDividerDrag> {
        self.active_divider_drag.take()
    }

    pub const fn active_divider_drag(&self) -> Option<DwmVistaActiveDividerDrag> {
        self.active_divider_drag
    }

    /// Synchronously resizes two paired windows sharing a split divider while
    /// enforcing both windows' `min_width`/`min_height` and workarea bounds.
    pub fn apply_split_divider_drag(
        &mut self,
        primary_hwnd: u32,
        secondary_hwnd: u32,
        axis: DwmVistaSplitAxis,
        requested_pos: i32,
    ) -> Option<i32> {
        if primary_hwnd == secondary_hwnd {
            return None;
        }
        let p_idx = self.windows.iter().position(|w| w.hwnd == primary_hwnd)?;
        let s_idx = self.windows.iter().position(|w| w.hwnd == secondary_hwnd)?;

        let workarea = self.workarea;
        let (primary, secondary) = if p_idx < s_idx {
            let (left, right) = self.windows.split_at_mut(s_idx);
            (&mut left[p_idx], &mut right[0])
        } else {
            let (left, right) = self.windows.split_at_mut(p_idx);
            (&mut right[0], &mut left[s_idx])
        };

        let clamped = dwm_vista_apply_split_divider_drag(
            primary,
            secondary,
            axis,
            requested_pos,
            workarea,
        );
        if primary.state == DwmVistaWindowState::Normal {
            primary.restore_rect = primary.rect;
        }
        if secondary.state == DwmVistaWindowState::Normal {
            secondary.restore_rect = secondary.rect;
        }
        Some(clamped)
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn test_workarea() -> DwmVistaRect {
        DwmVistaRect::new(0, 0, 1280, 760)
    }

    #[test]
    fn aero_glass_frame_metrics_and_caption_buttons() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        comp.add_window(1, DwmVistaRect::new(100, 80, 640, 480), 200, 150);

        let metrics = comp.metrics();
        assert_eq!(metrics.top_corner_radius, 8);
        assert_eq!(metrics.bottom_corner_radius, 0);
        assert_eq!(metrics.border_width, 8);
        assert_eq!(metrics.caption_height, 29);
        assert_eq!(metrics.glass_blur_radius, 20);
        assert_eq!(metrics.specular_intensity, 72);
        assert_eq!(metrics.specular_angle_deg, 45);

        let titlebar = comp.resolve_titlebar(1).expect("titlebar");
        assert_eq!(titlebar.mode, DwmVistaTitlebarMode::AeroGlass);
        assert_eq!(titlebar.top_corner_radius, 8);
        assert_eq!(titlebar.blur_radius, 20);
        assert_eq!(titlebar.specular_intensity, 72);
        assert!(!titlebar.opaque_black);
        assert_eq!(titlebar.fill_bgra, DWM_VISTA_GLASS_COLORIZATION_BGRA);

        let btns = comp.caption_button_layout(1).expect("buttons");
        assert_eq!(btns.close.width, 45);
        assert_eq!(btns.close.height, 19);
        assert_eq!(btns.maximize_restore.width, 26);
        assert_eq!(btns.minimize.width, 26);
        assert_eq!(btns.close.right(), 100 + 640 - DWM_VISTA_CAPTION_BTN_RIGHT_INSET_PX);
        assert_eq!(btns.maximize_restore.right() + DWM_VISTA_CAPTION_BTN_GAP_PX, btns.close.x);
        assert_eq!(
            btns.minimize.right() + DWM_VISTA_CAPTION_BTN_GAP_PX,
            btns.maximize_restore.x
        );

        assert_eq!(
            comp.caption_button_glow_color(
                DwmVistaCaptionButtonKind::Close,
                DwmVistaCaptionButtonState::Hover
            ),
            DWM_VISTA_CLOSE_GLOW_BGRA
        );
        assert_eq!(
            comp.caption_button_glow_color(
                DwmVistaCaptionButtonKind::MaximizeRestore,
                DwmVistaCaptionButtonState::Hover
            ),
            DWM_VISTA_MINMAX_GLOW_BGRA
        );
        assert_eq!(
            comp.caption_button_glow_color(
                DwmVistaCaptionButtonKind::Minimize,
                DwmVistaCaptionButtonState::Idle
            ),
            DWM_VISTA_BTN_IDLE_GLASS_BGRA
        );
    }

    #[test]
    fn maximized_window_uses_opaque_black_titlebar_and_square_corners() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        let orig = DwmVistaRect::new(120, 90, 500, 400);
        comp.add_window(10, orig, 200, 150);

        assert!(comp.maximize_window(10));
        let win = comp.window(10).expect("win");
        assert_eq!(win.state, DwmVistaWindowState::Maximized);
        assert_eq!(win.rect, test_workarea());
        assert_eq!(win.restore_rect, orig);

        let tb_max = comp.resolve_titlebar(10).expect("maximized titlebar");
        assert_eq!(tb_max.mode, DwmVistaTitlebarMode::OpaqueBlack);
        assert!(tb_max.opaque_black);
        assert_eq!(tb_max.fill_bgra, DWM_VISTA_MAXIMIZED_TITLEBAR_BGRA);
        assert_eq!(tb_max.top_corner_radius, 0);
        assert_eq!(tb_max.blur_radius, 0);

        // Restoring returns to Aero Glass with 8px rounded top corners.
        assert!(comp.restore_window(10));
        let win_restored = comp.window(10).expect("win");
        assert_eq!(win_restored.state, DwmVistaWindowState::Normal);
        assert_eq!(win_restored.rect, orig);

        let tb_norm = comp.resolve_titlebar(10).expect("normal titlebar");
        assert_eq!(tb_norm.mode, DwmVistaTitlebarMode::AeroGlass);
        assert!(!tb_norm.opaque_black);
        assert_eq!(tb_norm.top_corner_radius, 8);
        assert_eq!(tb_norm.blur_radius, DWM_VISTA_GLASS_BLUR_RADIUS_PX);
    }

    #[test]
    fn composition_disabled_falls_back_to_vista_basic_and_exits_flip3d() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        comp.add_window(1, DwmVistaRect::new(40, 40, 400, 300), 160, 120);
        comp.add_window(2, DwmVistaRect::new(80, 80, 400, 300), 160, 120);

        assert_eq!(comp.enter_flip3d(), &[2, 1]);
        assert!(comp.flip3d_state().active);

        comp.set_composition_enabled(false);
        assert!(!comp.flip3d_state().active);

        let tb = comp.resolve_titlebar(2).expect("basic titlebar");
        assert_eq!(tb.mode, DwmVistaTitlebarMode::Basic);
        assert_eq!(tb.blur_radius, 0);
        assert_eq!(tb.specular_intensity, 0);
    }

    #[test]
    fn flip3d_z_order_stack_cycles_and_commits() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        comp.add_window(101, DwmVistaRect::new(0, 0, 400, 300), 150, 100);
        comp.add_window(102, DwmVistaRect::new(50, 50, 400, 300), 150, 100);
        comp.add_window(103, DwmVistaRect::new(100, 100, 400, 300), 150, 100);
        comp.add_window(104, DwmVistaRect::new(120, 120, 400, 300), 150, 100);
        comp.minimize_window(104); // Minimized windows are excluded from Flip 3D.

        // Front-most first: 103, 102, 101.
        assert_eq!(comp.enter_flip3d(), &[103, 102, 101]);
        assert_eq!(comp.flip3d_selected_hwnd(), Some(103));

        // Cycle forward twice: 102 -> 101.
        assert_eq!(comp.flip3d_cycle_next(), Some(102));
        assert_eq!(comp.flip3d_cycle_next(), Some(101));

        let layout = comp.flip3d_stack_layout();
        assert_eq!(layout.len(), 3);
        assert_eq!(layout[0].hwnd, 101);
        assert_eq!(layout[0].slot_index, 0);
        assert_eq!(layout[0].z_depth, 0);
        assert_eq!(layout[0].scale_permille, 1000);
        assert_eq!(layout[1].hwnd, 103);
        assert_eq!(layout[1].slot_index, 1);
        assert_eq!(layout[1].z_depth, DWM_VISTA_FLIP3D_Z_STEP);
        assert!(layout[1].scale_permille < layout[0].scale_permille);
        assert_eq!(layout[2].hwnd, 102);

        // Cycle backward once: back to 102.
        assert_eq!(comp.flip3d_cycle_prev(), Some(102));

        // Commit brings 102 to top of Z-order and exits Flip 3D.
        assert_eq!(comp.flip3d_commit_selection(), Some(102));
        assert!(!comp.flip3d_state().active);
        assert!(comp.window(102).unwrap().active);
        assert!(comp.window(102).unwrap().z_order > comp.window(103).unwrap().z_order);
    }

    #[test]
    fn magnetic_edge_docking_snaps_to_workarea_and_neighbor() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        comp.add_window(1, DwmVistaRect::new(0, 0, 600, 760), 200, 150);
        comp.add_window(2, DwmVistaRect::new(700, 0, 500, 760), 200, 150);

        // Dragging window 2 within 6px of window 1's right edge snaps flush to x=600.
        let docked = comp
            .move_window_with_magnetic_dock(2, DwmVistaRect::new(606, 5, 500, 760))
            .expect("docked");
        assert_eq!(docked.x, 600);
        assert_eq!(docked.y, 0); // Also snapped to workarea top (5 <= 8).

        // Dragging beyond 8px does not magnetically snap.
        let free = comp
            .move_window_with_magnetic_dock(2, DwmVistaRect::new(612, 20, 500, 700))
            .expect("free");
        assert_eq!(free.x, 612);
        assert_eq!(free.y, 20);
    }

    #[test]
    fn adjacent_border_split_detection_and_synchronized_vertical_divider_drag() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        // Two windows with a 4px gap (<= 8px tolerance) sharing vertical span 0..760.
        comp.add_window(1, DwmVistaRect::new(0, 0, 638, 760), 240, 200);
        comp.add_window(2, DwmVistaRect::new(642, 0, 638, 760), 240, 200);

        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        let pair = pairs[0];
        assert_eq!(pair.primary_hwnd, 1);
        assert_eq!(pair.secondary_hwnd, 2);
        assert_eq!(pair.axis, DwmVistaSplitAxis::Vertical);
        assert_eq!(pair.divider_pos, 640);
        assert_eq!(pair.span_start, 0);
        assert_eq!(pair.span_end, 760);

        // Hit-test near the shared border begins synchronized divider drag.
        let drag = comp.begin_split_divider_drag(643, 300).expect("hit divider");
        assert_eq!(drag.divider_pos, 640);

        // Drag divider right to x=800: left grows to 800, right shrinks to 480.
        let pos = comp.update_split_divider_drag(800).expect("update drag");
        assert_eq!(pos, 800);
        assert_eq!(comp.window(1).unwrap().rect, DwmVistaRect::new(0, 0, 800, 760));
        assert_eq!(comp.window(2).unwrap().rect, DwmVistaRect::new(800, 0, 480, 760));

        // Pushing past secondary min_width (240) clamps to 1280 - 240 = 1040.
        let clamped_hi = comp.update_split_divider_drag(1200).expect("clamp hi");
        assert_eq!(clamped_hi, 1040);
        assert_eq!(comp.window(1).unwrap().rect.width, 1040);
        assert_eq!(comp.window(2).unwrap().rect.x, 1040);
        assert_eq!(comp.window(2).unwrap().rect.width, 240);

        // Pushing past primary min_width (240) clamps to 240.
        let clamped_lo = comp.update_split_divider_drag(50).expect("clamp lo");
        assert_eq!(clamped_lo, 240);
        assert_eq!(comp.window(1).unwrap().rect.width, 240);
        assert_eq!(comp.window(2).unwrap().rect.x, 240);
        assert_eq!(comp.window(2).unwrap().rect.width, 1040);

        assert!(comp.end_split_divider_drag().is_some());
        assert!(comp.active_divider_drag().is_none());
    }

    #[test]
    fn adjacent_border_split_detection_and_synchronized_horizontal_divider_drag() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        // Top and bottom windows touching flush at y=380.
        comp.add_window(11, DwmVistaRect::new(0, 0, 1280, 380), 200, 160);
        comp.add_window(12, DwmVistaRect::new(0, 380, 1280, 380), 200, 160);

        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].axis, DwmVistaSplitAxis::Horizontal);
        assert_eq!(pairs[0].divider_pos, 380);

        assert!(comp.begin_split_divider_drag(500, 380).is_some());
        let pos = comp.update_split_divider_drag(500).expect("drag down");
        assert_eq!(pos, 500);
        assert_eq!(comp.window(11).unwrap().rect.height, 500);
        assert_eq!(comp.window(12).unwrap().rect.y, 500);
        assert_eq!(comp.window(12).unwrap().rect.height, 260);

        // Clamp against bottom min_height (160): max y = 760 - 160 = 600.
        let clamped = comp.update_split_divider_drag(700).expect("clamp bottom");
        assert_eq!(clamped, 600);
        assert_eq!(comp.window(11).unwrap().rect.height, 600);
        assert_eq!(comp.window(12).unwrap().rect.y, 600);
        assert_eq!(comp.window(12).unwrap().rect.height, 160);
    }

    #[test]
    fn split_detection_ignores_gaps_over_8px_or_minimized_windows() {
        let mut comp = DwmVistaCompositor::new(test_workarea());
        comp.add_window(1, DwmVistaRect::new(0, 0, 500, 600), 200, 150);
        comp.add_window(2, DwmVistaRect::new(509, 0, 500, 600), 200, 150); // 9px gap
        assert!(comp.detect_split_pairs().is_empty());

        // Move within 8px -> detected.
        comp.window_mut(2).unwrap().rect.x = 508;
        assert_eq!(comp.detect_split_pairs().len(), 1);

        // Minimize window 2 -> no longer detected.
        comp.minimize_window(2);
        assert!(comp.detect_split_pairs().is_empty());
    }
}
