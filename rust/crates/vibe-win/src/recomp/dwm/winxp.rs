//! Windows XP (`win32k.sys` + `uxtheme.dll` Luna) Window Manager and Compositor.
//!
//! Direct 1:1 Rust port of `c_ref/dwm_winxp.c`:
//! - Authentic Windows XP (NT 5.1, Build 2600) non-Aero instant layout (zero modern
//!   Win7/10/11 Aero Snap, Quadrant Snap, or Glass blur animations).
//! - Luna visual style metrics (Blue, Olive Green, Silver): 30px rounded-top titlebar,
//!   4px sizing frame, 8px top corner radius, 21x21 caption buttons.
//! - `TileHorizontally`, `TileVertically`, and `Cascade` window arrangement.
//! - Full-window drag (`SPI_GETDRAGFULLWINDOWS`) with `DrawDragRect` XOR wireframe option.
//! - Magnetic edge/border docking (`<= 8px`) and automatic adjacent-border split-screen
//!   detection with synchronized divider drag.

#![forbid(unsafe_code)]

pub const WINXP_TITLEBAR_HEIGHT: i32 = 30;
pub const WINXP_BORDER_WIDTH: i32 = 4;
pub const WINXP_TOP_CORNER_RADIUS: i32 = 8;
pub const WINXP_CAPTION_BTN_SIZE: i32 = 21;
pub const WINXP_CAPTION_BTN_GAP: i32 = 2;
pub const WINXP_CASCADE_STEP_PX: i32 = 29;
pub const WINXP_DOCK_THRESHOLD_PX: i32 = 8;
pub const WINXP_SPLIT_THRESHOLD_PX: i32 = 8;

/// Axis-aligned rectangle in logical desktop pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WinXpRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl WinXpRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    pub fn overlap_x(self, other: Self) -> (i32, i32) {
        let start = self.x.max(other.x);
        let end = self.right().min(other.right());
        (start, end)
    }

    pub fn overlap_y(self, other: Self) -> (i32, i32) {
        let start = self.y.max(other.y);
        let end = self.bottom().min(other.bottom());
        (start, end)
    }
}

/// Official Windows XP `uxtheme.dll` Luna color schemes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum WinXpLunaTheme {
    #[default]
    Blue,
    OliveGreen,
    Silver,
}

/// Authentic 3-color Luna titlebar and frame RGBA palette.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpLunaPalette {
    pub active_title_top: [u8; 4],
    pub active_title_mid: [u8; 4],
    pub active_title_bottom: [u8; 4],
    pub inactive_title_top: [u8; 4],
    pub inactive_title_bottom: [u8; 4],
    pub active_border: [u8; 4],
    pub inactive_border: [u8; 4],
    pub close_btn_bg: [u8; 4],
}

/// Complete Windows XP Luna window frame metrics (zero Aero Glass or modern snap animations).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpLunaFrameMetrics {
    pub theme: WinXpLunaTheme,
    pub titlebar_height: i32,
    pub border_width: i32,
    pub top_corner_radius: i32,
    pub button_width: i32,
    pub button_height: i32,
    pub button_gap: i32,
    pub aero_glass: bool,
    pub aero_snap_animations: bool,
    pub palette: WinXpLunaPalette,
}

impl WinXpLunaTheme {
    pub const fn frame_metrics(self) -> WinXpLunaFrameMetrics {
        let palette = match self {
            Self::Blue => WinXpLunaPalette {
                active_title_top: [0x0A, 0x6A, 0xFF, 0xFF],
                active_title_mid: [0x00, 0x54, 0xE3, 0xFF],
                active_title_bottom: [0x00, 0x3D, 0xDB, 0xFF],
                inactive_title_top: [0x7B, 0x9F, 0xE9, 0xFF],
                inactive_title_bottom: [0x67, 0x8A, 0xD6, 0xFF],
                active_border: [0x00, 0x33, 0x99, 0xFF],
                inactive_border: [0x7A, 0x96, 0xDF, 0xFF],
                close_btn_bg: [0xE0, 0x43, 0x2D, 0xFF],
            },
            Self::OliveGreen => WinXpLunaPalette {
                active_title_top: [0xA8, 0xB9, 0x7F, 0xFF],
                active_title_mid: [0x8B, 0xA1, 0x69, 0xFF],
                active_title_bottom: [0x77, 0x8E, 0x55, 0xFF],
                inactive_title_top: [0xD2, 0xD8, 0xBF, 0xFF],
                inactive_title_bottom: [0xBD, 0xC6, 0xA6, 0xFF],
                active_border: [0x72, 0x84, 0x51, 0xFF],
                inactive_border: [0xB5, 0xBE, 0x9E, 0xFF],
                close_btn_bg: [0xDF, 0x61, 0x3A, 0xFF],
            },
            Self::Silver => WinXpLunaPalette {
                active_title_top: [0xDD, 0xDD, 0xE8, 0xFF],
                active_title_mid: [0xB6, 0xB6, 0xC9, 0xFF],
                active_title_bottom: [0x99, 0x99, 0xB0, 0xFF],
                inactive_title_top: [0xEC, 0xEC, 0xF2, 0xFF],
                inactive_title_bottom: [0xD8, 0xD8, 0xE4, 0xFF],
                active_border: [0x7B, 0x7B, 0x93, 0xFF],
                inactive_border: [0xB8, 0xB8, 0xC8, 0xFF],
                close_btn_bg: [0xE0, 0x43, 0x2D, 0xFF],
            },
        };
        WinXpLunaFrameMetrics {
            theme: self,
            titlebar_height: WINXP_TITLEBAR_HEIGHT,
            border_width: WINXP_BORDER_WIDTH,
            top_corner_radius: WINXP_TOP_CORNER_RADIUS,
            button_width: WINXP_CAPTION_BTN_SIZE,
            button_height: WINXP_CAPTION_BTN_SIZE,
            button_gap: WINXP_CAPTION_BTN_GAP,
            aero_glass: false,
            aero_snap_animations: false,
            palette,
        }
    }
}

/// Last classic window arrangement command applied by `win32k.sys`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WinXpLayoutMode {
    #[default]
    Normal,
    TileHorizontally,
    TileVertically,
    Cascade,
}

/// Orientation of a shared border between two adjacent windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinXpSplitAxis {
    /// Left and right windows meeting along a vertical border (`x = divider_pos`).
    Vertical,
    /// Top and bottom windows meeting along a horizontal border (`y = divider_pos`).
    Horizontal,
}

/// A managed top-level window tracked by the WinXP compositor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinXpWindow {
    pub hwnd: u32,
    pub rect: WinXpRect,
    pub restore_rect: WinXpRect,
    pub min_width: i32,
    pub min_height: i32,
    pub maximized: bool,
    pub minimized: bool,
    pub visible: bool,
    pub resizable: bool,
    pub z_order: u32,
}

impl WinXpWindow {
    pub fn new(hwnd: u32, rect: WinXpRect) -> Self {
        Self {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: 160,
            min_height: 120,
            maximized: false,
            minimized: false,
            visible: true,
            resizable: true,
            z_order: 0,
        }
    }
}

/// Detected adjacent-border split pair eligible for synchronized divider resizing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpSplitPair {
    pub primary_hwnd: u32,
    pub secondary_hwnd: u32,
    pub axis: WinXpSplitAxis,
    pub divider_pos: i32,
    pub span_start: i32,
    pub span_end: i32,
}

/// Active synchronized divider drag state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpActiveDividerDrag {
    pub pair: WinXpSplitPair,
    pub start_cursor: i32,
    pub orig_divider_pos: i32,
}

/// Active window drag preview (either full-window drag or `DrawDragRect` XOR wireframe).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpDragPreview {
    pub hwnd: u32,
    pub wireframe_rect: WinXpRect,
    pub full_window_drag: bool,
}

/// Windows XP `win32k.sys` + `uxtheme.dll` Luna Window Manager and Compositor.
#[derive(Debug, Clone)]
pub struct DwmWinXpCompositor {
    pub work_area: WinXpRect,
    pub theme: WinXpLunaTheme,
    pub full_window_drag: bool,
    pub dock_threshold_px: i32,
    pub split_threshold_px: i32,
    pub last_layout_mode: WinXpLayoutMode,
    pub windows: Vec<WinXpWindow>,
    pub active_divider_drag: Option<WinXpActiveDividerDrag>,
    pub active_drag_preview: Option<WinXpDragPreview>,
}

impl DwmWinXpCompositor {
    pub fn new(work_area: WinXpRect, theme: WinXpLunaTheme) -> Self {
        Self {
            work_area,
            theme,
            full_window_drag: true,
            dock_threshold_px: WINXP_DOCK_THRESHOLD_PX,
            split_threshold_px: WINXP_SPLIT_THRESHOLD_PX,
            last_layout_mode: WinXpLayoutMode::Normal,
            windows: Vec::new(),
            active_divider_drag: None,
            active_drag_preview: None,
        }
    }

    /// Returns the authentic WinXP Luna frame metrics for the active theme.
    pub const fn frame_metrics(&self) -> WinXpLunaFrameMetrics {
        self.theme.frame_metrics()
    }

    /// Authentic WinXP has no Win7/10/11 Aero Snap gesture.
    pub const fn supports_aero_snap(&self) -> bool {
        false
    }

    /// Authentic WinXP uses instant non-animated layout (no DWM/Aero animations).
    pub const fn has_modern_animations(&self) -> bool {
        false
    }

    pub fn add_window(&mut self, mut win: WinXpWindow) {
        win.z_order = self.windows.len() as u32;
        self.windows.push(win);
    }

    pub fn remove_window(&mut self, hwnd: u32) -> bool {
        let before = self.windows.len();
        self.windows.retain(|w| w.hwnd != hwnd);
        if self
            .active_divider_drag
            .is_some_and(|d| d.pair.primary_hwnd == hwnd || d.pair.secondary_hwnd == hwnd)
        {
            self.active_divider_drag = None;
        }
        if self.active_drag_preview.is_some_and(|d| d.hwnd == hwnd) {
            self.active_drag_preview = None;
        }
        self.windows.len() != before
    }

    pub fn window(&self, hwnd: u32) -> Option<&WinXpWindow> {
        self.windows.iter().find(|w| w.hwnd == hwnd)
    }

    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut WinXpWindow> {
        self.windows.iter_mut().find(|w| w.hwnd == hwnd)
    }

    /// Authentic `TileWindows(MDITILE_VERTICAL)`: arranges all visible non-minimized
    /// windows in side-by-side vertical columns instantaneously (zero animation).
    pub fn tile_vertically(&mut self) -> usize {
        let eligible: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.visible && !w.minimized)
            .map(|(i, _)| i)
            .collect();
        let n = eligible.len();
        if n == 0 {
            return 0;
        }
        let col_w = self.work_area.w / (n as i32);
        for (k, &idx) in eligible.iter().enumerate() {
            let x = self.work_area.x + (k as i32) * col_w;
            let width = if k + 1 == n {
                self.work_area.right() - x
            } else {
                col_w
            };
            let w = &mut self.windows[idx];
            w.maximized = false;
            w.rect = WinXpRect::new(
                x,
                self.work_area.y,
                width.max(w.min_width),
                self.work_area.h.max(w.min_height),
            );
        }
        self.last_layout_mode = WinXpLayoutMode::TileVertically;
        n
    }

    /// Authentic `TileWindows(MDITILE_HORIZONTAL)`: arranges all visible non-minimized
    /// windows in stacked horizontal rows instantaneously (zero animation).
    pub fn tile_horizontally(&mut self) -> usize {
        let eligible: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.visible && !w.minimized)
            .map(|(i, _)| i)
            .collect();
        let n = eligible.len();
        if n == 0 {
            return 0;
        }
        let row_h = self.work_area.h / (n as i32);
        for (k, &idx) in eligible.iter().enumerate() {
            let y = self.work_area.y + (k as i32) * row_h;
            let height = if k + 1 == n {
                self.work_area.bottom() - y
            } else {
                row_h
            };
            let w = &mut self.windows[idx];
            w.maximized = false;
            w.rect = WinXpRect::new(
                self.work_area.x,
                y,
                self.work_area.w.max(w.min_width),
                height.max(w.min_height),
            );
        }
        self.last_layout_mode = WinXpLayoutMode::TileHorizontally;
        n
    }

    /// Authentic `CascadeWindows`: steps each visible non-minimized window by 29px.
    pub fn cascade_windows(&mut self) -> usize {
        let eligible: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.visible && !w.minimized)
            .map(|(i, _)| i)
            .collect();
        let n = eligible.len();
        if n == 0 {
            return 0;
        }
        let base_w = ((self.work_area.w * 3) / 4).max(240);
        let base_h = ((self.work_area.h * 3) / 4).max(180);
        for (k, &idx) in eligible.iter().enumerate() {
            let off = (k as i32) * WINXP_CASCADE_STEP_PX;
            let w = &mut self.windows[idx];
            w.maximized = false;
            let cw = base_w.min((self.work_area.w - off).max(w.min_width));
            let ch = base_h.min((self.work_area.h - off).max(w.min_height));
            w.rect = WinXpRect::new(self.work_area.x + off, self.work_area.y + off, cw, ch);
        }
        self.last_layout_mode = WinXpLayoutMode::Cascade;
        n
    }

    /// Magnetically snaps `proposed` against `work_area` edges and neighboring visible
    /// window borders within `self.dock_threshold_px` (`<= 8px`).
    pub fn magnetic_dock_rect(&self, hwnd: u32, proposed: WinXpRect) -> WinXpRect {
        let t = self.dock_threshold_px;
        let mut r = proposed;

        if (r.x - self.work_area.x).abs() <= t {
            r.x = self.work_area.x;
        } else if (r.right() - self.work_area.right()).abs() <= t {
            r.x = self.work_area.right() - r.w;
        }

        if (r.y - self.work_area.y).abs() <= t {
            r.y = self.work_area.y;
        } else if (r.bottom() - self.work_area.bottom()).abs() <= t {
            r.y = self.work_area.bottom() - r.h;
        }

        for other in &self.windows {
            if !other.visible || other.minimized || other.hwnd == hwnd {
                continue;
            }
            let (oy0, oy1) = r.overlap_y(other.rect);
            if oy1 > oy0 {
                if (r.x - other.rect.right()).abs() <= t {
                    r.x = other.rect.right();
                } else if (r.right() - other.rect.x).abs() <= t {
                    r.x = other.rect.x - r.w;
                }
            }
            let (ox0, ox1) = r.overlap_x(other.rect);
            if ox1 > ox0 {
                if (r.y - other.rect.bottom()).abs() <= t {
                    r.y = other.rect.bottom();
                } else if (r.bottom() - other.rect.y).abs() <= t {
                    r.y = other.rect.y - r.h;
                }
            }
        }
        r
    }

    /// Starts dragging `hwnd` in either full-window drag or `DrawDragRect` XOR wireframe mode.
    pub fn begin_window_drag(&mut self, hwnd: u32) -> bool {
        let Some(win) = self.window(hwnd) else {
            return false;
        };
        self.active_drag_preview = Some(WinXpDragPreview {
            hwnd,
            wireframe_rect: win.rect,
            full_window_drag: self.full_window_drag,
        });
        true
    }

    /// Updates an active window drag with magnetic border docking.
    /// In full-window drag mode, `win.rect` updates immediately; in `DrawDragRect` wireframe mode,
    /// only `active_drag_preview.wireframe_rect` moves until `end_window_drag`.
    pub fn update_window_drag(&mut self, hwnd: u32, proposed: WinXpRect) -> Option<WinXpRect> {
        let docked = self.magnetic_dock_rect(hwnd, proposed);
        let full = self.full_window_drag;
        if let Some(preview) = &mut self.active_drag_preview {
            if preview.hwnd == hwnd {
                preview.wireframe_rect = docked;
                preview.full_window_drag = full;
            }
        }
        if full {
            if let Some(win) = self.window_mut(hwnd) {
                win.rect = docked;
            }
        }
        Some(docked)
    }

    /// Commits any pending `DrawDragRect` wireframe drag to `win.rect` and clears preview state.
    pub fn end_window_drag(&mut self, hwnd: u32) -> Option<WinXpRect> {
        let preview = self.active_drag_preview.take()?;
        if preview.hwnd != hwnd {
            return None;
        }
        if let Some(win) = self.window_mut(hwnd) {
            win.rect = preview.wireframe_rect;
        }
        Some(preview.wireframe_rect)
    }

    /// Automatically detects all adjacent vertical and horizontal window pairs whose borders
    /// meet within `self.split_threshold_px` (`<= 8px`) with overlapping perpendicular span.
    pub fn detect_split_pairs(&self) -> Vec<WinXpSplitPair> {
        let t = self.split_threshold_px;
        let mut pairs = Vec::new();
        for i in 0..self.windows.len() {
            let a = &self.windows[i];
            if !a.visible || a.minimized || !a.resizable {
                continue;
            }
            for j in (i + 1)..self.windows.len() {
                let b = &self.windows[j];
                if !b.visible || b.minimized || !b.resizable {
                    continue;
                }
                // Check vertical shared border (left/right side-by-side)
                let (oy0, oy1) = a.rect.overlap_y(b.rect);
                if oy1 - oy0 >= 32 {
                    if (a.rect.right() - b.rect.x).abs() <= t {
                        pairs.push(WinXpSplitPair {
                            primary_hwnd: a.hwnd,
                            secondary_hwnd: b.hwnd,
                            axis: WinXpSplitAxis::Vertical,
                            divider_pos: (a.rect.right() + b.rect.x) / 2,
                            span_start: oy0,
                            span_end: oy1,
                        });
                        continue;
                    }
                    if (b.rect.right() - a.rect.x).abs() <= t {
                        pairs.push(WinXpSplitPair {
                            primary_hwnd: b.hwnd,
                            secondary_hwnd: a.hwnd,
                            axis: WinXpSplitAxis::Vertical,
                            divider_pos: (b.rect.right() + a.rect.x) / 2,
                            span_start: oy0,
                            span_end: oy1,
                        });
                        continue;
                    }
                }
                // Check horizontal shared border (top/bottom stacked)
                let (ox0, ox1) = a.rect.overlap_x(b.rect);
                if ox1 - ox0 >= 32 {
                    if (a.rect.bottom() - b.rect.y).abs() <= t {
                        pairs.push(WinXpSplitPair {
                            primary_hwnd: a.hwnd,
                            secondary_hwnd: b.hwnd,
                            axis: WinXpSplitAxis::Horizontal,
                            divider_pos: (a.rect.bottom() + b.rect.y) / 2,
                            span_start: ox0,
                            span_end: ox1,
                        });
                    } else if (b.rect.bottom() - a.rect.y).abs() <= t {
                        pairs.push(WinXpSplitPair {
                            primary_hwnd: b.hwnd,
                            secondary_hwnd: a.hwnd,
                            axis: WinXpSplitAxis::Horizontal,
                            divider_pos: (b.rect.bottom() + a.rect.y) / 2,
                            span_start: ox0,
                            span_end: ox1,
                        });
                    }
                }
            }
        }
        pairs
    }

    /// Hit-tests `(x, y)` against all detected split-screen borders within `split_threshold_px`.
    pub fn hit_test_split_divider(&self, x: i32, y: i32) -> Option<WinXpSplitPair> {
        let half = self.split_threshold_px.max(4);
        self.detect_split_pairs().into_iter().find(|p| match p.axis {
            WinXpSplitAxis::Vertical => {
                (x - p.divider_pos).abs() <= half && y >= p.span_start && y <= p.span_end
            }
            WinXpSplitAxis::Horizontal => {
                (y - p.divider_pos).abs() <= half && x >= p.span_start && x <= p.span_end
            }
        })
    }

    /// Begins a synchronized split-divider drag if `(x, y)` hits an adjacent border.
    pub fn begin_divider_drag(&mut self, x: i32, y: i32) -> Option<WinXpSplitPair> {
        let pair = self.hit_test_split_divider(x, y)?;
        let start_cursor = match pair.axis {
            WinXpSplitAxis::Vertical => x,
            WinXpSplitAxis::Horizontal => y,
        };
        self.active_divider_drag = Some(WinXpActiveDividerDrag {
            pair,
            start_cursor,
            orig_divider_pos: pair.divider_pos,
        });
        Some(pair)
    }

    /// Resizes BOTH windows in the active split pair in lockstep while enforcing `min_width`,
    /// `min_height`, and `work_area` bounds.
    pub fn update_divider_drag(&mut self, x: i32, y: i32) -> Option<(WinXpRect, WinXpRect)> {
        let drag = self.active_divider_drag?;
        let p_idx = self
            .windows
            .iter()
            .position(|w| w.hwnd == drag.pair.primary_hwnd)?;
        let s_idx = self
            .windows
            .iter()
            .position(|w| w.hwnd == drag.pair.secondary_hwnd)?;
        if !self.windows[p_idx].resizable || !self.windows[s_idx].resizable {
            return None;
        }

        match drag.pair.axis {
            WinXpSplitAxis::Vertical => {
                let left_x = self.windows[p_idx].rect.x;
                let left_bound = left_x + self.windows[p_idx].min_width;
                let right_edge = self.windows[s_idx].rect.right().min(self.work_area.right());
                let right_bound = right_edge - self.windows[s_idx].min_width;
                if left_bound > right_bound {
                    return None;
                }
                let next_x =
                    (drag.orig_divider_pos + (x - drag.start_cursor)).clamp(left_bound, right_bound);
                self.windows[p_idx].rect.w = next_x - left_x;
                self.windows[s_idx].rect.x = next_x;
                self.windows[s_idx].rect.w = right_edge - next_x;
                if let Some(active) = &mut self.active_divider_drag {
                    active.pair.divider_pos = next_x;
                }
            }
            WinXpSplitAxis::Horizontal => {
                let top_y = self.windows[p_idx].rect.y;
                let top_bound = top_y + self.windows[p_idx].min_height;
                let bottom_edge = self.windows[s_idx]
                    .rect
                    .bottom()
                    .min(self.work_area.bottom());
                let bottom_bound = bottom_edge - self.windows[s_idx].min_height;
                if top_bound > bottom_bound {
                    return None;
                }
                let next_y =
                    (drag.orig_divider_pos + (y - drag.start_cursor)).clamp(top_bound, bottom_bound);
                self.windows[p_idx].rect.h = next_y - top_y;
                self.windows[s_idx].rect.y = next_y;
                self.windows[s_idx].rect.h = bottom_edge - next_y;
                if let Some(active) = &mut self.active_divider_drag {
                    active.pair.divider_pos = next_y;
                }
            }
        }
        Some((self.windows[p_idx].rect, self.windows[s_idx].rect))
    }

    pub fn end_divider_drag(&mut self) -> bool {
        self.active_divider_drag.take().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winxp_luna_metrics_palettes_and_no_modern_aero_animations() {
        for theme in [
            WinXpLunaTheme::Blue,
            WinXpLunaTheme::OliveGreen,
            WinXpLunaTheme::Silver,
        ] {
            let comp = DwmWinXpCompositor::new(WinXpRect::new(0, 0, 1024, 738), theme);
            let m = comp.frame_metrics();
            assert_eq!(m.titlebar_height, 30);
            assert_eq!(m.border_width, 4);
            assert_eq!(m.top_corner_radius, 8);
            assert_eq!((m.button_width, m.button_height), (21, 21));
            assert!(!m.aero_glass);
            assert!(!m.aero_snap_animations);
            assert!(!comp.supports_aero_snap());
            assert!(!comp.has_modern_animations());
        }
        assert_ne!(
            WinXpLunaTheme::Blue.frame_metrics().palette.active_title_mid,
            WinXpLunaTheme::OliveGreen
                .frame_metrics()
                .palette
                .active_title_mid
        );
        assert_ne!(
            WinXpLunaTheme::Blue.frame_metrics().palette.active_title_mid,
            WinXpLunaTheme::Silver
                .frame_metrics()
                .palette
                .active_title_mid
        );
    }

    #[test]
    fn tile_vertically_horizontally_and_cascade_instant_layout() {
        let mut comp =
            DwmWinXpCompositor::new(WinXpRect::new(0, 0, 1000, 700), WinXpLunaTheme::Blue);
        comp.add_window(WinXpWindow::new(1, WinXpRect::new(50, 50, 400, 300)));
        comp.add_window(WinXpWindow::new(2, WinXpRect::new(120, 120, 400, 300)));

        assert_eq!(comp.tile_vertically(), 2);
        assert_eq!(comp.last_layout_mode, WinXpLayoutMode::TileVertically);
        assert_eq!(comp.window(1).unwrap().rect, WinXpRect::new(0, 0, 500, 700));
        assert_eq!(
            comp.window(2).unwrap().rect,
            WinXpRect::new(500, 0, 500, 700)
        );

        assert_eq!(comp.tile_horizontally(), 2);
        assert_eq!(comp.last_layout_mode, WinXpLayoutMode::TileHorizontally);
        assert_eq!(
            comp.window(1).unwrap().rect,
            WinXpRect::new(0, 0, 1000, 350)
        );
        assert_eq!(
            comp.window(2).unwrap().rect,
            WinXpRect::new(0, 350, 1000, 350)
        );

        assert_eq!(comp.cascade_windows(), 2);
        assert_eq!(comp.last_layout_mode, WinXpLayoutMode::Cascade);
        assert_eq!(comp.window(1).unwrap().rect.x, 0);
        assert_eq!(comp.window(2).unwrap().rect.x, WINXP_CASCADE_STEP_PX);
        assert_eq!(comp.window(2).unwrap().rect.y, WINXP_CASCADE_STEP_PX);
    }

    #[test]
    fn magnetic_docking_and_wireframe_vs_full_window_drag() {
        let mut comp =
            DwmWinXpCompositor::new(WinXpRect::new(0, 0, 1024, 738), WinXpLunaTheme::Blue);
        comp.add_window(WinXpWindow::new(1, WinXpRect::new(0, 0, 400, 500)));
        comp.add_window(WinXpWindow::new(2, WinXpRect::new(450, 0, 400, 500)));

        // Dragging window 2 within 6px of window 1's right edge (400) snaps flush to x = 400.
        comp.full_window_drag = false;
        assert!(comp.begin_window_drag(2));
        let preview = comp
            .update_window_drag(2, WinXpRect::new(406, 5, 400, 500))
            .unwrap();
        assert_eq!(preview.x, 400);
        assert_eq!(preview.y, 0);
        // Wireframe mode leaves window 2 at its original rect until drop.
        assert_eq!(comp.window(2).unwrap().rect.x, 450);
        let committed = comp.end_window_drag(2).unwrap();
        assert_eq!(committed, WinXpRect::new(400, 0, 400, 500));
        assert_eq!(comp.window(2).unwrap().rect, WinXpRect::new(400, 0, 400, 500));
    }

    #[test]
    fn automatic_split_border_detection_and_synchronized_divider_drag() {
        let mut comp =
            DwmWinXpCompositor::new(WinXpRect::new(0, 0, 1000, 700), WinXpLunaTheme::Blue);
        comp.add_window(WinXpWindow::new(1, WinXpRect::new(0, 0, 400, 400)));
        comp.add_window(WinXpWindow::new(2, WinXpRect::new(406, 0, 400, 400)));

        // Adjacent borders 6px apart (<= 8px) are automatically detected as a vertical split pair.
        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].axis, WinXpSplitAxis::Vertical);
        assert_eq!(pairs[0].primary_hwnd, 1);
        assert_eq!(pairs[0].secondary_hwnd, 2);

        // Tile vertically and drag the shared divider at x = 500 to x = 650.
        comp.tile_vertically();
        let hit = comp.begin_divider_drag(500, 200).expect("divider hit");
        assert_eq!(hit.divider_pos, 500);
        let (r1, r2) = comp.update_divider_drag(650, 200).unwrap();
        assert_eq!(r1, WinXpRect::new(0, 0, 650, 700));
        assert_eq!(r2, WinXpRect::new(650, 0, 350, 700));

        // Clamp against min_width (160) when dragging past work area right bound.
        let (clamped1, clamped2) = comp.update_divider_drag(980, 200).unwrap();
        assert_eq!(clamped1.w, 840);
        assert_eq!(clamped2.x, 840);
        assert_eq!(clamped2.w, 160);
        assert!(comp.end_divider_drag());

        // Horizontal split-divider drag after TileHorizontally.
        comp.tile_horizontally();
        assert!(comp.begin_divider_drag(300, 350).is_some());
        let (top, bot) = comp.update_divider_drag(300, 250).unwrap();
        assert_eq!(top, WinXpRect::new(0, 0, 1000, 250));
        assert_eq!(bot, WinXpRect::new(0, 250, 1000, 450));
    }
}
