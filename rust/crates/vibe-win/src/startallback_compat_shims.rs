#![forbid(unsafe_code)]

//! Wave 334: StartAllBack Compatibility Shims for vibeDOS (`uxtheme.dll`,
//! `user32.dll`, buffered animations, and `HKCU\Software\StartIsBack`).
//!
//! Provides zero-unsafe, `core` + `alloc` implementations of the undocumented
//! Windows 10/11 APIs imported by `StartAllBackX64.dll`, `StartAllBackCfg.exe`,
//! `DarkMagicX64.dll`, and `StartAllBackLoaderX64.dll`:
//!
//! 1. `uxtheme.dll` undocumented dark-mode ordinals:
//!    - `#132` `ShouldAppsUseDarkMode`
//!    - `#133` `AllowDarkModeForWindow`
//!    - `#135` `SetPreferredAppMode` (and Win10 1809 `AllowDarkModeForApp`)
//!    - `#136` `FlushMenuThemes`
//!    - `#137` `IsDarkModeAllowedForWindow`
//!    - `#138` `ShouldSystemUseDarkMode`
//!    - `#139` `IsDarkModeAllowedForApp`
//! 2. `user32.dll` `SetWindowCompositionAttribute` and
//!    `GetWindowCompositionAttribute` (`WCA_ACCENT_POLICY = 19`,
//!    `WCA_USEDARKMODECOLORS = 26`, and related attributes).
//! 3. `uxtheme.dll` `BeginBufferedAnimation`, `EndBufferedAnimation`,
//!    `BufferedPaintRenderAnimation`, and `BufferedPaintStopAllAnimations`.
//! 4. `HKCU\Software\StartIsBack` registry defaults and subkeys.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Common Win32 Handle & Geometry Types
// ============================================================================

/// Win32 window handle (`HWND`).
pub type Hwnd = u64;
/// Win32 device context handle (`HDC`).
pub type Hdc = u64;
/// Win32 buffered animation handle (`HANIMATIONBUFFER`).
pub type HAnimationBuffer = u64;
/// Win32 `HRESULT`.
pub type HResult = i32;

pub const S_OK: HResult = 0;
pub const S_FALSE: HResult = 1;
pub const E_INVALIDARG: HResult = -2147024809; // 0x80070057
pub const E_HANDLE: HResult = -2147024890; // 0x80070006

/// Win32 `RECT` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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

    pub const fn width(&self) -> i32 {
        let w = self.right - self.left;
        if w > 0 { w } else { 0 }
    }

    pub const fn height(&self) -> i32 {
        let h = self.bottom - self.top;
        if h > 0 { h } else { 0 }
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }
}

// ============================================================================
// 1. uxtheme.dll Undocumented Dark-Mode Ordinals (132, 133, 135-139)
// ============================================================================

pub const UXTHEME_ORD_SHOULD_APPS_USE_DARK_MODE: u16 = 132;
pub const UXTHEME_ORD_ALLOW_DARK_MODE_FOR_WINDOW: u16 = 133;
pub const UXTHEME_ORD_SET_PREFERRED_APP_MODE: u16 = 135;
pub const UXTHEME_ORD_FLUSH_MENU_THEMES: u16 = 136;
pub const UXTHEME_ORD_IS_DARK_MODE_ALLOWED_FOR_WINDOW: u16 = 137;
pub const UXTHEME_ORD_SHOULD_SYSTEM_USE_DARK_MODE: u16 = 138;
pub const UXTHEME_ORD_IS_DARK_MODE_ALLOWED_FOR_APP: u16 = 139;

/// Windows 10 1903+ `PreferredAppMode` passed to `uxtheme.dll` ordinal `#135`.
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PreferredAppMode {
    /// Follow light mode regardless of system theme (default for legacy Win32 apps).
    #[default]
    Default = 0,
    /// Follow the user's system dark mode preference (`AppsUseLightTheme == 0`).
    AllowDark = 1,
    /// Always use dark mode even if the system is in light mode.
    ForceDark = 2,
    /// Always use light mode even if the system is in dark mode.
    ForceLight = 3,
    /// Sentinel value (`Max = 4`).
    Max = 4,
}

impl PreferredAppMode {
    pub const fn from_i32(value: i32) -> Option<Self> {
        match value {
            0 => Some(Self::Default),
            1 => Some(Self::AllowDark),
            2 => Some(Self::ForceDark),
            3 => Some(Self::ForceLight),
            4 => Some(Self::Max),
            _ => None,
        }
    }
}

/// Process-wide dark-mode state for `uxtheme.dll` ordinals `#132` to `#139`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UxThemeDarkModeState {
    /// Mirrors `HKCU\...\Themes\Personalize\AppsUseLightTheme == 0`.
    pub apps_use_dark_mode: bool,
    /// Mirrors `HKCU\...\Themes\Personalize\SystemUsesLightTheme == 0`.
    pub system_uses_dark_mode: bool,
    /// High-contrast accessibility mode disables immersive dark mode overrides.
    pub high_contrast: bool,
    /// Process-level preference set via ordinal `#135`.
    pub preferred_app_mode: PreferredAppMode,
    /// Per-window opt-in set via ordinal `#133` (`AllowDarkModeForWindow`).
    pub window_dark_allowed: BTreeMap<Hwnd, bool>,
    /// Incremented every time ordinal `#136` (`FlushMenuThemes`) is called.
    pub menu_theme_generation: u64,
    /// Cached menu theme entries cleared by `FlushMenuThemes`.
    pub cached_menu_themes: BTreeMap<Hwnd, u32>,
}

impl Default for UxThemeDarkModeState {
    fn default() -> Self {
        Self {
            apps_use_dark_mode: true,
            system_uses_dark_mode: true,
            high_contrast: false,
            preferred_app_mode: PreferredAppMode::Default,
            window_dark_allowed: BTreeMap::new(),
            menu_theme_generation: 1,
            cached_menu_themes: BTreeMap::new(),
        }
    }
}

impl UxThemeDarkModeState {
    pub fn new(apps_use_dark_mode: bool, system_uses_dark_mode: bool) -> Self {
        Self {
            apps_use_dark_mode,
            system_uses_dark_mode,
            ..Self::default()
        }
    }

    /// `uxtheme.dll` ordinal `#132`: `ShouldAppsUseDarkMode`.
    /// Returns true when user preference is dark and high contrast is off.
    pub fn should_apps_use_dark_mode(&self) -> bool {
        !self.high_contrast && self.apps_use_dark_mode
    }

    /// `uxtheme.dll` ordinal `#133`: `AllowDarkModeForWindow(HWND, BOOL)`.
    /// Records per-window dark mode opt-in and returns the previous value.
    pub fn allow_dark_mode_for_window(&mut self, hwnd: Hwnd, allow: bool) -> bool {
        if hwnd == 0 {
            return false;
        }
        self.window_dark_allowed.insert(hwnd, allow).unwrap_or(false)
    }

    /// `uxtheme.dll` ordinal `#135` (Windows 10 1903+): `SetPreferredAppMode`.
    /// Returns the previous `PreferredAppMode`.
    pub fn set_preferred_app_mode(&mut self, mode: PreferredAppMode) -> PreferredAppMode {
        let prev = self.preferred_app_mode;
        if mode != PreferredAppMode::Max {
            self.preferred_app_mode = mode;
        }
        prev
    }

    /// `uxtheme.dll` ordinal `#135` (Windows 10 1809 alias): `AllowDarkModeForApp`.
    /// Maps `true` to `AllowDark` and `false` to `Default`, returning whether dark
    /// mode was previously allowed for the app.
    pub fn allow_dark_mode_for_app(&mut self, allow: bool) -> bool {
        let prev = self.is_dark_mode_allowed_for_app();
        self.preferred_app_mode = if allow {
            PreferredAppMode::AllowDark
        } else {
            PreferredAppMode::Default
        };
        prev
    }

    /// `uxtheme.dll` ordinal `#136`: `FlushMenuThemes`.
    /// Clears cached popup/bar menu themes and advances the menu theme generation.
    pub fn flush_menu_themes(&mut self) -> u64 {
        self.cached_menu_themes.clear();
        self.menu_theme_generation = self.menu_theme_generation.wrapping_add(1);
        self.menu_theme_generation
    }

    /// `uxtheme.dll` ordinal `#137`: `IsDarkModeAllowedForWindow(HWND)`.
    /// True if both the app and the specific window allow dark mode, or if the
    /// app forces dark mode via `PreferredAppMode::ForceDark`.
    pub fn is_dark_mode_allowed_for_window(&self, hwnd: Hwnd) -> bool {
        if hwnd == 0 || self.high_contrast {
            return false;
        }
        match self.preferred_app_mode {
            PreferredAppMode::ForceLight => false,
            PreferredAppMode::ForceDark => true,
            PreferredAppMode::AllowDark => {
                self.window_dark_allowed.get(&hwnd).copied().unwrap_or(false)
            }
            PreferredAppMode::Default | PreferredAppMode::Max => false,
        }
    }

    /// `uxtheme.dll` ordinal `#138`: `ShouldSystemUseDarkMode`.
    /// Returns true when the shell/taskbar/start menu system theme is dark.
    pub fn should_system_use_dark_mode(&self) -> bool {
        !self.high_contrast && self.system_uses_dark_mode
    }

    /// `uxtheme.dll` ordinal `#139`: `IsDarkModeAllowedForApp`.
    pub fn is_dark_mode_allowed_for_app(&self) -> bool {
        if self.high_contrast {
            return false;
        }
        matches!(
            self.preferred_app_mode,
            PreferredAppMode::AllowDark | PreferredAppMode::ForceDark
        )
    }

    /// Resolves whether a window should actively render in dark mode right now.
    pub fn effective_dark_mode_for_window(&self, hwnd: Hwnd) -> bool {
        if hwnd == 0 || self.high_contrast {
            return false;
        }
        match self.preferred_app_mode {
            PreferredAppMode::ForceDark => true,
            PreferredAppMode::ForceLight | PreferredAppMode::Default | PreferredAppMode::Max => {
                false
            }
            PreferredAppMode::AllowDark => {
                self.apps_use_dark_mode
                    && self.window_dark_allowed.get(&hwnd).copied().unwrap_or(false)
            }
        }
    }
}

/// Result of dispatching a `uxtheme.dll` dark-mode ordinal by number.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UxThemeOrdinalResult {
    Bool(bool),
    PreferredMode(PreferredAppMode),
    Flushed(u64),
    Unsupported(u16),
}

/// Dispatches `uxtheme.dll` undocumented dark-mode ordinals (`#132`, `#133`,
/// `#135`, `#136`, `#137`, `#138`, `#139`) using integer register arguments
/// matching the x64 Win32 ABI (`rcx`, `rdx`).
pub fn dispatch_uxtheme_dark_ordinal(
    state: &mut UxThemeDarkModeState,
    ordinal: u16,
    arg0: u64,
    arg1: u64,
) -> UxThemeOrdinalResult {
    match ordinal {
        UXTHEME_ORD_SHOULD_APPS_USE_DARK_MODE => {
            UxThemeOrdinalResult::Bool(state.should_apps_use_dark_mode())
        }
        UXTHEME_ORD_ALLOW_DARK_MODE_FOR_WINDOW => {
            UxThemeOrdinalResult::Bool(state.allow_dark_mode_for_window(arg0, arg1 != 0))
        }
        UXTHEME_ORD_SET_PREFERRED_APP_MODE => {
            let mode = PreferredAppMode::from_i32(arg0 as i32).unwrap_or(PreferredAppMode::Default);
            UxThemeOrdinalResult::PreferredMode(state.set_preferred_app_mode(mode))
        }
        UXTHEME_ORD_FLUSH_MENU_THEMES => UxThemeOrdinalResult::Flushed(state.flush_menu_themes()),
        UXTHEME_ORD_IS_DARK_MODE_ALLOWED_FOR_WINDOW => {
            UxThemeOrdinalResult::Bool(state.is_dark_mode_allowed_for_window(arg0))
        }
        UXTHEME_ORD_SHOULD_SYSTEM_USE_DARK_MODE => {
            UxThemeOrdinalResult::Bool(state.should_system_use_dark_mode())
        }
        UXTHEME_ORD_IS_DARK_MODE_ALLOWED_FOR_APP => {
            UxThemeOrdinalResult::Bool(state.is_dark_mode_allowed_for_app())
        }
        other => UxThemeOrdinalResult::Unsupported(other),
    }
}

/// Resolves a `uxtheme.dll` dark-mode ordinal to its canonical symbol name.
pub const fn uxtheme_dark_ordinal_name(ordinal: u16) -> Option<&'static str> {
    match ordinal {
        UXTHEME_ORD_SHOULD_APPS_USE_DARK_MODE => Some("ShouldAppsUseDarkMode"),
        UXTHEME_ORD_ALLOW_DARK_MODE_FOR_WINDOW => Some("AllowDarkModeForWindow"),
        UXTHEME_ORD_SET_PREFERRED_APP_MODE => Some("SetPreferredAppMode"),
        UXTHEME_ORD_FLUSH_MENU_THEMES => Some("FlushMenuThemes"),
        UXTHEME_ORD_IS_DARK_MODE_ALLOWED_FOR_WINDOW => Some("IsDarkModeAllowedForWindow"),
        UXTHEME_ORD_SHOULD_SYSTEM_USE_DARK_MODE => Some("ShouldSystemUseDarkMode"),
        UXTHEME_ORD_IS_DARK_MODE_ALLOWED_FOR_APP => Some("IsDarkModeAllowedForApp"),
        _ => None,
    }
}

// Win32-named free-function shims for uxtheme dark-mode ordinals.

#[allow(non_snake_case)]
pub fn ShouldAppsUseDarkMode(state: &UxThemeDarkModeState) -> bool {
    state.should_apps_use_dark_mode()
}

#[allow(non_snake_case)]
pub fn AllowDarkModeForWindow(state: &mut UxThemeDarkModeState, hwnd: Hwnd, allow: bool) -> bool {
    state.allow_dark_mode_for_window(hwnd, allow)
}

#[allow(non_snake_case)]
pub fn SetPreferredAppMode(
    state: &mut UxThemeDarkModeState,
    mode: PreferredAppMode,
) -> PreferredAppMode {
    state.set_preferred_app_mode(mode)
}

#[allow(non_snake_case)]
pub fn AllowDarkModeForApp(state: &mut UxThemeDarkModeState, allow: bool) -> bool {
    state.allow_dark_mode_for_app(allow)
}

#[allow(non_snake_case)]
pub fn FlushMenuThemes(state: &mut UxThemeDarkModeState) -> u64 {
    state.flush_menu_themes()
}

#[allow(non_snake_case)]
pub fn IsDarkModeAllowedForWindow(state: &UxThemeDarkModeState, hwnd: Hwnd) -> bool {
    state.is_dark_mode_allowed_for_window(hwnd)
}

#[allow(non_snake_case)]
pub fn ShouldSystemUseDarkMode(state: &UxThemeDarkModeState) -> bool {
    state.should_system_use_dark_mode()
}

#[allow(non_snake_case)]
pub fn IsDarkModeAllowedForApp(state: &UxThemeDarkModeState) -> bool {
    state.is_dark_mode_allowed_for_app()
}

// ============================================================================
// 2. user32.dll SetWindowCompositionAttribute (WCA_ACCENT_POLICY)
// ============================================================================

/// `WINDOWCOMPOSITIONATTRIB` values accepted by `user32!SetWindowCompositionAttribute`.
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(non_camel_case_types)]
pub enum WindowCompositionAttrib {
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
    WCA_CORNER_STYLE = 27,
    WCA_PART_COLOR = 28,
    WCA_DISABLE_MOVESIZE_FEEDBACK = 29,
    WCA_LAST = 30,
}

/// `ACCENT_STATE` values for `WCA_ACCENT_POLICY` (`19`).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(non_camel_case_types)]
pub enum AccentState {
    #[default]
    ACCENT_DISABLED = 0,
    ACCENT_ENABLE_GRADIENT = 1,
    ACCENT_ENABLE_TRANSPARENTGRADIENT = 2,
    ACCENT_ENABLE_BLURBEHIND = 3,
    ACCENT_ENABLE_ACRYLICBLURBEHIND = 4,
    ACCENT_ENABLE_HOSTBACKDROP = 5,
    ACCENT_INVALID_STATE = 6,
}

impl AccentState {
    pub const fn from_u32(raw: u32) -> Option<Self> {
        match raw {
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

/// `ACCENT_POLICY` struct passed via `WCA_ACCENT_POLICY`.
/// `gradient_color` is packed `0xAABBGGRR` (ABGR).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AccentPolicy {
    pub accent_state: AccentState,
    pub accent_flags: u32,
    pub gradient_color: u32,
    pub animation_id: u32,
}

impl AccentPolicy {
    /// Parses a 16-byte little-endian `ACCENT_POLICY` buffer from guest memory.
    pub fn from_le_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 16 {
            return None;
        }
        let state_raw = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let accent_state = AccentState::from_u32(state_raw)?;
        let accent_flags = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
        let gradient_color = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        let animation_id = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        Some(Self {
            accent_state,
            accent_flags,
            gradient_color,
            animation_id,
        })
    }

    /// Serializes this `ACCENT_POLICY` into a 16-byte little-endian buffer.
    pub fn to_le_bytes(self) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[0..4].copy_from_slice(&(self.accent_state as u32).to_le_bytes());
        out[4..8].copy_from_slice(&self.accent_flags.to_le_bytes());
        out[8..12].copy_from_slice(&self.gradient_color.to_le_bytes());
        out[12..16].copy_from_slice(&self.animation_id.to_le_bytes());
        out
    }

    /// Extracts `(r, g, b, a)` from packed `0xAABBGGRR` `gradient_color`.
    pub const fn rgba(self) -> (u8, u8, u8, u8) {
        let r = (self.gradient_color & 0xFF) as u8;
        let g = ((self.gradient_color >> 8) & 0xFF) as u8;
        let b = ((self.gradient_color >> 16) & 0xFF) as u8;
        let a = ((self.gradient_color >> 24) & 0xFF) as u8;
        (r, g, b, a)
    }
}

/// Safe payload for `WINDOWCOMPOSITIONATTRIBDATA`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WcaValue {
    Bool(bool),
    U32(u32),
    Rect(Rect),
    AccentPolicy(AccentPolicy),
}

/// `WINDOWCOMPOSITIONATTRIBDATA` descriptor for `SetWindowCompositionAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowCompositionAttribData {
    pub attrib: WindowCompositionAttrib,
    pub value: WcaValue,
}

/// Stored per-window composition state managed by `SetWindowCompositionAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowCompositionState {
    pub accent_policy: AccentPolicy,
    pub use_dark_mode_colors: bool,
    pub nc_rendering_enabled: bool,
    pub nc_rendering_policy: u32,
    pub transitions_force_disabled: bool,
    pub cloaked: bool,
    pub corner_style: u32,
}

/// Table of per-window composition attributes.
#[derive(Debug, Clone, Default)]
pub struct WindowCompositionTable {
    windows: BTreeMap<Hwnd, WindowCompositionState>,
}

impl WindowCompositionTable {
    pub fn new() -> Self {
        Self::default()
    }

    /// Applies `SetWindowCompositionAttribute` to `hwnd`.
    /// Returns `true` on success, `false` for invalid `hwnd`, unsupported
    /// attribute, or mismatched payload type.
    pub fn set_window_composition_attribute(
        &mut self,
        hwnd: Hwnd,
        data: &WindowCompositionAttribData,
    ) -> bool {
        if hwnd == 0 {
            return false;
        }
        let entry = self.windows.entry(hwnd).or_default();
        match (data.attrib, data.value) {
            (WindowCompositionAttrib::WCA_ACCENT_POLICY, WcaValue::AccentPolicy(policy)) => {
                if policy.accent_state == AccentState::ACCENT_INVALID_STATE {
                    return false;
                }
                entry.accent_policy = policy;
                true
            }
            (WindowCompositionAttrib::WCA_USEDARKMODECOLORS, WcaValue::Bool(dark)) => {
                entry.use_dark_mode_colors = dark;
                true
            }
            (WindowCompositionAttrib::WCA_USEDARKMODECOLORS, WcaValue::U32(v)) => {
                entry.use_dark_mode_colors = v != 0;
                true
            }
            (WindowCompositionAttrib::WCA_NCRENDERING_ENABLED, WcaValue::Bool(v)) => {
                entry.nc_rendering_enabled = v;
                true
            }
            (WindowCompositionAttrib::WCA_NCRENDERING_POLICY, WcaValue::U32(p)) => {
                entry.nc_rendering_policy = p;
                true
            }
            (WindowCompositionAttrib::WCA_TRANSITIONS_FORCEDISABLED, WcaValue::Bool(v)) => {
                entry.transitions_force_disabled = v;
                true
            }
            (WindowCompositionAttrib::WCA_CLOAK, WcaValue::Bool(v)) => {
                entry.cloaked = v;
                true
            }
            (WindowCompositionAttrib::WCA_CORNER_STYLE, WcaValue::U32(style)) => {
                entry.corner_style = style;
                true
            }
            _ => false,
        }
    }

    /// Queries `GetWindowCompositionAttribute` for `hwnd`.
    pub fn get_window_composition_attribute(
        &self,
        hwnd: Hwnd,
        attrib: WindowCompositionAttrib,
    ) -> Option<WcaValue> {
        if hwnd == 0 {
            return None;
        }
        let entry = self.windows.get(&hwnd).copied().unwrap_or_default();
        match attrib {
            WindowCompositionAttrib::WCA_ACCENT_POLICY => {
                Some(WcaValue::AccentPolicy(entry.accent_policy))
            }
            WindowCompositionAttrib::WCA_USEDARKMODECOLORS => {
                Some(WcaValue::Bool(entry.use_dark_mode_colors))
            }
            WindowCompositionAttrib::WCA_NCRENDERING_ENABLED => {
                Some(WcaValue::Bool(entry.nc_rendering_enabled))
            }
            WindowCompositionAttrib::WCA_NCRENDERING_POLICY => {
                Some(WcaValue::U32(entry.nc_rendering_policy))
            }
            WindowCompositionAttrib::WCA_TRANSITIONS_FORCEDISABLED => {
                Some(WcaValue::Bool(entry.transitions_force_disabled))
            }
            WindowCompositionAttrib::WCA_CLOAK | WindowCompositionAttrib::WCA_CLOAKED => {
                Some(WcaValue::Bool(entry.cloaked))
            }
            WindowCompositionAttrib::WCA_CORNER_STYLE => Some(WcaValue::U32(entry.corner_style)),
            _ => None,
        }
    }

    pub fn window_state(&self, hwnd: Hwnd) -> Option<&WindowCompositionState> {
        self.windows.get(&hwnd)
    }

    pub fn remove_window(&mut self, hwnd: Hwnd) {
        self.windows.remove(&hwnd);
    }
}

#[allow(non_snake_case)]
pub fn SetWindowCompositionAttribute(
    table: &mut WindowCompositionTable,
    hwnd: Hwnd,
    data: &WindowCompositionAttribData,
) -> bool {
    table.set_window_composition_attribute(hwnd, data)
}

#[allow(non_snake_case)]
pub fn GetWindowCompositionAttribute(
    table: &WindowCompositionTable,
    hwnd: Hwnd,
    attrib: WindowCompositionAttrib,
) -> Option<WcaValue> {
    table.get_window_composition_attribute(hwnd, attrib)
}

// ============================================================================
// 3. uxtheme.dll BeginBufferedAnimation / EndBufferedAnimation
// ============================================================================

/// `BP_BUFFERFORMAT` enumeration (`uxtheme.h`).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(non_camel_case_types)]
pub enum BpBufferFormat {
    BPBF_COMPATIBLEBITMAP = 0,
    #[default]
    BPBF_DIB = 1,
    BPBF_TOPDOWNDIB = 2,
    BPBF_TOPDOWNMONODIB = 3,
}

/// `BP_ANIMATIONSTYLE` enumeration (`uxtheme.h`).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(non_camel_case_types)]
pub enum BpAnimationStyle {
    BPAS_NONE = 0,
    #[default]
    BPAS_LINEAR = 1,
    BPAS_CUBIC = 2,
    BPAS_SINE = 3,
}

/// `BP_ANIMATIONPARAMS` structure (`uxtheme.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BpAnimationParams {
    pub cb_size: u32,
    pub dw_flags: u32,
    pub style: BpAnimationStyle,
    /// Duration of the cross-fade transition in milliseconds.
    pub dw_duration: u32,
}

impl Default for BpAnimationParams {
    fn default() -> Self {
        Self {
            cb_size: 16,
            dw_flags: 0,
            style: BpAnimationStyle::BPAS_LINEAR,
            dw_duration: 200,
        }
    }
}

/// Output returned by `BeginBufferedAnimation`: the animation handle plus the
/// two off-screen `HDC`s (`hdc_from` and `hdc_to`) the caller draws into.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferedAnimationBegin {
    pub handle: HAnimationBuffer,
    pub hdc_from: Hdc,
    pub hdc_to: Hdc,
}

/// Active buffered animation session between two RGBA32 surfaces.
#[derive(Debug, Clone)]
pub struct BufferedAnimationSession {
    pub handle: HAnimationBuffer,
    pub hwnd: Hwnd,
    pub hdc_target: Hdc,
    pub target_rect: Rect,
    pub format: BpBufferFormat,
    pub params: BpAnimationParams,
    pub hdc_from: Hdc,
    pub hdc_to: Hdc,
    /// RGBA32 pixels (`width * height * 4`) drawn into `hdc_from`.
    pub from_pixels: Vec<u8>,
    /// RGBA32 pixels (`width * height * 4`) drawn into `hdc_to`.
    pub to_pixels: Vec<u8>,
    /// True once `EndBufferedAnimation(..., true)` has started playback.
    pub active: bool,
    /// Elapsed milliseconds in the active transition.
    pub elapsed_ms: u32,
}

impl BufferedAnimationSession {
    /// Computes eased progress in `0..=256` fixed-point for `elapsed_ms`.
    pub fn progress_fp8(&self, elapsed_ms: u32) -> u32 {
        if self.params.dw_duration == 0 || self.params.style == BpAnimationStyle::BPAS_NONE {
            return 256;
        }
        if elapsed_ms >= self.params.dw_duration {
            return 256;
        }
        // Linear t in 0..=256
        let t = ((elapsed_ms as u64) * 256 / (self.params.dw_duration as u64)) as u32;
        match self.params.style {
            BpAnimationStyle::BPAS_NONE => 256,
            BpAnimationStyle::BPAS_LINEAR => t,
            // Ease-out cubic: 1 - (1 - t)^3
            BpAnimationStyle::BPAS_CUBIC => {
                let inv = 256 - t;
                let inv3 = (inv as u64 * inv as u64 * inv as u64) >> 16;
                256 - (inv3 as u32)
            }
            // Smoothstep approximation of half-sine easing: 3t^2 - 2t^3
            BpAnimationStyle::BPAS_SINE => {
                let t64 = t as u64;
                let t2 = (t64 * t64) >> 8;
                let t3 = (t2 * t64) >> 8;
                let val = (3 * t2).saturating_sub(2 * t3);
                val.min(256) as u32
            }
        }
    }

    /// Blends `from_pixels` and `to_pixels` at `elapsed_ms` into a newly
    /// allocated RGBA32 buffer.
    pub fn render_blended_frame(&self, elapsed_ms: u32) -> Vec<u8> {
        let alpha = self.progress_fp8(elapsed_ms);
        let inv = 256 - alpha;
        let len = self.from_pixels.len().min(self.to_pixels.len());
        let mut out = vec![0u8; len];
        for i in 0..len {
            let a = self.from_pixels[i] as u32;
            let b = self.to_pixels[i] as u32;
            out[i] = ((a * inv + b * alpha + 128) >> 8) as u8;
        }
        out
    }
}

/// Manages `BeginBufferedAnimation` / `EndBufferedAnimation` sessions.
#[derive(Debug, Clone)]
pub struct BufferedAnimationManager {
    next_handle: u64,
    next_dc: u64,
    sessions: BTreeMap<HAnimationBuffer, BufferedAnimationSession>,
}

impl Default for BufferedAnimationManager {
    fn default() -> Self {
        Self {
            next_handle: 0x0001_A000,
            next_dc: 0x0002_D000,
            sessions: BTreeMap::new(),
        }
    }
}

impl BufferedAnimationManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// `uxtheme!BeginBufferedAnimation`.
    /// Allocates two RGBA32 off-screen buffers (`hdc_from`, `hdc_to`) sized to
    /// `target_rect`.
    pub fn begin_buffered_animation(
        &mut self,
        hwnd: Hwnd,
        hdc_target: Hdc,
        target_rect: Rect,
        format: BpBufferFormat,
        params: BpAnimationParams,
    ) -> Option<BufferedAnimationBegin> {
        if hwnd == 0 || hdc_target == 0 || target_rect.is_empty() {
            return None;
        }
        let w = target_rect.width() as usize;
        let h = target_rect.height() as usize;
        let byte_len = w.checked_mul(h)?.checked_mul(4)?;
        // Cap individual animation surface to 64 MiB to stay bounded.
        if byte_len > 64 * 1024 * 1024 {
            return None;
        }

        let handle = self.next_handle;
        self.next_handle += 1;
        let hdc_from = self.next_dc;
        let hdc_to = self.next_dc + 1;
        self.next_dc += 2;

        let session = BufferedAnimationSession {
            handle,
            hwnd,
            hdc_target,
            target_rect,
            format,
            params,
            hdc_from,
            hdc_to,
            from_pixels: vec![0u8; byte_len],
            to_pixels: vec![0u8; byte_len],
            active: false,
            elapsed_ms: 0,
        };
        self.sessions.insert(handle, session);

        Some(BufferedAnimationBegin {
            handle,
            hdc_from,
            hdc_to,
        })
    }

    /// `uxtheme!EndBufferedAnimation`.
    /// If `update_target` is true and duration > 0, marks the animation active
    /// for frame rendering; if `update_target` is false or duration == 0,
    /// releases the animation immediately.
    pub fn end_buffered_animation(
        &mut self,
        handle: HAnimationBuffer,
        update_target: bool,
    ) -> HResult {
        let Some(session) = self.sessions.get_mut(&handle) else {
            return E_HANDLE;
        };
        if !update_target || session.params.dw_duration == 0 {
            self.sessions.remove(&handle);
            return S_OK;
        }
        session.active = true;
        session.elapsed_ms = 0;
        S_OK
    }

    /// `uxtheme!BufferedPaintRenderAnimation`.
    /// Advances active animations for `hwnd` by `delta_ms` and returns the
    /// blended RGBA32 frame if an animation is currently running on `hwnd`.
    pub fn buffered_paint_render_animation(
        &mut self,
        hwnd: Hwnd,
        delta_ms: u32,
    ) -> Option<Vec<u8>> {
        let handle = self
            .sessions
            .values()
            .find(|s| s.hwnd == hwnd && s.active)
            .map(|s| s.handle)?;
        let (frame, finished) = {
            let session = self.sessions.get_mut(&handle)?;
            session.elapsed_ms = session.elapsed_ms.saturating_add(delta_ms);
            let frame = session.render_blended_frame(session.elapsed_ms);
            let finished = session.elapsed_ms >= session.params.dw_duration;
            (frame, finished)
        };
        if finished {
            self.sessions.remove(&handle);
        }
        Some(frame)
    }

    /// `uxtheme!BufferedPaintStopAllAnimations`.
    /// Stops and removes all active buffered animations for `hwnd`.
    pub fn buffered_paint_stop_all_animations(&mut self, hwnd: Hwnd) -> HResult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        self.sessions.retain(|_, s| s.hwnd != hwnd);
        S_OK
    }

    pub fn session(&self, handle: HAnimationBuffer) -> Option<&BufferedAnimationSession> {
        self.sessions.get(&handle)
    }

    pub fn session_mut(
        &mut self,
        handle: HAnimationBuffer,
    ) -> Option<&mut BufferedAnimationSession> {
        self.sessions.get_mut(&handle)
    }

    pub fn active_count(&self) -> usize {
        self.sessions.len()
    }
}

#[allow(non_snake_case)]
pub fn BeginBufferedAnimation(
    mgr: &mut BufferedAnimationManager,
    hwnd: Hwnd,
    hdc_target: Hdc,
    target_rect: Rect,
    format: BpBufferFormat,
    params: BpAnimationParams,
) -> Option<BufferedAnimationBegin> {
    mgr.begin_buffered_animation(hwnd, hdc_target, target_rect, format, params)
}

#[allow(non_snake_case)]
pub fn EndBufferedAnimation(
    mgr: &mut BufferedAnimationManager,
    handle: HAnimationBuffer,
    update_target: bool,
) -> HResult {
    mgr.end_buffered_animation(handle, update_target)
}

#[allow(non_snake_case)]
pub fn BufferedPaintRenderAnimation(
    mgr: &mut BufferedAnimationManager,
    hwnd: Hwnd,
    delta_ms: u32,
) -> Option<Vec<u8>> {
    mgr.buffered_paint_render_animation(hwnd, delta_ms)
}

#[allow(non_snake_case)]
pub fn BufferedPaintStopAllAnimations(mgr: &mut BufferedAnimationManager, hwnd: Hwnd) -> HResult {
    mgr.buffered_paint_stop_all_animations(hwnd)
}

// ============================================================================
// 4. HKCU\Software\StartIsBack Registry Defaults
// ============================================================================

pub const STARTISBACK_REG_ROOT: &str = r"HKCU\Software\StartIsBack";
pub const STARTISBACK_DARKMAGIC_KEY: &str = r"HKCU\Software\StartIsBack\DarkMagic";
pub const STARTISBACK_RECOLOR_KEY: &str = r"HKCU\Software\StartIsBack\Recolor";
pub const STARTISBACK_POLICIES_KEY: &str = r"HKCU\Software\Policies\StartIsBack";

/// Typed Windows Registry value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    Dword(u32),
    Qword(u64),
    Sz(String),
    ExpandSz(String),
    Binary(Vec<u8>),
}

/// Case-insensitive registry store seeded with `HKCU\Software\StartIsBack`
/// defaults read by `StartAllBackX64.dll`, `StartAllBackCfg.exe`,
/// `DarkMagicX64.dll`, and `StartAllBackLoaderX64.dll`.
#[derive(Debug, Clone)]
pub struct StartIsBackRegistry {
    /// Normalized lowercase key path -> (normalized lowercase value name -> (original name, value))
    keys: BTreeMap<String, BTreeMap<String, (String, RegValue)>>,
}

impl Default for StartIsBackRegistry {
    fn default() -> Self {
        let mut reg = Self {
            keys: BTreeMap::new(),
        };
        reg.seed_defaults();
        reg
    }
}

impl StartIsBackRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn norm_key(path: &str) -> String {
        path.trim()
            .trim_matches('\\')
            .replace('/', "\\")
            .to_ascii_lowercase()
    }

    fn norm_name(name: &str) -> String {
        name.to_ascii_lowercase()
    }

    /// Populates the default `HKCU\Software\StartIsBack` values and subkeys.
    pub fn seed_defaults(&mut self) {
        self.keys.clear();

        // Core HKCU\Software\StartIsBack DWORD defaults
        let dwords: &[(&str, u32)] = &[
            ("Disabled", 0),
            ("DarkMode", 1),
            ("ImmersiveMenus", 1),
            ("NavBarGlass", 1),
            ("HideOrb", 0),
            ("HideSecondaryOrb", 0),
            // Taskbar defaults
            ("TaskbarStyle", 1),
            ("TaskbarAlpha", 255),
            ("TaskbarBlur", 2),
            ("TaskbarColor", 0x0000_0000),
            ("TaskbarCenterIcons", 1),
            ("TaskbarControlCenter", 1),
            ("TaskbarBadges", 1),
            ("TaskbarAnimations", 1),
            ("FatTaskbar", 0),
            ("LegacyTaskbar", 0),
            ("LockTaskbar", 1),
            // Start menu defaults
            ("StartMenuAlpha", 255),
            ("StartMenuBlur", 2),
            ("StartMenuColor", 0x0000_0000),
            ("StartMenuComposited", 1),
            ("StartMenuDefaultView", 0),
            ("StartPanelDark", 1),
            ("Start_MinMFU", 10),
            ("Start_JumpListItems", 10),
            ("Start_LargeAllAppsIcons", 0),
            ("Start_LargeMFUIcons", 0),
            ("Start_NotifyNewApps", 1),
            ("Start_AutoCascade", 1),
            ("Start_SearchFiles", 1),
            ("Start_SearchPrograms", 1),
            ("Start_SearchPCSettings", 1),
            ("Start_ShowControlPanel", 1),
            ("Start_ShowRun", 1),
            ("Start_ShowMyComputer", 1),
            ("Start_ShowMyDocs", 1),
            ("Start_ShowDownloads", 1),
            ("Start_ShowMyMusic", 1),
            ("Start_ShowMyPics", 1),
            ("Start_ShowNetConn", 0),
            ("Start_ShowPCSettings", 1),
            ("Start_ShowRecentDocs", 1),
            ("Start_AdminToolsRoot", 0),
            ("RibbonVisible", 1),
        ];

        for &(name, val) in dwords {
            self.set(STARTISBACK_REG_ROOT, name, RegValue::Dword(val));
        }

        // Core string defaults
        self.set(STARTISBACK_REG_ROOT, "OrbBitmap", RegValue::Sz(String::new()));
        self.set(
            STARTISBACK_REG_ROOT,
            "DarkMagicDLL",
            RegValue::Sz("DarkMagicX64.dll".to_string()),
        );

        // HKCU\Software\StartIsBack\DarkMagic subkey
        self.set(STARTISBACK_DARKMAGIC_KEY, "Enabled", RegValue::Dword(1));
        self.set(
            STARTISBACK_DARKMAGIC_KEY,
            "DarkMagicRound",
            RegValue::Dword(1),
        );
        self.set(
            STARTISBACK_DARKMAGIC_KEY,
            "DarkMagicUnround",
            RegValue::Dword(0),
        );

        // HKCU\Software\StartIsBack\Recolor subkey
        self.set(STARTISBACK_RECOLOR_KEY, "Enabled", RegValue::Dword(0));

        // HKCU\Software\Policies\StartIsBack (empty policy key)
        self.keys
            .entry(Self::norm_key(STARTISBACK_POLICIES_KEY))
            .or_default();
    }

    pub fn set(&mut self, key_path: &str, value_name: &str, value: RegValue) {
        let k = Self::norm_key(key_path);
        let n = Self::norm_name(value_name);
        self.keys
            .entry(k)
            .or_default()
            .insert(n, (value_name.to_string(), value));
    }

    pub fn get(&self, key_path: &str, value_name: &str) -> Option<&RegValue> {
        let k = Self::norm_key(key_path);
        let n = Self::norm_name(value_name);
        self.keys.get(&k)?.get(&n).map(|(_, v)| v)
    }

    pub fn get_dword(&self, key_path: &str, value_name: &str) -> Option<u32> {
        match self.get(key_path, value_name)? {
            RegValue::Dword(v) => Some(*v),
            _ => None,
        }
    }

    pub fn get_sz(&self, key_path: &str, value_name: &str) -> Option<&str> {
        match self.get(key_path, value_name)? {
            RegValue::Sz(s) | RegValue::ExpandSz(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn delete_value(&mut self, key_path: &str, value_name: &str) -> bool {
        let k = Self::norm_key(key_path);
        let n = Self::norm_name(value_name);
        self.keys
            .get_mut(&k)
            .and_then(|vals| vals.remove(&n))
            .is_some()
    }

    pub fn key_exists(&self, key_path: &str) -> bool {
        self.keys.contains_key(&Self::norm_key(key_path))
    }

    pub fn enumerate_values(&self, key_path: &str) -> Vec<(String, RegValue)> {
        let k = Self::norm_key(key_path);
        match self.keys.get(&k) {
            Some(map) => map.values().cloned().collect(),
            None => Vec::new(),
        }
    }
}

// ============================================================================
// Unified StartAllBack Shim Host Context
// ============================================================================

/// Combined runtime state for running StartAllBack binaries under vibeDOS.
#[derive(Debug, Clone, Default)]
pub struct StartAllBackCompatHost {
    pub uxtheme_dark: UxThemeDarkModeState,
    pub composition: WindowCompositionTable,
    pub animations: BufferedAnimationManager,
    pub registry: StartIsBackRegistry,
}

impl StartAllBackCompatHost {
    pub fn new() -> Self {
        Self::default()
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uxtheme_dark_mode_ordinals_full_lifecycle() {
        let mut dark = UxThemeDarkModeState::new(true, true);

        // #132 ShouldAppsUseDarkMode and #138 ShouldSystemUseDarkMode
        assert!(ShouldAppsUseDarkMode(&dark));
        assert!(ShouldSystemUseDarkMode(&dark));
        assert!(!IsDarkModeAllowedForApp(&dark));

        // #135 SetPreferredAppMode
        let prev = SetPreferredAppMode(&mut dark, PreferredAppMode::AllowDark);
        assert_eq!(prev, PreferredAppMode::Default);
        assert!(IsDarkModeAllowedForApp(&dark));

        // #133 AllowDarkModeForWindow and #137 IsDarkModeAllowedForWindow
        let hwnd: Hwnd = 0x0001_0042;
        assert!(!IsDarkModeAllowedForWindow(&dark, hwnd));
        assert!(!AllowDarkModeForWindow(&mut dark, hwnd, true));
        assert!(IsDarkModeAllowedForWindow(&dark, hwnd));
        assert!(dark.effective_dark_mode_for_window(hwnd));

        // #136 FlushMenuThemes clears menu cache and bumps generation
        dark.cached_menu_themes.insert(hwnd, 7);
        let gen1 = dark.menu_theme_generation;
        let gen2 = FlushMenuThemes(&mut dark);
        assert_eq!(gen2, gen1 + 1);
        assert!(dark.cached_menu_themes.is_empty());

        // ForceLight overrides per-window opt-in
        assert_eq!(
            SetPreferredAppMode(&mut dark, PreferredAppMode::ForceLight),
            PreferredAppMode::AllowDark
        );
        assert!(!IsDarkModeAllowedForWindow(&dark, hwnd));
        assert!(!dark.effective_dark_mode_for_window(hwnd));

        // ForceDark forces dark even if system apps preference is light
        dark.apps_use_dark_mode = false;
        assert!(!ShouldAppsUseDarkMode(&dark));
        SetPreferredAppMode(&mut dark, PreferredAppMode::ForceDark);
        assert!(IsDarkModeAllowedForWindow(&dark, hwnd));
        assert!(dark.effective_dark_mode_for_window(hwnd));

        // High contrast disables dark mode queries
        dark.high_contrast = true;
        assert!(!ShouldAppsUseDarkMode(&dark));
        assert!(!ShouldSystemUseDarkMode(&dark));
        assert!(!IsDarkModeAllowedForWindow(&dark, hwnd));
        assert!(!IsDarkModeAllowedForApp(&dark));
    }

    #[test]
    fn uxtheme_ordinal_dispatcher_matches_win10_11_abi() {
        let mut dark = UxThemeDarkModeState::new(true, false);
        let hwnd: Hwnd = 0x55AA;

        assert_eq!(
            uxtheme_dark_ordinal_name(132),
            Some("ShouldAppsUseDarkMode")
        );
        assert_eq!(
            uxtheme_dark_ordinal_name(133),
            Some("AllowDarkModeForWindow")
        );
        assert_eq!(uxtheme_dark_ordinal_name(135), Some("SetPreferredAppMode"));
        assert_eq!(uxtheme_dark_ordinal_name(136), Some("FlushMenuThemes"));
        assert_eq!(
            uxtheme_dark_ordinal_name(137),
            Some("IsDarkModeAllowedForWindow")
        );
        assert_eq!(
            uxtheme_dark_ordinal_name(138),
            Some("ShouldSystemUseDarkMode")
        );
        assert_eq!(
            uxtheme_dark_ordinal_name(139),
            Some("IsDarkModeAllowedForApp")
        );
        assert_eq!(uxtheme_dark_ordinal_name(999), None);

        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 132, 0, 0),
            UxThemeOrdinalResult::Bool(true)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 138, 0, 0),
            UxThemeOrdinalResult::Bool(false)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 135, PreferredAppMode::AllowDark as u64, 0),
            UxThemeOrdinalResult::PreferredMode(PreferredAppMode::Default)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 133, hwnd, 1),
            UxThemeOrdinalResult::Bool(false)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 137, hwnd, 0),
            UxThemeOrdinalResult::Bool(true)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 136, 0, 0),
            UxThemeOrdinalResult::Flushed(2)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 139, 0, 0),
            UxThemeOrdinalResult::Bool(true)
        );
        assert_eq!(
            dispatch_uxtheme_dark_ordinal(&mut dark, 200, 0, 0),
            UxThemeOrdinalResult::Unsupported(200)
        );

        // 1809 alias AllowDarkModeForApp
        assert!(AllowDarkModeForApp(&mut dark, false));
        assert_eq!(dark.preferred_app_mode, PreferredAppMode::Default);
    }

    #[test]
    fn set_window_composition_attribute_accent_policy_and_dark_mode() {
        let mut table = WindowCompositionTable::new();
        let hwnd: Hwnd = 0x0002_1000;

        let policy = AccentPolicy {
            accent_state: AccentState::ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: 2,
            gradient_color: 0xCC20_1810,
            animation_id: 0,
        };
        assert_eq!(policy.rgba(), (0x10, 0x18, 0x20, 0xCC));
        let raw = policy.to_le_bytes();
        assert_eq!(AccentPolicy::from_le_bytes(&raw), Some(policy));

        let data = WindowCompositionAttribData {
            attrib: WindowCompositionAttrib::WCA_ACCENT_POLICY,
            value: WcaValue::AccentPolicy(policy),
        };
        assert!(SetWindowCompositionAttribute(&mut table, hwnd, &data));
        assert_eq!(
            GetWindowCompositionAttribute(
                &table,
                hwnd,
                WindowCompositionAttrib::WCA_ACCENT_POLICY
            ),
            Some(WcaValue::AccentPolicy(policy))
        );

        // WCA_USEDARKMODECOLORS = 26
        let dark_data = WindowCompositionAttribData {
            attrib: WindowCompositionAttrib::WCA_USEDARKMODECOLORS,
            value: WcaValue::Bool(true),
        };
        assert!(SetWindowCompositionAttribute(&mut table, hwnd, &dark_data));
        assert_eq!(
            GetWindowCompositionAttribute(
                &table,
                hwnd,
                WindowCompositionAttrib::WCA_USEDARKMODECOLORS
            ),
            Some(WcaValue::Bool(true))
        );

        // Reject null HWND and ACCENT_INVALID_STATE
        assert!(!SetWindowCompositionAttribute(&mut table, 0, &data));
        let bad = WindowCompositionAttribData {
            attrib: WindowCompositionAttrib::WCA_ACCENT_POLICY,
            value: WcaValue::AccentPolicy(AccentPolicy {
                accent_state: AccentState::ACCENT_INVALID_STATE,
                ..AccentPolicy::default()
            }),
        };
        assert!(!SetWindowCompositionAttribute(&mut table, hwnd, &bad));
    }

    #[test]
    fn buffered_animation_begin_render_and_end() {
        let mut mgr = BufferedAnimationManager::new();
        let hwnd: Hwnd = 0x0003_2000;
        let hdc: Hdc = 0x0004_3000;
        let rc = Rect::new(0, 0, 2, 2);
        let params = BpAnimationParams {
            cb_size: 16,
            dw_flags: 0,
            style: BpAnimationStyle::BPAS_LINEAR,
            dw_duration: 100,
        };

        let begin = BeginBufferedAnimation(
            &mut mgr,
            hwnd,
            hdc,
            rc,
            BpBufferFormat::BPBF_TOPDOWNDIB,
            params,
        )
        .expect("begin should succeed");
        assert_ne!(begin.hdc_from, begin.hdc_to);
        assert_eq!(mgr.active_count(), 1);

        // Fill from = 0x00, to = 0xC8 (200)
        {
            let sess = mgr.session_mut(begin.handle).unwrap();
            sess.from_pixels.fill(0);
            sess.to_pixels.fill(200);
        }

        assert_eq!(EndBufferedAnimation(&mut mgr, begin.handle, true), S_OK);

        // Halfway (50ms / 100ms): every channel blends to 100
        let mid = BufferedPaintRenderAnimation(&mut mgr, hwnd, 50).expect("mid frame");
        assert_eq!(mid.len(), 16);
        assert!(mid.iter().all(|&b| b == 100));
        assert_eq!(mgr.active_count(), 1);

        // Complete (100ms / 100ms): reaches 200 and cleans up session
        let end = BufferedPaintRenderAnimation(&mut mgr, hwnd, 50).expect("end frame");
        assert!(end.iter().all(|&b| b == 200));
        assert_eq!(mgr.active_count(), 0);
        assert!(BufferedPaintRenderAnimation(&mut mgr, hwnd, 16).is_none());

        // Stop all animations cancels in-flight session
        let begin2 = BeginBufferedAnimation(
            &mut mgr,
            hwnd,
            hdc,
            rc,
            BpBufferFormat::BPBF_DIB,
            BpAnimationParams {
                style: BpAnimationStyle::BPAS_CUBIC,
                dw_duration: 250,
                ..BpAnimationParams::default()
            },
        )
        .unwrap();
        assert_eq!(EndBufferedAnimation(&mut mgr, begin2.handle, true), S_OK);
        assert_eq!(BufferedPaintStopAllAnimations(&mut mgr, hwnd), S_OK);
        assert_eq!(mgr.active_count(), 0);
        assert_eq!(EndBufferedAnimation(&mut mgr, begin2.handle, true), E_HANDLE);
    }

    #[test]
    fn startisback_registry_defaults_and_case_insensitive_access() {
        let mut reg = StartIsBackRegistry::new();

        assert!(reg.key_exists(r"HKCU\Software\StartIsBack"));
        assert!(reg.key_exists(r"hkcu\software\startisback\darkmagic"));
        assert!(reg.key_exists(r"HKCU\Software\Policies\StartIsBack"));

        assert_eq!(
            reg.get_dword(r"HKCU\Software\StartIsBack", "Disabled"),
            Some(0)
        );
        assert_eq!(
            reg.get_dword(r"hkcu\software\startisback", "taskbarblur"),
            Some(2)
        );
        assert_eq!(
            reg.get_dword(r"HKCU\Software\StartIsBack", "StartMenuComposited"),
            Some(1)
        );
        assert_eq!(
            reg.get_sz(r"HKCU\Software\StartIsBack", "DarkMagicDLL"),
            Some("DarkMagicX64.dll")
        );
        assert_eq!(
            reg.get_dword(r"HKCU\Software\StartIsBack\DarkMagic", "Enabled"),
            Some(1)
        );

        reg.set(
            r"HKCU\Software\StartIsBack",
            "TaskbarAlpha",
            RegValue::Dword(180),
        );
        assert_eq!(
            reg.get_dword(r"HKCU\Software\StartIsBack", "TaskbarAlpha"),
            Some(180)
        );
        assert!(reg.delete_value(r"HKCU\Software\StartIsBack", "TaskbarAlpha"));
        assert_eq!(
            reg.get_dword(r"HKCU\Software\StartIsBack", "TaskbarAlpha"),
            None
        );

        let host = StartAllBackCompatHost::new();
        assert!(ShouldAppsUseDarkMode(&host.uxtheme_dark));
        assert_eq!(
            host.registry
                .get_dword(STARTISBACK_REG_ROOT, "ImmersiveMenus"),
            Some(1)
        );
    }
}
