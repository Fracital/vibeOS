//! 1:1 Rust port of Windows 2000 & Classic (Win95 / Win98 / NT 4.0) `win32k.sys`
//! window manager and classic compositor (`c_ref/dwm_win2k.c`).
//!
//! Features:
//! - Authentic Win95, Win98, NT 4.0, and Windows 2000 frame metrics (4px 3D sunken/raised
//!   borders, 18px caption bar, 16x14 classic buttons, 0px square corners, solid `#000080`
//!   active titlebar on Win95/NT4 vs horizontal gradient `#0A246A -> #A6CAF0` on Win2K,
//!   zero modern Aero/Mica animations).
//! - Classic `TileWindows` (`tile_horizontally`, `tile_vertically`) and `CascadeWindows`.
//! - Classic XOR wireframe drag (`DrawDragRect`) when `full_window_drag == false`, or live
//!   full-window drag when `full_window_drag == true`.
//! - Magnetic edge/border docking (`<= 8px` tolerance) and automatic adjacent-border
//!   split-screen detection & synchronized divider drag resizing both windows in lockstep.

#![forbid(unsafe_code)]

/// Default magnetic border docking and adjacent split-screen detection tolerance in pixels.
pub const WIN2K_SNAP_TOLERANCE_PX: i32 = 8;
/// Minimum shared orthogonal overlap in pixels required for two windows to form a split seam.
pub const WIN2K_MIN_OVERLAP_PX: i32 = 24;
/// Diagonal offset step used by `CascadeWindows`.
pub const WIN2K_CASCADE_STEP_PX: i32 = 24;
/// Classic 4px XOR wireframe outline thickness (`DrawDragRect`).
pub const WIN2K_WIREFRAME_BORDER: i32 = 4;

/// Classic Windows era modeled by `DwmWin2kCompositor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win2kClassicEra {
    Win95,
    Win98,
    WinNt4,
    Win2000,
}

/// Authentic classic Win32 non-client frame and titlebar metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win2kFrameMetrics {
    /// Caption bar height (`SM_CYCAPTION` = 18px).
    pub caption_height: i32,
    /// Sizing border thickness (`SM_CXSIZEFRAME` / `SM_CYSIZEFRAME` = 4px).
    pub border_width: i32,
    /// Classic caption button width (`SM_CXSIZE` = 16px).
    pub button_width: i32,
    /// Classic caption button height (`SM_CYSIZE` = 14px).
    pub button_height: i32,
    /// Square corners (always 0px in Classic/Win2K).
    pub corner_radius: i32,
    /// Active titlebar left/solid RGB (`0xRRGGBB`).
    pub active_caption_start: u32,
    /// Active titlebar right RGB (`0xRRGGBB`, equals start on Win95/NT4).
    pub active_caption_end: u32,
    /// Inactive titlebar left/solid RGB (`0xRRGGBB`).
    pub inactive_caption_start: u32,
    /// Inactive titlebar right RGB (`0xRRGGBB`).
    pub inactive_caption_end: u32,
    /// Whether horizontal titlebar gradients are enabled (`false` on Win95/NT4, `true` on Win98/Win2K).
    pub gradient_caption: bool,
    /// Classic 3D window face color (`COLOR_3DFACE`).
    pub face_color: u32,
    /// Classic 3D outer highlight (`COLOR_3DHILIGHT`).
    pub highlight_color: u32,
    /// Classic 3D inner shadow (`COLOR_3DSHADOW`).
    pub shadow_color: u32,
    /// Classic 3D outer dark shadow (`COLOR_3DDKSHADOW`).
    pub dark_shadow_color: u32,
    /// Always `false` in Win2K/Classic (no Aero/Mica snap animations).
    pub animations_enabled: bool,
}

impl Win2kClassicEra {
    /// Returns the authentic Win32 frame metrics for this classic era (`Win2k_GetFrameMetrics`).
    pub const fn frame_metrics(self) -> Win2kFrameMetrics {
        match self {
            Self::Win95 | Self::WinNt4 => Win2kFrameMetrics {
                caption_height: 18,
                border_width: 4,
                button_width: 16,
                button_height: 14,
                corner_radius: 0,
                active_caption_start: 0x0000_80,
                active_caption_end: 0x0000_80,
                inactive_caption_start: 0x8080_80,
                inactive_caption_end: 0x8080_80,
                gradient_caption: false,
                face_color: 0xC0C0_C0,
                highlight_color: 0xFFFF_FF,
                shadow_color: 0x8080_80,
                dark_shadow_color: 0x4040_40,
                animations_enabled: false,
            },
            Self::Win98 => Win2kFrameMetrics {
                caption_height: 18,
                border_width: 4,
                button_width: 16,
                button_height: 14,
                corner_radius: 0,
                active_caption_start: 0x0000_80,
                active_caption_end: 0x1084_D0,
                inactive_caption_start: 0x8080_80,
                inactive_caption_end: 0xB5B5_B5,
                gradient_caption: true,
                face_color: 0xC0C0_C0,
                highlight_color: 0xFFFF_FF,
                shadow_color: 0x8080_80,
                dark_shadow_color: 0x4040_40,
                animations_enabled: false,
            },
            Self::Win2000 => Win2kFrameMetrics {
                caption_height: 18,
                border_width: 4,
                button_width: 16,
                button_height: 14,
                corner_radius: 0,
                active_caption_start: 0x0A24_6A,
                active_caption_end: 0xA6CA_F0,
                inactive_caption_start: 0x8080_80,
                inactive_caption_end: 0xC0C0_C0,
                gradient_caption: true,
                face_color: 0xD4D0_C8,
                highlight_color: 0xFFFF_FF,
                shadow_color: 0x8080_80,
                dark_shadow_color: 0x4040_40,
                animations_enabled: false,
            },
        }
    }
}

/// Axis-aligned rectangle in desktop pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl WindowRect {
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
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Top-level managed window in the Win2K/Classic compositor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win2kWindow {
    pub hwnd: u32,
    pub rect: WindowRect,
    pub restore_rect: WindowRect,
    pub min_width: i32,
    pub min_height: i32,
    pub z_order: u32,
    pub visible: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub resizable: bool,
    pub active: bool,
}

impl Win2kWindow {
    pub fn new(hwnd: u32, rect: WindowRect) -> Self {
        Self {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: 160,
            min_height: 100,
            z_order: 0,
            visible: true,
            minimized: false,
            maximized: false,
            resizable: true,
            active: false,
        }
    }

    pub fn with_min_size(mut self, min_width: i32, min_height: i32) -> Self {
        self.min_width = min_width.max(64);
        self.min_height = min_height.max(48);
        self
    }
}

/// Window resize edge or corner handle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResizeEdge {
    Left,
    Right,
    Top,
    Bottom,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

/// Orientation of a detected shared split-screen border seam.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SplitOrientation {
    /// Two windows side-by-side sharing a vertical divider seam.
    VerticalDivider,
    /// Two windows stacked top-and-bottom sharing a horizontal divider seam.
    HorizontalDivider,
}

/// Active or detected paired split-screen seam between two adjacent windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SplitPairState {
    /// Left window (for `VerticalDivider`) or top window (for `HorizontalDivider`).
    pub primary_hwnd: u32,
    /// Right window (for `VerticalDivider`) or bottom window (for `HorizontalDivider`).
    pub partner_hwnd: u32,
    pub orientation: SplitOrientation,
    /// X coordinate (for `VerticalDivider`) or Y coordinate (for `HorizontalDivider`).
    pub divider_pos: i32,
    /// Interactive 4px hit/visual seam rectangle.
    pub divider_rect: WindowRect,
}

/// Classic `DrawDragRect` XOR wireframe outline state (when `full_window_drag == false`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WireframeDragState {
    pub active: bool,
    pub outline_rect: WindowRect,
    pub partner_outline_rect: Option<WindowRect>,
    pub border_thickness: i32,
}

impl Default for WireframeDragState {
    fn default() -> Self {
        Self {
            active: false,
            outline_rect: WindowRect::default(),
            partner_outline_rect: None,
            border_thickness: WIN2K_WIREFRAME_BORDER,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActiveDrag {
    Move {
        hwnd: u32,
        start_x: i32,
        start_y: i32,
        orig_rect: WindowRect,
    },
    ResizeEdge {
        hwnd: u32,
        edge: ResizeEdge,
        start_x: i32,
        start_y: i32,
        orig_rect: WindowRect,
    },
    SplitDivider {
        pair: SplitPairState,
        start_x: i32,
        start_y: i32,
        orig_primary: WindowRect,
        orig_partner: WindowRect,
    },
}

/// Windows 2000 & Classic Win95/98/NT4 `win32k.sys` window manager compositor.
#[derive(Debug, Clone)]
pub struct DwmWin2kCompositor {
    pub era: Win2kClassicEra,
    pub work_area: WindowRect,
    pub full_window_drag: bool,
    pub snap_tolerance_px: i32,
    pub wireframe: WireframeDragState,
    pub active_split: Option<SplitPairState>,
    windows: Vec<Win2kWindow>,
    next_z: u32,
    drag: Option<ActiveDrag>,
}

impl DwmWin2kCompositor {
    /// Creates a new Win2K/Classic compositor for the given era and desktop work area.
    pub fn new(era: Win2kClassicEra, work_area: WindowRect) -> Self {
        // Authentic defaults: Win2K defaults to full-window drag ON; Win95/NT4 default OFF (wireframe).
        let full_window_drag = matches!(era, Win2kClassicEra::Win2000 | Win2kClassicEra::Win98);
        Self {
            era,
            work_area,
            full_window_drag,
            snap_tolerance_px: WIN2K_SNAP_TOLERANCE_PX,
            wireframe: WireframeDragState::default(),
            active_split: None,
            windows: Vec::new(),
            next_z: 1,
            drag: None,
        }
    }

    /// Returns the authentic non-client frame metrics for the active era.
    pub const fn metrics(&self) -> Win2kFrameMetrics {
        self.era.frame_metrics()
    }

    /// Toggles `SPI_SETDRAGFULLWINDOWS` (`false` = classic XOR wireframe drag).
    pub fn set_full_window_drag(&mut self, enabled: bool) {
        self.full_window_drag = enabled;
    }

    /// Registers a managed top-level window and brings it to front.
    pub fn add_window(&mut self, mut win: Win2kWindow) {
        for existing in &mut self.windows {
            existing.active = false;
        }
        win.z_order = self.next_z;
        win.active = true;
        self.next_z += 1;
        self.windows.push(win);
    }

    /// Removes a managed window by `hwnd`.
    pub fn remove_window(&mut self, hwnd: u32) -> bool {
        if let Some(idx) = self.windows.iter().position(|w| w.hwnd == hwnd) {
            self.windows.remove(idx);
            if self
                .active_split
                .is_some_and(|p| p.primary_hwnd == hwnd || p.partner_hwnd == hwnd)
            {
                self.active_split = None;
            }
            return true;
        }
        false
    }

    pub fn windows(&self) -> &[Win2kWindow] {
        &self.windows
    }

    pub fn window(&self, hwnd: u32) -> Option<&Win2kWindow> {
        self.windows.iter().find(|w| w.hwnd == hwnd)
    }

    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut Win2kWindow> {
        self.windows.iter_mut().find(|w| w.hwnd == hwnd)
    }

    /// Maximizes a window instantaneously to the full work area (no Aero animation).
    pub fn maximize(&mut self, hwnd: u32) -> bool {
        let wa = self.work_area;
        if let Some(w) = self.window_mut(hwnd) {
            if !w.maximized {
                w.restore_rect = w.rect;
            }
            w.minimized = false;
            w.maximized = true;
            w.rect = wa;
            if self
                .active_split
                .is_some_and(|p| p.primary_hwnd == hwnd || p.partner_hwnd == hwnd)
            {
                self.active_split = None;
            }
            return true;
        }
        false
    }

    /// Restores a maximized or minimized window to its `restore_rect`.
    pub fn restore(&mut self, hwnd: u32) -> bool {
        if let Some(w) = self.window_mut(hwnd) {
            w.minimized = false;
            if w.maximized {
                w.maximized = false;
                w.rect = w.restore_rect;
            }
            return true;
        }
        false
    }

    /// Minimizes a window and detaches any active split pair involving it.
    pub fn minimize(&mut self, hwnd: u32) -> bool {
        if let Some(w) = self.window_mut(hwnd) {
            w.minimized = true;
            if self
                .active_split
                .is_some_and(|p| p.primary_hwnd == hwnd || p.partner_hwnd == hwnd)
            {
                self.active_split = None;
            }
            return true;
        }
        false
    }

    /// `TileWindows(..., MDITILE_VERTICAL)`: arranges all visible non-minimized windows
    /// side-by-side in vertical columns across `work_area`.
    pub fn tile_vertically(&mut self) -> usize {
        let indices: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.visible && !w.minimized)
            .map(|(i, _)| i)
            .collect();
        let count = indices.len();
        if count == 0 {
            return 0;
        }
        let col_w = self.work_area.w / count as i32;
        for (k, &idx) in indices.iter().enumerate() {
            let x0 = self.work_area.x + (k as i32) * col_w;
            let x1 = if k + 1 == count {
                self.work_area.right()
            } else {
                x0 + col_w
            };
            let w = &mut self.windows[idx];
            if !w.maximized {
                w.restore_rect = w.rect;
            }
            w.maximized = false;
            w.rect = WindowRect::new(x0, self.work_area.y, (x1 - x0).max(1), self.work_area.h);
        }
        self.active_split = if count >= 2 {
            let first_hwnd = self.windows[indices[0]].hwnd;
            self.detect_adjacent_split_pair(first_hwnd, ResizeEdge::Right)
        } else {
            None
        };
        count
    }

    /// `TileWindows(..., MDITILE_HORIZONTAL)`: stacks all visible non-minimized windows
    /// in horizontal rows across `work_area`.
    pub fn tile_horizontally(&mut self) -> usize {
        let indices: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.visible && !w.minimized)
            .map(|(i, _)| i)
            .collect();
        let count = indices.len();
        if count == 0 {
            return 0;
        }
        let row_h = self.work_area.h / count as i32;
        for (k, &idx) in indices.iter().enumerate() {
            let y0 = self.work_area.y + (k as i32) * row_h;
            let y1 = if k + 1 == count {
                self.work_area.bottom()
            } else {
                y0 + row_h
            };
            let w = &mut self.windows[idx];
            if !w.maximized {
                w.restore_rect = w.rect;
            }
            w.maximized = false;
            w.rect = WindowRect::new(self.work_area.x, y0, self.work_area.w, (y1 - y0).max(1));
        }
        self.active_split = if count >= 2 {
            let first_hwnd = self.windows[indices[0]].hwnd;
            self.detect_adjacent_split_pair(first_hwnd, ResizeEdge::Bottom)
        } else {
            None
        };
        count
    }

    /// `CascadeWindows`: cascades all visible non-minimized windows diagonally in 24px steps.
    pub fn cascade(&mut self) -> usize {
        let def_w = ((self.work_area.w * 3) / 4).max(240);
        let def_h = ((self.work_area.h * 3) / 4).max(180);
        let mut count = 0usize;
        for w in &mut self.windows {
            if !w.visible || w.minimized {
                continue;
            }
            w.maximized = false;
            let off = ((count % 8) as i32) * WIN2K_CASCADE_STEP_PX;
            let rw = def_w.min((self.work_area.w - off).max(w.min_width)).max(w.min_width);
            let rh = def_h.min((self.work_area.h - off).max(w.min_height)).max(w.min_height);
            w.rect = WindowRect::new(self.work_area.x + off, self.work_area.y + off, rw, rh);
            count += 1;
        }
        self.active_split = None;
        count
    }

    /// Detects whether `hwnd`'s given border `edge` is adjacent (within `<= snap_tolerance_px`)
    /// to another visible non-minimized window with overlapping orthogonal span (`>= 24px`).
    pub fn detect_adjacent_split_pair(
        &self,
        hwnd: u32,
        edge: ResizeEdge,
    ) -> Option<SplitPairState> {
        let src = self.window(hwnd)?;
        if !src.visible || src.minimized || src.maximized {
            return None;
        }
        let tol = self.snap_tolerance_px;
        let mut best: Option<(i32, SplitPairState)> = None;

        for other in &self.windows {
            if other.hwnd == hwnd || !other.visible || other.minimized || other.maximized {
                continue;
            }
            let candidate = match edge {
                ResizeEdge::Right => {
                    let overlap_y =
                        src.rect.bottom().min(other.rect.bottom()) - src.rect.y.max(other.rect.y);
                    let gap = (src.rect.right() - other.rect.x).abs();
                    if overlap_y >= WIN2K_MIN_OVERLAP_PX && gap <= tol {
                        let div_x = (src.rect.right() + other.rect.x) / 2;
                        let top_y = src.rect.y.max(other.rect.y);
                        Some((
                            gap,
                            SplitPairState {
                                primary_hwnd: src.hwnd,
                                partner_hwnd: other.hwnd,
                                orientation: SplitOrientation::VerticalDivider,
                                divider_pos: div_x,
                                divider_rect: WindowRect::new(div_x - 2, top_y, 4, overlap_y),
                            },
                        ))
                    } else {
                        None
                    }
                }
                ResizeEdge::Left => {
                    let overlap_y =
                        src.rect.bottom().min(other.rect.bottom()) - src.rect.y.max(other.rect.y);
                    let gap = (src.rect.x - other.rect.right()).abs();
                    if overlap_y >= WIN2K_MIN_OVERLAP_PX && gap <= tol {
                        let div_x = (other.rect.right() + src.rect.x) / 2;
                        let top_y = src.rect.y.max(other.rect.y);
                        Some((
                            gap,
                            SplitPairState {
                                primary_hwnd: other.hwnd,
                                partner_hwnd: src.hwnd,
                                orientation: SplitOrientation::VerticalDivider,
                                divider_pos: div_x,
                                divider_rect: WindowRect::new(div_x - 2, top_y, 4, overlap_y),
                            },
                        ))
                    } else {
                        None
                    }
                }
                ResizeEdge::Bottom => {
                    let overlap_x =
                        src.rect.right().min(other.rect.right()) - src.rect.x.max(other.rect.x);
                    let gap = (src.rect.bottom() - other.rect.y).abs();
                    if overlap_x >= WIN2K_MIN_OVERLAP_PX && gap <= tol {
                        let div_y = (src.rect.bottom() + other.rect.y) / 2;
                        let left_x = src.rect.x.max(other.rect.x);
                        Some((
                            gap,
                            SplitPairState {
                                primary_hwnd: src.hwnd,
                                partner_hwnd: other.hwnd,
                                orientation: SplitOrientation::HorizontalDivider,
                                divider_pos: div_y,
                                divider_rect: WindowRect::new(left_x, div_y - 2, overlap_x, 4),
                            },
                        ))
                    } else {
                        None
                    }
                }
                ResizeEdge::Top => {
                    let overlap_x =
                        src.rect.right().min(other.rect.right()) - src.rect.x.max(other.rect.x);
                    let gap = (src.rect.y - other.rect.bottom()).abs();
                    if overlap_x >= WIN2K_MIN_OVERLAP_PX && gap <= tol {
                        let div_y = (other.rect.bottom() + src.rect.y) / 2;
                        let left_x = src.rect.x.max(other.rect.x);
                        Some((
                            gap,
                            SplitPairState {
                                primary_hwnd: other.hwnd,
                                partner_hwnd: src.hwnd,
                                orientation: SplitOrientation::HorizontalDivider,
                                divider_pos: div_y,
                                divider_rect: WindowRect::new(left_x, div_y - 2, overlap_x, 4),
                            },
                        ))
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some((gap, pair)) = candidate {
                if best.is_none_or(|(best_gap, _)| gap < best_gap) {
                    best = Some((gap, pair));
                }
            }
        }
        best.map(|(_, p)| p)
    }

    /// Scans all visible windows and returns every unique adjacent split-screen pair.
    pub fn detect_all_split_pairs(&self) -> Vec<SplitPairState> {
        let mut pairs = Vec::new();
        for w in &self.windows {
            if let Some(p) = self.detect_adjacent_split_pair(w.hwnd, ResizeEdge::Right) {
                if !pairs.iter().any(|e: &SplitPairState| {
                    e.primary_hwnd == p.primary_hwnd
                        && e.partner_hwnd == p.partner_hwnd
                        && e.orientation == p.orientation
                }) {
                    pairs.push(p);
                }
            }
            if let Some(p) = self.detect_adjacent_split_pair(w.hwnd, ResizeEdge::Bottom) {
                if !pairs.iter().any(|e: &SplitPairState| {
                    e.primary_hwnd == p.primary_hwnd
                        && e.partner_hwnd == p.partner_hwnd
                        && e.orientation == p.orientation
                }) {
                    pairs.push(p);
                }
            }
        }
        pairs
    }

    /// Begins dragging a window's border `edge`.
    /// Automatically detects an adjacent split-screen partner (within `<= 8px`) and enters
    /// synchronized divider drag mode; otherwise starts a regular single-window edge resize.
    pub fn begin_border_drag(
        &mut self,
        hwnd: u32,
        edge: ResizeEdge,
        pointer_x: i32,
        pointer_y: i32,
    ) -> bool {
        let Some(win) = self.window(hwnd).cloned() else {
            return false;
        };
        if !win.visible || win.minimized || win.maximized || !win.resizable {
            return false;
        }

        if let Some(pair) = self.detect_adjacent_split_pair(hwnd, edge) {
            let Some(primary) = self.window(pair.primary_hwnd).cloned() else {
                return false;
            };
            let Some(partner) = self.window(pair.partner_hwnd).cloned() else {
                return false;
            };
            self.active_split = Some(pair);
            self.drag = Some(ActiveDrag::SplitDivider {
                pair,
                start_x: pointer_x,
                start_y: pointer_y,
                orig_primary: primary.rect,
                orig_partner: partner.rect,
            });
            if !self.full_window_drag {
                self.wireframe = WireframeDragState {
                    active: true,
                    outline_rect: primary.rect,
                    partner_outline_rect: Some(partner.rect),
                    border_thickness: WIN2K_WIREFRAME_BORDER,
                };
            }
            return true;
        }

        self.drag = Some(ActiveDrag::ResizeEdge {
            hwnd,
            edge,
            start_x: pointer_x,
            start_y: pointer_y,
            orig_rect: win.rect,
        });
        if !self.full_window_drag {
            self.wireframe = WireframeDragState {
                active: true,
                outline_rect: win.rect,
                partner_outline_rect: None,
                border_thickness: WIN2K_WIREFRAME_BORDER,
            };
        }
        true
    }

    /// Updates an active border or synchronized split-divider drag to `(pointer_x, pointer_y)`.
    pub fn update_border_drag(&mut self, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(active_drag) = self.drag else {
            return false;
        };
        match active_drag {
            ActiveDrag::SplitDivider {
                mut pair,
                start_x,
                start_y,
                orig_primary,
                orig_partner,
            } => {
                let Some(p_min_w) = self.window(pair.primary_hwnd).map(|w| w.min_width) else {
                    return false;
                };
                let Some(p_min_h) = self.window(pair.primary_hwnd).map(|w| w.min_height) else {
                    return false;
                };
                let Some(q_min_w) = self.window(pair.partner_hwnd).map(|w| w.min_width) else {
                    return false;
                };
                let Some(q_min_h) = self.window(pair.partner_hwnd).map(|w| w.min_height) else {
                    return false;
                };

                let (new_primary, new_partner) = match pair.orientation {
                    SplitOrientation::VerticalDivider => {
                        let left_bound = orig_primary.x;
                        let right_bound = orig_partner.right().min(self.work_area.right());
                        let min_div = left_bound + p_min_w;
                        let max_div = right_bound - q_min_w;
                        if min_div > max_div {
                            return false;
                        }
                        let desired = pair.divider_pos + (pointer_x - start_x);
                        let div_x = desired.clamp(min_div, max_div);
                        pair.divider_pos = div_x;
                        pair.divider_rect.x = div_x - 2;
                        (
                            WindowRect::new(
                                left_bound,
                                orig_primary.y,
                                div_x - left_bound,
                                orig_primary.h,
                            ),
                            WindowRect::new(
                                div_x,
                                orig_partner.y,
                                right_bound - div_x,
                                orig_partner.h,
                            ),
                        )
                    }
                    SplitOrientation::HorizontalDivider => {
                        let top_bound = orig_primary.y;
                        let bottom_bound = orig_partner.bottom().min(self.work_area.bottom());
                        let min_div = top_bound + p_min_h;
                        let max_div = bottom_bound - q_min_h;
                        if min_div > max_div {
                            return false;
                        }
                        let desired = pair.divider_pos + (pointer_y - start_y);
                        let div_y = desired.clamp(min_div, max_div);
                        pair.divider_pos = div_y;
                        pair.divider_rect.y = div_y - 2;
                        (
                            WindowRect::new(
                                orig_primary.x,
                                top_bound,
                                orig_primary.w,
                                div_y - top_bound,
                            ),
                            WindowRect::new(
                                orig_partner.x,
                                div_y,
                                orig_partner.w,
                                bottom_bound - div_y,
                            ),
                        )
                    }
                };

                self.active_split = Some(pair);
                if self.full_window_drag {
                    if let Some(w) = self.window_mut(pair.primary_hwnd) {
                        w.rect = new_primary;
                    }
                    if let Some(w) = self.window_mut(pair.partner_hwnd) {
                        w.rect = new_partner;
                    }
                } else {
                    self.wireframe = WireframeDragState {
                        active: true,
                        outline_rect: new_primary,
                        partner_outline_rect: Some(new_partner),
                        border_thickness: WIN2K_WIREFRAME_BORDER,
                    };
                }
                true
            }
            ActiveDrag::ResizeEdge {
                hwnd,
                edge,
                start_x,
                start_y,
                orig_rect,
            } => {
                let Some((min_w, min_h)) =
                    self.window(hwnd).map(|w| (w.min_width, w.min_height))
                else {
                    return false;
                };
                let dx = pointer_x - start_x;
                let dy = pointer_y - start_y;
                let mut left = orig_rect.x;
                let mut top = orig_rect.y;
                let mut right = orig_rect.right();
                let mut bottom = orig_rect.bottom();

                match edge {
                    ResizeEdge::Left | ResizeEdge::TopLeft | ResizeEdge::BottomLeft => {
                        left = (orig_rect.x + dx).clamp(self.work_area.x, right - min_w);
                        left = self.magnetically_snap_x(hwnd, left, top, bottom);
                        left = left.clamp(self.work_area.x, right - min_w);
                    }
                    ResizeEdge::Right | ResizeEdge::TopRight | ResizeEdge::BottomRight => {
                        right = (orig_rect.right() + dx)
                            .clamp(left + min_w, self.work_area.right());
                        right = self.magnetically_snap_x(hwnd, right, top, bottom);
                        right = right.clamp(left + min_w, self.work_area.right());
                    }
                    _ => {}
                }
                match edge {
                    ResizeEdge::Top | ResizeEdge::TopLeft | ResizeEdge::TopRight => {
                        top = (orig_rect.y + dy).clamp(self.work_area.y, bottom - min_h);
                        top = self.magnetically_snap_y(hwnd, top, left, right);
                        top = top.clamp(self.work_area.y, bottom - min_h);
                    }
                    ResizeEdge::Bottom | ResizeEdge::BottomLeft | ResizeEdge::BottomRight => {
                        bottom = (orig_rect.bottom() + dy)
                            .clamp(top + min_h, self.work_area.bottom());
                        bottom = self.magnetically_snap_y(hwnd, bottom, left, right);
                        bottom = bottom.clamp(top + min_h, self.work_area.bottom());
                    }
                    _ => {}
                }

                let next_rect = WindowRect::new(left, top, right - left, bottom - top);
                if self.full_window_drag {
                    if let Some(w) = self.window_mut(hwnd) {
                        w.rect = next_rect;
                    }
                    self.active_split = self.detect_adjacent_split_pair(hwnd, edge);
                } else {
                    self.wireframe = WireframeDragState {
                        active: true,
                        outline_rect: next_rect,
                        partner_outline_rect: None,
                        border_thickness: WIN2K_WIREFRAME_BORDER,
                    };
                }
                true
            }
            ActiveDrag::Move { .. } => false,
        }
    }

    /// Completes an active border or split-divider drag (committing any XOR wireframe outline).
    pub fn end_border_drag(&mut self) -> bool {
        let Some(active_drag) = self.drag.take() else {
            return false;
        };
        match active_drag {
            ActiveDrag::SplitDivider { pair, .. } => {
                if !self.full_window_drag && self.wireframe.active {
                    let p_rect = self.wireframe.outline_rect;
                    let q_rect = self.wireframe.partner_outline_rect;
                    if let Some(w) = self.window_mut(pair.primary_hwnd) {
                        w.rect = p_rect;
                    }
                    if let Some(qr) = q_rect {
                        if let Some(w) = self.window_mut(pair.partner_hwnd) {
                            w.rect = qr;
                        }
                    }
                }
                self.wireframe.active = false;
                self.wireframe.partner_outline_rect = None;
                true
            }
            ActiveDrag::ResizeEdge { hwnd, edge, .. } => {
                if !self.full_window_drag && self.wireframe.active {
                    let r = self.wireframe.outline_rect;
                    if let Some(w) = self.window_mut(hwnd) {
                        w.rect = r;
                    }
                }
                self.wireframe.active = false;
                self.wireframe.partner_outline_rect = None;
                self.active_split = self.detect_adjacent_split_pair(hwnd, edge);
                true
            }
            ActiveDrag::Move { .. } => {
                self.drag = Some(active_drag);
                false
            }
        }
    }

    /// Begins a titlebar move drag for `hwnd`, detaching any active split pair involving it.
    pub fn begin_move_drag(&mut self, hwnd: u32, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(win) = self.window(hwnd).cloned() else {
            return false;
        };
        if !win.visible || win.minimized {
            return false;
        }
        if self
            .active_split
            .is_some_and(|p| p.primary_hwnd == hwnd || p.partner_hwnd == hwnd)
        {
            self.active_split = None;
        }
        self.drag = Some(ActiveDrag::Move {
            hwnd,
            start_x: pointer_x,
            start_y: pointer_y,
            orig_rect: win.rect,
        });
        if !self.full_window_drag {
            self.wireframe = WireframeDragState {
                active: true,
                outline_rect: win.rect,
                partner_outline_rect: None,
                border_thickness: WIN2K_WIREFRAME_BORDER,
            };
        }
        true
    }

    /// Updates a titlebar move drag with magnetic docking to work-area and sibling borders.
    pub fn update_move_drag(&mut self, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(ActiveDrag::Move {
            hwnd,
            start_x,
            start_y,
            orig_rect,
        }) = self.drag
        else {
            return false;
        };
        let mut nx = orig_rect.x + (pointer_x - start_x);
        let mut ny = orig_rect.y + (pointer_y - start_y);
        let w = orig_rect.w;
        let h = orig_rect.h;
        let tol = self.snap_tolerance_px;

        // Magnetic dock to work-area edges.
        if (nx - self.work_area.x).abs() <= tol {
            nx = self.work_area.x;
        } else if (nx + w - self.work_area.right()).abs() <= tol {
            nx = self.work_area.right() - w;
        }
        if (ny - self.work_area.y).abs() <= tol {
            ny = self.work_area.y;
        } else if (ny + h - self.work_area.bottom()).abs() <= tol {
            ny = self.work_area.bottom() - h;
        }

        // Magnetic dock to sibling window borders (forming a flush adjacent split).
        for other in &self.windows {
            if other.hwnd == hwnd || !other.visible || other.minimized || other.maximized {
                continue;
            }
            let overlap_y = (ny + h).min(other.rect.bottom()) - ny.max(other.rect.y);
            if overlap_y >= WIN2K_MIN_OVERLAP_PX {
                if (nx - other.rect.right()).abs() <= tol {
                    nx = other.rect.right();
                } else if (nx + w - other.rect.x).abs() <= tol {
                    nx = other.rect.x - w;
                }
            }
            let overlap_x = (nx + w).min(other.rect.right()) - nx.max(other.rect.x);
            if overlap_x >= WIN2K_MIN_OVERLAP_PX {
                if (ny - other.rect.bottom()).abs() <= tol {
                    ny = other.rect.bottom();
                } else if (ny + h - other.rect.y).abs() <= tol {
                    ny = other.rect.y - h;
                }
            }
        }

        let next_rect = WindowRect::new(nx, ny, w, h);
        if self.full_window_drag {
            if let Some(win) = self.window_mut(hwnd) {
                win.maximized = false;
                win.rect = next_rect;
            }
        } else {
            self.wireframe = WireframeDragState {
                active: true,
                outline_rect: next_rect,
                partner_outline_rect: None,
                border_thickness: WIN2K_WIREFRAME_BORDER,
            };
        }
        true
    }

    /// Completes a titlebar move drag (committing any XOR wireframe outline) and detects
    /// whether the window magnetically docked into a paired split with a sibling.
    pub fn end_move_drag(&mut self) -> bool {
        let Some(ActiveDrag::Move { hwnd, .. }) = self.drag.take() else {
            return false;
        };
        if !self.full_window_drag && self.wireframe.active {
            let r = self.wireframe.outline_rect;
            if let Some(win) = self.window_mut(hwnd) {
                win.maximized = false;
                win.rect = r;
            }
        }
        self.wireframe.active = false;
        self.wireframe.partner_outline_rect = None;
        self.active_split = self
            .detect_adjacent_split_pair(hwnd, ResizeEdge::Right)
            .or_else(|| self.detect_adjacent_split_pair(hwnd, ResizeEdge::Left))
            .or_else(|| self.detect_adjacent_split_pair(hwnd, ResizeEdge::Bottom))
            .or_else(|| self.detect_adjacent_split_pair(hwnd, ResizeEdge::Top));
        true
    }

    fn magnetically_snap_x(&self, hwnd: u32, x: i32, top: i32, bottom: i32) -> i32 {
        let tol = self.snap_tolerance_px;
        if (x - self.work_area.x).abs() <= tol {
            return self.work_area.x;
        }
        if (x - self.work_area.right()).abs() <= tol {
            return self.work_area.right();
        }
        for other in &self.windows {
            if other.hwnd == hwnd || !other.visible || other.minimized || other.maximized {
                continue;
            }
            let overlap_y = bottom.min(other.rect.bottom()) - top.max(other.rect.y);
            if overlap_y >= WIN2K_MIN_OVERLAP_PX {
                if (x - other.rect.x).abs() <= tol {
                    return other.rect.x;
                }
                if (x - other.rect.right()).abs() <= tol {
                    return other.rect.right();
                }
            }
        }
        x
    }

    fn magnetically_snap_y(&self, hwnd: u32, y: i32, left: i32, right: i32) -> i32 {
        let tol = self.snap_tolerance_px;
        if (y - self.work_area.y).abs() <= tol {
            return self.work_area.y;
        }
        if (y - self.work_area.bottom()).abs() <= tol {
            return self.work_area.bottom();
        }
        for other in &self.windows {
            if other.hwnd == hwnd || !other.visible || other.minimized || other.maximized {
                continue;
            }
            let overlap_x = right.min(other.rect.right()) - left.max(other.rect.x);
            if overlap_x >= WIN2K_MIN_OVERLAP_PX {
                if (y - other.rect.y).abs() <= tol {
                    return other.rect.y;
                }
                if (y - other.rect.bottom()).abs() <= tol {
                    return other.rect.bottom();
                }
            }
        }
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_classic_and_win2k_frame_metrics() {
        let m95 = Win2kClassicEra::Win95.frame_metrics();
        assert_eq!(m95.caption_height, 18);
        assert_eq!(m95.border_width, 4);
        assert_eq!(m95.button_width, 16);
        assert_eq!(m95.button_height, 14);
        assert_eq!(m95.corner_radius, 0);
        assert_eq!(m95.active_caption_start, 0x0000_80);
        assert_eq!(m95.active_caption_end, 0x0000_80);
        assert!(!m95.gradient_caption);
        assert!(!m95.animations_enabled);

        let m2k = Win2kClassicEra::Win2000.frame_metrics();
        assert_eq!(m2k.caption_height, 18);
        assert_eq!(m2k.border_width, 4);
        assert_eq!(m2k.active_caption_start, 0x0A24_6A);
        assert_eq!(m2k.active_caption_end, 0xA6CA_F0);
        assert!(m2k.gradient_caption);
        assert_eq!(m2k.face_color, 0xD4D0_C8);
        assert!(!m2k.animations_enabled);
    }

    #[test]
    fn tile_vertically_horizontally_and_cascade_layouts() {
        let wa = WindowRect::new(0, 0, 1024, 740);
        let mut comp = DwmWin2kCompositor::new(Win2kClassicEra::Win2000, wa);
        comp.add_window(Win2kWindow::new(1, WindowRect::new(20, 20, 400, 300)));
        comp.add_window(Win2kWindow::new(2, WindowRect::new(60, 60, 400, 300)));

        // Tile vertically (side by side).
        assert_eq!(comp.tile_vertically(), 2);
        assert_eq!(comp.window(1).unwrap().rect, WindowRect::new(0, 0, 512, 740));
        assert_eq!(comp.window(2).unwrap().rect, WindowRect::new(512, 0, 512, 740));
        assert!(comp.active_split.is_some());

        // Tile horizontally (stacked top/bottom).
        assert_eq!(comp.tile_horizontally(), 2);
        assert_eq!(comp.window(1).unwrap().rect, WindowRect::new(0, 0, 1024, 370));
        assert_eq!(comp.window(2).unwrap().rect, WindowRect::new(0, 370, 1024, 370));
        assert_eq!(
            comp.active_split.unwrap().orientation,
            SplitOrientation::HorizontalDivider
        );

        // Cascade clears active split and offsets windows by 24px.
        assert_eq!(comp.cascade(), 2);
        assert!(comp.active_split.is_none());
        assert_eq!(comp.window(1).unwrap().rect.x, 0);
        assert_eq!(comp.window(2).unwrap().rect.x, WIN2K_CASCADE_STEP_PX);
        assert_eq!(comp.window(2).unwrap().rect.y, WIN2K_CASCADE_STEP_PX);
    }

    #[test]
    fn automatic_adjacent_split_detection_and_synchronized_divider_drag() {
        let wa = WindowRect::new(0, 0, 1000, 700);
        let mut comp = DwmWin2kCompositor::new(Win2kClassicEra::Win2000, wa);
        comp.add_window(
            Win2kWindow::new(10, WindowRect::new(0, 0, 500, 700)).with_min_size(200, 120),
        );
        // Window 20 starts 4px away (within <= 8px tolerance).
        comp.add_window(
            Win2kWindow::new(20, WindowRect::new(504, 0, 496, 700)).with_min_size(200, 120),
        );

        // Dragging window 10's Right border auto-detects paired split with window 20.
        assert!(comp.begin_border_drag(10, ResizeEdge::Right, 500, 300));
        let split = comp.active_split.expect("split pair detected");
        assert_eq!(split.primary_hwnd, 10);
        assert_eq!(split.partner_hwnd, 20);
        assert_eq!(split.orientation, SplitOrientation::VerticalDivider);

        // Drag divider +100px to the right -> both windows resize in lockstep.
        assert!(comp.update_border_drag(600, 300));
        assert_eq!(comp.window(10).unwrap().rect, WindowRect::new(0, 0, 602, 700));
        assert_eq!(comp.window(20).unwrap().rect, WindowRect::new(602, 0, 398, 700));

        // Clamp against partner min_width (200px => max divider X = 800).
        assert!(comp.update_border_drag(950, 300));
        assert_eq!(comp.window(10).unwrap().rect.w, 800);
        assert_eq!(comp.window(20).unwrap().rect.x, 800);
        assert_eq!(comp.window(20).unwrap().rect.w, 200);
        assert!(comp.end_border_drag());

        // Titlebar move drag detaches active split.
        assert!(comp.begin_move_drag(10, 100, 10));
        assert!(comp.active_split.is_none());
        assert!(comp.end_move_drag());
    }

    #[test]
    fn horizontal_split_divider_and_magnetic_docking() {
        let wa = WindowRect::new(0, 0, 800, 600);
        let mut comp = DwmWin2kCompositor::new(Win2kClassicEra::Win2000, wa);
        comp.add_window(
            Win2kWindow::new(1, WindowRect::new(0, 0, 800, 300)).with_min_size(160, 150),
        );
        comp.add_window(
            Win2kWindow::new(2, WindowRect::new(0, 340, 800, 260)).with_min_size(160, 150),
        );

        // Gap is 40px (> 8px): no split pair yet.
        assert!(comp.detect_adjacent_split_pair(1, ResizeEdge::Bottom).is_none());

        // Drag window 2 up near window 1's bottom (y=305 -> snaps magnetically to y=300).
        assert!(comp.begin_move_drag(2, 100, 350));
        assert!(comp.update_move_drag(100, 315));
        assert_eq!(comp.window(2).unwrap().rect.y, 300);
        assert!(comp.end_move_drag());
        assert!(comp.active_split.is_some());

        // Drag shared horizontal seam down by 60px -> both resize proportionally.
        assert!(comp.begin_border_drag(1, ResizeEdge::Bottom, 200, 300));
        assert!(comp.update_border_drag(200, 360));
        assert_eq!(comp.window(1).unwrap().rect.h, 360);
        assert_eq!(comp.window(2).unwrap().rect.y, 360);
        assert_eq!(comp.window(2).unwrap().rect.h, 200);
        assert!(comp.end_border_drag());
    }

    #[test]
    fn classic_win95_xor_wireframe_drag_defers_commit_until_mouse_up() {
        let wa = WindowRect::new(0, 0, 800, 600);
        let mut comp = DwmWin2kCompositor::new(Win2kClassicEra::Win95, wa);
        assert!(!comp.full_window_drag, "Win95 defaults to XOR wireframe drag");
        comp.add_window(Win2kWindow::new(1, WindowRect::new(0, 0, 400, 600)));
        comp.add_window(Win2kWindow::new(2, WindowRect::new(400, 0, 400, 600)));

        // Drag split divider in wireframe mode: live window rects stay unchanged until mouse-up.
        assert!(comp.begin_border_drag(1, ResizeEdge::Right, 400, 200));
        assert!(comp.wireframe.active);
        assert!(comp.update_border_drag(500, 200));
        assert_eq!(comp.window(1).unwrap().rect.w, 400);
        assert_eq!(comp.wireframe.outline_rect.w, 500);
        assert_eq!(comp.wireframe.partner_outline_rect.unwrap().x, 500);

        // End drag commits both window rects atomically and hides wireframe.
        assert!(comp.end_border_drag());
        assert!(!comp.wireframe.active);
        assert_eq!(comp.window(1).unwrap().rect.w, 500);
        assert_eq!(comp.window(2).unwrap().rect.x, 500);
        assert_eq!(comp.window(2).unwrap().rect.w, 300);
    }
}
