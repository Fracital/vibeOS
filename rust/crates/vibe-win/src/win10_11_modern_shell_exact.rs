#![forbid(unsafe_code)]

//! IDA-grounded Windows 10 and Windows 11 Modern Shell
//! (Taskbar, Start Menu, Search, Action Center / Quick Settings, and Icon Grids).
//!
//! Every layout metric and color/animation constant is grounded directly in
//! `tooling/golden-draws/ida-ground-truth.json` (IDA Pro extraction from
//! `win10/pe/explorer.exe` and `win11/pe/explorer.exe`):
//!
//! - **Windows 10 (`explorer.exe`, x86, imagebase `0x400000`)**:
//!   - `TrayUI::GetMinSize` (`0x4812d0`): `40px` normal taskbar height, `30px` small,
//!     `62px` vertical minimum width, scaled via `MulDiv(val, dpi, 96)`.
//!   - `CTrayButton::v_GetMinimumFitSize` (`0x47ef50`) & `CPearl::GetMinimumFitSize` (`0x481686`):
//!     `48x40px` button minimum fit (`56x40px` tablet, `36x30px` small).
//!   - `IconUtils::GetIconSize` (`0x475ce0`): `24px` immersive icon background (`16px` small).
//!   - `CTaskBtnGroup::_ComputeRenderPropsBar` (`0x478640`): `2px` underline (`4px` high contrast),
//!     `4px` horizontal inset on each side when inactive, `0..1000` animation scale.
//!   - `CTraySearchControl::_IsTraySearchWide` (`0x48187e`) & `_GetDefaultSize` (`0x14017a4e4`):
//!     `344px` wide (`monitorWidth >= 1196`) vs `320px` narrow (`< 1196`), `"Type here to search"`.
//!   - `ClockButton::ClockButtonImage::DrawTextW` (`0x54c954`): `DTT_COMPOSITED = 0x2000`,
//!     2-line centered clock, `40x40` Action Center button, `5px` Show Desktop sliver.
//!   - 3-column Fluent Start Menu: `48px` left rail (Hamburger, Darcy Reed circular avatar,
//!     Documents, Pictures, Settings, Power), `256px` alphabetical All Apps list, right
//!     Live Tiles grid (`Edge`, `File Explorer`, `Settings`, `Calculator`, `Paint`, `Notepad`,
//!     `Task Manager`, `Command Prompt`, `PowerShell`) + live search results mode.
//!
//! - **Windows 11 (`explorer.exe`, x64, imagebase `0x140000000` & `Taskbar.View.dll`)**:
//!   - `ImmersiveContextMenuOwnerDrawHelper::EnumMenusLambda` (`0x140068814`):
//!     `DWMWA_WINDOW_CORNER_PREFERENCE = 33`, `DWMWCP_ROUND = 2` (`8px` radius),
//!     `DWMWCP_ROUNDSMALL = 3` (`4px` radius), `TMT_BORDERCOLORHINT = 3821`.
//!   - `TrayUI::GetTaskbarController` (`0x14005c520`): `48px` centered taskbar
//!     (`#F3F3F3` Light Mica / `#202020` Dark Acrylic), centered `40x40` rounded (`4px`)
//!     icon slots, `6x3px` muted inactive pill vs `16x3px` `#0067C0` active pill,
//!     unified `Network + Volume` Quick Settings pill + 2-line clock + notification bell.
//!   - Centered floating `640x700` (`radius=8px`, `DWMWCP_ROUND`) Mica Start Menu floating
//!     `12px` above the `48px` taskbar: top rounded search pill
//!     (`"Search for apps, settings, and documents"`), `Pinned` 6-column icon grid
//!     (`All apps >` toggle), `Recommended` 2-column recent files/apps grid, bottom footer
//!     bar with Darcy Reed circular avatar + Power button.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

// ============================================================================
// IDA-Grounded Windows 10 Constants (`win10/pe/explorer.exe`, base 0x400000)
// ============================================================================

/// Standard Windows 96 DPI base (`TrayUI::GetMinSize` `0x4812d0`).
pub const WIN10_BASE_DPI: i32 = 96;
/// Normal horizontal taskbar height at 96 DPI (`TrayUI::GetMinSize` `0x4812d0`).
pub const WIN10_TASKBAR_HEIGHT_NORMAL: i32 = 40;
/// Small-icons horizontal taskbar height at 96 DPI (`TrayUI::GetMinSize` `0x4812d0`).
pub const WIN10_TASKBAR_HEIGHT_SMALL: i32 = 30;
/// Vertical taskbar minimum width at 96 DPI (`TrayUI::GetMinSize` `0x4812d0`).
pub const WIN10_TASKBAR_VERTICAL_MIN_WIDTH: i32 = 62;

/// Normal tray/Start button width at 96 DPI (`CTrayButton::v_GetMinimumFitSize` `0x47ef50`,
/// `CPearl::GetMinimumFitSize` `0x481686`).
pub const WIN10_TRAY_BTN_WIDTH_NORMAL: i32 = 48;
/// Tablet-mode tray/Start button width at 96 DPI (`0x47ef50`).
pub const WIN10_TRAY_BTN_WIDTH_TABLET: i32 = 56;
/// Normal tray/Start button height at 96 DPI (`0x47ef50`).
pub const WIN10_TRAY_BTN_HEIGHT_NORMAL: i32 = 40;
/// Small-icons tray/Start button width at 96 DPI (`0x47ef50`).
pub const WIN10_TRAY_BTN_WIDTH_SMALL: i32 = 36;
/// Small-icons tray/Start button height at 96 DPI (`0x47ef50`).
pub const WIN10_TRAY_BTN_HEIGHT_SMALL: i32 = 30;

/// Desktop tray button padding at 96 DPI (`TrayButtonHelpers::GetTrayButtonPadding` `0x4cd68d`).
pub const WIN10_TRAY_BTN_PADDING_DESKTOP: i32 = 0;
/// Tablet tray button padding at 96 DPI (`TrayButtonHelpers::GetTrayButtonPadding` `0x4cd68d`).
pub const WIN10_TRAY_BTN_PADDING_TABLET: i32 = 16;

/// Default taskbar icon size (`IconUtils::GetIconSize` `0x475ce0`, ImmersiveIconBackgroundSize).
pub const WIN10_ICON_SIZE: i32 = 24;
/// Small taskbar icon size (`IconUtils::GetIconSize` `0x475ce0`, ImmersiveIconBackgroundSizeSmall).
pub const WIN10_ICON_SIZE_SMALL: i32 = 16;
/// Inner glyph icon size (`IconUtils::GetIconSize` `0x475ce0`, ImmersiveIconSize).
pub const WIN10_INNER_ICON_SIZE: i32 = 16;
/// Small inner glyph icon size (`IconUtils::GetIconSize` `0x475ce0`, ImmersiveIconSizeSmall).
pub const WIN10_INNER_ICON_SIZE_SMALL: i32 = 12;

/// Normal taskbar button underline thickness (`CTaskBtnGroup::_ComputeRenderPropsBar` `0x478640`).
pub const WIN10_UNDERLINE_THICKNESS: i32 = 2;
/// High-contrast taskbar button underline thickness (`0x478640`).
pub const WIN10_UNDERLINE_THICKNESS_HC: i32 = 4;
/// Normal vertical animation max thickness (`0x478640`).
pub const WIN10_UNDERLINE_ANIM_MAX: i32 = 4;
/// High-contrast vertical animation max thickness (`0x478640`).
pub const WIN10_UNDERLINE_ANIM_MAX_HC: i32 = 7;
/// Inactive running button horizontal inset on each side (`0x478640`).
pub const WIN10_INACTIVE_UNDERLINE_INSET: i32 = 4;
/// Animation progress denominator (`0x478640`, `0x468608`, `0x467fe7`).
pub const WIN10_ANIMATION_SCALE: i32 = 1000;

/// Progress bar ARGB colors (`CTaskBtnGroup::_DrawBar` `0x470930` / `0x140094e7a`).
pub const WIN10_PROGRESS_NORMAL_ARGB: u32 = 0xFF39_E64D;
pub const WIN10_PROGRESS_PAUSED_ARGB: u32 = 0xFF00_F0FF;
pub const WIN10_PROGRESS_ERROR_ARGB: u32 = 0xFF00_00FF;

/// Monitor width threshold for wide search box (`CTraySearchControl::_IsTraySearchWide` `0x48187e`).
pub const WIN10_SEARCH_WIDE_THRESHOLD_PX: i32 = 1196;
/// Wide taskbar search box width at 96 DPI (`CTraySearchControl::_GetDefaultSize` `0x14017a4e4`).
pub const WIN10_SEARCH_BOX_WIDTH_WIDE: i32 = 344;
/// Narrow taskbar search box width at 96 DPI (`CTraySearchControl::_GetDefaultSize` `0x14017a4e4`).
pub const WIN10_SEARCH_BOX_WIDTH_NARROW: i32 = 320;
/// Taskbar search box height at 96 DPI (`CTraySearchControl::_GetDefaultSize` `0x14017a4e4`).
pub const WIN10_SEARCH_BOX_HEIGHT: i32 = 40;
/// Search glyph font height at 96 DPI (`CTraySearchControl::_LoadGlyphFont` `0x46a360`).
pub const WIN10_SEARCH_GLYPH_FONT_HEIGHT_96DPI: i32 = -16;
/// Authentic Windows 10 taskbar search box placeholder string.
pub const WIN10_SEARCH_PLACEHOLDER: &str = "Type here to search";

/// ClockButton `DrawThemeTextEx` `DTT_COMPOSITED` flag (`0x54c954`).
pub const WIN10_CLOCK_DTT_COMPOSITED: u32 = 0x2000;
/// ClockButton uxtheme part id (`0x54c954`).
pub const WIN10_CLOCK_THEME_PART_ID: i32 = 5;
/// Standard 2-line Windows 10 taskbar clock width at 96 DPI.
pub const WIN10_CLOCK_WIDTH: i32 = 76;
/// Action Center button width at 96 DPI.
pub const WIN10_ACTION_CENTER_WIDTH: i32 = 40;
/// Action Center button height at 96 DPI.
pub const WIN10_ACTION_CENTER_HEIGHT: i32 = 40;
/// Show Desktop far-right sliver width at 96 DPI (`CShowDesktopButton::_Paint` `0x467fe7`).
pub const WIN10_SHOW_DESKTOP_SLIVER_WIDTH: i32 = 5;
/// Show Desktop pressed alpha (`CShowDesktopButton::_Paint` `0x467fe7`).
pub const WIN10_SHOW_DESKTOP_PRESSED_ALPHA: u8 = 0x80;

/// Windows 10 3-column Fluent Start Menu metrics.
pub const WIN10_START_LEFT_RAIL_WIDTH: i32 = 48;
pub const WIN10_START_LEFT_RAIL_EXPANDED_WIDTH: i32 = 220;
pub const WIN10_START_ALL_APPS_WIDTH: i32 = 256;
pub const WIN10_START_TILES_COL_WIDTH: i32 = 332;
pub const WIN10_START_TOTAL_WIDTH: i32 =
    WIN10_START_LEFT_RAIL_WIDTH + WIN10_START_ALL_APPS_WIDTH + WIN10_START_TILES_COL_WIDTH;
pub const WIN10_START_HEIGHT: i32 = 580;
pub const WIN10_START_TILE_MEDIUM_SIZE: i32 = 100;
pub const WIN10_START_TILE_GAP: i32 = 4;
pub const WIN10_START_AVATAR_DIAMETER: i32 = 28;
/// Default user display name across Windows 10 and Windows 11 Start Menus.
pub const MODERN_SHELL_USER_NAME: &str = "Darcy Reed";

/// Windows 10 Dark/Light Taskbar & Start Menu colors (0xAARRGGBB).
pub const WIN10_DARK_TASKBAR_BG: u32 = 0xF210_1010;
pub const WIN10_LIGHT_TASKBAR_BG: u32 = 0xF2EE_EEEE;
pub const WIN10_DARK_START_BG: u32 = 0xF51F_1F1F;
pub const WIN10_LIGHT_START_BG: u32 = 0xF5F2_F2F2;
pub const WIN10_DARK_SEARCH_BG: u32 = 0xFFFF_FFFF;
pub const WIN10_DARK_SEARCH_TEXT: u32 = 0xFF33_3333;
pub const WIN10_DEFAULT_ACCENT: u32 = 0xFF00_78D7;

// ============================================================================
// IDA-Grounded Windows 11 Constants (`win11/pe/explorer.exe` & `Taskbar.View.dll`)
// ============================================================================

/// DWM corner preference attribute (`ImmersiveContextMenuOwnerDrawHelper::EnumMenusLambda` `0x140068814`).
pub const WIN11_DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
/// `DWMWCP_ROUND = 2` (8px corner radius for Start Menu / Quick Settings / windows, `0x140068814`).
pub const WIN11_DWMWCP_ROUND: u32 = 2;
/// `DWMWCP_ROUNDSMALL = 3` (4px corner radius for menus and taskbar icon hover plates, `0x140068814`).
pub const WIN11_DWMWCP_ROUNDSMALL: u32 = 3;
/// `DWMWCP_ROUND` radius in pixels at 96 DPI.
pub const WIN11_CORNER_RADIUS_ROUND: i32 = 8;
/// `DWMWCP_ROUNDSMALL` radius in pixels at 96 DPI.
pub const WIN11_CORNER_RADIUS_ROUNDSMALL: i32 = 4;
/// Theme border color hint property id (`0x140068814`).
pub const WIN11_TMT_BORDERCOLORHINT: i32 = 3821;

/// Windows 11 centered XAML taskbar height at 96 DPI (`TrayUI::GetTaskbarController` `0x14005c520`).
pub const WIN11_TASKBAR_HEIGHT: i32 = 48;
/// Windows 11 Light Mica taskbar fill (`#F3F3F3`).
pub const WIN11_TASKBAR_LIGHT_MICA_BG: u32 = 0xF2F3_F3F3;
/// Windows 11 Dark Acrylic taskbar fill (`#202020`).
pub const WIN11_TASKBAR_DARK_ACRYLIC_BG: u32 = 0xF220_2020;
/// Windows 11 Light taskbar top divider border.
pub const WIN11_TASKBAR_LIGHT_BORDER: u32 = 0xFFE5_E5E5;
/// Windows 11 Dark taskbar top divider border.
pub const WIN11_TASKBAR_DARK_BORDER: u32 = 0xFF33_3333;

/// Centered taskbar icon slot width and height (`40x40px`, `radius=4px`).
pub const WIN11_ICON_SLOT_SIZE: i32 = 40;
/// Taskbar icon slot corner radius (`4px`, `DWMWCP_ROUNDSMALL`).
pub const WIN11_ICON_SLOT_RADIUS: i32 = 4;
/// Horizontal spacing between adjacent centered taskbar icon slots.
pub const WIN11_ICON_SLOT_GAP: i32 = 4;
/// Taskbar icon glyph size inside the `40x40` slot.
pub const WIN11_ICON_SIZE: i32 = 24;

/// Running-inactive taskbar indicator pill width (`6x3px`).
pub const WIN11_PILL_INACTIVE_WIDTH: i32 = 6;
/// Active taskbar indicator pill width (`16x3px`).
pub const WIN11_PILL_ACTIVE_WIDTH: i32 = 16;
/// Taskbar indicator pill height (`3px`).
pub const WIN11_PILL_HEIGHT: i32 = 3;
/// Active taskbar indicator pill color (`#0067C0`).
pub const WIN11_PILL_ACTIVE_COLOR: u32 = 0xFF00_67C0;
/// Active taskbar indicator pill color on Dark Acrylic taskbar.
pub const WIN11_PILL_ACTIVE_COLOR_DARK: u32 = 0xFF60_CDFF;
/// Muted inactive indicator pill color (Light Mica).
pub const WIN11_PILL_INACTIVE_COLOR_LIGHT: u32 = 0xFF8A_8A8A;
/// Muted inactive indicator pill color (Dark Acrylic).
pub const WIN11_PILL_INACTIVE_COLOR_DARK: u32 = 0xFF9E_9E9E;

/// Unified bottom-right `Network + Volume` Quick Settings pill width at 96 DPI.
pub const WIN11_QUICK_SETTINGS_PILL_WIDTH: i32 = 76;
/// Bottom-right 2-line clock + notification bell pill width at 96 DPI.
pub const WIN11_CLOCK_BELL_PILL_WIDTH: i32 = 88;

/// Windows 11 HSB threshold constants (`CTaskBtnGroup::_DrawBar` `0x140094e7a`,
/// `ApplyColorHSBThreshold` `0x140195148`).
pub const WIN11_HSB_SAT_THRESHOLD_LIGHT: i32 = 255;
pub const WIN11_HSB_SAT_THRESHOLD_DARK: i32 = 179;
pub const WIN11_HSB_LUM_THRESHOLD_ACCENT: i32 = 89;
pub const WIN11_HSB_LUM_THRESHOLD_DEFAULT: i32 = 140;

/// Windows 11 floating centered Start Menu dimensions (`640x700`, `radius=8px`, `12px` float gap).
pub const WIN11_START_WIDTH: i32 = 640;
pub const WIN11_START_HEIGHT: i32 = 700;
pub const WIN11_START_CORNER_RADIUS: i32 = WIN11_CORNER_RADIUS_ROUND;
pub const WIN11_START_FLOAT_GAP: i32 = 12;
pub const WIN11_START_FOOTER_HEIGHT: i32 = 64;
pub const WIN11_START_PINNED_COLS: usize = 6;
pub const WIN11_START_RECOMMENDED_COLS: usize = 2;
pub const WIN11_START_SEARCH_PLACEHOLDER: &str = "Search for apps, settings, and documents";

/// Windows 11 Quick Settings flyout dimensions (`360x320`, `radius=8px`, `12px` float gap).
pub const WIN11_QUICK_SETTINGS_FLYOUT_WIDTH: i32 = 360;
pub const WIN11_QUICK_SETTINGS_FLYOUT_HEIGHT: i32 = 320;

// ============================================================================
// IDA Math Helpers (MulDiv, Cortana Alpha Blend, ApplyColorHSBThreshold)
// ============================================================================

/// Exact Win32 `MulDiv(number, numerator, denominator)` with half-away-from-zero rounding.
/// Mirrors `TrayUI::GetMinSize` (`0x4812d0`) and `CTrayButton::v_GetMinimumFitSize` (`0x47ef50`).
#[inline]
pub const fn mul_div(number: i32, numerator: i32, denominator: i32) -> i32 {
    if denominator == 0 {
        return -1;
    }
    let prod = (number as i64) * (numerator as i64);
    let den = denominator as i64;
    let abs_den = if den < 0 { -den } else { den };
    let sign = if (prod < 0) ^ (den < 0) { -1 } else { 1 };
    let abs_prod = if prod < 0 { -prod } else { prod };
    let rounded = (abs_prod + (abs_den / 2)) / abs_den;
    (sign * rounded) as i32
}

/// Scales a 96-DPI pixel metric to `dpi` using Win32 `MulDiv`.
#[inline]
pub const fn scale_by_dpi(px_96: i32, dpi: i32) -> i32 {
    if dpi <= 0 || dpi == WIN10_BASE_DPI {
        px_96
    } else {
        mul_div(px_96, dpi, WIN10_BASE_DPI)
    }
}

/// Exact `CortanaFeatureConfiguration::GetAlphaBlendedColor` (`0x46c0c5`):
/// `t = alpha_percent / 100.0; out = bg * (1 - t) + fg * t`.
pub fn cortana_alpha_blend_color(bg_argb: u32, fg_argb: u32, alpha_percent: u32) -> u32 {
    let pct = if alpha_percent > 100 { 100 } else { alpha_percent } as f32;
    let t = pct / 100.0;
    let inv = 1.0 - t;
    let blend_ch = |bg: u32, fg: u32| -> u32 {
        let v = (bg as f32) * inv + (fg as f32) * t;
        let clamped = if v < 0.0 {
            0.0
        } else if v > 255.0 {
            255.0
        } else {
            v
        };
        (clamped as u32) & 0xFF
    };
    let r = blend_ch((bg_argb >> 16) & 0xFF, (fg_argb >> 16) & 0xFF);
    let g = blend_ch((bg_argb >> 8) & 0xFF, (fg_argb >> 8) & 0xFF);
    let b = blend_ch(bg_argb & 0xFF, fg_argb & 0xFF);
    0xFF00_0000 | (r << 16) | (g << 8) | b
}

/// Exact `ApplyColorHSBThreshold` (`win11/pe/explorer.exe` `0x140195148`):
/// Converts ARGB to HSB (`0.0..=1.0`), applies `B' = max(brightness_min/255, B)` and
/// `S' = min(sat_max/255, S)`, and converts back to `0xAARRGGBB`.
pub fn apply_color_hsb_threshold(argb: u32, brightness_min_255: i32, sat_max_255: i32) -> u32 {
    let r = ((argb >> 16) & 0xFF) as f32 / 255.0;
    let g = ((argb >> 8) & 0xFF) as f32 / 255.0;
    let b = (argb & 0xFF) as f32 / 255.0;

    let max_c = if r >= g && r >= b {
        r
    } else if g >= b {
        g
    } else {
        b
    };
    let min_c = if r <= g && r <= b {
        r
    } else if g <= b {
        g
    } else {
        b
    };
    let delta = max_c - min_c;

    let mut hue = if delta <= 1e-6 {
        0.0
    } else if (max_c - r).abs() <= 1e-6 {
        60.0 * (((g - b) / delta) % 6.0)
    } else if (max_c - g).abs() <= 1e-6 {
        60.0 * (((b - r) / delta) + 2.0)
    } else {
        60.0 * (((r - g) / delta) + 4.0)
    };
    if hue < 0.0 {
        hue += 360.0;
    }

    let sat = if max_c <= 1e-6 { 0.0 } else { delta / max_c };
    let bright = max_c;

    let min_b = (brightness_min_255.clamp(0, 255) as f32) / 255.0;
    let max_s = (sat_max_255.clamp(0, 255) as f32) / 255.0;
    let new_b = if bright < min_b { min_b } else { bright };
    let new_s = if sat > max_s { max_s } else { sat };

    let c = new_b * new_s;
    let h_sector = hue / 60.0;
    let mod2 = h_sector - 2.0 * ((h_sector / 2.0) as i32 as f32);
    let x = c * (1.0 - (mod2 - 1.0).abs());
    let m = new_b - c;

    let (rp, gp, bp) = if hue < 60.0 {
        (c, x, 0.0)
    } else if hue < 120.0 {
        (x, c, 0.0)
    } else if hue < 180.0 {
        (0.0, c, x)
    } else if hue < 240.0 {
        (0.0, x, c)
    } else if hue < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };

    let to_u8 = |v: f32| -> u32 {
        let s = (v + m) * 255.0 + 0.5;
        if s < 0.0 {
            0
        } else if s > 255.0 {
            255
        } else {
            s as u32
        }
    };
    let a = (argb >> 24) & 0xFF;
    (a << 24) | (to_u8(rp) << 16) | (to_u8(gp) << 8) | to_u8(bp)
}

// ============================================================================
// Core Geometry & Shared Shell Types
// ============================================================================

/// Axis-aligned integer rectangle in screen pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    #[inline]
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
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
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    #[inline]
    pub const fn inset(self, dx: i32, dy: i32) -> Self {
        let nw = self.w - 2 * dx;
        let nh = self.h - 2 * dy;
        Self {
            x: self.x + dx,
            y: self.y + dy,
            w: if nw < 0 { 0 } else { nw },
            h: if nh < 0 { 0 } else { nh },
        }
    }
}

/// Shell visual theme mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellThemeMode {
    Dark,
    Light,
}

/// Running state of a pinned or active taskbar item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarAppState {
    Pinned,
    RunningInactive,
    RunningActive,
    Flashing,
}

/// Taskbar button progress overlay (`CTaskBtnGroup::_DrawBar` `0x470930`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarProgressState {
    None,
    Normal(u8),
    Paused(u8),
    Error(u8),
}

/// Built-in Fluent / Modern Shell application icons.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellAppIcon {
    Edge,
    FileExplorer,
    Settings,
    Calculator,
    Paint,
    Notepad,
    TaskManager,
    CommandPrompt,
    PowerShell,
    Store,
    Mail,
    Photos,
    Terminal,
    Clock,
    SnippingTool,
    Weather,
    Calendar,
    Music,
    Document,
}

/// Entry on either the Windows 10 or Windows 11 taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarAppItem {
    pub id: String,
    pub label: String,
    pub icon: ShellAppIcon,
    pub state: TaskbarAppState,
    pub progress: TaskbarProgressState,
    pub window_count: u8,
    pub hover: bool,
    pub pressed: bool,
}

impl TaskbarAppItem {
    pub fn new(id: &str, label: &str, icon: ShellAppIcon, state: TaskbarAppState) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            icon,
            state,
            progress: TaskbarProgressState::None,
            window_count: if matches!(state, TaskbarAppState::Pinned) { 0 } else { 1 },
            hover: false,
            pressed: false,
        }
    }
}

// ============================================================================
// RGBA32 Software Rasterizer (`0xAARRGGBB`, core + alloc only)
// ============================================================================

struct Canvas<'a> {
    pixels: &'a mut [u32],
    w: i32,
    h: i32,
}

impl<'a> Canvas<'a> {
    fn new(pixels: &'a mut [u32], w: i32, h: i32) -> Self {
        Self { pixels, w, h }
    }

    #[inline]
    fn blend_pixel(&mut self, x: i32, y: i32, argb: u32) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let idx = (y as usize) * (self.w as usize) + (x as usize);
        if idx >= self.pixels.len() {
            return;
        }
        let src_a = (argb >> 24) & 0xFF;
        if src_a == 0 {
            return;
        }
        if src_a == 255 {
            self.pixels[idx] = argb;
            return;
        }
        let dst = self.pixels[idx];
        let inv_a = 255 - src_a;
        let r = (((argb >> 16) & 0xFF) * src_a + ((dst >> 16) & 0xFF) * inv_a + 127) / 255;
        let g = (((argb >> 8) & 0xFF) * src_a + ((dst >> 8) & 0xFF) * inv_a + 127) / 255;
        let b = ((argb & 0xFF) * src_a + (dst & 0xFF) * inv_a + 127) / 255;
        self.pixels[idx] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    fn fill_rect(&mut self, r: Rect, argb: u32) {
        if r.w <= 0 || r.h <= 0 || (argb >> 24) == 0 {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w);
        let y1 = r.bottom().min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                self.blend_pixel(x, y, argb);
            }
        }
    }

    fn stroke_rect(&mut self, r: Rect, thickness: i32, argb: u32) {
        if r.w <= 0 || r.h <= 0 || thickness <= 0 {
            return;
        }
        let t = thickness.min(r.w / 2).min(r.h / 2).max(1);
        self.fill_rect(Rect::new(r.x, r.y, r.w, t), argb);
        self.fill_rect(Rect::new(r.x, r.bottom() - t, r.w, t), argb);
        self.fill_rect(Rect::new(r.x, r.y + t, t, r.h - 2 * t), argb);
        self.fill_rect(Rect::new(r.right() - t, r.y + t, t, r.h - 2 * t), argb);
    }

    fn fill_rounded_rect(&mut self, r: Rect, radius: i32, argb: u32) {
        if r.w <= 0 || r.h <= 0 || (argb >> 24) == 0 {
            return;
        }
        let rad = radius.max(0).min(r.w / 2).min(r.h / 2);
        if rad == 0 {
            self.fill_rect(r, argb);
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w);
        let y1 = r.bottom().min(self.h);
        let rad_sq = rad * rad;
        for y in y0..y1 {
            let ly = y - r.y;
            let dy = if ly < rad {
                rad - ly
            } else if ly >= r.h - rad {
                ly - (r.h - rad - 1)
            } else {
                0
            };
            for x in x0..x1 {
                let lx = x - r.x;
                let dx = if lx < rad {
                    rad - lx
                } else if lx >= r.w - rad {
                    lx - (r.w - rad - 1)
                } else {
                    0
                };
                if dx == 0 || dy == 0 || (dx * dx + dy * dy <= rad_sq) {
                    self.blend_pixel(x, y, argb);
                }
            }
        }
    }

    fn stroke_rounded_rect(&mut self, r: Rect, radius: i32, argb: u32) {
        if r.w <= 1 || r.h <= 1 || (argb >> 24) == 0 {
            return;
        }
        let rad = radius.max(0).min(r.w / 2).min(r.h / 2);
        if rad == 0 {
            self.stroke_rect(r, 1, argb);
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w);
        let y1 = r.bottom().min(self.h);
        let outer_sq = rad * rad;
        let inner_rad = (rad - 1).max(0);
        let inner_sq = inner_rad * inner_rad;
        for y in y0..y1 {
            let ly = y - r.y;
            let dy = if ly < rad {
                rad - ly
            } else if ly >= r.h - rad {
                ly - (r.h - rad - 1)
            } else {
                0
            };
            for x in x0..x1 {
                let lx = x - r.x;
                let dx = if lx < rad {
                    rad - lx
                } else if lx >= r.w - rad {
                    lx - (r.w - rad - 1)
                } else {
                    0
                };
                let is_border = if dx == 0 && dy == 0 {
                    lx == 0 || lx == r.w - 1 || ly == 0 || ly == r.h - 1
                } else if dx == 0 {
                    ly == 0 || ly == r.h - 1
                } else if dy == 0 {
                    lx == 0 || lx == r.w - 1
                } else {
                    let d2 = dx * dx + dy * dy;
                    d2 <= outer_sq && d2 >= inner_sq
                };
                if is_border {
                    self.blend_pixel(x, y, argb);
                }
            }
        }
    }

    fn fill_circle(&mut self, cx: i32, cy: i32, radius: i32, argb: u32) {
        if radius <= 0 || (argb >> 24) == 0 {
            return;
        }
        let r2 = radius * radius;
        for dy in -radius..=radius {
            for dx in -radius..=radius {
                if dx * dx + dy * dy <= r2 {
                    self.blend_pixel(cx + dx, cy + dy, argb);
                }
            }
        }
    }

    fn draw_circle_ring(&mut self, cx: i32, cy: i32, outer_r: i32, inner_r: i32, argb: u32) {
        let o2 = outer_r * outer_r;
        let i2 = inner_r * inner_r;
        for dy in -outer_r..=outer_r {
            for dx in -outer_r..=outer_r {
                let d2 = dx * dx + dy * dy;
                if d2 <= o2 && d2 >= i2 {
                    self.blend_pixel(cx + dx, cy + dy, argb);
                }
            }
        }
    }

    fn draw_text(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        argb: u32,
        max_w: i32,
        style: TextStyle,
    ) {
        if self.w <= 0 || self.h <= 0 {
            return;
        }
        let max_x = if max_w > 0 {
            (x + max_w).min(self.w)
        } else {
            self.w
        };
        draw_text_argb32(
            self.pixels,
            self.w as u32,
            self.h as u32,
            x,
            y,
            text,
            argb,
            style,
            max_x,
        );
    }

    fn draw_text_centered(&mut self, r: Rect, text: &str, argb: u32, style: TextStyle) {
        if self.w <= 0 || self.h <= 0 || r.w <= 0 || r.h <= 0 {
            return;
        }
        let text_w = measure_text_px(text, style);
        let tx = r.x + ((r.w - text_w) / 2).max(0);
        let line_h = style.size_px.round() as i32;
        let ty = r.y + ((r.h - line_h) / 2).max(0);
        draw_text_argb32_clipped(
            self.pixels,
            self.w as u32,
            self.h as u32,
            tx,
            ty,
            text,
            argb,
            style,
            r.x,
            r.y,
            r.right(),
            r.bottom(),
        );
    }

    fn draw_app_icon(&mut self, r: Rect, icon: ShellAppIcon) {
        let (bg, fg, badge) = match icon {
            ShellAppIcon::Edge => (0xFF00_78D7, 0xFF39_D5FF, "e"),
            ShellAppIcon::FileExplorer => (0xFFE8_B931, 0xFF8C_6200, "F"),
            ShellAppIcon::Settings => (0xFF5C_6B73, 0xFFE6_EEF2, "*"),
            ShellAppIcon::Calculator => (0xFF3B_4A54, 0xFF00_B294, "+"),
            ShellAppIcon::Paint => (0xFFE7_4856, 0xFFFF_D700, "P"),
            ShellAppIcon::Notepad => (0xFF00_99BC, 0xFFFF_FFFF, "N"),
            ShellAppIcon::TaskManager => (0xFF10_7C10, 0xFF7F_FF7F, "M"),
            ShellAppIcon::CommandPrompt => (0xFF1A_1A1A, 0xFFE6_E6E6, ">"),
            ShellAppIcon::PowerShell => (0xFF01_2456, 0xFFFF_FFFF, "$"),
            ShellAppIcon::Store => (0xFF00_67C0, 0xFFFF_FFFF, "S"),
            ShellAppIcon::Mail => (0xFF00_78D4, 0xFF99_D9FF, "@"),
            ShellAppIcon::Photos => (0xFF4F_6BED, 0xFFFF_D166, "O"),
            ShellAppIcon::Terminal => (0xFF2B_2B2B, 0xFFCC_CCCC, ">"),
            ShellAppIcon::Clock => (0xFF2D_7D9A, 0xFFFF_FFFF, "C"),
            ShellAppIcon::SnippingTool => (0xFF74_4DA9, 0xFFFF_FFFF, "X"),
            ShellAppIcon::Weather => (0xFFF7_B500, 0xFFFF_FFFF, "W"),
            ShellAppIcon::Calendar => (0xFF00_78D7, 0xFFFF_FFFF, "1"),
            ShellAppIcon::Music => (0xFFE3_008C, 0xFFFF_FFFF, "J"),
            ShellAppIcon::Document => (0xFF2B_579A, 0xFFFF_FFFF, "D"),
        };
        let radius = (r.w / 6).max(2);
        self.fill_rounded_rect(r, radius, bg);
        self.stroke_rounded_rect(r, radius, 0x40FF_FFFF);
        let badge_px = (r.h as f32 * 0.5).clamp(10.0, 16.0);
        self.draw_text_centered(r, badge, fg, TextStyle::bold(badge_px));
    }

    fn draw_win10_flag(&mut self, r: Rect, color: u32) {
        let cx = r.x + r.w / 2;
        let cy = r.y + r.h / 2;
        let pane = 6;
        let gap = 2;
        self.fill_rect(Rect::new(cx - gap / 2 - pane, cy - gap / 2 - pane, pane, pane), color);
        self.fill_rect(Rect::new(cx + gap / 2, cy - gap / 2 - pane, pane, pane), color);
        self.fill_rect(Rect::new(cx - gap / 2 - pane, cy + gap / 2, pane, pane), color);
        self.fill_rect(Rect::new(cx + gap / 2, cy + gap / 2, pane, pane), color);
    }

    fn draw_win11_flag(&mut self, r: Rect) {
        let cx = r.x + r.w / 2;
        let cy = r.y + r.h / 2;
        let pane = 9;
        let gap = 2;
        self.fill_rect(Rect::new(cx - gap / 2 - pane, cy - gap / 2 - pane, pane, pane), 0xFF4C_C2FF);
        self.fill_rect(Rect::new(cx + gap / 2, cy - gap / 2 - pane, pane, pane), 0xFF28_A8EA);
        self.fill_rect(Rect::new(cx - gap / 2 - pane, cy + gap / 2, pane, pane), 0xFF00_78D4);
        self.fill_rect(Rect::new(cx + gap / 2, cy + gap / 2, pane, pane), 0xFF00_5BA1);
    }

    fn draw_search_glyph(&mut self, cx: i32, cy: i32, color: u32) {
        self.draw_circle_ring(cx - 2, cy - 2, 5, 4, color);
        for d in 0..5 {
            self.blend_pixel(cx + 2 + d, cy + 2 + d, color);
            self.blend_pixel(cx + 3 + d, cy + 2 + d, color);
        }
    }

    fn draw_power_glyph(&mut self, cx: i32, cy: i32, color: u32) {
        self.draw_circle_ring(cx, cy + 1, 6, 5, color);
        self.fill_rect(Rect::new(cx - 1, cy - 6, 2, 7), color);
    }

    fn draw_user_avatar(&mut self, cx: i32, cy: i32, radius: i32, _accent: u32) {
        if radius <= 0 {
            return;
        }
        let rf = radius as f32;
        let inv_diam = 0.5 / rf;
        for dy in -(radius + 1)..=(radius + 1) {
            let v = (dy as f32 * inv_diam + 0.5).clamp(0.0, 1.0);
            for dx in -(radius + 1)..=(radius + 1) {
                let dist = ((dx * dx + dy * dy) as f32).sqrt();
                let cov = (rf + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let u = (dx as f32 * inv_diam + 0.5).clamp(0.0, 1.0);
                    let (r, g, b) = crate::ported::user_avatar::sample_user_avatar_rgb(u, v);
                    let a = (cov * 255.0).round().clamp(0.0, 255.0) as u32;
                    self.blend_pixel(
                        cx + dx,
                        cy + dy,
                        (a << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32),
                    );
                }
            }
        }
        self.draw_circle_ring(cx, cy, radius, (radius - 1).max(0), 0x60FF_FFFF);
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_text_argb32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    text: &str,
    argb: u32,
    style: TextStyle,
    max_x: i32,
) {
    draw_text_argb32_clipped(fb, fb_w, fb_h, x, y, text, argb, style, 0, 0, max_x, fb_h as i32);
}

#[allow(clippy::too_many_arguments)]
fn draw_text_argb32_clipped(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    text: &str,
    argb: u32,
    style: TextStyle,
    clip_x0: i32,
    clip_y0: i32,
    clip_x1: i32,
    clip_y1: i32,
) {
    if text.is_empty() || fb_w == 0 || fb_h == 0 || (argb >> 24) == 0 {
        return;
    }

    let measured_w = measure_text_px(text, style).max(0);
    let line_h = ((style.size_px * 1.5).ceil() as i32).max(12) + 4;

    let sx0 = (x - 2).max(clip_x0).max(0);
    let sy0 = (y - 2).max(clip_y0).max(0);
    let sx1 = (x + measured_w + 16).min(clip_x1).min(fb_w as i32);
    let sy1 = (y + line_h).min(clip_y1).min(fb_h as i32);
    if sx0 >= sx1 || sy0 >= sy1 {
        return;
    }

    let strip_w = (sx1 - sx0) as usize;
    let strip_h = (sy1 - sy0) as usize;
    let mut strip = vec![0u8; strip_w * strip_h * 4];
    let stride = fb_w as usize;

    for row in 0..strip_h {
        let fb_row = (sy0 as usize + row) * stride + sx0 as usize;
        let dst_row = row * strip_w * 4;
        for col in 0..strip_w {
            let fb_idx = fb_row + col;
            if fb_idx < fb.len() {
                let px = fb[fb_idx];
                let o = dst_row + col * 4;
                strip[o] = ((px >> 16) & 0xFF) as u8;
                strip[o + 1] = ((px >> 8) & 0xFF) as u8;
                strip[o + 2] = (px & 0xFF) as u8;
                strip[o + 3] = ((px >> 24) & 0xFF) as u8;
            }
        }
    }

    let rgba = [
        ((argb >> 16) & 0xFF) as u8,
        ((argb >> 8) & 0xFF) as u8,
        (argb & 0xFF) as u8,
        ((argb >> 24) & 0xFF) as u8,
    ];
    draw_text_rgba32(
        &mut strip,
        strip_w,
        x - sx0,
        y - sy0,
        text,
        rgba,
        style,
        strip_w as i32,
    );

    for row in 0..strip_h {
        let fb_row = (sy0 as usize + row) * stride + sx0 as usize;
        let src_row = row * strip_w * 4;
        for col in 0..strip_w {
            let fb_idx = fb_row + col;
            if fb_idx < fb.len() {
                let o = src_row + col * 4;
                fb[fb_idx] = ((strip[o + 3] as u32) << 24)
                    | ((strip[o] as u32) << 16)
                    | ((strip[o + 1] as u32) << 8)
                    | (strip[o + 2] as u32);
            }
        }
    }
}

// ============================================================================
// PART 1: Windows 10 Taskbar (`explorer.exe` 0x4812d0, 0x47ef50, 0x478640, 0x48187e)
// ============================================================================

/// Configuration for the Windows 10 Taskbar.
#[derive(Debug, Clone)]
pub struct Win10TaskbarConfig {
    pub screen_w: i32,
    pub screen_h: i32,
    pub dpi: i32,
    pub small_icons: bool,
    pub tablet_mode: bool,
    pub high_contrast: bool,
    pub theme: ShellThemeMode,
    pub accent_argb: u32,
    pub search_query: String,
    pub search_focused: bool,
    pub start_open: bool,
    pub action_center_open: bool,
    pub notification_count: u32,
    pub time_text: String,
    pub date_text: String,
    pub items: Vec<TaskbarAppItem>,
}

impl Win10TaskbarConfig {
    pub fn default_1080p() -> Self {
        Self {
            screen_w: 1920,
            screen_h: 1080,
            dpi: WIN10_BASE_DPI,
            small_icons: false,
            tablet_mode: false,
            high_contrast: false,
            theme: ShellThemeMode::Dark,
            accent_argb: WIN10_DEFAULT_ACCENT,
            search_query: String::new(),
            search_focused: false,
            start_open: false,
            action_center_open: false,
            notification_count: 0,
            time_text: "12:00 PM".to_string(),
            date_text: "12/13/2026".to_string(),
            items: vec![
                TaskbarAppItem::new("edge", "Microsoft Edge", ShellAppIcon::Edge, TaskbarAppState::RunningActive),
                TaskbarAppItem::new("explorer", "File Explorer", ShellAppIcon::FileExplorer, TaskbarAppState::RunningInactive),
                TaskbarAppItem::new("store", "Microsoft Store", ShellAppIcon::Store, TaskbarAppState::Pinned),
                TaskbarAppItem::new("mail", "Mail", ShellAppIcon::Mail, TaskbarAppState::Pinned),
            ],
        }
    }
}

/// Computed layout for a single Windows 10 taskbar application button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10TaskbarButtonLayout {
    pub button_rect: Rect,
    pub icon_rect: Rect,
    /// `Some(rect)` for running apps (`2px` thick, `4px` inset each side when inactive).
    pub underline_rect: Option<Rect>,
}

/// Complete computed geometry for the Windows 10 Taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10TaskbarLayout {
    pub bar_rect: Rect,
    pub start_rect: Rect,
    pub search_rect: Rect,
    pub task_view_rect: Rect,
    pub app_buttons: Vec<Win10TaskbarButtonLayout>,
    pub tray_chevron_rect: Rect,
    pub network_rect: Rect,
    pub volume_rect: Rect,
    pub clock_rect: Rect,
    pub action_center_rect: Rect,
    pub show_desktop_rect: Rect,
    pub is_search_wide: bool,
}

/// Hit-test target on the Windows 10 Taskbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10TaskbarHit {
    None,
    StartButton,
    SearchBox,
    TaskView,
    AppButton(usize),
    TrayChevron,
    Network,
    Volume,
    Clock,
    ActionCenter,
    ShowDesktop,
    BarBackground,
}

/// Computes exact Windows 10 taskbar button minimum fit size (`0x47ef50`).
pub const fn win10_button_min_fit_size(small_icons: bool, tablet_mode: bool, dpi: i32) -> (i32, i32) {
    let (w96, h96) = if small_icons {
        (WIN10_TRAY_BTN_WIDTH_SMALL, WIN10_TRAY_BTN_HEIGHT_SMALL)
    } else {
        let w = if tablet_mode {
            WIN10_TRAY_BTN_WIDTH_TABLET
        } else {
            WIN10_TRAY_BTN_WIDTH_NORMAL
        };
        (w, WIN10_TRAY_BTN_HEIGHT_NORMAL)
    };
    (scale_by_dpi(w96, dpi), scale_by_dpi(h96, dpi))
}

/// Computes exact Windows 10 taskbar height (`TrayUI::GetMinSize` `0x4812d0`).
pub const fn win10_taskbar_height(small_icons: bool, dpi: i32) -> i32 {
    let h96 = if small_icons {
        WIN10_TASKBAR_HEIGHT_SMALL
    } else {
        WIN10_TASKBAR_HEIGHT_NORMAL
    };
    scale_by_dpi(h96, dpi)
}

/// Computes exact Windows 10 search box width (`0x48187e` + `0x14017a4e4`).
pub const fn win10_search_box_width(monitor_w: i32, dpi: i32) -> (i32, bool) {
    let is_wide = monitor_w >= WIN10_SEARCH_WIDE_THRESHOLD_PX;
    let w96 = if is_wide {
        WIN10_SEARCH_BOX_WIDTH_WIDE
    } else {
        WIN10_SEARCH_BOX_WIDTH_NARROW
    };
    (scale_by_dpi(w96, dpi), is_wide)
}

/// Computes the exact Windows 10 running/active underline bar rect
/// (`CTaskBtnGroup::_ComputeRenderPropsBar` `0x478640`).
pub const fn win10_compute_underline_rect(
    btn_rect: Rect,
    state: TaskbarAppState,
    high_contrast: bool,
    dpi: i32,
) -> Option<Rect> {
    match state {
        TaskbarAppState::Pinned => None,
        TaskbarAppState::RunningActive => {
            let thick = scale_by_dpi(
                if high_contrast {
                    WIN10_UNDERLINE_THICKNESS_HC
                } else {
                    WIN10_UNDERLINE_THICKNESS
                },
                dpi,
            );
            Some(Rect::new(btn_rect.x, btn_rect.bottom() - thick, btn_rect.w, thick))
        }
        TaskbarAppState::RunningInactive | TaskbarAppState::Flashing => {
            let thick = scale_by_dpi(
                if high_contrast {
                    WIN10_UNDERLINE_THICKNESS_HC
                } else {
                    WIN10_UNDERLINE_THICKNESS
                },
                dpi,
            );
            let inset = scale_by_dpi(WIN10_INACTIVE_UNDERLINE_INSET, dpi);
            let w = btn_rect.w - 2 * inset;
            Some(Rect::new(
                btn_rect.x + inset,
                btn_rect.bottom() - thick,
                if w < 0 { 0 } else { w },
                thick,
            ))
        }
    }
}

/// Computes the full Windows 10 Taskbar layout.
pub fn compute_win10_taskbar_layout(cfg: &Win10TaskbarConfig) -> Win10TaskbarLayout {
    let dpi = if cfg.dpi <= 0 { WIN10_BASE_DPI } else { cfg.dpi };
    let bar_h = win10_taskbar_height(cfg.small_icons, dpi);
    let bar_y = cfg.screen_h - bar_h;
    let bar_rect = Rect::new(0, bar_y, cfg.screen_w, bar_h);

    let (btn_w, btn_h) = win10_button_min_fit_size(cfg.small_icons, cfg.tablet_mode, dpi);
    let icon_sz = scale_by_dpi(
        if cfg.small_icons {
            WIN10_ICON_SIZE_SMALL
        } else {
            WIN10_ICON_SIZE
        },
        dpi,
    );
    let btn_pad = scale_by_dpi(
        if cfg.tablet_mode {
            WIN10_TRAY_BTN_PADDING_TABLET
        } else {
            WIN10_TRAY_BTN_PADDING_DESKTOP
        },
        dpi,
    );

    let mut x = 0;
    let start_rect = Rect::new(x, bar_y, btn_w, btn_h);
    x += btn_w;

    let (search_w_full, is_search_wide) = win10_search_box_width(cfg.screen_w, dpi);
    let search_w = if cfg.small_icons {
        btn_w
    } else {
        search_w_full.min((cfg.screen_w - 360).max(btn_w))
    };
    let search_rect = Rect::new(x, bar_y, search_w, bar_h);
    x += search_w;

    let task_view_rect = Rect::new(x, bar_y, btn_w, btn_h);
    x += btn_w + btn_pad;

    // Right-aligned notification area.
    let show_desktop_w = scale_by_dpi(WIN10_SHOW_DESKTOP_SLIVER_WIDTH, dpi);
    let action_center_w = scale_by_dpi(WIN10_ACTION_CENTER_WIDTH, dpi);
    let action_center_h = if cfg.small_icons {
        bar_h
    } else {
        scale_by_dpi(WIN10_ACTION_CENTER_HEIGHT, dpi)
    };
    let clock_w = scale_by_dpi(WIN10_CLOCK_WIDTH, dpi);
    let tray_icon_w = scale_by_dpi(24, dpi);

    let mut rx = cfg.screen_w;
    rx -= show_desktop_w;
    let show_desktop_rect = Rect::new(rx, bar_y, show_desktop_w, bar_h);

    rx -= action_center_w;
    let action_center_rect = Rect::new(rx, bar_y, action_center_w, action_center_h);

    rx -= clock_w;
    let clock_rect = Rect::new(rx, bar_y, clock_w, bar_h);

    rx -= tray_icon_w;
    let volume_rect = Rect::new(rx, bar_y, tray_icon_w, bar_h);

    rx -= tray_icon_w;
    let network_rect = Rect::new(rx, bar_y, tray_icon_w, bar_h);

    rx -= tray_icon_w;
    let tray_chevron_rect = Rect::new(rx, bar_y, tray_icon_w, bar_h);

    let mut app_buttons = Vec::with_capacity(cfg.items.len());
    for item in &cfg.items {
        if x + btn_w > tray_chevron_rect.x {
            break;
        }
        let button_rect = Rect::new(x, bar_y, btn_w, btn_h);
        let icon_rect = Rect::new(
            button_rect.x + (button_rect.w - icon_sz) / 2,
            button_rect.y + (button_rect.h - icon_sz) / 2,
            icon_sz,
            icon_sz,
        );
        let underline_rect =
            win10_compute_underline_rect(button_rect, item.state, cfg.high_contrast, dpi);
        app_buttons.push(Win10TaskbarButtonLayout {
            button_rect,
            icon_rect,
            underline_rect,
        });
        x += btn_w + btn_pad;
    }

    Win10TaskbarLayout {
        bar_rect,
        start_rect,
        search_rect,
        task_view_rect,
        app_buttons,
        tray_chevron_rect,
        network_rect,
        volume_rect,
        clock_rect,
        action_center_rect,
        show_desktop_rect,
        is_search_wide,
    }
}

/// Hit-tests a pointer coordinate against a Windows 10 Taskbar layout.
pub fn hit_test_win10_taskbar(layout: &Win10TaskbarLayout, x: i32, y: i32) -> Win10TaskbarHit {
    if !layout.bar_rect.contains(x, y) {
        return Win10TaskbarHit::None;
    }
    if layout.start_rect.contains(x, y) {
        return Win10TaskbarHit::StartButton;
    }
    if layout.search_rect.contains(x, y) {
        return Win10TaskbarHit::SearchBox;
    }
    if layout.task_view_rect.contains(x, y) {
        return Win10TaskbarHit::TaskView;
    }
    for (idx, btn) in layout.app_buttons.iter().enumerate() {
        if btn.button_rect.contains(x, y) {
            return Win10TaskbarHit::AppButton(idx);
        }
    }
    if layout.show_desktop_rect.contains(x, y) {
        return Win10TaskbarHit::ShowDesktop;
    }
    if layout.action_center_rect.contains(x, y) {
        return Win10TaskbarHit::ActionCenter;
    }
    if layout.clock_rect.contains(x, y) {
        return Win10TaskbarHit::Clock;
    }
    if layout.volume_rect.contains(x, y) {
        return Win10TaskbarHit::Volume;
    }
    if layout.network_rect.contains(x, y) {
        return Win10TaskbarHit::Network;
    }
    if layout.tray_chevron_rect.contains(x, y) {
        return Win10TaskbarHit::TrayChevron;
    }
    Win10TaskbarHit::BarBackground
}

/// Renders the Windows 10 Taskbar into an `0xAARRGGBB` pixel buffer.
pub fn render_win10_taskbar_rgba32(
    pixels: &mut [u32],
    stride_w: i32,
    stride_h: i32,
    cfg: &Win10TaskbarConfig,
) -> Win10TaskbarLayout {
    let layout = compute_win10_taskbar_layout(cfg);
    let mut canvas = Canvas::new(pixels, stride_w, stride_h);

    let (bar_bg, fg_color, hover_plate, active_plate, border_top) = match cfg.theme {
        ShellThemeMode::Dark => (
            WIN10_DARK_TASKBAR_BG,
            0xFFFF_FFFF,
            0x26FF_FFFF,
            0x33FF_FFFF,
            0xFF28_2828,
        ),
        ShellThemeMode::Light => (
            WIN10_LIGHT_TASKBAR_BG,
            0xFF1A_1A1A,
            0x1F00_0000,
            0x2B00_0000,
            0xFFD0_D0D0,
        ),
    };

    canvas.fill_rect(layout.bar_rect, bar_bg);
    canvas.fill_rect(Rect::new(0, layout.bar_rect.y, layout.bar_rect.w, 1), border_top);

    // Start button (CPearl)
    if cfg.start_open {
        canvas.fill_rect(layout.start_rect, active_plate);
    }
    let start_glyph_color = if cfg.start_open { cfg.accent_argb } else { fg_color };
    canvas.draw_win10_flag(layout.start_rect, start_glyph_color);

    // Search box (CTraySearchControl)
    if !cfg.small_icons {
        let search_bg = if cfg.search_focused {
            0xFFFF_FFFF
        } else if cfg.theme == ShellThemeMode::Dark {
            WIN10_DARK_SEARCH_BG
        } else {
            0xFFFF_FFFF
        };
        canvas.fill_rect(layout.search_rect, search_bg);
        let search_border = if cfg.search_focused {
            cfg.accent_argb
        } else {
            0xFFCC_CCCC
        };
        canvas.stroke_rect(layout.search_rect, 1, search_border);
        let glyph_cx = layout.search_rect.x + 18;
        let glyph_cy = layout.search_rect.y + layout.search_rect.h / 2;
        canvas.draw_search_glyph(glyph_cx, glyph_cy, WIN10_DARK_SEARCH_TEXT);
        let label = if cfg.search_query.is_empty() {
            WIN10_SEARCH_PLACEHOLDER
        } else {
            cfg.search_query.as_str()
        };
        let text_color = if cfg.search_query.is_empty() {
            0xFF66_6666
        } else {
            0xFF11_1111
        };
        canvas.draw_text(
            layout.search_rect.x + 36,
            layout.search_rect.y + (layout.search_rect.h - 13) / 2,
            label,
            text_color,
            layout.search_rect.w - 44,
            TextStyle::regular(13.0),
        );
    } else {
        canvas.draw_search_glyph(
            layout.search_rect.x + layout.search_rect.w / 2,
            layout.search_rect.y + layout.search_rect.h / 2,
            fg_color,
        );
    }

    // Task View button
    let tv_cx = layout.task_view_rect.x + layout.task_view_rect.w / 2;
    let tv_cy = layout.task_view_rect.y + layout.task_view_rect.h / 2;
    canvas.stroke_rect(Rect::new(tv_cx - 8, tv_cy - 5, 10, 10), 1, fg_color);
    canvas.stroke_rect(Rect::new(tv_cx - 2, tv_cy - 5, 10, 10), 1, fg_color);

    // Taskbar App Buttons (CTaskBtnGroup)
    for (idx, btn) in layout.app_buttons.iter().enumerate() {
        let item = &cfg.items[idx];
        if item.state == TaskbarAppState::RunningActive {
            canvas.fill_rect(btn.button_rect, active_plate);
        } else if item.hover {
            canvas.fill_rect(btn.button_rect, hover_plate);
        }

        // Progress overlay (`CTaskBtnGroup::_DrawBar` `0x470930`)
        match item.progress {
            TaskbarProgressState::None => {}
            TaskbarProgressState::Normal(pct) => {
                let pw = mul_div(btn.button_rect.w, (pct.min(100)) as i32, 100);
                let col = (WIN10_PROGRESS_NORMAL_ARGB & 0x00FF_FFFF) | 0x6600_0000;
                canvas.fill_rect(
                    Rect::new(btn.button_rect.x, btn.button_rect.y, pw, btn.button_rect.h),
                    col,
                );
            }
            TaskbarProgressState::Paused(pct) => {
                let pw = mul_div(btn.button_rect.w, (pct.min(100)) as i32, 100);
                let col = (WIN10_PROGRESS_PAUSED_ARGB & 0x00FF_FFFF) | 0x6600_0000;
                canvas.fill_rect(
                    Rect::new(btn.button_rect.x, btn.button_rect.y, pw, btn.button_rect.h),
                    col,
                );
            }
            TaskbarProgressState::Error(pct) => {
                let pw = mul_div(btn.button_rect.w, (pct.min(100)) as i32, 100);
                let col = (WIN10_PROGRESS_ERROR_ARGB & 0x00FF_FFFF) | 0x6600_0000;
                canvas.fill_rect(
                    Rect::new(btn.button_rect.x, btn.button_rect.y, pw, btn.button_rect.h),
                    col,
                );
            }
        }

        canvas.draw_app_icon(btn.icon_rect, item.icon);

        if let Some(bar) = btn.underline_rect {
            let bar_col = if item.state == TaskbarAppState::Flashing {
                0xFFFF_8C00
            } else {
                cfg.accent_argb
            };
            canvas.fill_rect(bar, bar_col);
        }
    }

    // Notification area: chevron, network, volume, 2-line clock, Action Center, Show Desktop sliver
    canvas.draw_text_centered(layout.tray_chevron_rect, "^", fg_color, TextStyle::regular(11.0));
    // Network bars
    let nx = layout.network_rect.x + 6;
    let ny = layout.network_rect.y + layout.network_rect.h / 2 + 5;
    for i in 0..4 {
        let h = 3 + i * 2;
        canvas.fill_rect(Rect::new(nx + i * 3, ny - h, 2, h), fg_color);
    }
    // Volume speaker
    let vx = layout.volume_rect.x + 6;
    let vy = layout.volume_rect.y + layout.volume_rect.h / 2;
    canvas.fill_rect(Rect::new(vx, vy - 2, 3, 5), fg_color);
    canvas.fill_rect(Rect::new(vx + 3, vy - 4, 3, 9), fg_color);
    canvas.fill_rect(Rect::new(vx + 8, vy - 3, 1, 7), fg_color);

    // 2-line Clock (`ClockButton::ClockButtonImage::PaintOwner` `0x46ff6d`)
    if cfg.small_icons {
        canvas.draw_text_centered(layout.clock_rect, &cfg.time_text, fg_color, TextStyle::regular(11.0));
    } else {
        let line1 = Rect::new(layout.clock_rect.x, layout.clock_rect.y + 6, layout.clock_rect.w, 12);
        let line2 = Rect::new(layout.clock_rect.x, layout.clock_rect.y + 21, layout.clock_rect.w, 12);
        canvas.draw_text_centered(line1, &cfg.time_text, fg_color, TextStyle::regular(11.0));
        canvas.draw_text_centered(line2, &cfg.date_text, fg_color, TextStyle::regular(11.0));
    }

    // Action Center (`40x40`)
    if cfg.action_center_open {
        canvas.fill_rect(layout.action_center_rect, active_plate);
    }
    let ac_cx = layout.action_center_rect.x + layout.action_center_rect.w / 2;
    let ac_cy = layout.action_center_rect.y + layout.action_center_rect.h / 2;
    canvas.stroke_rect(Rect::new(ac_cx - 7, ac_cy - 6, 14, 10), 1, fg_color);
    canvas.fill_rect(Rect::new(ac_cx - 4, ac_cy - 3, 8, 1), fg_color);
    canvas.fill_rect(Rect::new(ac_cx - 4, ac_cy, 6, 1), fg_color);
    if cfg.notification_count > 0 {
        canvas.fill_circle(ac_cx + 7, ac_cy - 6, 4, cfg.accent_argb);
    }

    // Show Desktop 5px sliver (`CShowDesktopButton::_Paint` `0x467fe7`)
    canvas.fill_rect(
        Rect::new(
            layout.show_desktop_rect.x,
            layout.show_desktop_rect.y,
            1,
            layout.show_desktop_rect.h,
        ),
        0x55AA_AAAA,
    );

    layout
}

// ============================================================================
// PART 2: Windows 10 3-Column Fluent Start Menu & Live Search
// ============================================================================

/// Left navigation rail buttons in the Windows 10 Start Menu (`48px` rail).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10StartRailItem {
    Hamburger,
    UserProfile,
    Documents,
    Pictures,
    Settings,
    Power,
}

/// Entry in the Windows 10 Alphabetical All Apps list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10AppEntry {
    pub id: String,
    pub label: String,
    pub category: char,
    pub icon: ShellAppIcon,
}

/// Live Tile in the Windows 10 Start Menu right column.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10LiveTile {
    pub id: String,
    pub label: String,
    pub icon: ShellAppIcon,
    pub bg_argb: u32,
    pub col: u8,
    pub row: u8,
    pub col_span: u8,
    pub row_span: u8,
}

/// Active mode of the Windows 10 Start Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10StartMode {
    Menu,
    SearchResults,
}

/// Hit-test target inside the Windows 10 Start Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10StartHit {
    None,
    Rail(Win10StartRailItem),
    AllApp(usize),
    LiveTile(usize),
    SearchResult(usize),
    PanelBackground,
}

/// Interactive state for the Windows 10 3-column Fluent Start Menu.
#[derive(Debug, Clone)]
pub struct Win10StartMenuState {
    pub theme: ShellThemeMode,
    pub accent_argb: u32,
    pub user_name: String,
    pub rail_expanded: bool,
    pub search_query: String,
    pub mode: Win10StartMode,
    pub all_apps: Vec<Win10AppEntry>,
    pub live_tiles: Vec<Win10LiveTile>,
    pub hovered_hit: Win10StartHit,
}

impl Win10StartMenuState {
    /// Builds the authentic Windows 10 3-column Start Menu with alphabetical All Apps
    /// and the 9 core Live Tiles (`Edge`, `File Explorer`, `Settings`, `Calculator`,
    /// `Paint`, `Notepad`, `Task Manager`, `Command Prompt`, `PowerShell`).
    pub fn default_fluent() -> Self {
        let all_apps = vec![
            Win10AppEntry { id: "calc".into(), label: "Calculator".into(), category: 'C', icon: ShellAppIcon::Calculator },
            Win10AppEntry { id: "calendar".into(), label: "Calendar".into(), category: 'C', icon: ShellAppIcon::Calendar },
            Win10AppEntry { id: "cmd".into(), label: "Command Prompt".into(), category: 'C', icon: ShellAppIcon::CommandPrompt },
            Win10AppEntry { id: "edge".into(), label: "Microsoft Edge".into(), category: 'E', icon: ShellAppIcon::Edge },
            Win10AppEntry { id: "explorer".into(), label: "File Explorer".into(), category: 'F', icon: ShellAppIcon::FileExplorer },
            Win10AppEntry { id: "mail".into(), label: "Mail".into(), category: 'M', icon: ShellAppIcon::Mail },
            Win10AppEntry { id: "store".into(), label: "Microsoft Store".into(), category: 'M', icon: ShellAppIcon::Store },
            Win10AppEntry { id: "notepad".into(), label: "Notepad".into(), category: 'N', icon: ShellAppIcon::Notepad },
            Win10AppEntry { id: "paint".into(), label: "Paint".into(), category: 'P', icon: ShellAppIcon::Paint },
            Win10AppEntry { id: "photos".into(), label: "Photos".into(), category: 'P', icon: ShellAppIcon::Photos },
            Win10AppEntry { id: "powershell".into(), label: "PowerShell".into(), category: 'P', icon: ShellAppIcon::PowerShell },
            Win10AppEntry { id: "settings".into(), label: "Settings".into(), category: 'S', icon: ShellAppIcon::Settings },
            Win10AppEntry { id: "taskmgr".into(), label: "Task Manager".into(), category: 'T', icon: ShellAppIcon::TaskManager },
        ];

        let live_tiles = vec![
            Win10LiveTile { id: "edge".into(), label: "Edge".into(), icon: ShellAppIcon::Edge, bg_argb: 0xFF00_78D7, col: 0, row: 0, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "explorer".into(), label: "File Explorer".into(), icon: ShellAppIcon::FileExplorer, bg_argb: 0xFF00_63B1, col: 1, row: 0, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "settings".into(), label: "Settings".into(), icon: ShellAppIcon::Settings, bg_argb: 0xFF4C_4A48, col: 2, row: 0, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "calc".into(), label: "Calculator".into(), icon: ShellAppIcon::Calculator, bg_argb: 0xFF00_99BC, col: 0, row: 1, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "paint".into(), label: "Paint".into(), icon: ShellAppIcon::Paint, bg_argb: 0xFFE7_4856, col: 1, row: 1, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "notepad".into(), label: "Notepad".into(), icon: ShellAppIcon::Notepad, bg_argb: 0xFF2D_7D9A, col: 2, row: 1, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "taskmgr".into(), label: "Task Manager".into(), icon: ShellAppIcon::TaskManager, bg_argb: 0xFF10_7C10, col: 0, row: 2, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "cmd".into(), label: "Command Prompt".into(), icon: ShellAppIcon::CommandPrompt, bg_argb: 0xFF2B_2B2B, col: 1, row: 2, col_span: 1, row_span: 1 },
            Win10LiveTile { id: "powershell".into(), label: "PowerShell".into(), icon: ShellAppIcon::PowerShell, bg_argb: 0xFF01_2456, col: 2, row: 2, col_span: 1, row_span: 1 },
        ];

        Self {
            theme: ShellThemeMode::Dark,
            accent_argb: WIN10_DEFAULT_ACCENT,
            user_name: MODERN_SHELL_USER_NAME.to_string(),
            rail_expanded: false,
            search_query: String::new(),
            mode: Win10StartMode::Menu,
            all_apps,
            live_tiles,
            hovered_hit: Win10StartHit::None,
        }
    }

    /// Returns indices into `all_apps` matching `search_query` (ASCII case-insensitive).
    pub fn search_result_indices(&self) -> Vec<usize> {
        let needle = self.search_query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return (0..self.all_apps.len()).collect();
        }
        self.all_apps
            .iter()
            .enumerate()
            .filter(|(_, app)| {
                app.label.to_ascii_lowercase().contains(&needle)
                    || app.id.to_ascii_lowercase().contains(&needle)
            })
            .map(|(idx, _)| idx)
            .collect()
    }
}

/// Computed layout for the Windows 10 3-column Fluent Start Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10StartMenuLayout {
    pub panel_rect: Rect,
    pub left_rail_rect: Rect,
    pub all_apps_rect: Rect,
    pub tiles_rect: Rect,
    pub rail_items: Vec<(Win10StartRailItem, Rect)>,
    pub all_app_rows: Vec<(usize, Rect)>,
    pub tile_rects: Vec<(usize, Rect)>,
    pub search_result_rows: Vec<(usize, Rect)>,
}

/// Computes the Windows 10 Start Menu layout anchored above the taskbar.
pub fn compute_win10_start_layout(
    state: &Win10StartMenuState,
    screen_w: i32,
    screen_h: i32,
    taskbar_h: i32,
) -> Win10StartMenuLayout {
    let panel_w = WIN10_START_TOTAL_WIDTH.min(screen_w);
    let panel_h = WIN10_START_HEIGHT.min((screen_h - taskbar_h).max(200));
    let panel_y = (screen_h - taskbar_h - panel_h).max(0);
    let panel_rect = Rect::new(0, panel_y, panel_w, panel_h);

    let rail_w = if state.rail_expanded {
        WIN10_START_LEFT_RAIL_EXPANDED_WIDTH
    } else {
        WIN10_START_LEFT_RAIL_WIDTH
    };
    let left_rail_rect = Rect::new(panel_rect.x, panel_rect.y, rail_w, panel_rect.h);
    let all_apps_rect = Rect::new(
        panel_rect.x + WIN10_START_LEFT_RAIL_WIDTH,
        panel_rect.y,
        WIN10_START_ALL_APPS_WIDTH,
        panel_rect.h,
    );
    let tiles_x = all_apps_rect.right();
    let tiles_rect = Rect::new(
        tiles_x,
        panel_rect.y,
        (panel_rect.right() - tiles_x).max(0),
        panel_rect.h,
    );

    // Left rail items: Hamburger at top, bottom stack = UserProfile, Documents, Pictures, Settings, Power
    let slot_h = 48;
    let mut rail_items = Vec::with_capacity(6);
    rail_items.push((
        Win10StartRailItem::Hamburger,
        Rect::new(left_rail_rect.x, left_rail_rect.y + 4, rail_w, slot_h),
    ));
    let bottom_items = [
        Win10StartRailItem::UserProfile,
        Win10StartRailItem::Documents,
        Win10StartRailItem::Pictures,
        Win10StartRailItem::Settings,
        Win10StartRailItem::Power,
    ];
    let bottom_start_y = left_rail_rect.bottom() - (bottom_items.len() as i32) * slot_h;
    for (i, &item) in bottom_items.iter().enumerate() {
        rail_items.push((
            item,
            Rect::new(
                left_rail_rect.x,
                bottom_start_y + (i as i32) * slot_h,
                rail_w,
                slot_h,
            ),
        ));
    }

    let mut all_app_rows = Vec::new();
    let mut tile_rects = Vec::new();
    let mut search_result_rows = Vec::new();

    let in_search = state.mode == Win10StartMode::SearchResults || !state.search_query.is_empty();
    if in_search {
        let mut sy = panel_rect.y + 44;
        for idx in state.search_result_indices() {
            if sy + 36 > panel_rect.bottom() - 8 {
                break;
            }
            search_result_rows.push((
                idx,
                Rect::new(panel_rect.x + WIN10_START_LEFT_RAIL_WIDTH + 12, sy, panel_w - WIN10_START_LEFT_RAIL_WIDTH - 24, 36),
            ));
            sy += 40;
        }
    } else {
        // Alphabetical All Apps column (`256px`)
        let mut ay = all_apps_rect.y + 12;
        let mut prev_cat: Option<char> = None;
        for (idx, app) in state.all_apps.iter().enumerate() {
            if prev_cat != Some(app.category) {
                ay += 20;
                prev_cat = Some(app.category);
            }
            if ay + 32 > all_apps_rect.bottom() - 8 {
                break;
            }
            all_app_rows.push((
                idx,
                Rect::new(all_apps_rect.x + 8, ay, all_apps_rect.w - 16, 32),
            ));
            ay += 34;
        }

        // Right Live Tiles grid
        let pad_x = 12;
        let pad_y = 36;
        let step = WIN10_START_TILE_MEDIUM_SIZE + WIN10_START_TILE_GAP;
        for (idx, tile) in state.live_tiles.iter().enumerate() {
            let tx = tiles_rect.x + pad_x + (tile.col as i32) * step;
            let ty = tiles_rect.y + pad_y + (tile.row as i32) * step;
            let tw = (tile.col_span as i32) * WIN10_START_TILE_MEDIUM_SIZE
                + ((tile.col_span as i32) - 1) * WIN10_START_TILE_GAP;
            let th = (tile.row_span as i32) * WIN10_START_TILE_MEDIUM_SIZE
                + ((tile.row_span as i32) - 1) * WIN10_START_TILE_GAP;
            tile_rects.push((idx, Rect::new(tx, ty, tw, th)));
        }
    }

    Win10StartMenuLayout {
        panel_rect,
        left_rail_rect,
        all_apps_rect,
        tiles_rect,
        rail_items,
        all_app_rows,
        tile_rects,
        search_result_rows,
    }
}

/// Hit-tests a pointer coordinate against the Windows 10 Start Menu layout.
pub fn hit_test_win10_start(layout: &Win10StartMenuLayout, x: i32, y: i32) -> Win10StartHit {
    if !layout.panel_rect.contains(x, y) {
        return Win10StartHit::None;
    }
    for &(item, rect) in &layout.rail_items {
        if rect.contains(x, y) {
            return Win10StartHit::Rail(item);
        }
    }
    for &(idx, rect) in &layout.search_result_rows {
        if rect.contains(x, y) {
            return Win10StartHit::SearchResult(idx);
        }
    }
    for &(idx, rect) in &layout.all_app_rows {
        if rect.contains(x, y) {
            return Win10StartHit::AllApp(idx);
        }
    }
    for &(idx, rect) in &layout.tile_rects {
        if rect.contains(x, y) {
            return Win10StartHit::LiveTile(idx);
        }
    }
    Win10StartHit::PanelBackground
}

/// Renders the Windows 10 3-column Fluent Start Menu into an `0xAARRGGBB` pixel buffer.
pub fn render_win10_start_rgba32(
    pixels: &mut [u32],
    stride_w: i32,
    stride_h: i32,
    state: &Win10StartMenuState,
    taskbar_h: i32,
) -> Win10StartMenuLayout {
    let layout = compute_win10_start_layout(state, stride_w, stride_h, taskbar_h);
    let mut canvas = Canvas::new(pixels, stride_w, stride_h);

    let (bg, rail_bg, fg, muted, hover_bg, border) = match state.theme {
        ShellThemeMode::Dark => (
            WIN10_DARK_START_BG,
            0xFF17_1717,
            0xFFFF_FFFF,
            0xFFAA_AAAA,
            0x26FF_FFFF,
            0xFF3A_3A3A,
        ),
        ShellThemeMode::Light => (
            WIN10_LIGHT_START_BG,
            0xFFE6_E6E6,
            0xFF1A_1A1A,
            0xFF66_6666,
            0x1F00_0000,
            0xFFCC_CCCC,
        ),
    };

    canvas.fill_rect(layout.panel_rect, bg);
    canvas.stroke_rect(layout.panel_rect, 1, border);
    canvas.fill_rect(layout.left_rail_rect, rail_bg);

    let in_search = state.mode == Win10StartMode::SearchResults || !state.search_query.is_empty();
    if in_search {
        canvas.draw_text(
            layout.panel_rect.x + WIN10_START_LEFT_RAIL_WIDTH + 16,
            layout.panel_rect.y + 16,
            "Best match",
            fg,
            layout.panel_rect.w - 80,
            TextStyle::bold(12.0),
        );
        for &(idx, rect) in &layout.search_result_rows {
            if state.hovered_hit == Win10StartHit::SearchResult(idx) {
                canvas.fill_rect(rect, hover_bg);
            }
            let app = &state.all_apps[idx];
            canvas.draw_app_icon(Rect::new(rect.x + 6, rect.y + 6, 24, 24), app.icon);
            canvas.draw_text(
                rect.x + 38,
                rect.y + (rect.h - 12) / 2,
                &app.label,
                fg,
                rect.w - 44,
                TextStyle::regular(12.0),
            );
        }
    } else {
        // Alphabetical All Apps list (`256px`)
        let mut prev_cat: Option<char> = None;
        for &(idx, rect) in &layout.all_app_rows {
            let app = &state.all_apps[idx];
            if prev_cat != Some(app.category) {
                let mut buf = [0u8; 4];
                let cat_s = app.category.encode_utf8(&mut buf);
                canvas.draw_text(rect.x + 4, rect.y - 16, cat_s, muted, 20, TextStyle::bold(12.0));
                prev_cat = Some(app.category);
            }
            if state.hovered_hit == Win10StartHit::AllApp(idx) {
                canvas.fill_rect(rect, hover_bg);
            }
            canvas.draw_app_icon(Rect::new(rect.x + 4, rect.y + 4, 24, 24), app.icon);
            canvas.draw_text(
                rect.x + 36,
                rect.y + (rect.h - 12) / 2,
                &app.label,
                fg,
                rect.w - 42,
                TextStyle::regular(12.0),
            );
        }

        // Right Live Tiles grid
        canvas.draw_text(
            layout.tiles_rect.x + 12,
            layout.tiles_rect.y + 12,
            "Productivity",
            fg,
            layout.tiles_rect.w - 24,
            TextStyle::bold(12.0),
        );
        for &(idx, rect) in &layout.tile_rects {
            let tile = &state.live_tiles[idx];
            canvas.fill_rect(rect, tile.bg_argb);
            if state.hovered_hit == Win10StartHit::LiveTile(idx) {
                canvas.stroke_rect(rect, 2, 0xCCFF_FFFF);
            } else {
                canvas.stroke_rect(rect, 1, 0x33FF_FFFF);
            }
            let icon_r = Rect::new(rect.x + (rect.w - 32) / 2, rect.y + 22, 32, 32);
            canvas.draw_app_icon(icon_r, tile.icon);
            canvas.draw_text(
                rect.x + 8,
                rect.bottom() - 20,
                &tile.label,
                0xFFFF_FFFF,
                rect.w - 16,
                TextStyle::regular(12.0),
            );
        }
    }

    // Left 48px navigation rail (drawn last so expanded rail overlays cleanly)
    for &(item, rect) in &layout.rail_items {
        if state.hovered_hit == Win10StartHit::Rail(item) {
            canvas.fill_rect(rect, hover_bg);
        }
        let cx = rect.x + WIN10_START_LEFT_RAIL_WIDTH / 2;
        let cy = rect.y + rect.h / 2;
        let label = match item {
            Win10StartRailItem::Hamburger => {
                canvas.fill_rect(Rect::new(cx - 8, cy - 5, 16, 1), fg);
                canvas.fill_rect(Rect::new(cx - 8, cy, 16, 1), fg);
                canvas.fill_rect(Rect::new(cx - 8, cy + 5, 16, 1), fg);
                "START"
            }
            Win10StartRailItem::UserProfile => {
                canvas.draw_user_avatar(cx, cy, WIN10_START_AVATAR_DIAMETER / 2, state.accent_argb);
                state.user_name.as_str()
            }
            Win10StartRailItem::Documents => {
                canvas.stroke_rect(Rect::new(cx - 6, cy - 7, 12, 14), 1, fg);
                "Documents"
            }
            Win10StartRailItem::Pictures => {
                canvas.stroke_rect(Rect::new(cx - 7, cy - 6, 14, 12), 1, fg);
                "Pictures"
            }
            Win10StartRailItem::Settings => {
                canvas.draw_circle_ring(cx, cy, 6, 4, fg);
                "Settings"
            }
            Win10StartRailItem::Power => {
                canvas.draw_power_glyph(cx, cy, fg);
                "Power"
            }
        };
        if state.rail_expanded {
            canvas.draw_text(
                rect.x + WIN10_START_LEFT_RAIL_WIDTH + 4,
                rect.y + (rect.h - 12) / 2,
                label,
                fg,
                rect.w - WIN10_START_LEFT_RAIL_WIDTH - 12,
                TextStyle::regular(12.0),
            );
        }
    }

    layout
}

// ============================================================================
// PART 3: Windows 10 Action Center Flyout
// ============================================================================

/// Quick action toggle in Windows 10 Action Center.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10QuickAction {
    pub id: String,
    pub label: String,
    pub active: bool,
}

/// State for the Windows 10 Action Center side panel.
#[derive(Debug, Clone)]
pub struct Win10ActionCenterState {
    pub theme: ShellThemeMode,
    pub accent_argb: u32,
    pub notifications: Vec<(String, String)>,
    pub quick_actions: Vec<Win10QuickAction>,
}

impl Win10ActionCenterState {
    pub fn default_panel() -> Self {
        Self {
            theme: ShellThemeMode::Dark,
            accent_argb: WIN10_DEFAULT_ACCENT,
            notifications: vec![("Windows Security".into(), "No actions needed.".into())],
            quick_actions: vec![
                Win10QuickAction { id: "wifi".into(), label: "Wi-Fi".into(), active: true },
                Win10QuickAction { id: "bt".into(), label: "Bluetooth".into(), active: false },
                Win10QuickAction { id: "night".into(), label: "Night light".into(), active: false },
                Win10QuickAction { id: "focus".into(), label: "Focus assist".into(), active: false },
                Win10QuickAction { id: "settings".into(), label: "All settings".into(), active: false },
                Win10QuickAction { id: "network".into(), label: "Network".into(), active: true },
            ],
        }
    }
}

/// Computed layout for the Windows 10 Action Center panel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10ActionCenterLayout {
    pub panel_rect: Rect,
    pub quick_action_rects: Vec<(usize, Rect)>,
}

/// Computes layout for the right-docked Windows 10 Action Center (`396px` wide).
pub fn compute_win10_action_center_layout(
    state: &Win10ActionCenterState,
    screen_w: i32,
    screen_h: i32,
    taskbar_h: i32,
) -> Win10ActionCenterLayout {
    let w = 396.min(screen_w);
    let h = (screen_h - taskbar_h).max(200);
    let panel_rect = Rect::new(screen_w - w, 0, w, h);

    let cols = 3;
    let tile_w = (w - 32 - (cols - 1) * 6) / cols;
    let tile_h = 64;
    let rows = ((state.quick_actions.len() as i32) + cols - 1) / cols;
    let base_y = panel_rect.bottom() - 16 - rows * (tile_h + 6);

    let mut quick_action_rects = Vec::with_capacity(state.quick_actions.len());
    for (idx, _) in state.quick_actions.iter().enumerate() {
        let c = (idx as i32) % cols;
        let r = (idx as i32) / cols;
        quick_action_rects.push((
            idx,
            Rect::new(
                panel_rect.x + 16 + c * (tile_w + 6),
                base_y + r * (tile_h + 6),
                tile_w,
                tile_h,
            ),
        ));
    }
    Win10ActionCenterLayout {
        panel_rect,
        quick_action_rects,
    }
}

/// Renders the Windows 10 Action Center panel into an `0xAARRGGBB` pixel buffer.
pub fn render_win10_action_center_rgba32(
    pixels: &mut [u32],
    stride_w: i32,
    stride_h: i32,
    state: &Win10ActionCenterState,
    taskbar_h: i32,
) -> Win10ActionCenterLayout {
    let layout = compute_win10_action_center_layout(state, stride_w, stride_h, taskbar_h);
    let mut canvas = Canvas::new(pixels, stride_w, stride_h);
    let (bg, tile_bg, fg) = match state.theme {
        ShellThemeMode::Dark => (0xF51F_1F1F, 0xFF33_3333, 0xFFFF_FFFF),
        ShellThemeMode::Light => (0xF5F2_F2F2, 0xFFE0_E0E0, 0xFF1A_1A1A),
    };
    canvas.fill_rect(layout.panel_rect, bg);
    canvas.stroke_rect(layout.panel_rect, 1, 0xFF3A_3A3A);
    canvas.draw_text(
        layout.panel_rect.x + 16,
        layout.panel_rect.y + 16,
        "Action Center",
        fg,
        layout.panel_rect.w - 32,
        TextStyle::bold(13.0),
    );
    for (i, (title, body)) in state.notifications.iter().enumerate() {
        let nr = Rect::new(
            layout.panel_rect.x + 16,
            layout.panel_rect.y + 44 + (i as i32) * 60,
            layout.panel_rect.w - 32,
            52,
        );
        canvas.fill_rect(nr, tile_bg);
        canvas.draw_text(nr.x + 10, nr.y + 8, title, fg, nr.w - 20, TextStyle::bold(12.0));
        canvas.draw_text(
            nr.x + 10,
            nr.y + 26,
            body,
            0xFFAA_AAAA,
            nr.w - 20,
            TextStyle::regular(11.0),
        );
    }
    for &(idx, rect) in &layout.quick_action_rects {
        let qa = &state.quick_actions[idx];
        canvas.fill_rect(rect, if qa.active { state.accent_argb } else { tile_bg });
        canvas.draw_text(
            rect.x + 8,
            rect.bottom() - 18,
            &qa.label,
            fg,
            rect.w - 16,
            TextStyle::regular(11.0),
        );
    }
    layout
}

// ============================================================================
// PART 4: Windows 11 Centered 48px Taskbar (`explorer.exe` 0x14005c520 / Taskbar.View.dll)
// ============================================================================

/// Taskbar icon alignment mode on Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win11TaskbarAlignment {
    Center,
    Left,
}

/// Configuration for the Windows 11 `48px` Centered Taskbar.
#[derive(Debug, Clone)]
pub struct Win11TaskbarConfig {
    pub screen_w: i32,
    pub screen_h: i32,
    pub dpi: i32,
    pub theme: ShellThemeMode,
    pub alignment: Win11TaskbarAlignment,
    pub accent_argb: u32,
    pub start_open: bool,
    pub quick_settings_open: bool,
    pub notifications_open: bool,
    pub has_unread_notifications: bool,
    pub time_text: String,
    pub date_text: String,
    pub items: Vec<TaskbarAppItem>,
}

impl Win11TaskbarConfig {
    pub fn default_1080p() -> Self {
        Self {
            screen_w: 1920,
            screen_h: 1080,
            dpi: WIN10_BASE_DPI,
            theme: ShellThemeMode::Light,
            alignment: Win11TaskbarAlignment::Center,
            accent_argb: WIN11_PILL_ACTIVE_COLOR,
            start_open: false,
            quick_settings_open: false,
            notifications_open: false,
            has_unread_notifications: true,
            time_text: "12:00 PM".to_string(),
            date_text: "12/13/2026".to_string(),
            items: vec![
                TaskbarAppItem::new("explorer", "File Explorer", ShellAppIcon::FileExplorer, TaskbarAppState::RunningActive),
                TaskbarAppItem::new("edge", "Microsoft Edge", ShellAppIcon::Edge, TaskbarAppState::RunningInactive),
                TaskbarAppItem::new("store", "Microsoft Store", ShellAppIcon::Store, TaskbarAppState::Pinned),
                TaskbarAppItem::new("terminal", "Terminal", ShellAppIcon::Terminal, TaskbarAppState::RunningInactive),
            ],
        }
    }
}

/// Layout of a single `40x40` rounded (`4px`) icon slot on the Windows 11 Taskbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win11TaskbarSlotLayout {
    pub slot_rect: Rect,
    pub icon_rect: Rect,
    /// `16x3px` active pill or `6x3px` muted inactive pill centered near bottom of slot.
    pub pill_rect: Option<Rect>,
}

/// Complete computed geometry for the Windows 11 `48px` Taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11TaskbarLayout {
    pub bar_rect: Rect,
    pub center_group_rect: Rect,
    pub start_slot_rect: Rect,
    pub search_slot_rect: Rect,
    pub task_view_slot_rect: Rect,
    pub app_slots: Vec<Win11TaskbarSlotLayout>,
    pub tray_chevron_rect: Rect,
    pub quick_settings_pill_rect: Rect,
    pub clock_bell_pill_rect: Rect,
    pub show_desktop_rect: Rect,
}

/// Hit-test target on the Windows 11 Taskbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win11TaskbarHit {
    None,
    StartButton,
    SearchButton,
    TaskViewButton,
    AppSlot(usize),
    TrayChevron,
    QuickSettingsPill,
    ClockAndBell,
    ShowDesktop,
    BarBackground,
}

/// Computes the Windows 11 `6x3px` inactive vs `16x3px` active pill rect inside a `40x40` slot.
pub const fn win11_compute_pill_rect(slot_rect: Rect, state: TaskbarAppState, dpi: i32) -> Option<Rect> {
    let pill_w = match state {
        TaskbarAppState::Pinned => return None,
        TaskbarAppState::RunningActive => scale_by_dpi(WIN11_PILL_ACTIVE_WIDTH, dpi),
        TaskbarAppState::RunningInactive | TaskbarAppState::Flashing => {
            scale_by_dpi(WIN11_PILL_INACTIVE_WIDTH, dpi)
        }
    };
    let pill_h = scale_by_dpi(WIN11_PILL_HEIGHT, dpi);
    let px = slot_rect.x + (slot_rect.w - pill_w) / 2;
    let py = slot_rect.bottom() - pill_h - 1;
    Some(Rect::new(px, py, pill_w, pill_h))
}

/// Computes the complete Windows 11 `48px` Taskbar layout.
pub fn compute_win11_taskbar_layout(cfg: &Win11TaskbarConfig) -> Win11TaskbarLayout {
    let dpi = if cfg.dpi <= 0 { WIN10_BASE_DPI } else { cfg.dpi };
    let bar_h = scale_by_dpi(WIN11_TASKBAR_HEIGHT, dpi);
    let bar_y = cfg.screen_h - bar_h;
    let bar_rect = Rect::new(0, bar_y, cfg.screen_w, bar_h);

    let slot_sz = scale_by_dpi(WIN11_ICON_SLOT_SIZE, dpi);
    let slot_gap = scale_by_dpi(WIN11_ICON_SLOT_GAP, dpi);
    let icon_sz = scale_by_dpi(WIN11_ICON_SIZE, dpi);
    let slot_y = bar_y + (bar_h - slot_sz) / 2;

    // 3 system slots (Start, Search, Task View) + app items
    let total_slots = 3 + cfg.items.len() as i32;
    let group_w = total_slots * slot_sz + (total_slots - 1).max(0) * slot_gap;
    let group_x = match cfg.alignment {
        Win11TaskbarAlignment::Center => ((cfg.screen_w - group_w) / 2).max(12),
        Win11TaskbarAlignment::Left => 12,
    };
    let center_group_rect = Rect::new(group_x, slot_y, group_w, slot_sz);

    let mut x = group_x;
    let start_slot_rect = Rect::new(x, slot_y, slot_sz, slot_sz);
    x += slot_sz + slot_gap;
    let search_slot_rect = Rect::new(x, slot_y, slot_sz, slot_sz);
    x += slot_sz + slot_gap;
    let task_view_slot_rect = Rect::new(x, slot_y, slot_sz, slot_sz);
    x += slot_sz + slot_gap;

    let mut app_slots = Vec::with_capacity(cfg.items.len());
    for item in &cfg.items {
        let slot_rect = Rect::new(x, slot_y, slot_sz, slot_sz);
        let icon_rect = Rect::new(
            slot_rect.x + (slot_rect.w - icon_sz) / 2,
            slot_rect.y + (slot_rect.h - icon_sz) / 2,
            icon_sz,
            icon_sz,
        );
        let pill_rect = win11_compute_pill_rect(slot_rect, item.state, dpi);
        app_slots.push(Win11TaskbarSlotLayout {
            slot_rect,
            icon_rect,
            pill_rect,
        });
        x += slot_sz + slot_gap;
    }

    // Bottom-right system tray pills
    let show_desktop_w = scale_by_dpi(6, dpi);
    let clock_bell_w = scale_by_dpi(WIN11_CLOCK_BELL_PILL_WIDTH, dpi);
    let qs_pill_w = scale_by_dpi(WIN11_QUICK_SETTINGS_PILL_WIDTH, dpi);
    let chevron_w = scale_by_dpi(28, dpi);

    let mut rx = cfg.screen_w;
    rx -= show_desktop_w;
    let show_desktop_rect = Rect::new(rx, bar_y, show_desktop_w, bar_h);

    rx -= clock_bell_w + 4;
    let clock_bell_pill_rect = Rect::new(rx, slot_y, clock_bell_w, slot_sz);

    rx -= qs_pill_w + 4;
    let quick_settings_pill_rect = Rect::new(rx, slot_y, qs_pill_w, slot_sz);

    rx -= chevron_w + 4;
    let tray_chevron_rect = Rect::new(rx, slot_y, chevron_w, slot_sz);

    Win11TaskbarLayout {
        bar_rect,
        center_group_rect,
        start_slot_rect,
        search_slot_rect,
        task_view_slot_rect,
        app_slots,
        tray_chevron_rect,
        quick_settings_pill_rect,
        clock_bell_pill_rect,
        show_desktop_rect,
    }
}

/// Hit-tests a pointer coordinate against a Windows 11 Taskbar layout.
pub fn hit_test_win11_taskbar(layout: &Win11TaskbarLayout, x: i32, y: i32) -> Win11TaskbarHit {
    if !layout.bar_rect.contains(x, y) {
        return Win11TaskbarHit::None;
    }
    if layout.start_slot_rect.contains(x, y) {
        return Win11TaskbarHit::StartButton;
    }
    if layout.search_slot_rect.contains(x, y) {
        return Win11TaskbarHit::SearchButton;
    }
    if layout.task_view_slot_rect.contains(x, y) {
        return Win11TaskbarHit::TaskViewButton;
    }
    for (idx, slot) in layout.app_slots.iter().enumerate() {
        if slot.slot_rect.contains(x, y) {
            return Win11TaskbarHit::AppSlot(idx);
        }
    }
    if layout.show_desktop_rect.contains(x, y) {
        return Win11TaskbarHit::ShowDesktop;
    }
    if layout.clock_bell_pill_rect.contains(x, y) {
        return Win11TaskbarHit::ClockAndBell;
    }
    if layout.quick_settings_pill_rect.contains(x, y) {
        return Win11TaskbarHit::QuickSettingsPill;
    }
    if layout.tray_chevron_rect.contains(x, y) {
        return Win11TaskbarHit::TrayChevron;
    }
    Win11TaskbarHit::BarBackground
}

/// Renders the Windows 11 `48px` Centered Taskbar into an `0xAARRGGBB` pixel buffer.
pub fn render_win11_taskbar_rgba32(
    pixels: &mut [u32],
    stride_w: i32,
    stride_h: i32,
    cfg: &Win11TaskbarConfig,
) -> Win11TaskbarLayout {
    let layout = compute_win11_taskbar_layout(cfg);
    let mut canvas = Canvas::new(pixels, stride_w, stride_h);

    let (bar_bg, top_border, fg, slot_hover, slot_active, active_pill, inactive_pill) =
        match cfg.theme {
            ShellThemeMode::Light => (
                WIN11_TASKBAR_LIGHT_MICA_BG,
                WIN11_TASKBAR_LIGHT_BORDER,
                0xFF1A_1A1A,
                0xB3FF_FFFF,
                0xE6FF_FFFF,
                WIN11_PILL_ACTIVE_COLOR,
                WIN11_PILL_INACTIVE_COLOR_LIGHT,
            ),
            ShellThemeMode::Dark => (
                WIN11_TASKBAR_DARK_ACRYLIC_BG,
                WIN11_TASKBAR_DARK_BORDER,
                0xFFFF_FFFF,
                0x1FFF_FFFF,
                0x2EFF_FFFF,
                WIN11_PILL_ACTIVE_COLOR_DARK,
                WIN11_PILL_INACTIVE_COLOR_DARK,
            ),
        };

    canvas.fill_rect(layout.bar_rect, bar_bg);
    canvas.fill_rect(Rect::new(0, layout.bar_rect.y, layout.bar_rect.w, 1), top_border);

    // Start slot (`40x40`, `radius=4px`)
    if cfg.start_open {
        canvas.fill_rounded_rect(layout.start_slot_rect, WIN11_ICON_SLOT_RADIUS, slot_active);
    }
    canvas.draw_win11_flag(layout.start_slot_rect);

    // Search slot
    canvas.draw_search_glyph(
        layout.search_slot_rect.x + layout.search_slot_rect.w / 2,
        layout.search_slot_rect.y + layout.search_slot_rect.h / 2,
        fg,
    );

    // Task View slot
    let tv_cx = layout.task_view_slot_rect.x + layout.task_view_slot_rect.w / 2;
    let tv_cy = layout.task_view_slot_rect.y + layout.task_view_slot_rect.h / 2;
    canvas.fill_rounded_rect(Rect::new(tv_cx - 8, tv_cy - 5, 10, 10), 2, 0xFF55_5555);
    canvas.fill_rounded_rect(Rect::new(tv_cx - 2, tv_cy - 3, 10, 10), 2, 0xFF88_8888);

    // Centered app slots (`40x40`, `radius=4px`) + `6x3px` / `16x3px` indicator pills
    for (idx, slot) in layout.app_slots.iter().enumerate() {
        let item = &cfg.items[idx];
        if item.state == TaskbarAppState::RunningActive {
            canvas.fill_rounded_rect(slot.slot_rect, WIN11_ICON_SLOT_RADIUS, slot_active);
            canvas.stroke_rounded_rect(slot.slot_rect, WIN11_ICON_SLOT_RADIUS, 0x2200_0000);
        } else if item.hover {
            canvas.fill_rounded_rect(slot.slot_rect, WIN11_ICON_SLOT_RADIUS, slot_hover);
        }
        canvas.draw_app_icon(slot.icon_rect, item.icon);
        if let Some(pill) = slot.pill_rect {
            let pill_col = if item.state == TaskbarAppState::RunningActive {
                active_pill
            } else {
                inactive_pill
            };
            canvas.fill_rounded_rect(pill, 1, pill_col);
        }
    }

    // Tray chevron
    canvas.draw_text_centered(layout.tray_chevron_rect, "^", fg, TextStyle::regular(11.0));

    // Unified `Network + Volume` Quick Settings pill
    if cfg.quick_settings_open {
        canvas.fill_rounded_rect(
            layout.quick_settings_pill_rect,
            WIN11_ICON_SLOT_RADIUS,
            slot_active,
        );
    }
    let qx = layout.quick_settings_pill_rect.x + 12;
    let qy = layout.quick_settings_pill_rect.y + layout.quick_settings_pill_rect.h / 2;
    // Wi-Fi / Network arcs
    for i in 0..4 {
        let h = 3 + i * 2;
        canvas.fill_rect(Rect::new(qx + i * 4, qy + 5 - h, 2, h), fg);
    }
    // Volume speaker
    let vx = qx + 28;
    canvas.fill_rect(Rect::new(vx, qy - 2, 3, 5), fg);
    canvas.fill_rect(Rect::new(vx + 3, qy - 4, 3, 9), fg);
    canvas.fill_rect(Rect::new(vx + 8, qy - 3, 1, 7), fg);
    canvas.fill_rect(Rect::new(vx + 11, qy - 5, 1, 11), fg);

    // 2-line clock + notification bell
    if cfg.notifications_open {
        canvas.fill_rounded_rect(
            layout.clock_bell_pill_rect,
            WIN11_ICON_SLOT_RADIUS,
            slot_active,
        );
    }
    let clock_text_w = layout.clock_bell_pill_rect.w - 22;
    let line1 = Rect::new(
        layout.clock_bell_pill_rect.x + 2,
        layout.clock_bell_pill_rect.y + 6,
        clock_text_w,
        12,
    );
    let line2 = Rect::new(
        layout.clock_bell_pill_rect.x + 2,
        layout.clock_bell_pill_rect.y + 21,
        clock_text_w,
        12,
    );
    canvas.draw_text_centered(line1, &cfg.time_text, fg, TextStyle::regular(11.0));
    canvas.draw_text_centered(line2, &cfg.date_text, fg, TextStyle::regular(11.0));
    // Notification bell glyph
    let bell_cx = layout.clock_bell_pill_rect.right() - 12;
    let bell_cy = layout.clock_bell_pill_rect.y + layout.clock_bell_pill_rect.h / 2;
    canvas.fill_rounded_rect(Rect::new(bell_cx - 4, bell_cy - 5, 8, 8), 3, fg);
    canvas.fill_rect(Rect::new(bell_cx - 6, bell_cy + 2, 12, 2), fg);
    if cfg.has_unread_notifications {
        canvas.fill_circle(bell_cx + 4, bell_cy - 5, 3, active_pill);
    }

    layout
}

// ============================================================================
// PART 5: Windows 11 Floating Centered 640x700 Mica Start Menu (DWMWCP_ROUND)
// ============================================================================

/// Active page in the Windows 11 Start Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win11StartView {
    Pinned,
    AllApps,
    SearchResults,
}

/// Pinned app icon entry in the Windows 11 6-column grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11PinnedApp {
    pub id: String,
    pub label: String,
    pub icon: ShellAppIcon,
}

/// Recommended recent file/app entry in the Windows 11 2-column grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11RecommendedItem {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub icon: ShellAppIcon,
}

/// Hit-test target inside the Windows 11 Start Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win11StartHit {
    None,
    SearchPill,
    AllAppsToggle,
    PinnedApp(usize),
    RecommendedItem(usize),
    AllAppRow(usize),
    UserProfile,
    PowerButton,
    PanelBackground,
}

/// Interactive state for the Windows 11 floating centered Start Menu.
#[derive(Debug, Clone)]
pub struct Win11StartMenuState {
    pub theme: ShellThemeMode,
    pub accent_argb: u32,
    pub user_name: String,
    pub view: Win11StartView,
    pub search_query: String,
    pub pinned_apps: Vec<Win11PinnedApp>,
    pub recommended_items: Vec<Win11RecommendedItem>,
    pub all_apps: Vec<Win10AppEntry>,
    pub hovered_hit: Win11StartHit,
}

impl Win11StartMenuState {
    /// Builds the authentic Windows 11 floating centered `640x700` Mica Start Menu.
    pub fn default_mica() -> Self {
        let pinned_apps = vec![
            Win11PinnedApp { id: "edge".into(), label: "Edge".into(), icon: ShellAppIcon::Edge },
            Win11PinnedApp { id: "explorer".into(), label: "Explorer".into(), icon: ShellAppIcon::FileExplorer },
            Win11PinnedApp { id: "settings".into(), label: "Settings".into(), icon: ShellAppIcon::Settings },
            Win11PinnedApp { id: "calc".into(), label: "Calculator".into(), icon: ShellAppIcon::Calculator },
            Win11PinnedApp { id: "paint".into(), label: "Paint".into(), icon: ShellAppIcon::Paint },
            Win11PinnedApp { id: "notepad".into(), label: "Notepad".into(), icon: ShellAppIcon::Notepad },
            Win11PinnedApp { id: "taskmgr".into(), label: "Task Mgr".into(), icon: ShellAppIcon::TaskManager },
            Win11PinnedApp { id: "cmd".into(), label: "CMD".into(), icon: ShellAppIcon::CommandPrompt },
            Win11PinnedApp { id: "powershell".into(), label: "PowerShell".into(), icon: ShellAppIcon::PowerShell },
            Win11PinnedApp { id: "store".into(), label: "Store".into(), icon: ShellAppIcon::Store },
            Win11PinnedApp { id: "mail".into(), label: "Mail".into(), icon: ShellAppIcon::Mail },
            Win11PinnedApp { id: "photos".into(), label: "Photos".into(), icon: ShellAppIcon::Photos },
            Win11PinnedApp { id: "terminal".into(), label: "Terminal".into(), icon: ShellAppIcon::Terminal },
            Win11PinnedApp { id: "clock".into(), label: "Clock".into(), icon: ShellAppIcon::Clock },
            Win11PinnedApp { id: "snip".into(), label: "Snipping".into(), icon: ShellAppIcon::SnippingTool },
            Win11PinnedApp { id: "weather".into(), label: "Weather".into(), icon: ShellAppIcon::Weather },
            Win11PinnedApp { id: "calendar".into(), label: "Calendar".into(), icon: ShellAppIcon::Calendar },
            Win11PinnedApp { id: "music".into(), label: "Media".into(), icon: ShellAppIcon::Music },
        ];

        let recommended_items = vec![
            Win11RecommendedItem { id: "rec1".into(), title: "Notes.txt".into(), subtitle: "Recently opened".into(), icon: ShellAppIcon::Notepad },
            Win11RecommendedItem { id: "rec2".into(), title: "Project Plan.docx".into(), subtitle: "2h ago".into(), icon: ShellAppIcon::Document },
            Win11RecommendedItem { id: "rec3".into(), title: "Terminal".into(), subtitle: "Recently added".into(), icon: ShellAppIcon::Terminal },
            Win11RecommendedItem { id: "rec4".into(), title: "Screenshot.png".into(), subtitle: "Yesterday".into(), icon: ShellAppIcon::Photos },
            Win11RecommendedItem { id: "rec5".into(), title: "Calculator".into(), subtitle: "Frequently used".into(), icon: ShellAppIcon::Calculator },
            Win11RecommendedItem { id: "rec6".into(), title: "Settings".into(), subtitle: "System".into(), icon: ShellAppIcon::Settings },
        ];

        let all_apps = Win10StartMenuState::default_fluent().all_apps;

        Self {
            theme: ShellThemeMode::Light,
            accent_argb: WIN11_PILL_ACTIVE_COLOR,
            user_name: MODERN_SHELL_USER_NAME.to_string(),
            view: Win11StartView::Pinned,
            search_query: String::new(),
            pinned_apps,
            recommended_items,
            all_apps,
            hovered_hit: Win11StartHit::None,
        }
    }

    /// Toggles between `Pinned` and `AllApps`.
    pub fn toggle_all_apps(&mut self) {
        self.view = match self.view {
            Win11StartView::AllApps => Win11StartView::Pinned,
            _ => Win11StartView::AllApps,
        };
    }

    /// Returns filtered indices into `all_apps` for live search.
    pub fn filtered_app_indices(&self) -> Vec<usize> {
        let needle = self.search_query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return (0..self.all_apps.len()).collect();
        }
        self.all_apps
            .iter()
            .enumerate()
            .filter(|(_, a)| {
                a.label.to_ascii_lowercase().contains(&needle)
                    || a.id.to_ascii_lowercase().contains(&needle)
            })
            .map(|(i, _)| i)
            .collect()
    }
}

/// Computed layout for the Windows 11 floating `640x700` Start Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11StartMenuLayout {
    pub panel_rect: Rect,
    pub corner_radius: i32,
    pub float_gap: i32,
    pub search_pill_rect: Rect,
    pub all_apps_toggle_rect: Rect,
    pub pinned_slots: Vec<(usize, Rect)>,
    pub recommended_slots: Vec<(usize, Rect)>,
    pub all_app_rows: Vec<(usize, Rect)>,
    pub footer_rect: Rect,
    pub user_profile_rect: Rect,
    pub power_button_rect: Rect,
}

/// Computes the Windows 11 floating centered Start Menu layout (`640x700`, `radius=8px`, `12px` above `48px` taskbar).
pub fn compute_win11_start_layout(
    state: &Win11StartMenuState,
    screen_w: i32,
    screen_h: i32,
    alignment: Win11TaskbarAlignment,
) -> Win11StartMenuLayout {
    let w = WIN11_START_WIDTH.min((screen_w - 16).max(320));
    let max_h = (screen_h - WIN11_TASKBAR_HEIGHT - WIN11_START_FLOAT_GAP - 8).max(320);
    let h = WIN11_START_HEIGHT.min(max_h);
    let x = match alignment {
        Win11TaskbarAlignment::Center => (screen_w - w) / 2,
        Win11TaskbarAlignment::Left => WIN11_START_FLOAT_GAP,
    };
    let y = screen_h - WIN11_TASKBAR_HEIGHT - WIN11_START_FLOAT_GAP - h;
    let panel_rect = Rect::new(x, y, w, h);

    let pad = 32;
    let search_pill_rect = Rect::new(panel_rect.x + pad, panel_rect.y + 28, panel_rect.w - 2 * pad, 36);
    let all_apps_toggle_rect = Rect::new(panel_rect.right() - pad - 96, panel_rect.y + 84, 96, 26);

    let footer_rect = Rect::new(
        panel_rect.x,
        panel_rect.bottom() - WIN11_START_FOOTER_HEIGHT,
        panel_rect.w,
        WIN11_START_FOOTER_HEIGHT,
    );
    let user_profile_rect = Rect::new(footer_rect.x + 48, footer_rect.y + 12, 180, 40);
    let power_button_rect = Rect::new(footer_rect.right() - 48 - 40, footer_rect.y + 12, 40, 40);

    let mut pinned_slots = Vec::new();
    let mut recommended_slots = Vec::new();
    let mut all_app_rows = Vec::new();

    let effective_view = if !state.search_query.is_empty() {
        Win11StartView::SearchResults
    } else {
        state.view
    };

    match effective_view {
        Win11StartView::Pinned => {
            // 6-column Pinned grid
            let grid_w = panel_rect.w - 2 * pad;
            let cell_w = grid_w / (WIN11_START_PINNED_COLS as i32);
            let cell_h = 84;
            let grid_y = panel_rect.y + 120;
            for (idx, _) in state.pinned_apps.iter().enumerate().take(18) {
                let col = (idx % WIN11_START_PINNED_COLS) as i32;
                let row = (idx / WIN11_START_PINNED_COLS) as i32;
                pinned_slots.push((
                    idx,
                    Rect::new(panel_rect.x + pad + col * cell_w, grid_y + row * cell_h, cell_w, cell_h),
                ));
            }

            // 2-column Recommended grid
            let rec_y = grid_y + 3 * cell_h + 44;
            let rec_col_w = (grid_w - 16) / (WIN11_START_RECOMMENDED_COLS as i32);
            let rec_row_h = 54;
            for (idx, _) in state.recommended_items.iter().enumerate().take(6) {
                let col = (idx % WIN11_START_RECOMMENDED_COLS) as i32;
                let row = (idx / WIN11_START_RECOMMENDED_COLS) as i32;
                let ry = rec_y + row * rec_row_h;
                if ry + rec_row_h > footer_rect.y - 8 {
                    break;
                }
                recommended_slots.push((
                    idx,
                    Rect::new(
                        panel_rect.x + pad + col * (rec_col_w + 16),
                        ry,
                        rec_col_w,
                        rec_row_h - 4,
                    ),
                ));
            }
        }
        Win11StartView::AllApps | Win11StartView::SearchResults => {
            let mut ry = panel_rect.y + 124;
            for idx in state.filtered_app_indices() {
                if ry + 36 > footer_rect.y - 12 {
                    break;
                }
                all_app_rows.push((
                    idx,
                    Rect::new(panel_rect.x + pad, ry, panel_rect.w - 2 * pad, 36),
                ));
                ry += 40;
            }
        }
    }

    Win11StartMenuLayout {
        panel_rect,
        corner_radius: WIN11_START_CORNER_RADIUS,
        float_gap: WIN11_START_FLOAT_GAP,
        search_pill_rect,
        all_apps_toggle_rect,
        pinned_slots,
        recommended_slots,
        all_app_rows,
        footer_rect,
        user_profile_rect,
        power_button_rect,
    }
}

/// Hit-tests a pointer coordinate against the Windows 11 Start Menu layout.
pub fn hit_test_win11_start(layout: &Win11StartMenuLayout, x: i32, y: i32) -> Win11StartHit {
    if !layout.panel_rect.contains(x, y) {
        return Win11StartHit::None;
    }
    if layout.search_pill_rect.contains(x, y) {
        return Win11StartHit::SearchPill;
    }
    if layout.all_apps_toggle_rect.contains(x, y) {
        return Win11StartHit::AllAppsToggle;
    }
    if layout.user_profile_rect.contains(x, y) {
        return Win11StartHit::UserProfile;
    }
    if layout.power_button_rect.contains(x, y) {
        return Win11StartHit::PowerButton;
    }
    for &(idx, rect) in &layout.pinned_slots {
        if rect.contains(x, y) {
            return Win11StartHit::PinnedApp(idx);
        }
    }
    for &(idx, rect) in &layout.recommended_slots {
        if rect.contains(x, y) {
            return Win11StartHit::RecommendedItem(idx);
        }
    }
    for &(idx, rect) in &layout.all_app_rows {
        if rect.contains(x, y) {
            return Win11StartHit::AllAppRow(idx);
        }
    }
    Win11StartHit::PanelBackground
}

/// Renders the Windows 11 floating centered `640x700` Mica Start Menu into an `0xAARRGGBB` buffer.
pub fn render_win11_start_rgba32(
    pixels: &mut [u32],
    stride_w: i32,
    stride_h: i32,
    state: &Win11StartMenuState,
    alignment: Win11TaskbarAlignment,
) -> Win11StartMenuLayout {
    let layout = compute_win11_start_layout(state, stride_w, stride_h, alignment);
    let mut canvas = Canvas::new(pixels, stride_w, stride_h);

    let (mica_bg, footer_bg, pill_bg, border, fg, muted, hover_bg) = match state.theme {
        ShellThemeMode::Light => (
            0xF5F3_F3F3,
            0xF5EA_EAEA,
            0xFFFF_FFFF,
            0xFFDC_DCDC,
            0xFF1A_1A1A,
            0xFF60_6060,
            0x1400_0000,
        ),
        ShellThemeMode::Dark => (
            0xF524_2424,
            0xF51C_1C1C,
            0xFF1F_1F1F,
            0xFF3A_3A3A,
            0xFFFF_FFFF,
            0xFFAA_AAAA,
            0x1AFF_FFFF,
        ),
    };

    // Floating rounded Mica surface (`radius=8px`, `DWMWCP_ROUND`)
    canvas.fill_rounded_rect(layout.panel_rect, layout.corner_radius, mica_bg);
    canvas.stroke_rounded_rect(layout.panel_rect, layout.corner_radius, border);

    // Top rounded search pill
    canvas.fill_rounded_rect(layout.search_pill_rect, 18, pill_bg);
    canvas.stroke_rounded_rect(layout.search_pill_rect, 18, border);
    canvas.draw_search_glyph(
        layout.search_pill_rect.x + 18,
        layout.search_pill_rect.y + layout.search_pill_rect.h / 2,
        muted,
    );
    let search_text = if state.search_query.is_empty() {
        WIN11_START_SEARCH_PLACEHOLDER
    } else {
        state.search_query.as_str()
    };
    canvas.draw_text(
        layout.search_pill_rect.x + 36,
        layout.search_pill_rect.y + (layout.search_pill_rect.h - 12) / 2,
        search_text,
        if state.search_query.is_empty() { muted } else { fg },
        layout.search_pill_rect.w - 48,
        TextStyle::regular(12.0),
    );

    // Section header + `All apps >` toggle button
    let effective_view = if !state.search_query.is_empty() {
        Win11StartView::SearchResults
    } else {
        state.view
    };
    let (header_title, toggle_label) = match effective_view {
        Win11StartView::Pinned => ("Pinned", "All apps >"),
        Win11StartView::AllApps => ("All apps", "< Back"),
        Win11StartView::SearchResults => ("Search results", "< Back"),
    };
    canvas.draw_text(
        layout.panel_rect.x + 36,
        layout.all_apps_toggle_rect.y + (layout.all_apps_toggle_rect.h - 13) / 2,
        header_title,
        fg,
        200,
        TextStyle::bold(13.0),
    );
    canvas.fill_rounded_rect(layout.all_apps_toggle_rect, 4, pill_bg);
    canvas.stroke_rounded_rect(layout.all_apps_toggle_rect, 4, border);
    canvas.draw_text_centered(
        layout.all_apps_toggle_rect,
        toggle_label,
        fg,
        TextStyle::regular(11.0),
    );

    if effective_view == Win11StartView::Pinned {
        // 6-column Pinned icon grid
        for &(idx, rect) in &layout.pinned_slots {
            if state.hovered_hit == Win11StartHit::PinnedApp(idx) {
                canvas.fill_rounded_rect(rect.inset(2, 2), 4, hover_bg);
            }
            let app = &state.pinned_apps[idx];
            let icon_r = Rect::new(rect.x + (rect.w - 32) / 2, rect.y + 12, 32, 32);
            canvas.draw_app_icon(icon_r, app.icon);
            let label_r = Rect::new(rect.x + 4, rect.y + 52, rect.w - 8, 16);
            canvas.draw_text_centered(label_r, &app.label, fg, TextStyle::regular(11.0));
        }

        // 2-column Recommended header and items
        if let Some(&(_, first_rec)) = layout.recommended_slots.first() {
            canvas.draw_text(
                layout.panel_rect.x + 36,
                first_rec.y - 24,
                "Recommended",
                fg,
                200,
                TextStyle::bold(13.0),
            );
        }
        for &(idx, rect) in &layout.recommended_slots {
            if state.hovered_hit == Win11StartHit::RecommendedItem(idx) {
                canvas.fill_rounded_rect(rect, 4, hover_bg);
            }
            let rec = &state.recommended_items[idx];
            canvas.draw_app_icon(Rect::new(rect.x + 8, rect.y + 9, 28, 28), rec.icon);
            canvas.draw_text(
                rect.x + 44,
                rect.y + 8,
                &rec.title,
                fg,
                rect.w - 52,
                TextStyle::bold(12.0),
            );
            canvas.draw_text(
                rect.x + 44,
                rect.y + 24,
                &rec.subtitle,
                muted,
                rect.w - 52,
                TextStyle::regular(11.0),
            );
        }
    } else {
        for &(idx, rect) in &layout.all_app_rows {
            if state.hovered_hit == Win11StartHit::AllAppRow(idx) {
                canvas.fill_rounded_rect(rect, 4, hover_bg);
            }
            let app = &state.all_apps[idx];
            canvas.draw_app_icon(Rect::new(rect.x + 8, rect.y + 6, 24, 24), app.icon);
            canvas.draw_text(
                rect.x + 42,
                rect.y + (rect.h - 12) / 2,
                &app.label,
                fg,
                rect.w - 50,
                TextStyle::regular(12.0),
            );
        }
    }

    // Bottom footer bar with Darcy Reed circular avatar + Power button
    canvas.fill_rect(
        Rect::new(layout.footer_rect.x + 1, layout.footer_rect.y, layout.footer_rect.w - 2, layout.footer_rect.h - 4),
        footer_bg,
    );
    canvas.fill_rect(
        Rect::new(layout.footer_rect.x + 1, layout.footer_rect.y, layout.footer_rect.w - 2, 1),
        border,
    );
    if state.hovered_hit == Win11StartHit::UserProfile {
        canvas.fill_rounded_rect(layout.user_profile_rect, 4, hover_bg);
    }
    canvas.draw_user_avatar(
        layout.user_profile_rect.x + 20,
        layout.user_profile_rect.y + 20,
        14,
        state.accent_argb,
    );
    canvas.draw_text(
        layout.user_profile_rect.x + 42,
        layout.user_profile_rect.y + (layout.user_profile_rect.h - 12) / 2,
        &state.user_name,
        fg,
        layout.user_profile_rect.w - 48,
        TextStyle::regular(12.0),
    );

    if state.hovered_hit == Win11StartHit::PowerButton {
        canvas.fill_rounded_rect(layout.power_button_rect, 4, hover_bg);
    }
    canvas.draw_power_glyph(
        layout.power_button_rect.x + layout.power_button_rect.w / 2,
        layout.power_button_rect.y + layout.power_button_rect.h / 2,
        fg,
    );

    layout
}

// ============================================================================
// PART 6: Windows 11 Quick Settings Flyout (`360x320`, `radius=8px`, `12px` float)
// ============================================================================

/// State for the Windows 11 Quick Settings flyout opened from the `Network + Volume` pill.
#[derive(Debug, Clone)]
pub struct Win11QuickSettingsState {
    pub theme: ShellThemeMode,
    pub accent_argb: u32,
    pub tiles: Vec<Win10QuickAction>,
    pub brightness_pct: u8,
    pub volume_pct: u8,
}

impl Win11QuickSettingsState {
    pub fn default_flyout() -> Self {
        Self {
            theme: ShellThemeMode::Light,
            accent_argb: WIN11_PILL_ACTIVE_COLOR,
            tiles: vec![
                Win10QuickAction { id: "wifi".into(), label: "Wi-Fi".into(), active: true },
                Win10QuickAction { id: "bt".into(), label: "Bluetooth".into(), active: true },
                Win10QuickAction { id: "airplane".into(), label: "Airplane".into(), active: false },
                Win10QuickAction { id: "battery".into(), label: "Energy".into(), active: false },
                Win10QuickAction { id: "night".into(), label: "Night light".into(), active: false },
                Win10QuickAction { id: "access".into(), label: "Access".into(), active: false },
            ],
            brightness_pct: 80,
            volume_pct: 65,
        }
    }
}

/// Computed layout for the Windows 11 Quick Settings flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11QuickSettingsLayout {
    pub panel_rect: Rect,
    pub corner_radius: i32,
    pub tile_rects: Vec<(usize, Rect)>,
    pub brightness_bar_rect: Rect,
    pub volume_bar_rect: Rect,
}

/// Computes the Windows 11 Quick Settings flyout layout anchored bottom-right `12px` above the `48px` taskbar.
pub fn compute_win11_quick_settings_layout(
    state: &Win11QuickSettingsState,
    screen_w: i32,
    screen_h: i32,
) -> Win11QuickSettingsLayout {
    let w = WIN11_QUICK_SETTINGS_FLYOUT_WIDTH.min(screen_w - 24);
    let h = WIN11_QUICK_SETTINGS_FLYOUT_HEIGHT;
    let x = screen_w - w - WIN11_START_FLOAT_GAP;
    let y = screen_h - WIN11_TASKBAR_HEIGHT - WIN11_START_FLOAT_GAP - h;
    let panel_rect = Rect::new(x, y, w, h);

    let cols = 3;
    let tile_w = (w - 40 - (cols - 1) * 10) / cols;
    let tile_h = 48;
    let mut tile_rects = Vec::with_capacity(state.tiles.len());
    for (idx, _) in state.tiles.iter().enumerate() {
        let c = (idx as i32) % cols;
        let r = (idx as i32) / cols;
        tile_rects.push((
            idx,
            Rect::new(
                panel_rect.x + 20 + c * (tile_w + 10),
                panel_rect.y + 20 + r * (tile_h + 24),
                tile_w,
                tile_h,
            ),
        ));
    }

    let brightness_bar_rect = Rect::new(panel_rect.x + 28, panel_rect.bottom() - 96, w - 56, 8);
    let volume_bar_rect = Rect::new(panel_rect.x + 28, panel_rect.bottom() - 56, w - 56, 8);

    Win11QuickSettingsLayout {
        panel_rect,
        corner_radius: WIN11_CORNER_RADIUS_ROUND,
        tile_rects,
        brightness_bar_rect,
        volume_bar_rect,
    }
}

/// Renders the Windows 11 Quick Settings flyout into an `0xAARRGGBB` pixel buffer.
pub fn render_win11_quick_settings_rgba32(
    pixels: &mut [u32],
    stride_w: i32,
    stride_h: i32,
    state: &Win11QuickSettingsState,
) -> Win11QuickSettingsLayout {
    let layout = compute_win11_quick_settings_layout(state, stride_w, stride_h);
    let mut canvas = Canvas::new(pixels, stride_w, stride_h);
    let (bg, tile_bg, border, fg, track_bg) = match state.theme {
        ShellThemeMode::Light => (0xF5F3_F3F3, 0xFFFF_FFFF, 0xFFDC_DCDC, 0xFF1A_1A1A, 0xFFCC_CCCC),
        ShellThemeMode::Dark => (0xF524_2424, 0xFF33_3333, 0xFF3A_3A3A, 0xFFFF_FFFF, 0xFF55_5555),
    };
    canvas.fill_rounded_rect(layout.panel_rect, layout.corner_radius, bg);
    canvas.stroke_rounded_rect(layout.panel_rect, layout.corner_radius, border);

    for &(idx, rect) in &layout.tile_rects {
        let t = &state.tiles[idx];
        let fill = if t.active { state.accent_argb } else { tile_bg };
        let label_col = if t.active { 0xFFFF_FFFF } else { fg };
        canvas.fill_rounded_rect(rect, 4, fill);
        canvas.stroke_rounded_rect(rect, 4, border);
        canvas.draw_text_centered(rect, &t.label, label_col, TextStyle::regular(11.0));
    }

    // Brightness slider
    canvas.fill_rounded_rect(layout.brightness_bar_rect, 4, track_bg);
    let bw = mul_div(layout.brightness_bar_rect.w, state.brightness_pct.min(100) as i32, 100);
    canvas.fill_rounded_rect(
        Rect::new(layout.brightness_bar_rect.x, layout.brightness_bar_rect.y, bw, layout.brightness_bar_rect.h),
        4,
        state.accent_argb,
    );

    // Volume slider
    canvas.fill_rounded_rect(layout.volume_bar_rect, 4, track_bg);
    let vw = mul_div(layout.volume_bar_rect.w, state.volume_pct.min(100) as i32, 100);
    canvas.fill_rounded_rect(
        Rect::new(layout.volume_bar_rect.x, layout.volume_bar_rect.y, vw, layout.volume_bar_rect.h),
        4,
        state.accent_argb,
    );

    layout
}

// ============================================================================
// Unit Tests Verifying Every IDA Ground-Truth Constant, Layout & Hit-Test
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_win10_ida_taskbar_and_button_constants() {
        assert_eq!(WIN10_TASKBAR_HEIGHT_NORMAL, 40);
        assert_eq!(WIN10_TASKBAR_HEIGHT_SMALL, 30);
        assert_eq!(WIN10_TASKBAR_VERTICAL_MIN_WIDTH, 62);
        assert_eq!(win10_taskbar_height(false, 96), 40);
        assert_eq!(win10_taskbar_height(true, 96), 30);
        assert_eq!(win10_taskbar_height(false, 144), 60);

        assert_eq!(win10_button_min_fit_size(false, false, 96), (48, 40));
        assert_eq!(win10_button_min_fit_size(false, true, 96), (56, 40));
        assert_eq!(win10_button_min_fit_size(true, false, 96), (36, 30));
        assert_eq!(WIN10_ICON_SIZE, 24);
        assert_eq!(WIN10_ACTION_CENTER_WIDTH, 40);
        assert_eq!(WIN10_ACTION_CENTER_HEIGHT, 40);
        assert_eq!(WIN10_SHOW_DESKTOP_SLIVER_WIDTH, 5);
    }

    #[test]
    fn verify_win10_ida_underline_and_search_widths() {
        // Search box threshold at 1196px (0x48187e + 0x14017a4e4)
        assert_eq!(win10_search_box_width(1196, 96), (344, true));
        assert_eq!(win10_search_box_width(1920, 96), (344, true));
        assert_eq!(win10_search_box_width(1195, 96), (320, false));
        assert_eq!(win10_search_box_width(1024, 96), (320, false));
        assert_eq!(WIN10_SEARCH_PLACEHOLDER, "Type here to search");

        // Underline geometry (0x478640): 2px thickness, 4px inset on each side when inactive
        let btn = Rect::new(400, 1040, 48, 40);
        assert_eq!(win10_compute_underline_rect(btn, TaskbarAppState::Pinned, false, 96), None);
        let active = win10_compute_underline_rect(btn, TaskbarAppState::RunningActive, false, 96)
            .expect("active underline");
        assert_eq!(active, Rect::new(400, 1078, 48, 2));

        let inactive = win10_compute_underline_rect(btn, TaskbarAppState::RunningInactive, false, 96)
            .expect("inactive underline");
        assert_eq!(inactive, Rect::new(404, 1078, 40, 2));

        let hc = win10_compute_underline_rect(btn, TaskbarAppState::RunningActive, true, 96)
            .expect("high-contrast underline");
        assert_eq!(hc.h, 4);
    }

    #[test]
    fn verify_win10_taskbar_layout_hit_test_and_render() {
        let cfg = Win10TaskbarConfig::default_1080p();
        let layout = compute_win10_taskbar_layout(&cfg);

        assert_eq!(layout.bar_rect, Rect::new(0, 1040, 1920, 40));
        assert_eq!(layout.start_rect, Rect::new(0, 1040, 48, 40));
        assert_eq!(layout.search_rect, Rect::new(48, 1040, 344, 40));
        assert!(layout.is_search_wide);
        assert_eq!(layout.action_center_rect.w, 40);
        assert_eq!(layout.action_center_rect.h, 40);
        assert_eq!(layout.show_desktop_rect, Rect::new(1915, 1040, 5, 40));
        assert_eq!(layout.app_buttons[0].icon_rect.w, 24);
        assert_eq!(layout.app_buttons[0].icon_rect.h, 24);

        assert_eq!(hit_test_win10_taskbar(&layout, 10, 1060), Win10TaskbarHit::StartButton);
        assert_eq!(hit_test_win10_taskbar(&layout, 120, 1060), Win10TaskbarHit::SearchBox);
        assert_eq!(hit_test_win10_taskbar(&layout, 1917, 1060), Win10TaskbarHit::ShowDesktop);
        assert_eq!(hit_test_win10_taskbar(&layout, 1890, 1060), Win10TaskbarHit::ActionCenter);
        assert_eq!(hit_test_win10_taskbar(&layout, 10, 100), Win10TaskbarHit::None);

        let mut buf = vec![0u32; 1920 * 1080];
        let rendered = render_win10_taskbar_rgba32(&mut buf, 1920, 1080, &cfg);
        assert_eq!(rendered, layout);
        // Active underline pixel at bottom of first app button must equal accent color
        let u = layout.app_buttons[0].underline_rect.unwrap();
        let px = buf[(u.y as usize) * 1920 + (u.x as usize) + 10];
        assert_eq!(px, cfg.accent_argb);
    }

    #[test]
    fn verify_win10_3col_start_menu_and_live_search() {
        let mut state = Win10StartMenuState::default_fluent();
        let layout = compute_win10_start_layout(&state, 1920, 1080, WIN10_TASKBAR_HEIGHT_NORMAL);

        assert_eq!(layout.left_rail_rect.w, 48);
        assert_eq!(layout.all_apps_rect.w, 256);
        assert_eq!(layout.rail_items.len(), 6);
        assert_eq!(layout.tile_rects.len(), 9);
        assert_eq!(state.user_name, "Darcy Reed");

        // Hit-test Power button and first live tile
        let power_r = layout.rail_items[5].1;
        assert_eq!(
            hit_test_win10_start(&layout, power_r.x + 10, power_r.y + 10),
            Win10StartHit::Rail(Win10StartRailItem::Power)
        );
        let tile0_r = layout.tile_rects[0].1;
        assert_eq!(
            hit_test_win10_start(&layout, tile0_r.x + 10, tile0_r.y + 10),
            Win10StartHit::LiveTile(0)
        );

        // Live search mode
        state.search_query = "power".to_string();
        state.mode = Win10StartMode::SearchResults;
        let search_layout = compute_win10_start_layout(&state, 1920, 1080, WIN10_TASKBAR_HEIGHT_NORMAL);
        assert_eq!(search_layout.search_result_rows.len(), 1);
        assert_eq!(state.all_apps[search_layout.search_result_rows[0].0].label, "PowerShell");

        let mut buf = vec![0u32; 800 * 700];
        render_win10_start_rgba32(&mut buf, 800, 700, &state, WIN10_TASKBAR_HEIGHT_NORMAL);
    }

    #[test]
    fn verify_win11_ida_taskbar_pills_and_corners() {
        assert_eq!(WIN11_DWMWA_WINDOW_CORNER_PREFERENCE, 33);
        assert_eq!(WIN11_DWMWCP_ROUND, 2);
        assert_eq!(WIN11_DWMWCP_ROUNDSMALL, 3);
        assert_eq!(WIN11_CORNER_RADIUS_ROUND, 8);
        assert_eq!(WIN11_CORNER_RADIUS_ROUNDSMALL, 4);
        assert_eq!(WIN11_TASKBAR_HEIGHT, 48);
        assert_eq!(WIN11_ICON_SLOT_SIZE, 40);
        assert_eq!(WIN11_ICON_SLOT_RADIUS, 4);
        assert_eq!(WIN11_PILL_INACTIVE_WIDTH, 6);
        assert_eq!(WIN11_PILL_ACTIVE_WIDTH, 16);
        assert_eq!(WIN11_PILL_HEIGHT, 3);
        assert_eq!(WIN11_PILL_ACTIVE_COLOR, 0xFF00_67C0);

        let cfg = Win11TaskbarConfig::default_1080p();
        let layout = compute_win11_taskbar_layout(&cfg);
        assert_eq!(layout.bar_rect, Rect::new(0, 1032, 1920, 48));
        assert_eq!(layout.start_slot_rect.w, 40);
        assert_eq!(layout.start_slot_rect.h, 40);

        // Centered check: left and right margins of center_group_rect differ by at most 1px
        let left_margin = layout.center_group_rect.x;
        let right_margin = cfg.screen_w - layout.center_group_rect.right();
        assert!((left_margin - right_margin).abs() <= 1);

        // Active pill is 16x3, inactive pill is 6x3, pinned has None
        let active_pill = layout.app_slots[0].pill_rect.expect("active pill");
        assert_eq!((active_pill.w, active_pill.h), (16, 3));
        let inactive_pill = layout.app_slots[1].pill_rect.expect("inactive pill");
        assert_eq!((inactive_pill.w, inactive_pill.h), (6, 3));
        assert_eq!(layout.app_slots[2].pill_rect, None);

        assert_eq!(
            hit_test_win11_taskbar(
                &layout,
                layout.quick_settings_pill_rect.x + 10,
                layout.quick_settings_pill_rect.y + 10
            ),
            Win11TaskbarHit::QuickSettingsPill
        );
        assert_eq!(
            hit_test_win11_taskbar(
                &layout,
                layout.clock_bell_pill_rect.x + 10,
                layout.clock_bell_pill_rect.y + 10
            ),
            Win11TaskbarHit::ClockAndBell
        );

        let mut buf = vec![0u32; 1920 * 1080];
        render_win11_taskbar_rgba32(&mut buf, 1920, 1080, &cfg);
        let pill_px = buf[(active_pill.y as usize) * 1920 + (active_pill.x as usize) + 4];
        assert_eq!(pill_px, WIN11_PILL_ACTIVE_COLOR);
    }

    #[test]
    fn verify_win11_floating_640x700_start_menu_and_quick_settings() {
        let mut state = Win11StartMenuState::default_mica();
        let layout = compute_win11_start_layout(&state, 1920, 1080, Win11TaskbarAlignment::Center);

        assert_eq!(layout.panel_rect.w, 640);
        assert_eq!(layout.panel_rect.h, 700);
        assert_eq!(layout.corner_radius, 8);
        assert_eq!(layout.float_gap, 12);
        // Bottom of floating Start Menu is 12px above the 48px taskbar (1080 - 48 - 12 = 1020)
        assert_eq!(layout.panel_rect.bottom(), 1080 - 48 - 12);
        assert_eq!(layout.pinned_slots.len(), 18);
        assert_eq!(layout.recommended_slots.len(), 6);
        assert_eq!(WIN11_START_SEARCH_PLACEHOLDER, "Search for apps, settings, and documents");

        // Verify 6-column Pinned grid and 2-column Recommended grid
        assert_eq!(layout.pinned_slots[0].1.y, layout.pinned_slots[5].1.y);
        assert!(layout.pinned_slots[6].1.y > layout.pinned_slots[0].1.y);
        assert_eq!(layout.recommended_slots[0].1.y, layout.recommended_slots[1].1.y);
        assert!(layout.recommended_slots[2].1.y > layout.recommended_slots[0].1.y);

        // Toggle All Apps
        state.toggle_all_apps();
        let all_layout = compute_win11_start_layout(&state, 1920, 1080, Win11TaskbarAlignment::Center);
        assert!(all_layout.pinned_slots.is_empty());
        assert!(!all_layout.all_app_rows.is_empty());

        let mut buf = vec![0u32; 1280 * 900];
        render_win11_start_rgba32(&mut buf, 1280, 900, &state, Win11TaskbarAlignment::Center);

        let qs_state = Win11QuickSettingsState::default_flyout();
        let qs_layout = render_win11_quick_settings_rgba32(&mut buf, 1280, 900, &qs_state);
        assert_eq!(qs_layout.corner_radius, 8);
        assert_eq!(qs_layout.panel_rect.bottom(), 900 - 48 - 12);
    }

    #[test]
    fn verify_ida_color_helpers() {
        let blended = cortana_alpha_blend_color(0xFF00_0000, 0xFFFF_FFFF, 50);
        assert_eq!(blended, 0xFF7F_7F7F);

        let boosted = apply_color_hsb_threshold(
            0xFF00_1020,
            WIN11_HSB_LUM_THRESHOLD_DEFAULT,
            WIN11_HSB_SAT_THRESHOLD_DARK,
        );
        // Brightness lifted to at least 140/255
        let max_ch = ((boosted >> 16) & 0xFF)
            .max((boosted >> 8) & 0xFF)
            .max(boosted & 0xFF);
        assert!(max_ch >= 139);
    }
}
