//! Windows 7 SP1 Desktop Window Manager (`dwm.exe` / `uDWM.dll`, NT 6.1.7601)
//! 1:1 Rust port of `c_ref/dwm_win7.c`.
//!
//! Models authentic Windows 7 Aero Glass compositing and window management:
//! - Aero Snap: Left 50%, Right 50%, and Maximize ONLY (no Win10 4-corner quadrant snap).
//! - Aero Shake: rapid horizontal drag direction reversals minimize all other windows;
//!   a second shake restores them.
//! - Aero Peek: fades non-target windows into translucent glass wireframes (or peeks the
//!   entire desktop on Show Desktop).
//! - Automatic Split-Screen Border Detection & Synchronized Divider Drag: when two visible
//!   windows share an adjacent border within `<= 8px` (or are snapped side-by-side),
//!   dragging the shared border resizes both windows proportionally in lockstep while
//!   respecting `min_width`, `min_height`, and workarea bounds.
//! - Win7 Aero Glass frame metrics: 8px top-rounded corners (0px bottom), 29x20 / 27x20 /
//!   47x20 glass caption buttons, Gaussian/box blur backdrop blend, and diagonal specular
//!   reflection streaks.

/// Edge hit-test band for Windows 7 Aero Snap (in pixels).
pub const DWM_WIN7_SNAP_EDGE_PX: i32 = 16;
/// Maximum border gap/overlap tolerance for automatic split-screen border detection.
pub const DWM_WIN7_SPLIT_TOLERANCE_PX: i32 = 8;
/// Minimum orthogonal overlap required for two adjacent windows to form a split pair.
pub const DWM_WIN7_SPLIT_MIN_OVERLAP_PX: i32 = 32;
/// Aero Shake detection window in milliseconds.
pub const DWM_WIN7_SHAKE_WINDOW_MS: u64 = 600;
/// Minimum horizontal excursion per half-cycle to count as an Aero Shake reversal.
pub const DWM_WIN7_SHAKE_MIN_DELTA_PX: i32 = 24;
/// Number of direction reversals required to trigger Aero Shake.
pub const DWM_WIN7_SHAKE_MIN_REVERSALS: u32 = 3;

/// Authentic Windows 7 SP1 Aero Glass frame metrics (96 DPI).
pub const DWM_WIN7_CORNER_RADIUS_TOP: i32 = 8;
pub const DWM_WIN7_CORNER_RADIUS_BOTTOM: i32 = 0;
pub const DWM_WIN7_BORDER_WIDTH: i32 = 8;
pub const DWM_WIN7_TITLEBAR_HEIGHT: i32 = 29;
pub const DWM_WIN7_BTN_MIN_W: i32 = 29;
pub const DWM_WIN7_BTN_MAX_W: i32 = 27;
pub const DWM_WIN7_BTN_CLOSE_W: i32 = 47;
pub const DWM_WIN7_BTN_H: i32 = 20;
pub const DWM_WIN7_BTN_TOP_OFFSET: i32 = 1;
pub const DWM_WIN7_BTN_RIGHT_MARGIN: i32 = 6;
pub const DWM_WIN7_GLASS_BLUR_RADIUS: i32 = 12;

/// Axis-aligned integer rectangle in virtual-screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Win7Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Win7Rect {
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

/// Windows 7 Aero Snap zones.
///
/// Exact era fidelity: Windows 7 supports Left 50%, Right 50%, and Maximize only.
/// Four-corner quadrant snap was not introduced until Windows 10.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Win7SnapZone {
    #[default]
    None,
    LeftHalf,
    RightHalf,
    Maximize,
}

/// Windows 7 keyboard Aero Snap directions (`Win+Left`, `Win+Right`, `Win+Up`, `Win+Down`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7SnapKey {
    Left,
    Right,
    Up,
    Down,
}

/// Windows 7 Aero Glass caption buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7CaptionButton {
    Minimize,
    MaximizeRestore,
    Close,
}

/// Shared border axis for automatic split-screen divider dragging.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7SplitAxis {
    /// Two windows arranged side-by-side sharing a vertical border.
    Vertical,
    /// Two windows arranged top-to-bottom sharing a horizontal border.
    Horizontal,
}

/// Aero Glass colorization tint (`uDWM!CDesktopManager::SetColorizationParameters`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7GlassColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    /// Colorization balance `0..=255` (default Sky `0x99`).
    pub intensity: u8,
}

impl Default for Win7GlassColor {
    fn default() -> Self {
        Self {
            r: 0x74,
            g: 0xB8,
            b: 0xFC,
            intensity: 0x99,
        }
    }
}

/// Windows 7 SP1 Aero Glass frame metrics and reflection parameters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7AeroGlassMetrics {
    pub corner_radius_top: i32,
    pub corner_radius_bottom: i32,
    pub border_width: i32,
    pub titlebar_height: i32,
    pub btn_min_w: i32,
    pub btn_max_w: i32,
    pub btn_close_w: i32,
    pub btn_h: i32,
    pub btn_top_offset: i32,
    pub btn_right_margin: i32,
    pub blur_radius: i32,
    pub transparency_enabled: bool,
    pub color: Win7GlassColor,
    pub reflection_streak_alpha: u8,
    pub reflection_streak_width: i32,
}

impl Default for Win7AeroGlassMetrics {
    fn default() -> Self {
        Self {
            corner_radius_top: DWM_WIN7_CORNER_RADIUS_TOP,
            corner_radius_bottom: DWM_WIN7_CORNER_RADIUS_BOTTOM,
            border_width: DWM_WIN7_BORDER_WIDTH,
            titlebar_height: DWM_WIN7_TITLEBAR_HEIGHT,
            btn_min_w: DWM_WIN7_BTN_MIN_W,
            btn_max_w: DWM_WIN7_BTN_MAX_W,
            btn_close_w: DWM_WIN7_BTN_CLOSE_W,
            btn_h: DWM_WIN7_BTN_H,
            btn_top_offset: DWM_WIN7_BTN_TOP_OFFSET,
            btn_right_margin: DWM_WIN7_BTN_RIGHT_MARGIN,
            blur_radius: DWM_WIN7_GLASS_BLUR_RADIUS,
            transparency_enabled: true,
            color: Win7GlassColor::default(),
            reflection_streak_alpha: 0x44,
            reflection_streak_width: 42,
        }
    }
}

impl Win7AeroGlassMetrics {
    /// Returns `(minimize, maximize_restore, close)` glass caption button rects
    /// (29x20, 27x20, 47x20) anchored at top-right of `window_rect`.
    pub const fn caption_button_rects(
        &self,
        window_rect: Win7Rect,
    ) -> (Win7Rect, Win7Rect, Win7Rect) {
        let y = window_rect.y + self.btn_top_offset;
        let close_x = window_rect.right() - self.btn_right_margin - self.btn_close_w;
        let max_x = close_x - self.btn_max_w;
        let min_x = max_x - self.btn_min_w;

        let min_r = Win7Rect::new(min_x, y, self.btn_min_w, self.btn_h);
        let max_r = Win7Rect::new(max_x, y, self.btn_max_w, self.btn_h);
        let close_r = Win7Rect::new(close_x, y, self.btn_close_w, self.btn_h);
        (min_r, max_r, close_r)
    }

    /// Hit-tests `(px, py)` against the three Aero Glass caption buttons.
    pub const fn hit_test_caption_button(
        &self,
        window_rect: Win7Rect,
        px: i32,
        py: i32,
    ) -> Option<Win7CaptionButton> {
        let (min_r, max_r, close_r) = self.caption_button_rects(window_rect);
        if close_r.contains(px, py) {
            Some(Win7CaptionButton::Close)
        } else if max_r.contains(px, py) {
            Some(Win7CaptionButton::MaximizeRestore)
        } else if min_r.contains(px, py) {
            Some(Win7CaptionButton::Minimize)
        } else {
            None
        }
    }

    /// Returns alpha coverage `0..=255` for an 8px top-rounded, square-bottom Win7 window frame.
    pub fn frame_corner_alpha(&self, local_x: i32, local_y: i32, w: i32, h: i32) -> u8 {
        if local_x < 0 || local_y < 0 || local_x >= w || local_y >= h {
            return 0;
        }
        let r = self.corner_radius_top.max(0);
        if r == 0 || local_y >= r {
            return 255;
        }
        if local_x < r {
            let dx = (r - 1 - local_x) as f32 + 0.5;
            let dy = (r - 1 - local_y) as f32 + 0.5;
            let dist = (dx * dx + dy * dy).sqrt();
            ((r as f32 + 0.5 - dist).clamp(0.0, 1.0) * 255.0).round() as u8
        } else if local_x >= w - r {
            let dx = (local_x - (w - r)) as f32 + 0.5;
            let dy = (r - 1 - local_y) as f32 + 0.5;
            let dist = (dx * dx + dy * dy).sqrt();
            ((r as f32 + 0.5 - dist).clamp(0.0, 1.0) * 255.0).round() as u8
        } else {
            255
        }
    }

    /// Composes a single Aero Glass pixel from a blurred backdrop sample `(bg_r, bg_g, bg_b)`,
    /// applying colorization tint and Win7 diagonal specular reflection streaks.
    pub fn compose_glass_pixel(
        &self,
        local_x: i32,
        local_y: i32,
        bg_r: u8,
        bg_g: u8,
        bg_b: u8,
    ) -> [u8; 4] {
        let alpha: i32 = if self.transparency_enabled {
            self.color.intensity as i32
        } else {
            235
        };
        let inv = 255 - alpha;
        let mut r = ((self.color.r as i32) * alpha + (bg_r as i32) * inv) / 255;
        let mut g = ((self.color.g as i32) * alpha + (bg_g as i32) * inv) / 255;
        let mut b = ((self.color.b as i32) * alpha + (bg_b as i32) * inv) / 255;

        // Diagonal specular reflection streaks (`uDWM!CGlassReflectionVisual`).
        let mut diag = (local_x + local_y * 2) % 180;
        if diag < 0 {
            diag += 180;
        }
        if diag < self.reflection_streak_width {
            let half = (self.reflection_streak_width / 2).max(1);
            let dist = (diag - half).abs();
            let streak = ((half - dist) * (self.reflection_streak_alpha as i32)) / half;
            r = (r + streak).min(255);
            g = (g + streak).min(255);
            b = (b + streak).min(255);
        }

        [r as u8, g as u8, b as u8, 255]
    }
}

/// Top-level window managed by `DwmWin7Compositor`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7Window {
    pub hwnd: u32,
    pub rect: Win7Rect,
    pub restore_rect: Win7Rect,
    pub min_width: i32,
    pub min_height: i32,
    pub minimized: bool,
    pub maximized: bool,
    pub visible: bool,
    pub snap_zone: Win7SnapZone,
    pub z_order: i32,
}

impl Win7Window {
    pub fn new(hwnd: u32, rect: Win7Rect) -> Self {
        Self {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: 220,
            min_height: 140,
            minimized: false,
            maximized: false,
            visible: true,
            snap_zone: Win7SnapZone::None,
            z_order: 0,
        }
    }
}

/// Aero Peek glass outline representation for a single window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7PeekOutline {
    pub hwnd: u32,
    pub rect: Win7Rect,
    /// `true` if this window is the Aero Peek target (rendered solid instead of glass outline).
    pub is_target: bool,
    pub border_rgba: [u8; 4],
    pub fill_alpha: u8,
}

/// Automatically detected split-screen pair sharing an adjacent border within `<= 8px`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7SplitPair {
    /// Left window (`Vertical`) or Top window (`Horizontal`).
    pub primary_hwnd: u32,
    /// Right window (`Vertical`) or Bottom window (`Horizontal`).
    pub secondary_hwnd: u32,
    pub axis: Win7SplitAxis,
    /// Current divider coordinate (X for `Vertical`, Y for `Horizontal`).
    pub divider_pos: i32,
    /// Preserved gap between `primary` and `secondary` (`-8..=8`).
    pub gap_px: i32,
    pub initial_primary: Win7Rect,
    pub initial_secondary: Win7Rect,
}

#[derive(Debug, Clone, Default)]
struct Win7ShakeTracker {
    drag_hwnd: Option<u32>,
    last_x: i32,
    anchor_x: i32,
    last_dir: i32,
    reversals: u32,
    window_start_ms: u64,
    active: bool,
    shaken_minimized: Vec<u32>,
}

/// Windows 7 SP1 `dwm.exe` / `uDWM.dll` compositor state machine.
#[derive(Debug, Clone)]
pub struct DwmWin7Compositor {
    workarea: Win7Rect,
    glass: Win7AeroGlassMetrics,
    windows: Vec<Win7Window>,
    aero_peek_active: bool,
    peek_target: Option<u32>,
    shake: Win7ShakeTracker,
    active_split: Option<Win7SplitPair>,
    snap_preview: Option<Win7Rect>,
}

impl DwmWin7Compositor {
    pub fn new(workarea: Win7Rect) -> Self {
        Self {
            workarea,
            glass: Win7AeroGlassMetrics::default(),
            windows: Vec::new(),
            aero_peek_active: false,
            peek_target: None,
            shake: Win7ShakeTracker::default(),
            active_split: None,
            snap_preview: None,
        }
    }

    pub const fn workarea(&self) -> Win7Rect {
        self.workarea
    }

    pub fn set_workarea(&mut self, workarea: Win7Rect) {
        self.workarea = workarea;
    }

    pub const fn glass_metrics(&self) -> &Win7AeroGlassMetrics {
        &self.glass
    }

    pub fn set_glass_color(&mut self, color: Win7GlassColor) {
        self.glass.color = color;
    }

    pub fn set_transparency_enabled(&mut self, enabled: bool) {
        self.glass.transparency_enabled = enabled;
    }

    pub fn add_window(&mut self, mut win: Win7Window) {
        win.z_order = self.windows.len() as i32;
        if let Some(existing) = self.windows.iter_mut().find(|w| w.hwnd == win.hwnd) {
            *existing = win;
        } else {
            self.windows.push(win);
        }
    }

    pub fn remove_window(&mut self, hwnd: u32) -> bool {
        let before = self.windows.len();
        self.windows.retain(|w| w.hwnd != hwnd);
        if self.peek_target == Some(hwnd) {
            self.peek_target = None;
            self.aero_peek_active = false;
        }
        if let Some(pair) = self.active_split {
            if pair.primary_hwnd == hwnd || pair.secondary_hwnd == hwnd {
                self.active_split = None;
            }
        }
        self.windows.len() != before
    }

    pub fn window(&self, hwnd: u32) -> Option<&Win7Window> {
        self.windows.iter().find(|w| w.hwnd == hwnd)
    }

    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut Win7Window> {
        self.windows.iter_mut().find(|w| w.hwnd == hwnd)
    }

    pub fn windows(&self) -> &[Win7Window] {
        &self.windows
    }

    // ------------------------------------------------------------------------
    // Aero Snap (Left 50% / Right 50% / Maximize; NO 4-corner quadrant snap)
    // ------------------------------------------------------------------------

    /// Hit-tests cursor coordinates `(cursor_x, cursor_y)` against Win7 Aero Snap edges.
    ///
    /// Left edge -> `LeftHalf`, Right edge -> `RightHalf`, Top edge -> `Maximize`.
    /// Bottom corners and interior return `None` (exact Windows 7 behavior).
    pub const fn hit_test_snap_zone(&self, cursor_x: i32, cursor_y: i32) -> Win7SnapZone {
        let left_edge = self.workarea.x + DWM_WIN7_SNAP_EDGE_PX;
        let right_edge = self.workarea.right() - DWM_WIN7_SNAP_EDGE_PX;
        let top_edge = self.workarea.y + DWM_WIN7_SNAP_EDGE_PX;

        if cursor_x <= left_edge {
            Win7SnapZone::LeftHalf
        } else if cursor_x >= right_edge {
            Win7SnapZone::RightHalf
        } else if cursor_y <= top_edge {
            Win7SnapZone::Maximize
        } else {
            Win7SnapZone::None
        }
    }

    /// Computes the target Aero Snap rectangle for `zone` inside `workarea`.
    pub const fn compute_snap_rect(&self, zone: Win7SnapZone) -> Win7Rect {
        let half_w = self.workarea.w / 2;
        match zone {
            Win7SnapZone::LeftHalf => {
                Win7Rect::new(self.workarea.x, self.workarea.y, half_w, self.workarea.h)
            }
            Win7SnapZone::RightHalf => Win7Rect::new(
                self.workarea.x + half_w,
                self.workarea.y,
                self.workarea.w - half_w,
                self.workarea.h,
            ),
            Win7SnapZone::Maximize | Win7SnapZone::None => self.workarea,
        }
    }

    /// Updates the translucent glass Aero Snap preview outline while dragging a window.
    pub fn update_drag_preview(&mut self, cursor_x: i32, cursor_y: i32) -> Option<Win7Rect> {
        let zone = self.hit_test_snap_zone(cursor_x, cursor_y);
        self.snap_preview = match zone {
            Win7SnapZone::None => None,
            z => Some(self.compute_snap_rect(z)),
        };
        self.snap_preview
    }

    pub const fn snap_preview(&self) -> Option<Win7Rect> {
        self.snap_preview
    }

    /// Snaps `hwnd` into a Windows 7 Aero Snap zone (`LeftHalf`, `RightHalf`, or `Maximize`).
    pub fn apply_snap(&mut self, hwnd: u32, zone: Win7SnapZone) -> bool {
        self.snap_preview = None;
        if zone == Win7SnapZone::None {
            return self.unsnap_restore(hwnd);
        }
        let target = self.compute_snap_rect(zone);
        let Some(win) = self.window_mut(hwnd) else {
            return false;
        };
        if win.snap_zone == Win7SnapZone::None && !win.maximized {
            win.restore_rect = win.rect;
        }
        win.minimized = false;
        win.maximized = zone == Win7SnapZone::Maximize;
        win.snap_zone = zone;
        win.rect = target;
        true
    }

    /// Unsnaps or restores `hwnd` back to its pre-snap `restore_rect`.
    pub fn unsnap_restore(&mut self, hwnd: u32) -> bool {
        let Some(win) = self.window_mut(hwnd) else {
            return false;
        };
        if win.snap_zone == Win7SnapZone::None && !win.maximized {
            return false;
        }
        win.rect = win.restore_rect;
        win.snap_zone = Win7SnapZone::None;
        win.maximized = false;
        true
    }

    /// Handles Windows 7 `Win+Left`, `Win+Right`, `Win+Up`, and `Win+Down` keyboard snap.
    pub fn handle_snap_key(&mut self, hwnd: u32, key: Win7SnapKey) -> bool {
        let Some(current) = self.window(hwnd).cloned() else {
            return false;
        };
        match key {
            Win7SnapKey::Left => match current.snap_zone {
                Win7SnapZone::RightHalf => self.unsnap_restore(hwnd),
                Win7SnapZone::LeftHalf => true,
                Win7SnapZone::None | Win7SnapZone::Maximize => {
                    self.apply_snap(hwnd, Win7SnapZone::LeftHalf)
                }
            },
            Win7SnapKey::Right => match current.snap_zone {
                Win7SnapZone::LeftHalf => self.unsnap_restore(hwnd),
                Win7SnapZone::RightHalf => true,
                Win7SnapZone::None | Win7SnapZone::Maximize => {
                    self.apply_snap(hwnd, Win7SnapZone::RightHalf)
                }
            },
            Win7SnapKey::Up => {
                if current.minimized {
                    if let Some(w) = self.window_mut(hwnd) {
                        w.minimized = false;
                    }
                    true
                } else {
                    self.apply_snap(hwnd, Win7SnapZone::Maximize)
                }
            }
            Win7SnapKey::Down => {
                if current.maximized || current.snap_zone != Win7SnapZone::None {
                    self.unsnap_restore(hwnd)
                } else if let Some(w) = self.window_mut(hwnd) {
                    w.minimized = true;
                    true
                } else {
                    false
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Aero Shake (minimize all other windows on rapid horizontal drag shake)
    // ------------------------------------------------------------------------

    /// Feeds a titlebar drag sample `(drag_x, now_ms)` into the Aero Shake detector.
    /// Returns `true` when the sample completes an Aero Shake toggle (minimize or restore).
    pub fn record_shake_sample(&mut self, hwnd: u32, drag_x: i32, now_ms: u64) -> bool {
        if self.shake.drag_hwnd != Some(hwnd)
            || now_ms.saturating_sub(self.shake.window_start_ms) > DWM_WIN7_SHAKE_WINDOW_MS
        {
            self.shake.drag_hwnd = Some(hwnd);
            self.shake.last_x = drag_x;
            self.shake.anchor_x = drag_x;
            self.shake.last_dir = 0;
            self.shake.reversals = 0;
            self.shake.window_start_ms = now_ms;
            return false;
        }

        let delta = drag_x - self.shake.anchor_x;
        let dir = if delta >= DWM_WIN7_SHAKE_MIN_DELTA_PX {
            1
        } else if delta <= -DWM_WIN7_SHAKE_MIN_DELTA_PX {
            -1
        } else {
            self.shake.last_x = drag_x;
            return false;
        };

        if self.shake.last_dir != 0 && dir != self.shake.last_dir {
            self.shake.reversals += 1;
        }
        self.shake.last_dir = dir;
        self.shake.anchor_x = drag_x;
        self.shake.last_x = drag_x;

        if self.shake.reversals >= DWM_WIN7_SHAKE_MIN_REVERSALS {
            self.shake.reversals = 0;
            self.shake.last_dir = 0;
            self.shake.window_start_ms = now_ms;
            if self.shake.active {
                self.restore_aero_shake();
            } else {
                self.trigger_aero_shake(hwnd);
            }
            return true;
        }
        false
    }

    /// Minimizes all visible non-minimized windows except `keep_hwnd`.
    pub fn trigger_aero_shake(&mut self, keep_hwnd: u32) -> usize {
        self.shake.shaken_minimized.clear();
        for w in &mut self.windows {
            if w.hwnd != keep_hwnd && w.visible && !w.minimized {
                w.minimized = true;
                self.shake.shaken_minimized.push(w.hwnd);
            }
        }
        self.shake.active = !self.shake.shaken_minimized.is_empty();
        self.shake.shaken_minimized.len()
    }

    /// Restores windows previously minimized by Aero Shake.
    pub fn restore_aero_shake(&mut self) -> usize {
        let mut restored = 0usize;
        let to_restore = std::mem::take(&mut self.shake.shaken_minimized);
        for hwnd in to_restore {
            if let Some(w) = self.window_mut(hwnd) {
                w.minimized = false;
                restored += 1;
            }
        }
        self.shake.active = false;
        restored
    }

    pub const fn is_aero_shake_active(&self) -> bool {
        self.shake.active
    }

    // ------------------------------------------------------------------------
    // Aero Peek (`uDWM!CDesktopManager::EnableAeroPeek`)
    // ------------------------------------------------------------------------

    /// Enables Aero Peek. Pass `Some(hwnd)` to peek a specific window (taskbar thumbnail
    /// hover) or `None` to peek the desktop (Show Desktop button hover).
    pub fn begin_aero_peek(&mut self, target_hwnd: Option<u32>) {
        self.aero_peek_active = true;
        self.peek_target = target_hwnd;
    }

    /// Disables Aero Peek and restores normal window opacity.
    pub fn end_aero_peek(&mut self) {
        self.aero_peek_active = false;
        self.peek_target = None;
    }

    pub const fn is_aero_peek_active(&self) -> bool {
        self.aero_peek_active
    }

    pub const fn peek_target(&self) -> Option<u32> {
        self.peek_target
    }

    /// Returns glass outline descriptors for all visible non-minimized windows while Aero
    /// Peek is active (or an empty list when Aero Peek is inactive).
    pub fn compute_peek_outlines(&self) -> Vec<Win7PeekOutline> {
        if !self.aero_peek_active {
            return Vec::new();
        }
        let mut out = Vec::new();
        for w in &self.windows {
            if !w.visible || w.minimized {
                continue;
            }
            let is_target = self.peek_target == Some(w.hwnd);
            out.push(Win7PeekOutline {
                hwnd: w.hwnd,
                rect: w.rect,
                is_target,
                border_rgba: if is_target {
                    [self.glass.color.r, self.glass.color.g, self.glass.color.b, 255]
                } else {
                    [225, 240, 255, 192]
                },
                fill_alpha: if is_target { 255 } else { 36 },
            });
        }
        out
    }

    // ------------------------------------------------------------------------
    // Automatic Split-Screen Border Detection & Synchronized Divider Drag
    // ------------------------------------------------------------------------

    /// Automatically detects whether two visible, non-maximized windows share an adjacent
    /// border within `<= 8px` around pointer coordinate `(px, py)`.
    pub fn detect_split_pair_at_border(&self, px: i32, py: i32) -> Option<Win7SplitPair> {
        let mut best: Option<(i32, Win7SplitPair)> = None;

        for (i, a) in self.windows.iter().enumerate() {
            if !a.visible || a.minimized || a.maximized {
                continue;
            }
            for (j, b) in self.windows.iter().enumerate() {
                if i == j || !b.visible || b.minimized || b.maximized {
                    continue;
                }

                // Vertical split: A immediately left of B.
                let v_gap = b.rect.x - a.rect.right();
                if (-DWM_WIN7_SPLIT_TOLERANCE_PX..=DWM_WIN7_SPLIT_TOLERANCE_PX).contains(&v_gap) {
                    let ov_top = a.rect.y.max(b.rect.y);
                    let ov_bot = a.rect.bottom().min(b.rect.bottom());
                    if ov_bot - ov_top >= DWM_WIN7_SPLIT_MIN_OVERLAP_PX
                        && py >= ov_top
                        && py <= ov_bot
                    {
                        let mid_x = (a.rect.right() + b.rect.x) / 2;
                        let dist = (px - mid_x).abs();
                        if dist <= DWM_WIN7_SPLIT_TOLERANCE_PX
                            && best.map_or(true, |(best_d, _)| dist < best_d)
                        {
                            best = Some((
                                dist,
                                Win7SplitPair {
                                    primary_hwnd: a.hwnd,
                                    secondary_hwnd: b.hwnd,
                                    axis: Win7SplitAxis::Vertical,
                                    divider_pos: mid_x,
                                    gap_px: v_gap,
                                    initial_primary: a.rect,
                                    initial_secondary: b.rect,
                                },
                            ));
                        }
                    }
                }

                // Horizontal split: A immediately above B.
                let h_gap = b.rect.y - a.rect.bottom();
                if (-DWM_WIN7_SPLIT_TOLERANCE_PX..=DWM_WIN7_SPLIT_TOLERANCE_PX).contains(&h_gap) {
                    let ov_left = a.rect.x.max(b.rect.x);
                    let ov_right = a.rect.right().min(b.rect.right());
                    if ov_right - ov_left >= DWM_WIN7_SPLIT_MIN_OVERLAP_PX
                        && px >= ov_left
                        && px <= ov_right
                    {
                        let mid_y = (a.rect.bottom() + b.rect.y) / 2;
                        let dist = (py - mid_y).abs();
                        if dist <= DWM_WIN7_SPLIT_TOLERANCE_PX
                            && best.map_or(true, |(best_d, _)| dist < best_d)
                        {
                            best = Some((
                                dist,
                                Win7SplitPair {
                                    primary_hwnd: a.hwnd,
                                    secondary_hwnd: b.hwnd,
                                    axis: Win7SplitAxis::Horizontal,
                                    divider_pos: mid_y,
                                    gap_px: h_gap,
                                    initial_primary: a.rect,
                                    initial_secondary: b.rect,
                                },
                            ));
                        }
                    }
                }
            }
        }

        best.map(|(_, pair)| pair)
    }

    /// Starts a synchronized split-screen divider drag if `(px, py)` hits a shared border.
    pub fn begin_divider_drag(&mut self, px: i32, py: i32) -> Option<Win7SplitPair> {
        let pair = self.detect_split_pair_at_border(px, py)?;
        self.active_split = Some(pair);
        Some(pair)
    }

    /// Updates both windows of the active split-screen pair in lockstep as the pointer moves
    /// to `(px, py)`, clamping strictly to both windows' `min_width`/`min_height` and `workarea`.
    pub fn update_divider_drag(&mut self, px: i32, py: i32) -> bool {
        let Some(mut pair) = self.active_split else {
            return false;
        };
        let Some(p_idx) = self.windows.iter().position(|w| w.hwnd == pair.primary_hwnd) else {
            self.active_split = None;
            return false;
        };
        let Some(s_idx) = self
            .windows
            .iter()
            .position(|w| w.hwnd == pair.secondary_hwnd)
        else {
            self.active_split = None;
            return false;
        };

        let p_min_w = self.windows[p_idx].min_width.max(64);
        let p_min_h = self.windows[p_idx].min_height.max(64);
        let s_min_w = self.windows[s_idx].min_width.max(64);
        let s_min_h = self.windows[s_idx].min_height.max(64);

        match pair.axis {
            Win7SplitAxis::Vertical => {
                let left_bound = pair.initial_primary.x.max(self.workarea.x);
                let right_bound = pair.initial_secondary.right().min(self.workarea.right());
                let min_split = left_bound + p_min_w;
                let max_split = right_bound - pair.gap_px - s_min_w;
                if min_split > max_split {
                    return false;
                }
                let new_primary_right = (px - pair.gap_px / 2).clamp(min_split, max_split);
                let new_secondary_x = new_primary_right + pair.gap_px;

                self.windows[p_idx].rect.x = left_bound;
                self.windows[p_idx].rect.w = new_primary_right - left_bound;
                self.windows[s_idx].rect.x = new_secondary_x;
                self.windows[s_idx].rect.w = right_bound - new_secondary_x;
                pair.divider_pos = (new_primary_right + new_secondary_x) / 2;
            }
            Win7SplitAxis::Horizontal => {
                let top_bound = pair.initial_primary.y.max(self.workarea.y);
                let bottom_bound = pair.initial_secondary.bottom().min(self.workarea.bottom());
                let min_split = top_bound + p_min_h;
                let max_split = bottom_bound - pair.gap_px - s_min_h;
                if min_split > max_split {
                    return false;
                }
                let new_primary_bottom = (py - pair.gap_px / 2).clamp(min_split, max_split);
                let new_secondary_y = new_primary_bottom + pair.gap_px;

                self.windows[p_idx].rect.y = top_bound;
                self.windows[p_idx].rect.h = new_primary_bottom - top_bound;
                self.windows[s_idx].rect.y = new_secondary_y;
                self.windows[s_idx].rect.h = bottom_bound - new_secondary_y;
                pair.divider_pos = (new_primary_bottom + new_secondary_y) / 2;
            }
        }

        self.active_split = Some(pair);
        true
    }

    /// Ends the active split-screen divider drag.
    pub fn end_divider_drag(&mut self) {
        self.active_split = None;
    }

    pub const fn active_split_pair(&self) -> Option<Win7SplitPair> {
        self.active_split
    }

    /// Renders an Aero Glass titlebar strip (with 8px top-rounded corners, backdrop blur
    /// tint, and diagonal specular reflection streaks) into an RGBA32 buffer.
    pub fn render_glass_titlebar_rgba32(&self, width: u32, backdrop_rgb: [u8; 3]) -> Vec<u8> {
        let w = width as usize;
        let h = self.glass.titlebar_height.max(1) as usize;
        let mut buf = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let corner_a = self.glass.frame_corner_alpha(x as i32, y as i32, w as i32, h as i32);
                let idx = (y * w + x) * 4;
                if corner_a == 0 {
                    buf[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
                    continue;
                }
                let mut px = self.glass.compose_glass_pixel(
                    x as i32,
                    y as i32,
                    backdrop_rgb[0],
                    backdrop_rgb[1],
                    backdrop_rgb[2],
                );
                px[3] = corner_a;
                buf[idx..idx + 4].copy_from_slice(&px);
            }
        }
        buf
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn desktop_1280x760() -> Win7Rect {
        Win7Rect::new(0, 0, 1280, 760)
    }

    #[test]
    fn aero_snap_left_right_maximize_and_no_four_corner_quadrant_snap() {
        let mut dwm = DwmWin7Compositor::new(desktop_1280x760());
        let orig = Win7Rect::new(120, 80, 500, 360);
        dwm.add_window(Win7Window::new(1, orig));

        // Left, Right, Top edges snap cleanly.
        assert_eq!(dwm.hit_test_snap_zone(4, 300), Win7SnapZone::LeftHalf);
        assert_eq!(dwm.hit_test_snap_zone(1275, 300), Win7SnapZone::RightHalf);
        assert_eq!(dwm.hit_test_snap_zone(640, 4), Win7SnapZone::Maximize);

        // Win7 era fidelity: NO 4-corner quadrant snap!
        // Top-left/bottom-left resolve to LeftHalf (not TopLeft/BottomLeft quadrant);
        // bottom-center interior returns None.
        assert_eq!(dwm.hit_test_snap_zone(2, 2), Win7SnapZone::LeftHalf);
        assert_eq!(dwm.hit_test_snap_zone(1278, 2), Win7SnapZone::RightHalf);
        assert_eq!(dwm.hit_test_snap_zone(2, 758), Win7SnapZone::LeftHalf);
        assert_eq!(dwm.hit_test_snap_zone(640, 758), Win7SnapZone::None);

        // Apply LeftHalf -> 50% width, full workarea height.
        assert!(dwm.apply_snap(1, Win7SnapZone::LeftHalf));
        let w = dwm.window(1).unwrap();
        assert_eq!(w.rect, Win7Rect::new(0, 0, 640, 760));
        assert_eq!(w.restore_rect, orig);
        assert!(!w.maximized);

        // Keyboard Win+Right from LeftHalf unsnaps back to restore_rect, then another Win+Right snaps RightHalf.
        assert!(dwm.handle_snap_key(1, Win7SnapKey::Right));
        assert_eq!(dwm.window(1).unwrap().rect, orig);
        assert_eq!(dwm.window(1).unwrap().snap_zone, Win7SnapZone::None);

        assert!(dwm.handle_snap_key(1, Win7SnapKey::Right));
        assert_eq!(dwm.window(1).unwrap().rect, Win7Rect::new(640, 0, 640, 760));

        // Win+Up maximizes, Win+Down restores.
        assert!(dwm.handle_snap_key(1, Win7SnapKey::Up));
        assert!(dwm.window(1).unwrap().maximized);
        assert_eq!(dwm.window(1).unwrap().rect, desktop_1280x760());
        assert!(dwm.handle_snap_key(1, Win7SnapKey::Down));
        assert!(!dwm.window(1).unwrap().maximized);
        assert_eq!(dwm.window(1).unwrap().rect, orig);
    }

    #[test]
    fn aero_shake_minimizes_other_windows_and_second_shake_restores() {
        let mut dwm = DwmWin7Compositor::new(desktop_1280x760());
        dwm.add_window(Win7Window::new(1, Win7Rect::new(100, 100, 400, 300)));
        dwm.add_window(Win7Window::new(2, Win7Rect::new(200, 120, 400, 300)));
        dwm.add_window(Win7Window::new(3, Win7Rect::new(300, 140, 400, 300)));

        // Rapid horizontal reversals on hwnd 1 trigger Aero Shake.
        assert!(!dwm.record_shake_sample(1, 200, 0));
        assert!(!dwm.record_shake_sample(1, 240, 60));  // right
        assert!(!dwm.record_shake_sample(1, 200, 120)); // left (rev 1)
        assert!(!dwm.record_shake_sample(1, 240, 180)); // right (rev 2)
        assert!(dwm.record_shake_sample(1, 200, 240));  // left (rev 3 -> trigger!)

        assert!(dwm.is_aero_shake_active());
        assert!(!dwm.window(1).unwrap().minimized);
        assert!(dwm.window(2).unwrap().minimized);
        assert!(dwm.window(3).unwrap().minimized);

        // Second shake restores windows 2 and 3.
        assert!(!dwm.record_shake_sample(1, 240, 300));
        assert!(!dwm.record_shake_sample(1, 200, 360));
        assert!(!dwm.record_shake_sample(1, 240, 420));
        assert!(dwm.record_shake_sample(1, 200, 480));

        assert!(!dwm.is_aero_shake_active());
        assert!(!dwm.window(2).unwrap().minimized);
        assert!(!dwm.window(3).unwrap().minimized);
    }

    #[test]
    fn aero_peek_emits_glass_outlines_for_non_target_windows() {
        let mut dwm = DwmWin7Compositor::new(desktop_1280x760());
        dwm.add_window(Win7Window::new(10, Win7Rect::new(50, 50, 400, 300)));
        dwm.add_window(Win7Window::new(20, Win7Rect::new(500, 80, 420, 320)));

        assert!(dwm.compute_peek_outlines().is_empty());

        // Peek window 10: window 10 is solid target, window 20 is translucent glass outline.
        dwm.begin_aero_peek(Some(10));
        assert!(dwm.is_aero_peek_active());
        let outlines = dwm.compute_peek_outlines();
        assert_eq!(outlines.len(), 2);
        let o10 = outlines.iter().find(|o| o.hwnd == 10).unwrap();
        let o20 = outlines.iter().find(|o| o.hwnd == 20).unwrap();
        assert!(o10.is_target);
        assert_eq!(o10.fill_alpha, 255);
        assert!(!o20.is_target);
        assert!(o20.fill_alpha < 64);

        // Show Desktop peek (target = None): all windows turn into glass outlines.
        dwm.begin_aero_peek(None);
        assert!(dwm.compute_peek_outlines().iter().all(|o| !o.is_target));

        dwm.end_aero_peek();
        assert!(!dwm.is_aero_peek_active());
        assert!(dwm.compute_peek_outlines().is_empty());
    }

    #[test]
    fn split_screen_border_detection_and_synchronized_divider_drag() {
        let mut dwm = DwmWin7Compositor::new(desktop_1280x760());
        let mut left = Win7Window::new(1, Win7Rect::new(0, 0, 640, 760));
        left.min_width = 300;
        let mut right = Win7Window::new(2, Win7Rect::new(640, 0, 640, 760));
        right.min_width = 320;
        dwm.add_window(left);
        dwm.add_window(right);
        dwm.apply_snap(1, Win7SnapZone::LeftHalf);
        dwm.apply_snap(2, Win7SnapZone::RightHalf);

        // Shared vertical border at x=640 detected automatically.
        let pair = dwm
            .begin_divider_drag(641, 300)
            .expect("should detect vertical split pair at shared border");
        assert_eq!(pair.primary_hwnd, 1);
        assert_eq!(pair.secondary_hwnd, 2);
        assert_eq!(pair.axis, Win7SplitAxis::Vertical);

        // Drag divider to x=800 -> left grows to 800, right shrinks to 480 in lockstep.
        assert!(dwm.update_divider_drag(800, 300));
        assert_eq!(dwm.window(1).unwrap().rect, Win7Rect::new(0, 0, 800, 760));
        assert_eq!(dwm.window(2).unwrap().rect, Win7Rect::new(800, 0, 480, 760));

        // Attempt to drag past right window's min_width (320) -> clamps at 1280 - 320 = 960.
        assert!(dwm.update_divider_drag(1200, 300));
        assert_eq!(dwm.window(1).unwrap().rect.w, 960);
        assert_eq!(dwm.window(2).unwrap().rect.x, 960);
        assert_eq!(dwm.window(2).unwrap().rect.w, 320);

        // Attempt to drag past left window's min_width (300) -> clamps at 300.
        assert!(dwm.update_divider_drag(50, 300));
        assert_eq!(dwm.window(1).unwrap().rect.w, 300);
        assert_eq!(dwm.window(2).unwrap().rect.x, 300);
        assert_eq!(dwm.window(2).unwrap().rect.w, 980);
        dwm.end_divider_drag();

        // Adjacent windows with a 6px gap (<= 8px) arranged horizontally also auto-detect.
        let mut dwm_h = DwmWin7Compositor::new(desktop_1280x760());
        dwm_h.add_window(Win7Window::new(10, Win7Rect::new(100, 40, 600, 300)));
        dwm_h.add_window(Win7Window::new(11, Win7Rect::new(100, 346, 600, 300)));
        let h_pair = dwm_h
            .begin_divider_drag(350, 343)
            .expect("6px horizontal gap must auto-detect split pair");
        assert_eq!(h_pair.axis, Win7SplitAxis::Horizontal);
        assert!(dwm_h.update_divider_drag(350, 420));
        let top_r = dwm_h.window(10).unwrap().rect;
        let bot_r = dwm_h.window(11).unwrap().rect;
        assert_eq!(bot_r.y - top_r.bottom(), 6);
        assert_eq!(bot_r.bottom(), 646);

        // Windows separated by > 8px (e.g. 16px) are NOT detected as a split pair.
        let mut dwm_far = DwmWin7Compositor::new(desktop_1280x760());
        dwm_far.add_window(Win7Window::new(1, Win7Rect::new(0, 0, 500, 500)));
        dwm_far.add_window(Win7Window::new(2, Win7Rect::new(516, 0, 500, 500)));
        assert!(dwm_far.detect_split_pair_at_border(508, 250).is_none());
    }

    #[test]
    fn aero_glass_frame_metrics_caption_buttons_and_specular_streaks() {
        let dwm = DwmWin7Compositor::new(desktop_1280x760());
        let m = dwm.glass_metrics();
        assert_eq!(m.corner_radius_top, 8);
        assert_eq!(m.corner_radius_bottom, 0);
        assert_eq!(m.btn_min_w, 29);
        assert_eq!(m.btn_max_w, 27);
        assert_eq!(m.btn_close_w, 47);
        assert_eq!(m.btn_h, 20);
        assert_eq!(m.blur_radius, 12);

        let win_r = Win7Rect::new(100, 50, 640, 400);
        let (min_r, max_r, close_r) = m.caption_button_rects(win_r);
        assert_eq!((min_r.w, min_r.h), (29, 20));
        assert_eq!((max_r.w, max_r.h), (27, 20));
        assert_eq!((close_r.w, close_r.h), (47, 20));
        assert_eq!(min_r.right(), max_r.x);
        assert_eq!(max_r.right(), close_r.x);

        assert_eq!(
            m.hit_test_caption_button(win_r, min_r.x + 10, min_r.y + 10),
            Some(Win7CaptionButton::Minimize)
        );
        assert_eq!(
            m.hit_test_caption_button(win_r, max_r.x + 10, max_r.y + 10),
            Some(Win7CaptionButton::MaximizeRestore)
        );
        assert_eq!(
            m.hit_test_caption_button(win_r, close_r.x + 10, close_r.y + 10),
            Some(Win7CaptionButton::Close)
        );

        // 8px top-rounded corner cuts off pixel (0, 0), keeps interior opaque, and renders
        // diagonal specular reflection streaks across the glass titlebar.
        let titlebar = dwm.render_glass_titlebar_rgba32(320, [40, 60, 90]);
        assert_eq!(titlebar[3], 0, "top-left rounded corner pixel must be transparent");
        let mid_idx = (14 * 320 + 160) * 4;
        assert_eq!(titlebar[mid_idx + 3], 255);
        // Verify specular streak creates brightness variation across the uniform backdrop.
        let mut min_luma = 255u8;
        let mut max_luma = 0u8;
        for x in 12..308 {
            let idx = (12 * 320 + x) * 4;
            min_luma = min_luma.min(titlebar[idx]);
            max_luma = max_luma.max(titlebar[idx]);
        }
        assert!(
            max_luma > min_luma + 20,
            "Aero Glass diagonal specular streak should modulate titlebar brightness ({min_luma}..{max_luma})"
        );
    }
}
