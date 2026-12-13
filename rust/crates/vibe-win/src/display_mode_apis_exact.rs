#![forbid(unsafe_code)]

//! Wave 260: 100% Rust rewrite of all Windows display mode, monitor, work-area,
//! DPI, GDI device-caps, and CCD (`QueryDisplayConfig` / `SetDisplayConfig`) APIs.
//!
//! Verified against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `windows/core/ntuser/kernel/fullscr.c` (`NtUserChangeDisplaySettings`, `WM_DISPLAYCHANGE`)
//! - `windows/core/ntuser/kernel/ntstubs.c` (`NtUserEnumDisplaySettings`, `SPI_GETWORKAREA`)
//! - `windows/core/ntuser/kernel/multimon.c`, `sysmet.c`, `metrics.c`
//! - `windows/core/ntgdi/gre/pdevobj.cxx`
//! - `public/sdk/inc/winuser.h`, `public/sdk/inc/wingdi.h`
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Constants (winuser.h, wingdi.h, NT 5.1 + Vista/7/10/11)
// ============================================================================

/// Special `iModeNum` values for `EnumDisplaySettings` / `EnumDisplaySettingsEx`.
pub const ENUM_CURRENT_SETTINGS: u32 = u32::MAX;
pub const ENUM_REGISTRY_SETTINGS: u32 = u32::MAX - 1;

/// `DEVMODEW.dmFields` bitmask flags (`wingdi.h`).
pub const DM_POSITION: u32 = 0x0000_0020;
pub const DM_DISPLAYORIENTATION: u32 = 0x0000_0080;
pub const DM_LOGPIXELS: u32 = 0x0002_0000;
pub const DM_BITSPERPEL: u32 = 0x0004_0000;
pub const DM_PELSWIDTH: u32 = 0x0008_0000;
pub const DM_PELSHEIGHT: u32 = 0x0010_0000;
pub const DM_DISPLAYFLAGS: u32 = 0x0020_0000;
pub const DM_DISPLAYFREQUENCY: u32 = 0x0040_0000;
pub const DM_DISPLAYFIXEDOUTPUT: u32 = 0x2000_0000;

/// Standard `DEVMODEW` spec version and byte size (`sizeof(DEVMODEW)` on Win32).
pub const DM_SPECVERSION: u16 = 0x0401;
pub const DEVMODEW_SIZE: u16 = 220;

/// `ChangeDisplaySettings` / `ChangeDisplaySettingsEx` flags (`winuser.h`).
pub const CDS_UPDATEREGISTRY: u32 = 0x0000_0001;
pub const CDS_TEST: u32 = 0x0000_0002;
pub const CDS_FULLSCREEN: u32 = 0x0000_0004;
pub const CDS_GLOBAL: u32 = 0x0000_0008;
pub const CDS_SET_PRIMARY: u32 = 0x0000_0010;
pub const CDS_VIDEOPARAMETERS: u32 = 0x0000_0020;
pub const CDS_NORESET: u32 = 0x1000_0000;
pub const CDS_RESET: u32 = 0x4000_0000;

const CDS_VALID_FLAGS: u32 = CDS_UPDATEREGISTRY
    | CDS_TEST
    | CDS_FULLSCREEN
    | CDS_GLOBAL
    | CDS_SET_PRIMARY
    | CDS_VIDEOPARAMETERS
    | CDS_NORESET
    | CDS_RESET;

/// `ChangeDisplaySettings` return codes (`winuser.h`).
pub const DISP_CHANGE_SUCCESSFUL: i32 = 0;
pub const DISP_CHANGE_RESTART: i32 = 1;
pub const DISP_CHANGE_FAILED: i32 = -1;
pub const DISP_CHANGE_BADMODE: i32 = -2;
pub const DISP_CHANGE_NOTUPDATED: i32 = -3;
pub const DISP_CHANGE_BADFLAGS: i32 = -4;
pub const DISP_CHANGE_BADPARAM: i32 = -5;
pub const DISP_CHANGE_BADDUALVIEW: i32 = -6;

/// Window messages broadcast on display or work-area changes (`winuser.h`).
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_DISPLAYCHANGE: u32 = 0x007E;
pub const HWND_BROADCAST: u64 = 0xFFFF;

/// `SystemParametersInfo` action codes and flags (`winuser.h`).
pub const SPI_SETWORKAREA: u32 = 0x002F;
pub const SPI_GETWORKAREA: u32 = 0x0030;
pub const SPIF_UPDATEINIFILE: u32 = 0x0001;
pub const SPIF_SENDCHANGE: u32 = 0x0002;

/// `GetSystemMetrics` indices (`winuser.h`).
pub const SM_CXSCREEN: i32 = 0;
pub const SM_CYSCREEN: i32 = 1;
pub const SM_CYCAPTION: i32 = 4;
pub const SM_CXBORDER: i32 = 5;
pub const SM_CYBORDER: i32 = 6;
pub const SM_CXFULLSCREEN: i32 = 16;
pub const SM_CYFULLSCREEN: i32 = 17;
pub const SM_CXFRAME: i32 = 32;
pub const SM_CYFRAME: i32 = 33;
pub const SM_CXSIZEFRAME: i32 = SM_CXFRAME;
pub const SM_CYSIZEFRAME: i32 = SM_CYFRAME;
pub const SM_CXMINTRACK: i32 = 34;
pub const SM_CYMINTRACK: i32 = 35;
pub const SM_CXMAXTRACK: i32 = 59;
pub const SM_CYMAXTRACK: i32 = 60;
pub const SM_CXMAXIMIZED: i32 = 61;
pub const SM_CYMAXIMIZED: i32 = 62;
pub const SM_XVIRTUALSCREEN: i32 = 76;
pub const SM_YVIRTUALSCREEN: i32 = 77;
pub const SM_CXVIRTUALSCREEN: i32 = 78;
pub const SM_CYVIRTUALSCREEN: i32 = 79;
pub const SM_CMONITORS: i32 = 80;
pub const SM_SAMEDISPLAYFORMAT: i32 = 81;
pub const SM_CXPADDEDBORDER: i32 = 92;

/// Monitor lookup flags and `MONITORINFO` flags (`winuser.h`).
pub const MONITOR_DEFAULTTONULL: u32 = 0x0000_0000;
pub const MONITOR_DEFAULTTOPRIMARY: u32 = 0x0000_0001;
pub const MONITOR_DEFAULTTONEAREST: u32 = 0x0000_0002;
pub const MONITORINFOF_PRIMARY: u32 = 0x0000_0001;

/// `GetDeviceCaps` indices (`wingdi.h`).
pub const DRIVERVERSION: i32 = 0;
pub const TECHNOLOGY: i32 = 2;
pub const HORZSIZE: i32 = 4;
pub const VERTSIZE: i32 = 6;
pub const HORZRES: i32 = 8;
pub const VERTRES: i32 = 10;
pub const BITSPIXEL: i32 = 12;
pub const PLANES: i32 = 14;
pub const LOGPIXELSX: i32 = 88;
pub const LOGPIXELSY: i32 = 90;
pub const VREFRESH: i32 = 116;
pub const DESKTOPVERTRES: i32 = 117;
pub const DESKTOPHORZRES: i32 = 118;
pub const BLTALIGNMENT: i32 = 119;
pub const DT_RASDISPLAY: i32 = 1;

/// Win7/10/11 CCD (`QueryDisplayConfig` / `SetDisplayConfig`) flags and status codes.
pub const QDC_ALL_PATHS: u32 = 0x0000_0001;
pub const QDC_ONLY_ACTIVE_PATHS: u32 = 0x0000_0002;
pub const QDC_DATABASE_CURRENT: u32 = 0x0000_0004;

pub const SDC_TOPOLOGY_INTERNAL: u32 = 0x0000_0001;
pub const SDC_TOPOLOGY_CLONE: u32 = 0x0000_0002;
pub const SDC_TOPOLOGY_EXTEND: u32 = 0x0000_0004;
pub const SDC_TOPOLOGY_EXTERNAL: u32 = 0x0000_0008;
pub const SDC_TOPOLOGY_SUPPLIED: u32 = 0x0000_0010;
pub const SDC_USE_SUPPLIED_DISPLAY_CONFIG: u32 = 0x0000_0020;
pub const SDC_VALIDATE: u32 = 0x0000_0040;
pub const SDC_APPLY: u32 = 0x0000_0080;
pub const SDC_NO_OPTIMIZATION: u32 = 0x0000_0100;
pub const SDC_SAVE_TO_DATABASE: u32 = 0x0000_0200;
pub const SDC_ALLOW_CHANGES: u32 = 0x0000_0400;
pub const SDC_ALLOW_PATH_ORDER_CHANGES: u32 = 0x0000_2000;

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_GEN_FAILURE: u32 = 31;
pub const ERROR_NOT_SUPPORTED: u32 = 50;

pub const DISPLAYCONFIG_PATH_ACTIVE: u32 = 0x0000_0001;

/// Minimum and maximum accepted arbitrary display dimensions.
pub const MIN_DISPLAY_WIDTH: u32 = 320;
pub const MIN_DISPLAY_HEIGHT: u32 = 200;
pub const MAX_DISPLAY_WIDTH: u32 = 16384;
pub const MAX_DISPLAY_HEIGHT: u32 = 16384;

/// Standard VBE/EDID fallback modes always advertised after the active host viewport.
pub const STANDARD_VBE_EDID_MODES: &[(u32, u32)] = &[
    (640, 480),
    (800, 600),
    (1024, 768),
    (1152, 864),
    (1280, 720),
    (1280, 800),
    (1280, 1024),
    (1360, 768),
    (1366, 768),
    (1440, 900),
    (1600, 900),
    (1600, 1200),
    (1680, 1050),
    (1920, 1080),
    (1920, 1200),
    (2560, 1440),
    (2560, 1600),
    (3840, 2160),
];

// ============================================================================
// Core Geometry, Edition, and Win32 Structures
// ============================================================================

/// Win32 `POINT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Win32 `RECT` (half-open `[left, right) x [top, bottom)`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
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

    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn width(&self) -> i32 {
        if self.right > self.left {
            self.right - self.left
        } else {
            0
        }
    }

    pub const fn height(&self) -> i32 {
        if self.bottom > self.top {
            self.bottom - self.top
        } else {
            0
        }
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn contains_point(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }

    pub fn intersect(&self, other: &Rect) -> Option<Rect> {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        if right > left && bottom > top {
            Some(Rect {
                left,
                top,
                right,
                bottom,
            })
        } else {
            None
        }
    }

    pub fn intersection_area(&self, other: &Rect) -> i64 {
        match self.intersect(other) {
            Some(r) => (r.width() as i64) * (r.height() as i64),
            None => 0,
        }
    }

    /// Squared Euclidean distance from `pt` to the nearest point inside `self`.
    pub fn distance_sq_to_point(&self, pt: Point) -> i64 {
        let dx = if pt.x < self.left {
            (self.left - pt.x) as i64
        } else if pt.x >= self.right {
            (pt.x - (self.right - 1)) as i64
        } else {
            0
        };
        let dy = if pt.y < self.top {
            (self.top - pt.y) as i64
        } else if pt.y >= self.bottom {
            (pt.y - (self.bottom - 1)) as i64
        } else {
            0
        };
        dx * dx + dy * dy
    }

    /// Squared distance between the closest edges of two rectangles (0 if intersecting).
    pub fn distance_sq_to_rect(&self, other: &Rect) -> i64 {
        let dx = if other.right <= self.left {
            (self.left - other.right) as i64
        } else if other.left >= self.right {
            (other.left - self.right) as i64
        } else {
            0
        };
        let dy = if other.bottom <= self.top {
            (self.top - other.bottom) as i64
        } else if other.top >= self.bottom {
            (other.top - self.bottom) as i64
        } else {
            0
        };
        dx * dx + dy * dy
    }
}

/// Windows edition selector driving taskbar height and chrome metrics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowsEdition {
    Classic,
    Xp,
    Vista,
    Win7,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Default taskbar height in pixels for each Windows edition.
    pub const fn taskbar_height(&self) -> i32 {
        match self {
            WindowsEdition::Classic => 28,
            WindowsEdition::Xp => 30,
            WindowsEdition::Vista => 30,
            WindowsEdition::Win7 => 40,
            WindowsEdition::Win10 => 40,
            WindowsEdition::Win11 => 48,
        }
    }

    /// Default window caption height (`SM_CYCAPTION`).
    pub const fn caption_height(&self) -> i32 {
        match self {
            WindowsEdition::Classic => 19,
            WindowsEdition::Xp => 26,
            WindowsEdition::Vista | WindowsEdition::Win7 => 22,
            WindowsEdition::Win10 | WindowsEdition::Win11 => 23,
        }
    }

    /// Default sizing border (`SM_CXSIZEFRAME` / `SM_CYSIZEFRAME`).
    pub const fn size_frame(&self) -> i32 {
        match self {
            WindowsEdition::Classic | WindowsEdition::Xp => 4,
            WindowsEdition::Vista | WindowsEdition::Win7 => 4,
            WindowsEdition::Win10 | WindowsEdition::Win11 => 4,
        }
    }

    /// Default padded border (`SM_CXPADDEDBORDER`, Vista+).
    pub const fn padded_border(&self) -> i32 {
        match self {
            WindowsEdition::Classic | WindowsEdition::Xp => 0,
            WindowsEdition::Vista | WindowsEdition::Win7 => 4,
            WindowsEdition::Win10 | WindowsEdition::Win11 => 4,
        }
    }
}

/// Edge where the shell taskbar is docked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarEdge {
    Bottom,
    Top,
    Left,
    Right,
    AutoHide,
}

/// Exact Win32 `DEVMODEW` representation for display mode queries and switches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DevModeW {
    pub dm_device_name: [u16; 32],
    pub dm_spec_version: u16,
    pub dm_driver_version: u16,
    pub dm_size: u16,
    pub dm_driver_extra: u16,
    pub dm_fields: u32,
    pub dm_position_x: i32,
    pub dm_position_y: i32,
    pub dm_display_orientation: u32,
    pub dm_display_fixed_output: u32,
    pub dm_log_pixels: u16,
    pub dm_bits_per_pel: u32,
    pub dm_pels_width: u32,
    pub dm_pels_height: u32,
    pub dm_display_flags: u32,
    pub dm_display_frequency: u32,
}

impl Default for DevModeW {
    fn default() -> Self {
        Self {
            dm_device_name: encode_utf16_fixed("\\\\.\\DISPLAY1"),
            dm_spec_version: DM_SPECVERSION,
            dm_driver_version: 0x0400,
            dm_size: DEVMODEW_SIZE,
            dm_driver_extra: 0,
            dm_fields: 0,
            dm_position_x: 0,
            dm_position_y: 0,
            dm_display_orientation: 0,
            dm_display_fixed_output: 0,
            dm_log_pixels: 96,
            dm_bits_per_pel: 32,
            dm_pels_width: 1024,
            dm_pels_height: 768,
            dm_display_flags: 0,
            dm_display_frequency: 60,
        }
    }
}

impl DevModeW {
    pub fn new_display_mode(
        device_name: &str,
        width: u32,
        height: u32,
        bpp: u32,
        freq: u32,
        pos_x: i32,
        pos_y: i32,
        dpi: u16,
    ) -> Self {
        Self {
            dm_device_name: encode_utf16_fixed(device_name),
            dm_spec_version: DM_SPECVERSION,
            dm_driver_version: 0x0400,
            dm_size: DEVMODEW_SIZE,
            dm_driver_extra: 0,
            dm_fields: DM_POSITION
                | DM_DISPLAYORIENTATION
                | DM_DISPLAYFIXEDOUTPUT
                | DM_LOGPIXELS
                | DM_BITSPERPEL
                | DM_PELSWIDTH
                | DM_PELSHEIGHT
                | DM_DISPLAYFLAGS
                | DM_DISPLAYFREQUENCY,
            dm_position_x: pos_x,
            dm_position_y: pos_y,
            dm_display_orientation: 0,
            dm_display_fixed_output: 0,
            dm_log_pixels: dpi,
            dm_bits_per_pel: bpp,
            dm_pels_width: width,
            dm_pels_height: height,
            dm_display_flags: 0,
            dm_display_frequency: freq,
        }
    }

    pub fn with_resolution(width: u32, height: u32, bpp: u32, freq: u32) -> Self {
        Self {
            dm_fields: DM_PELSWIDTH | DM_PELSHEIGHT | DM_BITSPERPEL | DM_DISPLAYFREQUENCY,
            dm_pels_width: width,
            dm_pels_height: height,
            dm_bits_per_pel: bpp,
            dm_display_frequency: freq,
            ..Self::default()
        }
    }
}

/// Compact display mode entry inside `DisplayModeManager`'s mode table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayModeEntry {
    pub width: u32,
    pub height: u32,
    pub bits_per_pel: u32,
    pub frequency: u32,
}

/// Active GDI PDEV state (`ntgdi/gre/pdevobj.cxx`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PdevState {
    pub width: u32,
    pub height: u32,
    pub bits_per_pel: u32,
    pub frequency: u32,
    pub dpi_x: u32,
    pub dpi_y: u32,
    pub generation: u64,
}

impl Default for PdevState {
    fn default() -> Self {
        Self {
            width: 1024,
            height: 768,
            bits_per_pel: 32,
            frequency: 60,
            dpi_x: 96,
            dpi_y: 96,
            generation: 1,
        }
    }
}

/// Win32 `MONITORINFOEXW`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MonitorInfoExW {
    pub cb_size: u32,
    pub rc_monitor: Rect,
    pub rc_work: Rect,
    pub dw_flags: u32,
    pub sz_device: [u16; 32],
}

impl MonitorInfoExW {
    pub fn device_name_string(&self) -> String {
        decode_utf16_z(&self.sz_device)
    }
}

/// Internal monitor record managed by `DisplayModeManager`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MonitorRecord {
    pub hmonitor: u64,
    pub device_name: String,
    pub rc_monitor: Rect,
    pub rc_work: Rect,
    pub is_primary: bool,
    pub bits_per_pel: u32,
    pub frequency: u32,
    pub dpi_x: u32,
    pub dpi_y: u32,
    pub custom_work_area: Option<Rect>,
}

/// Top-level window tracked for resize relayout and display broadcast messages.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrackedWindow {
    pub hwnd: u64,
    pub rect: Rect,
    pub normal_rect: Rect,
    pub is_maximized: bool,
    pub is_fullscreen: bool,
    pub is_minimized: bool,
    pub is_taskbar: bool,
    pub visible: bool,
}

impl TrackedWindow {
    pub fn new(hwnd: u64, rect: Rect) -> Self {
        Self {
            hwnd,
            rect,
            normal_rect: rect,
            is_maximized: false,
            is_fullscreen: false,
            is_minimized: false,
            is_taskbar: false,
            visible: true,
        }
    }
}

/// Broadcast window message generated when display settings or work area change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BroadcastMessage {
    pub hwnd: u64,
    pub msg: u32,
    pub w_param: usize,
    pub l_param: isize,
}

/// Pack `(low, high)` into Win32 `LPARAM` (`MAKELPARAM` / `MAKELONG`).
pub const fn make_lparam(low: u16, high: u16) -> isize {
    ((low as u32) | ((high as u32) << 16)) as isize
}

// ============================================================================
// Win7/10/11 CCD (QueryDisplayConfig / SetDisplayConfig) Structures
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Luid {
    pub low_part: u32,
    pub high_part: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisplayConfigTopologyId {
    Internal = 1,
    Clone = 2,
    Extend = 4,
    External = 8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisplayConfigPixelFormat {
    Bpp8 = 1,
    Bpp16 = 2,
    Bpp24 = 3,
    Bpp32 = 4,
}

impl DisplayConfigPixelFormat {
    pub const fn to_bpp(self) -> u32 {
        match self {
            DisplayConfigPixelFormat::Bpp8 => 8,
            DisplayConfigPixelFormat::Bpp16 => 16,
            DisplayConfigPixelFormat::Bpp24 => 24,
            DisplayConfigPixelFormat::Bpp32 => 32,
        }
    }

    pub const fn from_bpp(bpp: u32) -> Option<Self> {
        match bpp {
            8 => Some(DisplayConfigPixelFormat::Bpp8),
            16 => Some(DisplayConfigPixelFormat::Bpp16),
            24 => Some(DisplayConfigPixelFormat::Bpp24),
            32 => Some(DisplayConfigPixelFormat::Bpp32),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayConfigRational {
    pub numerator: u32,
    pub denominator: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayConfigPathSourceInfo {
    pub adapter_id: Luid,
    pub id: u32,
    pub mode_info_idx: u32,
    pub status_flags: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayConfigPathTargetInfo {
    pub adapter_id: Luid,
    pub id: u32,
    pub mode_info_idx: u32,
    pub refresh_rate: DisplayConfigRational,
    pub target_available: bool,
    pub status_flags: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayConfigPathInfo {
    pub source_info: DisplayConfigPathSourceInfo,
    pub target_info: DisplayConfigPathTargetInfo,
    pub flags: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayConfigSourceMode {
    pub width: u32,
    pub height: u32,
    pub pixel_format: DisplayConfigPixelFormat,
    pub position: Point,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayConfigTargetMode {
    pub active_width: u32,
    pub active_height: u32,
    pub refresh_rate: DisplayConfigRational,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisplayConfigModeInfo {
    Source {
        id: u32,
        adapter_id: Luid,
        mode: DisplayConfigSourceMode,
    },
    Target {
        id: u32,
        adapter_id: Luid,
        mode: DisplayConfigTargetMode,
    },
}

// ============================================================================
// UTF-16 Fixed Buffer Helpers
// ============================================================================

pub fn encode_utf16_fixed<const N: usize>(s: &str) -> [u16; N] {
    let mut buf = [0u16; N];
    let mut i = 0;
    for unit in s.encode_utf16() {
        if i + 1 >= N {
            break;
        }
        buf[i] = unit;
        i += 1;
    }
    buf
}

pub fn decode_utf16_z(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

fn eq_ascii_ignore_case(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .all(|(x, y)| x.to_ascii_lowercase() == y.to_ascii_lowercase())
}

// ============================================================================
// DisplayModeManager: Unified Owner of Modes, Monitors, PDEV, Metrics & Relayout
// ============================================================================

/// Complete display mode, monitor topology, work-area, and window relayout engine.
#[derive(Clone, Debug)]
pub struct DisplayModeManager {
    pub host_width: u32,
    pub host_height: u32,
    pub edition: WindowsEdition,
    pub taskbar_edge: TaskbarEdge,
    pub pdev: PdevState,
    pub registry_mode: DisplayModeEntry,
    pub pending_mode: Option<DisplayModeEntry>,
    pub modes: Vec<DisplayModeEntry>,
    pub monitors: Vec<MonitorRecord>,
    pub windows: Vec<TrackedWindow>,
    pub broadcast_log: Vec<BroadcastMessage>,
    pub topology: DisplayConfigTopologyId,
}

impl DisplayModeManager {
    /// Create a new manager initialized to `(host_w, host_h)` with the active host
    /// viewport guaranteed at index 0 of the display mode table.
    pub fn new(host_w: u32, host_h: u32, edition: WindowsEdition) -> Self {
        let w = host_w.clamp(MIN_DISPLAY_WIDTH, MAX_DISPLAY_WIDTH);
        let h = host_h.clamp(MIN_DISPLAY_HEIGHT, MAX_DISPLAY_HEIGHT);

        let pdev = PdevState {
            width: w,
            height: h,
            bits_per_pel: 32,
            frequency: 60,
            dpi_x: 96,
            dpi_y: 96,
            generation: 1,
        };
        let registry_mode = DisplayModeEntry {
            width: w,
            height: h,
            bits_per_pel: 32,
            frequency: 60,
        };

        let rc_monitor = Rect::from_xywh(0, 0, w as i32, h as i32);
        let rc_work = compute_work_area(rc_monitor, edition, TaskbarEdge::Bottom);
        let primary = MonitorRecord {
            hmonitor: 0x0001_0001,
            device_name: String::from("\\\\.\\DISPLAY1"),
            rc_monitor,
            rc_work,
            is_primary: true,
            bits_per_pel: 32,
            frequency: 60,
            dpi_x: 96,
            dpi_y: 96,
            custom_work_area: None,
        };

        let mut mgr = Self {
            host_width: w,
            host_height: h,
            edition,
            taskbar_edge: TaskbarEdge::Bottom,
            pdev,
            registry_mode,
            pending_mode: None,
            modes: Vec::new(),
            monitors: vec![primary],
            windows: Vec::new(),
            broadcast_log: Vec::new(),
            topology: DisplayConfigTopologyId::Internal,
        };
        mgr.rebuild_mode_table();
        mgr
    }

    /// Rebuild the dynamic mode table so index 0 is ALWAYS `(host_width, host_height, 32bpp, 60Hz)`
    /// and index 1 is `(host_width, host_height, 16bpp, 60Hz)`, followed by all standard
    /// VBE/EDID modes (32-bit and 16-bit) without duplicates.
    pub fn rebuild_mode_table(&mut self) {
        self.modes.clear();
        self.modes.push(DisplayModeEntry {
            width: self.host_width,
            height: self.host_height,
            bits_per_pel: 32,
            frequency: 60,
        });
        self.modes.push(DisplayModeEntry {
            width: self.host_width,
            height: self.host_height,
            bits_per_pel: 16,
            frequency: 60,
        });

        for &(w, h) in STANDARD_VBE_EDID_MODES {
            if w == self.host_width && h == self.host_height {
                continue;
            }
            self.modes.push(DisplayModeEntry {
                width: w,
                height: h,
                bits_per_pel: 32,
                frequency: 60,
            });
            self.modes.push(DisplayModeEntry {
                width: w,
                height: h,
                bits_per_pel: 16,
                frequency: 60,
            });
        }
    }

    /// Update the host viewport size and immediately apply the new resolution to the
    /// guest desktop, relayout all windows, and broadcast `WM_DISPLAYCHANGE` + `WM_SETTINGCHANGE`.
    pub fn sync_host_viewport(&mut self, host_w: u32, host_h: u32) -> i32 {
        if !is_valid_dimensions(host_w, host_h) {
            return DISP_CHANGE_BADMODE;
        }
        self.host_width = host_w;
        self.host_height = host_h;
        self.rebuild_mode_table();

        let dm = DevModeW::with_resolution(host_w, host_h, self.pdev.bits_per_pel, self.pdev.frequency);
        self.change_display_settings_ex_w(None, Some(&dm), CDS_UPDATEREGISTRY)
    }

    /// Change the active Windows edition (recomputes work area and relayouts windows).
    pub fn set_edition(&mut self, edition: WindowsEdition) {
        self.edition = edition;
        self.recompute_all_work_areas(true);
    }

    /// Change the docked taskbar edge (recomputes work area and relayouts windows).
    pub fn set_taskbar_edge(&mut self, edge: TaskbarEdge) {
        self.taskbar_edge = edge;
        self.recompute_all_work_areas(true);
    }

    /// Set DPI scaling on the primary monitor and PDEV (clamped to 96..=480).
    pub fn set_dpi(&mut self, dpi_x: u32, dpi_y: u32) {
        let dx = dpi_x.clamp(96, 480);
        let dy = dpi_y.clamp(96, 480);
        self.pdev.dpi_x = dx;
        self.pdev.dpi_y = dy;
        if let Some(m) = self.primary_monitor_mut() {
            m.dpi_x = dx;
            m.dpi_y = dy;
        }
    }

    /// Add a secondary monitor to the desktop topology.
    pub fn add_monitor(&mut self, rect: Rect, bpp: u32, freq: u32, dpi: u32) -> u64 {
        let idx = self.monitors.len() + 1;
        let hmonitor = 0x0001_0000 + idx as u64;
        let device_name = alloc::format!("\\\\.\\DISPLAY{}", idx);
        let mon = MonitorRecord {
            hmonitor,
            device_name,
            rc_monitor: rect,
            rc_work: rect,
            is_primary: false,
            bits_per_pel: bpp,
            frequency: freq,
            dpi_x: dpi,
            dpi_y: dpi,
            custom_work_area: None,
        };
        self.monitors.push(mon);
        if self.monitors.len() > 1 {
            self.topology = DisplayConfigTopologyId::Extend;
        }
        hmonitor
    }

    /// Track a top-level window so display mode changes automatically relayout and notify it.
    pub fn register_window(&mut self, win: TrackedWindow) {
        if let Some(existing) = self.windows.iter_mut().find(|w| w.hwnd == win.hwnd) {
            *existing = win;
        } else {
            self.windows.push(win);
        }
    }

    /// Remove a destroyed top-level window.
    pub fn unregister_window(&mut self, hwnd: u64) {
        self.windows.retain(|w| w.hwnd != hwnd);
    }

    /// Drain all queued broadcast messages (`WM_DISPLAYCHANGE`, `WM_SETTINGCHANGE`).
    pub fn drain_broadcast_messages(&mut self) -> Vec<BroadcastMessage> {
        core::mem::take(&mut self.broadcast_log)
    }

    pub fn primary_monitor(&self) -> &MonitorRecord {
        self.monitors
            .iter()
            .find(|m| m.is_primary)
            .unwrap_or(&self.monitors[0])
    }

    fn primary_monitor_mut(&mut self) -> Option<&mut MonitorRecord> {
        let idx = self
            .monitors
            .iter()
            .position(|m| m.is_primary)
            .unwrap_or(0);
        self.monitors.get_mut(idx)
    }

    fn find_monitor_by_device(&self, device_name: Option<&str>) -> Option<usize> {
        match device_name {
            None | Some("") => Some(
                self.monitors
                    .iter()
                    .position(|m| m.is_primary)
                    .unwrap_or(0),
            ),
            Some(name) => self
                .monitors
                .iter()
                .position(|m| eq_ascii_ignore_case(&m.device_name, name)),
        }
    }

    // ------------------------------------------------------------------------
    // EnumDisplaySettings / NtUserEnumDisplaySettings
    // ------------------------------------------------------------------------

    /// NT 5.1 `NtUserEnumDisplaySettings` / Win32 `EnumDisplaySettingsExW`.
    pub fn nt_user_enum_display_settings(
        &self,
        device_name: Option<&str>,
        mode_num: u32,
    ) -> Option<DevModeW> {
        self.enum_display_settings_ex_w(device_name, mode_num, 0)
    }

    /// Win32 `EnumDisplaySettingsExW`.
    pub fn enum_display_settings_ex_w(
        &self,
        device_name: Option<&str>,
        mode_num: u32,
        _flags: u32,
    ) -> Option<DevModeW> {
        let mon_idx = self.find_monitor_by_device(device_name)?;
        let mon = &self.monitors[mon_idx];

        match mode_num {
            ENUM_CURRENT_SETTINGS => Some(DevModeW::new_display_mode(
                &mon.device_name,
                mon.rc_monitor.width() as u32,
                mon.rc_monitor.height() as u32,
                mon.bits_per_pel,
                mon.frequency,
                mon.rc_monitor.left,
                mon.rc_monitor.top,
                mon.dpi_x as u16,
            )),
            ENUM_REGISTRY_SETTINGS => Some(DevModeW::new_display_mode(
                &mon.device_name,
                self.registry_mode.width,
                self.registry_mode.height,
                self.registry_mode.bits_per_pel,
                self.registry_mode.frequency,
                mon.rc_monitor.left,
                mon.rc_monitor.top,
                mon.dpi_x as u16,
            )),
            idx => {
                let entry = self.modes.get(idx as usize)?;
                Some(DevModeW::new_display_mode(
                    &mon.device_name,
                    entry.width,
                    entry.height,
                    entry.bits_per_pel,
                    entry.frequency,
                    mon.rc_monitor.left,
                    mon.rc_monitor.top,
                    mon.dpi_x as u16,
                ))
            }
        }
    }

    // ------------------------------------------------------------------------
    // ChangeDisplaySettings / NtUserChangeDisplaySettings
    // ------------------------------------------------------------------------

    /// NT 5.1 `NtUserChangeDisplaySettings`.
    pub fn nt_user_change_display_settings(
        &mut self,
        device_name: Option<&str>,
        dev_mode: Option<&DevModeW>,
        flags: u32,
    ) -> i32 {
        self.change_display_settings_ex_w(device_name, dev_mode, flags)
    }

    /// Win32 `ChangeDisplaySettingsExW`.
    ///
    /// Accepts the active host viewport, every standard VBE/EDID mode, AND any
    /// arbitrary valid resolution `(320..=16384, 200..=16384)` with `bpp in {8,16,24,32}`
    /// so resizing the host window NEVER fails with `DISP_CHANGE_BADMODE`.
    pub fn change_display_settings_ex_w(
        &mut self,
        device_name: Option<&str>,
        dev_mode: Option<&DevModeW>,
        flags: u32,
    ) -> i32 {
        if (flags & !CDS_VALID_FLAGS) != 0 {
            return DISP_CHANGE_BADFLAGS;
        }
        // Win32 rule: CDS_NORESET requires CDS_UPDATEREGISTRY.
        if (flags & CDS_NORESET) != 0 && (flags & CDS_UPDATEREGISTRY) == 0 {
            return DISP_CHANGE_BADFLAGS;
        }

        let Some(mon_idx) = self.find_monitor_by_device(device_name) else {
            return DISP_CHANGE_BADPARAM;
        };

        let target = match dev_mode {
            None => {
                // NULL dev_mode resets to staged pending mode or registry mode.
                self.pending_mode.unwrap_or(self.registry_mode)
            }
            Some(dm) => {
                let cur = &self.monitors[mon_idx];
                let width = if (dm.dm_fields & DM_PELSWIDTH) != 0 {
                    dm.dm_pels_width
                } else {
                    cur.rc_monitor.width() as u32
                };
                let height = if (dm.dm_fields & DM_PELSHEIGHT) != 0 {
                    dm.dm_pels_height
                } else {
                    cur.rc_monitor.height() as u32
                };
                let bpp = if (dm.dm_fields & DM_BITSPERPEL) != 0 {
                    dm.dm_bits_per_pel
                } else {
                    cur.bits_per_pel
                };
                let freq = if (dm.dm_fields & DM_DISPLAYFREQUENCY) != 0 && dm.dm_display_frequency > 0 {
                    dm.dm_display_frequency
                } else {
                    cur.frequency
                };

                if !is_valid_mode(width, height, bpp, freq) {
                    return DISP_CHANGE_BADMODE;
                }
                DisplayModeEntry {
                    width,
                    height,
                    bits_per_pel: bpp,
                    frequency: freq,
                }
            }
        };

        // CDS_TEST validates without mutating active state or broadcasting.
        if (flags & CDS_TEST) != 0 {
            return DISP_CHANGE_SUCCESSFUL;
        }

        if (flags & CDS_UPDATEREGISTRY) != 0 {
            self.registry_mode = target;
        }

        if (flags & CDS_NORESET) != 0 {
            self.pending_mode = Some(target);
            return DISP_CHANGE_SUCCESSFUL;
        }

        self.pending_mode = None;
        self.apply_mode_change(mon_idx, target, dev_mode.and_then(|dm| {
            if (dm.dm_fields & DM_POSITION) != 0 {
                Some(Point::new(dm.dm_position_x, dm.dm_position_y))
            } else {
                None
            }
        }));

        DISP_CHANGE_SUCCESSFUL
    }

    fn apply_mode_change(
        &mut self,
        mon_idx: usize,
        target: DisplayModeEntry,
        new_pos: Option<Point>,
    ) {
        let is_primary = self.monitors[mon_idx].is_primary;
        let old_work = self.monitors[mon_idx].rc_work;

        let origin = new_pos.unwrap_or_else(|| {
            let r = self.monitors[mon_idx].rc_monitor;
            Point::new(r.left, r.top)
        });
        let new_mon_rect = Rect::from_xywh(
            origin.x,
            origin.y,
            target.width as i32,
            target.height as i32,
        );

        {
            let mon = &mut self.monitors[mon_idx];
            mon.rc_monitor = new_mon_rect;
            mon.bits_per_pel = target.bits_per_pel;
            mon.frequency = target.frequency;
            mon.custom_work_area = None;
            mon.rc_work = if mon.is_primary {
                compute_work_area(new_mon_rect, self.edition, self.taskbar_edge)
            } else {
                new_mon_rect
            };
        }

        if is_primary {
            self.host_width = target.width;
            self.host_height = target.height;
            self.pdev.width = target.width;
            self.pdev.height = target.height;
            self.pdev.bits_per_pel = target.bits_per_pel;
            self.pdev.frequency = target.frequency;
            self.pdev.generation = self.pdev.generation.saturating_add(1);
            self.rebuild_mode_table();
        }

        let new_work = self.monitors[mon_idx].rc_work;
        self.relayout_windows_for_resize();

        // Broadcast WM_DISPLAYCHANGE (wParam = bpp, lParam = MAKELPARAM(w, h))
        // per NT 5.1 fullscr.c!xxxBroadcastDisplaySettingsChange.
        let disp_wparam = self.pdev.bits_per_pel as usize;
        let disp_lparam = make_lparam(self.pdev.width as u16, self.pdev.height as u16);
        self.broadcast_to_all_top_level(WM_DISPLAYCHANGE, disp_wparam, disp_lparam);

        if new_work != old_work {
            self.broadcast_to_all_top_level(WM_SETTINGCHANGE, SPI_SETWORKAREA as usize, 0);
        }
    }

    fn broadcast_to_all_top_level(&mut self, msg: u32, w_param: usize, l_param: isize) {
        for win in &self.windows {
            self.broadcast_log.push(BroadcastMessage {
                hwnd: win.hwnd,
                msg,
                w_param,
                l_param,
            });
        }
        // Always include an explicit HWND_BROADCAST record so headless dispatchers
        // with zero registered windows still observe the broadcast.
        self.broadcast_log.push(BroadcastMessage {
            hwnd: HWND_BROADCAST,
            msg,
            w_param,
            l_param,
        });
    }

    // ------------------------------------------------------------------------
    // Window Relayout on Display Resize
    // ------------------------------------------------------------------------

    /// Re-maximize maximized/fullscreen windows, reposition the taskbar, and clamp
    /// restored top-level windows into the updated desktop work area.
    pub fn relayout_windows_for_resize(&mut self) {
        let primary = self.primary_monitor();
        let screen = primary.rc_monitor;
        let work = primary.rc_work;
        let tb_rect = compute_taskbar_rect(screen, self.edition, self.taskbar_edge);

        for win in &mut self.windows {
            if win.is_taskbar {
                win.rect = tb_rect;
                win.normal_rect = tb_rect;
                continue;
            }

            if win.is_minimized {
                continue;
            }

            if win.is_fullscreen {
                win.rect = screen;
                continue;
            }

            if win.is_maximized {
                win.rect = work;
                continue;
            }

            // Clamp restored window so it fits within the new work area and stays reachable.
            let mut w = win.rect.width().min(work.width()).max(1);
            let mut h = win.rect.height().min(work.height()).max(1);
            if work.width() == 0 {
                w = 0;
            }
            if work.height() == 0 {
                h = 0;
            }
            let max_left = (work.right - w).max(work.left);
            let max_top = (work.bottom - h).max(work.top);
            let left = win.rect.left.clamp(work.left, max_left);
            let top = win.rect.top.clamp(work.top, max_top);
            win.rect = Rect::from_xywh(left, top, w, h);
            win.normal_rect = win.rect;
        }
    }

    // ------------------------------------------------------------------------
    // GetSystemMetrics
    // ------------------------------------------------------------------------

    /// Win32 `GetSystemMetrics` covering all screen, virtual screen, monitor,
    /// maximized, track, and frame metrics.
    pub fn get_system_metrics(&self, index: i32) -> i32 {
        let primary = self.primary_monitor();
        let vrect = self.virtual_screen_rect();
        let caption_h = self.edition.caption_height();
        let size_frame = self.edition.size_frame();
        let padded = self.edition.padded_border();

        match index {
            SM_CXSCREEN => primary.rc_monitor.width(),
            SM_CYSCREEN => primary.rc_monitor.height(),
            SM_CYCAPTION => caption_h,
            SM_CXBORDER | SM_CYBORDER => 1,
            SM_CXFULLSCREEN => primary.rc_work.width(),
            SM_CYFULLSCREEN => (primary.rc_work.height() - caption_h).max(0),
            SM_CXSIZEFRAME => size_frame,
            SM_CYSIZEFRAME => size_frame,
            SM_CXMINTRACK => 112,
            SM_CYMINTRACK => caption_h + 2 * size_frame,
            SM_CXMAXTRACK => vrect.width() + 2 * (size_frame + padded) + 4,
            SM_CYMAXTRACK => vrect.height() + 2 * (size_frame + padded) + 4,
            SM_CXMAXIMIZED => primary.rc_work.width() + 2 * (size_frame + padded),
            SM_CYMAXIMIZED => primary.rc_work.height() + 2 * (size_frame + padded),
            SM_XVIRTUALSCREEN => vrect.left,
            SM_YVIRTUALSCREEN => vrect.top,
            SM_CXVIRTUALSCREEN => vrect.width(),
            SM_CYVIRTUALSCREEN => vrect.height(),
            SM_CMONITORS => self.monitors.len() as i32,
            SM_SAMEDISPLAYFORMAT => {
                let bpp = primary.bits_per_pel;
                if self.monitors.iter().all(|m| m.bits_per_pel == bpp) {
                    1
                } else {
                    0
                }
            }
            SM_CXPADDEDBORDER => padded,
            _ => 0,
        }
    }

    /// Bounding rectangle covering all active monitors.
    pub fn virtual_screen_rect(&self) -> Rect {
        let mut left = i32::MAX;
        let mut top = i32::MAX;
        let mut right = i32::MIN;
        let mut bottom = i32::MIN;
        for m in &self.monitors {
            left = left.min(m.rc_monitor.left);
            top = top.min(m.rc_monitor.top);
            right = right.max(m.rc_monitor.right);
            bottom = bottom.max(m.rc_monitor.bottom);
        }
        if left >= right || top >= bottom {
            Rect::default()
        } else {
            Rect {
                left,
                top,
                right,
                bottom,
            }
        }
    }

    // ------------------------------------------------------------------------
    // SystemParametersInfo (SPI_GETWORKAREA / SPI_SETWORKAREA)
    // ------------------------------------------------------------------------

    /// Win32 `SystemParametersInfoW` for `SPI_GETWORKAREA` (`0x0030`) and
    /// `SPI_SETWORKAREA` (`0x002F`).
    pub fn system_parameters_info_work_area(
        &mut self,
        ui_action: u32,
        work_area: Option<Rect>,
        f_win_ini: u32,
    ) -> Option<Rect> {
        match ui_action {
            SPI_GETWORKAREA => Some(self.primary_monitor().rc_work),
            SPI_SETWORKAREA => {
                let requested = work_area?;
                let primary_mon = self.primary_monitor().rc_monitor;
                let clamped = requested.intersect(&primary_mon)?;
                if let Some(m) = self.primary_monitor_mut() {
                    m.rc_work = clamped;
                    m.custom_work_area = Some(clamped);
                }
                self.relayout_windows_for_resize();
                if (f_win_ini & SPIF_SENDCHANGE) != 0 {
                    self.broadcast_to_all_top_level(
                        WM_SETTINGCHANGE,
                        SPI_SETWORKAREA as usize,
                        0,
                    );
                }
                Some(clamped)
            }
            _ => None,
        }
    }

    fn recompute_all_work_areas(&mut self, broadcast: bool) {
        let edition = self.edition;
        let edge = self.taskbar_edge;
        let mut changed = false;
        for m in &mut self.monitors {
            if m.is_primary && m.custom_work_area.is_none() {
                let new_work = compute_work_area(m.rc_monitor, edition, edge);
                if new_work != m.rc_work {
                    m.rc_work = new_work;
                    changed = true;
                }
            }
        }
        if changed {
            self.relayout_windows_for_resize();
            if broadcast {
                self.broadcast_to_all_top_level(WM_SETTINGCHANGE, SPI_SETWORKAREA as usize, 0);
            }
        }
    }

    // ------------------------------------------------------------------------
    // Monitor APIs (EnumDisplayMonitors, MonitorFrom*, GetMonitorInfoW)
    // ------------------------------------------------------------------------

    /// Win32 `EnumDisplayMonitors`. Returns `(hmonitor, clipped_rect)` for every
    /// monitor intersecting `clip_rect` (or all monitors if `clip_rect` is `None`).
    pub fn enum_display_monitors(&self, clip_rect: Option<Rect>) -> Vec<(u64, Rect)> {
        let mut out = Vec::with_capacity(self.monitors.len());
        for m in &self.monitors {
            match clip_rect {
                None => out.push((m.hmonitor, m.rc_monitor)),
                Some(clip) => {
                    if let Some(inter) = m.rc_monitor.intersect(&clip) {
                        out.push((m.hmonitor, inter));
                    }
                }
            }
        }
        out
    }

    /// Win32 `MonitorFromPoint`.
    pub fn monitor_from_point(&self, pt: Point, flags: u32) -> Option<u64> {
        if let Some(m) = self.monitors.iter().find(|m| m.rc_monitor.contains_point(pt)) {
            return Some(m.hmonitor);
        }
        match flags {
            MONITOR_DEFAULTTONULL => None,
            MONITOR_DEFAULTTOPRIMARY => Some(self.primary_monitor().hmonitor),
            MONITOR_DEFAULTTONEAREST => self
                .monitors
                .iter()
                .min_by_key(|m| m.rc_monitor.distance_sq_to_point(pt))
                .map(|m| m.hmonitor),
            _ => None,
        }
    }

    /// Win32 `MonitorFromRect`.
    pub fn monitor_from_rect(&self, rc: Rect, flags: u32) -> Option<u64> {
        let mut best: Option<(u64, i64)> = None;
        for m in &self.monitors {
            let area = m.rc_monitor.intersection_area(&rc);
            if area > 0 && best.map_or(true, |(_, best_area)| area > best_area) {
                best = Some((m.hmonitor, area));
            }
        }
        if let Some((hm, _)) = best {
            return Some(hm);
        }
        match flags {
            MONITOR_DEFAULTTONULL => None,
            MONITOR_DEFAULTTOPRIMARY => Some(self.primary_monitor().hmonitor),
            MONITOR_DEFAULTTONEAREST => self
                .monitors
                .iter()
                .min_by_key(|m| m.rc_monitor.distance_sq_to_rect(&rc))
                .map(|m| m.hmonitor),
            _ => None,
        }
    }

    /// Win32 `MonitorFromWindow`.
    pub fn monitor_from_window(&self, hwnd: u64, flags: u32) -> Option<u64> {
        if let Some(win) = self.windows.iter().find(|w| w.hwnd == hwnd) {
            self.monitor_from_rect(win.rect, flags)
        } else {
            match flags {
                MONITOR_DEFAULTTONULL => None,
                MONITOR_DEFAULTTOPRIMARY | MONITOR_DEFAULTTONEAREST => {
                    Some(self.primary_monitor().hmonitor)
                }
                _ => None,
            }
        }
    }

    /// Win32 `GetMonitorInfoW` returning `MONITORINFOEXW`.
    pub fn get_monitor_info_w(&self, hmonitor: u64) -> Option<MonitorInfoExW> {
        let mon = self.monitors.iter().find(|m| m.hmonitor == hmonitor)?;
        Some(MonitorInfoExW {
            cb_size: 104, // sizeof(MONITORINFOEXW) on Win32
            rc_monitor: mon.rc_monitor,
            rc_work: mon.rc_work,
            dw_flags: if mon.is_primary {
                MONITORINFOF_PRIMARY
            } else {
                0
            },
            sz_device: encode_utf16_fixed(&mon.device_name),
        })
    }

    // ------------------------------------------------------------------------
    // GDI GetDeviceCaps
    // ------------------------------------------------------------------------

    /// Win32 `gdi32!GetDeviceCaps` for a display DC.
    pub fn gdi_get_device_caps(&self, index: i32) -> i32 {
        let pdev = &self.pdev;
        let dpi_x = pdev.dpi_x.max(96);
        let dpi_y = pdev.dpi_y.max(96);
        match index {
            DRIVERVERSION => 0x4000,
            TECHNOLOGY => DT_RASDISPLAY,
            HORZSIZE => ((pdev.width as u64 * 254 + (dpi_x as u64 * 5)) / (dpi_x as u64 * 10)) as i32,
            VERTSIZE => ((pdev.height as u64 * 254 + (dpi_y as u64 * 5)) / (dpi_y as u64 * 10)) as i32,
            HORZRES => pdev.width as i32,
            VERTRES => pdev.height as i32,
            BITSPIXEL => pdev.bits_per_pel as i32,
            PLANES => 1,
            LOGPIXELSX => dpi_x as i32,
            LOGPIXELSY => dpi_y as i32,
            VREFRESH => pdev.frequency as i32,
            DESKTOPVERTRES => pdev.height as i32,
            DESKTOPHORZRES => pdev.width as i32,
            BLTALIGNMENT => 0,
            _ => 0,
        }
    }

    /// Win10 `GetDpiForSystem`.
    pub fn get_dpi_for_system(&self) -> u32 {
        self.pdev.dpi_x
    }

    /// Win8.1+ `GetDpiForMonitor`.
    pub fn get_dpi_for_monitor(&self, hmonitor: u64) -> Option<(u32, u32)> {
        let mon = self.monitors.iter().find(|m| m.hmonitor == hmonitor)?;
        Some((mon.dpi_x, mon.dpi_y))
    }

    /// Win10 `GetDpiForWindow`.
    pub fn get_dpi_for_window(&self, hwnd: u64) -> u32 {
        self.monitor_from_window(hwnd, MONITOR_DEFAULTTONEAREST)
            .and_then(|hm| self.get_dpi_for_monitor(hm))
            .map(|(dx, _)| dx)
            .unwrap_or(self.pdev.dpi_x)
    }

    // ------------------------------------------------------------------------
    // Win7/10/11 CCD APIs (QueryDisplayConfig / SetDisplayConfig)
    // ------------------------------------------------------------------------

    /// Win7/10/11 `QueryDisplayConfig`.
    pub fn query_display_config(
        &self,
        flags: u32,
    ) -> Result<
        (
            Vec<DisplayConfigPathInfo>,
            Vec<DisplayConfigModeInfo>,
            DisplayConfigTopologyId,
        ),
        u32,
    > {
        if flags == 0
            || (flags & !(QDC_ALL_PATHS | QDC_ONLY_ACTIVE_PATHS | QDC_DATABASE_CURRENT)) != 0
        {
            return Err(ERROR_INVALID_PARAMETER);
        }

        let adapter = Luid {
            low_part: 0x0000_0001,
            high_part: 0,
        };
        let mut paths = Vec::with_capacity(self.monitors.len());
        let mut modes = Vec::with_capacity(self.monitors.len() * 2);

        for (i, mon) in self.monitors.iter().enumerate() {
            let src_idx = modes.len() as u32;
            modes.push(DisplayConfigModeInfo::Source {
                id: i as u32,
                adapter_id: adapter,
                mode: DisplayConfigSourceMode {
                    width: mon.rc_monitor.width() as u32,
                    height: mon.rc_monitor.height() as u32,
                    pixel_format: DisplayConfigPixelFormat::from_bpp(mon.bits_per_pel)
                        .unwrap_or(DisplayConfigPixelFormat::Bpp32),
                    position: Point::new(mon.rc_monitor.left, mon.rc_monitor.top),
                },
            });

            let tgt_idx = modes.len() as u32;
            modes.push(DisplayConfigModeInfo::Target {
                id: i as u32,
                adapter_id: adapter,
                mode: DisplayConfigTargetMode {
                    active_width: mon.rc_monitor.width() as u32,
                    active_height: mon.rc_monitor.height() as u32,
                    refresh_rate: DisplayConfigRational {
                        numerator: mon.frequency,
                        denominator: 1,
                    },
                },
            });

            paths.push(DisplayConfigPathInfo {
                source_info: DisplayConfigPathSourceInfo {
                    adapter_id: adapter,
                    id: i as u32,
                    mode_info_idx: src_idx,
                    status_flags: 0,
                },
                target_info: DisplayConfigPathTargetInfo {
                    adapter_id: adapter,
                    id: i as u32,
                    mode_info_idx: tgt_idx,
                    refresh_rate: DisplayConfigRational {
                        numerator: mon.frequency,
                        denominator: 1,
                    },
                    target_available: true,
                    status_flags: 0,
                },
                flags: DISPLAYCONFIG_PATH_ACTIVE,
            });
        }

        Ok((paths, modes, self.topology))
    }

    /// Win7/10/11 `SetDisplayConfig` for instant live desktop resize and topology updates.
    pub fn set_display_config(
        &mut self,
        paths: &[DisplayConfigPathInfo],
        modes: &[DisplayConfigModeInfo],
        flags: u32,
    ) -> u32 {
        let wants_validate = (flags & SDC_VALIDATE) != 0;
        let wants_apply = (flags & SDC_APPLY) != 0;
        if !wants_validate && !wants_apply {
            return ERROR_INVALID_PARAMETER;
        }

        // Validate supplied source/target modes when SDC_USE_SUPPLIED_DISPLAY_CONFIG is set.
        if (flags & SDC_USE_SUPPLIED_DISPLAY_CONFIG) != 0 {
            if paths.is_empty() || modes.is_empty() {
                return ERROR_INVALID_PARAMETER;
            }
            for path in paths {
                if (path.flags & DISPLAYCONFIG_PATH_ACTIVE) == 0 {
                    continue;
                }
                let Some(DisplayConfigModeInfo::Source { mode, .. }) =
                    modes.get(path.source_info.mode_info_idx as usize)
                else {
                    return ERROR_INVALID_PARAMETER;
                };
                if !is_valid_mode(mode.width, mode.height, mode.pixel_format.to_bpp(), 60) {
                    return ERROR_GEN_FAILURE;
                }
            }
        }

        if wants_validate && !wants_apply {
            return ERROR_SUCCESS;
        }

        // Update topology if a topology flag was specified.
        if (flags & SDC_TOPOLOGY_INTERNAL) != 0 {
            self.topology = DisplayConfigTopologyId::Internal;
        } else if (flags & SDC_TOPOLOGY_CLONE) != 0 {
            self.topology = DisplayConfigTopologyId::Clone;
        } else if (flags & SDC_TOPOLOGY_EXTEND) != 0 {
            self.topology = DisplayConfigTopologyId::Extend;
        } else if (flags & SDC_TOPOLOGY_EXTERNAL) != 0 {
            self.topology = DisplayConfigTopologyId::External;
        }

        if (flags & SDC_USE_SUPPLIED_DISPLAY_CONFIG) != 0 {
            for (i, path) in paths.iter().enumerate() {
                if (path.flags & DISPLAYCONFIG_PATH_ACTIVE) == 0 {
                    continue;
                }
                if let Some(DisplayConfigModeInfo::Source { mode, .. }) =
                    modes.get(path.source_info.mode_info_idx as usize)
                {
                    let freq = if let Some(DisplayConfigModeInfo::Target { mode: tgt, .. }) =
                        modes.get(path.target_info.mode_info_idx as usize)
                    {
                        if tgt.refresh_rate.denominator > 0 && tgt.refresh_rate.numerator > 0 {
                            tgt.refresh_rate.numerator / tgt.refresh_rate.denominator
                        } else {
                            60
                        }
                    } else {
                        60
                    };

                    let entry = DisplayModeEntry {
                        width: mode.width,
                        height: mode.height,
                        bits_per_pel: mode.pixel_format.to_bpp(),
                        frequency: freq.max(1),
                    };

                    if i < self.monitors.len() {
                        if (flags & SDC_SAVE_TO_DATABASE) != 0 && self.monitors[i].is_primary {
                            self.registry_mode = entry;
                        }
                        self.apply_mode_change(i, entry, Some(mode.position));
                    }
                }
            }
        }

        ERROR_SUCCESS
    }
}

// ============================================================================
// Pure Helper Functions
// ============================================================================

pub const fn is_valid_dimensions(width: u32, height: u32) -> bool {
    width >= MIN_DISPLAY_WIDTH
        && width <= MAX_DISPLAY_WIDTH
        && height >= MIN_DISPLAY_HEIGHT
        && height <= MAX_DISPLAY_HEIGHT
}

pub const fn is_valid_bpp(bpp: u32) -> bool {
    matches!(bpp, 8 | 16 | 24 | 32)
}

pub const fn is_valid_mode(width: u32, height: u32, bpp: u32, freq: u32) -> bool {
    is_valid_dimensions(width, height) && is_valid_bpp(bpp) && freq >= 1 && freq <= 500
}

/// Compute the desktop work area by subtracting the edition's taskbar from the monitor rect.
pub fn compute_work_area(
    monitor_rect: Rect,
    edition: WindowsEdition,
    edge: TaskbarEdge,
) -> Rect {
    let tb = edition.taskbar_height();
    match edge {
        TaskbarEdge::Bottom => Rect {
            left: monitor_rect.left,
            top: monitor_rect.top,
            right: monitor_rect.right,
            bottom: (monitor_rect.bottom - tb).max(monitor_rect.top),
        },
        TaskbarEdge::Top => Rect {
            left: monitor_rect.left,
            top: (monitor_rect.top + tb).min(monitor_rect.bottom),
            right: monitor_rect.right,
            bottom: monitor_rect.bottom,
        },
        TaskbarEdge::Left => Rect {
            left: (monitor_rect.left + tb).min(monitor_rect.right),
            top: monitor_rect.top,
            right: monitor_rect.right,
            bottom: monitor_rect.bottom,
        },
        TaskbarEdge::Right => Rect {
            left: monitor_rect.left,
            top: monitor_rect.top,
            right: (monitor_rect.right - tb).max(monitor_rect.left),
            bottom: monitor_rect.bottom,
        },
        TaskbarEdge::AutoHide => monitor_rect,
    }
}

/// Compute the docked taskbar rectangle for the primary monitor.
pub fn compute_taskbar_rect(
    monitor_rect: Rect,
    edition: WindowsEdition,
    edge: TaskbarEdge,
) -> Rect {
    let tb = edition.taskbar_height();
    match edge {
        TaskbarEdge::Bottom => Rect {
            left: monitor_rect.left,
            top: (monitor_rect.bottom - tb).max(monitor_rect.top),
            right: monitor_rect.right,
            bottom: monitor_rect.bottom,
        },
        TaskbarEdge::Top => Rect {
            left: monitor_rect.left,
            top: monitor_rect.top,
            right: monitor_rect.right,
            bottom: (monitor_rect.top + tb).min(monitor_rect.bottom),
        },
        TaskbarEdge::Left => Rect {
            left: monitor_rect.left,
            top: monitor_rect.top,
            right: (monitor_rect.left + tb).min(monitor_rect.right),
            bottom: monitor_rect.bottom,
        },
        TaskbarEdge::Right => Rect {
            left: (monitor_rect.right - tb).max(monitor_rect.left),
            top: monitor_rect.top,
            right: monitor_rect.right,
            bottom: monitor_rect.bottom,
        },
        TaskbarEdge::AutoHide => Rect::from_xywh(monitor_rect.left, monitor_rect.bottom - 2, monitor_rect.width(), 2),
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arbitrary_viewport_resize_1364x718_and_mode_index_zero() {
        let mut mgr = DisplayModeManager::new(1024, 768, WindowsEdition::Xp);

        // Index 0 must always be the current host viewport.
        let m0 = mgr
            .nt_user_enum_display_settings(None, 0)
            .expect("index 0 mode");
        assert_eq!(m0.dm_pels_width, 1024);
        assert_eq!(m0.dm_pels_height, 768);
        assert_eq!(m0.dm_bits_per_pel, 32);

        // Resize to arbitrary non-standard host viewport 1364x718.
        let rc = mgr.sync_host_viewport(1364, 718);
        assert_eq!(rc, DISP_CHANGE_SUCCESSFUL);

        // Index 0 and ENUM_CURRENT_SETTINGS must both report 1364x718.
        let m0_after = mgr
            .nt_user_enum_display_settings(Some("\\\\.\\DISPLAY1"), 0)
            .expect("index 0 after resize");
        assert_eq!(m0_after.dm_pels_width, 1364);
        assert_eq!(m0_after.dm_pels_height, 718);

        let cur = mgr
            .nt_user_enum_display_settings(None, ENUM_CURRENT_SETTINGS)
            .expect("current settings");
        assert_eq!(cur.dm_pels_width, 1364);
        assert_eq!(cur.dm_pels_height, 718);
        assert_eq!(cur.dm_bits_per_pel, 32);
        assert_eq!(cur.dm_display_frequency, 60);

        // Metrics reflect 1364x718 immediately.
        assert_eq!(mgr.get_system_metrics(SM_CXSCREEN), 1364);
        assert_eq!(mgr.get_system_metrics(SM_CYSCREEN), 718);
        assert_eq!(mgr.get_system_metrics(SM_CXVIRTUALSCREEN), 1364);
        assert_eq!(mgr.get_system_metrics(SM_CYVIRTUALSCREEN), 718);

        // Invalid modes still fail with DISP_CHANGE_BADMODE.
        let bad = DevModeW::with_resolution(0, 718, 32, 60);
        assert_eq!(
            mgr.nt_user_change_display_settings(None, Some(&bad), 0),
            DISP_CHANGE_BADMODE
        );
        let bad_bpp = DevModeW::with_resolution(1364, 718, 7, 60);
        assert_eq!(
            mgr.nt_user_change_display_settings(None, Some(&bad_bpp), 0),
            DISP_CHANGE_BADMODE
        );
    }

    #[test]
    fn wm_displaychange_and_wm_settingchange_broadcast() {
        let mut mgr = DisplayModeManager::new(800, 600, WindowsEdition::Win10);
        mgr.register_window(TrackedWindow::new(0x1001, Rect::from_xywh(10, 10, 400, 300)));
        mgr.register_window(TrackedWindow::new(0x1002, Rect::from_xywh(50, 50, 500, 400)));

        let dm = DevModeW::with_resolution(1912, 986, 32, 60);
        assert_eq!(
            mgr.change_display_settings_ex_w(None, Some(&dm), CDS_UPDATEREGISTRY),
            DISP_CHANGE_SUCCESSFUL
        );

        let msgs = mgr.drain_broadcast_messages();
        let expected_lparam = make_lparam(1912, 986);

        // Every tracked window + HWND_BROADCAST receives WM_DISPLAYCHANGE.
        let disp_msgs: Vec<_> = msgs
            .iter()
            .filter(|m| m.msg == WM_DISPLAYCHANGE)
            .collect();
        assert_eq!(disp_msgs.len(), 3);
        for m in disp_msgs {
            assert_eq!(m.w_param, 32);
            assert_eq!(m.l_param, expected_lparam);
        }

        // Work area changed, so WM_SETTINGCHANGE (SPI_SETWORKAREA) is also broadcast.
        let set_msgs: Vec<_> = msgs
            .iter()
            .filter(|m| m.msg == WM_SETTINGCHANGE && m.w_param == SPI_SETWORKAREA as usize)
            .collect();
        assert_eq!(set_msgs.len(), 3);
    }

    #[test]
    fn maximized_fullscreen_taskbar_and_clamped_window_auto_relayout() {
        let mut mgr = DisplayModeManager::new(1024, 768, WindowsEdition::Xp);

        let mut max_win = TrackedWindow::new(0x2001, Rect::from_xywh(0, 0, 1024, 738));
        max_win.is_maximized = true;
        max_win.normal_rect = Rect::from_xywh(100, 100, 500, 400);

        let mut fs_win = TrackedWindow::new(0x2002, Rect::from_xywh(0, 0, 1024, 768));
        fs_win.is_fullscreen = true;

        let mut tb_win = TrackedWindow::new(0x2003, Rect::from_xywh(0, 738, 1024, 30));
        tb_win.is_taskbar = true;

        let normal_win = TrackedWindow::new(0x2004, Rect::from_xywh(700, 500, 300, 200));

        mgr.register_window(max_win);
        mgr.register_window(fs_win);
        mgr.register_window(tb_win);
        mgr.register_window(normal_win);

        // Grow to 1600x900 (XP taskbar = 30px -> work area = 1600x870).
        assert_eq!(mgr.sync_host_viewport(1600, 900), DISP_CHANGE_SUCCESSFUL);
        assert_eq!(mgr.windows[0].rect, Rect::from_xywh(0, 0, 1600, 870));
        assert_eq!(mgr.windows[0].normal_rect, Rect::from_xywh(100, 100, 500, 400));
        assert_eq!(mgr.windows[1].rect, Rect::from_xywh(0, 0, 1600, 900));
        assert_eq!(mgr.windows[2].rect, Rect::from_xywh(0, 870, 1600, 30));

        // Shrink to 847x613 (work area = 847x583); normal_win must clamp inside work area.
        assert_eq!(mgr.sync_host_viewport(847, 613), DISP_CHANGE_SUCCESSFUL);
        assert_eq!(mgr.windows[0].rect, Rect::from_xywh(0, 0, 847, 583));
        assert_eq!(mgr.windows[3].rect.right <= 847, true);
        assert_eq!(mgr.windows[3].rect.bottom <= 583, true);
        assert_eq!(mgr.windows[3].rect.width(), 300);
        assert_eq!(mgr.windows[3].rect.height(), 200);
    }

    #[test]
    fn spi_getworkarea_taskbar_subtraction_across_all_editions() {
        let cases = [
            (WindowsEdition::Classic, 28),
            (WindowsEdition::Xp, 30),
            (WindowsEdition::Win7, 40),
            (WindowsEdition::Win10, 40),
            (WindowsEdition::Win11, 48),
        ];

        for (edition, tb_h) in cases {
            let mut mgr = DisplayModeManager::new(1280, 720, edition);
            let wa = mgr
                .system_parameters_info_work_area(SPI_GETWORKAREA, None, 0)
                .expect("work area");
            assert_eq!(wa, Rect::from_xywh(0, 0, 1280, 720 - tb_h));
        }

        // SPI_SETWORKAREA clamps and updates work area.
        let mut mgr = DisplayModeManager::new(1280, 720, WindowsEdition::Win11);
        let custom = Rect::from_xywh(0, 0, 1280, 650);
        let applied = mgr
            .system_parameters_info_work_area(SPI_SETWORKAREA, Some(custom), SPIF_SENDCHANGE)
            .expect("set work area");
        assert_eq!(applied, custom);
        assert_eq!(
            mgr.system_parameters_info_work_area(SPI_GETWORKAREA, None, 0),
            Some(custom)
        );
    }

    #[test]
    fn get_device_caps_and_monitor_apis() {
        let mut mgr = DisplayModeManager::new(1364, 718, WindowsEdition::Win10);
        mgr.set_dpi(120, 120);

        assert_eq!(mgr.gdi_get_device_caps(HORZRES), 1364);
        assert_eq!(mgr.gdi_get_device_caps(VERTRES), 718);
        assert_eq!(mgr.gdi_get_device_caps(DESKTOPHORZRES), 1364);
        assert_eq!(mgr.gdi_get_device_caps(DESKTOPVERTRES), 718);
        assert_eq!(mgr.gdi_get_device_caps(BITSPIXEL), 32);
        assert_eq!(mgr.gdi_get_device_caps(PLANES), 1);
        assert_eq!(mgr.gdi_get_device_caps(LOGPIXELSX), 120);
        assert_eq!(mgr.gdi_get_device_caps(LOGPIXELSY), 120);
        assert_eq!(mgr.gdi_get_device_caps(VREFRESH), 60);

        // Add second monitor to the right.
        let hm2 = mgr.add_monitor(Rect::from_xywh(1364, 0, 1920, 1080), 32, 60, 96);
        assert_eq!(mgr.get_system_metrics(SM_CMONITORS), 2);
        assert_eq!(mgr.get_system_metrics(SM_CXVIRTUALSCREEN), 1364 + 1920);
        assert_eq!(mgr.get_system_metrics(SM_CYVIRTUALSCREEN), 1080);

        let all = mgr.enum_display_monitors(None);
        assert_eq!(all.len(), 2);

        let hm_hit = mgr.monitor_from_point(Point::new(1500, 200), MONITOR_DEFAULTTONULL);
        assert_eq!(hm_hit, Some(hm2));

        let info1 = mgr.get_monitor_info_w(all[0].0).expect("primary info");
        assert_eq!(info1.dw_flags, MONITORINFOF_PRIMARY);
        assert_eq!(info1.device_name_string(), "\\\\.\\DISPLAY1");

        let info2 = mgr.get_monitor_info_w(hm2).expect("secondary info");
        assert_eq!(info2.dw_flags, 0);
        assert_eq!(info2.device_name_string(), "\\\\.\\DISPLAY2");
    }

    #[test]
    fn query_and_set_display_config_live_resize() {
        let mut mgr = DisplayModeManager::new(1024, 768, WindowsEdition::Win11);
        let (paths, mut modes, topo) = mgr
            .query_display_config(QDC_ONLY_ACTIVE_PATHS)
            .expect("query display config");
        assert_eq!(paths.len(), 1);
        assert_eq!(modes.len(), 2);
        assert_eq!(topo, DisplayConfigTopologyId::Internal);

        // Modify source mode to an arbitrary host viewport 1723x941.
        if let DisplayConfigModeInfo::Source { mode, .. } = &mut modes[0] {
            mode.width = 1723;
            mode.height = 941;
        }

        // Validate only does not mutate.
        assert_eq!(
            mgr.set_display_config(&paths, &modes, SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_VALIDATE),
            ERROR_SUCCESS
        );
        assert_eq!(mgr.get_system_metrics(SM_CXSCREEN), 1024);

        // Apply mutates PDEV, metrics, mode table index 0, and broadcasts WM_DISPLAYCHANGE.
        assert_eq!(
            mgr.set_display_config(
                &paths,
                &modes,
                SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_APPLY | SDC_SAVE_TO_DATABASE
            ),
            ERROR_SUCCESS
        );
        assert_eq!(mgr.get_system_metrics(SM_CXSCREEN), 1723);
        assert_eq!(mgr.get_system_metrics(SM_CYSCREEN), 941);
        assert_eq!(mgr.gdi_get_device_caps(HORZRES), 1723);
        assert_eq!(mgr.gdi_get_device_caps(VERTRES), 941);
        assert_eq!(
            mgr.nt_user_enum_display_settings(None, 0).unwrap().dm_pels_width,
            1723
        );
        assert!(mgr
            .drain_broadcast_messages()
            .iter()
            .any(|m| m.msg == WM_DISPLAYCHANGE && m.l_param == make_lparam(1723, 941)));
    }

    #[test]
    fn cds_test_and_noreset_semantics() {
        let mut mgr = DisplayModeManager::new(1024, 768, WindowsEdition::Xp);
        let dm = DevModeW::with_resolution(1440, 900, 32, 60);

        // CDS_TEST does not change current mode.
        assert_eq!(
            mgr.change_display_settings_ex_w(None, Some(&dm), CDS_TEST),
            DISP_CHANGE_SUCCESSFUL
        );
        assert_eq!(mgr.get_system_metrics(SM_CXSCREEN), 1024);

        // CDS_NORESET without CDS_UPDATEREGISTRY returns DISP_CHANGE_BADFLAGS.
        assert_eq!(
            mgr.change_display_settings_ex_w(None, Some(&dm), CDS_NORESET),
            DISP_CHANGE_BADFLAGS
        );

        // CDS_UPDATEREGISTRY | CDS_NORESET stages without applying until NULL reset.
        assert_eq!(
            mgr.change_display_settings_ex_w(None, Some(&dm), CDS_UPDATEREGISTRY | CDS_NORESET),
            DISP_CHANGE_SUCCESSFUL
        );
        assert_eq!(mgr.get_system_metrics(SM_CXSCREEN), 1024);
        assert_eq!(
            mgr.change_display_settings_ex_w(None, None, 0),
            DISP_CHANGE_SUCCESSFUL
        );
        assert_eq!(mgr.get_system_metrics(SM_CXSCREEN), 1440);
        assert_eq!(mgr.get_system_metrics(SM_CYSCREEN), 900);
    }
}
