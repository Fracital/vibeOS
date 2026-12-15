//! Clean-room 1:1 Rust implementation of the `dwmapi.dll` Win32 API surface
//! across Windows Vista, Windows 7, Windows 8.1, Windows 10, and Windows 11.
//!
//! Zero external crate dependencies and `#![forbid(unsafe_code)]`.

#![allow(non_camel_case_types, non_snake_case)]

use super::udwm_dwmcore::{
    CDesktopManager, COLORREF, CaptionButtonState, DwmColorizationState, DwmRect, DwmThumbnail,
    GlassMargins, HBITMAP, HRGN, HTHUMBNAIL, HWND, IconicBitmap, IconicLivePreview,
    DWM_CLOAKED_APP, WindowsEdition,
};

// ============================================================================
// Exact Win32 HRESULTs and basic types
// ============================================================================

/// Win32 `HRESULT` (32-bit signed status code).
pub type HRESULT = i32;
/// Win32 `WPARAM` / `LPARAM` / `LRESULT`.
pub type WPARAM = usize;
pub type LPARAM = isize;
pub type LRESULT = isize;

pub const S_OK: HRESULT = 0x0000_0000_u32 as i32;
pub const E_NOTIMPL: HRESULT = 0x8000_4001_u32 as i32;
pub const E_FAIL: HRESULT = 0x8000_4005_u32 as i32;
pub const E_HANDLE: HRESULT = 0x8007_0006_u32 as i32;
pub const E_OUTOFMEMORY: HRESULT = 0x8007_000E_u32 as i32;
pub const E_INVALIDARG: HRESULT = 0x8007_0057_u32 as i32;

/// DWM composition is currently disabled (`0x80263001`).
pub const DWM_E_COMPOSITIONDISABLED: HRESULT = 0x8026_3001_u32 as i32;
pub const DWM_E_REMOTING_NOT_SUPPORTED: HRESULT = 0x8026_3002_u32 as i32;
pub const DWM_E_NO_REDIRECTION_SURFACE_AVAILABLE: HRESULT = 0x8026_3003_u32 as i32;
pub const DWM_E_NOT_QUEUING_PRESENTS: HRESULT = 0x8026_3004_u32 as i32;
pub const DWM_E_ADAPTER_NOT_FOUND: HRESULT = 0x8026_3005_u32 as i32;

#[inline]
pub const fn succeeded(hr: HRESULT) -> bool {
    hr >= 0
}

#[inline]
pub const fn failed(hr: HRESULT) -> bool {
    hr < 0
}

/// Win32 `RECT` (`left, top, right, bottom`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RECT {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl RECT {
    #[inline]
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    #[inline]
    pub const fn from_dwm_rect(r: DwmRect) -> Self {
        Self {
            left: r.left(),
            top: r.top(),
            right: r.right(),
            bottom: r.bottom(),
        }
    }

    #[inline]
    pub const fn to_dwm_rect(self) -> DwmRect {
        DwmRect::from_ltrb(self.left, self.top, self.right, self.bottom)
    }

    #[inline]
    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    #[inline]
    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }
}

/// Win32 `SIZE` (`cx, cy`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SIZE {
    pub cx: i32,
    pub cy: i32,
}

impl SIZE {
    #[inline]
    pub const fn new(cx: i32, cy: i32) -> Self {
        Self { cx, cy }
    }
}

/// Win32 `POINT` (`x, y`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct POINT {
    pub x: i32,
    pub y: i32,
}

impl POINT {
    #[inline]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Win32 `UxTheme` `MARGINS` struct passed to `DwmExtendFrameIntoClientArea`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MARGINS {
    pub cx_left_width: i32,
    pub cx_right_width: i32,
    pub cy_top_height: i32,
    pub cy_bottom_height: i32,
}

impl MARGINS {
    #[inline]
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            cx_left_width: left,
            cx_right_width: right,
            cy_top_height: top,
            cy_bottom_height: bottom,
        }
    }

    /// Sheet-of-glass (`-1, -1, -1, -1`) extending DWM glass across the entire client area.
    #[inline]
    pub const fn sheet_of_glass() -> Self {
        Self {
            cx_left_width: -1,
            cx_right_width: -1,
            cy_top_height: -1,
            cy_bottom_height: -1,
        }
    }

    #[inline]
    pub const fn is_sheet_of_glass(self) -> bool {
        self.cx_left_width < 0
            || self.cx_right_width < 0
            || self.cy_top_height < 0
            || self.cy_bottom_height < 0
    }
}

// ============================================================================
// Exact DWMWINDOWATTRIBUTE (1..=38) and related Win32 constants/enums
// ============================================================================

/// Exact Win32 `DWMWINDOWATTRIBUTE` enum (`1..=38`).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DWMWINDOWATTRIBUTE {
    DWMWA_NCRENDERING_ENABLED = 1,
    DWMWA_NCRENDERING_POLICY = 2,
    DWMWA_TRANSITIONS_FORCEDISABLED = 3,
    DWMWA_ALLOW_NCPAINT = 4,
    DWMWA_CAPTION_BUTTON_BOUNDS = 5,
    DWMWA_NONCLIENT_RTL_LAYOUT = 6,
    DWMWA_FORCE_ICONIC_REPRESENTATION = 7,
    DWMWA_FLIP3D_POLICY = 8,
    DWMWA_EXTENDED_FRAME_BOUNDS = 9,
    DWMWA_HAS_ICONIC_BITMAP = 10,
    DWMWA_DISALLOW_PEEK = 11,
    DWMWA_EXCLUDED_FROM_PEEK = 12,
    DWMWA_CLOAK = 13,
    DWMWA_CLOAKED = 14,
    DWMWA_FREEZE_REPRESENTATION = 15,
    DWMWA_PASSIVE_UPDATE_MODE = 16,
    DWMWA_USE_HOSTBACKDROPBRUSH = 17,
    DWMWA_USE_IMMERSIVE_DARK_MODE = 20,
    DWMWA_WINDOW_CORNER_PREFERENCE = 33,
    DWMWA_BORDER_COLOR = 34,
    DWMWA_CAPTION_COLOR = 35,
    DWMWA_TEXT_COLOR = 36,
    DWMWA_VISIBLE_FRAME_BORDER_THICKNESS = 37,
    DWMWA_SYSTEMBACKDROP_TYPE = 38,
}

impl DWMWINDOWATTRIBUTE {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            1 => Some(Self::DWMWA_NCRENDERING_ENABLED),
            2 => Some(Self::DWMWA_NCRENDERING_POLICY),
            3 => Some(Self::DWMWA_TRANSITIONS_FORCEDISABLED),
            4 => Some(Self::DWMWA_ALLOW_NCPAINT),
            5 => Some(Self::DWMWA_CAPTION_BUTTON_BOUNDS),
            6 => Some(Self::DWMWA_NONCLIENT_RTL_LAYOUT),
            7 => Some(Self::DWMWA_FORCE_ICONIC_REPRESENTATION),
            8 => Some(Self::DWMWA_FLIP3D_POLICY),
            9 => Some(Self::DWMWA_EXTENDED_FRAME_BOUNDS),
            10 => Some(Self::DWMWA_HAS_ICONIC_BITMAP),
            11 => Some(Self::DWMWA_DISALLOW_PEEK),
            12 => Some(Self::DWMWA_EXCLUDED_FROM_PEEK),
            13 => Some(Self::DWMWA_CLOAK),
            14 => Some(Self::DWMWA_CLOAKED),
            15 => Some(Self::DWMWA_FREEZE_REPRESENTATION),
            16 => Some(Self::DWMWA_PASSIVE_UPDATE_MODE),
            17 => Some(Self::DWMWA_USE_HOSTBACKDROPBRUSH),
            20 => Some(Self::DWMWA_USE_IMMERSIVE_DARK_MODE),
            33 => Some(Self::DWMWA_WINDOW_CORNER_PREFERENCE),
            34 => Some(Self::DWMWA_BORDER_COLOR),
            35 => Some(Self::DWMWA_CAPTION_COLOR),
            36 => Some(Self::DWMWA_TEXT_COLOR),
            37 => Some(Self::DWMWA_VISIBLE_FRAME_BORDER_THICKNESS),
            38 => Some(Self::DWMWA_SYSTEMBACKDROP_TYPE),
            _ => None,
        }
    }
}

pub const DWMWA_NCRENDERING_ENABLED: u32 = 1;
pub const DWMWA_NCRENDERING_POLICY: u32 = 2;
pub const DWMWA_TRANSITIONS_FORCEDISABLED: u32 = 3;
pub const DWMWA_ALLOW_NCPAINT: u32 = 4;
pub const DWMWA_CAPTION_BUTTON_BOUNDS: u32 = 5;
pub const DWMWA_NONCLIENT_RTL_LAYOUT: u32 = 6;
pub const DWMWA_FORCE_ICONIC_REPRESENTATION: u32 = 7;
pub const DWMWA_FLIP3D_POLICY: u32 = 8;
pub const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
pub const DWMWA_HAS_ICONIC_BITMAP: u32 = 10;
pub const DWMWA_DISALLOW_PEEK: u32 = 11;
pub const DWMWA_EXCLUDED_FROM_PEEK: u32 = 12;
pub const DWMWA_CLOAK: u32 = 13;
pub const DWMWA_CLOAKED: u32 = 14;
pub const DWMWA_FREEZE_REPRESENTATION: u32 = 15;
pub const DWMWA_PASSIVE_UPDATE_MODE: u32 = 16;
pub const DWMWA_USE_HOSTBACKDROPBRUSH: u32 = 17;
pub const DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1: u32 = 19;
pub const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
pub const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
pub const DWMWA_BORDER_COLOR: u32 = 34;
pub const DWMWA_CAPTION_COLOR: u32 = 35;
pub const DWMWA_TEXT_COLOR: u32 = 36;
pub const DWMWA_VISIBLE_FRAME_BORDER_THICKNESS: u32 = 37;
pub const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;

/// `DWMNCRENDERINGPOLICY` values for `DWMWA_NCRENDERING_POLICY`.
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DWMNCRENDERINGPOLICY {
    DWMNCRP_USEWINDOWSTYLE = 0,
    DWMNCRP_DISABLED = 1,
    DWMNCRP_ENABLED = 2,
    DWMNCRP_LAST = 3,
}

/// `DWMFLIP3DWINDOWPOLICY` values for `DWMWA_FLIP3D_POLICY`.
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DWMFLIP3DWINDOWPOLICY {
    DWMFLIP3D_DEFAULT = 0,
    DWMFLIP3D_EXCLUDEBELOW = 1,
    DWMFLIP3D_EXCLUDEABOVE = 2,
    DWMFLIP3D_LAST = 3,
}

/// `DWM_WINDOW_CORNER_PREFERENCE` values for `DWMWA_WINDOW_CORNER_PREFERENCE` (Win11).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DWM_WINDOW_CORNER_PREFERENCE {
    DWMWCP_DEFAULT = 0,
    DWMWCP_DONOTROUND = 1,
    DWMWCP_ROUND = 2,
    DWMWCP_ROUNDSMALL = 3,
}

/// `DWM_SYSTEMBACKDROP_TYPE` values for `DWMWA_SYSTEMBACKDROP_TYPE` (Win11 22H2+).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DWM_SYSTEMBACKDROP_TYPE {
    DWMSBT_AUTO = 0,
    DWMSBT_NONE = 1,
    /// Mica backdrop material.
    DWMSBT_MAINWINDOW = 2,
    /// Desktop Acrylic backdrop material.
    DWMSBT_TRANSIENTWINDOW = 3,
    /// Mica Alt (Tabbed) backdrop material.
    DWMSBT_TABBEDWINDOW = 4,
}

/// `DwmEnableComposition` action constants.
pub const DWM_EC_DISABLECOMPOSITION: u32 = 0;
pub const DWM_EC_ENABLECOMPOSITION: u32 = 1;

/// `DWM_BLURBEHIND` flags.
pub const DWM_BB_ENABLE: u32 = 0x0000_0001;
pub const DWM_BB_BLURREGION: u32 = 0x0000_0002;
pub const DWM_BB_TRANSITIONONMAXIMIZED: u32 = 0x0000_0004;

/// `DWM_BLURBEHIND` struct passed to `DwmEnableBlurBehindWindow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DWM_BLURBEHIND {
    pub dw_flags: u32,
    pub f_enable: bool,
    pub h_rgn_blur: HRGN,
    pub f_transition_on_maximized: bool,
}

/// Undocumented `DWMCOLORIZATIONPARAMS` struct (`dwmapi.dll` ordinal #127 / #131).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DWMCOLORIZATIONPARAMS {
    pub clr_color: u32,
    pub clr_after_glow: u32,
    pub n_intensity: u32,
    pub clr_after_glow_balance: u32,
    pub clr_blur_balance: u32,
    pub clr_glass_reflection_intensity: u32,
    pub f_opaque: bool,
}

/// `DWM_THUMBNAIL_PROPERTIES` flags.
pub const DWM_TNP_RECTDESTINATION: u32 = 0x0000_0001;
pub const DWM_TNP_RECTSOURCE: u32 = 0x0000_0002;
pub const DWM_TNP_OPACITY: u32 = 0x0000_0004;
pub const DWM_TNP_VISIBLE: u32 = 0x0000_0008;
pub const DWM_TNP_SOURCECLIENTAREAONLY: u32 = 0x0000_0010;

/// `DWM_THUMBNAIL_PROPERTIES` struct passed to `DwmUpdateThumbnailProperties`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DWM_THUMBNAIL_PROPERTIES {
    pub dw_flags: u32,
    pub rc_destination: RECT,
    pub rc_source: RECT,
    pub opacity: u8,
    pub f_visible: bool,
    pub f_source_client_area_only: bool,
}

/// `DwmSetIconicThumbnail` / `DwmSetIconicLivePreviewBitmap` flag.
pub const DWM_SIT_DISPLAYFRAME: u32 = 0x0000_0001;

/// Win32 `UNSIGNED_RATIO` used in `DWM_TIMING_INFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct UNSIGNED_RATIO {
    pub ui_numerator: u32,
    pub ui_denominator: u32,
}

/// Exact Win32 `DWM_TIMING_INFO` struct populated by `DwmGetCompositionTimingInfo`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DWM_TIMING_INFO {
    pub cb_size: u32,
    pub rate_refresh: UNSIGNED_RATIO,
    pub qpc_refresh_period: u64,
    pub rate_compose: UNSIGNED_RATIO,
    pub qpc_vblank: u64,
    pub c_refresh: u64,
    pub c_dx_refresh: u32,
    pub qpc_compose: u64,
    pub c_frame: u64,
    pub c_dx_present: u32,
    pub c_refresh_frame: u64,
    pub c_frame_submitted: u64,
    pub c_dx_present_submitted: u32,
    pub c_frame_confirmed: u64,
    pub c_frame_confirmed_by_dx: u32,
    pub c_refresh_confirmed: u64,
    pub c_dx_refresh_confirmed: u32,
    pub c_frames_late: u64,
    pub c_frames_outstanding: u32,
    pub c_frame_displayed: u64,
    pub qpc_frame_displayed: u64,
    pub c_refresh_frame_displayed: u64,
    pub c_frame_complete: u64,
    pub qpc_frame_complete: u64,
    pub c_frame_pending: u64,
    pub qpc_frame_pending: u64,
    pub c_frames_displayed: u64,
    pub c_frames_complete: u64,
    pub c_frames_pending: u64,
    pub c_frames_available: u64,
    pub c_frames_dropped: u64,
    pub c_frames_missed: u64,
    pub c_refresh_next_displayed: u64,
    pub c_refresh_next_presented: u64,
    pub c_refreshes_displayed: u64,
    pub c_refreshes_presented: u64,
    pub c_refresh_started: u64,
    pub c_pixels_received: u64,
    pub c_pixels_drawn: u64,
    pub c_buffers_empty: u64,
}

impl DWM_TIMING_INFO {
    /// Expected `cb_size` marker for `DwmGetCompositionTimingInfo`.
    pub const STRUCT_SIZE: u32 = 292;

    pub fn new_initialized() -> Self {
        Self {
            cb_size: Self::STRUCT_SIZE,
            ..Self::default()
        }
    }
}

/// Safe, zero-unsafe typed attribute value for `DwmGetWindowAttribute` / `DwmSetWindowAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmAttrValue {
    Bool(bool),
    U32(u32),
    Rect(RECT),
    Color(COLORREF),
}

// ============================================================================
// Window message & hit-test constants for DwmDefWindowProc
// ============================================================================

pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_NCMOUSEMOVE: u32 = 0x00A0;
pub const WM_NCLBUTTONDOWN: u32 = 0x00A1;
pub const WM_NCLBUTTONUP: u32 = 0x00A2;
pub const WM_NCMOUSELEAVE: u32 = 0x02A2;

pub const WM_DWMCOMPOSITIONCHANGED: u32 = 0x031E;
pub const WM_DWMNCRENDERINGCHANGED: u32 = 0x031F;
pub const WM_DWMCOLORIZATIONCOLORCHANGED: u32 = 0x0320;
pub const WM_DWMWINDOWMAXIMIZEDCHANGE: u32 = 0x0321;
pub const WM_DWMSENDICONICTHUMBNAIL: u32 = 0x0323;
pub const WM_DWMSENDICONICLIVEPREVIEWBITMAP: u32 = 0x0326;

pub const HTNOWHERE: LRESULT = 0;
pub const HTCLIENT: LRESULT = 1;
pub const HTCAPTION: LRESULT = 2;
pub const HTMINBUTTON: LRESULT = 8;
pub const HTMAXBUTTON: LRESULT = 9;
pub const HTLEFT: LRESULT = 10;
pub const HTRIGHT: LRESULT = 11;
pub const HTTOP: LRESULT = 12;
pub const HTTOPLEFT: LRESULT = 13;
pub const HTTOPRIGHT: LRESULT = 14;
pub const HTBOTTOM: LRESULT = 15;
pub const HTBOTTOMLEFT: LRESULT = 16;
pub const HTBOTTOMRIGHT: LRESULT = 17;
pub const HTCLOSE: LRESULT = 20;

/// Pack signed 16-bit screen coordinates `(x, y)` into a Win32 `LPARAM` (`MAKELPARAM`).
#[inline]
pub const fn make_lparam(x: i16, y: i16) -> LPARAM {
    let lo = (x as u16) as u32;
    let hi = (y as u16) as u32;
    ((hi << 16) | lo) as LPARAM
}

/// Extract signed X coordinate from `LPARAM` (`GET_X_LPARAM`).
#[inline]
pub const fn get_x_lparam(lp: LPARAM) -> i32 {
    ((lp as u32) & 0xFFFF) as i16 as i32
}

/// Extract signed Y coordinate from `LPARAM` (`GET_Y_LPARAM`).
#[inline]
pub const fn get_y_lparam(lp: LPARAM) -> i32 {
    (((lp as u32) >> 16) & 0xFFFF) as i16 as i32
}

// ============================================================================
// Exact dwmapi.dll exported functions
// ============================================================================

/// `dwmapi!DwmIsCompositionEnabled`
pub fn DwmIsCompositionEnabled(dm: &CDesktopManager, pf_enabled: &mut bool) -> HRESULT {
    *pf_enabled = dm.composition_enabled;
    S_OK
}

/// `dwmapi!DwmEnableComposition`
///
/// On Windows Vista and Windows 7, toggles DWM composition on or off.
/// On Windows 8.1, Windows 10, and Windows 11, composition is permanently enabled
/// and this function returns `S_OK` without disabling composition.
pub fn DwmEnableComposition(dm: &mut CDesktopManager, u_composition_action: u32) -> HRESULT {
    match u_composition_action {
        DWM_EC_DISABLECOMPOSITION => {
            if !dm.edition.composition_always_on() {
                if dm.aero_peek_active {
                    dm.exit_aero_peek();
                }
                dm.composition_enabled = false;
            }
            S_OK
        }
        DWM_EC_ENABLECOMPOSITION => {
            dm.composition_enabled = true;
            let bounds = dm.composition.viewport;
            dm.composition.invalidate_rect(bounds);
            S_OK
        }
        _ => E_INVALIDARG,
    }
}

/// `dwmapi!DwmEnableBlurBehindWindow`
pub fn DwmEnableBlurBehindWindow(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    blur_behind: &DWM_BLURBEHIND,
) -> HRESULT {
    if hwnd == 0 {
        return E_HANDLE;
    }
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let valid_flags = DWM_BB_ENABLE | DWM_BB_BLURREGION | DWM_BB_TRANSITIONONMAXIMIZED;
    if (blur_behind.dw_flags & !valid_flags) != 0 {
        return E_INVALIDARG;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    if (blur_behind.dw_flags & DWM_BB_ENABLE) != 0 {
        win.blur_behind.enabled = blur_behind.f_enable;
    }
    if (blur_behind.dw_flags & DWM_BB_BLURREGION) != 0 {
        win.blur_behind.blur_region = blur_behind.h_rgn_blur;
    }
    if (blur_behind.dw_flags & DWM_BB_TRANSITIONONMAXIMIZED) != 0 {
        win.blur_behind.transition_on_maximized = blur_behind.f_transition_on_maximized;
    }
    let rect = win.window_rect;
    win.mark_dirty(rect);
    dm.sync_window_visual(hwnd);
    S_OK
}

/// `dwmapi!DwmExtendFrameIntoClientArea`
///
/// Passing negative margins (such as `MARGINS::sheet_of_glass()`) extends glass
/// across the entire client area.
pub fn DwmExtendFrameIntoClientArea(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    margins: &MARGINS,
) -> HRESULT {
    if hwnd == 0 {
        return E_HANDLE;
    }
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    win.glass_margins = GlassMargins {
        left: margins.cx_left_width,
        right: margins.cx_right_width,
        top: margins.cy_top_height,
        bottom: margins.cy_bottom_height,
    };
    let rect = win.window_rect;
    win.mark_dirty(rect);
    dm.sync_window_visual(hwnd);
    S_OK
}

/// `dwmapi!DwmGetWindowAttribute`
pub fn DwmGetWindowAttribute(
    dm: &CDesktopManager,
    hwnd: HWND,
    dw_attribute: u32,
) -> Result<DwmAttrValue, HRESULT> {
    if hwnd == 0 {
        return Err(E_HANDLE);
    }
    let Some(win) = dm.windows.get(&hwnd) else {
        return Err(E_HANDLE);
    };

    match dw_attribute {
        DWMWA_NCRENDERING_ENABLED => Ok(DwmAttrValue::Bool(
            win.is_nc_rendering_enabled(dm.composition_enabled),
        )),
        DWMWA_NCRENDERING_POLICY => Ok(DwmAttrValue::U32(win.nc_rendering_policy)),
        DWMWA_TRANSITIONS_FORCEDISABLED => Ok(DwmAttrValue::Bool(win.transitions_force_disabled)),
        DWMWA_ALLOW_NCPAINT => Ok(DwmAttrValue::Bool(win.allow_nc_paint)),
        DWMWA_CAPTION_BUTTON_BOUNDS => {
            if !dm.composition_enabled {
                return Err(DWM_E_COMPOSITIONDISABLED);
            }
            let m = win.compute_metrics(dm.edition, dm.dpi_scale);
            Ok(DwmAttrValue::Rect(RECT::from_dwm_rect(
                m.caption_button_bounds_window_rel,
            )))
        }
        DWMWA_NONCLIENT_RTL_LAYOUT => Ok(DwmAttrValue::Bool(win.nonclient_rtl_layout)),
        DWMWA_FORCE_ICONIC_REPRESENTATION => {
            Ok(DwmAttrValue::Bool(win.force_iconic_representation))
        }
        DWMWA_FLIP3D_POLICY => Ok(DwmAttrValue::U32(win.flip3d_policy)),
        DWMWA_EXTENDED_FRAME_BOUNDS => {
            if !dm.composition_enabled {
                return Err(DWM_E_COMPOSITIONDISABLED);
            }
            let m = win.compute_metrics(dm.edition, dm.dpi_scale);
            Ok(DwmAttrValue::Rect(RECT::from_dwm_rect(
                m.extended_frame_bounds,
            )))
        }
        DWMWA_HAS_ICONIC_BITMAP => Ok(DwmAttrValue::Bool(win.has_iconic_bitmap)),
        DWMWA_DISALLOW_PEEK => Ok(DwmAttrValue::Bool(win.disallow_peek)),
        DWMWA_EXCLUDED_FROM_PEEK => Ok(DwmAttrValue::Bool(win.excluded_from_peek)),
        DWMWA_CLOAK => Ok(DwmAttrValue::Bool((win.cloak_flags & DWM_CLOAKED_APP) != 0)),
        DWMWA_CLOAKED => Ok(DwmAttrValue::U32(dm.effective_cloaked_flags(hwnd))),
        DWMWA_FREEZE_REPRESENTATION => Ok(DwmAttrValue::Bool(win.freeze_representation)),
        DWMWA_PASSIVE_UPDATE_MODE => Ok(DwmAttrValue::Bool(win.passive_update_mode)),
        DWMWA_USE_HOSTBACKDROPBRUSH => Ok(DwmAttrValue::Bool(win.use_host_backdrop_brush)),
        DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 | DWMWA_USE_IMMERSIVE_DARK_MODE => {
            Ok(DwmAttrValue::Bool(win.use_immersive_dark_mode))
        }
        DWMWA_WINDOW_CORNER_PREFERENCE => Ok(DwmAttrValue::U32(win.window_corner_preference)),
        DWMWA_BORDER_COLOR => Ok(DwmAttrValue::Color(win.border_color)),
        DWMWA_CAPTION_COLOR => Ok(DwmAttrValue::Color(win.caption_color)),
        DWMWA_TEXT_COLOR => Ok(DwmAttrValue::Color(win.text_color)),
        DWMWA_VISIBLE_FRAME_BORDER_THICKNESS => {
            let scaled = ((dm.edition.visible_border_thickness() as f32) * dm.dpi_scale)
                .round()
                .max(1.0) as u32;
            Ok(DwmAttrValue::U32(scaled))
        }
        DWMWA_SYSTEMBACKDROP_TYPE => Ok(DwmAttrValue::U32(win.system_backdrop_type)),
        _ => Err(E_INVALIDARG),
    }
}

/// Out-parameter variant of `DwmGetWindowAttribute` returning `HRESULT`.
pub fn DwmGetWindowAttributeOut(
    dm: &CDesktopManager,
    hwnd: HWND,
    dw_attribute: u32,
    out: &mut DwmAttrValue,
) -> HRESULT {
    match DwmGetWindowAttribute(dm, hwnd, dw_attribute) {
        Ok(val) => {
            *out = val;
            S_OK
        }
        Err(hr) => hr,
    }
}

/// `dwmapi!DwmSetWindowAttribute`
pub fn DwmSetWindowAttribute(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    dw_attribute: u32,
    value: DwmAttrValue,
) -> HRESULT {
    if hwnd == 0 {
        return E_HANDLE;
    }
    if !dm.windows.contains_key(&hwnd) {
        return E_HANDLE;
    }

    // Read-only attributes return E_INVALIDARG when set, matching Windows dwmapi.dll.
    if matches!(
        dw_attribute,
        DWMWA_NCRENDERING_ENABLED
            | DWMWA_CAPTION_BUTTON_BOUNDS
            | DWMWA_EXTENDED_FRAME_BOUNDS
            | DWMWA_CLOAKED
            | DWMWA_VISIBLE_FRAME_BORDER_THICKNESS
    ) {
        return E_INVALIDARG;
    }

    let as_bool = |v: DwmAttrValue| -> Option<bool> {
        match v {
            DwmAttrValue::Bool(b) => Some(b),
            DwmAttrValue::U32(u) => Some(u != 0),
            _ => None,
        }
    };
    let as_u32 = |v: DwmAttrValue| -> Option<u32> {
        match v {
            DwmAttrValue::U32(u) | DwmAttrValue::Color(u) => Some(u),
            DwmAttrValue::Bool(b) => Some(u32::from(b)),
            _ => None,
        }
    };

    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };

    let mut needs_visual_sync = false;
    let mut needs_dirty = false;

    match dw_attribute {
        DWMWA_NCRENDERING_POLICY => {
            let Some(p) = as_u32(value) else {
                return E_INVALIDARG;
            };
            if p >= DWMNCRENDERINGPOLICY::DWMNCRP_LAST as u32 {
                return E_INVALIDARG;
            }
            win.nc_rendering_policy = p;
            needs_dirty = true;
        }
        DWMWA_TRANSITIONS_FORCEDISABLED => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.transitions_force_disabled = b;
        }
        DWMWA_ALLOW_NCPAINT => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.allow_nc_paint = b;
            needs_dirty = true;
        }
        DWMWA_NONCLIENT_RTL_LAYOUT => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.nonclient_rtl_layout = b;
            needs_dirty = true;
        }
        DWMWA_FORCE_ICONIC_REPRESENTATION => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.force_iconic_representation = b;
        }
        DWMWA_FLIP3D_POLICY => {
            let Some(p) = as_u32(value) else {
                return E_INVALIDARG;
            };
            if p >= DWMFLIP3DWINDOWPOLICY::DWMFLIP3D_LAST as u32 {
                return E_INVALIDARG;
            }
            win.flip3d_policy = p;
        }
        DWMWA_HAS_ICONIC_BITMAP => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.has_iconic_bitmap = b;
        }
        DWMWA_DISALLOW_PEEK => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.disallow_peek = b;
        }
        DWMWA_EXCLUDED_FROM_PEEK => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.excluded_from_peek = b;
        }
        DWMWA_CLOAK => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            if b {
                win.cloak_flags |= DWM_CLOAKED_APP;
            } else {
                win.cloak_flags &= !DWM_CLOAKED_APP;
            }
            needs_visual_sync = true;
            needs_dirty = true;
        }
        DWMWA_FREEZE_REPRESENTATION => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.freeze_representation = b;
        }
        DWMWA_PASSIVE_UPDATE_MODE => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.passive_update_mode = b;
        }
        DWMWA_USE_HOSTBACKDROPBRUSH => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.use_host_backdrop_brush = b;
            needs_dirty = true;
        }
        DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 | DWMWA_USE_IMMERSIVE_DARK_MODE => {
            let Some(b) = as_bool(value) else {
                return E_INVALIDARG;
            };
            win.use_immersive_dark_mode = b;
            needs_dirty = true;
        }
        DWMWA_WINDOW_CORNER_PREFERENCE => {
            let Some(p) = as_u32(value) else {
                return E_INVALIDARG;
            };
            if p > DWM_WINDOW_CORNER_PREFERENCE::DWMWCP_ROUNDSMALL as u32 {
                return E_INVALIDARG;
            }
            win.window_corner_preference = p;
            needs_dirty = true;
        }
        DWMWA_BORDER_COLOR => {
            let Some(c) = as_u32(value) else {
                return E_INVALIDARG;
            };
            win.border_color = c;
            needs_dirty = true;
        }
        DWMWA_CAPTION_COLOR => {
            let Some(c) = as_u32(value) else {
                return E_INVALIDARG;
            };
            win.caption_color = c;
            needs_dirty = true;
        }
        DWMWA_TEXT_COLOR => {
            let Some(c) = as_u32(value) else {
                return E_INVALIDARG;
            };
            win.text_color = c;
            needs_dirty = true;
        }
        DWMWA_SYSTEMBACKDROP_TYPE => {
            let Some(t) = as_u32(value) else {
                return E_INVALIDARG;
            };
            if t > DWM_SYSTEMBACKDROP_TYPE::DWMSBT_TABBEDWINDOW as u32 {
                return E_INVALIDARG;
            }
            win.system_backdrop_type = t;
            needs_visual_sync = true;
            needs_dirty = true;
        }
        _ => return E_INVALIDARG,
    }

    if needs_dirty {
        let rect = win.window_rect;
        win.mark_dirty(rect);
    }
    if needs_visual_sync {
        dm.sync_window_visual(hwnd);
    }
    S_OK
}

/// `dwmapi!DwmGetColorizationColor`
pub fn DwmGetColorizationColor(
    dm: &CDesktopManager,
    pcr_colorization: &mut u32,
    pf_opaque_blend: &mut bool,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    *pcr_colorization = dm.colorization.clr_color;
    *pf_opaque_blend = dm.colorization.f_opaque;
    S_OK
}

/// `dwmapi!DwmGetColorizationParameters` (undocumented ordinal #127).
pub fn DwmGetColorizationParameters(
    dm: &CDesktopManager,
    params: &mut DWMCOLORIZATIONPARAMS,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let c = dm.colorization;
    *params = DWMCOLORIZATIONPARAMS {
        clr_color: c.clr_color,
        clr_after_glow: c.clr_after_glow,
        n_intensity: c.n_intensity,
        clr_after_glow_balance: c.clr_after_glow_balance,
        clr_blur_balance: c.clr_blur_balance,
        clr_glass_reflection_intensity: c.clr_glass_reflection_intensity,
        f_opaque: c.f_opaque,
    };
    S_OK
}

/// `dwmapi!DwmSetColorizationParameters` (undocumented ordinal #131).
pub fn DwmSetColorizationParameters(
    dm: &mut CDesktopManager,
    params: &DWMCOLORIZATIONPARAMS,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    dm.colorization = DwmColorizationState {
        clr_color: params.clr_color,
        clr_after_glow: params.clr_after_glow,
        n_intensity: params.n_intensity,
        clr_after_glow_balance: params.clr_after_glow_balance,
        clr_blur_balance: params.clr_blur_balance,
        clr_glass_reflection_intensity: params.clr_glass_reflection_intensity,
        f_opaque: params.f_opaque,
    };
    let bounds = dm.composition.viewport;
    dm.composition.invalidate_rect(bounds);
    S_OK
}

/// `dwmapi!DwmRegisterThumbnail`
pub fn DwmRegisterThumbnail(
    dm: &mut CDesktopManager,
    hwnd_destination: HWND,
    hwnd_source: HWND,
    ph_thumbnail_id: &mut HTHUMBNAIL,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if hwnd_destination == 0 || hwnd_source == 0 || hwnd_destination == hwnd_source {
        return E_INVALIDARG;
    }
    if !dm.windows.contains_key(&hwnd_destination) || !dm.windows.contains_key(&hwnd_source) {
        return E_HANDLE;
    }
    let id = dm.allocate_thumbnail_id();
    let thumb = DwmThumbnail {
        id,
        hwnd_destination,
        hwnd_source,
        rc_destination: DwmRect::default(),
        rc_source: DwmRect::default(),
        has_custom_source_rect: false,
        opacity: 255,
        visible: true,
        source_client_area_only: false,
    };
    dm.thumbnails.insert(id, thumb);
    *ph_thumbnail_id = id;
    S_OK
}

/// `dwmapi!DwmUnregisterThumbnail`
pub fn DwmUnregisterThumbnail(dm: &mut CDesktopManager, h_thumbnail_id: HTHUMBNAIL) -> HRESULT {
    if h_thumbnail_id == 0 {
        return E_INVALIDARG;
    }
    let Some(removed) = dm.thumbnails.remove(&h_thumbnail_id) else {
        return E_HANDLE;
    };
    if let Some(dst) = dm.windows.get_mut(&removed.hwnd_destination) {
        let rect = dst.window_rect;
        dst.mark_dirty(rect);
    }
    S_OK
}

/// `dwmapi!DwmUpdateThumbnailProperties`
pub fn DwmUpdateThumbnailProperties(
    dm: &mut CDesktopManager,
    h_thumbnail_id: HTHUMBNAIL,
    ptn_properties: &DWM_THUMBNAIL_PROPERTIES,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let valid_flags = DWM_TNP_RECTDESTINATION
        | DWM_TNP_RECTSOURCE
        | DWM_TNP_OPACITY
        | DWM_TNP_VISIBLE
        | DWM_TNP_SOURCECLIENTAREAONLY;
    if (ptn_properties.dw_flags & !valid_flags) != 0 {
        return E_INVALIDARG;
    }
    let Some(thumb) = dm.thumbnails.get_mut(&h_thumbnail_id) else {
        return E_HANDLE;
    };
    if (ptn_properties.dw_flags & DWM_TNP_RECTDESTINATION) != 0 {
        thumb.rc_destination = ptn_properties.rc_destination.to_dwm_rect();
    }
    if (ptn_properties.dw_flags & DWM_TNP_RECTSOURCE) != 0 {
        thumb.rc_source = ptn_properties.rc_source.to_dwm_rect();
        thumb.has_custom_source_rect = true;
    }
    if (ptn_properties.dw_flags & DWM_TNP_OPACITY) != 0 {
        thumb.opacity = ptn_properties.opacity;
    }
    if (ptn_properties.dw_flags & DWM_TNP_VISIBLE) != 0 {
        thumb.visible = ptn_properties.f_visible;
    }
    if (ptn_properties.dw_flags & DWM_TNP_SOURCECLIENTAREAONLY) != 0 {
        thumb.source_client_area_only = ptn_properties.f_source_client_area_only;
    }
    let dst_hwnd = thumb.hwnd_destination;
    if let Some(dst) = dm.windows.get_mut(&dst_hwnd) {
        let rect = dst.window_rect;
        dst.mark_dirty(rect);
    }
    S_OK
}

/// `dwmapi!DwmQueryThumbnailSourceSize`
pub fn DwmQueryThumbnailSourceSize(
    dm: &CDesktopManager,
    h_thumbnail_id: HTHUMBNAIL,
    p_size: &mut SIZE,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let Some(thumb) = dm.thumbnails.get(&h_thumbnail_id) else {
        return E_HANDLE;
    };
    let Some(src) = dm.windows.get(&thumb.hwnd_source) else {
        return E_HANDLE;
    };
    if thumb.source_client_area_only {
        let m = src.compute_metrics(dm.edition, dm.dpi_scale);
        *p_size = SIZE::new(m.client_rect.w, m.client_rect.h);
    } else {
        *p_size = SIZE::new(src.window_rect.w, src.window_rect.h);
    }
    S_OK
}

/// `dwmapi!DwmGetCompositionTimingInfo`
///
/// On Windows 8.1 and later, `hwnd` must be `0` (`NULL`) or `E_INVALIDARG` is returned.
/// On Vista and Windows 7, `hwnd` may be `0` or a valid top-level window handle.
pub fn DwmGetCompositionTimingInfo(
    dm: &CDesktopManager,
    hwnd: HWND,
    p_timing_info: &mut DWM_TIMING_INFO,
) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if p_timing_info.cb_size != DWM_TIMING_INFO::STRUCT_SIZE {
        return E_INVALIDARG;
    }
    if hwnd != 0 {
        if matches!(
            dm.edition,
            WindowsEdition::Windows81 | WindowsEdition::Windows10 | WindowsEdition::Windows11
        ) {
            return E_INVALIDARG;
        }
        if !dm.windows.contains_key(&hwnd) {
            return E_HANDLE;
        }
    }

    let comp = &dm.composition;
    let rate = UNSIGNED_RATIO {
        ui_numerator: comp.refresh_numerator,
        ui_denominator: comp.refresh_denominator,
    };
    *p_timing_info = DWM_TIMING_INFO {
        cb_size: DWM_TIMING_INFO::STRUCT_SIZE,
        rate_refresh: rate,
        qpc_refresh_period: comp.qpc_refresh_period,
        rate_compose: rate,
        qpc_vblank: comp.qpc_vblank,
        c_refresh: comp.c_refresh,
        c_dx_refresh: comp.c_refresh as u32,
        qpc_compose: comp.qpc_compose,
        c_frame: comp.c_frame,
        c_dx_present: comp.c_frame as u32,
        c_refresh_frame: comp.c_refresh,
        c_frame_submitted: comp.c_frame,
        c_dx_present_submitted: comp.c_frame as u32,
        c_frame_confirmed: comp.c_frame,
        c_frame_confirmed_by_dx: comp.c_frame as u32,
        c_refresh_confirmed: comp.c_refresh,
        c_dx_refresh_confirmed: comp.c_refresh as u32,
        c_frames_late: 0,
        c_frames_outstanding: 0,
        c_frame_displayed: comp.c_frame,
        qpc_frame_displayed: comp.qpc_vblank,
        c_refresh_frame_displayed: comp.c_refresh,
        c_frame_complete: comp.c_frame,
        qpc_frame_complete: comp.qpc_vblank,
        c_frame_pending: 0,
        qpc_frame_pending: 0,
        c_frames_displayed: comp.c_frame,
        c_frames_complete: comp.c_frame,
        c_frames_pending: 0,
        c_frames_available: comp.c_frame,
        c_frames_dropped: 0,
        c_frames_missed: 0,
        c_refresh_next_displayed: comp.c_refresh + 1,
        c_refresh_next_presented: comp.c_refresh + 1,
        c_refreshes_displayed: comp.c_refresh,
        c_refreshes_presented: comp.c_refresh,
        c_refresh_started: comp.c_refresh,
        c_pixels_received: comp.c_pixels_received,
        c_pixels_drawn: comp.c_pixels_drawn,
        c_buffers_empty: 0,
    };
    S_OK
}

/// `dwmapi!DwmFlush`
///
/// Waits for and commits the next 60 Hz DWM composition vblank pass.
pub fn DwmFlush(dm: &mut CDesktopManager) -> HRESULT {
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let _ = dm.composition.commit_frame();
    S_OK
}

/// `dwmapi!DwmDefWindowProc`
///
/// Performs exact caption button hit-testing (`HTMINBUTTON`, `HTMAXBUTTON`,
/// `HTCLOSE`) on `WM_NCHITTEST` and tracks caption button hover/pressed states
/// on `WM_NCMOUSEMOVE`, `WM_NCLBUTTONDOWN`, `WM_NCLBUTTONUP`, and `WM_NCMOUSELEAVE`.
/// Returns `true` when DWM handled the message and wrote `*pl_result`.
pub fn DwmDefWindowProc(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    pl_result: &mut LRESULT,
) -> bool {
    *pl_result = 0;
    if !dm.composition_enabled {
        return false;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return false;
    };
    if !win.is_nc_rendering_enabled(dm.composition_enabled) {
        return false;
    }

    let metrics = win.compute_metrics(dm.edition, dm.dpi_scale);

    match msg {
        WM_NCHITTEST => {
            let x = get_x_lparam(lparam);
            let y = get_y_lparam(lparam);
            if metrics.close_btn.contains_point(x, y) {
                *pl_result = HTCLOSE;
                true
            } else if win.has_maximize && metrics.max_btn.contains_point(x, y) {
                *pl_result = HTMAXBUTTON;
                true
            } else if win.has_minimize && metrics.min_btn.contains_point(x, y) {
                *pl_result = HTMINBUTTON;
                true
            } else {
                false
            }
        }
        WM_NCMOUSEMOVE => {
            let ht = wparam as LRESULT;
            let prev = win.buttons;
            let next_state = |cur: CaptionButtonState, btn_ht: LRESULT, present: bool| {
                if cur == CaptionButtonState::Disabled {
                    return CaptionButtonState::Disabled;
                }
                if !present {
                    return CaptionButtonState::Normal;
                }
                if let Some(cap) = win.captured_caption_button {
                    // While a caption button is captured, dragging outside cancels Pressed
                    // and sibling buttons do not enter Hover; dragging back restores Pressed.
                    if cap == btn_ht && ht == btn_ht {
                        CaptionButtonState::Pressed
                    } else {
                        CaptionButtonState::Normal
                    }
                } else if ht == btn_ht {
                    CaptionButtonState::Hover
                } else {
                    CaptionButtonState::Normal
                }
            };
            win.buttons.minimize = next_state(win.buttons.minimize, HTMINBUTTON, win.has_minimize);
            win.buttons.maximize = next_state(win.buttons.maximize, HTMAXBUTTON, win.has_maximize);
            win.buttons.close = next_state(win.buttons.close, HTCLOSE, true);
            if win.buttons != prev {
                win.mark_dirty(metrics.caption_button_bounds_screen);
            }
            win.captured_caption_button.is_some()
                || matches!(ht, HTMINBUTTON | HTMAXBUTTON | HTCLOSE)
        }
        WM_NCLBUTTONDOWN => {
            let ht = wparam as LRESULT;
            win.last_activated_caption_button = None;
            let prev = win.buttons;
            let mut captured = None;
            match ht {
                HTMINBUTTON
                    if win.has_minimize && win.buttons.minimize != CaptionButtonState::Disabled =>
                {
                    captured = Some(HTMINBUTTON);
                }
                HTMAXBUTTON
                    if win.has_maximize && win.buttons.maximize != CaptionButtonState::Disabled =>
                {
                    captured = Some(HTMAXBUTTON);
                }
                HTCLOSE if win.buttons.close != CaptionButtonState::Disabled => {
                    captured = Some(HTCLOSE);
                }
                _ => {}
            }
            win.captured_caption_button = captured;
            if let Some(cap) = captured {
                if win.buttons.minimize != CaptionButtonState::Disabled {
                    win.buttons.minimize = if cap == HTMINBUTTON {
                        CaptionButtonState::Pressed
                    } else {
                        CaptionButtonState::Normal
                    };
                }
                if win.buttons.maximize != CaptionButtonState::Disabled {
                    win.buttons.maximize = if cap == HTMAXBUTTON {
                        CaptionButtonState::Pressed
                    } else {
                        CaptionButtonState::Normal
                    };
                }
                if win.buttons.close != CaptionButtonState::Disabled {
                    win.buttons.close = if cap == HTCLOSE {
                        CaptionButtonState::Pressed
                    } else {
                        CaptionButtonState::Normal
                    };
                }
                if win.buttons != prev {
                    win.mark_dirty(metrics.caption_button_bounds_screen);
                }
                true
            } else {
                false
            }
        }
        WM_NCLBUTTONUP => {
            let ht = wparam as LRESULT;
            let prev = win.buttons;
            let captured = win.captured_caption_button.take();
            let activated = match captured {
                Some(HTMINBUTTON)
                    if ht == HTMINBUTTON
                        && win.has_minimize
                        && win.buttons.minimize != CaptionButtonState::Disabled =>
                {
                    true
                }
                Some(HTMAXBUTTON)
                    if ht == HTMAXBUTTON
                        && win.has_maximize
                        && win.buttons.maximize != CaptionButtonState::Disabled =>
                {
                    true
                }
                Some(HTCLOSE)
                    if ht == HTCLOSE && win.buttons.close != CaptionButtonState::Disabled =>
                {
                    true
                }
                _ => false,
            };
            win.last_activated_caption_button = if activated { Some(ht) } else { None };
            *pl_result = if activated { ht } else { 0 };

            let release_state = |cur: CaptionButtonState, btn_ht: LRESULT, present: bool| {
                if cur == CaptionButtonState::Disabled {
                    CaptionButtonState::Disabled
                } else if present && ht == btn_ht {
                    CaptionButtonState::Hover
                } else {
                    CaptionButtonState::Normal
                }
            };
            win.buttons.minimize =
                release_state(win.buttons.minimize, HTMINBUTTON, win.has_minimize);
            win.buttons.maximize =
                release_state(win.buttons.maximize, HTMAXBUTTON, win.has_maximize);
            win.buttons.close = release_state(win.buttons.close, HTCLOSE, true);
            if win.buttons != prev {
                win.mark_dirty(metrics.caption_button_bounds_screen);
            }
            activated
        }
        WM_NCMOUSELEAVE => {
            let prev = win.buttons;
            if win.buttons.minimize != CaptionButtonState::Disabled {
                win.buttons.minimize = CaptionButtonState::Normal;
            }
            if win.buttons.maximize != CaptionButtonState::Disabled {
                win.buttons.maximize = CaptionButtonState::Normal;
            }
            if win.buttons.close != CaptionButtonState::Disabled {
                win.buttons.close = CaptionButtonState::Normal;
            }
            if win.buttons != prev {
                win.mark_dirty(metrics.caption_button_bounds_screen);
            }
            false
        }
        _ => false,
    }
}

/// `dwmapi!DwmInvalidateIconicBitmaps`
pub fn DwmInvalidateIconicBitmaps(dm: &mut CDesktopManager, hwnd: HWND) -> HRESULT {
    if hwnd == 0 {
        return E_HANDLE;
    }
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    win.iconic_thumbnail = None;
    win.iconic_live_preview = None;
    win.iconic_bitmaps_invalidated = true;
    S_OK
}

/// `dwmapi!DwmSetIconicThumbnail`
pub fn DwmSetIconicThumbnail(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    hbmp: HBITMAP,
    dw_sit_flags: u32,
) -> HRESULT {
    if hwnd == 0 || hbmp == 0 {
        return E_INVALIDARG;
    }
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (dw_sit_flags & !DWM_SIT_DISPLAYFRAME) != 0 {
        return E_INVALIDARG;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    if !win.has_iconic_bitmap && !win.force_iconic_representation {
        return E_INVALIDARG;
    }
    win.iconic_thumbnail = Some(IconicBitmap {
        hbmp,
        display_frame: (dw_sit_flags & DWM_SIT_DISPLAYFRAME) != 0,
    });
    win.iconic_bitmaps_invalidated = false;
    S_OK
}

/// `dwmapi!DwmSetIconicLivePreviewBitmap`
pub fn DwmSetIconicLivePreviewBitmap(
    dm: &mut CDesktopManager,
    hwnd: HWND,
    hbmp: HBITMAP,
    ppt_client: Option<POINT>,
    dw_sit_flags: u32,
) -> HRESULT {
    if hwnd == 0 || hbmp == 0 {
        return E_INVALIDARG;
    }
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (dw_sit_flags & !DWM_SIT_DISPLAYFRAME) != 0 {
        return E_INVALIDARG;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    if !win.has_iconic_bitmap && !win.force_iconic_representation {
        return E_INVALIDARG;
    }
    win.iconic_live_preview = Some(IconicLivePreview {
        hbmp,
        client_offset: ppt_client.map(|p| (p.x, p.y)),
        display_frame: (dw_sit_flags & DWM_SIT_DISPLAYFRAME) != 0,
    });
    win.iconic_bitmaps_invalidated = false;
    S_OK
}

/// `dwmapi!DwmEnableMMCSS`
pub fn DwmEnableMMCSS(dm: &mut CDesktopManager, f_enable_mmcss: bool) -> HRESULT {
    dm.mmcss_enabled = f_enable_mmcss;
    S_OK
}

/// `dwmapi!DwmAttachMilContent`
pub fn DwmAttachMilContent(dm: &mut CDesktopManager, hwnd: HWND) -> HRESULT {
    if hwnd == 0 {
        return E_HANDLE;
    }
    if !dm.composition_enabled {
        return DWM_E_COMPOSITIONDISABLED;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    win.mil_content_attached = true;
    let rect = win.window_rect;
    win.mark_dirty(rect);
    S_OK
}

/// `dwmapi!DwmDetachMilContent`
pub fn DwmDetachMilContent(dm: &mut CDesktopManager, hwnd: HWND) -> HRESULT {
    if hwnd == 0 {
        return E_HANDLE;
    }
    let Some(win) = dm.windows.get_mut(&hwnd) else {
        return E_HANDLE;
    };
    win.mil_content_attached = false;
    let rect = win.window_rect;
    win.mark_dirty(rect);
    S_OK
}
