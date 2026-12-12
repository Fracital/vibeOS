//! `dwmapi.dll` (Desktop Window Manager API) and `uxtheme.dll` (Visual Styles)
//! for vibeOS.
//!
//! - [`DwmApi`]: composition status, blur-behind, glass frame extension,
//!   window attributes (`DWMWA_NCRENDERING_POLICY`, `DWMWA_EXTENDED_FRAME_BOUNDS`,
//!   `DWMWA_USE_IMMERSIVE_DARK_MODE`, `DWMWA_WINDOW_CORNER_PREFERENCE`,
//!   `DWMWA_SYSTEMBACKDROP_TYPE`), composition timing info, and live thumbnails.
//! - [`UxThemeApi`]: theme handle lifecycle, theme metrics/colors/content rects,
//!   and direct RGBA32 rendering of `Luna`, `Aero`, `Fluent`, and `Mica` parts
//!   for `BUTTON`, `WINDOW`, `TASKBAR`, `MENU`, `PROGRESS`, `TAB`, and `SCROLLBAR`.
//!
//! Zero external crate dependencies; compiles cleanly for `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::BTreeMap;

/// Window handle type matching Win32 `HWND`.
pub type Hwnd = u64;
/// Thumbnail handle matching Win32 `HTHUMBNAIL`.
pub type HThumbnail = u64;
/// Theme handle matching Win32 `HTHEME`.
pub type HTheme = u64;

// Standard HRESULTs used by dwmapi and uxtheme.
pub const S_OK: i32 = 0;
pub const E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const E_HANDLE: i32 = -2147024890; // 0x80070006
pub const E_PROP_ID_UNSUPPORTED: i32 = -2147023728; // 0x80070490 (ERROR_NOT_FOUND)
pub const DWM_E_COMPOSITIONDISABLED: i32 = -2144980991; // 0x80263001

// DWM window attribute IDs (DWMWINDOWATTRIBUTE).
pub const DWMWA_NCRENDERING_ENABLED: u32 = 1;
pub const DWMWA_NCRENDERING_POLICY: u32 = 2;
pub const DWMWA_TRANSITIONS_FORCEDISABLED: u32 = 3;
pub const DWMWA_ALLOW_NCPAINT: u32 = 4;
pub const DWMWA_CAPTION_BUTTON_BOUNDS: u32 = 5;
pub const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
pub const DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1: u32 = 19;
pub const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
pub const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
pub const DWMWA_BORDER_COLOR: u32 = 34;
pub const DWMWA_CAPTION_COLOR: u32 = 35;
pub const DWMWA_TEXT_COLOR: u32 = 36;
pub const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;

// DWM_BLURBEHIND flags.
pub const DWM_BB_ENABLE: u32 = 0x0000_0001;
pub const DWM_BB_BLURREGION: u32 = 0x0000_0002;
pub const DWM_BB_TRANSITIONONMAXIMIZED: u32 = 0x0000_0004;

// DWM_THUMBNAIL_PROPERTIES flags.
pub const DWM_TNP_RECTDESTINATION: u32 = 0x0000_0001;
pub const DWM_TNP_RECTSOURCE: u32 = 0x0000_0002;
pub const DWM_TNP_OPACITY: u32 = 0x0000_0004;
pub const DWM_TNP_VISIBLE: u32 = 0x0000_0008;
pub const DWM_TNP_SOURCECLIENTAREAONLY: u32 = 0x0000_0010;

// uxtheme part IDs.
pub const BP_PUSHBUTTON: i32 = 1;
pub const BP_RADIOBUTTON: i32 = 2;
pub const BP_CHECKBOX: i32 = 3;
pub const BP_GROUPBOX: i32 = 4;

pub const PBS_NORMAL: i32 = 1;
pub const PBS_HOT: i32 = 2;
pub const PBS_PRESSED: i32 = 3;
pub const PBS_DISABLED: i32 = 4;
pub const PBS_DEFAULTED: i32 = 5;

pub const WP_CAPTION: i32 = 1;
pub const WP_SMALLCAPTION: i32 = 2;
pub const WP_FRAMELEFT: i32 = 7;
pub const WP_FRAMERIGHT: i32 = 8;
pub const WP_FRAMEBOTTOM: i32 = 9;
pub const WP_MINBUTTON: i32 = 15;
pub const WP_MAXBUTTON: i32 = 17;
pub const WP_CLOSEBUTTON: i32 = 18;

pub const CS_ACTIVE: i32 = 1;
pub const CS_INACTIVE: i32 = 2;
pub const CS_DISABLED: i32 = 3;

pub const TBP_BACKGROUNDBOTTOM: i32 = 1;
pub const TBP_BACKGROUNDTOP: i32 = 2;
pub const TBP_BACKGROUNDLEFT: i32 = 3;
pub const TBP_BACKGROUNDRIGHT: i32 = 4;
pub const TBP_SIZINGBARBOTTOM: i32 = 5;

pub const MENU_BARBACKGROUND: i32 = 7;
pub const MENU_BARITEM: i32 = 8;
pub const MENU_POPUPBACKGROUND: i32 = 9;
pub const MENU_POPUPITEM: i32 = 14;
pub const MENU_POPUPSEPARATOR: i32 = 15;

pub const PP_BAR: i32 = 1;
pub const PP_BARVERT: i32 = 2;
pub const PP_CHUNK: i32 = 3;
pub const PP_CHUNKVERT: i32 = 4;
pub const PP_FILL: i32 = 5;

pub const TABP_TABITEM: i32 = 1;
pub const TABP_TABITEMLEFTEDGE: i32 = 2;
pub const TABP_TABITEMRIGHTEDGE: i32 = 3;
pub const TABP_PANE: i32 = 9;
pub const TABP_BODY: i32 = 10;

pub const SBP_ARROWBTN: i32 = 1;
pub const SBP_THUMBBTNHORZ: i32 = 2;
pub const SBP_THUMBBTNVERT: i32 = 3;
pub const SBP_LOWERTRACKHORZ: i32 = 4;
pub const SBP_UPPERTRACKHORZ: i32 = 5;
pub const SBP_LOWERTRACKVERT: i32 = 6;
pub const SBP_UPPERTRACKVERT: i32 = 7;

// uxtheme color property IDs (TMT_*).
pub const TMT_BORDERCOLOR: i32 = 3801;
pub const TMT_FILLCOLOR: i32 = 3802;
pub const TMT_TEXTCOLOR: i32 = 3803;
pub const TMT_GRADIENTCOLOR1: i32 = 3810;
pub const TMT_GRADIENTCOLOR2: i32 = 3811;
pub const TMT_ACCENTCOLORHINT: i32 = 3823;

/// Rectangle in screen or surface coordinates (matching Win32 `RECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct UiRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl UiRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub fn intersect(&self, other: Self) -> Self {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }

    pub fn inset(&self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left + dx,
            top: self.top + dy,
            right: (self.right - dx).max(self.left + dx),
            bottom: (self.bottom - dy).max(self.top + dy),
        }
    }
}

/// 2D dimensions (matching Win32 `SIZE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct UiSize {
    pub cx: i32,
    pub cy: i32,
}

/// Frame extension margins (matching Win32 `MARGINS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Margins {
    pub cx_left_width: i32,
    pub cx_right_width: i32,
    pub cy_top_height: i32,
    pub cy_bottom_height: i32,
}

impl Margins {
    /// Sheet-of-glass margins (`-1` on all sides).
    pub const fn sheet_of_glass() -> Self {
        Self {
            cx_left_width: -1,
            cx_right_width: -1,
            cy_top_height: -1,
            cy_bottom_height: -1,
        }
    }
}

/// Packed RGBA32 color `[r, g, b, a]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Convert to Win32 `COLORREF` (`0x00BBGGRR`).
    pub const fn to_colorref(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }

    /// Linearly interpolate between `self` and `other` with `t_num / t_den`.
    pub fn lerp(self, other: Self, t_num: i32, t_den: i32) -> Self {
        if t_den <= 0 {
            return self;
        }
        let t = t_num.clamp(0, t_den);
        let inv = t_den - t;
        let mix = |a: u8, b: u8| -> u8 {
            ((a as i32 * inv + b as i32 * t + t_den / 2) / t_den).clamp(0, 255) as u8
        };
        Self {
            r: mix(self.r, other.r),
            g: mix(self.g, other.g),
            b: mix(self.b, other.b),
            a: mix(self.a, other.a),
        }
    }
}

/// Software RGBA32 framebuffer for `DrawThemeBackground`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaSurface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl RgbaSurface {
    /// Allocate a transparent RGBA32 surface.
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        Self {
            width,
            height,
            pixels: vec![0; len],
        }
    }

    /// Read pixel at `(x, y)`.
    pub fn pixel(&self, x: i32, y: i32) -> Option<Rgba> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Some(Rgba::rgba(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ))
    }

    /// Write or alpha-blend a single pixel at `(x, y)`.
    pub fn blend_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 || color.a == 0 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if color.a == 255 {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = 255;
            return;
        }
        let sa = color.a as u32;
        let inv = 255 - sa;
        let dr = self.pixels[idx] as u32;
        let dg = self.pixels[idx + 1] as u32;
        let db = self.pixels[idx + 2] as u32;
        let da = self.pixels[idx + 3] as u32;
        self.pixels[idx] = ((color.r as u32 * sa + dr * inv) / 255) as u8;
        self.pixels[idx + 1] = ((color.g as u32 * sa + dg * inv) / 255) as u8;
        self.pixels[idx + 2] = ((color.b as u32 * sa + db * inv) / 255) as u8;
        self.pixels[idx + 3] = (sa + (da * inv) / 255).min(255) as u8;
    }

    /// Fill a rectangle with a solid RGBA color.
    pub fn fill_rect(&mut self, rect: UiRect, color: Rgba) {
        let clip = rect.intersect(UiRect::new(0, 0, self.width as i32, self.height as i32));
        if clip.is_empty() {
            return;
        }
        for y in clip.top..clip.bottom {
            for x in clip.left..clip.right {
                self.blend_pixel(x, y, color);
            }
        }
    }

    /// Fill a rectangle with a smooth vertical gradient from `top_color` to `bottom_color`.
    pub fn fill_vertical_gradient(&mut self, rect: UiRect, top_color: Rgba, bottom_color: Rgba) {
        let clip = rect.intersect(UiRect::new(0, 0, self.width as i32, self.height as i32));
        if clip.is_empty() {
            return;
        }
        let span = (rect.height() - 1).max(1);
        for y in clip.top..clip.bottom {
            let t = (y - rect.top).clamp(0, span);
            let c = top_color.lerp(bottom_color, t, span);
            for x in clip.left..clip.right {
                self.blend_pixel(x, y, c);
            }
        }
    }

    /// Draw a 1-pixel border around `rect`, optionally skipping corner pixels for rounded styling.
    pub fn draw_border(&mut self, rect: UiRect, color: Rgba, rounded_corners: bool) {
        if rect.is_empty() {
            return;
        }
        let l = rect.left;
        let t = rect.top;
        let r = rect.right - 1;
        let b = rect.bottom - 1;
        let inset = if rounded_corners && rect.width() >= 4 && rect.height() >= 4 {
            1
        } else {
            0
        };
        for x in (l + inset)..=(r - inset) {
            self.blend_pixel(x, t, color);
            self.blend_pixel(x, b, color);
        }
        for y in (t + inset)..=(b - inset) {
            self.blend_pixel(l, y, color);
            self.blend_pixel(r, y, color);
        }
        if inset == 1 {
            // Soft corner pixel for anti-aliased rounded feel.
            let corner = Rgba::rgba(color.r, color.g, color.b, (color.a / 2).max(1));
            self.blend_pixel(l + 1, t + 1, corner);
            self.blend_pixel(r - 1, t + 1, corner);
            self.blend_pixel(l + 1, b - 1, corner);
            self.blend_pixel(r - 1, b - 1, corner);
        }
    }

    /// Count pixels with non-zero alpha (useful for verification).
    pub fn non_zero_pixel_count(&self) -> usize {
        self.pixels.chunks_exact(4).filter(|px| px[3] != 0).count()
    }
}

// ============================================================================
// dwmapi.dll
// ============================================================================

/// `DWMNCRENDERINGPOLICY`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum DwmNcRenderingPolicy {
    UseWindowStyle = 0,
    Disabled = 1,
    Enabled = 2,
}

impl DwmNcRenderingPolicy {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::UseWindowStyle),
            1 => Some(Self::Disabled),
            2 => Some(Self::Enabled),
            _ => None,
        }
    }
}

/// `DWM_WINDOW_CORNER_PREFERENCE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum DwmWindowCornerPreference {
    Default = 0,
    DoNotRound = 1,
    Round = 2,
    RoundSmall = 3,
}

impl DwmWindowCornerPreference {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Default),
            1 => Some(Self::DoNotRound),
            2 => Some(Self::Round),
            3 => Some(Self::RoundSmall),
            _ => None,
        }
    }
}

/// `DWM_SYSTEMBACKDROP_TYPE` (Windows 11 22H2+).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum DwmSystemBackdropType {
    Auto = 0,
    None = 1,
    MainWindow = 2,
    TransientWindow = 3,
    TabbedWindow = 4,
}

impl DwmSystemBackdropType {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Auto),
            1 => Some(Self::None),
            2 => Some(Self::MainWindow),
            3 => Some(Self::TransientWindow),
            4 => Some(Self::TabbedWindow),
            _ => None,
        }
    }
}

/// Typed value for `DwmGetWindowAttribute` and `DwmSetWindowAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmAttributeValue {
    Bool(bool),
    U32(u32),
    Rect(UiRect),
    NcRenderingPolicy(DwmNcRenderingPolicy),
    CornerPreference(DwmWindowCornerPreference),
    BackdropType(DwmSystemBackdropType),
}

/// `DWM_BLURBEHIND` parameters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DwmBlurBehind {
    pub flags: u32,
    pub enable: bool,
    pub blur_region: Option<UiRect>,
    pub transition_on_maximized: bool,
}

/// `DWM_TIMING_INFO` snapshot returned by `DwmGetCompositionTimingInfo`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmTimingInfo {
    pub rate_refresh_num: u32,
    pub rate_refresh_den: u32,
    pub rate_compose_num: u32,
    pub rate_compose_den: u32,
    pub qpc_refresh_period: u64,
    pub c_frame: u64,
    pub c_frames_displayed: u64,
    pub c_frames_dropped: u64,
    pub c_dx_refresh: u32,
    pub qpc_vblank: u64,
}

impl Default for DwmTimingInfo {
    fn default() -> Self {
        Self {
            rate_refresh_num: 60,
            rate_refresh_den: 1,
            rate_compose_num: 60,
            rate_compose_den: 1,
            // 10 MHz QPC / 60 Hz = 166,667 ticks per frame.
            qpc_refresh_period: 166_667,
            c_frame: 1,
            c_frames_displayed: 1,
            c_frames_dropped: 0,
            c_dx_refresh: 1,
            qpc_vblank: 166_667,
        }
    }
}

/// `DWM_THUMBNAIL_PROPERTIES`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmThumbnailProperties {
    pub flags: u32,
    pub destination: UiRect,
    pub source: UiRect,
    pub opacity: u8,
    pub visible: bool,
    pub source_client_area_only: bool,
}

impl Default for DwmThumbnailProperties {
    fn default() -> Self {
        Self {
            flags: 0,
            destination: UiRect::default(),
            source: UiRect::default(),
            opacity: 255,
            visible: true,
            source_client_area_only: false,
        }
    }
}

/// Registered DWM live thumbnail link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmThumbnailRecord {
    pub handle: HThumbnail,
    pub dest_hwnd: Hwnd,
    pub src_hwnd: Hwnd,
    pub props: DwmThumbnailProperties,
}

/// Per-window DWM composition state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmWindowState {
    pub nc_rendering_policy: DwmNcRenderingPolicy,
    pub transitions_force_disabled: bool,
    pub allow_nc_paint: bool,
    pub extended_frame_bounds: UiRect,
    pub immersive_dark_mode: bool,
    pub corner_preference: DwmWindowCornerPreference,
    pub border_color: u32,
    pub caption_color: u32,
    pub text_color: u32,
    pub system_backdrop: DwmSystemBackdropType,
    pub blur_behind: DwmBlurBehind,
    pub frame_margins: Margins,
}

impl Default for DwmWindowState {
    fn default() -> Self {
        Self {
            nc_rendering_policy: DwmNcRenderingPolicy::UseWindowStyle,
            transitions_force_disabled: false,
            allow_nc_paint: false,
            extended_frame_bounds: UiRect::new(0, 0, 800, 600),
            immersive_dark_mode: false,
            corner_preference: DwmWindowCornerPreference::Default,
            border_color: 0xFFFF_FFFF,
            caption_color: 0xFFFF_FFFF,
            text_color: 0xFFFF_FFFF,
            system_backdrop: DwmSystemBackdropType::Auto,
            blur_behind: DwmBlurBehind::default(),
            frame_margins: Margins::default(),
        }
    }
}

/// `dwmapi.dll` runtime state and API surface.
#[derive(Debug)]
pub struct DwmApi {
    composition_enabled: bool,
    timing: DwmTimingInfo,
    windows: BTreeMap<Hwnd, DwmWindowState>,
    next_thumbnail: HThumbnail,
    thumbnails: BTreeMap<HThumbnail, DwmThumbnailRecord>,
}

impl Default for DwmApi {
    fn default() -> Self {
        Self::new()
    }
}

impl DwmApi {
    /// Create a new `DwmApi` instance with desktop composition enabled at 60 Hz.
    pub fn new() -> Self {
        Self {
            composition_enabled: true,
            timing: DwmTimingInfo::default(),
            windows: BTreeMap::new(),
            next_thumbnail: 0x0020_0001,
            thumbnails: BTreeMap::new(),
        }
    }

    /// Enable or disable DWM composition (for classic/XP mode emulation).
    pub fn set_composition_enabled(&mut self, enabled: bool) {
        self.composition_enabled = enabled;
    }

    /// `DwmIsCompositionEnabled`.
    pub fn dwm_is_composition_enabled(&self) -> bool {
        self.composition_enabled
    }

    /// `DwmEnableBlurBehindWindow`.
    pub fn dwm_enable_blur_behind_window(&mut self, hwnd: Hwnd, bb: DwmBlurBehind) -> i32 {
        if hwnd == 0 {
            return E_HANDLE;
        }
        if !self.composition_enabled {
            return DWM_E_COMPOSITIONDISABLED;
        }
        let state = self.windows.entry(hwnd).or_default();
        if (bb.flags & DWM_BB_ENABLE) != 0 {
            state.blur_behind.enable = bb.enable;
        }
        if (bb.flags & DWM_BB_BLURREGION) != 0 {
            state.blur_behind.blur_region = bb.blur_region;
        }
        if (bb.flags & DWM_BB_TRANSITIONONMAXIMIZED) != 0 {
            state.blur_behind.transition_on_maximized = bb.transition_on_maximized;
        }
        state.blur_behind.flags |= bb.flags;
        S_OK
    }

    /// `DwmExtendFrameIntoClientArea`.
    pub fn dwm_extend_frame_into_client_area(&mut self, hwnd: Hwnd, margins: Margins) -> i32 {
        if hwnd == 0 {
            return E_HANDLE;
        }
        if !self.composition_enabled {
            return DWM_E_COMPOSITIONDISABLED;
        }
        let state = self.windows.entry(hwnd).or_default();
        state.frame_margins = margins;
        S_OK
    }

    /// Update the window's extended frame bounds reported by `DWMWA_EXTENDED_FRAME_BOUNDS`.
    pub fn dwm_set_window_bounds(&mut self, hwnd: Hwnd, bounds: UiRect) {
        if hwnd == 0 {
            return;
        }
        self.windows.entry(hwnd).or_default().extended_frame_bounds = bounds;
    }

    /// `DwmGetWindowAttribute`.
    pub fn dwm_get_window_attribute(&self, hwnd: Hwnd, attr: u32) -> Result<DwmAttributeValue, i32> {
        if hwnd == 0 {
            return Err(E_HANDLE);
        }
        let state = self.windows.get(&hwnd).copied().unwrap_or_default();
        match attr {
            DWMWA_NCRENDERING_ENABLED => {
                let enabled = self.composition_enabled
                    && state.nc_rendering_policy != DwmNcRenderingPolicy::Disabled;
                Ok(DwmAttributeValue::Bool(enabled))
            }
            DWMWA_NCRENDERING_POLICY => {
                Ok(DwmAttributeValue::NcRenderingPolicy(state.nc_rendering_policy))
            }
            DWMWA_TRANSITIONS_FORCEDISABLED => {
                Ok(DwmAttributeValue::Bool(state.transitions_force_disabled))
            }
            DWMWA_ALLOW_NCPAINT => Ok(DwmAttributeValue::Bool(state.allow_nc_paint)),
            DWMWA_CAPTION_BUTTON_BOUNDS => {
                let r = state.extended_frame_bounds;
                Ok(DwmAttributeValue::Rect(UiRect::new(
                    (r.right - 138).max(r.left),
                    r.top,
                    r.right,
                    (r.top + 30).min(r.bottom),
                )))
            }
            DWMWA_EXTENDED_FRAME_BOUNDS => {
                Ok(DwmAttributeValue::Rect(state.extended_frame_bounds))
            }
            DWMWA_USE_IMMERSIVE_DARK_MODE | DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 => {
                Ok(DwmAttributeValue::Bool(state.immersive_dark_mode))
            }
            DWMWA_WINDOW_CORNER_PREFERENCE => {
                Ok(DwmAttributeValue::CornerPreference(state.corner_preference))
            }
            DWMWA_BORDER_COLOR => Ok(DwmAttributeValue::U32(state.border_color)),
            DWMWA_CAPTION_COLOR => Ok(DwmAttributeValue::U32(state.caption_color)),
            DWMWA_TEXT_COLOR => Ok(DwmAttributeValue::U32(state.text_color)),
            DWMWA_SYSTEMBACKDROP_TYPE => {
                Ok(DwmAttributeValue::BackdropType(state.system_backdrop))
            }
            _ => Err(E_INVALIDARG),
        }
    }

    /// `DwmSetWindowAttribute`.
    pub fn dwm_set_window_attribute(
        &mut self,
        hwnd: Hwnd,
        attr: u32,
        value: DwmAttributeValue,
    ) -> i32 {
        if hwnd == 0 {
            return E_HANDLE;
        }
        let state = self.windows.entry(hwnd).or_default();
        match attr {
            DWMWA_NCRENDERING_POLICY => match value {
                DwmAttributeValue::NcRenderingPolicy(p) => {
                    state.nc_rendering_policy = p;
                    S_OK
                }
                DwmAttributeValue::U32(raw) => match DwmNcRenderingPolicy::from_u32(raw) {
                    Some(p) => {
                        state.nc_rendering_policy = p;
                        S_OK
                    }
                    None => E_INVALIDARG,
                },
                _ => E_INVALIDARG,
            },
            DWMWA_TRANSITIONS_FORCEDISABLED => match value {
                DwmAttributeValue::Bool(b) => {
                    state.transitions_force_disabled = b;
                    S_OK
                }
                DwmAttributeValue::U32(v) => {
                    state.transitions_force_disabled = v != 0;
                    S_OK
                }
                _ => E_INVALIDARG,
            },
            DWMWA_ALLOW_NCPAINT => match value {
                DwmAttributeValue::Bool(b) => {
                    state.allow_nc_paint = b;
                    S_OK
                }
                DwmAttributeValue::U32(v) => {
                    state.allow_nc_paint = v != 0;
                    S_OK
                }
                _ => E_INVALIDARG,
            },
            DWMWA_EXTENDED_FRAME_BOUNDS => match value {
                DwmAttributeValue::Rect(r) => {
                    state.extended_frame_bounds = r;
                    S_OK
                }
                _ => E_INVALIDARG,
            },
            DWMWA_USE_IMMERSIVE_DARK_MODE | DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 => {
                match value {
                    DwmAttributeValue::Bool(b) => {
                        state.immersive_dark_mode = b;
                        S_OK
                    }
                    DwmAttributeValue::U32(v) => {
                        state.immersive_dark_mode = v != 0;
                        S_OK
                    }
                    _ => E_INVALIDARG,
                }
            }
            DWMWA_WINDOW_CORNER_PREFERENCE => match value {
                DwmAttributeValue::CornerPreference(p) => {
                    state.corner_preference = p;
                    S_OK
                }
                DwmAttributeValue::U32(raw) => match DwmWindowCornerPreference::from_u32(raw) {
                    Some(p) => {
                        state.corner_preference = p;
                        S_OK
                    }
                    None => E_INVALIDARG,
                },
                _ => E_INVALIDARG,
            },
            DWMWA_BORDER_COLOR => match value {
                DwmAttributeValue::U32(c) => {
                    state.border_color = c;
                    S_OK
                }
                _ => E_INVALIDARG,
            },
            DWMWA_CAPTION_COLOR => match value {
                DwmAttributeValue::U32(c) => {
                    state.caption_color = c;
                    S_OK
                }
                _ => E_INVALIDARG,
            },
            DWMWA_TEXT_COLOR => match value {
                DwmAttributeValue::U32(c) => {
                    state.text_color = c;
                    S_OK
                }
                _ => E_INVALIDARG,
            },
            DWMWA_SYSTEMBACKDROP_TYPE => match value {
                DwmAttributeValue::BackdropType(b) => {
                    state.system_backdrop = b;
                    S_OK
                }
                DwmAttributeValue::U32(raw) => match DwmSystemBackdropType::from_u32(raw) {
                    Some(b) => {
                        state.system_backdrop = b;
                        S_OK
                    }
                    None => E_INVALIDARG,
                },
                _ => E_INVALIDARG,
            },
            _ => E_INVALIDARG,
        }
    }

    /// `DwmGetCompositionTimingInfo`.
    pub fn dwm_get_composition_timing_info(
        &self,
        _hwnd: Option<Hwnd>,
    ) -> Result<DwmTimingInfo, i32> {
        if !self.composition_enabled {
            return Err(DWM_E_COMPOSITIONDISABLED);
        }
        Ok(self.timing)
    }

    /// Advance the compositor vblank counter by one frame.
    pub fn advance_frame(&mut self) {
        self.timing.c_frame = self.timing.c_frame.saturating_add(1);
        self.timing.c_frames_displayed = self.timing.c_frames_displayed.saturating_add(1);
        self.timing.c_dx_refresh = self.timing.c_dx_refresh.saturating_add(1);
        self.timing.qpc_vblank = self
            .timing
            .qpc_vblank
            .saturating_add(self.timing.qpc_refresh_period);
    }

    /// `DwmRegisterThumbnail`.
    pub fn dwm_register_thumbnail(
        &mut self,
        dest_hwnd: Hwnd,
        src_hwnd: Hwnd,
    ) -> Result<HThumbnail, i32> {
        if dest_hwnd == 0 || src_hwnd == 0 {
            return Err(E_HANDLE);
        }
        if !self.composition_enabled {
            return Err(DWM_E_COMPOSITIONDISABLED);
        }
        let handle = self.next_thumbnail;
        self.next_thumbnail = self.next_thumbnail.wrapping_add(1);
        let record = DwmThumbnailRecord {
            handle,
            dest_hwnd,
            src_hwnd,
            props: DwmThumbnailProperties::default(),
        };
        self.thumbnails.insert(handle, record);
        Ok(handle)
    }

    /// `DwmUnregisterThumbnail`.
    pub fn dwm_unregister_thumbnail(&mut self, handle: HThumbnail) -> i32 {
        if self.thumbnails.remove(&handle).is_some() {
            S_OK
        } else {
            E_INVALIDARG
        }
    }

    /// `DwmUpdateThumbnailProperties`.
    pub fn dwm_update_thumbnail_properties(
        &mut self,
        handle: HThumbnail,
        props: DwmThumbnailProperties,
    ) -> i32 {
        let Some(record) = self.thumbnails.get_mut(&handle) else {
            return E_INVALIDARG;
        };
        if (props.flags & DWM_TNP_RECTDESTINATION) != 0 {
            record.props.destination = props.destination;
        }
        if (props.flags & DWM_TNP_RECTSOURCE) != 0 {
            record.props.source = props.source;
        }
        if (props.flags & DWM_TNP_OPACITY) != 0 {
            record.props.opacity = props.opacity;
        }
        if (props.flags & DWM_TNP_VISIBLE) != 0 {
            record.props.visible = props.visible;
        }
        if (props.flags & DWM_TNP_SOURCECLIENTAREAONLY) != 0 {
            record.props.source_client_area_only = props.source_client_area_only;
        }
        record.props.flags |= props.flags;
        S_OK
    }

    /// Inspect a registered thumbnail record.
    pub fn thumbnail(&self, handle: HThumbnail) -> Option<&DwmThumbnailRecord> {
        self.thumbnails.get(&handle)
    }

    /// Inspect DWM state for a window.
    pub fn window_state(&self, hwnd: Hwnd) -> Option<&DwmWindowState> {
        self.windows.get(&hwnd)
    }
}

// ============================================================================
// uxtheme.dll
// ============================================================================

/// Visual style family rendered by `UxThemeApi`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualStyle {
    /// Windows XP Luna (Blue gradients, warm orange hover, rounded corners).
    Luna,
    /// Windows Vista/7 Aero (Glass specular top/bottom split, crisp double borders).
    Aero,
    /// Windows 10 Fluent (Flat crisp borders, accent fills, clean geometry).
    Fluent,
    /// Windows 11 Mica (Soft translucent tint, subtle 1px hairline, rounded corners).
    Mica,
}

/// Supported `uxtheme` control classes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ThemeClass {
    Button,
    Window,
    Taskbar,
    Menu,
    Progress,
    Tab,
    Scrollbar,
}

impl ThemeClass {
    /// Parse a `;`-separated Win32 theme class list (for example `"EXPLORER::BUTTON;BUTTON"`).
    pub fn parse_list(class_list: &str) -> Option<Self> {
        for raw_entry in class_list.split(';') {
            let trimmed = raw_entry.trim();
            if trimmed.is_empty() {
                continue;
            }
            // Strip optional subclass prefix like "EXPLORER::" or "DARKMODE_EXPLORER::".
            let base = trimmed
                .rsplit("::")
                .next()
                .unwrap_or(trimmed)
                .to_ascii_uppercase();
            let parsed = match base.as_str() {
                "BUTTON" => Some(Self::Button),
                "WINDOW" => Some(Self::Window),
                "TASKBAR" | "TASKBAND" | "TRAYNOTIFY" => Some(Self::Taskbar),
                "MENU" => Some(Self::Menu),
                "PROGRESS" => Some(Self::Progress),
                "TAB" => Some(Self::Tab),
                "SCROLLBAR" => Some(Self::Scrollbar),
                _ => None,
            };
            if parsed.is_some() {
                return parsed;
            }
        }
        None
    }
}

/// `THEMESIZE` enumeration for `GetThemePartSize`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeSize {
    Min = 0,
    True = 1,
    Draw = 2,
}

#[derive(Debug, Clone, Copy)]
struct ThemePalette {
    fill_top: Rgba,
    fill_bottom: Rgba,
    hot_top: Rgba,
    hot_bottom: Rgba,
    pressed_top: Rgba,
    pressed_bottom: Rgba,
    border: Rgba,
    border_hot: Rgba,
    text: Rgba,
    accent: Rgba,
    caption_active_top: Rgba,
    caption_active_bottom: Rgba,
    caption_inactive_top: Rgba,
    caption_inactive_bottom: Rgba,
    taskbar_top: Rgba,
    taskbar_bottom: Rgba,
    menu_bg: Rgba,
    menu_hot: Rgba,
    progress_track: Rgba,
    progress_fill_top: Rgba,
    progress_fill_bottom: Rgba,
    rounded: bool,
    specular_split: bool,
}

fn palette_for(style: VisualStyle, dark: bool) -> ThemePalette {
    match (style, dark) {
        (VisualStyle::Luna, _) => ThemePalette {
            fill_top: Rgba::rgb(255, 255, 255),
            fill_bottom: Rgba::rgb(214, 208, 197),
            hot_top: Rgba::rgb(255, 240, 207),
            hot_bottom: Rgba::rgb(253, 216, 137),
            pressed_top: Rgba::rgb(209, 204, 192),
            pressed_bottom: Rgba::rgb(232, 229, 220),
            border: Rgba::rgb(0, 60, 116),
            border_hot: Rgba::rgb(229, 151, 0),
            text: Rgba::rgb(0, 0, 0),
            accent: Rgba::rgb(49, 106, 197),
            caption_active_top: Rgba::rgb(0, 88, 238),
            caption_active_bottom: Rgba::rgb(53, 147, 255),
            caption_inactive_top: Rgba::rgb(118, 151, 231),
            caption_inactive_bottom: Rgba::rgb(126, 158, 227),
            taskbar_top: Rgba::rgb(36, 94, 219),
            taskbar_bottom: Rgba::rgb(25, 65, 165),
            menu_bg: Rgba::rgb(255, 255, 255),
            menu_hot: Rgba::rgb(49, 106, 197),
            progress_track: Rgba::rgb(236, 233, 216),
            progress_fill_top: Rgba::rgb(96, 218, 96),
            progress_fill_bottom: Rgba::rgb(40, 184, 40),
            rounded: true,
            specular_split: false,
        },
        (VisualStyle::Aero, _) => ThemePalette {
            fill_top: Rgba::rgb(242, 242, 242),
            fill_bottom: Rgba::rgb(207, 207, 207),
            hot_top: Rgba::rgb(234, 246, 253),
            hot_bottom: Rgba::rgb(167, 217, 245),
            pressed_top: Rgba::rgb(229, 244, 252),
            pressed_bottom: Rgba::rgb(104, 179, 219),
            border: Rgba::rgb(112, 112, 112),
            border_hot: Rgba::rgb(60, 127, 177),
            text: Rgba::rgb(0, 0, 0),
            accent: Rgba::rgb(51, 153, 255),
            caption_active_top: Rgba::rgba(185, 209, 234, 230),
            caption_active_bottom: Rgba::rgba(140, 176, 214, 230),
            caption_inactive_top: Rgba::rgba(215, 228, 242, 215),
            caption_inactive_bottom: Rgba::rgba(191, 205, 219, 215),
            taskbar_top: Rgba::rgba(36, 54, 72, 224),
            taskbar_bottom: Rgba::rgba(18, 30, 44, 236),
            menu_bg: Rgba::rgb(240, 240, 240),
            menu_hot: Rgba::rgb(213, 235, 253),
            progress_track: Rgba::rgb(230, 230, 230),
            progress_fill_top: Rgba::rgb(160, 240, 160),
            progress_fill_bottom: Rgba::rgb(6, 176, 37),
            rounded: true,
            specular_split: true,
        },
        (VisualStyle::Fluent, false) => ThemePalette {
            fill_top: Rgba::rgb(225, 225, 225),
            fill_bottom: Rgba::rgb(225, 225, 225),
            hot_top: Rgba::rgb(229, 241, 251),
            hot_bottom: Rgba::rgb(229, 241, 251),
            pressed_top: Rgba::rgb(204, 228, 247),
            pressed_bottom: Rgba::rgb(204, 228, 247),
            border: Rgba::rgb(173, 173, 173),
            border_hot: Rgba::rgb(0, 120, 215),
            text: Rgba::rgb(0, 0, 0),
            accent: Rgba::rgb(0, 120, 215),
            caption_active_top: Rgba::rgb(255, 255, 255),
            caption_active_bottom: Rgba::rgb(255, 255, 255),
            caption_inactive_top: Rgba::rgb(243, 243, 243),
            caption_inactive_bottom: Rgba::rgb(243, 243, 243),
            taskbar_top: Rgba::rgba(238, 238, 238, 245),
            taskbar_bottom: Rgba::rgba(238, 238, 238, 245),
            menu_bg: Rgba::rgb(242, 242, 242),
            menu_hot: Rgba::rgb(218, 218, 218),
            progress_track: Rgba::rgb(230, 230, 230),
            progress_fill_top: Rgba::rgb(0, 120, 215),
            progress_fill_bottom: Rgba::rgb(0, 120, 215),
            rounded: false,
            specular_split: false,
        },
        (VisualStyle::Fluent, true) => ThemePalette {
            fill_top: Rgba::rgb(51, 51, 51),
            fill_bottom: Rgba::rgb(51, 51, 51),
            hot_top: Rgba::rgb(69, 69, 69),
            hot_bottom: Rgba::rgb(69, 69, 69),
            pressed_top: Rgba::rgb(102, 102, 102),
            pressed_bottom: Rgba::rgb(102, 102, 102),
            border: Rgba::rgb(102, 102, 102),
            border_hot: Rgba::rgb(0, 120, 215),
            text: Rgba::rgb(255, 255, 255),
            accent: Rgba::rgb(0, 120, 215),
            caption_active_top: Rgba::rgb(31, 31, 31),
            caption_active_bottom: Rgba::rgb(31, 31, 31),
            caption_inactive_top: Rgba::rgb(43, 43, 43),
            caption_inactive_bottom: Rgba::rgb(43, 43, 43),
            taskbar_top: Rgba::rgba(16, 16, 16, 245),
            taskbar_bottom: Rgba::rgba(16, 16, 16, 245),
            menu_bg: Rgba::rgb(43, 43, 43),
            menu_hot: Rgba::rgb(65, 65, 65),
            progress_track: Rgba::rgb(58, 58, 58),
            progress_fill_top: Rgba::rgb(0, 120, 215),
            progress_fill_bottom: Rgba::rgb(0, 120, 215),
            rounded: false,
            specular_split: false,
        },
        (VisualStyle::Mica, false) => ThemePalette {
            fill_top: Rgba::rgba(251, 251, 251, 242),
            fill_bottom: Rgba::rgba(243, 243, 243, 242),
            hot_top: Rgba::rgba(246, 246, 246, 246),
            hot_bottom: Rgba::rgba(238, 238, 238, 246),
            pressed_top: Rgba::rgba(234, 234, 234, 246),
            pressed_bottom: Rgba::rgba(229, 229, 229, 246),
            border: Rgba::rgba(0, 0, 0, 36),
            border_hot: Rgba::rgb(0, 103, 192),
            text: Rgba::rgb(26, 26, 26),
            accent: Rgba::rgb(0, 103, 192),
            caption_active_top: Rgba::rgba(243, 243, 243, 236),
            caption_active_bottom: Rgba::rgba(238, 242, 247, 236),
            caption_inactive_top: Rgba::rgba(248, 248, 248, 230),
            caption_inactive_bottom: Rgba::rgba(245, 245, 245, 230),
            taskbar_top: Rgba::rgba(238, 244, 249, 226),
            taskbar_bottom: Rgba::rgba(238, 244, 249, 236),
            menu_bg: Rgba::rgba(249, 249, 249, 242),
            menu_hot: Rgba::rgba(0, 0, 0, 16),
            progress_track: Rgba::rgba(0, 0, 0, 24),
            progress_fill_top: Rgba::rgb(0, 103, 192),
            progress_fill_bottom: Rgba::rgb(0, 90, 170),
            rounded: true,
            specular_split: false,
        },
        (VisualStyle::Mica, true) => ThemePalette {
            fill_top: Rgba::rgba(45, 45, 45, 240),
            fill_bottom: Rgba::rgba(41, 41, 41, 240),
            hot_top: Rgba::rgba(54, 54, 54, 245),
            hot_bottom: Rgba::rgba(50, 50, 50, 245),
            pressed_top: Rgba::rgba(39, 39, 39, 245),
            pressed_bottom: Rgba::rgba(36, 36, 36, 245),
            border: Rgba::rgba(255, 255, 255, 28),
            border_hot: Rgba::rgb(96, 205, 255),
            text: Rgba::rgb(255, 255, 255),
            accent: Rgba::rgb(96, 205, 255),
            caption_active_top: Rgba::rgba(32, 32, 32, 236),
            caption_active_bottom: Rgba::rgba(36, 40, 46, 236),
            caption_inactive_top: Rgba::rgba(32, 32, 32, 224),
            caption_inactive_bottom: Rgba::rgba(32, 32, 32, 224),
            taskbar_top: Rgba::rgba(28, 32, 38, 230),
            taskbar_bottom: Rgba::rgba(24, 28, 34, 240),
            menu_bg: Rgba::rgba(44, 44, 44, 244),
            menu_hot: Rgba::rgba(255, 255, 255, 18),
            progress_track: Rgba::rgba(255, 255, 255, 28),
            progress_fill_top: Rgba::rgb(96, 205, 255),
            progress_fill_bottom: Rgba::rgb(76, 194, 255),
            rounded: true,
            specular_split: false,
        },
    }
}

#[derive(Debug, Clone, Copy)]
struct OpenThemeEntry {
    hwnd: Hwnd,
    class: ThemeClass,
}

/// `uxtheme.dll` Visual Styles engine.
#[derive(Debug)]
pub struct UxThemeApi {
    style: VisualStyle,
    dark_mode: bool,
    theme_active: bool,
    app_themed: bool,
    next_htheme: HTheme,
    open_themes: BTreeMap<HTheme, OpenThemeEntry>,
}

impl Default for UxThemeApi {
    fn default() -> Self {
        Self::new(VisualStyle::Aero)
    }
}

impl UxThemeApi {
    /// Create a new `UxThemeApi` configured for `style`.
    pub fn new(style: VisualStyle) -> Self {
        Self {
            style,
            dark_mode: false,
            theme_active: true,
            app_themed: true,
            next_htheme: 0x0030_0001,
            open_themes: BTreeMap::new(),
        }
    }

    pub fn visual_style(&self) -> VisualStyle {
        self.style
    }

    pub fn set_visual_style(&mut self, style: VisualStyle) {
        self.style = style;
    }

    pub fn set_dark_mode(&mut self, dark: bool) {
        self.dark_mode = dark;
    }

    pub fn set_theme_active(&mut self, active: bool) {
        self.theme_active = active;
    }

    pub fn set_app_themed(&mut self, themed: bool) {
        self.app_themed = themed;
    }

    /// `IsThemeActive`.
    pub fn is_theme_active(&self) -> bool {
        self.theme_active
    }

    /// `IsAppThemed`.
    pub fn is_app_themed(&self) -> bool {
        self.theme_active && self.app_themed
    }

    /// `OpenThemeData`.
    pub fn open_theme_data(&mut self, hwnd: Hwnd, class_list: &str) -> Option<HTheme> {
        if !self.is_app_themed() {
            return None;
        }
        let class = ThemeClass::parse_list(class_list)?;
        let h = self.next_htheme;
        self.next_htheme = self.next_htheme.wrapping_add(1);
        self.open_themes
            .insert(h, OpenThemeEntry { hwnd, class });
        Some(h)
    }

    /// `CloseThemeData`.
    pub fn close_theme_data(&mut self, htheme: HTheme) -> i32 {
        if self.open_themes.remove(&htheme).is_some() {
            S_OK
        } else {
            E_HANDLE
        }
    }

    /// Inspect the class and hwnd bound to an open `HTHEME`.
    pub fn theme_info(&self, htheme: HTheme) -> Option<(Hwnd, ThemeClass)> {
        self.open_themes.get(&htheme).map(|e| (e.hwnd, e.class))
    }

    /// `GetThemeColor`: returns Win32 `COLORREF` (`0x00BBGGRR`).
    pub fn get_theme_color(
        &self,
        htheme: HTheme,
        part_id: i32,
        state_id: i32,
        prop_id: i32,
    ) -> Result<u32, i32> {
        let entry = self.open_themes.get(&htheme).ok_or(E_HANDLE)?;
        let pal = palette_for(self.style, self.dark_mode);
        let color = match prop_id {
            TMT_BORDERCOLOR => {
                if state_id == PBS_HOT || state_id == PBS_DEFAULTED {
                    pal.border_hot
                } else {
                    pal.border
                }
            }
            TMT_FILLCOLOR => match entry.class {
                ThemeClass::Window => {
                    if state_id == CS_INACTIVE {
                        pal.caption_inactive_top
                    } else {
                        pal.caption_active_top
                    }
                }
                ThemeClass::Taskbar => pal.taskbar_top,
                ThemeClass::Menu => {
                    if part_id == MENU_POPUPITEM && state_id == 2 {
                        pal.menu_hot
                    } else {
                        pal.menu_bg
                    }
                }
                ThemeClass::Progress => {
                    if part_id == PP_CHUNK || part_id == PP_FILL {
                        pal.progress_fill_top
                    } else {
                        pal.progress_track
                    }
                }
                _ => match state_id {
                    PBS_HOT => pal.hot_top,
                    PBS_PRESSED => pal.pressed_top,
                    _ => pal.fill_top,
                },
            },
            TMT_TEXTCOLOR => pal.text,
            TMT_GRADIENTCOLOR1 => match entry.class {
                ThemeClass::Window => pal.caption_active_top,
                ThemeClass::Taskbar => pal.taskbar_top,
                ThemeClass::Progress => pal.progress_fill_top,
                _ => pal.fill_top,
            },
            TMT_GRADIENTCOLOR2 => match entry.class {
                ThemeClass::Window => pal.caption_active_bottom,
                ThemeClass::Taskbar => pal.taskbar_bottom,
                ThemeClass::Progress => pal.progress_fill_bottom,
                _ => pal.fill_bottom,
            },
            TMT_ACCENTCOLORHINT => pal.accent,
            _ => return Err(E_PROP_ID_UNSUPPORTED),
        };
        Ok(color.to_colorref())
    }

    /// `GetThemePartSize`.
    pub fn get_theme_part_size(
        &self,
        htheme: HTheme,
        part_id: i32,
        _state_id: i32,
        size_type: ThemeSize,
    ) -> Result<UiSize, i32> {
        let entry = self.open_themes.get(&htheme).ok_or(E_HANDLE)?;
        let base = match (entry.class, part_id) {
            (ThemeClass::Button, BP_CHECKBOX | BP_RADIOBUTTON) => UiSize { cx: 13, cy: 13 },
            (ThemeClass::Button, _) => UiSize { cx: 75, cy: 23 },
            (ThemeClass::Window, WP_CAPTION) => UiSize { cx: 120, cy: 30 },
            (ThemeClass::Window, WP_SMALLCAPTION) => UiSize { cx: 100, cy: 22 },
            (ThemeClass::Window, WP_MINBUTTON | WP_MAXBUTTON | WP_CLOSEBUTTON) => {
                UiSize { cx: 28, cy: 21 }
            }
            (ThemeClass::Window, _) => UiSize { cx: 8, cy: 8 },
            (ThemeClass::Taskbar, _) => UiSize { cx: 128, cy: 36 },
            (ThemeClass::Menu, MENU_POPUPSEPARATOR) => UiSize { cx: 120, cy: 6 },
            (ThemeClass::Menu, _) => UiSize { cx: 120, cy: 24 },
            (ThemeClass::Progress, PP_CHUNK | PP_FILL) => UiSize { cx: 8, cy: 16 },
            (ThemeClass::Progress, _) => UiSize { cx: 150, cy: 20 },
            (ThemeClass::Tab, TABP_TABITEM | TABP_TABITEMLEFTEDGE | TABP_TABITEMRIGHTEDGE) => {
                UiSize { cx: 64, cy: 24 }
            }
            (ThemeClass::Tab, _) => UiSize { cx: 200, cy: 140 },
            (ThemeClass::Scrollbar, SBP_ARROWBTN) => UiSize { cx: 17, cy: 17 },
            (ThemeClass::Scrollbar, _) => UiSize { cx: 17, cy: 34 },
        };
        let adjusted = match size_type {
            ThemeSize::Min => UiSize {
                cx: (base.cx / 2).max(4),
                cy: (base.cy / 2).max(4),
            },
            ThemeSize::True | ThemeSize::Draw => base,
        };
        Ok(adjusted)
    }

    /// `GetThemeBackgroundContentRect`: compute interior content rectangle inside borders.
    pub fn get_theme_background_content_rect(
        &self,
        htheme: HTheme,
        part_id: i32,
        _state_id: i32,
        bounding_rect: UiRect,
    ) -> Result<UiRect, i32> {
        let entry = self.open_themes.get(&htheme).ok_or(E_HANDLE)?;
        let (dx, dy) = match (entry.class, part_id) {
            (ThemeClass::Button, BP_GROUPBOX) => (4, 8),
            (ThemeClass::Button, _) => (3, 3),
            (ThemeClass::Window, WP_CAPTION | WP_SMALLCAPTION) => (6, 4),
            (ThemeClass::Window, _) => (2, 2),
            (ThemeClass::Taskbar, _) => (2, 2),
            (ThemeClass::Menu, MENU_POPUPSEPARATOR) => (2, 1),
            (ThemeClass::Menu, _) => (4, 2),
            (ThemeClass::Progress, _) => (2, 2),
            (ThemeClass::Tab, TABP_PANE | TABP_BODY) => (4, 4),
            (ThemeClass::Tab, _) => (4, 3),
            (ThemeClass::Scrollbar, _) => (1, 1),
        };
        Ok(bounding_rect.inset(dx, dy))
    }

    /// `DrawThemeBackground`: render a themed part directly into an RGBA32 surface.
    pub fn draw_theme_background(
        &self,
        htheme: HTheme,
        surface: &mut RgbaSurface,
        part_id: i32,
        state_id: i32,
        rect: UiRect,
        clip_rect: Option<UiRect>,
    ) -> i32 {
        let Some(entry) = self.open_themes.get(&htheme) else {
            return E_HANDLE;
        };
        let draw_rect = match clip_rect {
            Some(c) => rect.intersect(c),
            None => rect,
        };
        if draw_rect.is_empty() {
            return S_OK;
        }
        let pal = palette_for(self.style, self.dark_mode);
        match entry.class {
            ThemeClass::Button => self.draw_button(surface, part_id, state_id, draw_rect, &pal),
            ThemeClass::Window => self.draw_window(surface, part_id, state_id, draw_rect, &pal),
            ThemeClass::Taskbar => self.draw_taskbar(surface, part_id, draw_rect, &pal),
            ThemeClass::Menu => self.draw_menu(surface, part_id, state_id, draw_rect, &pal),
            ThemeClass::Progress => self.draw_progress(surface, part_id, draw_rect, &pal),
            ThemeClass::Tab => self.draw_tab(surface, part_id, state_id, draw_rect, &pal),
            ThemeClass::Scrollbar => {
                self.draw_scrollbar(surface, part_id, state_id, draw_rect, &pal)
            }
        }
        S_OK
    }

    fn fill_glossy_or_gradient(
        &self,
        surface: &mut RgbaSurface,
        rect: UiRect,
        top: Rgba,
        bottom: Rgba,
        specular_split: bool,
    ) {
        if specular_split && rect.height() >= 4 {
            let mid = rect.top + rect.height() / 2;
            let upper_bottom = top.lerp(bottom, 1, 3);
            let lower_top = bottom.lerp(top, 1, 5);
            surface.fill_vertical_gradient(
                UiRect::new(rect.left, rect.top, rect.right, mid),
                top,
                upper_bottom,
            );
            surface.fill_vertical_gradient(
                UiRect::new(rect.left, mid, rect.right, rect.bottom),
                lower_top,
                bottom,
            );
        } else {
            surface.fill_vertical_gradient(rect, top, bottom);
        }
    }

    fn draw_button(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        state_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        if part_id == BP_GROUPBOX {
            surface.draw_border(rect, pal.border, pal.rounded);
            return;
        }
        let (top, bot, border) = match state_id {
            PBS_HOT => (pal.hot_top, pal.hot_bottom, pal.border_hot),
            PBS_PRESSED => (pal.pressed_top, pal.pressed_bottom, pal.border_hot),
            PBS_DISABLED => (
                Rgba::rgba(pal.fill_top.r, pal.fill_top.g, pal.fill_top.b, 160),
                Rgba::rgba(pal.fill_bottom.r, pal.fill_bottom.g, pal.fill_bottom.b, 160),
                Rgba::rgba(pal.border.r, pal.border.g, pal.border.b, 140),
            ),
            PBS_DEFAULTED => (pal.fill_top, pal.fill_bottom, pal.accent),
            _ => (pal.fill_top, pal.fill_bottom, pal.border),
        };
        self.fill_glossy_or_gradient(surface, rect.inset(1, 1), top, bot, pal.specular_split);
        surface.draw_border(rect, border, pal.rounded);

        if part_id == BP_CHECKBOX && state_id >= 5 {
            // Checked state indicator inside checkbox box.
            let inner = rect.inset(3, 3);
            surface.fill_rect(inner, pal.accent);
        } else if part_id == BP_RADIOBUTTON && state_id >= 5 {
            let inner = rect.inset(4, 4);
            surface.fill_rect(inner, pal.accent);
        } else if self.style == VisualStyle::Luna && state_id == PBS_HOT {
            // Luna signature warm orange inner rim on hover.
            surface.draw_border(rect.inset(1, 1), Rgba::rgb(253, 216, 137), false);
        }
    }

    fn draw_window(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        state_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        match part_id {
            WP_CLOSEBUTTON => {
                let (top, bot) = if state_id == PBS_HOT || state_id == PBS_PRESSED {
                    (Rgba::rgb(232, 17, 35), Rgba::rgb(196, 20, 32))
                } else if self.style == VisualStyle::Luna || self.style == VisualStyle::Aero {
                    (Rgba::rgb(224, 92, 74), Rgba::rgb(184, 52, 36))
                } else {
                    (pal.caption_active_top, pal.caption_active_bottom)
                };
                self.fill_glossy_or_gradient(surface, rect, top, bot, pal.specular_split);
                surface.draw_border(rect, pal.border, pal.rounded);
            }
            WP_MINBUTTON | WP_MAXBUTTON => {
                let (top, bot) = if state_id == PBS_HOT {
                    (pal.hot_top, pal.hot_bottom)
                } else {
                    (pal.fill_top, pal.fill_bottom)
                };
                self.fill_glossy_or_gradient(surface, rect, top, bot, pal.specular_split);
                surface.draw_border(rect, pal.border, pal.rounded);
            }
            WP_FRAMELEFT | WP_FRAMERIGHT | WP_FRAMEBOTTOM => {
                let c = if state_id == CS_INACTIVE {
                    pal.caption_inactive_bottom
                } else {
                    pal.caption_active_bottom
                };
                surface.fill_rect(rect, c);
                surface.draw_border(rect, pal.border, false);
            }
            _ => {
                let (top, bot) = if state_id == CS_INACTIVE {
                    (pal.caption_inactive_top, pal.caption_inactive_bottom)
                } else {
                    (pal.caption_active_top, pal.caption_active_bottom)
                };
                self.fill_glossy_or_gradient(surface, rect, top, bot, pal.specular_split);
                surface.draw_border(rect, pal.border, pal.rounded);
            }
        }
    }

    fn draw_taskbar(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        self.fill_glossy_or_gradient(
            surface,
            rect,
            pal.taskbar_top,
            pal.taskbar_bottom,
            pal.specular_split,
        );
        // Top highlight edge separating desktop from taskbar.
        let edge_y = if part_id == TBP_BACKGROUNDTOP {
            rect.bottom - 1
        } else {
            rect.top
        };
        let highlight = Rgba::rgba(255, 255, 255, 72);
        for x in rect.left..rect.right {
            surface.blend_pixel(x, edge_y, highlight);
        }
    }

    fn draw_menu(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        state_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        match part_id {
            MENU_POPUPSEPARATOR => {
                surface.fill_rect(rect, pal.menu_bg);
                let mid_y = rect.top + rect.height() / 2;
                for x in (rect.left + 2)..(rect.right - 2) {
                    surface.blend_pixel(x, mid_y, pal.border);
                }
            }
            MENU_POPUPITEM | MENU_BARITEM => {
                let bg = if state_id == 2 || state_id == 3 {
                    pal.menu_hot
                } else {
                    pal.menu_bg
                };
                surface.fill_rect(rect, bg);
                if state_id == 2 {
                    surface.draw_border(rect, pal.border_hot, pal.rounded);
                }
            }
            _ => {
                surface.fill_rect(rect, pal.menu_bg);
                surface.draw_border(rect, pal.border, pal.rounded);
            }
        }
    }

    fn draw_progress(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        match part_id {
            PP_CHUNK | PP_CHUNKVERT | PP_FILL => {
                self.fill_glossy_or_gradient(
                    surface,
                    rect,
                    pal.progress_fill_top,
                    pal.progress_fill_bottom,
                    pal.specular_split,
                );
            }
            _ => {
                surface.fill_rect(rect, pal.progress_track);
                surface.draw_border(rect, pal.border, pal.rounded);
            }
        }
    }

    fn draw_tab(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        state_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        match part_id {
            TABP_PANE | TABP_BODY => {
                surface.fill_rect(rect, pal.menu_bg);
                surface.draw_border(rect, pal.border, false);
            }
            _ => {
                let (top, bot) = match state_id {
                    2 => (pal.hot_top, pal.hot_bottom),
                    3 => (pal.menu_bg, pal.menu_bg), // Selected tab blends into pane.
                    _ => (pal.fill_top, pal.fill_bottom),
                };
                self.fill_glossy_or_gradient(surface, rect.inset(1, 1), top, bot, pal.specular_split);
                surface.draw_border(rect, pal.border, pal.rounded);
                if state_id == 3 {
                    // Accent strip along top edge for active tab in Fluent/Mica/Luna.
                    let strip = UiRect::new(rect.left + 1, rect.top, rect.right - 1, rect.top + 2);
                    surface.fill_rect(strip, pal.accent);
                }
            }
        }
    }

    fn draw_scrollbar(
        &self,
        surface: &mut RgbaSurface,
        part_id: i32,
        state_id: i32,
        rect: UiRect,
        pal: &ThemePalette,
    ) {
        match part_id {
            SBP_LOWERTRACKHORZ | SBP_UPPERTRACKHORZ | SBP_LOWERTRACKVERT | SBP_UPPERTRACKVERT => {
                surface.fill_rect(rect, pal.progress_track);
            }
            _ => {
                let (top, bot) = match state_id {
                    2 => (pal.hot_top, pal.hot_bottom),
                    3 => (pal.pressed_top, pal.pressed_bottom),
                    _ => (pal.fill_top, pal.fill_bottom),
                };
                self.fill_glossy_or_gradient(surface, rect.inset(1, 1), top, bot, pal.specular_split);
                surface.draw_border(rect, pal.border, pal.rounded);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dwm_attributes_blur_margins_timing_and_thumbnails() {
        let mut dwm = DwmApi::new();
        let hwnd = 0x5001;
        let src_hwnd = 0x5002;
        assert!(dwm.dwm_is_composition_enabled());

        assert_eq!(
            dwm.dwm_enable_blur_behind_window(
                hwnd,
                DwmBlurBehind {
                    flags: DWM_BB_ENABLE | DWM_BB_TRANSITIONONMAXIMIZED,
                    enable: true,
                    blur_region: None,
                    transition_on_maximized: true,
                }
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_extend_frame_into_client_area(hwnd, Margins::sheet_of_glass()),
            S_OK
        );

        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_NCRENDERING_POLICY,
                DwmAttributeValue::NcRenderingPolicy(DwmNcRenderingPolicy::Enabled)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmAttributeValue::Bool(true)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DwmAttributeValue::CornerPreference(DwmWindowCornerPreference::Round)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttributeValue::BackdropType(DwmSystemBackdropType::MainWindow)
            ),
            S_OK
        );
        let bounds = UiRect::new(100, 50, 900, 650);
        dwm.dwm_set_window_bounds(hwnd, bounds);

        assert_eq!(
            dwm.dwm_get_window_attribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS),
            Ok(DwmAttributeValue::Rect(bounds))
        );
        assert_eq!(
            dwm.dwm_get_window_attribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE),
            Ok(DwmAttributeValue::Bool(true))
        );
        assert_eq!(
            dwm.dwm_get_window_attribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE),
            Ok(DwmAttributeValue::CornerPreference(
                DwmWindowCornerPreference::Round
            ))
        );
        assert_eq!(
            dwm.dwm_get_window_attribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE),
            Ok(DwmAttributeValue::BackdropType(
                DwmSystemBackdropType::MainWindow
            ))
        );

        let t0 = dwm.dwm_get_composition_timing_info(Some(hwnd)).unwrap();
        dwm.advance_frame();
        let t1 = dwm.dwm_get_composition_timing_info(None).unwrap();
        assert_eq!(t1.c_frame, t0.c_frame + 1);

        let thumb = dwm.dwm_register_thumbnail(hwnd, src_hwnd).unwrap();
        assert_eq!(
            dwm.dwm_update_thumbnail_properties(
                thumb,
                DwmThumbnailProperties {
                    flags: DWM_TNP_RECTDESTINATION | DWM_TNP_OPACITY | DWM_TNP_VISIBLE,
                    destination: UiRect::new(10, 10, 210, 130),
                    source: UiRect::default(),
                    opacity: 200,
                    visible: true,
                    source_client_area_only: false,
                }
            ),
            S_OK
        );
        let rec = dwm.thumbnail(thumb).unwrap();
        assert_eq!(rec.props.opacity, 200);
        assert_eq!(rec.props.destination, UiRect::new(10, 10, 210, 130));
        assert_eq!(dwm.dwm_unregister_thumbnail(thumb), S_OK);
    }

    #[test]
    fn uxtheme_renders_all_styles_and_classes() {
        let classes = [
            ("BUTTON", BP_PUSHBUTTON, PBS_HOT),
            ("WINDOW", WP_CAPTION, CS_ACTIVE),
            ("TASKBAR", TBP_BACKGROUNDBOTTOM, 1),
            ("MENU", MENU_POPUPITEM, 2),
            ("PROGRESS", PP_FILL, 1),
            ("TAB", TABP_TABITEM, 3),
            ("SCROLLBAR", SBP_THUMBBTNVERT, 2),
        ];

        for style in [
            VisualStyle::Luna,
            VisualStyle::Aero,
            VisualStyle::Fluent,
            VisualStyle::Mica,
        ] {
            let mut ux = UxThemeApi::new(style);
            assert!(ux.is_theme_active());
            assert!(ux.is_app_themed());

            for &(class_name, part, state) in &classes {
                let ht = ux.open_theme_data(0x1234, class_name).expect(class_name);
                let color = ux
                    .get_theme_color(ht, part, state, TMT_FILLCOLOR)
                    .expect("fill color");
                let _ = color;
                let sz = ux
                    .get_theme_part_size(ht, part, state, ThemeSize::True)
                    .expect("part size");
                assert!(sz.cx > 0 && sz.cy > 0);
                let bounds = UiRect::new(4, 4, 84, 36);
                let content = ux
                    .get_theme_background_content_rect(ht, part, state, bounds)
                    .expect("content rect");
                assert!(content.left >= bounds.left && content.right <= bounds.right);

                let mut surf = RgbaSurface::new(96, 48);
                assert_eq!(
                    ux.draw_theme_background(ht, &mut surf, part, state, bounds, None),
                    S_OK
                );
                assert!(
                    surf.non_zero_pixel_count() > 200,
                    "style={style:?} class={class_name} drew too few pixels"
                );
                assert_eq!(ux.close_theme_data(ht), S_OK);
            }
        }
    }
}
