#![forbid(unsafe_code)]

//! Wave 239: Exhaustive all-edition Windows UI draw-call capture, state exerciser,
//! and golden corpus harness.
//!
//! Captures multi-layer Windows UI draw calls across:
//! - `Gdi32`: `FillRect`, `PatBlt`, `GradientFill`, `BitBlt`, `StretchBlt`,
//!   `AlphaBlend`, `ExtTextOutW`, `DrawTextW`, `CreateFontIndirectW`,
//!   `SelectObject`, `RoundRect`, `MoveToEx/LineTo`
//! - `User32`: `DrawEdge`, `DrawFrameControl`, `DrawCaption`, `DrawIconEx`,
//!   `DrawMenuBar`, `TrackPopupMenuEx`
//! - `UxTheme`: `OpenThemeData`, `DrawThemeBackground`, `DrawThemeTextEx`
//! - `DwmApi` / `uDwm`: `DwmExtendFrameIntoClientArea`,
//!   `DwmEnableBlurBehindWindow`, `DwmSetWindowAttribute`, `DwmCompositeGlass`
//! - `ComCtl32`: `TreeViewDrawItem`, `ListViewDrawItem`, `ToolbarDrawButton`,
//!   `StatusBarDrawPart`
//!
//! Exercises 12 Windows editions (`win31` through `win11`) across 22 UI states
//! each (264 golden UI traces total), serializes deterministic JSON bundles, and
//! provides a structural diff engine (`diff_draw_traces`) with a 0.0..=100.0%
//! parity score.
//!
//! Pure `core` + `alloc`, `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt::Write as _;

/// Standard 96 DPI reference viewport width used for golden corpus captures.
pub const GOLDEN_VIEWPORT_W: i32 = 1024;
/// Standard 96 DPI reference viewport height used for golden corpus captures.
pub const GOLDEN_VIEWPORT_H: i32 = 768;

/// All 12 supported Windows editions in chronological release order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered slice of all 12 Windows editions.
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2k,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Stable slug identifier matching golden filenames (`<slug>.json`).
    pub const fn slug(self) -> &'static str {
        match self {
            WindowsEdition::Win31 => "win31",
            WindowsEdition::Win95 => "win95",
            WindowsEdition::Win98 => "win98",
            WindowsEdition::WinMe => "winme",
            WindowsEdition::WinNt4 => "winnt4",
            WindowsEdition::Win2k => "win2k",
            WindowsEdition::WinXp => "winxp",
            WindowsEdition::WinVista => "winvista",
            WindowsEdition::Win7 => "win7",
            WindowsEdition::Win81 => "win81",
            WindowsEdition::Win10 => "win10",
            WindowsEdition::Win11 => "win11",
        }
    }

    /// Official edition display name.
    pub const fn display_name(self) -> &'static str {
        match self {
            WindowsEdition::Win31 => "Windows 3.1",
            WindowsEdition::Win95 => "Windows 95",
            WindowsEdition::Win98 => "Windows 98",
            WindowsEdition::WinMe => "Windows Millennium Edition",
            WindowsEdition::WinNt4 => "Windows NT 4.0",
            WindowsEdition::Win2k => "Windows 2000",
            WindowsEdition::WinXp => "Windows XP",
            WindowsEdition::WinVista => "Windows Vista",
            WindowsEdition::Win7 => "Windows 7",
            WindowsEdition::Win81 => "Windows 8.1",
            WindowsEdition::Win10 => "Windows 10",
            WindowsEdition::Win11 => "Windows 11",
        }
    }

    /// Authentic 96 DPI system metrics, palette, and theme stack for this edition.
    pub const fn metrics(self) -> EditionMetrics {
        match self {
            WindowsEdition::Win31 => EditionMetrics {
                taskbar_height: 0,
                border_thickness: 3,
                caption_height: 20,
                icon_x: 4,
                icon_y: 4,
                min_btn_w: 18,
                max_btn_w: 18,
                close_btn_w: 18,
                btn_h: 18,
                btn_h_max: 18,
                title_font_face: "System",
                title_font_pt: 10,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "MS Sans Serif",
                ui_font_pt: 8,
                font_quality: FontQuality::NonAntialiased,
                uses_uxtheme: false,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFFC0_C0C0,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFC0_C0C0,
                active_caption_start: 0xFF00_0080,
                active_caption_end: 0xFF00_0080,
                inactive_caption_start: 0xFFFF_FFFF,
                inactive_caption_end: 0xFFFF_FFFF,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFF00_0000,
                taskbar_bg_argb: 0xFFC0_C0C0,
                explorer_computer_title: "File Manager - [C:\\*.*]",
                explorer_docs_title: "C:\\WINDOWS",
            },
            WindowsEdition::Win95 => EditionMetrics {
                taskbar_height: 28,
                border_thickness: 4,
                caption_height: 18,
                icon_x: 6,
                icon_y: 5,
                min_btn_w: 16,
                max_btn_w: 16,
                close_btn_w: 16,
                btn_h: 14,
                btn_h_max: 14,
                title_font_face: "MS Sans Serif",
                title_font_pt: 8,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "MS Sans Serif",
                ui_font_pt: 8,
                font_quality: FontQuality::NonAntialiased,
                uses_uxtheme: false,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF00_8080,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFC0_C0C0,
                active_caption_start: 0xFF00_0080,
                active_caption_end: 0xFF00_0080,
                inactive_caption_start: 0xFF80_8080,
                inactive_caption_end: 0xFF80_8080,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFFC0_C0C0,
                taskbar_bg_argb: 0xFFC0_C0C0,
                explorer_computer_title: "My Computer",
                explorer_docs_title: "My Documents",
            },
            WindowsEdition::Win98 => EditionMetrics {
                taskbar_height: 28,
                border_thickness: 4,
                caption_height: 18,
                icon_x: 6,
                icon_y: 5,
                min_btn_w: 16,
                max_btn_w: 16,
                close_btn_w: 16,
                btn_h: 14,
                btn_h_max: 14,
                title_font_face: "MS Sans Serif",
                title_font_pt: 8,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "MS Sans Serif",
                ui_font_pt: 8,
                font_quality: FontQuality::NonAntialiased,
                uses_uxtheme: false,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: true,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF00_8080,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFC0_C0C0,
                active_caption_start: 0xFF00_0080,
                active_caption_end: 0xFF10_84D0,
                inactive_caption_start: 0xFF80_8080,
                inactive_caption_end: 0xFFB5_B5B5,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFFC0_C0C0,
                taskbar_bg_argb: 0xFFC0_C0C0,
                explorer_computer_title: "My Computer",
                explorer_docs_title: "My Documents",
            },
            WindowsEdition::WinMe => EditionMetrics {
                taskbar_height: 28,
                border_thickness: 4,
                caption_height: 18,
                icon_x: 6,
                icon_y: 5,
                min_btn_w: 16,
                max_btn_w: 16,
                close_btn_w: 16,
                btn_h: 14,
                btn_h_max: 14,
                title_font_face: "Tahoma",
                title_font_pt: 8,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "Tahoma",
                ui_font_pt: 8,
                font_quality: FontQuality::NonAntialiased,
                uses_uxtheme: false,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: true,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF3A_6EA5,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFD4_D0C8,
                active_caption_start: 0xFF0A_246A,
                active_caption_end: 0xFFA6_CAF0,
                inactive_caption_start: 0xFF80_8080,
                inactive_caption_end: 0xFFC0_C0C0,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFFD4_D0C8,
                taskbar_bg_argb: 0xFFD4_D0C8,
                explorer_computer_title: "My Computer",
                explorer_docs_title: "My Documents",
            },
            WindowsEdition::WinNt4 => EditionMetrics {
                taskbar_height: 28,
                border_thickness: 4,
                caption_height: 18,
                icon_x: 6,
                icon_y: 5,
                min_btn_w: 16,
                max_btn_w: 16,
                close_btn_w: 16,
                btn_h: 14,
                btn_h_max: 14,
                title_font_face: "MS Sans Serif",
                title_font_pt: 8,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "MS Sans Serif",
                ui_font_pt: 8,
                font_quality: FontQuality::NonAntialiased,
                uses_uxtheme: false,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF00_8080,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFC0_C0C0,
                active_caption_start: 0xFF00_0080,
                active_caption_end: 0xFF00_0080,
                inactive_caption_start: 0xFF80_8080,
                inactive_caption_end: 0xFF80_8080,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFFC0_C0C0,
                taskbar_bg_argb: 0xFFC0_C0C0,
                explorer_computer_title: "My Computer",
                explorer_docs_title: "Documents",
            },
            WindowsEdition::Win2k => EditionMetrics {
                taskbar_height: 28,
                border_thickness: 4,
                caption_height: 18,
                icon_x: 6,
                icon_y: 5,
                min_btn_w: 16,
                max_btn_w: 16,
                close_btn_w: 16,
                btn_h: 14,
                btn_h_max: 14,
                title_font_face: "Tahoma",
                title_font_pt: 8,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "Tahoma",
                ui_font_pt: 8,
                font_quality: FontQuality::NonAntialiased,
                uses_uxtheme: false,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: true,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF3A_6EA5,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFD4_D0C8,
                active_caption_start: 0xFF0A_246A,
                active_caption_end: 0xFFA6_CAF0,
                inactive_caption_start: 0xFF80_8080,
                inactive_caption_end: 0xFFC0_C0C0,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFFD4_D0C8,
                taskbar_bg_argb: 0xFFD4_D0C8,
                explorer_computer_title: "My Computer",
                explorer_docs_title: "My Documents",
            },
            WindowsEdition::WinXp => EditionMetrics {
                taskbar_height: 30,
                border_thickness: 4,
                caption_height: 30,
                icon_x: 7,
                icon_y: 7,
                min_btn_w: 21,
                max_btn_w: 21,
                close_btn_w: 21,
                btn_h: 21,
                btn_h_max: 21,
                title_font_face: "Trebuchet MS",
                title_font_pt: 10,
                title_font_weight: 700,
                title_glow_size: 0,
                ui_font_face: "Tahoma",
                ui_font_pt: 8,
                font_quality: FontQuality::Antialiased,
                uses_uxtheme: true,
                uses_dwm: false,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: true,
                corner_pref: CornerPreference::RoundSmall,
                dwm_colorization: 0x0000_0000,
                dwm_afterglow: 0x0000_0000,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF24_5EDC,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFEC_E9D8,
                active_caption_start: 0xFF00_58EE,
                active_caption_end: 0xFF35_93FF,
                inactive_caption_start: 0xFF7A_96DF,
                inactive_caption_end: 0xFF9D_B9EB,
                active_caption_text: 0xFFFF_FFFF,
                inactive_caption_text: 0xFFD8_E4F8,
                taskbar_bg_argb: 0xFF24_5DDA,
                explorer_computer_title: "My Computer",
                explorer_docs_title: "My Documents",
            },
            WindowsEdition::WinVista => EditionMetrics {
                taskbar_height: 30,
                border_thickness: 8,
                caption_height: 29,
                icon_x: 8,
                icon_y: 7,
                min_btn_w: 26,
                max_btn_w: 26,
                close_btn_w: 44,
                btn_h: 18,
                btn_h_max: 20,
                title_font_face: "Segoe UI",
                title_font_pt: 9,
                title_font_weight: 400,
                title_glow_size: 12,
                ui_font_face: "Segoe UI",
                ui_font_pt: 9,
                font_quality: FontQuality::ClearType,
                uses_uxtheme: true,
                uses_dwm: true,
                uses_aero_glass: true,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::RoundSmall,
                dwm_colorization: 0x6B3F_6FA8,
                dwm_afterglow: 0x4B2B_4D78,
                dwm_blur_balance: 45,
                dwm_reflection_offset: 48,
                desktop_bg_argb: 0xFF10_3F5E,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFF0_F0F0,
                active_caption_start: 0x6B3F_6FA8,
                active_caption_end: 0x6B3F_6FA8,
                inactive_caption_start: 0x4560_7C96,
                inactive_caption_end: 0x4560_7C96,
                active_caption_text: 0xFF00_0000,
                inactive_caption_text: 0xFF33_3333,
                taskbar_bg_argb: 0xCC16_1B20,
                explorer_computer_title: "Computer",
                explorer_docs_title: "Documents",
            },
            WindowsEdition::Win7 => EditionMetrics {
                taskbar_height: 40,
                border_thickness: 8,
                caption_height: 29,
                icon_x: 8,
                icon_y: 7,
                min_btn_w: 26,
                max_btn_w: 26,
                close_btn_w: 44,
                btn_h: 18,
                btn_h_max: 20,
                title_font_face: "Segoe UI",
                title_font_pt: 9,
                title_font_weight: 400,
                title_glow_size: 12,
                ui_font_face: "Segoe UI",
                ui_font_pt: 9,
                font_quality: FontQuality::ClearType,
                uses_uxtheme: true,
                uses_dwm: true,
                uses_aero_glass: true,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::RoundSmall,
                dwm_colorization: 0x6B74_B8FC,
                dwm_afterglow: 0x6B74_B8FC,
                dwm_blur_balance: 49,
                dwm_reflection_offset: 50,
                desktop_bg_argb: 0xFF1E_6BB8,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFF0_F0F0,
                active_caption_start: 0x6B74_B8FC,
                active_caption_end: 0x6B74_B8FC,
                inactive_caption_start: 0x45A8_C6E4,
                inactive_caption_end: 0x45A8_C6E4,
                active_caption_text: 0xFF00_0000,
                inactive_caption_text: 0xFF33_3333,
                taskbar_bg_argb: 0xB82E_5B8A,
                explorer_computer_title: "Computer",
                explorer_docs_title: "Documents",
            },
            WindowsEdition::Win81 => EditionMetrics {
                taskbar_height: 40,
                border_thickness: 8,
                caption_height: 31,
                icon_x: 8,
                icon_y: 8,
                min_btn_w: 27,
                max_btn_w: 27,
                close_btn_w: 45,
                btn_h: 20,
                btn_h_max: 20,
                title_font_face: "Segoe UI",
                title_font_pt: 9,
                title_font_weight: 400,
                title_glow_size: 0,
                ui_font_face: "Segoe UI",
                ui_font_pt: 9,
                font_quality: FontQuality::ClearType,
                uses_uxtheme: true,
                uses_dwm: true,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0xFF3D_82C4,
                dwm_afterglow: 0xFF3D_82C4,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF00_4E8C,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFF0_F0F0,
                active_caption_start: 0xFF3D_82C4,
                active_caption_end: 0xFF3D_82C4,
                inactive_caption_start: 0xFFEBE_BEB,
                inactive_caption_end: 0xFFEBE_BEB,
                active_caption_text: 0xFF00_0000,
                inactive_caption_text: 0xFF66_6666,
                taskbar_bg_argb: 0xE61F_4E79,
                explorer_computer_title: "This PC",
                explorer_docs_title: "Documents",
            },
            WindowsEdition::Win10 => EditionMetrics {
                taskbar_height: 40,
                border_thickness: 1,
                caption_height: 32,
                icon_x: 8,
                icon_y: 8,
                min_btn_w: 46,
                max_btn_w: 46,
                close_btn_w: 46,
                btn_h: 32,
                btn_h_max: 32,
                title_font_face: "Segoe UI",
                title_font_pt: 9,
                title_font_weight: 400,
                title_glow_size: 0,
                ui_font_face: "Segoe UI",
                ui_font_pt: 9,
                font_quality: FontQuality::ClearType,
                uses_uxtheme: true,
                uses_dwm: true,
                uses_aero_glass: false,
                uses_mica: false,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::DoNotRound,
                dwm_colorization: 0xFF00_78D7,
                dwm_afterglow: 0xFF00_78D7,
                dwm_blur_balance: 0,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF00_4275,
                window_bg_argb: 0xFFFF_FFFF,
                btn_face_argb: 0xFFF0_F0F0,
                active_caption_start: 0xFFFF_FFFF,
                active_caption_end: 0xFFFF_FFFF,
                inactive_caption_start: 0xFFFF_FFFF,
                inactive_caption_end: 0xFFFF_FFFF,
                active_caption_text: 0xFF00_0000,
                inactive_caption_text: 0xFF99_9999,
                taskbar_bg_argb: 0xE610_1010,
                explorer_computer_title: "This PC",
                explorer_docs_title: "Quick access",
            },
            WindowsEdition::Win11 => EditionMetrics {
                taskbar_height: 48,
                border_thickness: 1,
                caption_height: 32,
                icon_x: 12,
                icon_y: 8,
                min_btn_w: 46,
                max_btn_w: 46,
                close_btn_w: 46,
                btn_h: 32,
                btn_h_max: 32,
                title_font_face: "Segoe UI Variable",
                title_font_pt: 9,
                title_font_weight: 400,
                title_glow_size: 0,
                ui_font_face: "Segoe UI Variable",
                ui_font_pt: 9,
                font_quality: FontQuality::ClearType,
                uses_uxtheme: true,
                uses_dwm: true,
                uses_aero_glass: false,
                uses_mica: true,
                uses_gradient_caption: false,
                corner_pref: CornerPreference::Round,
                dwm_colorization: 0xFF00_67C0,
                dwm_afterglow: 0xFF00_67C0,
                dwm_blur_balance: 18,
                dwm_reflection_offset: 0,
                desktop_bg_argb: 0xFF0F_3D78,
                window_bg_argb: 0xFFF9_F9F9,
                btn_face_argb: 0xFFF3_F3F3,
                active_caption_start: 0xFFF3_F3F3,
                active_caption_end: 0xFFF3_F3F3,
                inactive_caption_start: 0xFFF9_F9F9,
                inactive_caption_end: 0xFFF9_F9F9,
                active_caption_text: 0xFF1A_1A1A,
                inactive_caption_text: 0xFF76_7676,
                taskbar_bg_argb: 0xD9EE_F4F9,
                explorer_computer_title: "This PC",
                explorer_docs_title: "Home",
            },
        }
    }
}

/// Verified 96 DPI system metrics and theme stack properties for a Windows edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EditionMetrics {
    pub taskbar_height: i32,
    pub border_thickness: i32,
    pub caption_height: i32,
    pub icon_x: i32,
    pub icon_y: i32,
    pub min_btn_w: i32,
    pub max_btn_w: i32,
    pub close_btn_w: i32,
    pub btn_h: i32,
    pub btn_h_max: i32,
    pub title_font_face: &'static str,
    pub title_font_pt: u16,
    pub title_font_weight: u16,
    pub title_glow_size: i32,
    pub ui_font_face: &'static str,
    pub ui_font_pt: u16,
    pub font_quality: FontQuality,
    pub uses_uxtheme: bool,
    pub uses_dwm: bool,
    pub uses_aero_glass: bool,
    pub uses_mica: bool,
    pub uses_gradient_caption: bool,
    pub corner_pref: CornerPreference,
    pub dwm_colorization: u32,
    pub dwm_afterglow: u32,
    pub dwm_blur_balance: u8,
    pub dwm_reflection_offset: i32,
    pub desktop_bg_argb: u32,
    pub window_bg_argb: u32,
    pub btn_face_argb: u32,
    pub active_caption_start: u32,
    pub active_caption_end: u32,
    pub inactive_caption_start: u32,
    pub inactive_caption_end: u32,
    pub active_caption_text: u32,
    pub inactive_caption_text: u32,
    pub taskbar_bg_argb: u32,
    pub explorer_computer_title: &'static str,
    pub explorer_docs_title: &'static str,
}

/// All 22 UI states exercised per Windows edition (12 x 22 = 264 golden traces).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UiState {
    DesktopIdle,
    TaskbarNormal,
    TaskbarStartHover,
    TaskbarStartPressed,
    TaskbarItemHover,
    TaskbarTrayClockFlyout,
    StartMenuOpen,
    StartMenuItemHover,
    StartMenuAllPrograms,
    StartMenuSearchTypingNote,
    StartMenuSearchTypingCmd,
    StartMenuPowerFlyout,
    StartMenuJumpList,
    WindowChromeActive,
    WindowChromeInactive,
    WindowChromeMaximized,
    WindowButtonsStates,
    ExplorerComputer,
    ExplorerDocuments,
    ExplorerMenusAndContext,
    ExplorerControlPanel,
    InboxAppsNotepadTaskmgrCalc,
}

impl UiState {
    /// Complete ordered slice of all 22 UI states.
    pub const ALL: [UiState; 22] = [
        UiState::DesktopIdle,
        UiState::TaskbarNormal,
        UiState::TaskbarStartHover,
        UiState::TaskbarStartPressed,
        UiState::TaskbarItemHover,
        UiState::TaskbarTrayClockFlyout,
        UiState::StartMenuOpen,
        UiState::StartMenuItemHover,
        UiState::StartMenuAllPrograms,
        UiState::StartMenuSearchTypingNote,
        UiState::StartMenuSearchTypingCmd,
        UiState::StartMenuPowerFlyout,
        UiState::StartMenuJumpList,
        UiState::WindowChromeActive,
        UiState::WindowChromeInactive,
        UiState::WindowChromeMaximized,
        UiState::WindowButtonsStates,
        UiState::ExplorerComputer,
        UiState::ExplorerDocuments,
        UiState::ExplorerMenusAndContext,
        UiState::ExplorerControlPanel,
        UiState::InboxAppsNotepadTaskmgrCalc,
    ];

    /// Stable slug identifier for this UI state.
    pub const fn slug(self) -> &'static str {
        match self {
            UiState::DesktopIdle => "desktop_idle",
            UiState::TaskbarNormal => "taskbar_normal",
            UiState::TaskbarStartHover => "taskbar_start_hover",
            UiState::TaskbarStartPressed => "taskbar_start_pressed",
            UiState::TaskbarItemHover => "taskbar_item_hover",
            UiState::TaskbarTrayClockFlyout => "taskbar_tray_clock_flyout",
            UiState::StartMenuOpen => "start_menu_open",
            UiState::StartMenuItemHover => "start_menu_item_hover",
            UiState::StartMenuAllPrograms => "start_menu_all_programs",
            UiState::StartMenuSearchTypingNote => "start_menu_search_typing_note",
            UiState::StartMenuSearchTypingCmd => "start_menu_search_typing_cmd",
            UiState::StartMenuPowerFlyout => "start_menu_power_flyout",
            UiState::StartMenuJumpList => "start_menu_jump_list",
            UiState::WindowChromeActive => "window_chrome_active",
            UiState::WindowChromeInactive => "window_chrome_inactive",
            UiState::WindowChromeMaximized => "window_chrome_maximized",
            UiState::WindowButtonsStates => "window_buttons_states",
            UiState::ExplorerComputer => "explorer_computer",
            UiState::ExplorerDocuments => "explorer_documents",
            UiState::ExplorerMenusAndContext => "explorer_menus_and_context",
            UiState::ExplorerControlPanel => "explorer_control_panel",
            UiState::InboxAppsNotepadTaskmgrCalc => "inbox_apps_notepad_taskmgr_calc",
        }
    }
}

/// Win32 integer rectangle (`RECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }
}

/// Win32 `MARGINS` for `DwmExtendFrameIntoClientArea`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Margins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl Margins {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            left,
            right,
            top,
            bottom,
        }
    }
}

/// GDI font smoothing quality (`LOGFONTW.lfQuality`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontQuality {
    Default,
    NonAntialiased,
    Antialiased,
    ClearType,
}

impl FontQuality {
    pub const fn as_str(self) -> &'static str {
        match self {
            FontQuality::Default => "DEFAULT_QUALITY",
            FontQuality::NonAntialiased => "NONANTIALIASED_QUALITY",
            FontQuality::Antialiased => "ANTIALIASED_QUALITY",
            FontQuality::ClearType => "CLEARTYPE_QUALITY",
        }
    }
}

/// TreeView expand/collapse glyph style across eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GlyphKind {
    None,
    PlusMinus,
    ExplorerChevron,
    FluentChevron,
}

impl GlyphKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            GlyphKind::None => "none",
            GlyphKind::PlusMinus => "plus_minus",
            GlyphKind::ExplorerChevron => "explorer_chevron",
            GlyphKind::FluentChevron => "fluent_chevron",
        }
    }
}

/// ListView display mode (`LVS_*` / `LV_VIEW_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListViewMode {
    LargeIcons,
    SmallIcons,
    List,
    Details,
    Tiles,
}

impl ListViewMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            ListViewMode::LargeIcons => "large_icons",
            ListViewMode::SmallIcons => "small_icons",
            ListViewMode::List => "list",
            ListViewMode::Details => "details",
            ListViewMode::Tiles => "tiles",
        }
    }
}

/// `DWM_WINDOW_CORNER_PREFERENCE` (`DWMWA_WINDOW_CORNER_PREFERENCE = 33`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CornerPreference {
    Default,
    DoNotRound,
    Round,
    RoundSmall,
}

impl CornerPreference {
    pub const fn as_str(self) -> &'static str {
        match self {
            CornerPreference::Default => "DWMWCP_DEFAULT",
            CornerPreference::DoNotRound => "DWMWCP_DONOTROUND",
            CornerPreference::Round => "DWMWCP_ROUND",
            CornerPreference::RoundSmall => "DWMWCP_ROUNDSMALL",
        }
    }
}

/// Windows UI rendering layer owning a captured draw call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DrawLayer {
    Gdi32,
    User32,
    UxTheme,
    DwmApi,
    ComCtl32,
}

impl DrawLayer {
    pub const fn as_str(self) -> &'static str {
        match self {
            DrawLayer::Gdi32 => "Gdi32",
            DrawLayer::User32 => "User32",
            DrawLayer::UxTheme => "UxTheme",
            DrawLayer::DwmApi => "DwmApi",
            DrawLayer::ComCtl32 => "ComCtl32",
        }
    }
}

/// Multi-layer Win32 draw-call payload covering GDI32, User32, UxTheme, DwmApi/uDwm,
/// and ComCtl32.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrawCallKind {
    // --- Gdi32 ---
    GdiFillRect {
        rect: Rect,
        color_argb: u32,
    },
    GdiPatBlt {
        rect: Rect,
        rop: u32,
        color_argb: u32,
    },
    GdiGradientFill {
        rect: Rect,
        start_argb: u32,
        end_argb: u32,
        vertical: bool,
    },
    GdiBitBlt {
        dst: Rect,
        src_x: i32,
        src_y: i32,
        rop: u32,
        surface_tag: String,
    },
    GdiStretchBlt {
        dst: Rect,
        src: Rect,
        rop: u32,
        surface_tag: String,
    },
    GdiAlphaBlend {
        dst: Rect,
        src: Rect,
        alpha: u8,
        surface_tag: String,
    },
    GdiExtTextOutW {
        x: i32,
        y: i32,
        clip: Rect,
        text: String,
        color_argb: u32,
        bk_argb: Option<u32>,
        options: u32,
    },
    GdiDrawTextW {
        rect: Rect,
        text: String,
        format: u32,
        color_argb: u32,
    },
    GdiCreateFontIndirectW {
        face: String,
        height_px: i32,
        weight: u16,
        quality: FontQuality,
        color_argb: u32,
    },
    GdiSelectObject {
        object_kind: String,
        handle_tag: String,
    },
    GdiRoundRect {
        rect: Rect,
        rx: i32,
        ry: i32,
        fill_argb: u32,
        stroke_argb: u32,
    },
    GdiLine {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color_argb: u32,
        width: u16,
    },

    // --- User32 ---
    UserDrawEdge {
        rect: Rect,
        edge: u32,
        flags: u32,
    },
    UserDrawFrameControl {
        rect: Rect,
        kind: u32,
        state: u32,
    },
    UserDrawCaption {
        rect: Rect,
        title: String,
        flags: u32,
        active: bool,
    },
    UserDrawIconEx {
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        icon_id: String,
    },
    UserDrawMenuBar {
        rect: Rect,
        items: Vec<String>,
        hot_index: Option<usize>,
    },
    UserTrackPopupMenuEx {
        rect: Rect,
        items: Vec<String>,
        selected_index: Option<usize>,
    },

    // --- UxTheme ---
    UxOpenThemeData {
        class_name: String,
    },
    UxDrawThemeBackground {
        class_name: String,
        part_id: i32,
        state_id: i32,
        rect: Rect,
        clip: Option<Rect>,
    },
    UxDrawThemeTextEx {
        class_name: String,
        part_id: i32,
        state_id: i32,
        text: String,
        flags: u32,
        rect: Rect,
        glow_size: i32,
        font_face: String,
        font_pt: u16,
        color_argb: u32,
    },

    // --- DwmApi / uDwm ---
    DwmExtendFrameIntoClientArea {
        margins: Margins,
    },
    DwmEnableBlurBehindWindow {
        blur_rect: Rect,
        radius: u16,
    },
    DwmSetWindowAttribute {
        corner_pref: CornerPreference,
        accent_argb: u32,
        dark_mode: bool,
        mica: bool,
    },
    DwmCompositeGlass {
        rect: Rect,
        colorization_argb: u32,
        afterglow_argb: u32,
        blur_balance: u8,
        reflection_offset: i32,
    },

    // --- ComCtl32 ---
    ComCtlTreeViewDrawItem {
        label: String,
        depth: u8,
        has_children: bool,
        expanded: bool,
        glyph_kind: GlyphKind,
        selected: bool,
        rect: Rect,
    },
    ComCtlListViewDrawItem {
        label: String,
        subitems: Vec<String>,
        view_mode: ListViewMode,
        selected: bool,
        rect: Rect,
    },
    ComCtlToolbarDrawButton {
        label: String,
        icon_id: String,
        hot: bool,
        pressed: bool,
        dropdown: bool,
        rect: Rect,
    },
    ComCtlStatusBarDrawPart {
        text: String,
        part_index: u8,
        rect: Rect,
    },
}

impl DrawCallKind {
    pub const fn layer(&self) -> DrawLayer {
        match self {
            DrawCallKind::GdiFillRect { .. }
            | DrawCallKind::GdiPatBlt { .. }
            | DrawCallKind::GdiGradientFill { .. }
            | DrawCallKind::GdiBitBlt { .. }
            | DrawCallKind::GdiStretchBlt { .. }
            | DrawCallKind::GdiAlphaBlend { .. }
            | DrawCallKind::GdiExtTextOutW { .. }
            | DrawCallKind::GdiDrawTextW { .. }
            | DrawCallKind::GdiCreateFontIndirectW { .. }
            | DrawCallKind::GdiSelectObject { .. }
            | DrawCallKind::GdiRoundRect { .. }
            | DrawCallKind::GdiLine { .. } => DrawLayer::Gdi32,

            DrawCallKind::UserDrawEdge { .. }
            | DrawCallKind::UserDrawFrameControl { .. }
            | DrawCallKind::UserDrawCaption { .. }
            | DrawCallKind::UserDrawIconEx { .. }
            | DrawCallKind::UserDrawMenuBar { .. }
            | DrawCallKind::UserTrackPopupMenuEx { .. } => DrawLayer::User32,

            DrawCallKind::UxOpenThemeData { .. }
            | DrawCallKind::UxDrawThemeBackground { .. }
            | DrawCallKind::UxDrawThemeTextEx { .. } => DrawLayer::UxTheme,

            DrawCallKind::DwmExtendFrameIntoClientArea { .. }
            | DrawCallKind::DwmEnableBlurBehindWindow { .. }
            | DrawCallKind::DwmSetWindowAttribute { .. }
            | DrawCallKind::DwmCompositeGlass { .. } => DrawLayer::DwmApi,

            DrawCallKind::ComCtlTreeViewDrawItem { .. }
            | DrawCallKind::ComCtlListViewDrawItem { .. }
            | DrawCallKind::ComCtlToolbarDrawButton { .. }
            | DrawCallKind::ComCtlStatusBarDrawPart { .. } => DrawLayer::ComCtl32,
        }
    }

    pub const fn api_name(&self) -> &'static str {
        match self {
            DrawCallKind::GdiFillRect { .. } => "FillRect",
            DrawCallKind::GdiPatBlt { .. } => "PatBlt",
            DrawCallKind::GdiGradientFill { .. } => "GradientFill",
            DrawCallKind::GdiBitBlt { .. } => "BitBlt",
            DrawCallKind::GdiStretchBlt { .. } => "StretchBlt",
            DrawCallKind::GdiAlphaBlend { .. } => "AlphaBlend",
            DrawCallKind::GdiExtTextOutW { .. } => "ExtTextOutW",
            DrawCallKind::GdiDrawTextW { .. } => "DrawTextW",
            DrawCallKind::GdiCreateFontIndirectW { .. } => "CreateFontIndirectW",
            DrawCallKind::GdiSelectObject { .. } => "SelectObject",
            DrawCallKind::GdiRoundRect { .. } => "RoundRect",
            DrawCallKind::GdiLine { .. } => "MoveToEx/LineTo",
            DrawCallKind::UserDrawEdge { .. } => "DrawEdge",
            DrawCallKind::UserDrawFrameControl { .. } => "DrawFrameControl",
            DrawCallKind::UserDrawCaption { .. } => "DrawCaption",
            DrawCallKind::UserDrawIconEx { .. } => "DrawIconEx",
            DrawCallKind::UserDrawMenuBar { .. } => "DrawMenuBar",
            DrawCallKind::UserTrackPopupMenuEx { .. } => "TrackPopupMenuEx",
            DrawCallKind::UxOpenThemeData { .. } => "OpenThemeData",
            DrawCallKind::UxDrawThemeBackground { .. } => "DrawThemeBackground",
            DrawCallKind::UxDrawThemeTextEx { .. } => "DrawThemeTextEx",
            DrawCallKind::DwmExtendFrameIntoClientArea { .. } => "DwmExtendFrameIntoClientArea",
            DrawCallKind::DwmEnableBlurBehindWindow { .. } => "DwmEnableBlurBehindWindow",
            DrawCallKind::DwmSetWindowAttribute { .. } => "DwmSetWindowAttribute",
            DrawCallKind::DwmCompositeGlass { .. } => "DwmCompositeGlass",
            DrawCallKind::ComCtlTreeViewDrawItem { .. } => "TreeViewDrawItem",
            DrawCallKind::ComCtlListViewDrawItem { .. } => "ListViewDrawItem",
            DrawCallKind::ComCtlToolbarDrawButton { .. } => "ToolbarDrawButton",
            DrawCallKind::ComCtlStatusBarDrawPart { .. } => "StatusBarDrawPart",
        }
    }
}

/// A single recorded draw call with sequence index, layer, and API metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedDrawCall {
    pub seq: u32,
    pub layer: DrawLayer,
    pub api: &'static str,
    pub kind: DrawCallKind,
}

/// Per-layer call counts for quick corpus indexing and verification.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LayerCounts {
    pub gdi32: usize,
    pub user32: usize,
    pub uxtheme: usize,
    pub dwmapi: usize,
    pub comctl32: usize,
}

impl LayerCounts {
    pub fn record(&mut self, layer: DrawLayer) {
        match layer {
            DrawLayer::Gdi32 => self.gdi32 += 1,
            DrawLayer::User32 => self.user32 += 1,
            DrawLayer::UxTheme => self.uxtheme += 1,
            DrawLayer::DwmApi => self.dwmapi += 1,
            DrawLayer::ComCtl32 => self.comctl32 += 1,
        }
    }

    pub fn add(&mut self, other: LayerCounts) {
        self.gdi32 += other.gdi32;
        self.user32 += other.user32;
        self.uxtheme += other.uxtheme;
        self.dwmapi += other.dwmapi;
        self.comctl32 += other.comctl32;
    }

    pub const fn total(self) -> usize {
        self.gdi32 + self.user32 + self.uxtheme + self.dwmapi + self.comctl32
    }
}

/// Complete captured draw-call trace for one `(edition, ui_state)` pair.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DrawTrace {
    pub edition: WindowsEdition,
    pub state: UiState,
    pub viewport_w: i32,
    pub viewport_h: i32,
    pub calls: Vec<CapturedDrawCall>,
}

impl DrawTrace {
    pub fn layer_counts(&self) -> LayerCounts {
        let mut counts = LayerCounts::default();
        for call in &self.calls {
            counts.record(call.layer);
        }
        counts
    }

    /// Deterministic compact JSON representation of this trace.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.calls.len() * 140 + 256);
        write_trace_json(&mut out, self);
        out
    }
}

/// Compact per-edition golden bundle holding all 22 UI state traces.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditionGoldenBundle {
    pub edition: WindowsEdition,
    pub traces: Vec<DrawTrace>,
}

impl EditionGoldenBundle {
    pub fn total_calls(&self) -> usize {
        self.traces.iter().map(|t| t.calls.len()).sum()
    }

    pub fn layer_counts(&self) -> LayerCounts {
        let mut total = LayerCounts::default();
        for t in &self.traces {
            total.add(t.layer_counts());
        }
        total
    }

    /// Deterministic JSON bundle for `tooling/golden-draws/<edition>.json`.
    pub fn to_json(&self) -> String {
        let m = self.edition.metrics();
        let lc = self.layer_counts();
        let mut out = String::with_capacity(self.total_calls() * 140 + 1024);
        out.push_str("{\"schema\":\"vibeos.golden_draw_bundle.v1\",");
        let _ = write!(
            out,
            "\"edition\":\"{}\",\"display_name\":\"{}\",\"viewport\":[{},{}],\"state_count\":{},\"total_calls\":{},",
            self.edition.slug(),
            self.edition.display_name(),
            GOLDEN_VIEWPORT_W,
            GOLDEN_VIEWPORT_H,
            self.traces.len(),
            self.total_calls()
        );
        let _ = write!(
            out,
            "\"metrics\":{{\"taskbar_height\":{},\"border_thickness\":{},\"caption_height\":{},\"icon_pos\":[{},{}],\"caption_buttons\":[{},{},{},{},{}],\"title_font\":\"{}\",\"title_font_pt\":{},\"title_glow_size\":{},\"ui_font\":\"{}\",\"ui_font_pt\":{},\"font_quality\":\"{}\",\"uses_uxtheme\":{},\"uses_dwm\":{},\"uses_aero_glass\":{},\"uses_mica\":{},\"corner_pref\":\"{}\",\"dwm_colorization\":\"0x{:08X}\"}},",
            m.taskbar_height,
            m.border_thickness,
            m.caption_height,
            m.icon_x,
            m.icon_y,
            m.min_btn_w,
            m.max_btn_w,
            m.close_btn_w,
            m.btn_h,
            m.btn_h_max,
            m.title_font_face,
            m.title_font_pt,
            m.title_glow_size,
            m.ui_font_face,
            m.ui_font_pt,
            m.font_quality.as_str(),
            m.uses_uxtheme,
            m.uses_dwm,
            m.uses_aero_glass,
            m.uses_mica,
            m.corner_pref.as_str(),
            m.dwm_colorization
        );
        let _ = write!(
            out,
            "\"layer_counts\":{{\"Gdi32\":{},\"User32\":{},\"UxTheme\":{},\"DwmApi\":{},\"ComCtl32\":{}}},\"states\":[",
            lc.gdi32, lc.user32, lc.uxtheme, lc.dwmapi, lc.comctl32
        );
        for (i, trace) in self.traces.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            write_trace_json(&mut out, trace);
        }
        out.push_str("]}\n");
        out
    }
}

/// Summary entry inside `tooling/golden-draws/manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestEditionEntry {
    pub edition: WindowsEdition,
    pub file: String,
    pub state_count: usize,
    pub total_calls: usize,
    pub layer_counts: LayerCounts,
}

/// Top-level index across all 12 editions x 22 states = 264 golden scenes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoldenManifest {
    pub editions: Vec<ManifestEditionEntry>,
    pub total_scenes: usize,
    pub total_calls: usize,
    pub total_layer_counts: LayerCounts,
}

impl GoldenManifest {
    pub fn from_bundles(bundles: &[EditionGoldenBundle]) -> Self {
        let mut editions = Vec::with_capacity(bundles.len());
        let mut total_scenes = 0usize;
        let mut total_calls = 0usize;
        let mut total_layer_counts = LayerCounts::default();

        for b in bundles {
            let lc = b.layer_counts();
            let calls = b.total_calls();
            total_scenes += b.traces.len();
            total_calls += calls;
            total_layer_counts.add(lc);
            editions.push(ManifestEditionEntry {
                edition: b.edition,
                file: format!("{}.json", b.edition.slug()),
                state_count: b.traces.len(),
                total_calls: calls,
                layer_counts: lc,
            });
        }

        Self {
            editions,
            total_scenes,
            total_calls,
            total_layer_counts,
        }
    }

    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(4096);
        out.push_str("{\n  \"schema\": \"vibeos.golden_draw_manifest.v1\",\n");
        let _ = writeln!(out, "  \"edition_count\": {},", self.editions.len());
        let _ = writeln!(out, "  \"states_per_edition\": {},", UiState::ALL.len());
        let _ = writeln!(out, "  \"total_scenes\": {},", self.total_scenes);
        let _ = writeln!(out, "  \"total_calls\": {},", self.total_calls);
        let _ = writeln!(
            out,
            "  \"viewport\": [{}, {}],",
            GOLDEN_VIEWPORT_W, GOLDEN_VIEWPORT_H
        );
        let _ = writeln!(
            out,
            "  \"layer_counts\": {{\"Gdi32\": {}, \"User32\": {}, \"UxTheme\": {}, \"DwmApi\": {}, \"ComCtl32\": {}}},",
            self.total_layer_counts.gdi32,
            self.total_layer_counts.user32,
            self.total_layer_counts.uxtheme,
            self.total_layer_counts.dwmapi,
            self.total_layer_counts.comctl32
        );
        out.push_str("  \"states\": [");
        for (i, st) in UiState::ALL.iter().enumerate() {
            if i > 0 {
                out.push_str(", ");
            }
            let _ = write!(out, "\"{}\"", st.slug());
        }
        out.push_str("],\n  \"editions\": [\n");
        for (i, e) in self.editions.iter().enumerate() {
            let comma = if i + 1 < self.editions.len() { "," } else { "" };
            let _ = writeln!(
                out,
                "    {{\"edition\": \"{}\", \"display_name\": \"{}\", \"file\": \"{}\", \"state_count\": {}, \"total_calls\": {}, \"layer_counts\": {{\"Gdi32\": {}, \"User32\": {}, \"UxTheme\": {}, \"DwmApi\": {}, \"ComCtl32\": {}}}}}{}",
                e.edition.slug(),
                e.edition.display_name(),
                e.file,
                e.state_count,
                e.total_calls,
                e.layer_counts.gdi32,
                e.layer_counts.user32,
                e.layer_counts.uxtheme,
                e.layer_counts.dwmapi,
                e.layer_counts.comctl32,
                comma
            );
        }
        out.push_str("  ]\n}\n");
        out
    }
}

/// Recorder that collects multi-layer draw calls with monotonic sequence IDs.
#[derive(Debug, Default)]
pub struct DrawCallRecorder {
    calls: Vec<CapturedDrawCall>,
}

impl DrawCallRecorder {
    pub fn new() -> Self {
        Self { calls: Vec::new() }
    }

    pub fn push(&mut self, kind: DrawCallKind) {
        let seq = self.calls.len() as u32;
        let layer = kind.layer();
        let api = kind.api_name();
        self.calls.push(CapturedDrawCall {
            seq,
            layer,
            api,
            kind,
        });
    }

    pub fn fill_rect(&mut self, rect: Rect, color_argb: u32) {
        self.push(DrawCallKind::GdiFillRect { rect, color_argb });
    }

    pub fn pat_blt(&mut self, rect: Rect, rop: u32, color_argb: u32) {
        self.push(DrawCallKind::GdiPatBlt {
            rect,
            rop,
            color_argb,
        });
    }

    pub fn gradient_fill(&mut self, rect: Rect, start_argb: u32, end_argb: u32, vertical: bool) {
        self.push(DrawCallKind::GdiGradientFill {
            rect,
            start_argb,
            end_argb,
            vertical,
        });
    }

    pub fn bit_blt(&mut self, dst: Rect, src_x: i32, src_y: i32, rop: u32, surface_tag: &str) {
        self.push(DrawCallKind::GdiBitBlt {
            dst,
            src_x,
            src_y,
            rop,
            surface_tag: surface_tag.to_string(),
        });
    }

    pub fn stretch_blt(&mut self, dst: Rect, src: Rect, rop: u32, surface_tag: &str) {
        self.push(DrawCallKind::GdiStretchBlt {
            dst,
            src,
            rop,
            surface_tag: surface_tag.to_string(),
        });
    }

    pub fn alpha_blend(&mut self, dst: Rect, src: Rect, alpha: u8, surface_tag: &str) {
        self.push(DrawCallKind::GdiAlphaBlend {
            dst,
            src,
            alpha,
            surface_tag: surface_tag.to_string(),
        });
    }

    pub fn ext_text_out(
        &mut self,
        x: i32,
        y: i32,
        clip: Rect,
        text: &str,
        color_argb: u32,
        bk_argb: Option<u32>,
        options: u32,
    ) {
        self.push(DrawCallKind::GdiExtTextOutW {
            x,
            y,
            clip,
            text: text.to_string(),
            color_argb,
            bk_argb,
            options,
        });
    }

    pub fn draw_text(&mut self, rect: Rect, text: &str, format: u32, color_argb: u32) {
        self.push(DrawCallKind::GdiDrawTextW {
            rect,
            text: text.to_string(),
            format,
            color_argb,
        });
    }

    pub fn create_and_select_font(
        &mut self,
        face: &str,
        pt: u16,
        weight: u16,
        quality: FontQuality,
        color_argb: u32,
        tag: &str,
    ) {
        // 96 DPI negative logical height: -MulDiv(pt, 96, 72)
        let height_px = -((i32::from(pt) * 96 + 36) / 72);
        self.push(DrawCallKind::GdiCreateFontIndirectW {
            face: face.to_string(),
            height_px,
            weight,
            quality,
            color_argb,
        });
        self.push(DrawCallKind::GdiSelectObject {
            object_kind: "HFONT".to_string(),
            handle_tag: tag.to_string(),
        });
    }

    pub fn round_rect(&mut self, rect: Rect, rx: i32, ry: i32, fill_argb: u32, stroke_argb: u32) {
        self.push(DrawCallKind::GdiRoundRect {
            rect,
            rx,
            ry,
            fill_argb,
            stroke_argb,
        });
    }

    pub fn line(&mut self, x1: i32, y1: i32, x2: i32, y2: i32, color_argb: u32, width: u16) {
        self.push(DrawCallKind::GdiLine {
            x1,
            y1,
            x2,
            y2,
            color_argb,
            width,
        });
    }

    pub fn draw_edge(&mut self, rect: Rect, edge: u32, flags: u32) {
        self.push(DrawCallKind::UserDrawEdge { rect, edge, flags });
    }

    pub fn draw_frame_control(&mut self, rect: Rect, kind: u32, state: u32) {
        self.push(DrawCallKind::UserDrawFrameControl { rect, kind, state });
    }

    pub fn draw_caption(&mut self, rect: Rect, title: &str, flags: u32, active: bool) {
        self.push(DrawCallKind::UserDrawCaption {
            rect,
            title: title.to_string(),
            flags,
            active,
        });
    }

    pub fn draw_icon(&mut self, x: i32, y: i32, cx: i32, cy: i32, icon_id: &str) {
        self.push(DrawCallKind::UserDrawIconEx {
            x,
            y,
            cx,
            cy,
            icon_id: icon_id.to_string(),
        });
    }

    pub fn draw_menu_bar(&mut self, rect: Rect, items: &[&str], hot_index: Option<usize>) {
        self.push(DrawCallKind::UserDrawMenuBar {
            rect,
            items: items.iter().map(|s| (*s).to_string()).collect(),
            hot_index,
        });
    }

    pub fn track_popup_menu(&mut self, rect: Rect, items: &[&str], selected_index: Option<usize>) {
        self.push(DrawCallKind::UserTrackPopupMenuEx {
            rect,
            items: items.iter().map(|s| (*s).to_string()).collect(),
            selected_index,
        });
    }

    pub fn open_theme(&mut self, class_name: &str) {
        self.push(DrawCallKind::UxOpenThemeData {
            class_name: class_name.to_string(),
        });
    }

    pub fn theme_bg(
        &mut self,
        class_name: &str,
        part_id: i32,
        state_id: i32,
        rect: Rect,
        clip: Option<Rect>,
    ) {
        self.push(DrawCallKind::UxDrawThemeBackground {
            class_name: class_name.to_string(),
            part_id,
            state_id,
            rect,
            clip,
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn theme_text(
        &mut self,
        class_name: &str,
        part_id: i32,
        state_id: i32,
        text: &str,
        flags: u32,
        rect: Rect,
        glow_size: i32,
        font_face: &str,
        font_pt: u16,
        color_argb: u32,
    ) {
        self.push(DrawCallKind::UxDrawThemeTextEx {
            class_name: class_name.to_string(),
            part_id,
            state_id,
            text: text.to_string(),
            flags,
            rect,
            glow_size,
            font_face: font_face.to_string(),
            font_pt,
            color_argb,
        });
    }

    pub fn dwm_extend_frame(&mut self, margins: Margins) {
        self.push(DrawCallKind::DwmExtendFrameIntoClientArea { margins });
    }

    pub fn dwm_blur_behind(&mut self, blur_rect: Rect, radius: u16) {
        self.push(DrawCallKind::DwmEnableBlurBehindWindow { blur_rect, radius });
    }

    pub fn dwm_set_attr(
        &mut self,
        corner_pref: CornerPreference,
        accent_argb: u32,
        dark_mode: bool,
        mica: bool,
    ) {
        self.push(DrawCallKind::DwmSetWindowAttribute {
            corner_pref,
            accent_argb,
            dark_mode,
            mica,
        });
    }

    pub fn dwm_composite_glass(
        &mut self,
        rect: Rect,
        colorization_argb: u32,
        afterglow_argb: u32,
        blur_balance: u8,
        reflection_offset: i32,
    ) {
        self.push(DrawCallKind::DwmCompositeGlass {
            rect,
            colorization_argb,
            afterglow_argb,
            blur_balance,
            reflection_offset,
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn tree_item(
        &mut self,
        label: &str,
        depth: u8,
        has_children: bool,
        expanded: bool,
        glyph_kind: GlyphKind,
        selected: bool,
        rect: Rect,
    ) {
        self.push(DrawCallKind::ComCtlTreeViewDrawItem {
            label: label.to_string(),
            depth,
            has_children,
            expanded,
            glyph_kind,
            selected,
            rect,
        });
    }

    pub fn list_item(
        &mut self,
        label: &str,
        subitems: &[&str],
        view_mode: ListViewMode,
        selected: bool,
        rect: Rect,
    ) {
        self.push(DrawCallKind::ComCtlListViewDrawItem {
            label: label.to_string(),
            subitems: subitems.iter().map(|s| (*s).to_string()).collect(),
            view_mode,
            selected,
            rect,
        });
    }

    pub fn toolbar_button(
        &mut self,
        label: &str,
        icon_id: &str,
        hot: bool,
        pressed: bool,
        dropdown: bool,
        rect: Rect,
    ) {
        self.push(DrawCallKind::ComCtlToolbarDrawButton {
            label: label.to_string(),
            icon_id: icon_id.to_string(),
            hot,
            pressed,
            dropdown,
            rect,
        });
    }

    pub fn status_part(&mut self, text: &str, part_index: u8, rect: Rect) {
        self.push(DrawCallKind::ComCtlStatusBarDrawPart {
            text: text.to_string(),
            part_index,
            rect,
        });
    }

    pub fn finish(self, edition: WindowsEdition, state: UiState) -> DrawTrace {
        DrawTrace {
            edition,
            state,
            viewport_w: GOLDEN_VIEWPORT_W,
            viewport_h: GOLDEN_VIEWPORT_H,
            calls: self.calls,
        }
    }
}

// Win32 UI constants used verbatim in draw-call traces.
const SRCCOPY: u32 = 0x00CC_0020;
const PATCOPY: u32 = 0x00F0_0021;
const EDGE_RAISED: u32 = 0x0005;
const EDGE_SUNKEN: u32 = 0x000A;
const EDGE_ETCHED: u32 = 0x0006;
const BF_RECT: u32 = 0x000F;
const BF_TOP: u32 = 0x0002;
const DFC_CAPTION: u32 = 1;
const DFC_BUTTON: u32 = 4;
const DFCS_CAPTIONCLOSE: u32 = 0x0000;
const DFCS_CAPTIONMIN: u32 = 0x0001;
const DFCS_CAPTIONMAX: u32 = 0x0002;
const DFCS_CAPTIONRESTORE: u32 = 0x0003;
const DFCS_BUTTONPUSH: u32 = 0x0010;
const DFCS_PUSHED: u32 = 0x0200;
const DFCS_HOT: u32 = 0x1000;
const DC_ACTIVE: u32 = 0x0001;
const DC_ICON: u32 = 0x0004;
const DC_TEXT: u32 = 0x0008;
const DC_GRADIENT: u32 = 0x0020;
const DT_SINGLELINE: u32 = 0x0020;
const DT_VCENTER: u32 = 0x0004;
const DT_LEFT: u32 = 0x0000;
const DT_END_ELLIPSIS: u32 = 0x8000;
const ETO_CLIPPED: u32 = 0x0004;

// UxTheme standard WINDOW part IDs (vsstyle.h).
const WP_CAPTION: i32 = 1;
const WP_MAXCAPTION: i32 = 5;
const WP_FRAMELEFT: i32 = 7;
const WP_FRAMERIGHT: i32 = 8;
const WP_FRAMEBOTTOM: i32 = 9;
const WP_MINBUTTON: i32 = 15;
const WP_MAXBUTTON: i32 = 17;
const WP_CLOSEBUTTON: i32 = 18;
const WP_RESTOREBUTTON: i32 = 21;

/// Exhaustive state-space exerciser producing all 12 editions x 22 states = 264 traces.
#[derive(Debug, Default)]
pub struct UiStateExerciser;

impl UiStateExerciser {
    pub const fn new() -> Self {
        Self
    }

    /// Capture one `(edition, state)` UI draw-call trace.
    pub fn exercise(&self, edition: WindowsEdition, state: UiState) -> DrawTrace {
        let mut rec = DrawCallRecorder::new();
        match state {
            UiState::DesktopIdle => emit_desktop_idle(&mut rec, edition),
            UiState::TaskbarNormal => emit_taskbar(&mut rec, edition, 1, false),
            UiState::TaskbarStartHover => emit_taskbar(&mut rec, edition, 2, false),
            UiState::TaskbarStartPressed => emit_taskbar(&mut rec, edition, 3, false),
            UiState::TaskbarItemHover => emit_taskbar(&mut rec, edition, 1, true),
            UiState::TaskbarTrayClockFlyout => emit_tray_clock_flyout(&mut rec, edition),
            UiState::StartMenuOpen => emit_start_menu(&mut rec, edition, StartMenuMode::Open),
            UiState::StartMenuItemHover => {
                emit_start_menu(&mut rec, edition, StartMenuMode::ItemHover)
            }
            UiState::StartMenuAllPrograms => {
                emit_start_menu(&mut rec, edition, StartMenuMode::AllPrograms)
            }
            UiState::StartMenuSearchTypingNote => {
                emit_start_menu(&mut rec, edition, StartMenuMode::SearchNote)
            }
            UiState::StartMenuSearchTypingCmd => {
                emit_start_menu(&mut rec, edition, StartMenuMode::SearchCmd)
            }
            UiState::StartMenuPowerFlyout => {
                emit_start_menu(&mut rec, edition, StartMenuMode::PowerFlyout)
            }
            UiState::StartMenuJumpList => {
                emit_start_menu(&mut rec, edition, StartMenuMode::JumpList)
            }
            UiState::WindowChromeActive => emit_window_chrome(
                &mut rec,
                edition,
                Rect::xywh(120, 80, 760, 520),
                edition.metrics().explorer_computer_title,
                true,
                false,
                CaptionBtnMode::Normal,
            ),
            UiState::WindowChromeInactive => emit_window_chrome(
                &mut rec,
                edition,
                Rect::xywh(120, 80, 760, 520),
                edition.metrics().explorer_computer_title,
                false,
                false,
                CaptionBtnMode::Normal,
            ),
            UiState::WindowChromeMaximized => {
                let m = edition.metrics();
                emit_window_chrome(
                    &mut rec,
                    edition,
                    Rect::xywh(0, 0, GOLDEN_VIEWPORT_W, GOLDEN_VIEWPORT_H - m.taskbar_height),
                    edition.metrics().explorer_computer_title,
                    true,
                    true,
                    CaptionBtnMode::Normal,
                );
            }
            UiState::WindowButtonsStates => emit_window_button_states(&mut rec, edition),
            UiState::ExplorerComputer => emit_explorer_computer(&mut rec, edition),
            UiState::ExplorerDocuments => emit_explorer_documents(&mut rec, edition),
            UiState::ExplorerMenusAndContext => emit_explorer_menus_and_context(&mut rec, edition),
            UiState::ExplorerControlPanel => emit_explorer_control_panel(&mut rec, edition),
            UiState::InboxAppsNotepadTaskmgrCalc => emit_inbox_apps(&mut rec, edition),
        }
        rec.finish(edition, state)
    }

    /// Capture all 22 states for one Windows edition.
    pub fn exercise_edition(&self, edition: WindowsEdition) -> EditionGoldenBundle {
        let mut traces = Vec::with_capacity(UiState::ALL.len());
        for state in UiState::ALL {
            traces.push(self.exercise(edition, state));
        }
        EditionGoldenBundle { edition, traces }
    }

    /// Capture all 12 editions x 22 states = 264 golden traces.
    pub fn exercise_all(&self) -> Vec<EditionGoldenBundle> {
        let mut bundles = Vec::with_capacity(WindowsEdition::ALL.len());
        for edition in WindowsEdition::ALL {
            bundles.push(self.exercise_edition(edition));
        }
        bundles
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartMenuMode {
    Open,
    ItemHover,
    AllPrograms,
    SearchNote,
    SearchCmd,
    PowerFlyout,
    JumpList,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptionBtnMode {
    Normal,
    HoverClose,
    HoverMin,
    HoverMax,
    PressedClose,
}

fn tree_glyph_for(edition: WindowsEdition) -> GlyphKind {
    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2k
        | WindowsEdition::WinXp => GlyphKind::PlusMinus,
        WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win81 => {
            GlyphKind::ExplorerChevron
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => GlyphKind::FluentChevron,
    }
}

fn emit_desktop_idle(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let m = edition.metrics();
    let full = Rect::new(0, 0, GOLDEN_VIEWPORT_W, GOLDEN_VIEWPORT_H);
    rec.fill_rect(full, m.desktop_bg_argb);
    if matches!(
        edition,
        WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11
    ) {
        rec.stretch_blt(
            full,
            Rect::new(0, 0, 1920, 1080),
            SRCCOPY,
            &format!("wallpaper_{}", edition.slug()),
        );
    }

    rec.create_and_select_font(
        m.ui_font_face,
        m.ui_font_pt,
        400,
        m.font_quality,
        0xFFFF_FFFF,
        "desktop_icon_font",
    );

    if edition == WindowsEdition::Win31 {
        // Windows 3.1 desktop hosts Program Manager as the shell window.
        emit_window_chrome(
            rec,
            edition,
            Rect::xywh(64, 48, 640, 420),
            "Program Manager",
            true,
            false,
            CaptionBtnMode::Normal,
        );
        rec.draw_menu_bar(
            Rect::xywh(67, 71, 634, 20),
            &["File", "Options", "Window", "Help"],
            None,
        );
        rec.draw_icon(92, 118, 32, 32, "progman_main_grp");
        rec.draw_text(
            Rect::xywh(80, 154, 72, 18),
            "Main",
            DT_SINGLELINE | DT_LEFT,
            0xFF00_0000,
        );
        rec.draw_icon(180, 118, 32, 32, "progman_accessories_grp");
        rec.draw_text(
            Rect::xywh(164, 154, 80, 18),
            "Accessories",
            DT_SINGLELINE | DT_LEFT,
            0xFF00_0000,
        );
        return;
    }

    let icons: [(&str, &str); 3] = [
        ("shell32_computer", m.explorer_computer_title),
        ("shell32_recycle_empty", "Recycle Bin"),
        ("shell32_documents", m.explorer_docs_title),
    ];
    for (idx, (icon_id, label)) in icons.iter().enumerate() {
        let y = 16 + (idx as i32) * 82;
        rec.draw_icon(24, y, 32, 32, icon_id);
        let text_rect = Rect::xywh(8, y + 36, 72, 28);
        if m.uses_uxtheme && m.title_glow_size > 0 {
            rec.theme_text(
                "Desktop",
                1,
                1,
                label,
                DT_SINGLELINE | DT_END_ELLIPSIS,
                text_rect,
                4,
                m.ui_font_face,
                m.ui_font_pt,
                0xFFFF_FFFF,
            );
        } else {
            rec.ext_text_out(
                text_rect.left + 4,
                text_rect.top + 2,
                text_rect,
                label,
                0xFFFF_FFFF,
                None,
                ETO_CLIPPED,
            );
        }
    }

    emit_taskbar(rec, edition, 1, false);
}

fn emit_taskbar(
    rec: &mut DrawCallRecorder,
    edition: WindowsEdition,
    start_state: i32,
    item_hover: bool,
) {
    let m = edition.metrics();
    if edition == WindowsEdition::Win31 {
        // Win 3.1 has minimized icon strip at bottom rather than a Win95 taskbar.
        let strip = Rect::xywh(0, GOLDEN_VIEWPORT_H - 48, GOLDEN_VIEWPORT_W, 48);
        rec.fill_rect(strip, m.desktop_bg_argb);
        rec.draw_icon(24, GOLDEN_VIEWPORT_H - 44, 32, 32, "progman_icon");
        rec.draw_text(
            Rect::xywh(12, GOLDEN_VIEWPORT_H - 14, 96, 14),
            "Program Manager",
            DT_SINGLELINE | DT_LEFT,
            0xFF00_0000,
        );
        return;
    }

    let tb_rect = Rect::xywh(
        0,
        GOLDEN_VIEWPORT_H - m.taskbar_height,
        GOLDEN_VIEWPORT_W,
        m.taskbar_height,
    );

    if m.uses_dwm {
        rec.dwm_set_attr(
            CornerPreference::DoNotRound,
            m.dwm_colorization,
            edition == WindowsEdition::Win10,
            m.uses_mica,
        );
        if m.uses_aero_glass {
            rec.dwm_blur_behind(tb_rect, 12);
            rec.dwm_composite_glass(
                tb_rect,
                m.dwm_colorization,
                m.dwm_afterglow,
                m.dwm_blur_balance,
                m.dwm_reflection_offset,
            );
        } else if m.uses_mica {
            rec.dwm_blur_behind(tb_rect, 24);
            rec.fill_rect(tb_rect, m.taskbar_bg_argb);
        } else {
            rec.fill_rect(tb_rect, m.taskbar_bg_argb);
        }
    } else if m.uses_uxtheme {
        rec.open_theme("TaskBar");
        rec.theme_bg("TaskBar", 1, 1, tb_rect, Some(tb_rect));
    } else {
        rec.fill_rect(tb_rect, m.taskbar_bg_argb);
        rec.draw_edge(tb_rect, EDGE_RAISED, BF_TOP);
    }

    // Start button / Start Orb geometry per edition.
    let start_rect = match edition {
        WindowsEdition::Win11 => Rect::xywh(380, tb_rect.top + 4, 40, 40),
        WindowsEdition::Win10 | WindowsEdition::Win81 => Rect::xywh(0, tb_rect.top, 48, m.taskbar_height),
        WindowsEdition::Win7 => Rect::xywh(0, tb_rect.top, 54, 40),
        WindowsEdition::WinVista => Rect::xywh(2, tb_rect.top - 3, 36, 36),
        WindowsEdition::WinXp => Rect::xywh(0, tb_rect.top, 98, 30),
        _ => Rect::xywh(2, tb_rect.top + 3, 54, 22),
    };

    if m.uses_uxtheme {
        rec.open_theme("Start");
        rec.theme_bg("Start", 1, start_state, start_rect, Some(start_rect));
        rec.draw_icon(
            start_rect.left + 8,
            start_rect.top + (start_rect.height() - 16) / 2,
            16,
            16,
            &format!("start_orb_{}", edition.slug()),
        );
        if edition == WindowsEdition::WinXp {
            rec.theme_text(
                "Start",
                1,
                start_state,
                "start",
                DT_SINGLELINE | DT_VCENTER,
                Rect::new(start_rect.left + 30, start_rect.top, start_rect.right - 6, start_rect.bottom),
                0,
                "Franklin Gothic Medium",
                10,
                0xFFFF_FFFF,
            );
        }
    } else {
        let dfc_state = match start_state {
            2 => DFCS_BUTTONPUSH | DFCS_HOT,
            3 => DFCS_BUTTONPUSH | DFCS_PUSHED,
            _ => DFCS_BUTTONPUSH,
        };
        rec.draw_frame_control(start_rect, DFC_BUTTON, dfc_state);
        rec.draw_icon(start_rect.left + 4, start_rect.top + 3, 16, 16, "win_flag_classic");
        rec.create_and_select_font(
            m.ui_font_face,
            m.ui_font_pt,
            700,
            m.font_quality,
            0xFF00_0000,
            "start_btn_font",
        );
        rec.draw_text(
            Rect::new(start_rect.left + 22, start_rect.top, start_rect.right - 2, start_rect.bottom),
            "Start",
            DT_SINGLELINE | DT_VCENTER,
            0xFF00_0000,
        );
    }

    // Active / hovered taskbar item button.
    let item_rect = match edition {
        WindowsEdition::Win11 => Rect::xywh(428, tb_rect.top + 4, 40, 40),
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
            Rect::xywh(start_rect.right + 8, tb_rect.top + 1, 60, m.taskbar_height - 2)
        }
        _ => Rect::xywh(start_rect.right + 8, tb_rect.top + 3, 152, m.taskbar_height - 6),
    };
    let item_state = if item_hover { 2 } else { 1 };
    if m.uses_uxtheme {
        rec.open_theme("TaskBand");
        rec.theme_bg("TaskBand", 1, item_state, item_rect, Some(item_rect));
        if item_hover && m.uses_aero_glass {
            rec.alpha_blend(
                item_rect,
                Rect::xywh(0, 0, item_rect.width(), item_rect.height()),
                200,
                "taskbar_color_hot_track",
            );
        }
    } else {
        rec.draw_edge(
            item_rect,
            if item_hover { EDGE_SUNKEN } else { EDGE_RAISED },
            BF_RECT,
        );
    }
    rec.draw_icon(
        item_rect.left + 6,
        item_rect.top + (item_rect.height() - 16) / 2,
        16,
        16,
        "explorer_folder",
    );
    if item_rect.width() >= 100 {
        rec.draw_text(
            Rect::new(item_rect.left + 26, item_rect.top, item_rect.right - 4, item_rect.bottom),
            m.explorer_computer_title,
            DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS,
            if edition == WindowsEdition::WinXp {
                0xFFFF_FFFF
            } else {
                0xFF00_0000
            },
        );
    }

    // System tray & clock.
    let tray_rect = Rect::xywh(GOLDEN_VIEWPORT_W - 116, tb_rect.top + 2, 98, m.taskbar_height - 4);
    if m.uses_uxtheme {
        rec.open_theme("TrayNotify");
        rec.theme_bg("TrayNotify", 1, 1, tray_rect, Some(tray_rect));
    } else {
        rec.draw_edge(tray_rect, EDGE_SUNKEN, BF_RECT);
    }
    rec.draw_icon(tray_rect.left + 6, tray_rect.top + 6, 16, 16, "tray_volume");
    rec.draw_icon(tray_rect.left + 26, tray_rect.top + 6, 16, 16, "tray_network");
    let clock_color = if matches!(
        edition,
        WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win81
            | WindowsEdition::Win10
    ) {
        0xFFFF_FFFF
    } else {
        0xFF00_0000
    };
    rec.create_and_select_font(
        m.ui_font_face,
        m.ui_font_pt,
        400,
        m.font_quality,
        clock_color,
        "tray_clock_font",
    );
    rec.draw_text(
        Rect::new(tray_rect.left + 46, tray_rect.top, tray_rect.right - 4, tray_rect.bottom),
        "12:00 PM",
        DT_SINGLELINE | DT_VCENTER,
        clock_color,
    );

    if matches!(edition, WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11) {
        let sliver = Rect::xywh(GOLDEN_VIEWPORT_W - 15, tb_rect.top, 15, m.taskbar_height);
        rec.theme_bg("TaskBar", 10, 1, sliver, Some(sliver));
    }
}

fn emit_tray_clock_flyout(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    emit_taskbar(rec, edition, 1, false);
    let m = edition.metrics();
    let flyout = Rect::xywh(
        GOLDEN_VIEWPORT_W - 316,
        GOLDEN_VIEWPORT_H - m.taskbar_height - 228,
        304,
        220,
    );
    if m.uses_dwm {
        rec.dwm_set_attr(m.corner_pref, m.dwm_colorization, edition == WindowsEdition::Win10, m.uses_mica);
        if m.uses_aero_glass {
            rec.dwm_blur_behind(flyout, 12);
            rec.dwm_composite_glass(
                flyout,
                m.dwm_colorization,
                m.dwm_afterglow,
                m.dwm_blur_balance,
                m.dwm_reflection_offset,
            );
        }
    }
    if m.uses_uxtheme {
        rec.open_theme("Clock");
        rec.theme_bg("Clock", 1, 1, flyout, Some(flyout));
    } else {
        rec.fill_rect(flyout, m.btn_face_argb);
        rec.draw_edge(flyout, EDGE_RAISED, BF_RECT);
    }
    rec.create_and_select_font(
        m.ui_font_face,
        11,
        600,
        m.font_quality,
        0xFF00_0000,
        "clock_flyout_header",
    );
    rec.draw_text(
        Rect::xywh(flyout.left + 16, flyout.top + 14, 272, 24),
        "Sunday, December 13, 2026",
        DT_SINGLELINE | DT_LEFT,
        0xFF00_0000,
    );
    rec.round_rect(
        Rect::xywh(flyout.left + 188, flyout.top + 52, 96, 96),
        96,
        96,
        0xFFFF_FFFF,
        0xFF40_4040,
    );
    rec.line(
        flyout.left + 236,
        flyout.top + 100,
        flyout.left + 236,
        flyout.top + 66,
        0xFF00_0000,
        2,
    );
    rec.draw_text(
        Rect::xywh(flyout.left + 16, flyout.top + 182, 272, 22),
        "Change date and time settings...",
        DT_SINGLELINE | DT_LEFT,
        0xFF00_66CC,
    );
}

fn emit_start_menu(rec: &mut DrawCallRecorder, edition: WindowsEdition, mode: StartMenuMode) {
    emit_taskbar(rec, edition, 3, false);
    let m = edition.metrics();

    if edition == WindowsEdition::Win31 {
        // Windows 3.1 File -> Run / Program Manager menu equivalent.
        let menu_rect = Rect::xywh(68, 91, 180, 156);
        rec.track_popup_menu(
            menu_rect,
            &["New...", "Open", "Move...", "Copy...", "Delete", "Properties...", "Run...", "Exit Windows..."],
            Some(if matches!(mode, StartMenuMode::SearchNote | StartMenuMode::SearchCmd) { 6 } else { 1 }),
        );
        if matches!(mode, StartMenuMode::SearchNote | StartMenuMode::SearchCmd) {
            let query = if mode == StartMenuMode::SearchNote { "notepad.exe" } else { "command.com" };
            rec.fill_rect(Rect::xywh(160, 180, 320, 130), m.btn_face_argb);
            rec.draw_edge(Rect::xywh(160, 180, 320, 130), EDGE_RAISED, BF_RECT);
            rec.draw_text(Rect::xywh(174, 214, 280, 22), query, DT_SINGLELINE | DT_LEFT, 0xFF00_0000);
        }
        return;
    }

    let menu_rect = match edition {
        WindowsEdition::Win11 => Rect::xywh(202, GOLDEN_VIEWPORT_H - m.taskbar_height - 620, 620, 608),
        WindowsEdition::Win10 => Rect::xywh(0, GOLDEN_VIEWPORT_H - m.taskbar_height - 540, 560, 540),
        WindowsEdition::Win81 => Rect::xywh(0, 0, GOLDEN_VIEWPORT_W, GOLDEN_VIEWPORT_H),
        WindowsEdition::Win7 | WindowsEdition::WinVista => {
            Rect::xywh(0, GOLDEN_VIEWPORT_H - m.taskbar_height - 468, 406, 468)
        }
        WindowsEdition::WinXp => Rect::xywh(0, GOLDEN_VIEWPORT_H - m.taskbar_height - 420, 380, 420),
        _ => Rect::xywh(2, GOLDEN_VIEWPORT_H - m.taskbar_height - 268, 210, 266),
    };

    if m.uses_dwm {
        rec.dwm_set_attr(m.corner_pref, m.dwm_colorization, edition == WindowsEdition::Win10, m.uses_mica);
        if m.uses_aero_glass {
            rec.dwm_blur_behind(menu_rect, 12);
            rec.dwm_composite_glass(
                menu_rect,
                m.dwm_colorization,
                m.dwm_afterglow,
                m.dwm_blur_balance,
                m.dwm_reflection_offset,
            );
        }
    }

    if m.uses_uxtheme {
        rec.open_theme("StartPanel");
        rec.theme_bg("StartPanel", 1, 1, menu_rect, Some(menu_rect));
        // Left programs pane + right places pane for XP/Vista/7.
        if matches!(edition, WindowsEdition::WinXp | WindowsEdition::WinVista | WindowsEdition::Win7) {
            let left_pane = Rect::new(menu_rect.left + 8, menu_rect.top + 8, menu_rect.left + 252, menu_rect.bottom - 48);
            let right_pane = Rect::new(menu_rect.left + 254, menu_rect.top + 8, menu_rect.right - 8, menu_rect.bottom - 48);
            rec.theme_bg("StartPanel", 4, 1, left_pane, Some(left_pane));
            rec.theme_bg("StartPanel", 7, 1, right_pane, Some(right_pane));
        }
    } else {
        rec.fill_rect(menu_rect, m.btn_face_argb);
        rec.draw_edge(menu_rect, EDGE_RAISED, BF_RECT);
        // Classic vertical sidebar banner.
        let banner = Rect::new(menu_rect.left + 3, menu_rect.top + 3, menu_rect.left + 24, menu_rect.bottom - 3);
        rec.gradient_fill(banner, m.active_caption_start, m.active_caption_end, true);
    }

    rec.create_and_select_font(
        m.ui_font_face,
        m.ui_font_pt,
        400,
        m.font_quality,
        0xFF00_0000,
        "start_menu_item_font",
    );

    let items = [
        ("notepad", "Notepad"),
        ("cmd", "Command Prompt"),
        ("calc", "Calculator"),
        ("mspaint", "Paint"),
        ("explorer", m.explorer_computer_title),
    ];

    match mode {
        StartMenuMode::Open | StartMenuMode::ItemHover => {
            let hover_idx = if mode == StartMenuMode::ItemHover { Some(1usize) } else { None };
            for (idx, (icon_id, label)) in items.iter().enumerate() {
                let row = Rect::xywh(menu_rect.left + 28, menu_rect.top + 18 + (idx as i32) * 34, 216, 30);
                let is_hot = hover_idx == Some(idx);
                if is_hot {
                    if m.uses_uxtheme {
                        rec.theme_bg("Menu", 14, 2, row, Some(row));
                    } else {
                        rec.fill_rect(row, 0xFF00_0080);
                    }
                }
                rec.draw_icon(row.left + 6, row.top + 7, 16, 16, icon_id);
                rec.draw_text(
                    Rect::new(row.left + 28, row.top, row.right - 4, row.bottom),
                    label,
                    DT_SINGLELINE | DT_VCENTER,
                    if is_hot && !m.uses_uxtheme { 0xFFFF_FFFF } else { 0xFF00_0000 },
                );
            }
        }
        StartMenuMode::AllPrograms => {
            let tree_items = [
                ("Accessories", 0u8, true, true),
                ("Notepad", 1, false, false),
                ("Command Prompt", 1, false, false),
                ("Calculator", 1, false, false),
                ("Administrative Tools", 0, true, false),
                ("Startup", 0, true, false),
            ];
            for (idx, (label, depth, has_children, expanded)) in tree_items.iter().enumerate() {
                let row = Rect::xywh(menu_rect.left + 14, menu_rect.top + 18 + (idx as i32) * 24, 232, 22);
                rec.tree_item(
                    label,
                    *depth,
                    *has_children,
                    *expanded,
                    tree_glyph_for(edition),
                    idx == 0,
                    row,
                );
            }
        }
        StartMenuMode::SearchNote | StartMenuMode::SearchCmd => {
            let (query, top_hit, sub_hit) = if mode == StartMenuMode::SearchNote {
                ("note", "Notepad", "C:\\Windows\\System32\\notepad.exe")
            } else {
                ("cmd", "Command Prompt", "C:\\Windows\\System32\\cmd.exe")
            };
            let search_box = Rect::xywh(menu_rect.left + 14, menu_rect.bottom - 38, 234, 24);
            if m.uses_uxtheme {
                rec.open_theme("SearchBox");
                rec.theme_bg("SearchBox", 1, 2, search_box, Some(search_box));
            } else {
                rec.fill_rect(search_box, 0xFFFF_FFFF);
                rec.draw_edge(search_box, EDGE_SUNKEN, BF_RECT);
            }
            rec.ext_text_out(
                search_box.left + 6,
                search_box.top + 4,
                search_box,
                query,
                0xFF00_0000,
                Some(0xFFFF_FFFF),
                ETO_CLIPPED,
            );
            // Filtered live search result header + matched item.
            rec.draw_text(
                Rect::xywh(menu_rect.left + 16, menu_rect.top + 16, 224, 20),
                "Programs (1)",
                DT_SINGLELINE | DT_LEFT,
                0xFF00_4E98,
            );
            let hit_row = Rect::xywh(menu_rect.left + 14, menu_rect.top + 40, 234, 34);
            if m.uses_uxtheme {
                rec.theme_bg("Menu", 14, 2, hit_row, Some(hit_row));
            } else {
                rec.fill_rect(hit_row, 0xFF00_0080);
            }
            rec.draw_icon(hit_row.left + 6, hit_row.top + 9, 16, 16, query);
            rec.draw_text(
                Rect::new(hit_row.left + 28, hit_row.top + 2, hit_row.right - 4, hit_row.top + 18),
                top_hit,
                DT_SINGLELINE | DT_LEFT,
                if m.uses_uxtheme { 0xFF00_0000 } else { 0xFFFF_FFFF },
            );
            rec.draw_text(
                Rect::new(hit_row.left + 28, hit_row.top + 18, hit_row.right - 4, hit_row.bottom),
                sub_hit,
                DT_SINGLELINE | DT_LEFT | DT_END_ELLIPSIS,
                0xFF55_5555,
            );
        }
        StartMenuMode::PowerFlyout => {
            let flyout = Rect::xywh(menu_rect.right - 12, menu_rect.bottom - 140, 148, 118);
            rec.track_popup_menu(
                flyout,
                &["Switch user", "Log off", "Lock", "Restart", "Sleep", "Shut down"],
                Some(5),
            );
        }
        StartMenuMode::JumpList => {
            let jl_rect = Rect::xywh(menu_rect.left + 252, menu_rect.top + 14, 198, 220);
            rec.track_popup_menu(
                jl_rect,
                &["Pinned", "readme.txt", "Recent", "hosts", "Unpin from this list"],
                Some(1),
            );
        }
    }
}

fn emit_window_chrome(
    rec: &mut DrawCallRecorder,
    edition: WindowsEdition,
    bounds: Rect,
    title: &str,
    active: bool,
    maximized: bool,
    btn_mode: CaptionBtnMode,
) {
    let m = edition.metrics();
    let caption_rect = Rect::new(
        bounds.left,
        bounds.top,
        bounds.right,
        bounds.top + m.caption_height,
    );
    let client_rect = Rect::new(
        bounds.left + m.border_thickness,
        bounds.top + m.caption_height,
        bounds.right - m.border_thickness,
        bounds.bottom - m.border_thickness,
    );

    // 1. DWM frame setup and glass/Mica backdrop.
    if m.uses_dwm {
        rec.dwm_extend_frame(Margins::new(
            m.border_thickness,
            m.border_thickness,
            m.caption_height,
            m.border_thickness,
        ));
        rec.dwm_set_attr(
            if maximized {
                CornerPreference::DoNotRound
            } else {
                m.corner_pref
            },
            m.dwm_colorization,
            false,
            m.uses_mica,
        );
        if m.uses_aero_glass {
            rec.dwm_blur_behind(bounds, 12);
            let col = if active {
                m.dwm_colorization
            } else {
                m.inactive_caption_start
            };
            rec.dwm_composite_glass(
                bounds,
                col,
                m.dwm_afterglow,
                if active { m.dwm_blur_balance } else { m.dwm_blur_balance / 2 },
                m.dwm_reflection_offset,
            );
        }
    }

    // 2. Non-client frame & caption bar.
    let frame_state = if active { 1 } else { 2 };
    if m.uses_uxtheme {
        rec.open_theme("Window");
        let cap_part = if maximized { WP_MAXCAPTION } else { WP_CAPTION };
        rec.theme_bg("Window", cap_part, frame_state, caption_rect, Some(caption_rect));
        if !maximized {
            rec.theme_bg(
                "Window",
                WP_FRAMELEFT,
                frame_state,
                Rect::new(bounds.left, caption_rect.bottom, bounds.left + m.border_thickness, bounds.bottom),
                None,
            );
            rec.theme_bg(
                "Window",
                WP_FRAMERIGHT,
                frame_state,
                Rect::new(bounds.right - m.border_thickness, caption_rect.bottom, bounds.right, bounds.bottom),
                None,
            );
            rec.theme_bg(
                "Window",
                WP_FRAMEBOTTOM,
                frame_state,
                Rect::new(bounds.left, bounds.bottom - m.border_thickness, bounds.right, bounds.bottom),
                None,
            );
        }
    } else {
        rec.fill_rect(bounds, m.btn_face_argb);
        if !maximized {
            rec.draw_edge(bounds, EDGE_RAISED, BF_RECT);
        }
        let inner_cap = Rect::new(
            bounds.left + m.border_thickness,
            bounds.top + m.border_thickness,
            bounds.right - m.border_thickness,
            bounds.top + m.border_thickness + m.caption_height,
        );
        if m.uses_gradient_caption {
            let (c0, c1) = if active {
                (m.active_caption_start, m.active_caption_end)
            } else {
                (m.inactive_caption_start, m.inactive_caption_end)
            };
            rec.gradient_fill(inner_cap, c0, c1, false);
        } else {
            rec.fill_rect(
                inner_cap,
                if active {
                    m.active_caption_start
                } else {
                    m.inactive_caption_start
                },
            );
        }
        let mut dc_flags = DC_ICON | DC_TEXT;
        if active {
            dc_flags |= DC_ACTIVE;
        }
        if m.uses_gradient_caption {
            dc_flags |= DC_GRADIENT;
        }
        rec.draw_caption(inner_cap, title, dc_flags, active);
    }

    // 3. 16x16 window icon at exact edition (x, y).
    rec.draw_icon(
        bounds.left + m.icon_x,
        bounds.top + m.icon_y,
        16,
        16,
        "window_app_icon",
    );

    // 4. Title text & font calls (including Aero DTT_GLOWSIZE=12).
    let text_color = if active {
        m.active_caption_text
    } else {
        m.inactive_caption_text
    };
    rec.create_and_select_font(
        m.title_font_face,
        m.title_font_pt,
        m.title_font_weight,
        m.font_quality,
        text_color,
        "caption_title_font",
    );
    let title_rect = Rect::new(
        bounds.left + m.icon_x + 22,
        bounds.top + 4,
        bounds.right - (m.close_btn_w + m.max_btn_w + m.min_btn_w + 18),
        bounds.top + m.caption_height,
    );
    if m.uses_uxtheme {
        rec.theme_text(
            "Window",
            if maximized { WP_MAXCAPTION } else { WP_CAPTION },
            frame_state,
            title,
            DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS,
            title_rect,
            m.title_glow_size,
            m.title_font_face,
            m.title_font_pt,
            text_color,
        );
    } else {
        rec.ext_text_out(
            title_rect.left,
            title_rect.top + 2,
            title_rect,
            title,
            text_color,
            None,
            ETO_CLIPPED,
        );
    }

    // 5. Caption buttons (Minimize, Maximize/Restore, Close) with exact rects and states.
    let btn_h = if maximized { m.btn_h_max } else { m.btn_h };
    let btn_top = if m.uses_dwm && !m.uses_aero_glass {
        bounds.top
    } else {
        bounds.top + (m.caption_height - btn_h) / 2
    };
    let close_rect = Rect::xywh(
        bounds.right - m.border_thickness - m.close_btn_w,
        btn_top,
        m.close_btn_w,
        btn_h,
    );
    let max_rect = Rect::xywh(close_rect.left - m.max_btn_w, btn_top, m.max_btn_w, btn_h);
    let min_rect = Rect::xywh(max_rect.left - m.min_btn_w, btn_top, m.min_btn_w, btn_h);

    let (min_st, max_st, close_st) = match (active, btn_mode) {
        (false, _) => (5, 5, 5), // Inactive
        (true, CaptionBtnMode::Normal) => (1, 1, 1),
        (true, CaptionBtnMode::HoverMin) => (2, 1, 1),
        (true, CaptionBtnMode::HoverMax) => (1, 2, 1),
        (true, CaptionBtnMode::HoverClose) => (1, 1, 2),
        (true, CaptionBtnMode::PressedClose) => (1, 1, 3),
    };

    if m.uses_uxtheme {
        rec.theme_bg("Window", WP_MINBUTTON, min_st, min_rect, Some(min_rect));
        rec.theme_bg(
            "Window",
            if maximized { WP_RESTOREBUTTON } else { WP_MAXBUTTON },
            max_st,
            max_rect,
            Some(max_rect),
        );
        rec.theme_bg("Window", WP_CLOSEBUTTON, close_st, close_rect, Some(close_rect));
        if matches!(edition, WindowsEdition::Win10 | WindowsEdition::Win11)
            && matches!(btn_mode, CaptionBtnMode::HoverClose | CaptionBtnMode::PressedClose)
        {
            rec.fill_rect(
                close_rect,
                if btn_mode == CaptionBtnMode::PressedClose {
                    0xFFF1_707A
                } else {
                    0xFFE8_1123
                },
            );
        }
    } else {
        let dfc_flag = |st: i32| match st {
            2 => DFCS_HOT,
            3 => DFCS_PUSHED,
            _ => 0,
        };
        rec.draw_frame_control(min_rect, DFC_CAPTION, DFCS_CAPTIONMIN | dfc_flag(min_st));
        rec.draw_frame_control(
            max_rect,
            DFC_CAPTION,
            (if maximized { DFCS_CAPTIONRESTORE } else { DFCS_CAPTIONMAX }) | dfc_flag(max_st),
        );
        rec.draw_frame_control(close_rect, DFC_CAPTION, DFCS_CAPTIONCLOSE | dfc_flag(close_st));
    }

    // 6. Client area background fill.
    rec.fill_rect(client_rect, m.window_bg_argb);
}

fn emit_window_button_states(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let modes = [
        ("hover_close", CaptionBtnMode::HoverClose),
        ("hover_min", CaptionBtnMode::HoverMin),
        ("hover_max", CaptionBtnMode::HoverMax),
        ("pressed_close", CaptionBtnMode::PressedClose),
    ];
    for (idx, (label, mode)) in modes.iter().enumerate() {
        let y = 32 + (idx as i32) * 160;
        emit_window_chrome(
            rec,
            edition,
            Rect::xywh(96, y, 640, 140),
            &format!("Caption Buttons ({})", label),
            true,
            false,
            *mode,
        );
    }
}

fn emit_explorer_computer(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let m = edition.metrics();
    let win = Rect::xywh(64, 40, 880, 620);
    emit_window_chrome(
        rec,
        edition,
        win,
        m.explorer_computer_title,
        true,
        false,
        CaptionBtnMode::Normal,
    );

    let cx = win.left + m.border_thickness;
    let cy = win.top + m.caption_height;
    let cw = win.width() - m.border_thickness * 2;

    // Navigation / Command Bar / Toolbar.
    let bar_rect = Rect::xywh(cx, cy, cw, 32);
    if m.uses_uxtheme {
        rec.open_theme("Toolbar");
        rec.theme_bg("Toolbar", 1, 1, bar_rect, Some(bar_rect));
    } else {
        rec.fill_rect(bar_rect, m.btn_face_argb);
        rec.draw_edge(bar_rect, EDGE_ETCHED, BF_RECT);
    }
    rec.toolbar_button("Back", "nav_back", false, false, false, Rect::xywh(cx + 6, cy + 4, 28, 24));
    rec.toolbar_button("Forward", "nav_fwd", false, false, false, Rect::xywh(cx + 36, cy + 4, 28, 24));
    rec.toolbar_button("Organize", "cmd_organize", false, false, true, Rect::xywh(cx + 76, cy + 4, 86, 24));
    rec.toolbar_button("System properties", "cmd_sysprop", false, false, false, Rect::xywh(cx + 168, cy + 4, 128, 24));

    // Left Navigation TreeView.
    let nav_w = 210;
    let nav_rect = Rect::xywh(cx, cy + 32, nav_w, 512);
    rec.fill_rect(nav_rect, 0xFFFF_FFFF);
    let glyph = tree_glyph_for(edition);
    let tree_nodes = [
        ("Desktop", 0u8, true, true, false),
        (m.explorer_computer_title, 1, true, true, true),
        ("Local Disk (C:)", 2, true, false, false),
        ("CD Drive (D:)", 2, false, false, false),
        (m.explorer_docs_title, 1, true, false, false),
        ("Network", 1, true, false, false),
    ];
    for (idx, (label, depth, has_ch, exp, sel)) in tree_nodes.iter().enumerate() {
        rec.tree_item(
            label,
            *depth,
            *has_ch,
            *exp,
            glyph,
            *sel,
            Rect::xywh(nav_rect.left + 4, nav_rect.top + 8 + (idx as i32) * 22, nav_w - 8, 20),
        );
    }

    // Right Drives ListView.
    let list_x = cx + nav_w + 4;
    let list_w = cw - nav_w - 4;
    rec.list_item(
        "Local Disk (C:)",
        &["Local Disk", "64.0 GB", "41.2 GB free"],
        ListViewMode::Tiles,
        true,
        Rect::xywh(list_x + 12, cy + 48, 240, 52),
    );
    rec.list_item(
        "CD Drive (D:)",
        &["CD Drive", "0 bytes", "0 bytes free"],
        ListViewMode::Tiles,
        false,
        Rect::xywh(list_x + 264, cy + 48, 240, 52),
    );

    // Details / Status Bar.
    let status_y = win.bottom - m.border_thickness - 24;
    rec.status_part("2 items", 0, Rect::xywh(cx, status_y, 160, 24));
    rec.status_part(
        m.explorer_computer_title,
        1,
        Rect::xywh(cx + 160, status_y, list_w, 24),
    );
}

fn emit_explorer_documents(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let m = edition.metrics();
    let win = Rect::xywh(80, 56, 860, 600);
    emit_window_chrome(
        rec,
        edition,
        win,
        m.explorer_docs_title,
        true,
        false,
        CaptionBtnMode::Normal,
    );
    let cx = win.left + m.border_thickness;
    let cy = win.top + m.caption_height;
    let cw = win.width() - m.border_thickness * 2;

    // Address bar / Breadcrumb.
    let addr = Rect::xywh(cx + 8, cy + 6, cw - 220, 24);
    if m.uses_uxtheme {
        rec.open_theme("AddressBand");
        rec.theme_bg("AddressBand", 1, 1, addr, Some(addr));
    } else {
        rec.draw_edge(addr, EDGE_SUNKEN, BF_RECT);
    }
    rec.draw_text(addr, m.explorer_docs_title, DT_SINGLELINE | DT_VCENTER, 0xFF00_0000);

    // File Details ListView.
    let rows = [
        ("Notes.txt", "Text Document", "4 KB", true),
        ("Budget.csv", "CSV File", "18 KB", false),
        ("Screenshots", "File folder", "", false),
    ];
    for (idx, (name, kind, size, sel)) in rows.iter().enumerate() {
        rec.list_item(
            name,
            &["2026-12-13 12:00", kind, size],
            ListViewMode::Details,
            *sel,
            Rect::xywh(cx + 216, cy + 46 + (idx as i32) * 24, cw - 224, 22),
        );
    }
    let status_y = win.bottom - m.border_thickness - 24;
    rec.status_part("3 items", 0, Rect::xywh(cx, status_y, 180, 24));
    rec.status_part("1 item selected (4 KB)", 1, Rect::xywh(cx + 180, status_y, 260, 24));
}

fn emit_explorer_menus_and_context(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let m = edition.metrics();
    let win = Rect::xywh(72, 48, 860, 600);
    emit_window_chrome(
        rec,
        edition,
        win,
        m.explorer_computer_title,
        true,
        false,
        CaptionBtnMode::Normal,
    );
    let cx = win.left + m.border_thickness;
    let cy = win.top + m.caption_height;
    let cw = win.width() - m.border_thickness * 2;

    // 1. Alt-activated Menu Bar.
    rec.draw_menu_bar(
        Rect::xywh(cx, cy, cw, 22),
        &["File", "Edit", "View", "Tools", "Help"],
        Some(0),
    );
    rec.track_popup_menu(
        Rect::xywh(cx + 4, cy + 22, 168, 132),
        &["Open", "Create Shortcut", "Delete", "Rename", "Properties", "Close"],
        Some(0),
    );

    // 2. Organize dropdown menu.
    rec.toolbar_button("Organize", "cmd_organize", true, true, true, Rect::xywh(cx + 8, cy + 24, 88, 24));
    rec.track_popup_menu(
        Rect::xywh(cx + 8, cy + 48, 196, 176),
        &["Cut", "Copy", "Paste", "Undo", "Select all", "Layout", "Folder and search options", "Close"],
        Some(5),
    );

    // 3. Right-click shell context menu.
    rec.track_popup_menu(
        Rect::xywh(cx + 340, cy + 160, 184, 154),
        &["View", "Sort by", "Group by", "Refresh", "Paste", "New", "Properties"],
        Some(3),
    );
}

fn emit_explorer_control_panel(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let m = edition.metrics();
    let win = Rect::xywh(88, 52, 840, 580);
    emit_window_chrome(
        rec,
        edition,
        win,
        "Control Panel",
        true,
        false,
        CaptionBtnMode::Normal,
    );
    let cx = win.left + m.border_thickness;
    let cy = win.top + m.caption_height;

    let applets = [
        ("cpl_system", "System and Security", "Review your computer's status"),
        ("cpl_network", "Network and Internet", "View network status and tasks"),
        ("cpl_hardware", "Hardware and Sound", "View devices and printers"),
        ("cpl_programs", "Programs", "Uninstall a program"),
        ("cpl_appearance", "Appearance and Personalization", "Change the theme"),
        ("cpl_clock", "Clock, Language, and Region", "Change keyboards or input methods"),
    ];
    for (idx, (icon_id, title, subtitle)) in applets.iter().enumerate() {
        let col = (idx % 2) as i32;
        let row = (idx / 2) as i32;
        let x = cx + 28 + col * 380;
        let y = cy + 36 + row * 92;
        rec.draw_icon(x, y, 32, 32, icon_id);
        rec.list_item(
            title,
            &[subtitle],
            ListViewMode::LargeIcons,
            idx == 0,
            Rect::xywh(x + 42, y, 310, 48),
        );
    }
}

fn emit_inbox_apps(rec: &mut DrawCallRecorder, edition: WindowsEdition) {
    let m = edition.metrics();

    // 1. Notepad.
    let np = Rect::xywh(24, 24, 460, 320);
    emit_window_chrome(
        rec,
        edition,
        np,
        "Untitled - Notepad",
        true,
        false,
        CaptionBtnMode::Normal,
    );
    rec.draw_menu_bar(
        Rect::xywh(np.left + m.border_thickness, np.top + m.caption_height, np.width() - m.border_thickness * 2, 20),
        &["File", "Edit", "Format", "View", "Help"],
        None,
    );
    rec.create_and_select_font(
        if edition == WindowsEdition::Win31 { "Fixedsys" } else { "Consolas" },
        11,
        400,
        m.font_quality,
        0xFF00_0000,
        "notepad_edit_font",
    );
    rec.ext_text_out(
        np.left + m.border_thickness + 6,
        np.top + m.caption_height + 26,
        Rect::xywh(np.left + m.border_thickness, np.top + m.caption_height + 22, 420, 240),
        "Hello from Notepad",
        0xFF00_0000,
        Some(0xFFFF_FFFF),
        ETO_CLIPPED,
    );

    // 2. Task Manager.
    let tm = Rect::xywh(512, 24, 460, 340);
    emit_window_chrome(
        rec,
        edition,
        tm,
        "Windows Task Manager",
        false,
        false,
        CaptionBtnMode::Normal,
    );
    rec.list_item(
        "explorer.exe",
        &["1204", "01", "24,512 K"],
        ListViewMode::Details,
        true,
        Rect::xywh(tm.left + 12, tm.top + m.caption_height + 36, 420, 22),
    );
    rec.status_part("Processes: 28", 0, Rect::xywh(tm.left + 4, tm.bottom - 26, 140, 22));
    rec.status_part("CPU Usage: 2%", 1, Rect::xywh(tm.left + 144, tm.bottom - 26, 140, 22));

    // 3. Calculator.
    let calc = Rect::xywh(24, 376, 260, 310);
    emit_window_chrome(
        rec,
        edition,
        calc,
        "Calculator",
        false,
        false,
        CaptionBtnMode::Normal,
    );
    let disp = Rect::xywh(calc.left + 14, calc.top + m.caption_height + 12, 232, 36);
    rec.fill_rect(disp, 0xFFFF_FFFF);
    rec.draw_edge(disp, EDGE_SUNKEN, BF_RECT);
    rec.draw_text(disp, "0", DT_SINGLELINE | DT_VCENTER, 0xFF00_0000);
    rec.pat_blt(
        Rect::xywh(calc.left + 14, calc.top + m.caption_height + 60, 44, 32),
        PATCOPY,
        m.btn_face_argb,
    );
    rec.bit_blt(
        Rect::xywh(calc.left + 14, calc.top + m.caption_height + 60, 44, 32),
        0,
        0,
        SRCCOPY,
        "calc_btn_7",
    );
}

// ===========================================================================
// Structural Draw-Call Diff Engine
// ===========================================================================

/// Category of structural mismatch detected by [`diff_draw_traces`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MismatchKind {
    LayerMismatch,
    ApiMismatch,
    ThemePartStateMismatch,
    RectMismatch,
    IconPositionMismatch,
    FontMismatch,
    ColorMismatch,
    TextMismatch,
    ParameterMismatch,
    MissingCall,
    ExtraCall,
}

/// A single detailed mismatch between a golden trace and a candidate trace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DrawCallMismatch {
    pub index: usize,
    pub kind: MismatchKind,
    pub expected: String,
    pub actual: String,
}

/// Complete structural comparison report with a `0.0..=100.0` parity score.
#[derive(Debug, Clone, PartialEq)]
pub struct TraceDiffReport {
    pub edition: WindowsEdition,
    pub state: UiState,
    pub golden_calls: usize,
    pub candidate_calls: usize,
    pub exact_matches: usize,
    pub mismatches: Vec<DrawCallMismatch>,
    pub parity_score: f32,
}

/// Compare a candidate draw trace against a golden reference trace.
///
/// Flags mismatches across layer, API name, `part_id`/`state_id`, rects,
/// icon `(x, y)`/size, font face/size/weight/quality, colors, text, and
/// missing/extra calls, returning a `0.0..=100.0` parity percentage.
pub fn diff_draw_traces(golden: &DrawTrace, candidate: &DrawTrace) -> TraceDiffReport {
    let mut mismatches = Vec::new();
    let max_len = golden.calls.len().max(candidate.calls.len());
    let min_len = golden.calls.len().min(candidate.calls.len());
    let mut exact_matches = 0usize;
    let mut partial_credit = 0.0f32;

    for i in 0..min_len {
        let g = &golden.calls[i];
        let c = &candidate.calls[i];
        if g.layer == c.layer && g.api == c.api && g.kind == c.kind {
            exact_matches += 1;
            partial_credit += 1.0;
            continue;
        }
        if g.layer != c.layer {
            mismatches.push(DrawCallMismatch {
                index: i,
                kind: MismatchKind::LayerMismatch,
                expected: g.layer.as_str().to_string(),
                actual: c.layer.as_str().to_string(),
            });
            continue;
        }
        if g.api != c.api {
            mismatches.push(DrawCallMismatch {
                index: i,
                kind: MismatchKind::ApiMismatch,
                expected: g.api.to_string(),
                actual: c.api.to_string(),
            });
            partial_credit += 0.25;
            continue;
        }

        let before = mismatches.len();
        compare_same_api_kinds(i, &g.kind, &c.kind, &mut mismatches);
        let added = mismatches.len() - before;
        // Same layer + API earns partial credit scaled by how few fields differed.
        let credit = if added == 0 {
            1.0
        } else {
            (0.75 / (added as f32 + 0.5)).max(0.25)
        };
        partial_credit += credit;
    }

    if golden.calls.len() > candidate.calls.len() {
        for i in min_len..golden.calls.len() {
            let g = &golden.calls[i];
            mismatches.push(DrawCallMismatch {
                index: i,
                kind: MismatchKind::MissingCall,
                expected: format!("{}::{}", g.layer.as_str(), g.api),
                actual: "<missing>".to_string(),
            });
        }
    } else if candidate.calls.len() > golden.calls.len() {
        for i in min_len..candidate.calls.len() {
            let c = &candidate.calls[i];
            mismatches.push(DrawCallMismatch {
                index: i,
                kind: MismatchKind::ExtraCall,
                expected: "<none>".to_string(),
                actual: format!("{}::{}", c.layer.as_str(), c.api),
            });
        }
    }

    let parity_score = if max_len == 0 {
        100.0
    } else if mismatches.is_empty() {
        100.0
    } else {
        ((partial_credit / (max_len as f32)) * 100.0).clamp(0.0, 99.99)
    };

    TraceDiffReport {
        edition: golden.edition,
        state: golden.state,
        golden_calls: golden.calls.len(),
        candidate_calls: candidate.calls.len(),
        exact_matches,
        mismatches,
        parity_score,
    }
}

fn push_if_ne<T: PartialEq + core::fmt::Debug>(
    out: &mut Vec<DrawCallMismatch>,
    index: usize,
    kind: MismatchKind,
    label: &str,
    a: &T,
    b: &T,
) {
    if a != b {
        out.push(DrawCallMismatch {
            index,
            kind,
            expected: format!("{}={:?}", label, a),
            actual: format!("{}={:?}", label, b),
        });
    }
}

fn compare_same_api_kinds(
    i: usize,
    g: &DrawCallKind,
    c: &DrawCallKind,
    out: &mut Vec<DrawCallMismatch>,
) {
    match (g, c) {
        (
            DrawCallKind::GdiFillRect { rect: r1, color_argb: c1 },
            DrawCallKind::GdiFillRect { rect: r2, color_argb: c2 },
        ) => {
            push_if_ne(out, i, MismatchKind::RectMismatch, "rect", r1, r2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "color_argb", c1, c2);
        }
        (
            DrawCallKind::GdiGradientFill { rect: r1, start_argb: s1, end_argb: e1, vertical: v1 },
            DrawCallKind::GdiGradientFill { rect: r2, start_argb: s2, end_argb: e2, vertical: v2 },
        ) => {
            push_if_ne(out, i, MismatchKind::RectMismatch, "rect", r1, r2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "start_argb", s1, s2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "end_argb", e1, e2);
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "vertical", v1, v2);
        }
        (
            DrawCallKind::GdiCreateFontIndirectW { face: f1, height_px: h1, weight: w1, quality: q1, color_argb: c1 },
            DrawCallKind::GdiCreateFontIndirectW { face: f2, height_px: h2, weight: w2, quality: q2, color_argb: c2 },
        ) => {
            push_if_ne(out, i, MismatchKind::FontMismatch, "face", f1, f2);
            push_if_ne(out, i, MismatchKind::FontMismatch, "height_px", h1, h2);
            push_if_ne(out, i, MismatchKind::FontMismatch, "weight", w1, w2);
            push_if_ne(out, i, MismatchKind::FontMismatch, "quality", q1, q2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "color_argb", c1, c2);
        }
        (
            DrawCallKind::GdiDrawTextW { rect: r1, text: t1, format: f1, color_argb: c1 },
            DrawCallKind::GdiDrawTextW { rect: r2, text: t2, format: f2, color_argb: c2 },
        ) => {
            push_if_ne(out, i, MismatchKind::RectMismatch, "rect", r1, r2);
            push_if_ne(out, i, MismatchKind::TextMismatch, "text", t1, t2);
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "format", f1, f2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "color_argb", c1, c2);
        }
        (
            DrawCallKind::UserDrawIconEx { x: x1, y: y1, cx: cx1, cy: cy1, icon_id: id1 },
            DrawCallKind::UserDrawIconEx { x: x2, y: y2, cx: cx2, cy: cy2, icon_id: id2 },
        ) => {
            if (x1, y1, cx1, cy1) != (x2, y2, cx2, cy2) {
                out.push(DrawCallMismatch {
                    index: i,
                    kind: MismatchKind::IconPositionMismatch,
                    expected: format!("({},{},{},{})", x1, y1, cx1, cy1),
                    actual: format!("({},{},{},{})", x2, y2, cx2, cy2),
                });
            }
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "icon_id", id1, id2);
        }
        (
            DrawCallKind::UxDrawThemeBackground { class_name: cn1, part_id: p1, state_id: s1, rect: r1, clip: cl1 },
            DrawCallKind::UxDrawThemeBackground { class_name: cn2, part_id: p2, state_id: s2, rect: r2, clip: cl2 },
        ) => {
            if (cn1, p1, s1) != (cn2, p2, s2) {
                out.push(DrawCallMismatch {
                    index: i,
                    kind: MismatchKind::ThemePartStateMismatch,
                    expected: format!("{}[part={},state={}]", cn1, p1, s1),
                    actual: format!("{}[part={},state={}]", cn2, p2, s2),
                });
            }
            push_if_ne(out, i, MismatchKind::RectMismatch, "rect", r1, r2);
            push_if_ne(out, i, MismatchKind::RectMismatch, "clip", cl1, cl2);
        }
        (
            DrawCallKind::UxDrawThemeTextEx {
                class_name: cn1, part_id: p1, state_id: s1, text: t1, flags: fl1, rect: r1,
                glow_size: g1, font_face: ff1, font_pt: fp1, color_argb: c1,
            },
            DrawCallKind::UxDrawThemeTextEx {
                class_name: cn2, part_id: p2, state_id: s2, text: t2, flags: fl2, rect: r2,
                glow_size: g2, font_face: ff2, font_pt: fp2, color_argb: c2,
            },
        ) => {
            if (cn1, p1, s1) != (cn2, p2, s2) {
                out.push(DrawCallMismatch {
                    index: i,
                    kind: MismatchKind::ThemePartStateMismatch,
                    expected: format!("{}[part={},state={}]", cn1, p1, s1),
                    actual: format!("{}[part={},state={}]", cn2, p2, s2),
                });
            }
            push_if_ne(out, i, MismatchKind::TextMismatch, "text", t1, t2);
            push_if_ne(out, i, MismatchKind::RectMismatch, "rect", r1, r2);
            push_if_ne(out, i, MismatchKind::FontMismatch, "font_face", ff1, ff2);
            push_if_ne(out, i, MismatchKind::FontMismatch, "font_pt", fp1, fp2);
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "glow_size", g1, g2);
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "flags", fl1, fl2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "color_argb", c1, c2);
        }
        (
            DrawCallKind::DwmCompositeGlass {
                rect: r1, colorization_argb: c1, afterglow_argb: a1, blur_balance: b1, reflection_offset: ro1,
            },
            DrawCallKind::DwmCompositeGlass {
                rect: r2, colorization_argb: c2, afterglow_argb: a2, blur_balance: b2, reflection_offset: ro2,
            },
        ) => {
            push_if_ne(out, i, MismatchKind::RectMismatch, "rect", r1, r2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "colorization_argb", c1, c2);
            push_if_ne(out, i, MismatchKind::ColorMismatch, "afterglow_argb", a1, a2);
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "blur_balance", b1, b2);
            push_if_ne(out, i, MismatchKind::ParameterMismatch, "reflection_offset", ro1, ro2);
        }
        _ => {
            out.push(DrawCallMismatch {
                index: i,
                kind: MismatchKind::ParameterMismatch,
                expected: format!("{:?}", g),
                actual: format!("{:?}", c),
            });
        }
    }
}

// ===========================================================================
// Deterministic JSON Serialization (pure core + alloc)
// ===========================================================================

fn push_json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn push_rect_json(out: &mut String, r: Rect) {
    let _ = write!(out, "[{},{},{},{}]", r.left, r.top, r.right, r.bottom);
}

fn push_hex32(out: &mut String, v: u32) {
    let _ = write!(out, "\"0x{:08X}\"", v);
}

fn push_str_slice_json(out: &mut String, items: &[String]) {
    out.push('[');
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_json_str(out, item);
    }
    out.push(']');
}

fn write_trace_json(out: &mut String, trace: &DrawTrace) {
    let lc = trace.layer_counts();
    let _ = write!(
        out,
        "{{\"edition\":\"{}\",\"state\":\"{}\",\"viewport\":[{},{}],\"call_count\":{},\"layers\":{{\"Gdi32\":{},\"User32\":{},\"UxTheme\":{},\"DwmApi\":{},\"ComCtl32\":{}}},\"calls\":[",
        trace.edition.slug(),
        trace.state.slug(),
        trace.viewport_w,
        trace.viewport_h,
        trace.calls.len(),
        lc.gdi32,
        lc.user32,
        lc.uxtheme,
        lc.dwmapi,
        lc.comctl32
    );
    for (i, call) in trace.calls.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_call_json(out, call);
    }
    out.push_str("]}");
}

fn write_call_json(out: &mut String, call: &CapturedDrawCall) {
    let _ = write!(
        out,
        "{{\"seq\":{},\"layer\":\"{}\",\"api\":\"{}\",\"args\":{{",
        call.seq,
        call.layer.as_str(),
        call.api
    );
    match &call.kind {
        DrawCallKind::GdiFillRect { rect, color_argb } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"color\":");
            push_hex32(out, *color_argb);
        }
        DrawCallKind::GdiPatBlt { rect, rop, color_argb } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"rop\":");
            push_hex32(out, *rop);
            out.push_str(",\"color\":");
            push_hex32(out, *color_argb);
        }
        DrawCallKind::GdiGradientFill { rect, start_argb, end_argb, vertical } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"start\":");
            push_hex32(out, *start_argb);
            out.push_str(",\"end\":");
            push_hex32(out, *end_argb);
            let _ = write!(out, ",\"vertical\":{}", vertical);
        }
        DrawCallKind::GdiBitBlt { dst, src_x, src_y, rop, surface_tag } => {
            out.push_str("\"dst\":");
            push_rect_json(out, *dst);
            let _ = write!(out, ",\"src_x\":{},\"src_y\":{},\"rop\":", src_x, src_y);
            push_hex32(out, *rop);
            out.push_str(",\"surface\":");
            push_json_str(out, surface_tag);
        }
        DrawCallKind::GdiStretchBlt { dst, src, rop, surface_tag } => {
            out.push_str("\"dst\":");
            push_rect_json(out, *dst);
            out.push_str(",\"src\":");
            push_rect_json(out, *src);
            out.push_str(",\"rop\":");
            push_hex32(out, *rop);
            out.push_str(",\"surface\":");
            push_json_str(out, surface_tag);
        }
        DrawCallKind::GdiAlphaBlend { dst, src, alpha, surface_tag } => {
            out.push_str("\"dst\":");
            push_rect_json(out, *dst);
            out.push_str(",\"src\":");
            push_rect_json(out, *src);
            let _ = write!(out, ",\"alpha\":{},\"surface\":", alpha);
            push_json_str(out, surface_tag);
        }
        DrawCallKind::GdiExtTextOutW { x, y, clip, text, color_argb, bk_argb, options } => {
            let _ = write!(out, "\"x\":{},\"y\":{},\"clip\":", x, y);
            push_rect_json(out, *clip);
            out.push_str(",\"text\":");
            push_json_str(out, text);
            out.push_str(",\"color\":");
            push_hex32(out, *color_argb);
            out.push_str(",\"bk\":");
            match bk_argb {
                Some(bk) => push_hex32(out, *bk),
                None => out.push_str("null"),
            }
            let _ = write!(out, ",\"options\":{}", options);
        }
        DrawCallKind::GdiDrawTextW { rect, text, format, color_argb } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"text\":");
            push_json_str(out, text);
            let _ = write!(out, ",\"format\":{},\"color\":", format);
            push_hex32(out, *color_argb);
        }
        DrawCallKind::GdiCreateFontIndirectW { face, height_px, weight, quality, color_argb } => {
            out.push_str("\"face\":");
            push_json_str(out, face);
            let _ = write!(
                out,
                ",\"height_px\":{},\"weight\":{},\"quality\":\"{}\",\"color\":",
                height_px,
                weight,
                quality.as_str()
            );
            push_hex32(out, *color_argb);
        }
        DrawCallKind::GdiSelectObject { object_kind, handle_tag } => {
            out.push_str("\"object_kind\":");
            push_json_str(out, object_kind);
            out.push_str(",\"handle\":");
            push_json_str(out, handle_tag);
        }
        DrawCallKind::GdiRoundRect { rect, rx, ry, fill_argb, stroke_argb } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            let _ = write!(out, ",\"rx\":{},\"ry\":{},\"fill\":", rx, ry);
            push_hex32(out, *fill_argb);
            out.push_str(",\"stroke\":");
            push_hex32(out, *stroke_argb);
        }
        DrawCallKind::GdiLine { x1, y1, x2, y2, color_argb, width } => {
            let _ = write!(
                out,
                "\"x1\":{},\"y1\":{},\"x2\":{},\"y2\":{},\"width\":{},\"color\":",
                x1, y1, x2, y2, width
            );
            push_hex32(out, *color_argb);
        }
        DrawCallKind::UserDrawEdge { rect, edge, flags } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            let _ = write!(out, ",\"edge\":{},\"flags\":{}", edge, flags);
        }
        DrawCallKind::UserDrawFrameControl { rect, kind, state } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            let _ = write!(out, ",\"kind\":{},\"state\":{}", kind, state);
        }
        DrawCallKind::UserDrawCaption { rect, title, flags, active } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"title\":");
            push_json_str(out, title);
            let _ = write!(out, ",\"flags\":{},\"active\":{}", flags, active);
        }
        DrawCallKind::UserDrawIconEx { x, y, cx, cy, icon_id } => {
            let _ = write!(out, "\"x\":{},\"y\":{},\"cx\":{},\"cy\":{},\"icon_id\":", x, y, cx, cy);
            push_json_str(out, icon_id);
        }
        DrawCallKind::UserDrawMenuBar { rect, items, hot_index } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"items\":");
            push_str_slice_json(out, items);
            out.push_str(",\"hot_index\":");
            match hot_index {
                Some(idx) => {
                    let _ = write!(out, "{}", idx);
                }
                None => out.push_str("null"),
            }
        }
        DrawCallKind::UserTrackPopupMenuEx { rect, items, selected_index } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"items\":");
            push_str_slice_json(out, items);
            out.push_str(",\"selected_index\":");
            match selected_index {
                Some(idx) => {
                    let _ = write!(out, "{}", idx);
                }
                None => out.push_str("null"),
            }
        }
        DrawCallKind::UxOpenThemeData { class_name } => {
            out.push_str("\"class\":");
            push_json_str(out, class_name);
        }
        DrawCallKind::UxDrawThemeBackground { class_name, part_id, state_id, rect, clip } => {
            out.push_str("\"class\":");
            push_json_str(out, class_name);
            let _ = write!(out, ",\"part_id\":{},\"state_id\":{},\"rect\":", part_id, state_id);
            push_rect_json(out, *rect);
            out.push_str(",\"clip\":");
            match clip {
                Some(c) => push_rect_json(out, *c),
                None => out.push_str("null"),
            }
        }
        DrawCallKind::UxDrawThemeTextEx {
            class_name, part_id, state_id, text, flags, rect, glow_size, font_face, font_pt, color_argb,
        } => {
            out.push_str("\"class\":");
            push_json_str(out, class_name);
            let _ = write!(out, ",\"part_id\":{},\"state_id\":{},\"text\":", part_id, state_id);
            push_json_str(out, text);
            let _ = write!(out, ",\"flags\":{},\"rect\":", flags);
            push_rect_json(out, *rect);
            let _ = write!(out, ",\"glow_size\":{},\"font_face\":", glow_size);
            push_json_str(out, font_face);
            let _ = write!(out, ",\"font_pt\":{},\"color\":", font_pt);
            push_hex32(out, *color_argb);
        }
        DrawCallKind::DwmExtendFrameIntoClientArea { margins } => {
            let _ = write!(
                out,
                "\"margins\":[{},{},{},{}]",
                margins.left, margins.right, margins.top, margins.bottom
            );
        }
        DrawCallKind::DwmEnableBlurBehindWindow { blur_rect, radius } => {
            out.push_str("\"blur_rect\":");
            push_rect_json(out, *blur_rect);
            let _ = write!(out, ",\"radius\":{}", radius);
        }
        DrawCallKind::DwmSetWindowAttribute { corner_pref, accent_argb, dark_mode, mica } => {
            let _ = write!(out, "\"corner_pref\":\"{}\",\"accent\":", corner_pref.as_str());
            push_hex32(out, *accent_argb);
            let _ = write!(out, ",\"dark_mode\":{},\"mica\":{}", dark_mode, mica);
        }
        DrawCallKind::DwmCompositeGlass {
            rect, colorization_argb, afterglow_argb, blur_balance, reflection_offset,
        } => {
            out.push_str("\"rect\":");
            push_rect_json(out, *rect);
            out.push_str(",\"colorization\":");
            push_hex32(out, *colorization_argb);
            out.push_str(",\"afterglow\":");
            push_hex32(out, *afterglow_argb);
            let _ = write!(
                out,
                ",\"blur_balance\":{},\"reflection_offset\":{}",
                blur_balance, reflection_offset
            );
        }
        DrawCallKind::ComCtlTreeViewDrawItem {
            label, depth, has_children, expanded, glyph_kind, selected, rect,
        } => {
            out.push_str("\"label\":");
            push_json_str(out, label);
            let _ = write!(
                out,
                ",\"depth\":{},\"has_children\":{},\"expanded\":{},\"glyph\":\"{}\",\"selected\":{},\"rect\":",
                depth,
                has_children,
                expanded,
                glyph_kind.as_str(),
                selected
            );
            push_rect_json(out, *rect);
        }
        DrawCallKind::ComCtlListViewDrawItem { label, subitems, view_mode, selected, rect } => {
            out.push_str("\"label\":");
            push_json_str(out, label);
            out.push_str(",\"subitems\":");
            push_str_slice_json(out, subitems);
            let _ = write!(
                out,
                ",\"view_mode\":\"{}\",\"selected\":{},\"rect\":",
                view_mode.as_str(),
                selected
            );
            push_rect_json(out, *rect);
        }
        DrawCallKind::ComCtlToolbarDrawButton { label, icon_id, hot, pressed, dropdown, rect } => {
            out.push_str("\"label\":");
            push_json_str(out, label);
            out.push_str(",\"icon_id\":");
            push_json_str(out, icon_id);
            let _ = write!(
                out,
                ",\"hot\":{},\"pressed\":{},\"dropdown\":{},\"rect\":",
                hot, pressed, dropdown
            );
            push_rect_json(out, *rect);
        }
        DrawCallKind::ComCtlStatusBarDrawPart { text, part_index, rect } => {
            out.push_str("\"text\":");
            push_json_str(out, text);
            let _ = write!(out, ",\"part_index\":{},\"rect\":", part_index);
            push_rect_json(out, *rect);
        }
    }
    out.push_str("}}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exercises_all_12_editions_and_22_states_totaling_264_traces() {
        let ex = UiStateExerciser::new();
        let bundles = ex.exercise_all();
        assert_eq!(bundles.len(), 12);

        let manifest = GoldenManifest::from_bundles(&bundles);
        assert_eq!(manifest.total_scenes, 264);
        assert!(manifest.total_calls > 4000);
        assert!(manifest.total_layer_counts.gdi32 > 0);
        assert!(manifest.total_layer_counts.user32 > 0);
        assert!(manifest.total_layer_counts.uxtheme > 0);
        assert!(manifest.total_layer_counts.dwmapi > 0);
        assert!(manifest.total_layer_counts.comctl32 > 0);

        for b in &bundles {
            assert_eq!(b.traces.len(), 22);
            for t in &b.traces {
                assert!(!t.calls.is_empty(), "empty trace for {:?}/{:?}", t.edition, t.state);
            }
        }
    }

    #[test]
    fn edition_layer_invariants_match_authentic_windows_stacks() {
        let ex = UiStateExerciser::new();

        // Classic editions must never emit UxTheme or DwmApi calls.
        for classic in [
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2k,
        ] {
            let lc = ex.exercise_edition(classic).layer_counts();
            assert_eq!(lc.uxtheme, 0, "{:?} must not use UxTheme", classic);
            assert_eq!(lc.dwmapi, 0, "{:?} must not use DwmApi", classic);
            assert!(lc.user32 > 0 && lc.gdi32 > 0);
        }

        // Windows XP uses UxTheme Luna but no DWM.
        let xp_lc = ex.exercise_edition(WindowsEdition::WinXp).layer_counts();
        assert!(xp_lc.uxtheme > 0);
        assert_eq!(xp_lc.dwmapi, 0);

        // Windows 7 uses UxTheme + DWM Aero Glass with DTT_GLOWSIZE=12.
        let win7_chrome = ex.exercise(WindowsEdition::Win7, UiState::WindowChromeActive);
        assert!(win7_chrome.calls.iter().any(|c| matches!(
            c.kind,
            DrawCallKind::DwmCompositeGlass { colorization_argb: 0x6B74_B8FC, blur_balance: 49, .. }
        )));
        assert!(win7_chrome.calls.iter().any(|c| matches!(
            c.kind,
            DrawCallKind::UxDrawThemeTextEx { glow_size: 12, .. }
        )));

        // Windows 11 uses DWMWCP_ROUND + Mica.
        let win11_chrome = ex.exercise(WindowsEdition::Win11, UiState::WindowChromeActive);
        assert!(win11_chrome.calls.iter().any(|c| matches!(
            c.kind,
            DrawCallKind::DwmSetWindowAttribute { corner_pref: CornerPreference::Round, mica: true, .. }
        )));
    }

    #[test]
    fn search_typing_states_emit_live_query_and_filtered_results() {
        let ex = UiStateExerciser::new();
        let note_trace = ex.exercise(WindowsEdition::Win7, UiState::StartMenuSearchTypingNote);
        let note_json = note_trace.to_json();
        assert!(note_json.contains("\"text\":\"note\""));
        assert!(note_json.contains("\"text\":\"Notepad\""));

        let cmd_trace = ex.exercise(WindowsEdition::Win10, UiState::StartMenuSearchTypingCmd);
        let cmd_json = cmd_trace.to_json();
        assert!(cmd_json.contains("\"text\":\"cmd\""));
        assert!(cmd_json.contains("\"text\":\"Command Prompt\""));
    }

    #[test]
    fn structural_diff_engine_detects_mismatches_and_scores_parity() {
        let ex = UiStateExerciser::new();
        let golden = ex.exercise(WindowsEdition::Win7, UiState::WindowChromeActive);

        // Identical trace scores 100.0%.
        let exact = diff_draw_traces(&golden, &golden);
        assert_eq!(exact.parity_score, 100.0);
        assert!(exact.mismatches.is_empty());

        // Mutate part_id, icon position, font face, and drop the final call.
        let mut candidate = golden.clone();
        for call in &mut candidate.calls {
            match &mut call.kind {
                DrawCallKind::UxDrawThemeBackground { state_id, .. } => {
                    *state_id = 99;
                }
                DrawCallKind::UserDrawIconEx { x, .. } => {
                    *x += 5;
                }
                DrawCallKind::GdiCreateFontIndirectW { face, .. } => {
                    *face = "Arial".to_string();
                }
                _ => {}
            }
        }
        candidate.calls.pop();

        let report = diff_draw_traces(&golden, &candidate);
        assert!(report.parity_score < 100.0 && report.parity_score > 0.0);
        assert!(report.mismatches.iter().any(|m| m.kind == MismatchKind::ThemePartStateMismatch));
        assert!(report.mismatches.iter().any(|m| m.kind == MismatchKind::IconPositionMismatch));
        assert!(report.mismatches.iter().any(|m| m.kind == MismatchKind::FontMismatch));
        assert!(report.mismatches.iter().any(|m| m.kind == MismatchKind::MissingCall));
    }

    #[test]
    fn json_serialization_is_deterministic_and_clean() {
        let ex = UiStateExerciser::new();
        let b1 = ex.exercise_edition(WindowsEdition::Win7).to_json();
        let b2 = ex.exercise_edition(WindowsEdition::Win7).to_json();
        assert_eq!(b1, b2);
        assert!(b1.starts_with("{\"schema\":\"vibeos.golden_draw_bundle.v1\""));
        assert!(!b1.contains('\u{2014}'));
    }
}
