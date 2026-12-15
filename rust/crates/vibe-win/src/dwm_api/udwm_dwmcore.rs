//! Clean-room `uDWM.dll` and `dwmcore.dll` compositor state, top-level window
//! representation, undocumented `SetWindowCompositionAttribute` API, and visual
//! tree dirty-region composition engine.
//!
//! Covers Windows Vista, Windows 7, Windows 8.1, Windows 10, and Windows 11.
//! Zero external crate dependencies and `#![forbid(unsafe_code)]`.

#![allow(non_camel_case_types, non_snake_case)]

use std::collections::BTreeMap;

/// Portable Win32 window handle (64-bit so native and `wasm32` layouts match).
pub type HWND = u64;
/// Portable Win32 GDI region handle.
pub type HRGN = u64;
/// Portable Win32 GDI bitmap handle.
pub type HBITMAP = u64;
/// Portable DWM thumbnail handle.
pub type HTHUMBNAIL = u64;
/// Win32 `COLORREF` (`0x00BBGGRR`).
pub type COLORREF = u32;

/// Cloaked because the application itself requested cloaking (`DWMWA_CLOAK`).
pub const DWM_CLOAKED_APP: u32 = 0x0000_0001;
/// Cloaked by the Windows shell (virtual desktops, Aero Peek, UWP suspend).
pub const DWM_CLOAKED_SHELL: u32 = 0x0000_0002;
/// Cloaked because an owner window is cloaked.
pub const DWM_CLOAKED_INHERITED: u32 = 0x0000_0004;

/// Sentinel value for `DWMWA_BORDER_COLOR` / `DWMWA_CAPTION_COLOR` / `DWMWA_TEXT_COLOR`:
/// do not draw the border or color.
pub const DWMWA_COLOR_NONE: COLORREF = 0xFFFF_FFFE;
/// Sentinel value for `DWMWA_BORDER_COLOR` / `DWMWA_CAPTION_COLOR` / `DWMWA_TEXT_COLOR`:
/// use the system default color.
pub const DWMWA_COLOR_DEFAULT: COLORREF = 0xFFFF_FFFF;

/// Target Windows edition profile for `CDesktopManager` and `CTopLevelWindow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsEdition {
    Vista,
    Windows7,
    Windows81,
    Windows10,
    Windows11,
}

impl WindowsEdition {
    /// On Windows 8.1, 10, and 11, DWM composition is permanently enabled and
    /// `DwmEnableComposition(DWM_EC_DISABLECOMPOSITION)` is ignored.
    #[inline]
    pub const fn composition_always_on(self) -> bool {
        matches!(self, Self::Windows81 | Self::Windows10 | Self::Windows11)
    }

    /// Invisible resize border thickness on left/right/bottom in logical pixels.
    /// Windows 10 and 11 draw a 1px visible border inside an 8px Win32 frame,
    /// leaving a 7px invisible resize shadow excluded from `DWMWA_EXTENDED_FRAME_BOUNDS`.
    #[inline]
    pub const fn invisible_resize_border(self) -> i32 {
        match self {
            Self::Windows10 | Self::Windows11 => 7,
            Self::Vista | Self::Windows7 | Self::Windows81 => 0,
        }
    }

    /// Default visible frame border thickness in logical pixels.
    #[inline]
    pub const fn visible_border_thickness(self) -> u32 {
        match self {
            Self::Vista | Self::Windows7 | Self::Windows81 => 8,
            Self::Windows10 | Self::Windows11 => 1,
        }
    }

    /// Default top corner radius in logical pixels (non-maximized).
    #[inline]
    pub const fn default_corner_radius_top(self) -> u32 {
        match self {
            Self::Vista | Self::Windows7 => 7,
            Self::Windows11 => 8,
            Self::Windows81 | Self::Windows10 => 0,
        }
    }

    /// Default bottom corner radius in logical pixels (non-maximized).
    #[inline]
    pub const fn default_corner_radius_bottom(self) -> u32 {
        match self {
            Self::Windows11 => 8,
            Self::Vista | Self::Windows7 | Self::Windows81 | Self::Windows10 => 0,
        }
    }
}

/// Signed integer rectangle in desktop pixel coordinates (aligned with `dwm_exact::Rect`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DwmRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl DwmRect {
    #[inline]
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    #[inline]
    pub const fn from_ltrb(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            x: left,
            y: top,
            w: right - left,
            h: bottom - top,
        }
    }

    #[inline]
    pub const fn left(self) -> i32 {
        self.x
    }

    #[inline]
    pub const fn top(self) -> i32 {
        self.y
    }

    #[inline]
    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    #[inline]
    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    #[inline]
    pub const fn area(self) -> u64 {
        if self.is_empty() {
            0
        } else {
            (self.w as u64) * (self.h as u64)
        }
    }

    #[inline]
    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        !self.is_empty()
            && px >= self.x
            && px < self.right()
            && py >= self.y
            && py < self.bottom()
    }

    #[inline]
    pub const fn contains_rect(self, other: Self) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && other.x >= self.x
            && other.y >= self.y
            && other.right() <= self.right()
            && other.bottom() <= self.bottom()
    }

    #[inline]
    pub fn intersect(self, other: Self) -> Self {
        if self.is_empty() || other.is_empty() {
            return Self::default();
        }
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = self.right().min(other.right());
        let y1 = self.bottom().min(other.bottom());
        if x1 <= x0 || y1 <= y0 {
            Self::default()
        } else {
            Self::new(x0, y0, x1 - x0, y1 - y0)
        }
    }

    #[inline]
    pub fn union(self, other: Self) -> Self {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        let x0 = self.x.min(other.x);
        let y0 = self.y.min(other.y);
        let x1 = self.right().max(other.right());
        let y1 = self.bottom().max(other.bottom());
        Self::new(x0, y0, x1 - x0, y1 - y0)
    }

    /// True if `self` and `other` overlap or touch along an edge.
    #[inline]
    pub fn intersects_or_touches(self, other: Self) -> bool {
        if self.is_empty() || other.is_empty() {
            return false;
        }
        self.x <= other.right()
            && other.x <= self.right()
            && self.y <= other.bottom()
            && other.y <= self.bottom()
    }
}

/// Interactive state of a caption button (mirrors `dwm_exact::ButtonState`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CaptionButtonState {
    #[default]
    Normal,
    Hover,
    Pressed,
    Disabled,
}

/// Per-window caption button hover/pressed states.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptionButtons {
    pub minimize: CaptionButtonState,
    pub maximize: CaptionButtonState,
    pub close: CaptionButtonState,
}

/// Non-client geometry computed for a `CTopLevelWindow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NonClientMetrics {
    pub border_left: u32,
    pub border_right: u32,
    pub border_bottom: u32,
    pub titlebar_height: u32,
    pub corner_radius_top: u32,
    pub corner_radius_bottom: u32,
    pub client_rect: DwmRect,
    pub extended_frame_bounds: DwmRect,
    pub min_btn: DwmRect,
    pub max_btn: DwmRect,
    pub close_btn: DwmRect,
    /// Bounding rect of all caption buttons in window-relative coordinates
    /// (returned by `DWMWA_CAPTION_BUTTON_BOUNDS`).
    pub caption_button_bounds_window_rel: DwmRect,
    /// Bounding rect of all caption buttons in screen coordinates.
    pub caption_button_bounds_screen: DwmRect,
}

/// Undocumented `WINDOWCOMPOSITIONATTRIB` enum used by `user32!SetWindowCompositionAttribute`
/// and forwarded to `uDWM.dll` / `dwmcore.dll`.
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WINDOWCOMPOSITIONATTRIB {
    WCA_UNDEFINED = 0,
    WCA_NCRENDERING_ENABLED = 1,
    WCA_NCRENDERING_POLICY = 2,
    WCA_TRANSITIONS_FORCEDISABLED = 3,
    WCA_ALLOW_NCPAINT = 4,
    WCA_CAPTION_BUTTON_BOUNDS = 5,
    WCA_NONCLIENT_RTL_LAYOUT = 6,
    WCA_FORCE_ICONIC_REPRESENTATION = 7,
    WCA_EXTENDED_FRAME_BOUNDS = 8,
    WCA_HAS_ICONIC_BITMAP = 9,
    WCA_THEME_ATTRIBUTES = 10,
    WCA_NCRENDERING_EXILED = 11,
    WCA_NCADORNMENTINFO = 12,
    WCA_EXCLUDED_FROM_LIVEPREVIEW = 13,
    WCA_VIDEO_OVERLAY_ACTIVE = 14,
    WCA_FORCE_ACTIVEWINDOW_APPEARANCE = 15,
    WCA_DISALLOW_PEEK = 16,
    WCA_CLOAK = 17,
    WCA_CLOAKED = 18,
    WCA_ACCENT_POLICY = 19,
    WCA_FREEZE_REPRESENTATION = 20,
    WCA_EVER_UNCLOAKED = 21,
    WCA_VISUAL_OWNER = 22,
    WCA_HOLOGRAPHIC = 23,
    WCA_EXCLUDED_FROM_DDA = 24,
    WCA_PASSIVEUPDATEMODE = 25,
    WCA_USEDARKMODECOLORS = 26,
    WCA_LAST = 27,
}

/// Undocumented `ACCENT_STATE` enum for `WCA_ACCENT_POLICY` (`19`).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ACCENT_STATE {
    #[default]
    ACCENT_DISABLED = 0,
    ACCENT_ENABLE_GRADIENT = 1,
    ACCENT_ENABLE_TRANSPARENTGRADIENT = 2,
    ACCENT_ENABLE_BLURBEHIND = 3,
    ACCENT_ENABLE_ACRYLICBLURBEHIND = 4,
    ACCENT_ENABLE_HOSTBACKDROP = 5,
    ACCENT_INVALID_STATE = 6,
}

impl ACCENT_STATE {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::ACCENT_DISABLED),
            1 => Some(Self::ACCENT_ENABLE_GRADIENT),
            2 => Some(Self::ACCENT_ENABLE_TRANSPARENTGRADIENT),
            3 => Some(Self::ACCENT_ENABLE_BLURBEHIND),
            4 => Some(Self::ACCENT_ENABLE_ACRYLICBLURBEHIND),
            5 => Some(Self::ACCENT_ENABLE_HOSTBACKDROP),
            6 => Some(Self::ACCENT_INVALID_STATE),
            _ => None,
        }
    }
}

/// Undocumented `ACCENT_POLICY` struct passed via `SetWindowCompositionAttribute`.
/// `gradient_color` is packed `0xAABBGGRR` (ABGR).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ACCENT_POLICY {
    pub accent_state: ACCENT_STATE,
    pub accent_flags: u32,
    pub gradient_color: u32,
    pub animation_id: u32,
}

/// Typed payload for `WINDOWCOMPOSITIONATTRIBDATA` (zero-unsafe replacement for `PVOID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WcaData {
    Bool(bool),
    U32(u32),
    Rect(DwmRect),
    AccentPolicy(ACCENT_POLICY),
}

/// Undocumented `WINDOWCOMPOSITIONATTRIBDATA` struct for `SetWindowCompositionAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WINDOWCOMPOSITIONATTRIBDATA {
    pub attrib: WINDOWCOMPOSITIONATTRIB,
    pub data: WcaData,
}

/// Glass frame extension margins (`DwmExtendFrameIntoClientArea`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GlassMargins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl GlassMargins {
    /// Sheet-of-glass (`-1, -1, -1, -1`) extending Aero glass across the entire client area.
    #[inline]
    pub const fn sheet_of_glass() -> Self {
        Self {
            left: -1,
            right: -1,
            top: -1,
            bottom: -1,
        }
    }

    /// True if any margin is negative, which Win32 treats as sheet-of-glass.
    #[inline]
    pub const fn is_sheet_of_glass(self) -> bool {
        self.left < 0 || self.right < 0 || self.top < 0 || self.bottom < 0
    }
}

/// Stored blur-behind configuration (`DwmEnableBlurBehindWindow`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BlurBehindState {
    pub enabled: bool,
    pub blur_region: HRGN,
    pub transition_on_maximized: bool,
}

/// Stored iconic thumbnail bitmap (`DwmSetIconicThumbnail`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IconicBitmap {
    pub hbmp: HBITMAP,
    pub display_frame: bool,
}

/// Stored iconic live preview bitmap (`DwmSetIconicLivePreviewBitmap`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IconicLivePreview {
    pub hbmp: HBITMAP,
    pub client_offset: Option<(i32, i32)>,
    pub display_frame: bool,
}

/// Internal DWM colorization parameters (backs `DwmGetColorizationColor` and
/// `DwmGetColorizationParameters`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmColorizationState {
    /// Primary colorization tint (`0xAARRGGBB`).
    pub clr_color: u32,
    /// Secondary afterglow color (`0xAARRGGBB`).
    pub clr_after_glow: u32,
    /// Color balance percentage (0..=100).
    pub n_intensity: u32,
    /// Afterglow balance percentage (0..=100).
    pub clr_after_glow_balance: u32,
    /// Blur balance percentage (0..=100).
    pub clr_blur_balance: u32,
    /// Diagonal glass reflection intensity percentage (0..=100).
    pub clr_glass_reflection_intensity: u32,
    /// True if glass transparency is disabled (opaque colorization).
    pub f_opaque: bool,
}

impl DwmColorizationState {
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Vista => Self {
                clr_color: 0x6B74_B8FC,
                clr_after_glow: 0x6B74_B8FC,
                n_intensity: 20,
                clr_after_glow_balance: 35,
                clr_blur_balance: 45,
                clr_glass_reflection_intensity: 50,
                f_opaque: false,
            },
            WindowsEdition::Windows7 => Self {
                clr_color: 0xC474_B8FC,
                clr_after_glow: 0xC474_B8FC,
                n_intensity: 10,
                clr_after_glow_balance: 43,
                clr_blur_balance: 49,
                clr_glass_reflection_intensity: 50,
                f_opaque: false,
            },
            WindowsEdition::Windows81 => Self {
                clr_color: 0xFF6B_A5E7,
                clr_after_glow: 0xFF6B_A5E7,
                n_intensity: 80,
                clr_after_glow_balance: 0,
                clr_blur_balance: 0,
                clr_glass_reflection_intensity: 0,
                f_opaque: true,
            },
            WindowsEdition::Windows10 => Self {
                clr_color: 0xFF00_78D7,
                clr_after_glow: 0xFF00_78D7,
                n_intensity: 80,
                clr_after_glow_balance: 10,
                clr_blur_balance: 10,
                clr_glass_reflection_intensity: 0,
                f_opaque: false,
            },
            WindowsEdition::Windows11 => Self {
                clr_color: 0xFF00_67C0,
                clr_after_glow: 0xFF00_67C0,
                n_intensity: 75,
                clr_after_glow_balance: 10,
                clr_blur_balance: 15,
                clr_glass_reflection_intensity: 0,
                f_opaque: false,
            },
        }
    }
}

/// Live DWM thumbnail link (`DwmRegisterThumbnail`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmThumbnail {
    pub id: HTHUMBNAIL,
    pub hwnd_destination: HWND,
    pub hwnd_source: HWND,
    pub rc_destination: DwmRect,
    pub rc_source: DwmRect,
    pub has_custom_source_rect: bool,
    pub opacity: u8,
    pub visible: bool,
    pub source_client_area_only: bool,
}

// ============================================================================
// dwmcore.dll: CDirtyRegion, CVisual, CComposition
// ============================================================================

/// Maximum independent dirty rects kept in `CDirtyRegion` before coalescing into
/// a single bounding rectangle (matches `dwmcore!CDirtyRegion` bounded list design).
pub const MAX_DIRTY_RECTS: usize = 16;

/// Minimal dirty-region accumulator (`dwmcore!CDirtyRegion`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CDirtyRegion {
    rects: Vec<DwmRect>,
}

impl CDirtyRegion {
    pub fn new() -> Self {
        Self { rects: Vec::new() }
    }

    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }

    pub fn rects(&self) -> &[DwmRect] {
        &self.rects
    }

    pub fn clear(&mut self) {
        self.rects.clear();
    }

    pub fn bounding_rect(&self) -> DwmRect {
        let mut acc = DwmRect::default();
        for &r in &self.rects {
            acc = acc.union(r);
        }
        acc
    }

    /// Add a dirty rectangle, coalescing overlapping or touching rectangles and
    /// enforcing the `MAX_DIRTY_RECTS` cap.
    pub fn add_rect(&mut self, rect: DwmRect) {
        if rect.is_empty() {
            return;
        }
        // Fast path: already fully covered by an existing dirty rect.
        for &existing in &self.rects {
            if existing.contains_rect(rect) {
                return;
            }
        }
        self.rects.push(rect);
        self.coalesce();
    }

    /// Merge overlapping/adjacent rects and collapse to a single bounding rect if
    /// the list exceeds `MAX_DIRTY_RECTS`.
    pub fn coalesce(&mut self) {
        let mut merged = true;
        while merged {
            merged = false;
            'outer: for i in 0..self.rects.len() {
                for j in (i + 1)..self.rects.len() {
                    let a = self.rects[i];
                    let b = self.rects[j];
                    if a.intersects_or_touches(b) {
                        let u = a.union(b);
                        // Coalesce if union does not bloat area excessively or if one contains the other.
                        if a.contains_rect(b)
                            || b.contains_rect(a)
                            || u.area() <= (a.area() + b.area()).saturating_mul(2)
                        {
                            self.rects[i] = u;
                            self.rects.remove(j);
                            merged = true;
                            break 'outer;
                        }
                    }
                }
            }
        }
        if self.rects.len() > MAX_DIRTY_RECTS {
            let bounds = self.bounding_rect();
            self.rects.clear();
            if !bounds.is_empty() {
                self.rects.push(bounds);
            }
        }
    }
}

/// Unique identifier for a visual node in `dwmcore!CComposition`.
pub type VisualId = u64;

/// 2D affine scale + translation transform on a `CVisual`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform2D {
    pub tx: f32,
    pub ty: f32,
    pub sx: f32,
    pub sy: f32,
}

impl Default for Transform2D {
    fn default() -> Self {
        Self::identity()
    }
}

impl Transform2D {
    #[inline]
    pub const fn identity() -> Self {
        Self {
            tx: 0.0,
            ty: 0.0,
            sx: 1.0,
            sy: 1.0,
        }
    }

    #[inline]
    pub const fn translation(tx: f32, ty: f32) -> Self {
        Self {
            tx,
            ty,
            sx: 1.0,
            sy: 1.0,
        }
    }

    /// Compose `self` (parent) followed by `child`.
    #[inline]
    pub fn compose(self, child: Self) -> Self {
        Self {
            tx: self.tx + self.sx * child.tx,
            ty: self.ty + self.sy * child.ty,
            sx: self.sx * child.sx,
            sy: self.sy * child.sy,
        }
    }

    /// Transform a local integer rectangle into world pixel coordinates.
    #[inline]
    pub fn transform_rect(self, r: DwmRect) -> DwmRect {
        if r.is_empty() {
            return DwmRect::default();
        }
        let x0 = (self.tx + r.x as f32 * self.sx).floor() as i32;
        let y0 = (self.ty + r.y as f32 * self.sy).floor() as i32;
        let x1 = (self.tx + r.right() as f32 * self.sx).ceil() as i32;
        let y1 = (self.ty + r.bottom() as f32 * self.sy).ceil() as i32;
        DwmRect::from_ltrb(x0, y0, x1, y1)
    }
}

/// Visual tree node (`dwmcore!CVisual`).
#[derive(Debug, Clone, PartialEq)]
pub struct CVisual {
    pub id: VisualId,
    pub parent: Option<VisualId>,
    pub children: Vec<VisualId>,
    pub hwnd: Option<HWND>,
    pub bounds: DwmRect,
    pub transform: Transform2D,
    pub clip: Option<DwmRect>,
    pub opacity: f32,
    pub z_order: i32,
    pub visible: bool,
    pub opaque: bool,
    pub dirty: bool,
    pub prev_world_bounds: Option<DwmRect>,
}

impl CVisual {
    pub fn new(id: VisualId, bounds: DwmRect) -> Self {
        Self {
            id,
            parent: None,
            children: Vec::new(),
            hwnd: None,
            bounds,
            transform: Transform2D::identity(),
            clip: None,
            opacity: 1.0,
            z_order: 0,
            visible: true,
            opaque: true,
            dirty: true,
            prev_world_bounds: None,
        }
    }
}

/// Flattened, occlusion-culled draw command produced by `CComposition::commit_frame`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DrawNode {
    pub visual_id: VisualId,
    pub hwnd: Option<HWND>,
    pub world_bounds: DwmRect,
    pub world_clip: DwmRect,
    pub effective_opacity: f32,
    pub z_order: i32,
    pub opaque: bool,
}

/// Output of a 60 Hz vblank commit pass in `dwmcore!CComposition`.
#[derive(Debug, Clone, PartialEq)]
pub struct CommitResult {
    pub frame_index: u64,
    pub qpc_vblank: u64,
    pub dirty_rects: Vec<DwmRect>,
    pub draw_list: Vec<DrawNode>,
    pub culled_count: usize,
    pub pixels_drawn: u64,
}

/// `dwmcore!CComposition` visual tree, occlusion culler, and 60 Hz vblank scheduler.
#[derive(Debug, Clone)]
pub struct CComposition {
    pub viewport: DwmRect,
    pub root_id: VisualId,
    next_visual_id: VisualId,
    visuals: BTreeMap<VisualId, CVisual>,
    pub dirty_region: CDirtyRegion,
    // 60 Hz QPC timing counters (standard Windows 10 MHz QPC frequency).
    pub refresh_numerator: u32,
    pub refresh_denominator: u32,
    pub qpc_frequency: u64,
    pub qpc_refresh_period: u64,
    pub qpc_vblank: u64,
    pub qpc_compose: u64,
    pub c_refresh: u64,
    pub c_frame: u64,
    pub c_pixels_received: u64,
    pub c_pixels_drawn: u64,
}

impl CComposition {
    /// Standard 10 MHz QPC frequency on modern Windows.
    pub const DEFAULT_QPC_FREQ: u64 = 10_000_000;
    /// 60 Hz refresh period in QPC ticks (`10_000_000 / 60 = 166_667`).
    pub const DEFAULT_QPC_REFRESH_PERIOD_60HZ: u64 = 166_667;

    pub fn new(viewport: DwmRect) -> Self {
        let root_id = 1;
        let mut visuals = BTreeMap::new();
        let mut root = CVisual::new(root_id, viewport);
        root.opaque = false;
        root.dirty = false;
        root.prev_world_bounds = Some(viewport);
        visuals.insert(root_id, root);

        Self {
            viewport,
            root_id,
            next_visual_id: 2,
            visuals,
            dirty_region: CDirtyRegion::new(),
            refresh_numerator: 60,
            refresh_denominator: 1,
            qpc_frequency: Self::DEFAULT_QPC_FREQ,
            qpc_refresh_period: Self::DEFAULT_QPC_REFRESH_PERIOD_60HZ,
            qpc_vblank: 0,
            qpc_compose: 0,
            c_refresh: 0,
            c_frame: 0,
            c_pixels_received: 0,
            c_pixels_drawn: 0,
        }
    }

    pub fn create_visual(&mut self, parent: Option<VisualId>, bounds: DwmRect) -> VisualId {
        let id = self.next_visual_id;
        self.next_visual_id += 1;
        let parent_id = parent.unwrap_or(self.root_id);
        let mut v = CVisual::new(id, bounds);
        v.parent = Some(parent_id);
        self.visuals.insert(id, v);
        if let Some(p) = self.visuals.get_mut(&parent_id) {
            p.children.push(id);
        }
        id
    }

    pub fn visual(&self, id: VisualId) -> Option<&CVisual> {
        self.visuals.get(&id)
    }

    pub fn visual_mut(&mut self, id: VisualId) -> Option<&mut CVisual> {
        self.visuals.get_mut(&id)
    }

    pub fn remove_visual(&mut self, id: VisualId) -> bool {
        if id == self.root_id {
            return false;
        }
        let Some(v) = self.visuals.remove(&id) else {
            return false;
        };
        if let Some(prev) = v.prev_world_bounds {
            self.dirty_region.add_rect(prev.intersect(self.viewport));
        }
        if let Some(parent_id) = v.parent {
            if let Some(p) = self.visuals.get_mut(&parent_id) {
                p.children.retain(|&c| c != id);
            }
        }
        for child_id in v.children {
            self.remove_visual(child_id);
        }
        true
    }

    pub fn invalidate_rect(&mut self, rect: DwmRect) {
        let clamped = rect.intersect(self.viewport);
        if !clamped.is_empty() {
            self.dirty_region.add_rect(clamped);
        }
    }

    /// Execute a 60 Hz vblank commit pass:
    /// 1. Walk the visual tree in z-order with inherited transform, clip, and opacity.
    /// 2. Accumulate minimal dirty rects for moved/resized/mutated/hidden visuals.
    /// 3. Perform front-to-back occlusion culling against opaque visuals.
    /// 4. Advance 60 Hz QPC vblank and frame counters.
    pub fn commit_frame(&mut self) -> CommitResult {
        let mut collected: Vec<DrawNode> = Vec::new();
        let mut dirty_updates: Vec<(VisualId, Option<DwmRect>)> = Vec::new();
        let mut pending_dirty_rects: Vec<DwmRect> = Vec::new();

        self.walk_visual(
            self.root_id,
            Transform2D::identity(),
            self.viewport,
            1.0,
            true,
            false,
            &mut collected,
            &mut dirty_updates,
            &mut pending_dirty_rects,
        );

        for (vid, new_world) in dirty_updates {
            if let Some(v) = self.visuals.get_mut(&vid) {
                v.prev_world_bounds = new_world;
                v.dirty = false;
            }
        }

        for r in pending_dirty_rects {
            self.invalidate_rect(r);
        }

        // Front-to-back occlusion culling: walk from topmost (end of collected) to bottom.
        let mut occluders: Vec<DwmRect> = Vec::new();
        let mut kept_reversed: Vec<DrawNode> = Vec::with_capacity(collected.len());
        let mut culled_count = 0usize;

        for node in collected.into_iter().rev() {
            let visible_rect = node.world_bounds.intersect(node.world_clip);
            if visible_rect.is_empty() || node.effective_opacity <= 0.0 {
                culled_count += 1;
                continue;
            }
            let occluded = occluders.iter().any(|occ| occ.contains_rect(visible_rect));
            if occluded {
                culled_count += 1;
                continue;
            }
            if node.opaque && node.effective_opacity >= 1.0 {
                occluders.push(visible_rect);
            }
            kept_reversed.push(node);
        }

        // Restore back-to-front painter order.
        kept_reversed.reverse();

        let dirty_rects = self.dirty_region.rects().to_vec();
        let pixels_drawn: u64 = dirty_rects.iter().map(|r| r.area()).sum();

        self.c_refresh += 1;
        self.c_frame += 1;
        self.qpc_vblank += self.qpc_refresh_period;
        self.qpc_compose = self.qpc_vblank.saturating_sub(self.qpc_refresh_period / 4);
        self.c_pixels_received += pixels_drawn;
        self.c_pixels_drawn += pixels_drawn;
        self.dirty_region.clear();

        CommitResult {
            frame_index: self.c_frame,
            qpc_vblank: self.qpc_vblank,
            dirty_rects,
            draw_list: kept_reversed,
            culled_count,
            pixels_drawn,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn walk_visual(
        &self,
        id: VisualId,
        parent_transform: Transform2D,
        parent_clip: DwmRect,
        parent_opacity: f32,
        parent_visible: bool,
        parent_dirty: bool,
        out_draw: &mut Vec<DrawNode>,
        out_updates: &mut Vec<(VisualId, Option<DwmRect>)>,
        out_dirty_rects: &mut Vec<DwmRect>,
    ) {
        let Some(v) = self.visuals.get(&id) else {
            return;
        };

        let effective_visible = parent_visible && v.visible;
        let world_transform = parent_transform.compose(v.transform);
        let effective_opacity = (parent_opacity * v.opacity).clamp(0.0, 1.0);

        let local_world_clip = match v.clip {
            Some(c) => parent_clip.intersect(world_transform.transform_rect(c)),
            None => parent_clip,
        };

        let world_bounds = if effective_visible && !v.bounds.is_empty() {
            world_transform.transform_rect(v.bounds).intersect(local_world_clip)
        } else {
            DwmRect::default()
        };

        let changed = parent_dirty || v.dirty || v.prev_world_bounds != Some(world_bounds);
        if changed {
            if id != self.root_id {
                if let Some(prev) = v.prev_world_bounds {
                    if !prev.is_empty() {
                        out_dirty_rects.push(prev);
                    }
                }
                if !world_bounds.is_empty() {
                    out_dirty_rects.push(world_bounds);
                }
            }
            out_updates.push((id, Some(world_bounds)));
        } else if v.dirty {
            out_updates.push((id, v.prev_world_bounds));
        }

        if id != self.root_id && effective_visible && !world_bounds.is_empty() && effective_opacity > 0.0 {
            out_draw.push(DrawNode {
                visual_id: v.id,
                hwnd: v.hwnd,
                world_bounds,
                world_clip: local_world_clip,
                effective_opacity,
                z_order: v.z_order,
                opaque: v.opaque,
            });
        }

        // Sort children by z_order ascending (stable by VisualId).
        let mut sorted_children: Vec<(i32, VisualId)> = v
            .children
            .iter()
            .filter_map(|&cid| self.visuals.get(&cid).map(|cv| (cv.z_order, cid)))
            .collect();
        sorted_children.sort_by_key(|&(z, cid)| (z, cid));

        for (_, cid) in sorted_children {
            self.walk_visual(
                cid,
                world_transform,
                local_world_clip,
                effective_opacity,
                effective_visible,
                changed,
                out_draw,
                out_updates,
                out_dirty_rects,
            );
        }
    }
}

// ============================================================================
// uDWM.dll: CTopLevelWindow & CDesktopManager
// ============================================================================

/// Per-HWND representation inside `uDWM.dll` (`uDWM!CTopLevelWindow`).
#[derive(Debug, Clone)]
pub struct CTopLevelWindow {
    pub hwnd: HWND,
    pub owner: Option<HWND>,
    pub window_rect: DwmRect,
    pub maximized: bool,
    pub visible: bool,
    pub active: bool,
    pub has_minimize: bool,
    pub has_maximize: bool,
    pub z_order: i32,
    pub buttons: CaptionButtons,
    /// Hit-test code (`HTMINBUTTON` / `HTMAXBUTTON` / `HTCLOSE`) currently captured on mousedown.
    pub captured_caption_button: Option<isize>,
    /// Hit-test code fired on the most recent matching `WM_NCLBUTTONUP` (never set on mousedown).
    pub last_activated_caption_button: Option<isize>,

    // Standard DWMWA_* attributes (1..=38).
    pub nc_rendering_policy: u32,
    pub transitions_force_disabled: bool,
    pub allow_nc_paint: bool,
    pub nonclient_rtl_layout: bool,
    pub force_iconic_representation: bool,
    pub flip3d_policy: u32,
    pub has_iconic_bitmap: bool,
    pub disallow_peek: bool,
    pub excluded_from_peek: bool,
    pub cloak_flags: u32,
    pub freeze_representation: bool,
    pub passive_update_mode: bool,
    pub use_host_backdrop_brush: bool,
    pub use_immersive_dark_mode: bool,
    pub window_corner_preference: u32,
    pub border_color: COLORREF,
    pub caption_color: COLORREF,
    pub text_color: COLORREF,
    pub system_backdrop_type: u32,

    // Glass, blur-behind, and Win10/11 accent policy.
    pub glass_margins: GlassMargins,
    pub blur_behind: BlurBehindState,
    pub accent_policy: ACCENT_POLICY,

    // Iconic bitmaps & MIL content.
    pub iconic_thumbnail: Option<IconicBitmap>,
    pub iconic_live_preview: Option<IconicLivePreview>,
    pub iconic_bitmaps_invalidated: bool,
    pub mil_content_attached: bool,

    // Aero Peek bookkeeping so exiting Peek restores pre-Peek shell cloaking.
    pub(crate) peek_saved_shell_cloak: Option<bool>,

    // Linked dwmcore visual and per-window dirty region.
    pub visual_id: Option<VisualId>,
    pub dirty_region: CDirtyRegion,
}

impl CTopLevelWindow {
    pub fn new(hwnd: HWND, window_rect: DwmRect) -> Self {
        Self {
            hwnd,
            owner: None,
            window_rect,
            maximized: false,
            visible: true,
            active: false,
            has_minimize: true,
            has_maximize: true,
            z_order: 0,
            buttons: CaptionButtons::default(),
            captured_caption_button: None,
            last_activated_caption_button: None,
            nc_rendering_policy: 0, // DWMNCRP_USEWINDOWSTYLE
            transitions_force_disabled: false,
            allow_nc_paint: true,
            nonclient_rtl_layout: false,
            force_iconic_representation: false,
            flip3d_policy: 0, // DWMFLIP3D_DEFAULT
            has_iconic_bitmap: false,
            disallow_peek: false,
            excluded_from_peek: false,
            cloak_flags: 0,
            freeze_representation: false,
            passive_update_mode: false,
            use_host_backdrop_brush: false,
            use_immersive_dark_mode: false,
            window_corner_preference: 0, // DWMWCP_DEFAULT
            border_color: DWMWA_COLOR_DEFAULT,
            caption_color: DWMWA_COLOR_DEFAULT,
            text_color: DWMWA_COLOR_DEFAULT,
            system_backdrop_type: 0, // DWMSBT_AUTO
            glass_margins: GlassMargins::default(),
            blur_behind: BlurBehindState::default(),
            accent_policy: ACCENT_POLICY::default(),
            iconic_thumbnail: None,
            iconic_live_preview: None,
            iconic_bitmaps_invalidated: false,
            mil_content_attached: false,
            peek_saved_shell_cloak: None,
            visual_id: None,
            dirty_region: CDirtyRegion::new(),
        }
    }

    /// True if non-client area rendering by DWM is currently enabled for this window.
    pub fn is_nc_rendering_enabled(&self, composition_enabled: bool) -> bool {
        if !composition_enabled {
            return false;
        }
        // DWMNCRP_DISABLED = 1 disables DWM non-client rendering.
        self.nc_rendering_policy != 1
    }

    /// True if the window is cloaked by any source (app, shell, or inherited).
    #[inline]
    pub fn is_cloaked(&self) -> bool {
        self.cloak_flags != 0
    }

    /// Mark a window-local or screen rectangle dirty on this top-level window.
    pub fn mark_dirty(&mut self, rect: DwmRect) {
        self.dirty_region.add_rect(rect);
    }

    /// Compute edition-accurate, DPI-scaled non-client frame metrics and caption
    /// button hit-test rects matching `dwm_exact::FrameMetrics`.
    pub fn compute_metrics(&self, edition: WindowsEdition, dpi_scale: f32) -> NonClientMetrics {
        let scale = |v: i32| -> i32 { ((v as f32) * dpi_scale).round() as i32 };
        let b = self.window_rect;

        let (border, titlebar_h, min_w, max_w, close_w, btn_h, right_inset, top_inset) =
            match edition {
                WindowsEdition::Vista | WindowsEdition::Windows7 => (
                    if self.maximized { 0 } else { scale(8) },
                    scale(30),
                    scale(29),
                    scale(27),
                    scale(49),
                    scale(20),
                    if self.maximized { 0 } else { scale(7) },
                    scale(1),
                ),
                WindowsEdition::Windows81 => (
                    if self.maximized { 0 } else { scale(8) },
                    scale(30),
                    scale(29),
                    scale(27),
                    scale(49),
                    scale(20),
                    if self.maximized { 0 } else { scale(7) },
                    scale(1),
                ),
                WindowsEdition::Windows10 | WindowsEdition::Windows11 => (
                    if self.maximized { 0 } else { scale(1) },
                    scale(32),
                    scale(46),
                    scale(46),
                    scale(46),
                    scale(32),
                    if self.maximized { 0 } else { scale(1) },
                    if self.maximized { 0 } else { scale(1) },
                ),
            };

        let btn_y = b.y + top_inset;
        let (min_btn, max_btn, close_btn) = if self.nonclient_rtl_layout {
            let close_x = b.x + right_inset;
            let max_x = close_x + close_w;
            let min_x = max_x + max_w;
            (
                DwmRect::new(min_x, btn_y, min_w, btn_h),
                DwmRect::new(max_x, btn_y, max_w, btn_h),
                DwmRect::new(close_x, btn_y, close_w, btn_h),
            )
        } else {
            let close_x = b.right() - right_inset - close_w;
            let max_x = close_x - max_w;
            let min_x = max_x - min_w;
            (
                DwmRect::new(min_x, btn_y, min_w, btn_h),
                DwmRect::new(max_x, btn_y, max_w, btn_h),
                DwmRect::new(close_x, btn_y, close_w, btn_h),
            )
        };

        let mut cap_screen = close_btn;
        if self.has_maximize {
            cap_screen = cap_screen.union(max_btn);
        }
        if self.has_minimize {
            cap_screen = cap_screen.union(min_btn);
        }
        let cap_rel = DwmRect::new(
            cap_screen.x - b.x,
            cap_screen.y - b.y,
            cap_screen.w,
            cap_screen.h,
        );

        let inv = if self.maximized {
            0
        } else {
            scale(edition.invisible_resize_border())
        };
        let extended_frame_bounds = DwmRect::from_ltrb(
            b.left() + inv,
            b.top(),
            (b.right() - inv).max(b.left() + inv),
            (b.bottom() - inv).max(b.top()),
        );

        let client_rect = DwmRect::new(
            b.x + border,
            b.y + titlebar_h,
            (b.w - border * 2).max(0),
            (b.h - titlebar_h - border).max(0),
        );

        let (corner_top, corner_bot) = if self.maximized {
            (0, 0)
        } else {
            match self.window_corner_preference {
                1 => (0, 0),                             // DWMWCP_DONOTROUND
                2 => (scale(8) as u32, scale(8) as u32), // DWMWCP_ROUND
                3 => (scale(4) as u32, scale(4) as u32), // DWMWCP_ROUNDSMALL
                _ => (
                    scale(edition.default_corner_radius_top() as i32) as u32,
                    scale(edition.default_corner_radius_bottom() as i32) as u32,
                ),
            }
        };

        NonClientMetrics {
            border_left: border as u32,
            border_right: border as u32,
            border_bottom: border as u32,
            titlebar_height: titlebar_h as u32,
            corner_radius_top: corner_top,
            corner_radius_bottom: corner_bot,
            client_rect,
            extended_frame_bounds,
            min_btn,
            max_btn,
            close_btn,
            caption_button_bounds_window_rel: cap_rel,
            caption_button_bounds_screen: cap_screen,
        }
    }
}

/// Edition-aware DWM desktop compositor manager (`uDWM!CDesktopManager`).
#[derive(Debug, Clone)]
pub struct CDesktopManager {
    pub edition: WindowsEdition,
    pub composition_enabled: bool,
    pub dpi_scale: f32,
    pub colorization: DwmColorizationState,
    pub aero_peek_active: bool,
    pub aero_peek_target: Option<HWND>,
    pub mmcss_enabled: bool,
    pub windows: BTreeMap<HWND, CTopLevelWindow>,
    pub thumbnails: BTreeMap<HTHUMBNAIL, DwmThumbnail>,
    next_thumbnail_id: HTHUMBNAIL,
    pub composition: CComposition,
}

impl CDesktopManager {
    pub fn new(edition: WindowsEdition, desktop_bounds: DwmRect) -> Self {
        Self {
            edition,
            composition_enabled: true,
            dpi_scale: 1.0,
            colorization: DwmColorizationState::for_edition(edition),
            aero_peek_active: false,
            aero_peek_target: None,
            mmcss_enabled: false,
            windows: BTreeMap::new(),
            thumbnails: BTreeMap::new(),
            next_thumbnail_id: 1,
            composition: CComposition::new(desktop_bounds),
        }
    }

    pub fn set_dpi_scale(&mut self, dpi_scale: f32) {
        self.dpi_scale = dpi_scale.clamp(0.5, 4.0);
        let bounds = self.composition.viewport;
        self.composition.invalidate_rect(bounds);
    }

    /// Register a top-level HWND with `uDWM` and attach a `dwmcore!CVisual`.
    pub fn register_window(&mut self, hwnd: HWND, bounds: DwmRect, z_order: i32) -> VisualId {
        let vid = self.composition.create_visual(None, bounds);
        if let Some(v) = self.composition.visual_mut(vid) {
            v.hwnd = Some(hwnd);
            v.z_order = z_order;
            v.visible = true;
            v.opaque = true;
        }
        let mut win = CTopLevelWindow::new(hwnd, bounds);
        win.z_order = z_order;
        win.visual_id = Some(vid);
        win.mark_dirty(bounds);
        self.windows.insert(hwnd, win);
        vid
    }

    /// Destroy/unregister a top-level HWND and clean up its visual and thumbnails.
    pub fn unregister_window(&mut self, hwnd: HWND) -> bool {
        let Some(win) = self.windows.remove(&hwnd) else {
            return false;
        };
        if let Some(vid) = win.visual_id {
            self.composition.remove_visual(vid);
        }
        self.thumbnails
            .retain(|_, t| t.hwnd_destination != hwnd && t.hwnd_source != hwnd);
        true
    }

    /// Move or resize a top-level window and mark both old and new rects dirty.
    pub fn set_window_bounds(&mut self, hwnd: HWND, bounds: DwmRect) -> bool {
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        let old = win.window_rect;
        win.window_rect = bounds;
        win.mark_dirty(old);
        win.mark_dirty(bounds);
        if let Some(vid) = win.visual_id {
            if let Some(v) = self.composition.visual_mut(vid) {
                v.bounds = bounds;
                v.dirty = true;
            }
        }
        true
    }

    /// Update a window's z-order in both `CTopLevelWindow` and `dwmcore`.
    pub fn set_window_z_order(&mut self, hwnd: HWND, z_order: i32) -> bool {
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        win.z_order = z_order;
        let rect = win.window_rect;
        win.mark_dirty(rect);
        if let Some(vid) = win.visual_id {
            if let Some(v) = self.composition.visual_mut(vid) {
                v.z_order = z_order;
                v.dirty = true;
            }
        }
        true
    }

    /// Compute effective cloak flags for `hwnd`, including `DWM_CLOAKED_INHERITED`
    /// if any ancestor owner window is cloaked.
    pub fn effective_cloaked_flags(&self, hwnd: HWND) -> u32 {
        let Some(win) = self.windows.get(&hwnd) else {
            return 0;
        };
        let mut flags = win.cloak_flags;
        let mut cursor = win.owner;
        let mut depth = 0u8;
        while let Some(owner_hwnd) = cursor {
            if depth > 16 {
                break;
            }
            depth += 1;
            let Some(owner) = self.windows.get(&owner_hwnd) else {
                break;
            };
            if owner.cloak_flags != 0 {
                flags |= DWM_CLOAKED_INHERITED;
                break;
            }
            cursor = owner.owner;
        }
        flags
    }

    /// Synchronize a window's visibility and opacity to its `dwmcore!CVisual`.
    pub fn sync_window_visual(&mut self, hwnd: HWND) {
        let eff_cloaked = self.effective_cloaked_flags(hwnd);
        let Some(win) = self.windows.get(&hwnd) else {
            return;
        };
        let vid = win.visual_id;
        let visible = win.visible && eff_cloaked == 0;
        let has_translucency = win.glass_margins.is_sheet_of_glass()
            || win.blur_behind.enabled
            || matches!(
                win.accent_policy.accent_state,
                ACCENT_STATE::ACCENT_ENABLE_TRANSPARENTGRADIENT
                    | ACCENT_STATE::ACCENT_ENABLE_BLURBEHIND
                    | ACCENT_STATE::ACCENT_ENABLE_ACRYLICBLURBEHIND
                    | ACCENT_STATE::ACCENT_ENABLE_HOSTBACKDROP
            )
            || matches!(win.system_backdrop_type, 2 | 3 | 4);
        if let Some(vid) = vid {
            if let Some(v) = self.composition.visual_mut(vid) {
                v.visible = visible;
                v.opaque = !has_translucency;
                v.dirty = true;
            }
        }
    }

    /// Enter Aero Peek live preview: cloak all windows except `target` (if any)
    /// and windows with `excluded_from_peek == true`, using `DWM_CLOAKED_SHELL`.
    /// If `target` has `disallow_peek == true`, Aero Peek is declined and returns `false`.
    pub fn enter_aero_peek(&mut self, target: Option<HWND>) -> bool {
        if !self.composition_enabled {
            return false;
        }
        if let Some(t) = target {
            let Some(tw) = self.windows.get(&t) else {
                return false;
            };
            if tw.disallow_peek {
                return false;
            }
        }
        if self.aero_peek_active {
            self.exit_aero_peek();
        }
        self.aero_peek_active = true;
        self.aero_peek_target = target;

        let hwnds: Vec<HWND> = self.windows.keys().copied().collect();
        for h in hwnds {
            if let Some(w) = self.windows.get_mut(&h) {
                let was_shell_cloaked = (w.cloak_flags & DWM_CLOAKED_SHELL) != 0;
                w.peek_saved_shell_cloak = Some(was_shell_cloaked);
                let keep_visible = Some(h) == target || w.excluded_from_peek;
                if !keep_visible {
                    w.cloak_flags |= DWM_CLOAKED_SHELL;
                }
            }
            self.sync_window_visual(h);
        }
        true
    }

    /// Exit Aero Peek live preview and restore pre-Peek `DWM_CLOAKED_SHELL` state.
    pub fn exit_aero_peek(&mut self) {
        if !self.aero_peek_active {
            return;
        }
        self.aero_peek_active = false;
        self.aero_peek_target = None;

        let hwnds: Vec<HWND> = self.windows.keys().copied().collect();
        for h in hwnds {
            if let Some(w) = self.windows.get_mut(&h) {
                if let Some(was_shell_cloaked) = w.peek_saved_shell_cloak.take() {
                    if was_shell_cloaked {
                        w.cloak_flags |= DWM_CLOAKED_SHELL;
                    } else {
                        w.cloak_flags &= !DWM_CLOAKED_SHELL;
                    }
                }
            }
            self.sync_window_visual(h);
        }
    }

    pub(crate) fn allocate_thumbnail_id(&mut self) -> HTHUMBNAIL {
        let id = self.next_thumbnail_id;
        self.next_thumbnail_id += 1;
        id
    }
}

/// Undocumented `user32!SetWindowCompositionAttribute` (dispatched to `uDWM.dll` /
/// `dwmcore.dll`). Used by Windows 10/11 `explorer.exe`, taskbar, Start menu, and
/// UWP/WinUI apps for Acrylic (`ACCENT_ENABLE_ACRYLICBLURBEHIND`), BlurBehind,
/// HostBackdrop, dark mode, and cloaking.
pub fn SetWindowCompositionAttribute(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    data: &WINDOWCOMPOSITIONATTRIBDATA,
) -> bool {
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return false;
    };

    match (data.attrib, data.data) {
        (WINDOWCOMPOSITIONATTRIB::WCA_ACCENT_POLICY, WcaData::AccentPolicy(policy)) => {
            if policy.accent_state == ACCENT_STATE::ACCENT_INVALID_STATE {
                return false;
            }
            win.accent_policy = policy;
            let rect = win.window_rect;
            win.mark_dirty(rect);
            dm.sync_window_visual(hwnd);
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_NCRENDERING_POLICY, WcaData::U32(policy)) => {
            if policy > 2 {
                return false;
            }
            win.nc_rendering_policy = policy;
            let rect = win.window_rect;
            win.mark_dirty(rect);
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_TRANSITIONS_FORCEDISABLED, WcaData::Bool(b)) => {
            win.transitions_force_disabled = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_ALLOW_NCPAINT, WcaData::Bool(b)) => {
            win.allow_nc_paint = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_NONCLIENT_RTL_LAYOUT, WcaData::Bool(b)) => {
            win.nonclient_rtl_layout = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_FORCE_ICONIC_REPRESENTATION, WcaData::Bool(b)) => {
            win.force_iconic_representation = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_HAS_ICONIC_BITMAP, WcaData::Bool(b)) => {
            win.has_iconic_bitmap = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_EXCLUDED_FROM_LIVEPREVIEW, WcaData::Bool(b)) => {
            win.excluded_from_peek = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_DISALLOW_PEEK, WcaData::Bool(b)) => {
            win.disallow_peek = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_CLOAK, WcaData::U32(cloak)) => {
            if cloak != 0 {
                win.cloak_flags |= DWM_CLOAKED_APP;
            } else {
                win.cloak_flags &= !DWM_CLOAKED_APP;
            }
            dm.sync_window_visual(hwnd);
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_CLOAK, WcaData::Bool(cloak)) => {
            if cloak {
                win.cloak_flags |= DWM_CLOAKED_APP;
            } else {
                win.cloak_flags &= !DWM_CLOAKED_APP;
            }
            dm.sync_window_visual(hwnd);
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_FREEZE_REPRESENTATION, WcaData::Bool(b)) => {
            win.freeze_representation = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_PASSIVEUPDATEMODE, WcaData::Bool(b)) => {
            win.passive_update_mode = b;
            true
        }
        (WINDOWCOMPOSITIONATTRIB::WCA_USEDARKMODECOLORS, WcaData::Bool(b)) => {
            win.use_immersive_dark_mode = b;
            let rect = win.window_rect;
            win.mark_dirty(rect);
            true
        }
        _ => false,
    }
}

/// Undocumented `user32!GetWindowCompositionAttribute` counterpart.
pub fn GetWindowCompositionAttribute(
    dm: &CDesktopManager,
    hwnd: HWND,
    attrib: WINDOWCOMPOSITIONATTRIB,
) -> Option<WcaData> {
    let win = dm.windows.get(&hwnd)?;
    match attrib {
        WINDOWCOMPOSITIONATTRIB::WCA_NCRENDERING_ENABLED => {
            Some(WcaData::Bool(win.is_nc_rendering_enabled(dm.composition_enabled)))
        }
        WINDOWCOMPOSITIONATTRIB::WCA_NCRENDERING_POLICY => {
            Some(WcaData::U32(win.nc_rendering_policy))
        }
        WINDOWCOMPOSITIONATTRIB::WCA_CAPTION_BUTTON_BOUNDS => {
            let m = win.compute_metrics(dm.edition, dm.dpi_scale);
            Some(WcaData::Rect(m.caption_button_bounds_window_rel))
        }
        WINDOWCOMPOSITIONATTRIB::WCA_EXTENDED_FRAME_BOUNDS => {
            let m = win.compute_metrics(dm.edition, dm.dpi_scale);
            Some(WcaData::Rect(m.extended_frame_bounds))
        }
        WINDOWCOMPOSITIONATTRIB::WCA_CLOAKED => {
            Some(WcaData::U32(dm.effective_cloaked_flags(hwnd)))
        }
        WINDOWCOMPOSITIONATTRIB::WCA_ACCENT_POLICY => {
            Some(WcaData::AccentPolicy(win.accent_policy))
        }
        WINDOWCOMPOSITIONATTRIB::WCA_USEDARKMODECOLORS => {
            Some(WcaData::Bool(win.use_immersive_dark_mode))
        }
        _ => None,
    }
}
