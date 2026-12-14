//! Core `dwm.exe` / `udwm.dll` / `dwmapi.dll` window compositor, z-band tree,
//! occlusion culling, window attributes, glass/backdrop effects, and live
//! thumbnail composition.
//!
//! PORT-REF: udwm.dll:CDesktopManager
//! PORT-REF: udwm.dll:CWindowList
//! PORT-REF: udwm.dll:CTopLevelWindow
//! PORT-REF: dwmapi.dll:DwmSetWindowAttribute
//! PORT-REF: dwmapi.dll:DwmRegisterThumbnail

use std::collections::HashMap;

use super::anim::Rect;

/// Opaque window handle matching Win32 `HWND`.
pub type Hwnd = u64;

/// Opaque live thumbnail handle matching Win32 `HTHUMBNAIL`.
pub type HThumbnail = u64;

/// Win32 `COLORREF` (`0x00BBGGRR`) plus DWM sentinel values.
pub type ColorRef = u32;

/// Win32 `HRESULT` return code.
pub type HResult = u32;

pub const S_OK: HResult = 0x0000_0000;
pub const E_HANDLE: HResult = 0x8007_0006;
pub const E_INVALIDARG: HResult = 0x8007_0057;
pub const DWM_E_COMPOSITIONDISABLED: HResult = 0x8026_3001;

/// DWM color sentinel: let the system choose the color.
pub const DWMWA_COLOR_DEFAULT: ColorRef = 0xFFFF_FFFF;
/// DWM color sentinel: suppress drawing the border or caption color.
pub const DWMWA_COLOR_NONE: ColorRef = 0xFFFF_FFFE;

// `DWMWINDOWATTRIBUTE` numeric identifiers from `dwmapi.h`.
pub const DWMWA_NCRENDERING_ENABLED: u32 = 1;
pub const DWMWA_NCRENDERING_POLICY: u32 = 2;
pub const DWMWA_TRANSITIONS_FORCEDISABLED: u32 = 3;
pub const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
pub const DWMWA_CLOAK: u32 = 13;
pub const DWMWA_CLOAKED: u32 = 14;
pub const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
pub const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
pub const DWMWA_BORDER_COLOR: u32 = 34;
pub const DWMWA_CAPTION_COLOR: u32 = 35;
pub const DWMWA_TEXT_COLOR: u32 = 36;
pub const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;

// `DWM_CLOAKED_*` bitmask flags returned by `DWMWA_CLOAKED`.
pub const DWM_CLOAKED_APP: u32 = 0x0000_0001;
pub const DWM_CLOAKED_SHELL: u32 = 0x0000_0002;
pub const DWM_CLOAKED_INHERITED: u32 = 0x0000_0004;

// `DWM_BB_*` flags for `DwmEnableBlurBehindWindow`.
pub const DWM_BB_ENABLE: u32 = 0x0000_0001;
pub const DWM_BB_BLURREGION: u32 = 0x0000_0002;
pub const DWM_BB_TRANSITIONONMAXIMIZED: u32 = 0x0000_0004;

// `DWM_TNP_*` flags for `DwmUpdateThumbnailProperties`.
pub const DWM_TNP_RECTDESTINATION: u32 = 0x0000_0001;
pub const DWM_TNP_RECTSOURCE: u32 = 0x0000_0002;
pub const DWM_TNP_OPACITY: u32 = 0x0000_0004;
pub const DWM_TNP_VISIBLE: u32 = 0x0000_0008;
pub const DWM_TNP_SOURCECLIENTAREAONLY: u32 = 0x0000_0010;

/// Z-order band in `CWindowList`. Higher numeric values always composite above lower ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum ZBand {
    /// Wallpaper, desktop icons, and Progman/WorkerW surfaces.
    Desktop = 0,
    /// Standard top-level application windows.
    Normal = 1,
    /// `HWND_TOPMOST` windows (always-on-top overlays, tooltips, taskbar).
    Topmost = 2,
}

/// `DWMNCRENDERINGPOLICY` for `DWMWA_NCRENDERING_POLICY` (2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u32)]
pub enum DwmNcRenderingPolicy {
    #[default]
    UseWindowStyle = 0,
    Disabled = 1,
    Enabled = 2,
}

impl DwmNcRenderingPolicy {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::UseWindowStyle),
            1 => Some(Self::Disabled),
            2 => Some(Self::Enabled),
            _ => None,
        }
    }
}

/// `DWM_WINDOW_CORNER_PREFERENCE` for `DWMWA_WINDOW_CORNER_PREFERENCE` (33).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u32)]
pub enum DwmWindowCornerPreference {
    #[default]
    Default = 0,
    DoNotRound = 1,
    Round = 2,
    RoundSmall = 3,
}

impl DwmWindowCornerPreference {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Default),
            1 => Some(Self::DoNotRound),
            2 => Some(Self::Round),
            3 => Some(Self::RoundSmall),
            _ => None,
        }
    }

    /// Resolves the corner radius in logical pixels for a given OS default radius.
    pub const fn radius_px(self, default_radius_px: u32) -> u32 {
        match self {
            Self::Default => default_radius_px,
            Self::DoNotRound => 0,
            Self::Round => 8,
            Self::RoundSmall => 4,
        }
    }
}

/// `DWM_SYSTEMBACKDROP_TYPE` for `DWMWA_SYSTEMBACKDROP_TYPE` (38).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u32)]
pub enum DwmSystemBackdropType {
    #[default]
    Auto = 0,
    None = 1,
    /// Windows 11 Mica material for primary app windows.
    MainWindow = 2,
    /// Windows 11 Acrylic material for transient popups and flyouts.
    TransientWindow = 3,
    /// Windows 11 Mica Alt material for tabbed title bars.
    TabbedWindow = 4,
}

impl DwmSystemBackdropType {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Auto),
            1 => Some(Self::None),
            2 => Some(Self::MainWindow),
            3 => Some(Self::TransientWindow),
            4 => Some(Self::TabbedWindow),
            _ => None,
        }
    }

    /// Returns `true` when this backdrop samples behind the window and is not fully opaque.
    pub const fn is_translucent(self) -> bool {
        matches!(
            self,
            Self::MainWindow | Self::TransientWindow | Self::TabbedWindow
        )
    }
}

/// Typed value passed to `DwmSetWindowAttribute` or returned by `DwmGetWindowAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmAttributeValue {
    Bool(bool),
    U32(u32),
    Rect(Rect),
    NcRenderingPolicy(DwmNcRenderingPolicy),
    CornerPreference(DwmWindowCornerPreference),
    Color(ColorRef),
    SystemBackdrop(DwmSystemBackdropType),
}

/// Win32 `MARGINS` struct for `DwmExtendFrameIntoClientArea`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Margins {
    pub cx_left_width: i32,
    pub cx_right_width: i32,
    pub cy_top_height: i32,
    pub cy_bottom_height: i32,
}

impl Margins {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            cx_left_width: left,
            cx_right_width: right,
            cy_top_height: top,
            cy_bottom_height: bottom,
        }
    }

    /// Sheet-of-glass margins (`-1` on all four sides) extending DWM frame across the full client area.
    pub const fn sheet_of_glass() -> Self {
        Self::new(-1, -1, -1, -1)
    }

    /// Returns `true` if any margin is negative, which Windows treats as a full sheet-of-glass frame.
    pub const fn is_sheet_of_glass(self) -> bool {
        self.cx_left_width < 0
            || self.cx_right_width < 0
            || self.cy_top_height < 0
            || self.cy_bottom_height < 0
    }

    /// Returns `true` if any non-zero frame extension is active.
    pub const fn has_extension(self) -> bool {
        self.is_sheet_of_glass()
            || self.cx_left_width > 0
            || self.cx_right_width > 0
            || self.cy_top_height > 0
            || self.cy_bottom_height > 0
    }
}

/// Win32 `DWM_BLURBEHIND` struct for `DwmEnableBlurBehindWindow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DwmBlurBehind {
    pub flags: u32,
    pub enable: bool,
    pub blur_region: Option<Rect>,
    pub transition_on_maximized: bool,
}

/// Win32 `DWM_THUMBNAIL_PROPERTIES` struct for `DwmUpdateThumbnailProperties`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmThumbnailProperties {
    pub flags: u32,
    pub rc_destination: Rect,
    pub rc_source: Rect,
    pub opacity: u8,
    pub visible: bool,
    pub source_client_area_only: bool,
}

impl Default for DwmThumbnailProperties {
    fn default() -> Self {
        Self {
            flags: 0,
            rc_destination: Rect::default(),
            rc_source: Rect::default(),
            opacity: 255,
            visible: true,
            source_client_area_only: false,
        }
    }
}

/// Registered live thumbnail entry linking a source window to a destination window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmThumbnail {
    pub id: HThumbnail,
    pub dest_hwnd: Hwnd,
    pub src_hwnd: Hwnd,
    pub props: DwmThumbnailProperties,
}

/// Resolved composition draw command for a live thumbnail (taskbar preview or Aero Peek).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ThumbnailDrawCommand {
    pub id: HThumbnail,
    pub src_hwnd: Hwnd,
    pub dest_hwnd: Hwnd,
    pub src_rect: Rect,
    pub dest_rect: Rect,
    pub scale_x: f32,
    pub scale_y: f32,
    pub opacity: u8,
    pub visible: bool,
}

/// Per-window DWM attribute block managed by `DwmSetWindowAttribute` / `DwmGetWindowAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowDwmAttributes {
    pub nc_rendering_policy: DwmNcRenderingPolicy,
    pub transitions_force_disabled: bool,
    pub cloak_app: bool,
    pub cloak_shell: bool,
    pub use_immersive_dark_mode: bool,
    pub corner_preference: DwmWindowCornerPreference,
    pub border_color: ColorRef,
    pub caption_color: ColorRef,
    pub text_color: ColorRef,
    pub system_backdrop: DwmSystemBackdropType,
}

impl Default for WindowDwmAttributes {
    fn default() -> Self {
        Self {
            nc_rendering_policy: DwmNcRenderingPolicy::UseWindowStyle,
            transitions_force_disabled: false,
            cloak_app: false,
            cloak_shell: false,
            use_immersive_dark_mode: false,
            corner_preference: DwmWindowCornerPreference::Default,
            border_color: DWMWA_COLOR_DEFAULT,
            caption_color: DWMWA_COLOR_DEFAULT,
            text_color: DWMWA_COLOR_DEFAULT,
            system_backdrop: DwmSystemBackdropType::Auto,
        }
    }
}

/// Mirrors `udwm.dll!CWindowData`: logical window state consumed by the compositor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CWindowData {
    pub hwnd: Hwnd,
    pub bounds: Rect,
    pub client_rect: Rect,
    /// Invisible resize border insets subtracted when reporting `DWMWA_EXTENDED_FRAME_BOUNDS`.
    pub frame_insets: Margins,
    pub band: ZBand,
    pub parent: Option<Hwnd>,
    pub owner: Option<Hwnd>,
    pub visible: bool,
    pub minimized: bool,
    pub has_nc_frame: bool,
    pub opaque: bool,
    pub alpha: u8,
    pub extended_margins: Margins,
    pub blur_behind: DwmBlurBehind,
    pub attributes: WindowDwmAttributes,
}

impl CWindowData {
    pub fn new(hwnd: Hwnd, bounds: Rect, band: ZBand) -> Self {
        Self {
            hwnd,
            bounds,
            client_rect: bounds,
            frame_insets: Margins::default(),
            band,
            parent: None,
            owner: None,
            visible: true,
            minimized: false,
            has_nc_frame: true,
            opaque: true,
            alpha: 255,
            extended_margins: Margins::default(),
            blur_behind: DwmBlurBehind::default(),
            attributes: WindowDwmAttributes::default(),
        }
    }

    /// Computes `DWMWA_EXTENDED_FRAME_BOUNDS` by trimming invisible resize borders from `bounds`.
    pub fn extended_frame_bounds(&self) -> Rect {
        let left = self.frame_insets.cx_left_width.max(0);
        let right = self.frame_insets.cx_right_width.max(0);
        let top = self.frame_insets.cy_top_height.max(0);
        let bottom = self.frame_insets.cy_bottom_height.max(0);
        let w = self.bounds.w.saturating_sub(left.saturating_add(right)).max(0);
        let h = self.bounds.h.saturating_sub(top.saturating_add(bottom)).max(0);
        Rect::new(
            self.bounds.x.saturating_add(left),
            self.bounds.y.saturating_add(top),
            w,
            h,
        )
    }

    /// Returns `true` when this window is eligible to occlude lower windows.
    pub fn is_opaque_occluder(&self, effective_cloaked: u32) -> bool {
        if !self.visible || self.minimized || effective_cloaked != 0 || self.bounds.is_empty() {
            return false;
        }
        if !self.opaque || self.alpha < 255 {
            return false;
        }
        if self.blur_behind.enable || self.extended_margins.is_sheet_of_glass() {
            return false;
        }
        if self.attributes.system_backdrop.is_translucent() {
            return false;
        }
        true
    }
}

/// Mirrors `udwm.dll!CTopLevelWindow`: composition tree node wrapping `CWindowData`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CTopLevelWindow {
    pub data: CWindowData,
    /// Non-overlapping visible rectangles after occlusion culling against higher windows.
    pub visible_region: Vec<Rect>,
    /// True when the window's visual representation must be recomposed on the next frame.
    pub needs_recompose: bool,
}

impl CTopLevelWindow {
    pub fn new(data: CWindowData) -> Self {
        Self {
            data,
            visible_region: Vec::new(),
            needs_recompose: true,
        }
    }

    /// Returns `true` when occlusion culling left zero visible pixels for this window.
    pub fn is_fully_occluded(&self) -> bool {
        self.visible_region.is_empty()
    }
}

/// Computes the axis-aligned intersection of two rectangles, returning `None` if empty.
pub fn rect_intersect(a: Rect, b: Rect) -> Option<Rect> {
    if a.is_empty() || b.is_empty() {
        return None;
    }
    let x1 = a.x.max(b.x);
    let y1 = a.y.max(b.y);
    let x2 = a.right().min(b.right());
    let y2 = a.bottom().min(b.bottom());
    if x2 > x1 && y2 > y1 {
        Some(Rect::new(x1, y1, x2 - x1, y2 - y1))
    } else {
        None
    }
}

/// Computes `base \ cut` as up to 4 non-overlapping axis-aligned rectangles.
pub fn rect_subtract(base: Rect, cut: Rect) -> Vec<Rect> {
    if base.is_empty() {
        return Vec::new();
    }
    let Some(inter) = rect_intersect(base, cut) else {
        return vec![base];
    };
    let mut out = Vec::with_capacity(4);
    // Top strip above the cut.
    if inter.y > base.y {
        out.push(Rect::new(base.x, base.y, base.w, inter.y - base.y));
    }
    // Bottom strip below the cut.
    if inter.bottom() < base.bottom() {
        out.push(Rect::new(
            base.x,
            inter.bottom(),
            base.w,
            base.bottom() - inter.bottom(),
        ));
    }
    // Left strip alongside the cut.
    if inter.x > base.x {
        out.push(Rect::new(base.x, inter.y, inter.x - base.x, inter.h));
    }
    // Right strip alongside the cut.
    if inter.right() < base.right() {
        out.push(Rect::new(
            inter.right(),
            inter.y,
            base.right() - inter.right(),
            inter.h,
        ));
    }
    out
}

/// Subtracts `cut` from every rectangle in `region`.
pub fn region_subtract(region: &[Rect], cut: Rect) -> Vec<Rect> {
    if cut.is_empty() {
        return region.to_vec();
    }
    let mut out = Vec::with_capacity(region.len());
    for &r in region {
        out.extend(rect_subtract(r, cut));
    }
    out
}

/// Returns the opaque rectangular cover of a window with rounded corners of radius `r`.
///
/// When `radius == 0`, the entire rectangle occludes. When `radius > 0`, the 4 corner
/// squares of size `r x r` are excluded, yielding a center vertical strip and two side
/// strips whose union covers the exact non-corner interior without over-occluding.
pub fn opaque_occluder_rects(bounds: Rect, corner_radius_px: u32) -> Vec<Rect> {
    if bounds.is_empty() {
        return Vec::new();
    }
    let r = (corner_radius_px as i32)
        .min(bounds.w / 2)
        .min(bounds.h / 2)
        .max(0);
    if r == 0 {
        return vec![bounds];
    }
    let mut out = Vec::with_capacity(3);
    // Middle horizontal band spanning full width between the top and bottom corner rows.
    let mid_h = bounds.h - 2 * r;
    if mid_h > 0 {
        out.push(Rect::new(bounds.x, bounds.y + r, bounds.w, mid_h));
    }
    // Top and bottom center strips between the left and right corner columns.
    let mid_w = bounds.w - 2 * r;
    if mid_w > 0 {
        out.push(Rect::new(bounds.x + r, bounds.y, mid_w, r));
        out.push(Rect::new(bounds.x + r, bounds.bottom() - r, mid_w, r));
    }
    out
}

/// Tracks invalidated screen regions between DWM composition frames.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DirtyRegion {
    rects: Vec<Rect>,
}

impl DirtyRegion {
    pub fn new() -> Self {
        Self { rects: Vec::new() }
    }

    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }

    pub fn rects(&self) -> &[Rect] {
        &self.rects
    }

    /// Adds a rectangle clipped to `desktop_bounds`, skipping rectangles already covered.
    pub fn add(&mut self, rect: Rect, desktop_bounds: Rect) {
        let Some(clipped) = rect_intersect(rect, desktop_bounds) else {
            return;
        };
        if self.rects.iter().any(|&existing| rect_contains_rect(existing, clipped)) {
            return;
        }
        self.rects.retain(|&existing| !rect_contains_rect(clipped, existing));
        self.rects.push(clipped);
    }

    /// Drains and returns all accumulated dirty rectangles for the frame.
    pub fn take(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.rects)
    }

    pub fn clear(&mut self) {
        self.rects.clear();
    }
}

fn rect_contains_rect(outer: Rect, inner: Rect) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.right() <= outer.right()
        && inner.bottom() <= outer.bottom()
}

/// Mirrors `udwm.dll!CWindowList`: z-ordered list of `CTopLevelWindow` nodes partitioned
/// into `Desktop < Normal < Topmost` bands with owner-above-owned invariants.
#[derive(Debug, Clone, Default)]
pub struct CWindowList {
    /// Stored back-to-front (index 0 is bottom-most, last index is top-most).
    windows: Vec<CTopLevelWindow>,
}

impl CWindowList {
    pub fn new() -> Self {
        Self {
            windows: Vec::new(),
        }
    }

    pub fn len(&self) -> usize {
        self.windows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.windows.is_empty()
    }

    /// Inserts a window at the top of its band, preserving `Desktop < Normal < Topmost`
    /// and keeping owned windows above their owner.
    pub fn add_window(&mut self, data: CWindowData) {
        self.windows.retain(|w| w.data.hwnd != data.hwnd);
        let band = data.band;
        let insert_at = self
            .windows
            .iter()
            .position(|w| w.data.band > band)
            .unwrap_or(self.windows.len());
        self.windows.insert(insert_at, CTopLevelWindow::new(data));
        self.enforce_z_invariants();
    }

    /// Removes a window by `hwnd`, returning its node if present.
    pub fn remove_window(&mut self, hwnd: Hwnd) -> Option<CTopLevelWindow> {
        let idx = self.windows.iter().position(|w| w.data.hwnd == hwnd)?;
        Some(self.windows.remove(idx))
    }

    pub fn get(&self, hwnd: Hwnd) -> Option<&CTopLevelWindow> {
        self.windows.iter().find(|w| w.data.hwnd == hwnd)
    }

    pub fn get_mut(&mut self, hwnd: Hwnd) -> Option<&mut CTopLevelWindow> {
        self.windows.iter_mut().find(|w| w.data.hwnd == hwnd)
    }

    /// Changes a window's z-band (for example promoting to `ZBand::Topmost` or demoting to `Normal`).
    pub fn set_band(&mut self, hwnd: Hwnd, band: ZBand) -> bool {
        let Some(idx) = self.windows.iter().position(|w| w.data.hwnd == hwnd) else {
            return false;
        };
        let mut node = self.windows.remove(idx);
        node.data.band = band;
        node.needs_recompose = true;
        let insert_at = self
            .windows
            .iter()
            .position(|w| w.data.band > band)
            .unwrap_or(self.windows.len());
        self.windows.insert(insert_at, node);
        self.enforce_z_invariants();
        true
    }

    /// Moves `hwnd` to the front of its own band (never crossing above a higher band).
    pub fn bring_to_front(&mut self, hwnd: Hwnd) -> bool {
        let Some(idx) = self.windows.iter().position(|w| w.data.hwnd == hwnd) else {
            return false;
        };
        let node = self.windows.remove(idx);
        let band = node.data.band;
        let insert_at = self
            .windows
            .iter()
            .position(|w| w.data.band > band)
            .unwrap_or(self.windows.len());
        self.windows.insert(insert_at, node);
        self.enforce_z_invariants();
        true
    }

    /// Moves `hwnd` to the back of its own band (never crossing below a lower band).
    pub fn send_to_back(&mut self, hwnd: Hwnd) -> bool {
        let Some(idx) = self.windows.iter().position(|w| w.data.hwnd == hwnd) else {
            return false;
        };
        let node = self.windows.remove(idx);
        let band = node.data.band;
        let insert_at = self
            .windows
            .iter()
            .position(|w| w.data.band >= band)
            .unwrap_or(self.windows.len());
        self.windows.insert(insert_at, node);
        self.enforce_z_invariants();
        true
    }

    /// Returns windows in paint order (back-to-front: Desktop -> Normal -> Topmost).
    pub fn iter_back_to_front(&self) -> impl Iterator<Item = &CTopLevelWindow> {
        self.windows.iter()
    }

    /// Returns windows in occlusion and hit-test order (front-to-back: Topmost -> Normal -> Desktop).
    pub fn iter_front_to_back(&self) -> impl Iterator<Item = &CTopLevelWindow> {
        self.windows.iter().rev()
    }

    /// Returns the z-ordered `HWND` list from back (index 0) to front (last index).
    pub fn z_order_back_to_front(&self) -> Vec<Hwnd> {
        self.windows.iter().map(|w| w.data.hwnd).collect()
    }

    /// Computes the effective `DWMWA_CLOAKED` bitmask for `hwnd`, walking parent/owner
    /// chains to set `DWM_CLOAKED_INHERITED` when an ancestor is cloaked.
    pub fn effective_cloaked_flags(&self, hwnd: Hwnd) -> u32 {
        let Some(node) = self.get(hwnd) else {
            return 0;
        };
        let mut flags = 0u32;
        if node.data.attributes.cloak_app {
            flags |= DWM_CLOAKED_APP;
        }
        if node.data.attributes.cloak_shell {
            flags |= DWM_CLOAKED_SHELL;
        }
        // Walk up parent/owner chain (bounded to avoid cycles).
        let mut cursor = node.data.parent.or(node.data.owner);
        let mut hops = 0usize;
        while let Some(ancestor_hwnd) = cursor {
            if hops >= self.windows.len() {
                break;
            }
            hops += 1;
            let Some(ancestor) = self.get(ancestor_hwnd) else {
                break;
            };
            if ancestor.data.attributes.cloak_app || ancestor.data.attributes.cloak_shell {
                flags |= DWM_CLOAKED_INHERITED;
                break;
            }
            cursor = ancestor.data.parent.or(ancestor.data.owner);
        }
        flags
    }

    /// Enforces band ordering (`Desktop < Normal < Topmost`) and ensures any owned window
    /// in the same band sits above its owner.
    fn enforce_z_invariants(&mut self) {
        // Stable partition by band preserves relative order within each band.
        self.windows.sort_by_key(|w| w.data.band);

        // Iteratively lift owned windows above their owner within the same band.
        let max_passes = self.windows.len().saturating_add(1);
        for _ in 0..max_passes {
            let mut moved = false;
            for i in 0..self.windows.len() {
                let Some(owner_hwnd) = self.windows[i].data.owner else {
                    continue;
                };
                let owned_band = self.windows[i].data.band;
                if let Some(owner_idx) = self.windows.iter().position(|w| w.data.hwnd == owner_hwnd)
                {
                    if self.windows[owner_idx].data.band == owned_band && i < owner_idx {
                        let owned = self.windows.remove(i);
                        // Owner shifted left by 1 after removal; insert immediately above it.
                        self.windows.insert(owner_idx, owned);
                        moved = true;
                        break;
                    }
                }
            }
            if !moved {
                break;
            }
        }
    }
}

/// Mirrors `udwm.dll!CDesktopManager`: owns the window list, dirty regions,
/// occlusion culling, colorization, Aero Peek state, and live thumbnails.
#[derive(Debug, Clone)]
pub struct CDesktopManager {
    pub desktop_bounds: Rect,
    pub composition_enabled: bool,
    /// Default corner radius used when `DWMWA_WINDOW_CORNER_PREFERENCE == Default`.
    pub default_corner_radius_px: u32,
    pub colorization_argb: u32,
    pub colorization_opaque_blend: bool,
    pub aero_peek_target: Option<Hwnd>,
    pub window_list: CWindowList,
    pub dirty_region: DirtyRegion,
    thumbnails: HashMap<HThumbnail, DwmThumbnail>,
    next_thumbnail_id: HThumbnail,
}

impl CDesktopManager {
    pub fn new(desktop_bounds: Rect) -> Self {
        Self {
            desktop_bounds,
            composition_enabled: true,
            default_corner_radius_px: 8,
            colorization_argb: 0xC400_78D4,
            colorization_opaque_blend: false,
            aero_peek_target: None,
            window_list: CWindowList::new(),
            dirty_region: DirtyRegion::new(),
            thumbnails: HashMap::new(),
            next_thumbnail_id: 1,
        }
    }

    /// Registers a new window in the compositor tree and marks its bounds dirty.
    pub fn add_window(&mut self, data: CWindowData) {
        let bounds = data.bounds;
        self.window_list.add_window(data);
        self.dirty_region.add(bounds, self.desktop_bounds);
    }

    /// Removes a window, marks its old area dirty, and cleans up any linked thumbnails.
    pub fn remove_window(&mut self, hwnd: Hwnd) -> Option<CTopLevelWindow> {
        let removed = self.window_list.remove_window(hwnd)?;
        self.dirty_region.add(removed.data.bounds, self.desktop_bounds);
        if self.aero_peek_target == Some(hwnd) {
            self.aero_peek_target = None;
        }
        let stale: Vec<HThumbnail> = self
            .thumbnails
            .iter()
            .filter(|(_, t)| t.src_hwnd == hwnd || t.dest_hwnd == hwnd)
            .map(|(&id, _)| id)
            .collect();
        for id in stale {
            self.thumbnails.remove(&id);
        }
        Some(removed)
    }

    /// Updates window bounds and marks both old and new rectangles dirty.
    pub fn set_window_bounds(&mut self, hwnd: Hwnd, new_bounds: Rect) -> Result<(), HResult> {
        let old_bounds = {
            let win = self.window_list.get_mut(hwnd).ok_or(E_HANDLE)?;
            let old = win.data.bounds;
            win.data.bounds = new_bounds;
            win.needs_recompose = true;
            old
        };
        self.dirty_region.add(old_bounds, self.desktop_bounds);
        self.dirty_region.add(new_bounds, self.desktop_bounds);
        Ok(())
    }

    /// Promotes or demotes a window's z-band (`Desktop` / `Normal` / `Topmost`).
    pub fn set_window_band(&mut self, hwnd: Hwnd, band: ZBand) -> Result<(), HResult> {
        let bounds = self.window_list.get(hwnd).ok_or(E_HANDLE)?.data.bounds;
        self.window_list.set_band(hwnd, band);
        self.dirty_region.add(bounds, self.desktop_bounds);
        Ok(())
    }

    /// Brings a window to the top of its z-band and marks its bounds dirty.
    pub fn bring_to_front(&mut self, hwnd: Hwnd) -> Result<(), HResult> {
        let bounds = self.window_list.get(hwnd).ok_or(E_HANDLE)?.data.bounds;
        self.window_list.bring_to_front(hwnd);
        self.dirty_region.add(bounds, self.desktop_bounds);
        Ok(())
    }

    /// Computes exact visible (unoccluded) regions for every window in the composition tree.
    ///
    /// Walks front-to-back (`Topmost -> Normal -> Desktop`), clipping each window to
    /// `desktop_bounds` and subtracting every opaque upper window's cover so hidden
    /// pixels are skipped during rendering.
    pub fn compute_visible_regions(&mut self) {
        let desktop = self.desktop_bounds;
        let default_radius = self.default_corner_radius_px;
        let peek_target = self.aero_peek_target;

        // Precompute effective cloaked flags before mutably updating visible_region.
        let cloaked_map: HashMap<Hwnd, u32> = self
            .window_list
            .windows
            .iter()
            .map(|w| (w.data.hwnd, self.window_list.effective_cloaked_flags(w.data.hwnd)))
            .collect();

        let mut occluders: Vec<Rect> = Vec::new();

        for win in self.window_list.windows.iter_mut().rev() {
            let cloaked = cloaked_map.get(&win.data.hwnd).copied().unwrap_or(0);
            let peek_hidden = match peek_target {
                Some(target) => win.data.band == ZBand::Normal && win.data.hwnd != target,
                None => false,
            };

            if !win.data.visible || win.data.minimized || cloaked != 0 || peek_hidden {
                win.visible_region.clear();
                continue;
            }

            let Some(clipped) = rect_intersect(win.data.bounds, desktop) else {
                win.visible_region.clear();
                continue;
            };

            let mut visible = vec![clipped];
            for &occ in &occluders {
                if visible.is_empty() {
                    break;
                }
                visible = region_subtract(&visible, occ);
            }
            win.visible_region = visible;

            if win.data.is_opaque_occluder(cloaked) {
                let radius = win
                    .data
                    .attributes
                    .corner_preference
                    .radius_px(default_radius);
                occluders.extend(opaque_occluder_rects(clipped, radius));
            }
        }
    }

    /// Returns the visible region slice computed for `hwnd`.
    pub fn visible_region(&self, hwnd: Hwnd) -> Option<&[Rect]> {
        self.window_list
            .get(hwnd)
            .map(|w| w.visible_region.as_slice())
    }

    /// Marks the entire desktop dirty when toggling Aero Peek on a target window.
    pub fn set_aero_peek(&mut self, target: Option<Hwnd>) {
        if self.aero_peek_target != target {
            self.aero_peek_target = target;
            self.dirty_region
                .add(self.desktop_bounds, self.desktop_bounds);
        }
    }

    /// `dwmapi.dll!DwmSetWindowAttribute`
    pub fn dwm_set_window_attribute(
        &mut self,
        hwnd: Hwnd,
        attribute: u32,
        value: DwmAttributeValue,
    ) -> HResult {
        if !self.composition_enabled && attribute != DWMWA_NCRENDERING_POLICY {
            return DWM_E_COMPOSITIONDISABLED;
        }
        let Some(win) = self.window_list.get_mut(hwnd) else {
            return E_HANDLE;
        };
        let bounds = win.data.bounds;

        match attribute {
            // Read-only attributes reject writes with E_INVALIDARG just like Windows.
            DWMWA_NCRENDERING_ENABLED | DWMWA_EXTENDED_FRAME_BOUNDS | DWMWA_CLOAKED => {
                return E_INVALIDARG;
            }
            DWMWA_NCRENDERING_POLICY => match value {
                DwmAttributeValue::NcRenderingPolicy(p) => {
                    win.data.attributes.nc_rendering_policy = p;
                }
                DwmAttributeValue::U32(raw) => match DwmNcRenderingPolicy::from_u32(raw) {
                    Some(p) => win.data.attributes.nc_rendering_policy = p,
                    None => return E_INVALIDARG,
                },
                _ => return E_INVALIDARG,
            },
            DWMWA_TRANSITIONS_FORCEDISABLED => match value {
                DwmAttributeValue::Bool(b) => win.data.attributes.transitions_force_disabled = b,
                DwmAttributeValue::U32(raw) => {
                    win.data.attributes.transitions_force_disabled = raw != 0;
                }
                _ => return E_INVALIDARG,
            },
            DWMWA_CLOAK => match value {
                DwmAttributeValue::Bool(b) => win.data.attributes.cloak_app = b,
                DwmAttributeValue::U32(raw) => win.data.attributes.cloak_app = raw != 0,
                _ => return E_INVALIDARG,
            },
            DWMWA_USE_IMMERSIVE_DARK_MODE => match value {
                DwmAttributeValue::Bool(b) => win.data.attributes.use_immersive_dark_mode = b,
                DwmAttributeValue::U32(raw) => {
                    win.data.attributes.use_immersive_dark_mode = raw != 0;
                }
                _ => return E_INVALIDARG,
            },
            DWMWA_WINDOW_CORNER_PREFERENCE => match value {
                DwmAttributeValue::CornerPreference(p) => {
                    win.data.attributes.corner_preference = p;
                }
                DwmAttributeValue::U32(raw) => match DwmWindowCornerPreference::from_u32(raw) {
                    Some(p) => win.data.attributes.corner_preference = p,
                    None => return E_INVALIDARG,
                },
                _ => return E_INVALIDARG,
            },
            DWMWA_BORDER_COLOR => match value {
                DwmAttributeValue::Color(c) | DwmAttributeValue::U32(c) => {
                    win.data.attributes.border_color = c;
                }
                _ => return E_INVALIDARG,
            },
            DWMWA_CAPTION_COLOR => match value {
                DwmAttributeValue::Color(c) | DwmAttributeValue::U32(c) => {
                    win.data.attributes.caption_color = c;
                }
                _ => return E_INVALIDARG,
            },
            DWMWA_TEXT_COLOR => match value {
                DwmAttributeValue::Color(c) | DwmAttributeValue::U32(c) => {
                    win.data.attributes.text_color = c;
                }
                _ => return E_INVALIDARG,
            },
            DWMWA_SYSTEMBACKDROP_TYPE => match value {
                DwmAttributeValue::SystemBackdrop(b) => {
                    win.data.attributes.system_backdrop = b;
                }
                DwmAttributeValue::U32(raw) => match DwmSystemBackdropType::from_u32(raw) {
                    Some(b) => win.data.attributes.system_backdrop = b,
                    None => return E_INVALIDARG,
                },
                _ => return E_INVALIDARG,
            },
            _ => return E_INVALIDARG,
        }

        win.needs_recompose = true;
        self.dirty_region.add(bounds, self.desktop_bounds);
        S_OK
    }

    /// `dwmapi.dll!DwmGetWindowAttribute`
    pub fn dwm_get_window_attribute(
        &self,
        hwnd: Hwnd,
        attribute: u32,
    ) -> Result<DwmAttributeValue, HResult> {
        let win = self.window_list.get(hwnd).ok_or(E_HANDLE)?;
        let attrs = &win.data.attributes;

        match attribute {
            DWMWA_NCRENDERING_ENABLED => {
                let enabled = match attrs.nc_rendering_policy {
                    DwmNcRenderingPolicy::Disabled => false,
                    DwmNcRenderingPolicy::Enabled => self.composition_enabled,
                    DwmNcRenderingPolicy::UseWindowStyle => {
                        self.composition_enabled && win.data.has_nc_frame
                    }
                };
                Ok(DwmAttributeValue::Bool(enabled))
            }
            DWMWA_NCRENDERING_POLICY => {
                Ok(DwmAttributeValue::NcRenderingPolicy(attrs.nc_rendering_policy))
            }
            DWMWA_TRANSITIONS_FORCEDISABLED => {
                Ok(DwmAttributeValue::Bool(attrs.transitions_force_disabled))
            }
            DWMWA_EXTENDED_FRAME_BOUNDS => {
                Ok(DwmAttributeValue::Rect(win.data.extended_frame_bounds()))
            }
            DWMWA_CLOAK => Ok(DwmAttributeValue::Bool(attrs.cloak_app)),
            DWMWA_CLOAKED => Ok(DwmAttributeValue::U32(
                self.window_list.effective_cloaked_flags(hwnd),
            )),
            DWMWA_USE_IMMERSIVE_DARK_MODE => {
                Ok(DwmAttributeValue::Bool(attrs.use_immersive_dark_mode))
            }
            DWMWA_WINDOW_CORNER_PREFERENCE => {
                Ok(DwmAttributeValue::CornerPreference(attrs.corner_preference))
            }
            DWMWA_BORDER_COLOR => Ok(DwmAttributeValue::Color(attrs.border_color)),
            DWMWA_CAPTION_COLOR => Ok(DwmAttributeValue::Color(attrs.caption_color)),
            DWMWA_TEXT_COLOR => Ok(DwmAttributeValue::Color(attrs.text_color)),
            DWMWA_SYSTEMBACKDROP_TYPE => {
                Ok(DwmAttributeValue::SystemBackdrop(attrs.system_backdrop))
            }
            _ => Err(E_INVALIDARG),
        }
    }

    /// `dwmapi.dll!DwmExtendFrameIntoClientArea`
    pub fn dwm_extend_frame_into_client_area(&mut self, hwnd: Hwnd, margins: Margins) -> HResult {
        if !self.composition_enabled {
            return DWM_E_COMPOSITIONDISABLED;
        }
        let Some(win) = self.window_list.get_mut(hwnd) else {
            return E_HANDLE;
        };
        let bounds = win.data.bounds;
        win.data.extended_margins = margins;
        win.needs_recompose = true;
        self.dirty_region.add(bounds, self.desktop_bounds);
        S_OK
    }

    /// `dwmapi.dll!DwmEnableBlurBehindWindow`
    pub fn dwm_enable_blur_behind_window(
        &mut self,
        hwnd: Hwnd,
        blur_behind: DwmBlurBehind,
    ) -> HResult {
        if !self.composition_enabled {
            return DWM_E_COMPOSITIONDISABLED;
        }
        let Some(win) = self.window_list.get_mut(hwnd) else {
            return E_HANDLE;
        };
        let bounds = win.data.bounds;
        if (blur_behind.flags & DWM_BB_ENABLE) != 0 {
            win.data.blur_behind.enable = blur_behind.enable;
        }
        if (blur_behind.flags & DWM_BB_BLURREGION) != 0 {
            win.data.blur_behind.blur_region = blur_behind.blur_region;
        }
        if (blur_behind.flags & DWM_BB_TRANSITIONONMAXIMIZED) != 0 {
            win.data.blur_behind.transition_on_maximized = blur_behind.transition_on_maximized;
        }
        win.data.blur_behind.flags |= blur_behind.flags;
        win.needs_recompose = true;
        self.dirty_region.add(bounds, self.desktop_bounds);
        S_OK
    }

    /// `dwmapi.dll!DwmGetColorizationColor` -> `(argb_color, opaque_blend)`.
    pub fn dwm_get_colorization_color(&self) -> Result<(u32, bool), HResult> {
        if !self.composition_enabled {
            return Err(DWM_E_COMPOSITIONDISABLED);
        }
        Ok((self.colorization_argb, self.colorization_opaque_blend))
    }

    /// Updates system glass/accent colorization and invalidates the desktop.
    pub fn set_colorization_color(&mut self, argb: u32, opaque_blend: bool) {
        self.colorization_argb = argb;
        self.colorization_opaque_blend = opaque_blend;
        self.dirty_region
            .add(self.desktop_bounds, self.desktop_bounds);
    }

    /// `dwmapi.dll!DwmRegisterThumbnail`
    pub fn dwm_register_thumbnail(
        &mut self,
        dest_hwnd: Hwnd,
        src_hwnd: Hwnd,
    ) -> Result<HThumbnail, HResult> {
        if !self.composition_enabled {
            return Err(DWM_E_COMPOSITIONDISABLED);
        }
        if dest_hwnd == src_hwnd {
            return Err(E_INVALIDARG);
        }
        if self.window_list.get(dest_hwnd).is_none() || self.window_list.get(src_hwnd).is_none() {
            return Err(E_HANDLE);
        }
        let id = self.next_thumbnail_id;
        self.next_thumbnail_id = self.next_thumbnail_id.saturating_add(1);
        self.thumbnails.insert(
            id,
            DwmThumbnail {
                id,
                dest_hwnd,
                src_hwnd,
                props: DwmThumbnailProperties::default(),
            },
        );
        Ok(id)
    }

    /// `dwmapi.dll!DwmUpdateThumbnailProperties`
    pub fn dwm_update_thumbnail_properties(
        &mut self,
        id: HThumbnail,
        update: DwmThumbnailProperties,
    ) -> HResult {
        let Some(thumb) = self.thumbnails.get_mut(&id) else {
            return E_HANDLE;
        };
        if (update.flags & DWM_TNP_RECTDESTINATION) != 0 {
            thumb.props.rc_destination = update.rc_destination;
        }
        if (update.flags & DWM_TNP_RECTSOURCE) != 0 {
            thumb.props.rc_source = update.rc_source;
        }
        if (update.flags & DWM_TNP_OPACITY) != 0 {
            thumb.props.opacity = update.opacity;
        }
        if (update.flags & DWM_TNP_VISIBLE) != 0 {
            thumb.props.visible = update.visible;
        }
        if (update.flags & DWM_TNP_SOURCECLIENTAREAONLY) != 0 {
            thumb.props.source_client_area_only = update.source_client_area_only;
        }
        thumb.props.flags |= update.flags;
        let dest_hwnd = thumb.dest_hwnd;
        if let Some(dest) = self.window_list.get(dest_hwnd) {
            self.dirty_region.add(dest.data.bounds, self.desktop_bounds);
        }
        S_OK
    }

    /// `dwmapi.dll!DwmUnregisterThumbnail`
    pub fn dwm_unregister_thumbnail(&mut self, id: HThumbnail) -> HResult {
        let Some(thumb) = self.thumbnails.remove(&id) else {
            return E_HANDLE;
        };
        if let Some(dest) = self.window_list.get(thumb.dest_hwnd) {
            self.dirty_region.add(dest.data.bounds, self.desktop_bounds);
        }
        S_OK
    }

    /// `dwmapi.dll!DwmQueryThumbnailSourceSize` -> `(width, height)`.
    pub fn dwm_query_thumbnail_source_size(&self, id: HThumbnail) -> Result<(i32, i32), HResult> {
        let thumb = self.thumbnails.get(&id).ok_or(E_HANDLE)?;
        let src = self.window_list.get(thumb.src_hwnd).ok_or(E_HANDLE)?;
        let r = if thumb.props.source_client_area_only {
            src.data.client_rect
        } else {
            src.data.bounds
        };
        Ok((r.w.max(0), r.h.max(0)))
    }

    /// Resolves a registered thumbnail into a compositor draw command with source crop and scale.
    pub fn resolve_thumbnail_draw(&self, id: HThumbnail) -> Result<ThumbnailDrawCommand, HResult> {
        let thumb = self.thumbnails.get(&id).ok_or(E_HANDLE)?;
        let src = self.window_list.get(thumb.src_hwnd).ok_or(E_HANDLE)?;
        let full_src = if thumb.props.source_client_area_only {
            Rect::new(0, 0, src.data.client_rect.w.max(0), src.data.client_rect.h.max(0))
        } else {
            Rect::new(0, 0, src.data.bounds.w.max(0), src.data.bounds.h.max(0))
        };

        let src_rect = if (thumb.props.flags & DWM_TNP_RECTSOURCE) != 0
            && !thumb.props.rc_source.is_empty()
        {
            rect_intersect(thumb.props.rc_source, full_src).unwrap_or(Rect::default())
        } else {
            full_src
        };

        let dest_rect = thumb.props.rc_destination;
        let scale_x = if src_rect.w > 0 {
            dest_rect.w as f32 / src_rect.w as f32
        } else {
            0.0
        };
        let scale_y = if src_rect.h > 0 {
            dest_rect.h as f32 / src_rect.h as f32
        } else {
            0.0
        };

        Ok(ThumbnailDrawCommand {
            id: thumb.id,
            src_hwnd: thumb.src_hwnd,
            dest_hwnd: thumb.dest_hwnd,
            src_rect,
            dest_rect,
            scale_x,
            scale_y,
            opacity: thumb.props.opacity,
            visible: thumb.props.visible && !src_rect.is_empty() && !dest_rect.is_empty(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESKTOP: Rect = Rect::new(0, 0, 1920, 1080);

    fn area(rects: &[Rect]) -> i64 {
        rects
            .iter()
            .map(|r| (r.w.max(0) as i64) * (r.h.max(0) as i64))
            .sum()
    }

    #[test]
    fn z_band_ordering_and_owner_invariants() {
        let mut dm = CDesktopManager::new(DESKTOP);

        dm.add_window(CWindowData::new(1, Rect::new(0, 0, 1920, 1080), ZBand::Desktop));
        dm.add_window(CWindowData::new(2, Rect::new(100, 100, 600, 400), ZBand::Normal));
        dm.add_window(CWindowData::new(3, Rect::new(200, 150, 500, 300), ZBand::Topmost));
        dm.add_window(CWindowData::new(4, Rect::new(120, 120, 600, 400), ZBand::Normal));

        // Paint order is back-to-front: Desktop (1) < Normal (2, 4) < Topmost (3).
        assert_eq!(dm.window_list.z_order_back_to_front(), vec![1, 2, 4, 3]);

        // Bringing a Normal window to front stays below Topmost.
        assert_eq!(dm.bring_to_front(2), Ok(()));
        assert_eq!(dm.window_list.z_order_back_to_front(), vec![1, 4, 2, 3]);

        // Owned dialog stays above its owner even if the owner is brought to front.
        let mut dialog = CWindowData::new(5, Rect::new(180, 180, 300, 200), ZBand::Normal);
        dialog.owner = Some(4);
        dm.add_window(dialog);
        assert_eq!(dm.bring_to_front(4), Ok(()));
        let order = dm.window_list.z_order_back_to_front();
        let pos_owner = order.iter().position(|&h| h == 4).unwrap();
        let pos_dialog = order.iter().position(|&h| h == 5).unwrap();
        let pos_topmost = order.iter().position(|&h| h == 3).unwrap();
        assert!(pos_dialog > pos_owner, "owned window must stay above owner: {order:?}");
        assert!(pos_topmost > pos_dialog, "TOPMOST must stay above normal windows: {order:?}");

        // Promoting window 2 to Topmost moves it above normal windows.
        assert_eq!(dm.set_window_band(2, ZBand::Topmost), Ok(()));
        let order2 = dm.window_list.z_order_back_to_front();
        assert_eq!(order2.last().copied(), Some(2));
    }

    #[test]
    fn occlusion_culling_subtracts_opaque_upper_windows_and_respects_translucency() {
        let mut dm = CDesktopManager::new(DESKTOP);
        // Use sharp corners first for exact rectangular occlusion checks.
        dm.default_corner_radius_px = 0;

        // Bottom normal window: 400x400 at (100, 100) -> area 160,000.
        dm.add_window(CWindowData::new(10, Rect::new(100, 100, 400, 400), ZBand::Normal));
        // Upper opaque window covering center 200x200 at (200, 200) -> area 40,000.
        dm.add_window(CWindowData::new(20, Rect::new(200, 200, 200, 200), ZBand::Normal));

        dm.compute_visible_regions();
        let vis10 = dm.visible_region(10).unwrap();
        // Split into 4 non-overlapping strips totaling 160,000 - 40,000 = 120,000 px.
        assert_eq!(vis10.len(), 4);
        assert_eq!(area(vis10), 120_000);
        assert_eq!(dm.visible_region(20).unwrap(), &[Rect::new(200, 200, 200, 200)]);

        // Full cover in Topmost band completely occludes both lower windows.
        dm.add_window(CWindowData::new(30, Rect::new(50, 50, 600, 600), ZBand::Topmost));
        dm.compute_visible_regions();
        assert!(dm.window_list.get(10).unwrap().is_fully_occluded());
        assert!(dm.window_list.get(20).unwrap().is_fully_occluded());

        // Switching the Topmost window to Win11 Acrylic makes it non-occluding.
        assert_eq!(
            dm.dwm_set_window_attribute(
                30,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttributeValue::SystemBackdrop(DwmSystemBackdropType::TransientWindow),
            ),
            S_OK
        );
        dm.compute_visible_regions();
        assert_eq!(area(dm.visible_region(10).unwrap()), 120_000);
        assert_eq!(area(dm.visible_region(20).unwrap()), 40_000);

        // Cloaking window 20 stops it from occluding window 10 and hides window 20 itself.
        assert_eq!(
            dm.dwm_set_window_attribute(20, DWMWA_CLOAK, DwmAttributeValue::Bool(true)),
            S_OK
        );
        dm.compute_visible_regions();
        assert!(dm.window_list.get(20).unwrap().is_fully_occluded());
        assert_eq!(area(dm.visible_region(10).unwrap()), 160_000);

        // Uncloak window 20 and enable Round (8px) corners: 4 corners of 8x8 = 256 px stay unoccluded.
        assert_eq!(
            dm.dwm_set_window_attribute(20, DWMWA_CLOAK, DwmAttributeValue::Bool(false)),
            S_OK
        );
        assert_eq!(
            dm.dwm_set_window_attribute(
                20,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DwmAttributeValue::CornerPreference(DwmWindowCornerPreference::Round),
            ),
            S_OK
        );
        dm.compute_visible_regions();
        assert_eq!(area(dm.visible_region(10).unwrap()), 120_000 + 4 * 8 * 8);
    }

    #[test]
    fn dwm_window_attributes_full_coverage() {
        let mut dm = CDesktopManager::new(DESKTOP);
        let mut parent = CWindowData::new(100, Rect::new(50, 60, 800, 600), ZBand::Normal);
        parent.frame_insets = Margins::new(7, 7, 0, 7);
        dm.add_window(parent);

        let mut child = CWindowData::new(101, Rect::new(100, 100, 300, 200), ZBand::Normal);
        child.owner = Some(100);
        dm.add_window(child);

        // DWMWA_NCRENDERING_ENABLED (1) and DWMWA_NCRENDERING_POLICY (2).
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_NCRENDERING_ENABLED),
            Ok(DwmAttributeValue::Bool(true))
        );
        assert_eq!(
            dm.dwm_set_window_attribute(
                100,
                DWMWA_NCRENDERING_ENABLED,
                DwmAttributeValue::Bool(false)
            ),
            E_INVALIDARG
        );
        assert_eq!(
            dm.dwm_set_window_attribute(
                100,
                DWMWA_NCRENDERING_POLICY,
                DwmAttributeValue::NcRenderingPolicy(DwmNcRenderingPolicy::Disabled),
            ),
            S_OK
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_NCRENDERING_ENABLED),
            Ok(DwmAttributeValue::Bool(false))
        );
        assert_eq!(
            dm.dwm_set_window_attribute(
                100,
                DWMWA_NCRENDERING_POLICY,
                DwmAttributeValue::NcRenderingPolicy(DwmNcRenderingPolicy::Enabled),
            ),
            S_OK
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_NCRENDERING_ENABLED),
            Ok(DwmAttributeValue::Bool(true))
        );

        // DWMWA_TRANSITIONS_FORCEDISABLED (3).
        assert_eq!(
            dm.dwm_set_window_attribute(
                100,
                DWMWA_TRANSITIONS_FORCEDISABLED,
                DwmAttributeValue::Bool(true),
            ),
            S_OK
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_TRANSITIONS_FORCEDISABLED),
            Ok(DwmAttributeValue::Bool(true))
        );

        // DWMWA_EXTENDED_FRAME_BOUNDS (9) trims invisible resize border insets.
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_EXTENDED_FRAME_BOUNDS),
            Ok(DwmAttributeValue::Rect(Rect::new(57, 60, 786, 593)))
        );
        assert_eq!(
            dm.dwm_set_window_attribute(
                100,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                DwmAttributeValue::Rect(Rect::new(0, 0, 10, 10)),
            ),
            E_INVALIDARG
        );

        // DWMWA_CLOAK (13) & DWMWA_CLOAKED (14), including inheritance on owned child.
        assert_eq!(
            dm.dwm_set_window_attribute(100, DWMWA_CLOAK, DwmAttributeValue::Bool(true)),
            S_OK
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_CLOAKED),
            Ok(DwmAttributeValue::U32(DWM_CLOAKED_APP))
        );
        assert_eq!(
            dm.dwm_get_window_attribute(101, DWMWA_CLOAKED),
            Ok(DwmAttributeValue::U32(DWM_CLOAKED_INHERITED))
        );
        assert_eq!(
            dm.dwm_set_window_attribute(100, DWMWA_CLOAKED, DwmAttributeValue::U32(0)),
            E_INVALIDARG
        );

        // DWMWA_USE_IMMERSIVE_DARK_MODE (20).
        assert_eq!(
            dm.dwm_set_window_attribute(
                100,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmAttributeValue::Bool(true),
            ),
            S_OK
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_USE_IMMERSIVE_DARK_MODE),
            Ok(DwmAttributeValue::Bool(true))
        );

        // DWMWA_WINDOW_CORNER_PREFERENCE (33): Default / DoNotRound / Round (8px) / RoundSmall (4px).
        for (pref, expected_radius) in [
            (DwmWindowCornerPreference::Default, 8),
            (DwmWindowCornerPreference::DoNotRound, 0),
            (DwmWindowCornerPreference::Round, 8),
            (DwmWindowCornerPreference::RoundSmall, 4),
        ] {
            assert_eq!(
                dm.dwm_set_window_attribute(
                    100,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    DwmAttributeValue::CornerPreference(pref),
                ),
                S_OK
            );
            assert_eq!(
                dm.dwm_get_window_attribute(100, DWMWA_WINDOW_CORNER_PREFERENCE),
                Ok(DwmAttributeValue::CornerPreference(pref))
            );
            assert_eq!(pref.radius_px(8), expected_radius);
        }

        // DWMWA_BORDER_COLOR (34), DWMWA_CAPTION_COLOR (35), DWMWA_TEXT_COLOR (36).
        assert_eq!(
            dm.dwm_set_window_attribute(100, DWMWA_BORDER_COLOR, DwmAttributeValue::Color(0x00FF_8800)),
            S_OK
        );
        assert_eq!(
            dm.dwm_set_window_attribute(100, DWMWA_CAPTION_COLOR, DwmAttributeValue::Color(0x0020_2020)),
            S_OK
        );
        assert_eq!(
            dm.dwm_set_window_attribute(100, DWMWA_TEXT_COLOR, DwmAttributeValue::Color(0x00FF_FFFF)),
            S_OK
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_BORDER_COLOR),
            Ok(DwmAttributeValue::Color(0x00FF_8800))
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_CAPTION_COLOR),
            Ok(DwmAttributeValue::Color(0x0020_2020))
        );
        assert_eq!(
            dm.dwm_get_window_attribute(100, DWMWA_TEXT_COLOR),
            Ok(DwmAttributeValue::Color(0x00FF_FFFF))
        );

        // DWMWA_SYSTEMBACKDROP_TYPE (38): Auto / None / MainWindow (Mica) / TransientWindow (Acrylic) / TabbedWindow (MicaAlt).
        for backdrop in [
            DwmSystemBackdropType::Auto,
            DwmSystemBackdropType::None,
            DwmSystemBackdropType::MainWindow,
            DwmSystemBackdropType::TransientWindow,
            DwmSystemBackdropType::TabbedWindow,
        ] {
            assert_eq!(
                dm.dwm_set_window_attribute(
                    100,
                    DWMWA_SYSTEMBACKDROP_TYPE,
                    DwmAttributeValue::SystemBackdrop(backdrop),
                ),
                S_OK
            );
            assert_eq!(
                dm.dwm_get_window_attribute(100, DWMWA_SYSTEMBACKDROP_TYPE),
                Ok(DwmAttributeValue::SystemBackdrop(backdrop))
            );
        }

        // Unknown HWND returns E_HANDLE.
        assert_eq!(
            dm.dwm_get_window_attribute(9999, DWMWA_USE_IMMERSIVE_DARK_MODE),
            Err(E_HANDLE)
        );
    }

    #[test]
    fn extend_frame_blur_behind_and_colorization() {
        let mut dm = CDesktopManager::new(DESKTOP);
        dm.add_window(CWindowData::new(1, Rect::new(0, 0, 800, 600), ZBand::Normal));

        // Extend frame into client area with sheet-of-glass (-1).
        assert_eq!(
            dm.dwm_extend_frame_into_client_area(1, Margins::sheet_of_glass()),
            S_OK
        );
        let w = dm.window_list.get(1).unwrap();
        assert!(w.data.extended_margins.is_sheet_of_glass());
        assert!(!w.data.is_opaque_occluder(0));

        // Enable blur behind with custom region.
        assert_eq!(
            dm.dwm_enable_blur_behind_window(
                1,
                DwmBlurBehind {
                    flags: DWM_BB_ENABLE | DWM_BB_BLURREGION | DWM_BB_TRANSITIONONMAXIMIZED,
                    enable: true,
                    blur_region: Some(Rect::new(0, 0, 800, 40)),
                    transition_on_maximized: true,
                },
            ),
            S_OK
        );
        let bb = dm.window_list.get(1).unwrap().data.blur_behind;
        assert!(bb.enable);
        assert_eq!(bb.blur_region, Some(Rect::new(0, 0, 800, 40)));
        assert!(bb.transition_on_maximized);

        // Colorization color round-trip.
        dm.set_colorization_color(0xD91A_64B8, true);
        assert_eq!(dm.dwm_get_colorization_color(), Ok((0xD91A_64B8, true)));
    }

    #[test]
    fn live_thumbnail_register_scale_query_and_cleanup() {
        let mut dm = CDesktopManager::new(DESKTOP);
        let taskbar = CWindowData::new(10, Rect::new(0, 1032, 1920, 48), ZBand::Topmost);
        let mut app = CWindowData::new(20, Rect::new(100, 100, 1000, 500), ZBand::Normal);
        app.client_rect = Rect::new(108, 132, 984, 460);
        dm.add_window(taskbar);
        dm.add_window(app);

        // Self-thumbnail is rejected.
        assert_eq!(dm.dwm_register_thumbnail(10, 10), Err(E_INVALIDARG));

        let thumb = dm.dwm_register_thumbnail(10, 20).unwrap();
        assert_eq!(dm.dwm_query_thumbnail_source_size(thumb), Ok((1000, 500)));

        // Scale 1000x500 window into a 200x100 taskbar preview at 220 opacity.
        assert_eq!(
            dm.dwm_update_thumbnail_properties(
                thumb,
                DwmThumbnailProperties {
                    flags: DWM_TNP_RECTDESTINATION | DWM_TNP_OPACITY | DWM_TNP_VISIBLE,
                    rc_destination: Rect::new(12, 8, 200, 100),
                    rc_source: Rect::default(),
                    opacity: 220,
                    visible: true,
                    source_client_area_only: false,
                },
            ),
            S_OK
        );
        let draw = dm.resolve_thumbnail_draw(thumb).unwrap();
        assert!(draw.visible);
        assert_eq!(draw.src_rect, Rect::new(0, 0, 1000, 500));
        assert_eq!(draw.dest_rect, Rect::new(12, 8, 200, 100));
        assert!((draw.scale_x - 0.2).abs() < 1e-5);
        assert!((draw.scale_y - 0.2).abs() < 1e-5);
        assert_eq!(draw.opacity, 220);

        // Switch to client-area-only source and verify source size updates.
        assert_eq!(
            dm.dwm_update_thumbnail_properties(
                thumb,
                DwmThumbnailProperties {
                    flags: DWM_TNP_SOURCECLIENTAREAONLY,
                    source_client_area_only: true,
                    ..DwmThumbnailProperties::default()
                },
            ),
            S_OK
        );
        assert_eq!(dm.dwm_query_thumbnail_source_size(thumb), Ok((984, 460)));

        // Unregistering invalidates the handle.
        assert_eq!(dm.dwm_unregister_thumbnail(thumb), S_OK);
        assert_eq!(dm.dwm_query_thumbnail_source_size(thumb), Err(E_HANDLE));

        // Removing a source window automatically cleans up its thumbnails.
        let thumb2 = dm.dwm_register_thumbnail(10, 20).unwrap();
        dm.remove_window(20);
        assert_eq!(dm.dwm_query_thumbnail_source_size(thumb2), Err(E_HANDLE));
    }

    #[test]
    fn dirty_region_and_aero_peek() {
        let mut dm = CDesktopManager::new(DESKTOP);
        dm.add_window(CWindowData::new(1, Rect::new(0, 0, 1920, 1080), ZBand::Desktop));
        dm.add_window(CWindowData::new(2, Rect::new(100, 100, 500, 400), ZBand::Normal));
        dm.add_window(CWindowData::new(3, Rect::new(150, 150, 500, 400), ZBand::Normal));

        // Draining dirty rects empties the tracker.
        let initial = dm.dirty_region.take();
        assert!(!initial.is_empty());
        assert!(dm.dirty_region.is_empty());

        // Aero Peek targeting window 2 hides other Normal windows (window 3) so window 2 is fully visible.
        dm.set_aero_peek(Some(2));
        assert_eq!(dm.dirty_region.rects(), &[DESKTOP]);
        dm.compute_visible_regions();
        assert!(dm.window_list.get(3).unwrap().is_fully_occluded());
        assert_eq!(dm.visible_region(2).unwrap(), &[Rect::new(100, 100, 500, 400)]);
    }
}
