//! Reassembled `dwm.exe` / `udwm.dll` Win32/DWMAPI compositor surface, call-trace
//! recorder, and per-edition window shape/geometry verifier.
//!
//! Covers Windows Vista, Windows 7, Windows 8.1, Windows 10, and Windows 11 with
//! authentic `dwmapi.dll` constants, HRESULT codes, edition-gated attributes,
//! live thumbnail registration/updates, and deterministic `DwmApiCallLog` tracing.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32,
    stroke_rounded_rect_aligned_sdf_rgba32, CornerRadii, ElevationPreset, Rect as SdfRect, Rgba,
    StrokeAlign,
};
use crate::recomp::PxRect;

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 / DWMAPI constants
// ---------------------------------------------------------------------------

pub const PE_DWM_EXE: &str = "dwm.exe";
pub const PE_UDWM_DLL: &str = "udwm.dll";
pub const PE_DWMAPI_DLL: &str = "dwmapi.dll";

/// Win32 `HWND` handle.
pub type Hwnd = u32;
/// Win32 `HRGN` handle.
pub type Hrgn = u32;
/// Win32 `HTHUMBNAIL` handle.
pub type Hthumbnail = u64;
/// Win32 `COLORREF` (`0x00BBGGRR`).
pub type ColorRef = u32;
/// Win32 `HRESULT` (32-bit signed status code).
pub type Hresult = i32;

pub const S_OK: Hresult = 0x0000_0000_u32 as i32;
pub const E_NOTIMPL: Hresult = 0x8000_4001_u32 as i32;
pub const E_FAIL: Hresult = 0x8000_4005_u32 as i32;
pub const E_HANDLE: Hresult = 0x8007_0006_u32 as i32;
pub const E_INVALIDARG: Hresult = 0x8007_0057_u32 as i32;
pub const DWM_E_COMPOSITIONDISABLED: Hresult = 0x8026_3001_u32 as i32;

#[inline]
pub const fn succeeded(hr: Hresult) -> bool {
    hr >= 0
}

#[inline]
pub const fn failed(hr: Hresult) -> bool {
    hr < 0
}

/// `DwmEnableComposition` action constants.
pub const DWM_EC_DISABLECOMPOSITION: u32 = 0;
pub const DWM_EC_ENABLECOMPOSITION: u32 = 1;

/// `DWM_BLURBEHIND` flags.
pub const DWM_BB_ENABLE: u32 = 0x0000_0001;
pub const DWM_BB_BLURREGION: u32 = 0x0000_0002;
pub const DWM_BB_TRANSITIONONMAXIMIZED: u32 = 0x0000_0004;

/// `DWM_THUMBNAIL_PROPERTIES` flags.
pub const DWM_TNP_RECTDESTINATION: u32 = 0x0000_0001;
pub const DWM_TNP_RECTSOURCE: u32 = 0x0000_0002;
pub const DWM_TNP_OPACITY: u32 = 0x0000_0004;
pub const DWM_TNP_VISIBLE: u32 = 0x0000_0008;
pub const DWM_TNP_SOURCECLIENTAREAONLY: u32 = 0x0000_0010;

/// Special `COLORREF` sentinels for `DWMWA_BORDER_COLOR` / `DWMWA_CAPTION_COLOR`.
pub const DWMWA_COLOR_DEFAULT: ColorRef = 0xFFFF_FFFF;
pub const DWMWA_COLOR_NONE: ColorRef = 0xFFFF_FFFE;

/// `DWMWINDOWATTRIBUTE` identifiers matching the Windows SDK `dwmapi.h`.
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

/// `DWM_CLOAKED` reason bitmask values.
pub const DWM_CLOAKED_APP: u32 = 0x0000_0001;
pub const DWM_CLOAKED_SHELL: u32 = 0x0000_0002;
pub const DWM_CLOAKED_INHERITED: u32 = 0x0000_0004;

// ---------------------------------------------------------------------------
// Edition profiles and geometry specifications
// ---------------------------------------------------------------------------

/// Target Windows DWM compositor edition.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmEdition {
    Vista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl DwmEdition {
    pub const fn os_build(self) -> &'static str {
        match self {
            Self::Vista => "6.0.6002",
            Self::Win7 => "6.1.7601",
            Self::Win81 => "6.3.9600",
            Self::Win10 => "10.0.19045",
            Self::Win11 => "10.0.22631",
        }
    }

    pub const fn can_disable_composition(self) -> bool {
        matches!(self, Self::Vista | Self::Win7)
    }

    pub const fn supports_aero_glass(self) -> bool {
        matches!(self, Self::Vista | Self::Win7)
    }

    pub const fn supports_dark_mode(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn supports_host_backdrop_acrylic(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn supports_win11_chrome_attrs(self) -> bool {
        matches!(self, Self::Win11)
    }

    pub const fn aero_snap_capability(self) -> AeroSnapCapability {
        match self {
            Self::Vista | Self::Win7 => AeroSnapCapability::EdgeOnly,
            Self::Win81 | Self::Win10 | Self::Win11 => AeroSnapCapability::FullQuarter,
        }
    }

    /// Authentic per-edition `udwm.dll` frame metrics.
    pub const fn frame_metrics(self) -> DwmEditionMetrics {
        match self {
            Self::Vista => DwmEditionMetrics {
                edition: Self::Vista,
                invisible_border_left: 0,
                invisible_border_top: 0,
                invisible_border_right: 0,
                invisible_border_bottom: 0,
                visible_border_thickness: 8,
                caption_height: 29,
                default_corner_radius: 6,
                caption_buttons_width: 105,
                caption_buttons_height: 20,
                has_aero_glass_blur: true,
            },
            Self::Win7 => DwmEditionMetrics {
                edition: Self::Win7,
                invisible_border_left: 0,
                invisible_border_top: 0,
                invisible_border_right: 0,
                invisible_border_bottom: 0,
                visible_border_thickness: 8,
                caption_height: 29,
                default_corner_radius: 7,
                caption_buttons_width: 105,
                caption_buttons_height: 20,
                has_aero_glass_blur: true,
            },
            Self::Win81 => DwmEditionMetrics {
                edition: Self::Win81,
                invisible_border_left: 0,
                invisible_border_top: 0,
                invisible_border_right: 0,
                invisible_border_bottom: 0,
                visible_border_thickness: 8,
                caption_height: 29,
                default_corner_radius: 0,
                caption_buttons_width: 105,
                caption_buttons_height: 22,
                has_aero_glass_blur: false,
            },
            Self::Win10 => DwmEditionMetrics {
                edition: Self::Win10,
                invisible_border_left: 7,
                invisible_border_top: 0,
                invisible_border_right: 7,
                invisible_border_bottom: 7,
                visible_border_thickness: 1,
                caption_height: 30,
                default_corner_radius: 0,
                caption_buttons_width: 138,
                caption_buttons_height: 32,
                has_aero_glass_blur: false,
            },
            Self::Win11 => DwmEditionMetrics {
                edition: Self::Win11,
                invisible_border_left: 7,
                invisible_border_top: 0,
                invisible_border_right: 7,
                invisible_border_bottom: 7,
                visible_border_thickness: 1,
                caption_height: 32,
                default_corner_radius: 8,
                caption_buttons_width: 138,
                caption_buttons_height: 32,
                has_aero_glass_blur: false,
            },
        }
    }
}

/// Static frame metrics for a Windows DWM edition.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmEditionMetrics {
    pub edition: DwmEdition,
    pub invisible_border_left: i32,
    pub invisible_border_top: i32,
    pub invisible_border_right: i32,
    pub invisible_border_bottom: i32,
    pub visible_border_thickness: u32,
    pub caption_height: i32,
    pub default_corner_radius: u32,
    pub caption_buttons_width: i32,
    pub caption_buttons_height: i32,
    pub has_aero_glass_blur: bool,
}

// ---------------------------------------------------------------------------
// Per-Edition Titlebar, Border, Outline & DWM Spec + Auditor (win31..win11)
// ---------------------------------------------------------------------------

/// Canonical per-edition Windows titlebar, border, outline, caption button,
/// and DWM composition specification covering Windows 3.1 through Windows 11.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EditionTitlebarDwmSpec {
    pub edition_id: u32,
    pub edition_tag: &'static str,
    pub titlebar_height_px: u32,
    pub top_corner_radius_px: u32,
    pub border_width_px: u32,
    pub outer_outline_rgba: [u8; 4],
    pub inner_bevel_rgba: [u8; 4],
    pub active_title_start_rgba: [u8; 4],
    pub active_title_end_rgba: [u8; 4],
    pub inactive_title_rgba: [u8; 4],
    pub caption_btn_w: u32,
    pub caption_btn_h: u32,
    pub close_btn_hover_rgba: [u8; 4],
    pub dwm_glass_blur_radius: u32,
    pub dwm_shadow_layers: u32,
    pub dwm_snap_enabled: bool,
    pub dwm_quarter_snap_enabled: bool,
}

impl EditionTitlebarDwmSpec {
    /// Returns true when the active titlebar uses a horizontal or vertical color gradient.
    pub const fn has_titlebar_gradient(self) -> bool {
        self.active_title_start_rgba[0] != self.active_title_end_rgba[0]
            || self.active_title_start_rgba[1] != self.active_title_end_rgba[1]
            || self.active_title_start_rgba[2] != self.active_title_end_rgba[2]
            || self.active_title_start_rgba[3] != self.active_title_end_rgba[3]
    }
}

/// Returns the canonical [`EditionTitlebarDwmSpec`] for any Windows edition ID
/// (sequential `0..=11`, shorthand aliases `31/95/98/40/2000/81`, or hex version codes
/// `0x0310..=0x0b00`).
pub const fn titlebar_dwm_spec_for_edition(edition_id: u32) -> EditionTitlebarDwmSpec {
    match edition_id {
        // Windows 3.1
        0 | 31 | 0x0310 => EditionTitlebarDwmSpec {
            edition_id: 0,
            edition_tag: "win31",
            titlebar_height_px: 19,
            top_corner_radius_px: 0,
            border_width_px: 3,
            outer_outline_rgba: [0x00, 0x00, 0x00, 0xFF],
            inner_bevel_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            active_title_start_rgba: [0x00, 0x00, 0x80, 0xFF],
            active_title_end_rgba: [0x00, 0x00, 0x80, 0xFF],
            inactive_title_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            caption_btn_w: 18,
            caption_btn_h: 19,
            close_btn_hover_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows 95 (solid navy titlebar, 4px 3D border)
        1 | 95 | 0x0400 => EditionTitlebarDwmSpec {
            edition_id: 1,
            edition_tag: "win95",
            titlebar_height_px: 19,
            top_corner_radius_px: 0,
            border_width_px: 4,
            outer_outline_rgba: [0x00, 0x00, 0x00, 0xFF],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            active_title_start_rgba: [0x00, 0x00, 0x80, 0xFF],
            active_title_end_rgba: [0x00, 0x00, 0x80, 0xFF],
            inactive_title_rgba: [0x80, 0x80, 0x80, 0xFF],
            caption_btn_w: 16,
            caption_btn_h: 14,
            close_btn_hover_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows 98 (navy-to-cerulean horizontal gradient)
        2 | 98 | 0x0410 => EditionTitlebarDwmSpec {
            edition_id: 2,
            edition_tag: "win98",
            titlebar_height_px: 19,
            top_corner_radius_px: 0,
            border_width_px: 4,
            outer_outline_rgba: [0x40, 0x40, 0x40, 0xFF],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            active_title_start_rgba: [0x00, 0x00, 0x80, 0xFF],
            active_title_end_rgba: [0x10, 0x84, 0xD0, 0xFF],
            inactive_title_rgba: [0x80, 0x80, 0x80, 0xFF],
            caption_btn_w: 16,
            caption_btn_h: 14,
            close_btn_hover_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows ME (steel-navy to ice-blue horizontal gradient, warm 3D face)
        3 | 0x0490 => EditionTitlebarDwmSpec {
            edition_id: 3,
            edition_tag: "winme",
            titlebar_height_px: 19,
            top_corner_radius_px: 0,
            border_width_px: 4,
            outer_outline_rgba: [0x40, 0x40, 0x40, 0xFF],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            active_title_start_rgba: [0x0A, 0x24, 0x6A, 0xFF],
            active_title_end_rgba: [0xA6, 0xCA, 0xF0, 0xFF],
            inactive_title_rgba: [0x80, 0x80, 0x80, 0xFF],
            caption_btn_w: 16,
            caption_btn_h: 14,
            close_btn_hover_rgba: [0xD4, 0xD0, 0xC8, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows NT 4.0 (solid navy, classic workstation bevel)
        4 | 40 | 0x0404 => EditionTitlebarDwmSpec {
            edition_id: 4,
            edition_tag: "winnt4",
            titlebar_height_px: 19,
            top_corner_radius_px: 0,
            border_width_px: 4,
            outer_outline_rgba: [0x00, 0x00, 0x00, 0xFF],
            inner_bevel_rgba: [0xDF, 0xDF, 0xDF, 0xFF],
            active_title_start_rgba: [0x00, 0x00, 0x80, 0xFF],
            active_title_end_rgba: [0x00, 0x00, 0x80, 0xFF],
            inactive_title_rgba: [0x80, 0x80, 0x80, 0xFF],
            caption_btn_w: 16,
            caption_btn_h: 14,
            close_btn_hover_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows 2000 (deep-navy to sky-blue horizontal gradient)
        5 | 2000 | 0x0500 => EditionTitlebarDwmSpec {
            edition_id: 5,
            edition_tag: "win2000",
            titlebar_height_px: 19,
            top_corner_radius_px: 0,
            border_width_px: 4,
            outer_outline_rgba: [0x40, 0x40, 0x40, 0xFF],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            active_title_start_rgba: [0x0A, 0x24, 0x6A, 0xFF],
            active_title_end_rgba: [0xA6, 0xCA, 0xF0, 0xFF],
            inactive_title_rgba: [0x80, 0x80, 0x80, 0xFF],
            caption_btn_w: 16,
            caption_btn_h: 14,
            close_btn_hover_rgba: [0xD4, 0xD0, 0xC8, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows XP (Luna 30px glossy blue bar, 6px top radius, 3px border)
        6 | 0x0501 => EditionTitlebarDwmSpec {
            edition_id: 6,
            edition_tag: "winxp",
            titlebar_height_px: 30,
            top_corner_radius_px: 6,
            border_width_px: 3,
            outer_outline_rgba: [0x00, 0x13, 0x8C, 0xFF],
            inner_bevel_rgba: [0x3D, 0x95, 0xFF, 0xFF],
            active_title_start_rgba: [0x00, 0x58, 0xEE, 0xFF],
            active_title_end_rgba: [0x00, 0x46, 0xD5, 0xFF],
            inactive_title_rgba: [0x7A, 0x96, 0xDF, 0xFF],
            caption_btn_w: 21,
            caption_btn_h: 21,
            close_btn_hover_rgba: [0xD8, 0x49, 0x2A, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 0,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows Vista (Aero glass, 7px border, no Aero Snap)
        7 | 0x0600 => EditionTitlebarDwmSpec {
            edition_id: 7,
            edition_tag: "winvista",
            titlebar_height_px: 30,
            top_corner_radius_px: 6,
            border_width_px: 7,
            outer_outline_rgba: [0x24, 0x33, 0x42, 0xD8],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0x99],
            active_title_start_rgba: [0x45, 0x80, 0xC4, 0xB8],
            active_title_end_rgba: [0x2B, 0x5E, 0x96, 0xC8],
            inactive_title_rgba: [0xA8, 0xC0, 0xD8, 0x88],
            caption_btn_w: 34,
            caption_btn_h: 20,
            close_btn_hover_rgba: [0xE0, 0x43, 0x43, 0xFF],
            dwm_glass_blur_radius: 14,
            dwm_shadow_layers: 2,
            dwm_snap_enabled: false,
            dwm_quarter_snap_enabled: false,
        },
        // Windows 7 (Aero glass 30px bar, 6px top radius, 7px glass border, edge Aero Snap)
        8 | 0x0601 => EditionTitlebarDwmSpec {
            edition_id: 8,
            edition_tag: "win7",
            titlebar_height_px: 30,
            top_corner_radius_px: 6,
            border_width_px: 7,
            outer_outline_rgba: [0x20, 0x34, 0x4A, 0xCC],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0xA8],
            active_title_start_rgba: [0x74, 0xB8, 0xFC, 0xB0],
            active_title_end_rgba: [0x48, 0x92, 0xDC, 0xC4],
            inactive_title_rgba: [0xC2, 0xD6, 0xEB, 0x80],
            caption_btn_w: 35,
            caption_btn_h: 20,
            close_btn_hover_rgba: [0xE0, 0x43, 0x43, 0xFF],
            dwm_glass_blur_radius: 16,
            dwm_shadow_layers: 2,
            dwm_snap_enabled: true,
            dwm_quarter_snap_enabled: false,
        },
        // Windows 8.1 (flat Metro 30px bar, 0px sharp corners, 1px border)
        9 | 81 | 0x0602 | 0x0603 => EditionTitlebarDwmSpec {
            edition_id: 9,
            edition_tag: "win81",
            titlebar_height_px: 30,
            top_corner_radius_px: 0,
            border_width_px: 1,
            outer_outline_rgba: [0x2B, 0x57, 0x9A, 0xFF],
            inner_bevel_rgba: [0x00, 0x00, 0x00, 0x00],
            active_title_start_rgba: [0x46, 0x82, 0xB4, 0xFF],
            active_title_end_rgba: [0x46, 0x82, 0xB4, 0xFF],
            inactive_title_rgba: [0xEB, 0xEB, 0xEB, 0xFF],
            caption_btn_w: 36,
            caption_btn_h: 22,
            close_btn_hover_rgba: [0xC7, 0x50, 0x50, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 1,
            dwm_snap_enabled: true,
            dwm_quarter_snap_enabled: false,
        },
        // Windows 10 (Fluent 32px bar, 0px sharp corners, 1px accent border, quarter snap)
        10 | 0x0a00 => EditionTitlebarDwmSpec {
            edition_id: 10,
            edition_tag: "win10",
            titlebar_height_px: 32,
            top_corner_radius_px: 0,
            border_width_px: 1,
            outer_outline_rgba: [0x00, 0x78, 0xD7, 0xFF],
            inner_bevel_rgba: [0x00, 0x00, 0x00, 0x00],
            active_title_start_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            active_title_end_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            inactive_title_rgba: [0xF2, 0xF2, 0xF2, 0xFF],
            caption_btn_w: 46,
            caption_btn_h: 32,
            close_btn_hover_rgba: [0xE8, 0x11, 0x23, 0xFF],
            dwm_glass_blur_radius: 0,
            dwm_shadow_layers: 2,
            dwm_snap_enabled: true,
            dwm_quarter_snap_enabled: true,
        },
        // Windows 11 (WinUI 3 / Mica 32px bar, 8px rounded corners, 1px hairline border)
        _ => EditionTitlebarDwmSpec {
            edition_id: 11,
            edition_tag: "win11",
            titlebar_height_px: 32,
            top_corner_radius_px: 8,
            border_width_px: 1,
            outer_outline_rgba: [0x00, 0x00, 0x00, 0x24],
            inner_bevel_rgba: [0xFF, 0xFF, 0xFF, 0x33],
            active_title_start_rgba: [0xF3, 0xF3, 0xF3, 0xEC],
            active_title_end_rgba: [0xF3, 0xF3, 0xF3, 0xEC],
            inactive_title_rgba: [0xFA, 0xFA, 0xFA, 0xF0],
            caption_btn_w: 46,
            caption_btn_h: 32,
            close_btn_hover_rgba: [0xC4, 0x2B, 0x1C, 0xFF],
            dwm_glass_blur_radius: 24,
            dwm_shadow_layers: 3,
            dwm_snap_enabled: true,
            dwm_quarter_snap_enabled: true,
        },
    }
}

/// Audit report emitted by [`audit_edition_titlebar_dwm_spec`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TitlebarDwmAuditReport {
    pub edition_id: u32,
    pub edition_tag: &'static str,
    pub violations: Vec<String>,
}

impl TitlebarDwmAuditReport {
    pub fn is_valid(&self) -> bool {
        self.violations.is_empty()
    }
}

/// Audits an observed [`EditionTitlebarDwmSpec`] against the canonical spec for `edition_id`.
pub fn audit_edition_titlebar_dwm_spec(
    edition_id: u32,
    observed: &EditionTitlebarDwmSpec,
) -> TitlebarDwmAuditReport {
    let expected = titlebar_dwm_spec_for_edition(edition_id);
    let mut violations = Vec::new();

    if observed.titlebar_height_px != expected.titlebar_height_px {
        violations.push(format!(
            "{}: titlebar_height_px mismatch: expected {}px, got {}px",
            expected.edition_tag, expected.titlebar_height_px, observed.titlebar_height_px
        ));
    }
    if observed.top_corner_radius_px != expected.top_corner_radius_px {
        violations.push(format!(
            "{}: top_corner_radius_px mismatch: expected {}px, got {}px",
            expected.edition_tag, expected.top_corner_radius_px, observed.top_corner_radius_px
        ));
    }
    if observed.border_width_px != expected.border_width_px {
        violations.push(format!(
            "{}: border_width_px mismatch: expected {}px, got {}px",
            expected.edition_tag, expected.border_width_px, observed.border_width_px
        ));
    }
    if observed.outer_outline_rgba != expected.outer_outline_rgba {
        violations.push(format!(
            "{}: outer_outline_rgba mismatch: expected {:?}, got {:?}",
            expected.edition_tag, expected.outer_outline_rgba, observed.outer_outline_rgba
        ));
    }
    if observed.inner_bevel_rgba != expected.inner_bevel_rgba {
        violations.push(format!(
            "{}: inner_bevel_rgba mismatch: expected {:?}, got {:?}",
            expected.edition_tag, expected.inner_bevel_rgba, observed.inner_bevel_rgba
        ));
    }
    if observed.active_title_start_rgba != expected.active_title_start_rgba
        || observed.active_title_end_rgba != expected.active_title_end_rgba
    {
        violations.push(format!(
            "{}: active titlebar color mismatch: expected {:?}..{:?}, got {:?}..{:?}",
            expected.edition_tag,
            expected.active_title_start_rgba,
            expected.active_title_end_rgba,
            observed.active_title_start_rgba,
            observed.active_title_end_rgba
        ));
    }
    if observed.inactive_title_rgba != expected.inactive_title_rgba {
        violations.push(format!(
            "{}: inactive_title_rgba mismatch: expected {:?}, got {:?}",
            expected.edition_tag, expected.inactive_title_rgba, observed.inactive_title_rgba
        ));
    }
    if observed.caption_btn_w != expected.caption_btn_w
        || observed.caption_btn_h != expected.caption_btn_h
    {
        violations.push(format!(
            "{}: caption button size mismatch: expected {}x{}, got {}x{}",
            expected.edition_tag,
            expected.caption_btn_w,
            expected.caption_btn_h,
            observed.caption_btn_w,
            observed.caption_btn_h
        ));
    }
    if observed.close_btn_hover_rgba != expected.close_btn_hover_rgba {
        violations.push(format!(
            "{}: close_btn_hover_rgba mismatch: expected {:?}, got {:?}",
            expected.edition_tag, expected.close_btn_hover_rgba, observed.close_btn_hover_rgba
        ));
    }
    if observed.dwm_glass_blur_radius != expected.dwm_glass_blur_radius {
        violations.push(format!(
            "{}: dwm_glass_blur_radius mismatch: expected {}, got {}",
            expected.edition_tag, expected.dwm_glass_blur_radius, observed.dwm_glass_blur_radius
        ));
    }
    if observed.dwm_shadow_layers != expected.dwm_shadow_layers {
        violations.push(format!(
            "{}: dwm_shadow_layers mismatch: expected {}, got {}",
            expected.edition_tag, expected.dwm_shadow_layers, observed.dwm_shadow_layers
        ));
    }
    if observed.dwm_snap_enabled != expected.dwm_snap_enabled
        || observed.dwm_quarter_snap_enabled != expected.dwm_quarter_snap_enabled
    {
        violations.push(format!(
            "{}: snap capability mismatch: expected (snap={}, quarter={}), got (snap={}, quarter={})",
            expected.edition_tag,
            expected.dwm_snap_enabled,
            expected.dwm_quarter_snap_enabled,
            observed.dwm_snap_enabled,
            observed.dwm_quarter_snap_enabled
        ));
    }

    TitlebarDwmAuditReport {
        edition_id: expected.edition_id,
        edition_tag: expected.edition_tag,
        violations,
    }
}

// ---------------------------------------------------------------------------
// Win32 / DWMAPI geometry and attribute value types
// ---------------------------------------------------------------------------

/// Win32 `RECT` (`left, top, right, bottom`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl DwmRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }

    pub const fn is_valid(self) -> bool {
        self.right >= self.left && self.bottom >= self.top
    }

    pub const fn contains_rect(self, inner: Self) -> bool {
        inner.left >= self.left
            && inner.top >= self.top
            && inner.right <= self.right
            && inner.bottom <= self.bottom
    }
}

/// Win32 `SIZE` (`cx, cy`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmSize {
    pub cx: i32,
    pub cy: i32,
}

/// Win32 `MARGINS` passed to `DwmExtendFrameIntoClientArea`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmMargins {
    pub cx_left_width: i32,
    pub cx_right_width: i32,
    pub cy_top_height: i32,
    pub cy_bottom_height: i32,
}

impl DwmMargins {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            cx_left_width: left,
            cx_right_width: right,
            cy_top_height: top,
            cy_bottom_height: bottom,
        }
    }

    /// Sheet-of-glass (`-1, -1, -1, -1`) extending DWM glass over the full client area.
    pub const fn sheet_of_glass() -> Self {
        Self {
            cx_left_width: -1,
            cx_right_width: -1,
            cy_top_height: -1,
            cy_bottom_height: -1,
        }
    }

    pub const fn is_sheet_of_glass(self) -> bool {
        self.cx_left_width < 0
            || self.cx_right_width < 0
            || self.cy_top_height < 0
            || self.cy_bottom_height < 0
    }

    pub const fn has_extension(self) -> bool {
        self.is_sheet_of_glass()
            || self.cx_left_width > 0
            || self.cx_right_width > 0
            || self.cy_top_height > 0
            || self.cy_bottom_height > 0
    }
}

/// Win32 `DWM_BLURBEHIND` passed to `DwmEnableBlurBehindWindow`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmBlurBehind {
    pub dw_flags: u32,
    pub f_enable: bool,
    pub h_rgn_blur: Hrgn,
    pub f_transition_on_maximized: bool,
}

/// Win32 `DWM_THUMBNAIL_PROPERTIES` passed to `DwmUpdateThumbnailProperties`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct DwmThumbnailProperties {
    pub dw_flags: u32,
    pub rc_destination: DwmRect,
    pub rc_source: DwmRect,
    pub opacity: u8,
    pub f_visible: bool,
    pub f_source_client_area_only: bool,
}

/// Win32 `DWMNCRENDERINGPOLICY`.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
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

/// Win32 `DWMFLIP3DWINDOWPOLICY`.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum DwmFlip3dPolicy {
    #[default]
    Default = 0,
    ExcludeBelow = 1,
    ExcludeAbove = 2,
}

impl DwmFlip3dPolicy {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Default),
            1 => Some(Self::ExcludeBelow),
            2 => Some(Self::ExcludeAbove),
            _ => None,
        }
    }
}

/// Win32 `DWM_WINDOW_CORNER_PREFERENCE` (`DWMWA_WINDOW_CORNER_PREFERENCE`, Win 11).
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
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
}

/// Win32 `DWM_SYSTEMBACKDROP_TYPE` (`DWMWA_SYSTEMBACKDROP_TYPE`, Win 11 22H2+).
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum DwmSystemBackdropType {
    #[default]
    Auto = 0,
    None = 1,
    /// Mica backdrop material (`DWMSBT_MAINWINDOW`).
    MainWindowMica = 2,
    /// Desktop Acrylic backdrop material (`DWMSBT_TRANSIENTWINDOW`).
    TransientWindowAcrylic = 3,
    /// Mica Alt / Tabbed backdrop material (`DWMSBT_TABBEDWINDOW`).
    TabbedWindowMicaAlt = 4,
}

impl DwmSystemBackdropType {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Auto),
            1 => Some(Self::None),
            2 => Some(Self::MainWindowMica),
            3 => Some(Self::TransientWindowAcrylic),
            4 => Some(Self::TabbedWindowMicaAlt),
            _ => None,
        }
    }
}

/// Effective resolved backdrop material for a window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResolvedBackdrop {
    ClassicOpaque,
    AeroGlass,
    FlatSolid,
    AcrylicHostBackdrop,
    Mica,
    Acrylic,
    MicaAlt,
}

/// Typed attribute value accepted by `DwmSetWindowAttribute` and returned by
/// `DwmGetWindowAttribute`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DwmAttrValue {
    Bool(bool),
    U32(u32),
    Rect(DwmRect),
}

// ---------------------------------------------------------------------------
// Exact DWMAPI call-trace recorder (`DwmApiCallLog`)
// ---------------------------------------------------------------------------

/// Canonical Win32 `dwmapi.dll` export name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DwmApiName {
    DwmIsCompositionEnabled,
    DwmEnableComposition,
    DwmExtendFrameIntoClientArea,
    DwmEnableBlurBehindWindow,
    DwmSetWindowAttribute,
    DwmGetWindowAttribute,
    DwmRegisterThumbnail,
    DwmUnregisterThumbnail,
    DwmUpdateThumbnailProperties,
    DwmQueryThumbnailSourceSize,
    AeroSnapPreview,
    AeroSnapCommit,
}

impl DwmApiName {
    pub const fn symbol_name(self) -> &'static str {
        match self {
            Self::DwmIsCompositionEnabled => "DwmIsCompositionEnabled",
            Self::DwmEnableComposition => "DwmEnableComposition",
            Self::DwmExtendFrameIntoClientArea => "DwmExtendFrameIntoClientArea",
            Self::DwmEnableBlurBehindWindow => "DwmEnableBlurBehindWindow",
            Self::DwmSetWindowAttribute => "DwmSetWindowAttribute",
            Self::DwmGetWindowAttribute => "DwmGetWindowAttribute",
            Self::DwmRegisterThumbnail => "DwmRegisterThumbnail",
            Self::DwmUnregisterThumbnail => "DwmUnregisterThumbnail",
            Self::DwmUpdateThumbnailProperties => "DwmUpdateThumbnailProperties",
            Self::DwmQueryThumbnailSourceSize => "DwmQueryThumbnailSourceSize",
            Self::AeroSnapPreview => "DwmAeroSnapPreview",
            Self::AeroSnapCommit => "DwmAeroSnapCommit",
        }
    }
}

/// Structured arguments captured for a single DWMAPI call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DwmApiCallDetail {
    IsCompositionEnabled {
        enabled: bool,
    },
    EnableComposition {
        action: u32,
        effective_enabled: bool,
    },
    ExtendFrameIntoClientArea {
        margins: DwmMargins,
    },
    EnableBlurBehindWindow {
        blur: DwmBlurBehind,
    },
    SetWindowAttribute {
        attribute: u32,
        value: DwmAttrValue,
    },
    GetWindowAttribute {
        attribute: u32,
        result: Option<DwmAttrValue>,
    },
    RegisterThumbnail {
        hwnd_destination: Hwnd,
        hwnd_source: Hwnd,
        thumbnail: Option<Hthumbnail>,
    },
    UnregisterThumbnail {
        thumbnail: Hthumbnail,
    },
    UpdateThumbnailProperties {
        thumbnail: Hthumbnail,
        props: DwmThumbnailProperties,
    },
    QueryThumbnailSourceSize {
        thumbnail: Hthumbnail,
        size: Option<DwmSize>,
    },
    AeroSnapPreview {
        edition: AeroSnapEdition,
        zone: AeroSnapZone,
        target_rect: DwmRect,
    },
    AeroSnapCommit {
        edition: AeroSnapEdition,
        previous_zone: AeroSnapZone,
        new_zone: AeroSnapZone,
        target_rect: DwmRect,
    },
}

/// Single recorded `dwmapi.dll` invocation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmApiCallEntry {
    pub seq: u64,
    pub api: DwmApiName,
    pub hwnd: Hwnd,
    pub detail: DwmApiCallDetail,
    pub hresult: Hresult,
}

/// Exact sequential trace recorder for `dwmapi.dll` calls.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DwmApiCallLog {
    next_seq: u64,
    entries: Vec<DwmApiCallEntry>,
}

impl DwmApiCallLog {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record(
        &mut self,
        api: DwmApiName,
        hwnd: Hwnd,
        detail: DwmApiCallDetail,
        hresult: Hresult,
    ) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        self.entries.push(DwmApiCallEntry {
            seq,
            api,
            hwnd,
            detail,
            hresult,
        });
        seq
    }

    pub fn entries(&self) -> &[DwmApiCallEntry] {
        &self.entries
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.next_seq = 0;
    }

    pub fn api_sequence(&self) -> Vec<DwmApiName> {
        self.entries.iter().map(|e| e.api).collect()
    }

    pub fn entries_for_hwnd(&self, hwnd: Hwnd) -> Vec<DwmApiCallEntry> {
        self.entries
            .iter()
            .copied()
            .filter(|e| e.hwnd == hwnd)
            .collect()
    }

    /// Verifies that the recorded API sequence matches `expected` in exact order.
    pub fn verify_exact_order(&self, expected: &[DwmApiName]) -> Result<(), String> {
        let actual: Vec<DwmApiName> = self.api_sequence();
        if actual == expected {
            Ok(())
        } else {
            Err(format!(
                "DWMAPI call order mismatch: expected {:?}, got {:?}",
                expected, actual
            ))
        }
    }

    /// Verifies that `expected` appears as an ordered subsequence within the log.
    pub fn verify_subsequence(&self, expected: &[DwmApiName]) -> Result<(), String> {
        let mut cursor = 0usize;
        for entry in &self.entries {
            if cursor < expected.len() && entry.api == expected[cursor] {
                cursor += 1;
            }
        }
        if cursor == expected.len() {
            Ok(())
        } else {
            Err(format!(
                "DWMAPI expected subsequence {:?} stopped at index {} ({:?})",
                expected, cursor, expected[cursor]
            ))
        }
    }
}

// ---------------------------------------------------------------------------
// Per-window and thumbnail compositor state (`udwm.dll` CWindowData / CThumbnail)
// ---------------------------------------------------------------------------

/// Tracked per-HWND state inside `udwm.dll` (`CWindowData`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DwmWindowState {
    pub hwnd: Hwnd,
    pub window_rect: DwmRect,
    pub client_rect: DwmRect,
    pub maximized: bool,
    pub visible: bool,
    pub has_caption: bool,
    pub frame_margins: DwmMargins,
    pub blur_behind: DwmBlurBehind,
    pub nc_rendering_policy: DwmNcRenderingPolicy,
    pub transitions_force_disabled: bool,
    pub allow_nc_paint: bool,
    pub nonclient_rtl_layout: bool,
    pub force_iconic_representation: bool,
    pub flip3d_policy: DwmFlip3dPolicy,
    pub has_iconic_bitmap: bool,
    pub disallow_peek: bool,
    pub excluded_from_peek: bool,
    pub cloaked_flags: u32,
    pub freeze_representation: bool,
    pub passive_update_mode: bool,
    pub use_host_backdrop_brush: bool,
    pub immersive_dark_mode: bool,
    pub corner_preference: DwmWindowCornerPreference,
    pub border_color: ColorRef,
    pub caption_color: ColorRef,
    pub text_color: ColorRef,
    pub system_backdrop: DwmSystemBackdropType,
    pub snap_zone: AeroSnapZone,
}

impl DwmWindowState {
    pub fn new(hwnd: Hwnd, window_rect: DwmRect, client_rect: DwmRect) -> Self {
        Self {
            hwnd,
            window_rect,
            client_rect,
            maximized: false,
            visible: true,
            has_caption: true,
            frame_margins: DwmMargins::default(),
            blur_behind: DwmBlurBehind::default(),
            nc_rendering_policy: DwmNcRenderingPolicy::UseWindowStyle,
            transitions_force_disabled: false,
            allow_nc_paint: false,
            nonclient_rtl_layout: false,
            force_iconic_representation: false,
            flip3d_policy: DwmFlip3dPolicy::Default,
            has_iconic_bitmap: false,
            disallow_peek: false,
            excluded_from_peek: false,
            cloaked_flags: 0,
            freeze_representation: false,
            passive_update_mode: false,
            use_host_backdrop_brush: false,
            immersive_dark_mode: false,
            corner_preference: DwmWindowCornerPreference::Default,
            border_color: DWMWA_COLOR_DEFAULT,
            caption_color: DWMWA_COLOR_DEFAULT,
            text_color: DWMWA_COLOR_DEFAULT,
            system_backdrop: DwmSystemBackdropType::Auto,
            snap_zone: AeroSnapZone::None,
        }
    }
}

/// Live thumbnail record registered via `DwmRegisterThumbnail`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmThumbnailRecord {
    pub handle: Hthumbnail,
    pub hwnd_destination: Hwnd,
    pub hwnd_source: Hwnd,
    pub rc_destination: DwmRect,
    pub rc_source: DwmRect,
    pub opacity: u8,
    pub visible: bool,
    pub source_client_area_only: bool,
}

// ---------------------------------------------------------------------------
// Computed window shape / geometry snapshot and per-edition verifier
// ---------------------------------------------------------------------------

/// Resolved shape and geometry computed by `udwm.dll` for a window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DwmWindowGeometry {
    pub hwnd: Hwnd,
    pub edition: DwmEdition,
    pub composition_enabled: bool,
    pub window_rect: DwmRect,
    pub extended_frame_bounds: DwmRect,
    pub caption_button_bounds: DwmRect,
    pub visible_border_thickness: u32,
    pub corner_radius_px: u32,
    pub backdrop: ResolvedBackdrop,
    pub dark_mode: bool,
    pub glass_extended: bool,
    pub sheet_of_glass: bool,
    pub blur_behind_active: bool,
}

/// Verification report emitted by `DwmGeometryVerifier`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DwmGeometryReport {
    pub geometry: DwmWindowGeometry,
    pub violations: Vec<String>,
}

impl DwmGeometryReport {
    pub fn is_valid(&self) -> bool {
        self.violations.is_empty()
    }
}

// ---------------------------------------------------------------------------
// Reassembled `dwm.exe` / `udwm.dll` compositor runtime
// ---------------------------------------------------------------------------

/// Reassembled `dwm.exe` / `udwm.dll` compositor implementing the `dwmapi.dll`
/// call surface with full `DwmApiCallLog` tracing and geometry verification.
#[derive(Clone, Debug)]
pub struct DwmCompositor {
    edition: DwmEdition,
    composition_enabled: bool,
    windows: BTreeMap<Hwnd, DwmWindowState>,
    thumbnails: BTreeMap<Hthumbnail, DwmThumbnailRecord>,
    next_thumbnail_id: Hthumbnail,
    call_log: DwmApiCallLog,
    aero_snap: AeroSnapState,
}

impl DwmCompositor {
    pub fn new(edition: DwmEdition) -> Self {
        Self {
            edition,
            composition_enabled: true,
            windows: BTreeMap::new(),
            thumbnails: BTreeMap::new(),
            next_thumbnail_id: 1,
            call_log: DwmApiCallLog::new(),
            aero_snap: AeroSnapState::new(),
        }
    }

    pub fn aero_snap(&self) -> &AeroSnapState {
        &self.aero_snap
    }

    pub fn aero_snap_mut(&mut self) -> &mut AeroSnapState {
        &mut self.aero_snap
    }

    /// Updates the Aero Snap drag preview overlay for `hwnd` at `(pointer_x, pointer_y)`
    /// and records an `AeroSnapPreview` event in `DwmApiCallLog` when a snap zone activates.
    pub fn update_aero_snap_drag(
        &mut self,
        hwnd: Hwnd,
        pointer_x: i32,
        pointer_y: i32,
        work_area: PxRect,
    ) -> AeroSnapZone {
        let edition = AeroSnapEdition::from(self.edition);
        self.aero_snap.update_drag_preview(
            edition,
            hwnd,
            pointer_x,
            pointer_y,
            work_area,
            Some(&mut self.call_log),
        )
    }

    /// Commits a `Win+Arrow` Aero Snap transition for `hwnd`, updating its window rect,
    /// maximized flag, and recording an `AeroSnapCommit` event in `DwmApiCallLog`.
    pub fn apply_win_arrow_snap_to_window(
        &mut self,
        hwnd: Hwnd,
        arrow_dir: AeroSnapArrow,
        work_area: PxRect,
    ) -> Hresult {
        let edition = AeroSnapEdition::from(self.edition);
        let Some(win) = self.windows.get_mut(&hwnd) else {
            self.call_log.record(
                DwmApiName::AeroSnapCommit,
                hwnd,
                DwmApiCallDetail::AeroSnapCommit {
                    edition,
                    previous_zone: AeroSnapZone::None,
                    new_zone: AeroSnapZone::None,
                    target_rect: DwmRect::default(),
                },
                E_HANDLE,
            );
            return E_HANDLE;
        };

        let previous_zone = win.snap_zone;
        let new_zone = AeroSnapState::apply_win_arrow_snap(previous_zone, arrow_dir, edition);
        let target_px = AeroSnapState::compute_target_rect(new_zone, work_area, edition);
        let target_rect = px_rect_to_dwm_rect(target_px);
        win.snap_zone = new_zone;
        win.maximized = new_zone == AeroSnapZone::Maximize;
        if new_zone.is_active() {
            win.window_rect = target_rect;
        }
        let hr = if edition.capability() == AeroSnapCapability::None {
            E_NOTIMPL
        } else {
            S_OK
        };
        self.call_log.record(
            DwmApiName::AeroSnapCommit,
            hwnd,
            DwmApiCallDetail::AeroSnapCommit {
                edition,
                previous_zone,
                new_zone,
                target_rect,
            },
            hr,
        );
        hr
    }

    pub const fn edition(&self) -> DwmEdition {
        self.edition
    }

    pub const fn is_composition_enabled(&self) -> bool {
        self.composition_enabled
    }

    pub fn call_log(&self) -> &DwmApiCallLog {
        &self.call_log
    }

    pub fn call_log_mut(&mut self) -> &mut DwmApiCallLog {
        &mut self.call_log
    }

    /// Registers a top-level `HWND` with its outer window rect and client rect.
    pub fn register_window(&mut self, hwnd: Hwnd, window_rect: DwmRect, client_rect: DwmRect) {
        self.windows
            .insert(hwnd, DwmWindowState::new(hwnd, window_rect, client_rect));
    }

    /// Updates maximized state on a registered `HWND`.
    pub fn set_window_maximized(&mut self, hwnd: Hwnd, maximized: bool) -> bool {
        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.maximized = maximized;
            true
        } else {
            false
        }
    }

    pub fn window(&self, hwnd: Hwnd) -> Option<&DwmWindowState> {
        self.windows.get(&hwnd)
    }

    pub fn thumbnail(&self, handle: Hthumbnail) -> Option<&DwmThumbnailRecord> {
        self.thumbnails.get(&handle)
    }

    // -----------------------------------------------------------------------
    // Win32 `dwmapi.dll` entrypoints
    // -----------------------------------------------------------------------

    /// `DwmIsCompositionEnabled(BOOL *pfEnabled)`
    pub fn dwm_is_composition_enabled(&mut self) -> (Hresult, bool) {
        let enabled = self.composition_enabled;
        self.call_log.record(
            DwmApiName::DwmIsCompositionEnabled,
            0,
            DwmApiCallDetail::IsCompositionEnabled { enabled },
            S_OK,
        );
        (S_OK, enabled)
    }

    /// `DwmEnableComposition(UINT uCompositionAction)`
    ///
    /// On Vista and Windows 7, `DWM_EC_DISABLECOMPOSITION` disables DWM glass
    /// composition and `DWM_EC_ENABLECOMPOSITION` restores it. On Windows 8.1,
    /// 10, and 11, composition is permanently enabled and disable requests
    /// return `S_OK` without turning off composition.
    pub fn dwm_enable_composition(&mut self, action: u32) -> Hresult {
        let hr = match action {
            DWM_EC_DISABLECOMPOSITION => {
                if self.edition.can_disable_composition() {
                    self.composition_enabled = false;
                }
                S_OK
            }
            DWM_EC_ENABLECOMPOSITION => {
                self.composition_enabled = true;
                S_OK
            }
            _ => E_INVALIDARG,
        };
        self.call_log.record(
            DwmApiName::DwmEnableComposition,
            0,
            DwmApiCallDetail::EnableComposition {
                action,
                effective_enabled: self.composition_enabled,
            },
            hr,
        );
        hr
    }

    /// `DwmExtendFrameIntoClientArea(HWND hWnd, const MARGINS *pMarInset)`
    pub fn dwm_extend_frame_into_client_area(
        &mut self,
        hwnd: Hwnd,
        margins: DwmMargins,
    ) -> Hresult {
        let hr = if hwnd == 0 {
            E_HANDLE
        } else if !self.composition_enabled {
            DWM_E_COMPOSITIONDISABLED
        } else if let Some(win) = self.windows.get_mut(&hwnd) {
            win.frame_margins = margins;
            S_OK
        } else {
            E_HANDLE
        };
        self.call_log.record(
            DwmApiName::DwmExtendFrameIntoClientArea,
            hwnd,
            DwmApiCallDetail::ExtendFrameIntoClientArea { margins },
            hr,
        );
        hr
    }

    /// `DwmEnableBlurBehindWindow(HWND hWnd, const DWM_BLURBEHIND *pBlurBehind)`
    pub fn dwm_enable_blur_behind_window(
        &mut self,
        hwnd: Hwnd,
        blur: DwmBlurBehind,
    ) -> Hresult {
        let hr = if hwnd == 0 {
            E_HANDLE
        } else if !self.composition_enabled {
            DWM_E_COMPOSITIONDISABLED
        } else if let Some(win) = self.windows.get_mut(&hwnd) {
            if (blur.dw_flags & DWM_BB_ENABLE) != 0 {
                win.blur_behind.dw_flags |= DWM_BB_ENABLE;
                win.blur_behind.f_enable = blur.f_enable;
            }
            if (blur.dw_flags & DWM_BB_BLURREGION) != 0 {
                win.blur_behind.dw_flags |= DWM_BB_BLURREGION;
                win.blur_behind.h_rgn_blur = blur.h_rgn_blur;
            }
            if (blur.dw_flags & DWM_BB_TRANSITIONONMAXIMIZED) != 0 {
                win.blur_behind.dw_flags |= DWM_BB_TRANSITIONONMAXIMIZED;
                win.blur_behind.f_transition_on_maximized = blur.f_transition_on_maximized;
            }
            S_OK
        } else {
            E_HANDLE
        };
        self.call_log.record(
            DwmApiName::DwmEnableBlurBehindWindow,
            hwnd,
            DwmApiCallDetail::EnableBlurBehindWindow { blur },
            hr,
        );
        hr
    }

    /// `DwmSetWindowAttribute(HWND hwnd, DWORD dwAttribute, LPCVOID pvAttribute, DWORD cbAttribute)`
    pub fn dwm_set_window_attribute(
        &mut self,
        hwnd: Hwnd,
        attribute: u32,
        value: DwmAttrValue,
    ) -> Hresult {
        let hr = self.apply_set_window_attribute(hwnd, attribute, value);
        self.call_log.record(
            DwmApiName::DwmSetWindowAttribute,
            hwnd,
            DwmApiCallDetail::SetWindowAttribute { attribute, value },
            hr,
        );
        hr
    }

    fn apply_set_window_attribute(
        &mut self,
        hwnd: Hwnd,
        attribute: u32,
        value: DwmAttrValue,
    ) -> Hresult {
        if hwnd == 0 {
            return E_HANDLE;
        }
        let edition = self.edition;
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return E_HANDLE;
        };

        let as_bool = |v: DwmAttrValue| -> Option<bool> {
            match v {
                DwmAttrValue::Bool(b) => Some(b),
                DwmAttrValue::U32(n) => Some(n != 0),
                DwmAttrValue::Rect(_) => None,
            }
        };
        let as_u32 = |v: DwmAttrValue| -> Option<u32> {
            match v {
                DwmAttrValue::U32(n) => Some(n),
                DwmAttrValue::Bool(b) => Some(u32::from(b)),
                DwmAttrValue::Rect(_) => None,
            }
        };

        match attribute {
            // Read-only attributes reject writes with E_INVALIDARG.
            DWMWA_NCRENDERING_ENABLED
            | DWMWA_CAPTION_BUTTON_BOUNDS
            | DWMWA_EXTENDED_FRAME_BOUNDS
            | DWMWA_CLOAKED
            | DWMWA_VISIBLE_FRAME_BORDER_THICKNESS => E_INVALIDARG,

            DWMWA_NCRENDERING_POLICY => match as_u32(value).and_then(DwmNcRenderingPolicy::from_u32)
            {
                Some(policy) => {
                    win.nc_rendering_policy = policy;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_TRANSITIONS_FORCEDISABLED => match as_bool(value) {
                Some(b) => {
                    win.transitions_force_disabled = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_ALLOW_NCPAINT => match as_bool(value) {
                Some(b) => {
                    win.allow_nc_paint = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_NONCLIENT_RTL_LAYOUT => match as_bool(value) {
                Some(b) => {
                    win.nonclient_rtl_layout = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_FORCE_ICONIC_REPRESENTATION => match as_bool(value) {
                Some(b) => {
                    win.force_iconic_representation = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_FLIP3D_POLICY => match as_u32(value).and_then(DwmFlip3dPolicy::from_u32) {
                Some(policy) => {
                    win.flip3d_policy = policy;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_HAS_ICONIC_BITMAP => match as_bool(value) {
                Some(b) => {
                    win.has_iconic_bitmap = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_DISALLOW_PEEK => match as_bool(value) {
                Some(b) => {
                    win.disallow_peek = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_EXCLUDED_FROM_PEEK => match as_bool(value) {
                Some(b) => {
                    win.excluded_from_peek = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_CLOAK => {
                if matches!(edition, DwmEdition::Vista | DwmEdition::Win7) {
                    return E_INVALIDARG;
                }
                match as_bool(value) {
                    Some(true) => {
                        win.cloaked_flags |= DWM_CLOAKED_APP;
                        S_OK
                    }
                    Some(false) => {
                        win.cloaked_flags &= !DWM_CLOAKED_APP;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_FREEZE_REPRESENTATION => match as_bool(value) {
                Some(b) => {
                    win.freeze_representation = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_PASSIVE_UPDATE_MODE => match as_bool(value) {
                Some(b) => {
                    win.passive_update_mode = b;
                    S_OK
                }
                None => E_INVALIDARG,
            },
            DWMWA_USE_HOSTBACKDROPBRUSH => {
                if !edition.supports_host_backdrop_acrylic() {
                    return E_INVALIDARG;
                }
                match as_bool(value) {
                    Some(b) => {
                        win.use_host_backdrop_brush = b;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 | DWMWA_USE_IMMERSIVE_DARK_MODE => {
                if !edition.supports_dark_mode() {
                    return E_INVALIDARG;
                }
                match as_bool(value) {
                    Some(b) => {
                        win.immersive_dark_mode = b;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_WINDOW_CORNER_PREFERENCE => {
                if !edition.supports_win11_chrome_attrs() {
                    return E_INVALIDARG;
                }
                match as_u32(value).and_then(DwmWindowCornerPreference::from_u32) {
                    Some(pref) => {
                        win.corner_preference = pref;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_BORDER_COLOR => {
                if !edition.supports_win11_chrome_attrs() {
                    return E_INVALIDARG;
                }
                match as_u32(value) {
                    Some(color) => {
                        win.border_color = color;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_CAPTION_COLOR => {
                if !edition.supports_win11_chrome_attrs() {
                    return E_INVALIDARG;
                }
                match as_u32(value) {
                    Some(color) => {
                        win.caption_color = color;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_TEXT_COLOR => {
                if !edition.supports_win11_chrome_attrs() {
                    return E_INVALIDARG;
                }
                match as_u32(value) {
                    Some(color) => {
                        win.text_color = color;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            DWMWA_SYSTEMBACKDROP_TYPE => {
                if !edition.supports_win11_chrome_attrs() {
                    return E_INVALIDARG;
                }
                match as_u32(value).and_then(DwmSystemBackdropType::from_u32) {
                    Some(backdrop) => {
                        win.system_backdrop = backdrop;
                        S_OK
                    }
                    None => E_INVALIDARG,
                }
            }
            _ => E_INVALIDARG,
        }
    }

    /// `DwmGetWindowAttribute(HWND hwnd, DWORD dwAttribute, PVOID pvAttribute, DWORD cbAttribute)`
    pub fn dwm_get_window_attribute(
        &mut self,
        hwnd: Hwnd,
        attribute: u32,
    ) -> (Hresult, Option<DwmAttrValue>) {
        let (hr, result) = self.query_window_attribute(hwnd, attribute);
        self.call_log.record(
            DwmApiName::DwmGetWindowAttribute,
            hwnd,
            DwmApiCallDetail::GetWindowAttribute { attribute, result },
            hr,
        );
        (hr, result)
    }

    fn query_window_attribute(&self, hwnd: Hwnd, attribute: u32) -> (Hresult, Option<DwmAttrValue>) {
        if hwnd == 0 {
            return (E_HANDLE, None);
        }
        let Some(win) = self.windows.get(&hwnd) else {
            return (E_HANDLE, None);
        };

        let geom = self.compute_window_geometry_for(win);
        match attribute {
            DWMWA_NCRENDERING_ENABLED => {
                let nc_enabled = self.composition_enabled
                    && !matches!(win.nc_rendering_policy, DwmNcRenderingPolicy::Disabled);
                (S_OK, Some(DwmAttrValue::Bool(nc_enabled)))
            }
            DWMWA_NCRENDERING_POLICY => {
                (S_OK, Some(DwmAttrValue::U32(win.nc_rendering_policy as u32)))
            }
            DWMWA_CAPTION_BUTTON_BOUNDS => {
                (S_OK, Some(DwmAttrValue::Rect(geom.caption_button_bounds)))
            }
            DWMWA_EXTENDED_FRAME_BOUNDS => {
                (S_OK, Some(DwmAttrValue::Rect(geom.extended_frame_bounds)))
            }
            DWMWA_CLOAKED => {
                if matches!(self.edition, DwmEdition::Vista | DwmEdition::Win7) {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::U32(win.cloaked_flags)))
                }
            }
            DWMWA_USE_HOSTBACKDROPBRUSH => {
                if !self.edition.supports_host_backdrop_acrylic() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::Bool(win.use_host_backdrop_brush)))
                }
            }
            DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 | DWMWA_USE_IMMERSIVE_DARK_MODE => {
                if !self.edition.supports_dark_mode() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::Bool(win.immersive_dark_mode)))
                }
            }
            DWMWA_WINDOW_CORNER_PREFERENCE => {
                if !self.edition.supports_win11_chrome_attrs() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::U32(win.corner_preference as u32)))
                }
            }
            DWMWA_BORDER_COLOR => {
                if !self.edition.supports_win11_chrome_attrs() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::U32(win.border_color)))
                }
            }
            DWMWA_CAPTION_COLOR => {
                if !self.edition.supports_win11_chrome_attrs() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::U32(win.caption_color)))
                }
            }
            DWMWA_TEXT_COLOR => {
                if !self.edition.supports_win11_chrome_attrs() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::U32(win.text_color)))
                }
            }
            DWMWA_VISIBLE_FRAME_BORDER_THICKNESS => {
                if !matches!(self.edition, DwmEdition::Win10 | DwmEdition::Win11) {
                    (E_INVALIDARG, None)
                } else {
                    (
                        S_OK,
                        Some(DwmAttrValue::U32(geom.visible_border_thickness)),
                    )
                }
            }
            DWMWA_SYSTEMBACKDROP_TYPE => {
                if !self.edition.supports_win11_chrome_attrs() {
                    (E_INVALIDARG, None)
                } else {
                    (S_OK, Some(DwmAttrValue::U32(win.system_backdrop as u32)))
                }
            }
            _ => (E_INVALIDARG, None),
        }
    }

    /// `DwmRegisterThumbnail(HWND hwndDestination, HWND hwndSource, PHTHUMBNAIL phThumbnailId)`
    pub fn dwm_register_thumbnail(
        &mut self,
        hwnd_destination: Hwnd,
        hwnd_source: Hwnd,
    ) -> (Hresult, Option<Hthumbnail>) {
        let (hr, thumb_id) = if !self.composition_enabled {
            (DWM_E_COMPOSITIONDISABLED, None)
        } else if hwnd_destination == 0
            || hwnd_source == 0
            || hwnd_destination == hwnd_source
            || !self.windows.contains_key(&hwnd_destination)
            || !self.windows.contains_key(&hwnd_source)
        {
            (E_INVALIDARG, None)
        } else {
            let id = self.next_thumbnail_id;
            self.next_thumbnail_id += 1;
            let src_rect = self.windows[&hwnd_source].window_rect;
            let record = DwmThumbnailRecord {
                handle: id,
                hwnd_destination,
                hwnd_source,
                rc_destination: DwmRect::default(),
                rc_source: DwmRect::new(0, 0, src_rect.width(), src_rect.height()),
                opacity: 255,
                visible: true,
                source_client_area_only: false,
            };
            self.thumbnails.insert(id, record);
            (S_OK, Some(id))
        };

        self.call_log.record(
            DwmApiName::DwmRegisterThumbnail,
            hwnd_destination,
            DwmApiCallDetail::RegisterThumbnail {
                hwnd_destination,
                hwnd_source,
                thumbnail: thumb_id,
            },
            hr,
        );
        (hr, thumb_id)
    }

    /// `DwmUnregisterThumbnail(HTHUMBNAIL hThumbnailId)`
    pub fn dwm_unregister_thumbnail(&mut self, thumbnail: Hthumbnail) -> Hresult {
        let (hr, dst_hwnd) = match self.thumbnails.remove(&thumbnail) {
            Some(rec) => (S_OK, rec.hwnd_destination),
            None => (E_HANDLE, 0),
        };
        self.call_log.record(
            DwmApiName::DwmUnregisterThumbnail,
            dst_hwnd,
            DwmApiCallDetail::UnregisterThumbnail { thumbnail },
            hr,
        );
        hr
    }

    /// `DwmUpdateThumbnailProperties(HTHUMBNAIL hThumbnailId, const DWM_THUMBNAIL_PROPERTIES *ptnProperties)`
    pub fn dwm_update_thumbnail_properties(
        &mut self,
        thumbnail: Hthumbnail,
        props: DwmThumbnailProperties,
    ) -> Hresult {
        let (hr, dst_hwnd) = if !self.composition_enabled {
            (DWM_E_COMPOSITIONDISABLED, 0)
        } else if let Some(rec) = self.thumbnails.get_mut(&thumbnail) {
            if (props.dw_flags & DWM_TNP_RECTDESTINATION) != 0 {
                if !props.rc_destination.is_valid() {
                    let dst = rec.hwnd_destination;
                    self.call_log.record(
                        DwmApiName::DwmUpdateThumbnailProperties,
                        dst,
                        DwmApiCallDetail::UpdateThumbnailProperties { thumbnail, props },
                        E_INVALIDARG,
                    );
                    return E_INVALIDARG;
                }
                rec.rc_destination = props.rc_destination;
            }
            if (props.dw_flags & DWM_TNP_RECTSOURCE) != 0 {
                if !props.rc_source.is_valid() {
                    let dst = rec.hwnd_destination;
                    self.call_log.record(
                        DwmApiName::DwmUpdateThumbnailProperties,
                        dst,
                        DwmApiCallDetail::UpdateThumbnailProperties { thumbnail, props },
                        E_INVALIDARG,
                    );
                    return E_INVALIDARG;
                }
                rec.rc_source = props.rc_source;
            }
            if (props.dw_flags & DWM_TNP_OPACITY) != 0 {
                rec.opacity = props.opacity;
            }
            if (props.dw_flags & DWM_TNP_VISIBLE) != 0 {
                rec.visible = props.f_visible;
            }
            if (props.dw_flags & DWM_TNP_SOURCECLIENTAREAONLY) != 0 {
                rec.source_client_area_only = props.f_source_client_area_only;
            }
            (S_OK, rec.hwnd_destination)
        } else {
            (E_HANDLE, 0)
        };

        self.call_log.record(
            DwmApiName::DwmUpdateThumbnailProperties,
            dst_hwnd,
            DwmApiCallDetail::UpdateThumbnailProperties { thumbnail, props },
            hr,
        );
        hr
    }

    /// `DwmQueryThumbnailSourceSize(HTHUMBNAIL hThumbnail, PSIZE pSize)`
    pub fn dwm_query_thumbnail_source_size(
        &mut self,
        thumbnail: Hthumbnail,
    ) -> (Hresult, Option<DwmSize>) {
        let (hr, dst_hwnd, size) = if !self.composition_enabled {
            (DWM_E_COMPOSITIONDISABLED, 0, None)
        } else if let Some(rec) = self.thumbnails.get(&thumbnail) {
            if let Some(src) = self.windows.get(&rec.hwnd_source) {
                let r = if rec.source_client_area_only {
                    src.client_rect
                } else {
                    src.window_rect
                };
                (
                    S_OK,
                    rec.hwnd_destination,
                    Some(DwmSize {
                        cx: r.width(),
                        cy: r.height(),
                    }),
                )
            } else {
                (E_HANDLE, rec.hwnd_destination, None)
            }
        } else {
            (E_HANDLE, 0, None)
        };

        self.call_log.record(
            DwmApiName::DwmQueryThumbnailSourceSize,
            dst_hwnd,
            DwmApiCallDetail::QueryThumbnailSourceSize { thumbnail, size },
            hr,
        );
        (hr, size)
    }

    // -----------------------------------------------------------------------
    // Geometry resolution and per-edition shape/geometry verifier
    // -----------------------------------------------------------------------

    /// Computes resolved `udwm.dll` geometry and visual shape for `hwnd`.
    pub fn compute_window_geometry(&self, hwnd: Hwnd) -> Option<DwmWindowGeometry> {
        self.windows
            .get(&hwnd)
            .map(|w| self.compute_window_geometry_for(w))
    }

    fn compute_window_geometry_for(&self, win: &DwmWindowState) -> DwmWindowGeometry {
        let metrics = self.edition.frame_metrics();

        let extended_frame_bounds = if !self.composition_enabled || win.maximized {
            win.window_rect
        } else {
            DwmRect::new(
                win.window_rect.left + metrics.invisible_border_left,
                win.window_rect.top + metrics.invisible_border_top,
                win.window_rect.right - metrics.invisible_border_right,
                win.window_rect.bottom - metrics.invisible_border_bottom,
            )
        };

        let caption_button_bounds = if win.has_caption {
            let right = extended_frame_bounds.right - metrics.visible_border_thickness as i32;
            let left = (right - metrics.caption_buttons_width).max(extended_frame_bounds.left);
            let top = extended_frame_bounds.top + metrics.visible_border_thickness as i32;
            let bottom = (top + metrics.caption_buttons_height).min(extended_frame_bounds.bottom);
            DwmRect::new(left, top, right, bottom)
        } else {
            DwmRect::default()
        };

        let corner_radius_px = if !self.composition_enabled || win.maximized {
            0
        } else {
            match self.edition {
                DwmEdition::Vista | DwmEdition::Win7 => metrics.default_corner_radius,
                DwmEdition::Win81 | DwmEdition::Win10 => 0,
                DwmEdition::Win11 => match win.corner_preference {
                    DwmWindowCornerPreference::Default | DwmWindowCornerPreference::Round => 8,
                    DwmWindowCornerPreference::RoundSmall => 4,
                    DwmWindowCornerPreference::DoNotRound => 0,
                },
            }
        };

        let backdrop = if !self.composition_enabled {
            ResolvedBackdrop::ClassicOpaque
        } else {
            match self.edition {
                DwmEdition::Vista | DwmEdition::Win7 => ResolvedBackdrop::AeroGlass,
                DwmEdition::Win81 => ResolvedBackdrop::FlatSolid,
                DwmEdition::Win10 => {
                    if win.use_host_backdrop_brush {
                        ResolvedBackdrop::AcrylicHostBackdrop
                    } else {
                        ResolvedBackdrop::FlatSolid
                    }
                }
                DwmEdition::Win11 => match win.system_backdrop {
                    DwmSystemBackdropType::MainWindowMica => ResolvedBackdrop::Mica,
                    DwmSystemBackdropType::TransientWindowAcrylic => ResolvedBackdrop::Acrylic,
                    DwmSystemBackdropType::TabbedWindowMicaAlt => ResolvedBackdrop::MicaAlt,
                    DwmSystemBackdropType::Auto => {
                        if win.use_host_backdrop_brush {
                            ResolvedBackdrop::AcrylicHostBackdrop
                        } else {
                            ResolvedBackdrop::Mica
                        }
                    }
                    DwmSystemBackdropType::None => ResolvedBackdrop::FlatSolid,
                },
            }
        };

        let blur_behind_active = self.composition_enabled
            && self.edition.supports_aero_glass()
            && win.blur_behind.f_enable;

        DwmWindowGeometry {
            hwnd: win.hwnd,
            edition: self.edition,
            composition_enabled: self.composition_enabled,
            window_rect: win.window_rect,
            extended_frame_bounds,
            caption_button_bounds,
            visible_border_thickness: metrics.visible_border_thickness,
            corner_radius_px,
            backdrop,
            dark_mode: win.immersive_dark_mode,
            glass_extended: self.composition_enabled && win.frame_margins.has_extension(),
            sheet_of_glass: self.composition_enabled && win.frame_margins.is_sheet_of_glass(),
            blur_behind_active,
        }
    }

    /// Runs the per-edition shape and geometry verifier against `hwnd`.
    pub fn verify_window_geometry(&self, hwnd: Hwnd) -> Option<DwmGeometryReport> {
        let win = self.windows.get(&hwnd)?;
        let geom = self.compute_window_geometry_for(win);
        Some(DwmGeometryVerifier::verify(win, geom))
    }
}

/// Stateless per-edition shape and geometry invariant verifier.
pub struct DwmGeometryVerifier;

impl DwmGeometryVerifier {
    pub fn verify(win: &DwmWindowState, geom: DwmWindowGeometry) -> DwmGeometryReport {
        let mut violations = Vec::new();
        let metrics = geom.edition.frame_metrics();

        if !geom.window_rect.is_valid() {
            violations.push("window_rect has negative width or height".to_string());
        }
        if !geom.extended_frame_bounds.is_valid() {
            violations.push("extended_frame_bounds has negative width or height".to_string());
        }
        if !geom.window_rect.contains_rect(geom.extended_frame_bounds) {
            violations.push(
                "extended_frame_bounds must lie inside window_rect".to_string(),
            );
        }

        // Verify invisible resize border insets per edition.
        let expected_left_inset = if geom.composition_enabled && !win.maximized {
            metrics.invisible_border_left
        } else {
            0
        };
        let expected_right_inset = if geom.composition_enabled && !win.maximized {
            metrics.invisible_border_right
        } else {
            0
        };
        let expected_bottom_inset = if geom.composition_enabled && !win.maximized {
            metrics.invisible_border_bottom
        } else {
            0
        };
        if geom.extended_frame_bounds.left - geom.window_rect.left != expected_left_inset {
            violations.push(format!(
                "left inset mismatch for {:?}: expected {}, got {}",
                geom.edition,
                expected_left_inset,
                geom.extended_frame_bounds.left - geom.window_rect.left
            ));
        }
        if geom.window_rect.right - geom.extended_frame_bounds.right != expected_right_inset {
            violations.push(format!(
                "right inset mismatch for {:?}: expected {}, got {}",
                geom.edition,
                expected_right_inset,
                geom.window_rect.right - geom.extended_frame_bounds.right
            ));
        }
        if geom.window_rect.bottom - geom.extended_frame_bounds.bottom != expected_bottom_inset {
            violations.push(format!(
                "bottom inset mismatch for {:?}: expected {}, got {}",
                geom.edition,
                expected_bottom_inset,
                geom.window_rect.bottom - geom.extended_frame_bounds.bottom
            ));
        }

        // Verify corner radius rules per edition.
        if win.maximized && geom.corner_radius_px != 0 {
            violations.push("maximized windows must have 0px corner radius".to_string());
        }
        match geom.edition {
            DwmEdition::Win81 | DwmEdition::Win10 if geom.corner_radius_px != 0 => {
                violations.push(format!(
                    "{:?} flat DWM windows must have 0px corner radius",
                    geom.edition
                ));
            }
            DwmEdition::Win11 if geom.composition_enabled && !win.maximized => {
                let expected_r = match win.corner_preference {
                    DwmWindowCornerPreference::Default | DwmWindowCornerPreference::Round => 8,
                    DwmWindowCornerPreference::RoundSmall => 4,
                    DwmWindowCornerPreference::DoNotRound => 0,
                };
                if geom.corner_radius_px != expected_r {
                    violations.push(format!(
                        "Win11 corner radius mismatch: expected {}px, got {}px",
                        expected_r, geom.corner_radius_px
                    ));
                }
            }
            _ => {}
        }

        // Verify composition availability rules.
        if !geom.edition.can_disable_composition() && !geom.composition_enabled {
            violations.push(format!(
                "{:?} cannot disable DWM composition",
                geom.edition
            ));
        }

        // Verify Aero blur-behind is never active on Win 8.1+.
        if !geom.edition.supports_aero_glass() && geom.blur_behind_active {
            violations.push(format!(
                "{:?} must not activate Aero glass blur-behind",
                geom.edition
            ));
        }

        // Verify caption button bounds fit within extended frame bounds.
        if win.has_caption
            && geom.extended_frame_bounds.width() >= metrics.caption_buttons_width
            && !geom
                .extended_frame_bounds
                .contains_rect(geom.caption_button_bounds)
        {
            violations.push(
                "caption_button_bounds must lie inside extended_frame_bounds".to_string(),
            );
        }

        DwmGeometryReport {
            geometry: geom,
            violations,
        }
    }
}

// ---------------------------------------------------------------------------
// Per-edition Aero Snap (Edge Half-Snap, Corner Quarter-Snap, Preview Overlay)
// ---------------------------------------------------------------------------

/// Corner hotzone size in pixels on Windows 10 and Windows 11 (24x24 px).
pub const AERO_SNAP_CORNER_HOTZONE_PX: i32 = 24;
/// Edge hotzone thickness in pixels on Windows 7, 8.1, 10, and 11 (12 px).
pub const AERO_SNAP_EDGE_HOTZONE_PX: i32 = 12;
/// Duration of the translucent snap preview expansion animation in milliseconds.
pub const AERO_SNAP_PREVIEW_DURATION_MS: f32 = 160.0;
/// Subtle outer/inner snap layout gap in pixels on Windows 11.
pub const AERO_SNAP_WIN11_GAP_PX: i32 = 4;

#[inline]
const fn px_rect_to_dwm_rect(r: PxRect) -> DwmRect {
    DwmRect::new(r.x, r.y, r.x + r.w, r.y + r.h)
}

#[inline]
fn lerp_i32(a: i32, b: i32, t: f32) -> i32 {
    let v = (a as f32) + ((b - a) as f32) * t;
    v.round() as i32
}

/// Active Aero Snap target zone for a dragged or keyboard-snapped window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum AeroSnapZone {
    #[default]
    None,
    Maximize,
    LeftHalf,
    RightHalf,
    TopLeftQuarter,
    TopRightQuarter,
    BottomLeftQuarter,
    BottomRightQuarter,
}

impl AeroSnapZone {
    pub const fn is_active(self) -> bool {
        !matches!(self, Self::None)
    }

    pub const fn is_half(self) -> bool {
        matches!(self, Self::LeftHalf | Self::RightHalf)
    }

    pub const fn is_quarter(self) -> bool {
        matches!(
            self,
            Self::TopLeftQuarter
                | Self::TopRightQuarter
                | Self::BottomLeftQuarter
                | Self::BottomRightQuarter
        )
    }
}

/// Windows edition classification for Aero Snap capability and preview overlay style.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AeroSnapEdition {
    Win1,
    Win2,
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Vista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl AeroSnapEdition {
    pub const ALL: [AeroSnapEdition; 14] = [
        Self::Win1,
        Self::Win2,
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::Vista,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    pub const fn capability(self) -> AeroSnapCapability {
        AeroSnapCapability::for_edition(self)
    }
}

impl From<DwmEdition> for AeroSnapEdition {
    fn from(edition: DwmEdition) -> Self {
        match edition {
            DwmEdition::Vista => Self::Vista,
            DwmEdition::Win7 => Self::Win7,
            DwmEdition::Win81 => Self::Win81,
            DwmEdition::Win10 => Self::Win10,
            DwmEdition::Win11 => Self::Win11,
        }
    }
}

/// Per-edition Aero Snap capability tier.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AeroSnapCapability {
    /// Windows 1.0 through Windows XP: Aero Snap is unavailable.
    None,
    /// Windows Vista and Windows 7: left/right edge half-snap and top maximize
    /// (corners fall back to left/right half-snap).
    EdgeOnly,
    /// Windows 8.1, Windows 10, and Windows 11: full 4-corner quarter-snap,
    /// edge half-snap, and top maximize.
    FullQuarter,
}

impl AeroSnapCapability {
    pub const fn for_edition(edition: AeroSnapEdition) -> Self {
        match edition {
            AeroSnapEdition::Win1
            | AeroSnapEdition::Win2
            | AeroSnapEdition::Win31
            | AeroSnapEdition::Win95
            | AeroSnapEdition::Win98
            | AeroSnapEdition::WinMe
            | AeroSnapEdition::WinNt4
            | AeroSnapEdition::Win2000
            | AeroSnapEdition::WinXp => Self::None,
            AeroSnapEdition::Vista | AeroSnapEdition::Win7 => Self::EdgeOnly,
            AeroSnapEdition::Win81 | AeroSnapEdition::Win10 | AeroSnapEdition::Win11 => {
                Self::FullQuarter
            }
        }
    }

    pub const fn supports_edge_snap(self) -> bool {
        !matches!(self, Self::None)
    }

    pub const fn supports_quarter_snap(self) -> bool {
        matches!(self, Self::FullQuarter)
    }
}

/// Arrow direction for `Win+Left`, `Win+Right`, `Win+Up`, and `Win+Down` keyboard snap.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AeroSnapArrow {
    Left,
    Right,
    Up,
    Down,
}

/// Live Aero Snap drag-preview and animation state.
#[derive(Clone, Debug, PartialEq)]
pub struct AeroSnapState {
    pub active_zone: AeroSnapZone,
    pub origin_rect: PxRect,
    pub target_rect: PxRect,
    pub current_preview_rect: PxRect,
    pub elapsed_ms: f32,
    pub progress: f32,
    pub visible: bool,
}

impl Default for AeroSnapState {
    fn default() -> Self {
        Self::new()
    }
}

impl AeroSnapState {
    pub const fn new() -> Self {
        let empty = PxRect {
            x: 0,
            y: 0,
            w: 0,
            h: 0,
        };
        Self {
            active_zone: AeroSnapZone::None,
            origin_rect: empty,
            target_rect: empty,
            current_preview_rect: empty,
            elapsed_ms: 0.0,
            progress: 0.0,
            visible: false,
        }
    }

    /// Resets the snap preview overlay to hidden and inactive.
    pub fn clear(&mut self) {
        self.active_zone = AeroSnapZone::None;
        self.elapsed_ms = 0.0;
        self.progress = 0.0;
        self.visible = false;
    }

    /// Hit-tests a dragged pointer coordinate against `work_area` edges and corners
    /// according to `edition` capability rules.
    ///
    /// - Win 3.1 through Vista: always returns `AeroSnapZone::None`.
    /// - Win 7 and Win 8.1: 12px edge hotzones (`LeftHalf`, `RightHalf`, `Maximize`);
    ///   corners fall back to `LeftHalf` or `RightHalf`.
    /// - Win 10 and Win 11: 24x24px corner hotzones for quarter-snap plus 12px edge
    ///   hotzones for half-snap and `Maximize`.
    pub fn hit_test_drag_point(
        edition: AeroSnapEdition,
        pointer_x: i32,
        pointer_y: i32,
        work_area: PxRect,
    ) -> AeroSnapZone {
        let cap = edition.capability();
        if cap == AeroSnapCapability::None || work_area.w <= 0 || work_area.h <= 0 {
            return AeroSnapZone::None;
        }

        let left = work_area.x;
        let right = work_area.x + work_area.w;
        let top = work_area.y;
        let bottom = work_area.y + work_area.h;

        if cap == AeroSnapCapability::FullQuarter {
            let corner_left = pointer_x < left + AERO_SNAP_CORNER_HOTZONE_PX;
            let corner_right = pointer_x >= right - AERO_SNAP_CORNER_HOTZONE_PX;
            let corner_top = pointer_y < top + AERO_SNAP_CORNER_HOTZONE_PX;
            let corner_bottom = pointer_y >= bottom - AERO_SNAP_CORNER_HOTZONE_PX;

            if corner_left && corner_top {
                return AeroSnapZone::TopLeftQuarter;
            }
            if corner_right && corner_top {
                return AeroSnapZone::TopRightQuarter;
            }
            if corner_left && corner_bottom {
                return AeroSnapZone::BottomLeftQuarter;
            }
            if corner_right && corner_bottom {
                return AeroSnapZone::BottomRightQuarter;
            }
        }

        // Check left/right edges before top edge so Win 7/8.1 corner drags fall back
        // to LeftHalf/RightHalf instead of Maximize.
        if pointer_x < left + AERO_SNAP_EDGE_HOTZONE_PX {
            return AeroSnapZone::LeftHalf;
        }
        if pointer_x >= right - AERO_SNAP_EDGE_HOTZONE_PX {
            return AeroSnapZone::RightHalf;
        }
        if pointer_y < top + AERO_SNAP_EDGE_HOTZONE_PX {
            return AeroSnapZone::Maximize;
        }

        AeroSnapZone::None
    }

    /// Computes the exact target window rectangle for `zone` inside `work_area`.
    ///
    /// On Windows 7, 8.1, and 10, snapped halves and quarters tile `work_area`
    /// edge-to-edge with zero gap. On Windows 11, snapped halves and quarters use
    /// a subtle 4px gap while `Maximize` fills the full `work_area`.
    pub fn compute_target_rect(
        zone: AeroSnapZone,
        work_area: PxRect,
        edition: AeroSnapEdition,
    ) -> PxRect {
        let cap = edition.capability();
        if zone == AeroSnapZone::None
            || cap == AeroSnapCapability::None
            || work_area.w <= 0
            || work_area.h <= 0
        {
            return PxRect {
                x: work_area.x,
                y: work_area.y,
                w: 0,
                h: 0,
            };
        }

        let effective_zone = if cap == AeroSnapCapability::EdgeOnly {
            match zone {
                AeroSnapZone::TopLeftQuarter | AeroSnapZone::BottomLeftQuarter => {
                    AeroSnapZone::LeftHalf
                }
                AeroSnapZone::TopRightQuarter | AeroSnapZone::BottomRightQuarter => {
                    AeroSnapZone::RightHalf
                }
                other => other,
            }
        } else {
            zone
        };

        if effective_zone == AeroSnapZone::Maximize {
            return work_area;
        }

        let gap = if edition == AeroSnapEdition::Win11
            && work_area.w > AERO_SNAP_WIN11_GAP_PX * 4
            && work_area.h > AERO_SNAP_WIN11_GAP_PX * 4
        {
            AERO_SNAP_WIN11_GAP_PX
        } else {
            0
        };

        let left_x = work_area.x + gap;
        let left_w = (work_area.w - 3 * gap) / 2;
        let right_x = left_x + left_w + gap;
        let right_w = work_area.w - 3 * gap - left_w;

        let full_y = work_area.y + gap;
        let full_h = work_area.h - 2 * gap;

        let top_y = work_area.y + gap;
        let top_h = (work_area.h - 3 * gap) / 2;
        let bottom_y = top_y + top_h + gap;
        let bottom_h = work_area.h - 3 * gap - top_h;

        match effective_zone {
            AeroSnapZone::LeftHalf => PxRect {
                x: left_x,
                y: full_y,
                w: left_w,
                h: full_h,
            },
            AeroSnapZone::RightHalf => PxRect {
                x: right_x,
                y: full_y,
                w: right_w,
                h: full_h,
            },
            AeroSnapZone::TopLeftQuarter => PxRect {
                x: left_x,
                y: top_y,
                w: left_w,
                h: top_h,
            },
            AeroSnapZone::TopRightQuarter => PxRect {
                x: right_x,
                y: top_y,
                w: right_w,
                h: top_h,
            },
            AeroSnapZone::BottomLeftQuarter => PxRect {
                x: left_x,
                y: bottom_y,
                w: left_w,
                h: bottom_h,
            },
            AeroSnapZone::BottomRightQuarter => PxRect {
                x: right_x,
                y: bottom_y,
                w: right_w,
                h: bottom_h,
            },
            AeroSnapZone::Maximize => work_area,
            AeroSnapZone::None => PxRect {
                x: work_area.x,
                y: work_area.y,
                w: 0,
                h: 0,
            },
        }
    }

    /// Starts or updates the animated snap preview overlay from `origin_rect`
    /// toward `zone`'s target rectangle, logging an `AeroSnapPreview` entry when
    /// `call_log` is provided.
    pub fn begin_preview(
        &mut self,
        edition: AeroSnapEdition,
        hwnd: Hwnd,
        zone: AeroSnapZone,
        origin_rect: PxRect,
        work_area: PxRect,
        call_log: Option<&mut DwmApiCallLog>,
    ) {
        if zone == AeroSnapZone::None || edition.capability() == AeroSnapCapability::None {
            self.clear();
            return;
        }
        let target = Self::compute_target_rect(zone, work_area, edition);
        if self.visible && self.active_zone == zone && self.target_rect == target {
            return;
        }
        self.active_zone = zone;
        self.origin_rect = origin_rect;
        self.target_rect = target;
        self.current_preview_rect = origin_rect;
        self.elapsed_ms = 0.0;
        self.progress = 0.0;
        self.visible = true;

        if let Some(log) = call_log {
            log.record(
                DwmApiName::AeroSnapPreview,
                hwnd,
                DwmApiCallDetail::AeroSnapPreview {
                    edition,
                    zone,
                    target_rect: px_rect_to_dwm_rect(target),
                },
                S_OK,
            );
        }
    }

    /// Hit-tests `(pointer_x, pointer_y)` and updates the preview overlay from a
    /// small pointer-anchored origin box, returning the detected `AeroSnapZone`.
    pub fn update_drag_preview(
        &mut self,
        edition: AeroSnapEdition,
        hwnd: Hwnd,
        pointer_x: i32,
        pointer_y: i32,
        work_area: PxRect,
        call_log: Option<&mut DwmApiCallLog>,
    ) -> AeroSnapZone {
        let zone = Self::hit_test_drag_point(edition, pointer_x, pointer_y, work_area);
        let origin = PxRect {
            x: pointer_x.saturating_sub(16),
            y: pointer_y.saturating_sub(12),
            w: 32,
            h: 24,
        };
        self.begin_preview(edition, hwnd, zone, origin, work_area, call_log);
        zone
    }

    /// Advances the translucent snap preview expansion animation using authentic
    /// Windows DWM cubic-bezier(0.1, 0.9, 0.2, 1.0) easing (`0.0 -> 1.0` over `160ms`).
    pub fn tick_preview(&mut self, dt_ms: f32) {
        if !self.visible || !self.active_zone.is_active() {
            return;
        }
        let dt = if dt_ms.is_finite() && dt_ms > 0.0 {
            dt_ms
        } else {
            0.0
        };
        self.elapsed_ms = (self.elapsed_ms + dt).min(AERO_SNAP_PREVIEW_DURATION_MS);
        if self.elapsed_ms >= AERO_SNAP_PREVIEW_DURATION_MS {
            self.progress = 1.0;
            self.current_preview_rect = self.target_rect;
            return;
        }
        let t = (self.elapsed_ms / AERO_SNAP_PREVIEW_DURATION_MS).clamp(0.0, 1.0);
        self.progress = crate::ported::dwm_snap_anim::dwm_ease_out(t);

        self.current_preview_rect = PxRect {
            x: lerp_i32(self.origin_rect.x, self.target_rect.x, self.progress),
            y: lerp_i32(self.origin_rect.y, self.target_rect.y, self.progress),
            w: lerp_i32(self.origin_rect.w, self.target_rect.w, self.progress).max(0),
            h: lerp_i32(self.origin_rect.h, self.target_rect.h, self.progress).max(0),
        };
    }

    /// Renders the edition-authentic translucent snap preview overlay into an
    /// RGBA32 framebuffer (`stride_px * height * 4` bytes).
    ///
    /// - Vista / Win 7 Aero: translucent icy-blue glass (`rgba(160, 210, 255, 0x38)`) +
    ///   2px glossy white/blue Aero border with 6px SDF rounded corners.
    /// - Win 8.1 / Win 10 Fluent: translucent light glass (`rgba(255, 255, 255, 0x28)`) +
    ///   crisp 1px white/gray border.
    /// - Win 11 Mica: 8px SDF rounded translucent Mica preview (`rgba(255, 255, 255, 0x34)`) +
    ///   subtle 1px border + soft elevation shadow.
    pub fn render_snap_preview_rgba32(
        &self,
        buf: &mut [u8],
        stride_px: usize,
        height: usize,
        edition: AeroSnapEdition,
    ) {
        if !self.visible
            || !self.active_zone.is_active()
            || edition.capability() == AeroSnapCapability::None
        {
            return;
        }
        let r = self.current_preview_rect;
        if r.w <= 0 || r.h <= 0 || stride_px == 0 || height == 0 {
            return;
        }
        let expected = stride_px.saturating_mul(height).saturating_mul(4);
        if buf.len() < expected {
            return;
        }

        let w_u32 = stride_px as u32;
        let h_u32 = height as u32;
        let sdf_rect = SdfRect::new(r.x, r.y, r.w, r.h);

        match edition {
            AeroSnapEdition::Vista | AeroSnapEdition::Win7 => {
                let radii = CornerRadii::uniform(6.0);
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    Rgba::new(160, 210, 255, 0x38),
                );
                stroke_rounded_rect_aligned_sdf_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    2.0,
                    StrokeAlign::Inner,
                    Rgba::new(220, 240, 255, 0xDC),
                );
            }
            AeroSnapEdition::Win81 | AeroSnapEdition::Win10 => {
                let radii = CornerRadii::ZERO;
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    Rgba::new(255, 255, 255, 0x28),
                );
                stroke_rounded_rect_aligned_sdf_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    1.0,
                    StrokeAlign::Inner,
                    Rgba::new(235, 235, 235, 0xC8),
                );
            }
            AeroSnapEdition::Win11 => {
                let radii = CornerRadii::uniform(8.0);
                draw_elevation_shadow_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    ElevationPreset::Win11WindowInactive,
                );
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    Rgba::new(255, 255, 255, 0x34),
                );
                stroke_rounded_rect_aligned_sdf_rgba32(
                    buf,
                    w_u32,
                    h_u32,
                    sdf_rect,
                    radii,
                    1.0,
                    StrokeAlign::Inner,
                    Rgba::new(255, 255, 255, 0x88),
                );
            }
            _ => {}
        }
    }

    /// Computes the next `AeroSnapZone` for a `Win+Left/Right/Up/Down` shortcut
    /// transition according to `edition` capability rules.
    pub const fn apply_win_arrow_snap(
        current_zone: AeroSnapZone,
        arrow_dir: AeroSnapArrow,
        edition: AeroSnapEdition,
    ) -> AeroSnapZone {
        let cap = edition.capability();
        if matches!(cap, AeroSnapCapability::None) {
            return AeroSnapZone::None;
        }
        let quarters = matches!(cap, AeroSnapCapability::FullQuarter);

        match arrow_dir {
            AeroSnapArrow::Left => match current_zone {
                AeroSnapZone::None | AeroSnapZone::Maximize => AeroSnapZone::LeftHalf,
                AeroSnapZone::RightHalf => AeroSnapZone::None,
                AeroSnapZone::TopRightQuarter => {
                    if quarters {
                        AeroSnapZone::TopLeftQuarter
                    } else {
                        AeroSnapZone::LeftHalf
                    }
                }
                AeroSnapZone::BottomRightQuarter => {
                    if quarters {
                        AeroSnapZone::BottomLeftQuarter
                    } else {
                        AeroSnapZone::LeftHalf
                    }
                }
                AeroSnapZone::LeftHalf
                | AeroSnapZone::TopLeftQuarter
                | AeroSnapZone::BottomLeftQuarter => AeroSnapZone::LeftHalf,
            },
            AeroSnapArrow::Right => match current_zone {
                AeroSnapZone::None | AeroSnapZone::Maximize => AeroSnapZone::RightHalf,
                AeroSnapZone::LeftHalf => AeroSnapZone::None,
                AeroSnapZone::TopLeftQuarter => {
                    if quarters {
                        AeroSnapZone::TopRightQuarter
                    } else {
                        AeroSnapZone::RightHalf
                    }
                }
                AeroSnapZone::BottomLeftQuarter => {
                    if quarters {
                        AeroSnapZone::BottomRightQuarter
                    } else {
                        AeroSnapZone::RightHalf
                    }
                }
                AeroSnapZone::RightHalf
                | AeroSnapZone::TopRightQuarter
                | AeroSnapZone::BottomRightQuarter => AeroSnapZone::RightHalf,
            },
            AeroSnapArrow::Up => match current_zone {
                AeroSnapZone::None | AeroSnapZone::Maximize => AeroSnapZone::Maximize,
                AeroSnapZone::LeftHalf => {
                    if quarters {
                        AeroSnapZone::TopLeftQuarter
                    } else {
                        AeroSnapZone::Maximize
                    }
                }
                AeroSnapZone::RightHalf => {
                    if quarters {
                        AeroSnapZone::TopRightQuarter
                    } else {
                        AeroSnapZone::Maximize
                    }
                }
                AeroSnapZone::BottomLeftQuarter => AeroSnapZone::LeftHalf,
                AeroSnapZone::BottomRightQuarter => AeroSnapZone::RightHalf,
                AeroSnapZone::TopLeftQuarter | AeroSnapZone::TopRightQuarter => {
                    AeroSnapZone::Maximize
                }
            },
            AeroSnapArrow::Down => match current_zone {
                AeroSnapZone::Maximize | AeroSnapZone::None => AeroSnapZone::None,
                AeroSnapZone::LeftHalf => {
                    if quarters {
                        AeroSnapZone::BottomLeftQuarter
                    } else {
                        AeroSnapZone::None
                    }
                }
                AeroSnapZone::RightHalf => {
                    if quarters {
                        AeroSnapZone::BottomRightQuarter
                    } else {
                        AeroSnapZone::None
                    }
                }
                AeroSnapZone::TopLeftQuarter => AeroSnapZone::LeftHalf,
                AeroSnapZone::TopRightQuarter => AeroSnapZone::RightHalf,
                AeroSnapZone::BottomLeftQuarter | AeroSnapZone::BottomRightQuarter => {
                    AeroSnapZone::None
                }
            },
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const HWND_MAIN: Hwnd = 0x0001_0010;
    const HWND_PREVIEW: Hwnd = 0x0002_0020;

    fn sample_window_rect() -> DwmRect {
        DwmRect::new(100, 80, 900, 680)
    }

    fn sample_client_rect() -> DwmRect {
        DwmRect::new(108, 109, 892, 672)
    }

    #[test]
    fn vista_and_win7_aero_glass_frame_extension_and_composition_toggle() {
        for (edition, expected_radius) in [(DwmEdition::Vista, 6u32), (DwmEdition::Win7, 7u32)] {
            let mut dwm = DwmCompositor::new(edition);
            dwm.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());

            let (hr_en, enabled) = dwm.dwm_is_composition_enabled();
            assert_eq!(hr_en, S_OK);
            assert!(enabled);

            // Extend top toolbar glass by 36px into the client area.
            let margins = DwmMargins::new(0, 0, 36, 0);
            assert_eq!(dwm.dwm_extend_frame_into_client_area(HWND_MAIN, margins), S_OK);

            // Enable Aero blur-behind with region handle.
            let blur = DwmBlurBehind {
                dw_flags: DWM_BB_ENABLE | DWM_BB_BLURREGION | DWM_BB_TRANSITIONONMAXIMIZED,
                f_enable: true,
                h_rgn_blur: 0x0000_BEEF,
                f_transition_on_maximized: true,
            };
            assert_eq!(dwm.dwm_enable_blur_behind_window(HWND_MAIN, blur), S_OK);

            let (hr_bounds, bounds) =
                dwm.dwm_get_window_attribute(HWND_MAIN, DWMWA_EXTENDED_FRAME_BOUNDS);
            assert_eq!(hr_bounds, S_OK);
            assert_eq!(bounds, Some(DwmAttrValue::Rect(sample_window_rect())));

            let report = dwm.verify_window_geometry(HWND_MAIN).expect("window exists");
            assert!(report.is_valid(), "violations: {:?}", report.violations);
            assert_eq!(report.geometry.corner_radius_px, expected_radius);
            assert_eq!(report.geometry.backdrop, ResolvedBackdrop::AeroGlass);
            assert!(report.geometry.glass_extended);
            assert!(!report.geometry.sheet_of_glass);
            assert!(report.geometry.blur_behind_active);

            // Sheet-of-glass (-1, -1, -1, -1) extends glass over the full client area.
            assert_eq!(
                dwm.dwm_extend_frame_into_client_area(HWND_MAIN, DwmMargins::sheet_of_glass()),
                S_OK
            );
            let sog = dwm.compute_window_geometry(HWND_MAIN).unwrap();
            assert!(sog.sheet_of_glass);
            assert!(sog.glass_extended);

            // Vista/7 reject Win 10/11 attributes.
            assert_eq!(
                dwm.dwm_set_window_attribute(
                    HWND_MAIN,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    DwmAttrValue::Bool(true)
                ),
                E_INVALIDARG
            );
            assert_eq!(
                dwm.dwm_set_window_attribute(
                    HWND_MAIN,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    DwmAttrValue::U32(DwmWindowCornerPreference::Round as u32)
                ),
                E_INVALIDARG
            );

            // Vista/7 allow disabling DWM composition.
            assert_eq!(dwm.dwm_enable_composition(DWM_EC_DISABLECOMPOSITION), S_OK);
            assert!(!dwm.is_composition_enabled());
            assert_eq!(
                dwm.dwm_extend_frame_into_client_area(HWND_MAIN, margins),
                DWM_E_COMPOSITIONDISABLED
            );
            let disabled_geom = dwm.compute_window_geometry(HWND_MAIN).unwrap();
            assert_eq!(disabled_geom.backdrop, ResolvedBackdrop::ClassicOpaque);
            assert_eq!(disabled_geom.corner_radius_px, 0);
            assert!(!disabled_geom.blur_behind_active);

            // Re-enable composition.
            assert_eq!(dwm.dwm_enable_composition(DWM_EC_ENABLECOMPOSITION), S_OK);
            assert!(dwm.is_composition_enabled());
        }
    }

    #[test]
    fn win81_and_win10_flat_dwm_bounds_and_composition_persistence() {
        // Windows 8.1: flat 0px corners, 0px invisible border inset, composition cannot disable.
        let mut dwm81 = DwmCompositor::new(DwmEdition::Win81);
        dwm81.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());
        assert_eq!(dwm81.dwm_enable_composition(DWM_EC_DISABLECOMPOSITION), S_OK);
        assert!(dwm81.is_composition_enabled());

        let (hr81, bounds81) =
            dwm81.dwm_get_window_attribute(HWND_MAIN, DWMWA_EXTENDED_FRAME_BOUNDS);
        assert_eq!(hr81, S_OK);
        assert_eq!(bounds81, Some(DwmAttrValue::Rect(sample_window_rect())));
        let rep81 = dwm81.verify_window_geometry(HWND_MAIN).unwrap();
        assert!(rep81.is_valid(), "violations: {:?}", rep81.violations);
        assert_eq!(rep81.geometry.corner_radius_px, 0);
        assert_eq!(rep81.geometry.backdrop, ResolvedBackdrop::FlatSolid);
        assert_eq!(rep81.geometry.visible_border_thickness, 8);

        // Windows 10: 7px invisible left/right/bottom resize border inset, 1px visible border,
        // 0px sharp corners, DarkMode + Acrylic host backdrop supported.
        let mut dwm10 = DwmCompositor::new(DwmEdition::Win10);
        dwm10.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());
        assert_eq!(dwm10.dwm_enable_composition(DWM_EC_DISABLECOMPOSITION), S_OK);
        assert!(dwm10.is_composition_enabled());

        assert_eq!(
            dwm10.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmAttrValue::Bool(true)
            ),
            S_OK
        );
        assert_eq!(
            dwm10.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_USE_HOSTBACKDROPBRUSH,
                DwmAttrValue::Bool(true)
            ),
            S_OK
        );
        // Win 10 rejects Win 11-only corner preference and system backdrop type.
        assert_eq!(
            dwm10.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttrValue::U32(DwmSystemBackdropType::MainWindowMica as u32)
            ),
            E_INVALIDARG
        );

        let (hr10, bounds10) =
            dwm10.dwm_get_window_attribute(HWND_MAIN, DWMWA_EXTENDED_FRAME_BOUNDS);
        assert_eq!(hr10, S_OK);
        assert_eq!(
            bounds10,
            Some(DwmAttrValue::Rect(DwmRect::new(107, 80, 893, 673)))
        );

        let (hr_bdr, bdr) =
            dwm10.dwm_get_window_attribute(HWND_MAIN, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS);
        assert_eq!(hr_bdr, S_OK);
        assert_eq!(bdr, Some(DwmAttrValue::U32(1)));

        let rep10 = dwm10.verify_window_geometry(HWND_MAIN).unwrap();
        assert!(rep10.is_valid(), "violations: {:?}", rep10.violations);
        assert_eq!(rep10.geometry.corner_radius_px, 0);
        assert_eq!(
            rep10.geometry.backdrop,
            ResolvedBackdrop::AcrylicHostBackdrop
        );
        assert!(rep10.geometry.dark_mode);
    }

    #[test]
    fn win11_mica_acrylic_dark_mode_and_8px_rounded_corners() {
        let mut dwm = DwmCompositor::new(DwmEdition::Win11);
        dwm.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());

        assert_eq!(
            dwm.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmAttrValue::Bool(true)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DwmAttrValue::U32(DwmWindowCornerPreference::Round as u32)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttrValue::U32(DwmSystemBackdropType::MainWindowMica as u32)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_BORDER_COLOR,
                DwmAttrValue::U32(0x0044_3322)
            ),
            S_OK
        );

        let (hr_ext, ext) = dwm.dwm_get_window_attribute(HWND_MAIN, DWMWA_EXTENDED_FRAME_BOUNDS);
        assert_eq!(hr_ext, S_OK);
        assert_eq!(
            ext,
            Some(DwmAttrValue::Rect(DwmRect::new(107, 80, 893, 673)))
        );

        let rep = dwm.verify_window_geometry(HWND_MAIN).unwrap();
        assert!(rep.is_valid(), "violations: {:?}", rep.violations);
        assert_eq!(rep.geometry.corner_radius_px, 8);
        assert_eq!(rep.geometry.backdrop, ResolvedBackdrop::Mica);
        assert!(rep.geometry.dark_mode);

        // Switch to Acrylic + RoundSmall (4px).
        assert_eq!(
            dwm.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttrValue::U32(DwmSystemBackdropType::TransientWindowAcrylic as u32)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                HWND_MAIN,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DwmAttrValue::U32(DwmWindowCornerPreference::RoundSmall as u32)
            ),
            S_OK
        );
        let rep_small = dwm.verify_window_geometry(HWND_MAIN).unwrap();
        assert!(rep_small.is_valid(), "violations: {:?}", rep_small.violations);
        assert_eq!(rep_small.geometry.corner_radius_px, 4);
        assert_eq!(rep_small.geometry.backdrop, ResolvedBackdrop::Acrylic);

        // Maximizing squares off rounded corners to 0px and removes invisible resize inset.
        assert!(dwm.set_window_maximized(HWND_MAIN, true));
        let rep_max = dwm.verify_window_geometry(HWND_MAIN).unwrap();
        assert!(rep_max.is_valid(), "violations: {:?}", rep_max.violations);
        assert_eq!(rep_max.geometry.corner_radius_px, 0);
        assert_eq!(rep_max.geometry.extended_frame_bounds, sample_window_rect());
    }

    #[test]
    fn thumbnail_registration_property_updates_and_error_handling() {
        let mut dwm = DwmCompositor::new(DwmEdition::Win7);
        dwm.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());
        dwm.register_window(
            HWND_PREVIEW,
            DwmRect::new(0, 0, 240, 160),
            DwmRect::new(4, 4, 236, 156),
        );

        // Self-thumbnail is rejected with E_INVALIDARG.
        let (hr_self, id_self) = dwm.dwm_register_thumbnail(HWND_MAIN, HWND_MAIN);
        assert_eq!(hr_self, E_INVALIDARG);
        assert_eq!(id_self, None);

        // Register valid thumbnail from HWND_MAIN into HWND_PREVIEW.
        let (hr_reg, thumb_opt) = dwm.dwm_register_thumbnail(HWND_PREVIEW, HWND_MAIN);
        assert_eq!(hr_reg, S_OK);
        let thumb = thumb_opt.expect("valid thumbnail handle");

        let props = DwmThumbnailProperties {
            dw_flags: DWM_TNP_RECTDESTINATION
                | DWM_TNP_OPACITY
                | DWM_TNP_VISIBLE
                | DWM_TNP_SOURCECLIENTAREAONLY,
            rc_destination: DwmRect::new(8, 8, 232, 152),
            rc_source: DwmRect::default(),
            opacity: 220,
            f_visible: true,
            f_source_client_area_only: true,
        };
        assert_eq!(dwm.dwm_update_thumbnail_properties(thumb, props), S_OK);

        let rec = dwm.thumbnail(thumb).expect("thumbnail record");
        assert_eq!(rec.rc_destination, DwmRect::new(8, 8, 232, 152));
        assert_eq!(rec.opacity, 220);
        assert!(rec.visible);
        assert!(rec.source_client_area_only);

        // Query source size reflects client-area-only flag.
        let (hr_sz, sz) = dwm.dwm_query_thumbnail_source_size(thumb);
        assert_eq!(hr_sz, S_OK);
        assert_eq!(
            sz,
            Some(DwmSize {
                cx: sample_client_rect().width(),
                cy: sample_client_rect().height(),
            })
        );

        // Unregister and verify subsequent update fails with E_HANDLE.
        assert_eq!(dwm.dwm_unregister_thumbnail(thumb), S_OK);
        assert_eq!(dwm.dwm_update_thumbnail_properties(thumb, props), E_HANDLE);

        // Disabling composition on Win7 causes new thumbnail registration to fail.
        assert_eq!(dwm.dwm_enable_composition(DWM_EC_DISABLECOMPOSITION), S_OK);
        let (hr_dis, _) = dwm.dwm_register_thumbnail(HWND_PREVIEW, HWND_MAIN);
        assert_eq!(hr_dis, DWM_E_COMPOSITIONDISABLED);
    }

    #[test]
    fn dwmapi_call_order_logging_and_verifier_diagnostics() {
        let mut dwm = DwmCompositor::new(DwmEdition::Win11);
        dwm.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());
        dwm.register_window(
            HWND_PREVIEW,
            DwmRect::new(0, 0, 200, 120),
            DwmRect::new(0, 0, 200, 120),
        );

        let _ = dwm.dwm_is_composition_enabled();
        let _ = dwm.dwm_set_window_attribute(
            HWND_MAIN,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            DwmAttrValue::Bool(true),
        );
        let _ = dwm.dwm_set_window_attribute(
            HWND_MAIN,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            DwmAttrValue::U32(DwmWindowCornerPreference::Round as u32),
        );
        let _ = dwm.dwm_set_window_attribute(
            HWND_MAIN,
            DWMWA_SYSTEMBACKDROP_TYPE,
            DwmAttrValue::U32(DwmSystemBackdropType::MainWindowMica as u32),
        );
        let _ = dwm.dwm_extend_frame_into_client_area(HWND_MAIN, DwmMargins::new(0, 0, 32, 0));
        let _ = dwm.dwm_get_window_attribute(HWND_MAIN, DWMWA_EXTENDED_FRAME_BOUNDS);
        let (_, thumb) = dwm.dwm_register_thumbnail(HWND_PREVIEW, HWND_MAIN);
        let _ = dwm.dwm_update_thumbnail_properties(
            thumb.unwrap(),
            DwmThumbnailProperties {
                dw_flags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE,
                rc_destination: DwmRect::new(4, 4, 196, 116),
                rc_source: DwmRect::default(),
                opacity: 255,
                f_visible: true,
                f_source_client_area_only: false,
            },
        );

        let expected_order = [
            DwmApiName::DwmIsCompositionEnabled,
            DwmApiName::DwmSetWindowAttribute,
            DwmApiName::DwmSetWindowAttribute,
            DwmApiName::DwmSetWindowAttribute,
            DwmApiName::DwmExtendFrameIntoClientArea,
            DwmApiName::DwmGetWindowAttribute,
            DwmApiName::DwmRegisterThumbnail,
            DwmApiName::DwmUpdateThumbnailProperties,
        ];
        assert!(dwm.call_log().verify_exact_order(&expected_order).is_ok());
        assert!(dwm
            .call_log()
            .verify_subsequence(&[
                DwmApiName::DwmSetWindowAttribute,
                DwmApiName::DwmGetWindowAttribute,
                DwmApiName::DwmUpdateThumbnailProperties,
            ])
            .is_ok());

        // Sequence numbers are strictly monotonic 0..len.
        for (idx, entry) in dwm.call_log().entries().iter().enumerate() {
            assert_eq!(entry.seq, idx as u64);
            assert!(succeeded(entry.hresult));
            assert!(!entry.api.symbol_name().is_empty());
        }
        assert_eq!(dwm.call_log().entries_for_hwnd(HWND_MAIN).len(), 5);
        assert_eq!(dwm.call_log().entries_for_hwnd(HWND_PREVIEW).len(), 2);

        // Verify that DwmGeometryVerifier catches tampered geometry invariants.
        let win = dwm.window(HWND_MAIN).unwrap();
        let mut tampered = dwm.compute_window_geometry(HWND_MAIN).unwrap();
        tampered.corner_radius_px = 0;
        let bad_report = DwmGeometryVerifier::verify(win, tampered);
        assert!(!bad_report.is_valid());
        assert!(bad_report
            .violations
            .iter()
            .any(|v| v.contains("Win11 corner radius mismatch")));
    }

    #[test]
    fn aero_snap_capability_matrix_all_editions() {
        let none_editions = [
            AeroSnapEdition::Win1,
            AeroSnapEdition::Win2,
            AeroSnapEdition::Win31,
            AeroSnapEdition::Win95,
            AeroSnapEdition::Win98,
            AeroSnapEdition::WinMe,
            AeroSnapEdition::WinNt4,
            AeroSnapEdition::Win2000,
            AeroSnapEdition::WinXp,
        ];
        for ed in none_editions {
            assert_eq!(ed.capability(), AeroSnapCapability::None);
            assert!(!ed.capability().supports_edge_snap());
            assert!(!ed.capability().supports_quarter_snap());
        }

        for ed in [AeroSnapEdition::Vista, AeroSnapEdition::Win7] {
            assert_eq!(ed.capability(), AeroSnapCapability::EdgeOnly);
            assert!(ed.capability().supports_edge_snap());
            assert!(!ed.capability().supports_quarter_snap());
        }

        for ed in [
            AeroSnapEdition::Win81,
            AeroSnapEdition::Win10,
            AeroSnapEdition::Win11,
        ] {
            assert_eq!(ed.capability(), AeroSnapCapability::FullQuarter);
            assert!(ed.capability().supports_edge_snap());
            assert!(ed.capability().supports_quarter_snap());
        }

        assert_eq!(
            DwmEdition::Vista.aero_snap_capability(),
            AeroSnapCapability::EdgeOnly
        );
        assert_eq!(
            DwmEdition::Win7.aero_snap_capability(),
            AeroSnapCapability::EdgeOnly
        );
        assert_eq!(
            DwmEdition::Win81.aero_snap_capability(),
            AeroSnapCapability::FullQuarter
        );
        assert_eq!(
            DwmEdition::Win10.aero_snap_capability(),
            AeroSnapCapability::FullQuarter
        );
        assert_eq!(
            DwmEdition::Win11.aero_snap_capability(),
            AeroSnapCapability::FullQuarter
        );
    }

    #[test]
    fn aero_snap_hit_test_drag_point_editions_and_corners() {
        let work = PxRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
        };

        // Win 1.0 through XP editions never trigger snap.
        for ed in [
            AeroSnapEdition::Win1,
            AeroSnapEdition::Win2,
            AeroSnapEdition::Win31,
            AeroSnapEdition::Win95,
            AeroSnapEdition::Win98,
            AeroSnapEdition::WinMe,
            AeroSnapEdition::WinNt4,
            AeroSnapEdition::Win2000,
            AeroSnapEdition::WinXp,
        ] {
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 0, 0, work),
                AeroSnapZone::None
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 960, 2, work),
                AeroSnapZone::None
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 1919, 500, work),
                AeroSnapZone::None
            );
        }

        // Vista and Win 7: edge-only (12px); corners fall back to LeftHalf / RightHalf.
        for ed in [AeroSnapEdition::Vista, AeroSnapEdition::Win7] {
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 4, 4, work),
                AeroSnapZone::LeftHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 1916, 4, work),
                AeroSnapZone::RightHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 4, 1036, work),
                AeroSnapZone::LeftHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 1916, 1036, work),
                AeroSnapZone::RightHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 960, 6, work),
                AeroSnapZone::Maximize
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 11, 500, work),
                AeroSnapZone::LeftHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 12, 500, work),
                AeroSnapZone::None
            );
            // Outside 12px edge even if within 24x24 corner box.
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 20, 20, work),
                AeroSnapZone::None
            );
        }

        // Win 8.1, Win 10, and Win 11: 24x24px corner hotzones + 12px edge hotzones.
        for ed in [
            AeroSnapEdition::Win81,
            AeroSnapEdition::Win10,
            AeroSnapEdition::Win11,
        ] {
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 23, 23, work),
                AeroSnapZone::TopLeftQuarter
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 1896, 23, work),
                AeroSnapZone::TopRightQuarter
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 23, 1016, work),
                AeroSnapZone::BottomLeftQuarter
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 1896, 1016, work),
                AeroSnapZone::BottomRightQuarter
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 5, 500, work),
                AeroSnapZone::LeftHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 1915, 500, work),
                AeroSnapZone::RightHalf
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 960, 5, work),
                AeroSnapZone::Maximize
            );
            assert_eq!(
                AeroSnapState::hit_test_drag_point(ed, 500, 500, work),
                AeroSnapZone::None
            );
        }
    }

    #[test]
    fn aero_snap_compute_target_rect_exact_and_win11_gap() {
        let work = PxRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
        };

        // Win 10: exact tiling with zero gap.
        let tl = AeroSnapState::compute_target_rect(
            AeroSnapZone::TopLeftQuarter,
            work,
            AeroSnapEdition::Win10,
        );
        let tr = AeroSnapState::compute_target_rect(
            AeroSnapZone::TopRightQuarter,
            work,
            AeroSnapEdition::Win10,
        );
        let bl = AeroSnapState::compute_target_rect(
            AeroSnapZone::BottomLeftQuarter,
            work,
            AeroSnapEdition::Win10,
        );
        let br = AeroSnapState::compute_target_rect(
            AeroSnapZone::BottomRightQuarter,
            work,
            AeroSnapEdition::Win10,
        );
        assert_eq!(
            tl,
            PxRect {
                x: 0,
                y: 0,
                w: 960,
                h: 520
            }
        );
        assert_eq!(
            tr,
            PxRect {
                x: 960,
                y: 0,
                w: 960,
                h: 520
            }
        );
        assert_eq!(
            bl,
            PxRect {
                x: 0,
                y: 520,
                w: 960,
                h: 520
            }
        );
        assert_eq!(
            br,
            PxRect {
                x: 960,
                y: 520,
                w: 960,
                h: 520
            }
        );
        assert_eq!(
            AeroSnapState::compute_target_rect(
                AeroSnapZone::Maximize,
                work,
                AeroSnapEdition::Win10
            ),
            work
        );

        // Win 7 falls back quarter zones to left/right half.
        assert_eq!(
            AeroSnapState::compute_target_rect(
                AeroSnapZone::TopLeftQuarter,
                work,
                AeroSnapEdition::Win7
            ),
            PxRect {
                x: 0,
                y: 0,
                w: 960,
                h: 1040
            }
        );
        assert_eq!(
            AeroSnapState::compute_target_rect(
                AeroSnapZone::BottomRightQuarter,
                work,
                AeroSnapEdition::Win7
            ),
            PxRect {
                x: 960,
                y: 0,
                w: 960,
                h: 1040
            }
        );

        // Win 11 applies subtle 4px gap between snapped panes while Maximize fills work area.
        let w11_l = AeroSnapState::compute_target_rect(
            AeroSnapZone::LeftHalf,
            work,
            AeroSnapEdition::Win11,
        );
        let w11_r = AeroSnapState::compute_target_rect(
            AeroSnapZone::RightHalf,
            work,
            AeroSnapEdition::Win11,
        );
        assert_eq!(w11_l.x, AERO_SNAP_WIN11_GAP_PX);
        assert_eq!(w11_l.y, AERO_SNAP_WIN11_GAP_PX);
        assert_eq!(w11_r.x - (w11_l.x + w11_l.w), AERO_SNAP_WIN11_GAP_PX);
        assert_eq!(w11_r.x + w11_r.w + AERO_SNAP_WIN11_GAP_PX, work.w);
        assert_eq!(
            AeroSnapState::compute_target_rect(
                AeroSnapZone::Maximize,
                work,
                AeroSnapEdition::Win11
            ),
            work
        );

        // XP returns empty rect.
        let xp_r = AeroSnapState::compute_target_rect(
            AeroSnapZone::LeftHalf,
            work,
            AeroSnapEdition::WinXp,
        );
        assert_eq!(xp_r.w, 0);
        assert_eq!(xp_r.h, 0);
    }

    #[test]
    fn aero_snap_tick_preview_cubic_out_animation() {
        let work = PxRect {
            x: 0,
            y: 0,
            w: 1600,
            h: 900,
        };
        let origin = PxRect {
            x: 10,
            y: 10,
            w: 40,
            h: 30,
        };
        let mut snap = AeroSnapState::new();
        snap.begin_preview(
            AeroSnapEdition::Win11,
            HWND_MAIN,
            AeroSnapZone::LeftHalf,
            origin,
            work,
            None,
        );
        assert!(snap.visible);
        assert_eq!(snap.progress, 0.0);
        assert_eq!(snap.current_preview_rect, origin);

        // Halfway through 160ms (80ms): authentic DWM cubic-bezier(0.1, 0.9, 0.2, 1.0).
        snap.tick_preview(80.0);
        let expected_mid = crate::ported::dwm_snap_anim::dwm_ease_out(0.5);
        assert!((snap.progress - expected_mid).abs() < 1e-5);
        assert!(snap.progress > 0.85 && snap.progress < 1.0);
        assert!(snap.current_preview_rect.w > origin.w);
        assert!(snap.current_preview_rect.w < snap.target_rect.w);

        // Complete animation at >= 160ms clamps cleanly to exact target_rect.
        snap.tick_preview(100.0);
        assert_eq!(snap.progress, 1.0);
        assert_eq!(snap.current_preview_rect, snap.target_rect);
    }

    #[test]
    fn aero_snap_render_preview_rgba32_win7_win10_win11() {
        let w = 128usize;
        let h = 128usize;
        let work = PxRect {
            x: 0,
            y: 0,
            w: 128,
            h: 128,
        };
        let target = PxRect {
            x: 16,
            y: 16,
            w: 96,
            h: 96,
        };

        let make_ready = |ed: AeroSnapEdition| {
            let mut s = AeroSnapState::new();
            s.begin_preview(ed, HWND_MAIN, AeroSnapZone::LeftHalf, target, work, None);
            s.current_preview_rect = target;
            s.progress = 1.0;
            s
        };

        // Win 7 Aero: icy-blue interior (B > R) and 6px rounded corners (corner pixel untouched).
        let mut buf_w7 = vec![0u8; w * h * 4];
        make_ready(AeroSnapEdition::Win7).render_snap_preview_rgba32(
            &mut buf_w7,
            w,
            h,
            AeroSnapEdition::Win7,
        );
        let center_idx = (64 * w + 64) * 4;
        assert!(buf_w7[center_idx + 2] > buf_w7[center_idx]);
        assert!(buf_w7[center_idx + 3] > 0);
        // Exact top-left corner of rect (16, 16) is outside the 6px rounded arc.
        let corner_idx = (16 * w + 16) * 4;
        assert_eq!(buf_w7[corner_idx + 3], 0);
        // Border pixel on straight top edge (64, 16) has higher alpha than interior fill.
        let border_idx = (16 * w + 64) * 4;
        assert!(buf_w7[border_idx + 3] > buf_w7[center_idx + 3]);

        // Win 10 Fluent: sharp corners (corner pixel (16, 16) is drawn) and neutral white glass.
        let mut buf_w10 = vec![0u8; w * h * 4];
        make_ready(AeroSnapEdition::Win10).render_snap_preview_rgba32(
            &mut buf_w10,
            w,
            h,
            AeroSnapEdition::Win10,
        );
        assert!(buf_w10[corner_idx + 3] > 0);
        assert_eq!(buf_w10[center_idx], buf_w10[center_idx + 1]);
        assert_eq!(buf_w10[center_idx + 1], buf_w10[center_idx + 2]);
        assert!(buf_w10[center_idx + 3] > 0);

        // Win 11 Mica: 8px rounded corners + soft elevation shadow outside rect.
        let mut buf_w11 = vec![0u8; w * h * 4];
        make_ready(AeroSnapEdition::Win11).render_snap_preview_rgba32(
            &mut buf_w11,
            w,
            h,
            AeroSnapEdition::Win11,
        );
        assert!(buf_w11[center_idx + 3] > 0);
        // Shadow exists below the bottom edge (x=64, y=114, 2px below rect bottom=112).
        let shadow_idx = (114 * w + 64) * 4;
        assert!(buf_w11[shadow_idx + 3] > 0);
        // Vista renders translucent Aero glass preview outline.
        let mut buf_vista = vec![0u8; w * h * 4];
        make_ready(AeroSnapEdition::Vista).render_snap_preview_rgba32(
            &mut buf_vista,
            w,
            h,
            AeroSnapEdition::Vista,
        );
        assert!(buf_vista[center_idx + 2] > buf_vista[center_idx]);
        assert!(buf_vista[center_idx + 3] > 0);

        // XP renders nothing.
        let mut buf_xp = vec![0u8; w * h * 4];
        let mut snap_xp = AeroSnapState::new();
        snap_xp.visible = true;
        snap_xp.active_zone = AeroSnapZone::LeftHalf;
        snap_xp.current_preview_rect = target;
        snap_xp.render_snap_preview_rgba32(&mut buf_xp, w, h, AeroSnapEdition::WinXp);
        assert!(buf_xp.iter().all(|&b| b == 0));
    }

    #[test]
    fn aero_snap_win_arrow_transitions_and_call_log() {
        // Win 8.1 / Win 10 / Win 11 full quarter-snap transitions.
        for ed in [
            AeroSnapEdition::Win81,
            AeroSnapEdition::Win10,
            AeroSnapEdition::Win11,
        ] {
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(AeroSnapZone::None, AeroSnapArrow::Up, ed),
                AeroSnapZone::Maximize
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(AeroSnapZone::None, AeroSnapArrow::Left, ed),
                AeroSnapZone::LeftHalf
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(AeroSnapZone::LeftHalf, AeroSnapArrow::Up, ed),
                AeroSnapZone::TopLeftQuarter
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(
                    AeroSnapZone::LeftHalf,
                    AeroSnapArrow::Down,
                    ed
                ),
                AeroSnapZone::BottomLeftQuarter
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(
                    AeroSnapZone::TopLeftQuarter,
                    AeroSnapArrow::Down,
                    ed
                ),
                AeroSnapZone::LeftHalf
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(
                    AeroSnapZone::TopLeftQuarter,
                    AeroSnapArrow::Right,
                    ed
                ),
                AeroSnapZone::TopRightQuarter
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(
                    AeroSnapZone::RightHalf,
                    AeroSnapArrow::Left,
                    ed
                ),
                AeroSnapZone::None
            );
        }

        // Vista / Win 7: no quarter zones; LeftHalf + Up maximizes, LeftHalf + Down restores.
        for ed in [AeroSnapEdition::Vista, AeroSnapEdition::Win7] {
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(AeroSnapZone::LeftHalf, AeroSnapArrow::Up, ed),
                AeroSnapZone::Maximize
            );
            assert_eq!(
                AeroSnapState::apply_win_arrow_snap(
                    AeroSnapZone::LeftHalf,
                    AeroSnapArrow::Down,
                    ed
                ),
                AeroSnapZone::None
            );
        }

        // Pre-Win 7: always None.
        assert_eq!(
            AeroSnapState::apply_win_arrow_snap(
                AeroSnapZone::None,
                AeroSnapArrow::Left,
                AeroSnapEdition::WinXp
            ),
            AeroSnapZone::None
        );

        // Compositor integration logs both AeroSnapPreview and AeroSnapCommit into DwmApiCallLog.
        let mut dwm = DwmCompositor::new(DwmEdition::Win11);
        dwm.register_window(HWND_MAIN, sample_window_rect(), sample_client_rect());
        let work = PxRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
        };
        let zone = dwm.update_aero_snap_drag(HWND_MAIN, 8, 8, work);
        assert_eq!(zone, AeroSnapZone::TopLeftQuarter);
        assert!(dwm.aero_snap().visible);

        assert_eq!(
            dwm.apply_win_arrow_snap_to_window(HWND_MAIN, AeroSnapArrow::Left, work),
            S_OK
        );
        assert_eq!(
            dwm.apply_win_arrow_snap_to_window(HWND_MAIN, AeroSnapArrow::Up, work),
            S_OK
        );
        assert_eq!(
            dwm.window(HWND_MAIN).unwrap().snap_zone,
            AeroSnapZone::TopLeftQuarter
        );
        assert!(dwm
            .call_log()
            .verify_exact_order(&[
                DwmApiName::AeroSnapPreview,
                DwmApiName::AeroSnapCommit,
                DwmApiName::AeroSnapCommit,
            ])
            .is_ok());
    }

    #[test]
    fn edition_titlebar_dwm_specs_cover_all_11_editions_with_authentic_metrics() {
        // Canonical 11 editions: win31, win95, win98, winme, winnt4, win2000,
        // winxp, win7, win81, win10, win11.
        let edition_ids: [u32; 11] = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11];
        for id in edition_ids {
            let spec = titlebar_dwm_spec_for_edition(id);
            let report = audit_edition_titlebar_dwm_spec(id, &spec);
            assert!(
                report.is_valid(),
                "canonical spec for edition {id} failed self-audit: {:?}",
                report.violations
            );
        }

        // Exact titlebar heights: 19 (3.1..2K), 30 (XP/7/8.1), 32 (10/11)
        for id in [0, 1, 2, 3, 4, 5] {
            assert_eq!(titlebar_dwm_spec_for_edition(id).titlebar_height_px, 19);
        }
        for id in [6, 8, 9] {
            assert_eq!(titlebar_dwm_spec_for_edition(id).titlebar_height_px, 30);
        }
        for id in [10, 11] {
            assert_eq!(titlebar_dwm_spec_for_edition(id).titlebar_height_px, 32);
        }

        // Top corner radii: 0 sharp (3.1..2K, 8.1, 10), 6 rounded (XP, 7), 8 rounded (11)
        for id in [0, 1, 2, 3, 4, 5, 9, 10] {
            assert_eq!(titlebar_dwm_spec_for_edition(id).top_corner_radius_px, 0);
        }
        assert_eq!(titlebar_dwm_spec_for_edition(6).top_corner_radius_px, 6);
        assert_eq!(titlebar_dwm_spec_for_edition(8).top_corner_radius_px, 6);
        assert_eq!(titlebar_dwm_spec_for_edition(11).top_corner_radius_px, 8);

        // Border widths: 3 (3.1, XP), 4 (95..2K), 7 (Win 7 Aero), 1 (8.1, 10, 11)
        assert_eq!(titlebar_dwm_spec_for_edition(0).border_width_px, 3);
        for id in [1, 2, 3, 4, 5] {
            assert_eq!(titlebar_dwm_spec_for_edition(id).border_width_px, 4);
        }
        assert_eq!(titlebar_dwm_spec_for_edition(6).border_width_px, 3);
        assert_eq!(titlebar_dwm_spec_for_edition(8).border_width_px, 7);
        for id in [9, 10, 11] {
            assert_eq!(titlebar_dwm_spec_for_edition(id).border_width_px, 1);
        }

        // Win 95 / NT4 / 3.1 solid navy vs Win 98 / ME / 2000 horizontal gradients
        assert!(!titlebar_dwm_spec_for_edition(0).has_titlebar_gradient());
        assert!(!titlebar_dwm_spec_for_edition(1).has_titlebar_gradient());
        assert!(!titlebar_dwm_spec_for_edition(4).has_titlebar_gradient());
        assert!(titlebar_dwm_spec_for_edition(2).has_titlebar_gradient());
        assert!(titlebar_dwm_spec_for_edition(3).has_titlebar_gradient());
        assert!(titlebar_dwm_spec_for_edition(5).has_titlebar_gradient());

        // Exact close button hover colors
        assert_eq!(
            titlebar_dwm_spec_for_edition(6).close_btn_hover_rgba,
            [0xD8, 0x49, 0x2A, 0xFF]
        );
        assert_eq!(
            titlebar_dwm_spec_for_edition(8).close_btn_hover_rgba,
            [0xE0, 0x43, 0x43, 0xFF]
        );
        assert_eq!(
            titlebar_dwm_spec_for_edition(9).close_btn_hover_rgba,
            [0xC7, 0x50, 0x50, 0xFF]
        );
        assert_eq!(
            titlebar_dwm_spec_for_edition(10).close_btn_hover_rgba,
            [0xE8, 0x11, 0x23, 0xFF]
        );
        assert_eq!(
            titlebar_dwm_spec_for_edition(11).close_btn_hover_rgba,
            [0xC4, 0x2B, 0x1C, 0xFF]
        );

        // DWM glass blur, shadow layers, and snap evolution
        assert!(titlebar_dwm_spec_for_edition(8).dwm_glass_blur_radius > 0);
        assert_eq!(titlebar_dwm_spec_for_edition(9).dwm_glass_blur_radius, 0);
        assert!(titlebar_dwm_spec_for_edition(11).dwm_glass_blur_radius > 0);
        assert!(titlebar_dwm_spec_for_edition(8).dwm_snap_enabled);
        assert!(!titlebar_dwm_spec_for_edition(8).dwm_quarter_snap_enabled);
        assert!(titlebar_dwm_spec_for_edition(10).dwm_quarter_snap_enabled);
        assert!(titlebar_dwm_spec_for_edition(11).dwm_quarter_snap_enabled);

        // Hex aliases map identically to sequential IDs
        assert_eq!(
            titlebar_dwm_spec_for_edition(0x0310),
            titlebar_dwm_spec_for_edition(0)
        );
        assert_eq!(
            titlebar_dwm_spec_for_edition(0x0601),
            titlebar_dwm_spec_for_edition(8)
        );
        assert_eq!(
            titlebar_dwm_spec_for_edition(0x0b00),
            titlebar_dwm_spec_for_edition(11)
        );

        // Auditor catches tampered specs (e.g. Win 10 given Win 11 8px corners or Win 7 7px border)
        let mut tampered_w10 = titlebar_dwm_spec_for_edition(10);
        tampered_w10.top_corner_radius_px = 8;
        tampered_w10.border_width_px = 7;
        let bad = audit_edition_titlebar_dwm_spec(10, &tampered_w10);
        assert!(!bad.is_valid());
        assert_eq!(bad.violations.len(), 2);
        assert!(bad.violations[0].contains("top_corner_radius_px"));
        assert!(bad.violations[1].contains("border_width_px"));
    }
}
