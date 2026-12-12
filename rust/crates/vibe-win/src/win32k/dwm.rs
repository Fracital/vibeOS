//! Desktop Window Manager (`dwm.exe` / `dwmapi.dll`) compositor:
//! era-accurate window frame chrome metrics & colors (Win 3.1 through Win 11),
//! Aero Glass / Mica backdrop blur rect calculation & tinting, dirty-rect
//! accumulator, and Z-order surface compositor into an RGBA32 framebuffer.

use std::collections::HashMap;

use super::{ColorRef, Rect, WindowsEra};

/// Visual style profile for [`DwmCompositor`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DwmStyleProfile {
    Win31,
    Classic95,
    Classic98,
    Classic2k,
    LunaBlue,
    LunaOlive,
    LunaSilver,
    AeroGlass,
    Metro81,
    Fluent10,
    Mica11,
}

impl DwmStyleProfile {
    pub const fn from_era(era: WindowsEra) -> Self {
        match era {
            WindowsEra::Win31 => Self::Win31,
            WindowsEra::Win95 | WindowsEra::WinNt4 => Self::Classic95,
            WindowsEra::Win98 | WindowsEra::WinMe => Self::Classic98,
            WindowsEra::Win2000 => Self::Classic2k,
            WindowsEra::WinXp => Self::LunaBlue,
            WindowsEra::WinVista | WindowsEra::Win7 => Self::AeroGlass,
            WindowsEra::Win81 => Self::Metro81,
            WindowsEra::Win10 => Self::Fluent10,
            WindowsEra::Win11 => Self::Mica11,
        }
    }
}

/// Non-client glass extension margins (`MARGINS` in `DwmExtendFrameIntoClientArea`).
/// A negative margin (`-1`) extends glass across the entire client area (sheet of glass).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DwmMargins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl DwmMargins {
    pub const ZERO: Self = Self {
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
    };

    pub const SHEET_OF_GLASS: Self = Self {
        left: -1,
        right: -1,
        top: -1,
        bottom: -1,
    };

    pub const fn is_sheet_of_glass(self) -> bool {
        self.left < 0 || self.right < 0 || self.top < 0 || self.bottom < 0
    }

    pub const fn is_empty(self) -> bool {
        self.left == 0 && self.right == 0 && self.top == 0 && self.bottom == 0
    }
}

/// Era-accurate window frame colors.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChromeColors {
    pub desktop_bg: ColorRef,
    pub active_caption: ColorRef,
    pub active_caption_gradient: ColorRef,
    pub inactive_caption: ColorRef,
    pub inactive_caption_gradient: ColorRef,
    pub caption_text: ColorRef,
    pub inactive_caption_text: ColorRef,
    pub frame_border: ColorRef,
    pub border_highlight: ColorRef,
    pub border_shadow: ColorRef,
    pub button_face: ColorRef,
    pub close_button_bg: ColorRef,
    pub client_bg: ColorRef,
    /// `0xAARRGGBB` glass / mica tint color when `has_glass_tint` is true.
    pub glass_tint_argb: u32,
}

/// Era-accurate window frame chrome geometry and composition properties.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChromeMetrics {
    pub profile: DwmStyleProfile,
    pub composition_enabled: bool,
    pub has_glass_tint: bool,
    pub titlebar_height: i32,
    pub border_width: i32,
    pub caption_button_width: i32,
    pub caption_button_height: i32,
    pub close_button_width: i32,
    pub corner_radius: i32,
    pub backdrop_blur_px: i32,
    pub colors: ChromeColors,
}

impl ChromeMetrics {
    pub const fn for_profile(profile: DwmStyleProfile) -> Self {
        match profile {
            DwmStyleProfile::Win31 => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 19,
                border_width: 3,
                caption_button_width: 18,
                caption_button_height: 18,
                close_button_width: 18,
                corner_radius: 0,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(192, 192, 192),
                    active_caption: ColorRef::rgb(0, 0, 128),
                    active_caption_gradient: ColorRef::rgb(0, 0, 128),
                    inactive_caption: ColorRef::rgb(255, 255, 255),
                    inactive_caption_gradient: ColorRef::rgb(255, 255, 255),
                    caption_text: ColorRef::WHITE,
                    inactive_caption_text: ColorRef::BLACK,
                    frame_border: ColorRef::BLACK,
                    border_highlight: ColorRef::WHITE,
                    border_shadow: ColorRef::rgb(128, 128, 128),
                    button_face: ColorRef::rgb(192, 192, 192),
                    close_button_bg: ColorRef::rgb(192, 192, 192),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::Classic95 => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 18,
                border_width: 4,
                caption_button_width: 16,
                caption_button_height: 14,
                close_button_width: 16,
                corner_radius: 0,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(0, 128, 128),
                    active_caption: ColorRef::rgb(0, 0, 128),
                    active_caption_gradient: ColorRef::rgb(0, 0, 128),
                    inactive_caption: ColorRef::rgb(128, 128, 128),
                    inactive_caption_gradient: ColorRef::rgb(128, 128, 128),
                    caption_text: ColorRef::WHITE,
                    inactive_caption_text: ColorRef::rgb(192, 192, 192),
                    frame_border: ColorRef::rgb(192, 192, 192),
                    border_highlight: ColorRef::WHITE,
                    border_shadow: ColorRef::rgb(128, 128, 128),
                    button_face: ColorRef::rgb(192, 192, 192),
                    close_button_bg: ColorRef::rgb(192, 192, 192),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::Classic98 => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 18,
                border_width: 4,
                caption_button_width: 16,
                caption_button_height: 14,
                close_button_width: 16,
                corner_radius: 0,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(0, 128, 128),
                    active_caption: ColorRef::rgb(0, 0, 128),
                    active_caption_gradient: ColorRef::rgb(16, 132, 208),
                    inactive_caption: ColorRef::rgb(128, 128, 128),
                    inactive_caption_gradient: ColorRef::rgb(181, 181, 181),
                    caption_text: ColorRef::WHITE,
                    inactive_caption_text: ColorRef::rgb(192, 192, 192),
                    frame_border: ColorRef::rgb(192, 192, 192),
                    border_highlight: ColorRef::WHITE,
                    border_shadow: ColorRef::rgb(128, 128, 128),
                    button_face: ColorRef::rgb(192, 192, 192),
                    close_button_bg: ColorRef::rgb(192, 192, 192),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::Classic2k => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 18,
                border_width: 4,
                caption_button_width: 16,
                caption_button_height: 14,
                close_button_width: 16,
                corner_radius: 0,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(58, 110, 165),
                    active_caption: ColorRef::rgb(10, 36, 106),
                    active_caption_gradient: ColorRef::rgb(166, 202, 240),
                    inactive_caption: ColorRef::rgb(128, 128, 128),
                    inactive_caption_gradient: ColorRef::rgb(192, 192, 192),
                    caption_text: ColorRef::WHITE,
                    inactive_caption_text: ColorRef::rgb(212, 208, 200),
                    frame_border: ColorRef::rgb(212, 208, 200),
                    border_highlight: ColorRef::WHITE,
                    border_shadow: ColorRef::rgb(128, 128, 128),
                    button_face: ColorRef::rgb(212, 208, 200),
                    close_button_bg: ColorRef::rgb(212, 208, 200),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::LunaBlue => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 30,
                border_width: 3,
                caption_button_width: 21,
                caption_button_height: 21,
                close_button_width: 21,
                corner_radius: 8,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(0, 78, 152),
                    active_caption: ColorRef::rgb(0, 88, 230),
                    active_caption_gradient: ColorRef::rgb(58, 147, 255),
                    inactive_caption: ColorRef::rgb(118, 151, 231),
                    inactive_caption_gradient: ColorRef::rgb(159, 184, 244),
                    caption_text: ColorRef::WHITE,
                    inactive_caption_text: ColorRef::rgb(216, 228, 248),
                    frame_border: ColorRef::rgb(0, 72, 212),
                    border_highlight: ColorRef::rgb(63, 140, 255),
                    border_shadow: ColorRef::rgb(0, 48, 156),
                    button_face: ColorRef::rgb(236, 233, 216),
                    close_button_bg: ColorRef::rgb(224, 82, 50),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::LunaOlive => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 30,
                border_width: 3,
                caption_button_width: 21,
                caption_button_height: 21,
                close_button_width: 21,
                corner_radius: 8,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(78, 102, 54),
                    active_caption: ColorRef::rgb(142, 166, 98),
                    active_caption_gradient: ColorRef::rgb(184, 200, 140),
                    inactive_caption: ColorRef::rgb(186, 198, 156),
                    inactive_caption_gradient: ColorRef::rgb(212, 220, 186),
                    caption_text: ColorRef::WHITE,
                    inactive_caption_text: ColorRef::rgb(240, 244, 226),
                    frame_border: ColorRef::rgb(118, 140, 78),
                    border_highlight: ColorRef::rgb(180, 198, 138),
                    border_shadow: ColorRef::rgb(82, 100, 52),
                    button_face: ColorRef::rgb(236, 233, 216),
                    close_button_bg: ColorRef::rgb(218, 110, 62),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::LunaSilver => Self {
                profile,
                composition_enabled: false,
                has_glass_tint: false,
                titlebar_height: 30,
                border_width: 3,
                caption_button_width: 21,
                caption_button_height: 21,
                close_button_width: 21,
                corner_radius: 8,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(110, 116, 130),
                    active_caption: ColorRef::rgb(144, 146, 168),
                    active_caption_gradient: ColorRef::rgb(208, 210, 224),
                    inactive_caption: ColorRef::rgb(198, 200, 214),
                    inactive_caption_gradient: ColorRef::rgb(226, 228, 236),
                    caption_text: ColorRef::BLACK,
                    inactive_caption_text: ColorRef::rgb(96, 98, 112),
                    frame_border: ColorRef::rgb(122, 124, 144),
                    border_highlight: ColorRef::WHITE,
                    border_shadow: ColorRef::rgb(104, 106, 122),
                    button_face: ColorRef::rgb(224, 224, 232),
                    close_button_bg: ColorRef::rgb(220, 86, 60),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::AeroGlass => Self {
                profile,
                composition_enabled: true,
                has_glass_tint: true,
                titlebar_height: 30,
                border_width: 8,
                caption_button_width: 29,
                caption_button_height: 20,
                close_button_width: 47,
                corner_radius: 6,
                backdrop_blur_px: 12,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(31, 93, 153),
                    active_caption: ColorRef::rgb(106, 166, 218),
                    active_caption_gradient: ColorRef::rgb(165, 208, 242),
                    inactive_caption: ColorRef::rgb(194, 214, 232),
                    inactive_caption_gradient: ColorRef::rgb(218, 230, 242),
                    caption_text: ColorRef::BLACK,
                    inactive_caption_text: ColorRef::rgb(64, 72, 82),
                    frame_border: ColorRef::rgb(52, 82, 114),
                    border_highlight: ColorRef::rgb(220, 238, 255),
                    border_shadow: ColorRef::rgb(44, 68, 96),
                    button_face: ColorRef::rgb(240, 240, 240),
                    close_button_bg: ColorRef::rgb(199, 80, 80),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0x7845_80C4,
                },
            },
            DwmStyleProfile::Metro81 => Self {
                profile,
                composition_enabled: true,
                has_glass_tint: false,
                titlebar_height: 30,
                border_width: 6,
                caption_button_width: 28,
                caption_button_height: 20,
                close_button_width: 45,
                corner_radius: 0,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(24, 116, 205),
                    active_caption: ColorRef::rgb(214, 228, 240),
                    active_caption_gradient: ColorRef::rgb(214, 228, 240),
                    inactive_caption: ColorRef::rgb(235, 235, 235),
                    inactive_caption_gradient: ColorRef::rgb(235, 235, 235),
                    caption_text: ColorRef::BLACK,
                    inactive_caption_text: ColorRef::rgb(112, 112, 112),
                    frame_border: ColorRef::rgb(142, 168, 194),
                    border_highlight: ColorRef::rgb(214, 228, 240),
                    border_shadow: ColorRef::rgb(142, 168, 194),
                    button_face: ColorRef::rgb(240, 240, 240),
                    close_button_bg: ColorRef::rgb(199, 80, 80),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::Fluent10 => Self {
                profile,
                composition_enabled: true,
                has_glass_tint: false,
                titlebar_height: 30,
                border_width: 1,
                caption_button_width: 46,
                caption_button_height: 30,
                close_button_width: 46,
                corner_radius: 0,
                backdrop_blur_px: 0,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(0, 120, 215),
                    active_caption: ColorRef::WHITE,
                    active_caption_gradient: ColorRef::WHITE,
                    inactive_caption: ColorRef::rgb(242, 242, 242),
                    inactive_caption_gradient: ColorRef::rgb(242, 242, 242),
                    caption_text: ColorRef::BLACK,
                    inactive_caption_text: ColorRef::rgb(140, 140, 140),
                    frame_border: ColorRef::rgb(0, 120, 215),
                    border_highlight: ColorRef::rgb(0, 120, 215),
                    border_shadow: ColorRef::rgb(0, 90, 158),
                    button_face: ColorRef::rgb(240, 240, 240),
                    close_button_bg: ColorRef::rgb(232, 17, 35),
                    client_bg: ColorRef::WHITE,
                    glass_tint_argb: 0,
                },
            },
            DwmStyleProfile::Mica11 => Self {
                profile,
                composition_enabled: true,
                has_glass_tint: true,
                titlebar_height: 32,
                border_width: 1,
                caption_button_width: 46,
                caption_button_height: 32,
                close_button_width: 46,
                corner_radius: 8,
                backdrop_blur_px: 20,
                colors: ChromeColors {
                    desktop_bg: ColorRef::rgb(0, 103, 192),
                    active_caption: ColorRef::rgb(243, 243, 243),
                    active_caption_gradient: ColorRef::rgb(243, 243, 243),
                    inactive_caption: ColorRef::rgb(248, 248, 248),
                    inactive_caption_gradient: ColorRef::rgb(248, 248, 248),
                    caption_text: ColorRef::rgb(26, 26, 26),
                    inactive_caption_text: ColorRef::rgb(138, 138, 138),
                    frame_border: ColorRef::rgb(117, 117, 117),
                    border_highlight: ColorRef::rgb(255, 255, 255),
                    border_shadow: ColorRef::rgb(96, 96, 96),
                    button_face: ColorRef::rgb(243, 243, 243),
                    close_button_bg: ColorRef::rgb(196, 43, 28),
                    client_bg: ColorRef::rgb(255, 255, 255),
                    glass_tint_argb: 0xCC_F3F3F3,
                },
            },
        }
    }

    pub const fn for_era(era: WindowsEra) -> Self {
        Self::for_profile(DwmStyleProfile::from_era(era))
    }
}

/// Dirty-rectangle accumulator with automatic coalescing.
#[derive(Debug, Clone, Default)]
pub struct DirtyRegion {
    rects: Vec<Rect>,
    max_rects: usize,
}

impl DirtyRegion {
    pub fn new(max_rects: usize) -> Self {
        Self {
            rects: Vec::new(),
            max_rects: max_rects.max(1),
        }
    }

    pub fn mark_dirty(&mut self, rect: Rect) {
        let nr = rect.normalize();
        if nr.is_empty() {
            return;
        }
        // Merge into an existing overlapping/adjacent rect if possible.
        for existing in &mut self.rects {
            if existing.inflate(1, 1).intersect(nr).is_some() {
                *existing = existing.union(nr);
                return;
            }
        }
        self.rects.push(nr);
        if self.rects.len() > self.max_rects {
            let merged = self.bounding_rect().unwrap_or(nr);
            self.rects.clear();
            self.rects.push(merged);
        }
    }

    pub fn is_dirty(&self) -> bool {
        !self.rects.is_empty()
    }

    pub fn rects(&self) -> &[Rect] {
        &self.rects
    }

    pub fn bounding_rect(&self) -> Option<Rect> {
        let mut iter = self.rects.iter().copied();
        let first = iter.next()?;
        Some(iter.fold(first, Rect::union))
    }

    pub fn clear(&mut self) {
        self.rects.clear();
    }

    pub fn take(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.rects)
    }
}

/// Window surface tracked by [`DwmCompositor`].
#[derive(Debug, Clone)]
pub struct DwmSurface {
    pub hwnd: u32,
    pub rect: Rect,
    pub z_order: i32,
    pub visible: bool,
    pub active: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub cloaked: bool,
    pub decorated: bool,
    pub opacity: u8,
    pub glass_margins: DwmMargins,
    pub blur_behind: bool,
    pub dark_mode: bool,
    pub client_width: u32,
    pub client_height: u32,
    /// Tightly packed RGBA32 client buffer (`client_width * client_height * 4`).
    pub pixels: Vec<u8>,
}

impl DwmSurface {
    pub fn new(hwnd: u32, rect: Rect, z_order: i32) -> Self {
        let cw = rect.width().max(0) as u32;
        let ch = rect.height().max(0) as u32;
        Self {
            hwnd,
            rect,
            z_order,
            visible: true,
            active: false,
            minimized: false,
            maximized: false,
            cloaked: false,
            decorated: true,
            opacity: 255,
            glass_margins: DwmMargins::ZERO,
            blur_behind: false,
            dark_mode: false,
            client_width: cw,
            client_height: ch,
            pixels: vec![0; (cw as usize) * (ch as usize) * 4],
        }
    }
}

/// Complete software DWM Compositor targeting an RGBA32 framebuffer.
pub struct DwmCompositor {
    width: u32,
    height: u32,
    profile: DwmStyleProfile,
    metrics: ChromeMetrics,
    colorization_argb: u32,
    surfaces: HashMap<u32, DwmSurface>,
    dirty: DirtyRegion,
    framebuffer: Vec<u8>,
    frame_count: u64,
}

impl DwmCompositor {
    pub fn new(width: u32, height: u32, profile: DwmStyleProfile) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        let metrics = ChromeMetrics::for_profile(profile);
        let mut dirty = DirtyRegion::new(32);
        dirty.mark_dirty(Rect::from_xywh(0, 0, w as i32, h as i32));
        Self {
            width: w,
            height: h,
            profile,
            metrics,
            colorization_argb: metrics.colors.glass_tint_argb,
            surfaces: HashMap::new(),
            dirty,
            framebuffer: vec![0; (w as usize) * (h as usize) * 4],
            frame_count: 0,
        }
    }

    pub fn from_era(width: u32, height: u32, era: WindowsEra) -> Self {
        Self::new(width, height, DwmStyleProfile::from_era(era))
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn profile(&self) -> DwmStyleProfile {
        self.profile
    }

    pub fn metrics(&self) -> &ChromeMetrics {
        &self.metrics
    }

    pub fn frame_count(&self) -> u64 {
        self.frame_count
    }

    pub fn framebuffer(&self) -> &[u8] {
        &self.framebuffer
    }

    pub fn dirty_region(&self) -> &DirtyRegion {
        &self.dirty
    }

    pub fn set_profile(&mut self, profile: DwmStyleProfile) {
        self.profile = profile;
        self.metrics = ChromeMetrics::for_profile(profile);
        self.colorization_argb = self.metrics.colors.glass_tint_argb;
        self.mark_all_dirty();
    }

    pub fn set_colorization_argb(&mut self, argb: u32) {
        self.colorization_argb = argb;
        self.mark_all_dirty();
    }

    pub fn colorization_argb(&self) -> u32 {
        self.colorization_argb
    }

    pub fn mark_dirty(&mut self, rect: Rect) {
        let bounds = Rect::from_xywh(0, 0, self.width as i32, self.height as i32);
        if let Some(clamped) = rect.intersect(bounds) {
            self.dirty.mark_dirty(clamped);
        }
    }

    pub fn mark_all_dirty(&mut self) {
        self.dirty
            .mark_dirty(Rect::from_xywh(0, 0, self.width as i32, self.height as i32));
    }

    pub fn upsert_surface(&mut self, surface: DwmSurface) {
        if let Some(old) = self.surfaces.get(&surface.hwnd) {
            self.mark_dirty(old.rect);
        }
        self.mark_dirty(surface.rect);
        self.surfaces.insert(surface.hwnd, surface);
    }

    pub fn remove_surface(&mut self, hwnd: u32) -> bool {
        if let Some(old) = self.surfaces.remove(&hwnd) {
            self.mark_dirty(old.rect);
            true
        } else {
            false
        }
    }

    pub fn extend_frame_into_client_area(&mut self, hwnd: u32, margins: DwmMargins) -> bool {
        let Some(surf) = self.surfaces.get_mut(&hwnd) else {
            return false;
        };
        surf.glass_margins = margins;
        let rect = surf.rect;
        self.mark_dirty(rect);
        true
    }

    pub fn enable_blur_behind(&mut self, hwnd: u32, enable: bool) -> bool {
        let Some(surf) = self.surfaces.get_mut(&hwnd) else {
            return false;
        };
        surf.blur_behind = enable;
        let rect = surf.rect;
        self.mark_dirty(rect);
        true
    }

    /// Compute the desktop-clamped backdrop blur rectangles for a surface
    /// (used by Windows 7 Aero Glass and Windows 11 Mica).
    pub fn compute_backdrop_blur_rects(&self, hwnd: u32) -> Vec<Rect> {
        let Some(surf) = self.surfaces.get(&hwnd) else {
            return Vec::new();
        };
        if !self.metrics.has_glass_tint
            || !surf.visible
            || surf.minimized
            || surf.cloaked
            || surf.rect.is_empty()
        {
            return Vec::new();
        }

        let bounds = Rect::from_xywh(0, 0, self.width as i32, self.height as i32);
        let Some(win) = surf.rect.intersect(bounds) else {
            return Vec::new();
        };

        if surf.blur_behind || surf.glass_margins.is_sheet_of_glass() {
            return vec![win];
        }

        let mut rects = Vec::new();
        let b = if surf.decorated { self.metrics.border_width } else { 0 };
        let t = if surf.decorated { self.metrics.titlebar_height } else { 0 };

        let top_h = (b + t + surf.glass_margins.top.max(0)).min(win.height());
        let left_w = (b + surf.glass_margins.left.max(0)).min(win.width());
        let right_w = (b + surf.glass_margins.right.max(0)).min(win.width());
        let bottom_h = (b + surf.glass_margins.bottom.max(0)).min(win.height());

        if top_h > 0 {
            rects.push(Rect::new(win.left, win.top, win.right, win.top + top_h));
        }
        let mid_top = (win.top + top_h).min(win.bottom);
        let mid_bottom = (win.bottom - bottom_h).max(mid_top);
        if mid_bottom > mid_top {
            if left_w > 0 {
                rects.push(Rect::new(win.left, mid_top, (win.left + left_w).min(win.right), mid_bottom));
            }
            if right_w > 0 {
                rects.push(Rect::new((win.right - right_w).max(win.left), mid_top, win.right, mid_bottom));
            }
        }
        if bottom_h > 0 && mid_bottom < win.bottom {
            rects.push(Rect::new(win.left, mid_bottom, win.right, win.bottom));
        }
        rects
    }

    /// Compute the client-area rectangle inside a window surface.
    pub fn client_rect_for(&self, surf: &DwmSurface) -> Rect {
        if !surf.decorated {
            return surf.rect;
        }
        let b = self.metrics.border_width;
        let t = self.metrics.titlebar_height;
        Rect::new(
            surf.rect.left + b,
            surf.rect.top + b + t,
            (surf.rect.right - b).max(surf.rect.left + b),
            (surf.rect.bottom - b).max(surf.rect.top + b + t),
        )
    }

    /// Composite all visible surfaces in Z-order into the internal RGBA32 framebuffer,
    /// redrawing only accumulated dirty rectangles with zero surface cloning.
    pub fn compose(&mut self) -> &[u8] {
        let dirty_rects = self.dirty.take();
        if dirty_rects.is_empty() {
            return &self.framebuffer;
        }

        let fb_w = self.width;
        let fb_h = self.height;
        let metrics = self.metrics;
        let profile = self.profile;
        let colorization_argb = self.colorization_argb;

        // Clear dirty regions with desktop background color using fast row-slice fills.
        let bg = metrics.colors.desktop_bg.to_rgba(255);
        for &clip in &dirty_rects {
            fill_fb_rect_clipped(&mut self.framebuffer, fb_w, fb_h, clip, clip, bg);
        }

        let dirty_bounds = dirty_rects
            .iter()
            .copied()
            .reduce(Rect::union)
            .unwrap_or_default();

        // Sort only visible surfaces that actually intersect the dirty region.
        let mut order: Vec<(i32, u32)> = self
            .surfaces
            .values()
            .filter(|s| {
                s.visible
                    && !s.minimized
                    && !s.cloaked
                    && !s.rect.is_empty()
                    && s.rect.intersect(dirty_bounds).is_some()
                    && dirty_rects.iter().any(|&d| s.rect.intersect(d).is_some())
            })
            .map(|s| (s.z_order, s.hwnd))
            .collect();
        order.sort_unstable();

        for (_, hwnd) in order {
            let surf = &self.surfaces[&hwnd];
            let blur_rects = if metrics.has_glass_tint {
                compute_backdrop_blur_rects_for(fb_w, fb_h, &metrics, surf)
            } else {
                Vec::new()
            };
            let client_rect = client_rect_for_metrics(&metrics, surf);

            for &dirty in &dirty_rects {
                if surf.rect.intersect(dirty).is_none() {
                    continue;
                }

                // 1. Backdrop glass tint pass for Aero Glass / Mica
                if metrics.has_glass_tint && !blur_rects.is_empty() {
                    let tint = effective_glass_tint_for(profile, colorization_argb, &metrics, surf);
                    for &br in &blur_rects {
                        if let Some(clipped) = br.intersect(dirty) {
                            blend_fb_rect_rgba(&mut self.framebuffer, fb_w, fb_h, clipped, tint);
                        }
                    }
                }

                // 2. Window chrome (border, titlebar gradient, close button)
                if surf.decorated {
                    draw_window_chrome_fb(&mut self.framebuffer, fb_w, fb_h, &metrics, surf, dirty);
                }

                // 3. Blit client RGBA32 surface
                if let Some(vis_client) = client_rect.intersect(dirty) {
                    blit_client_surface_fb(
                        &mut self.framebuffer,
                        fb_w,
                        fb_h,
                        &metrics,
                        surf,
                        client_rect,
                        vis_client,
                    );
                }
            }
        }

        self.frame_count = self.frame_count.wrapping_add(1);
        &self.framebuffer
    }

    pub fn get_fb_pixel(&self, x: i32, y: i32) -> Option<[u8; 4]> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Some([
            self.framebuffer[idx],
            self.framebuffer[idx + 1],
            self.framebuffer[idx + 2],
            self.framebuffer[idx + 3],
        ])
    }
}

fn client_rect_for_metrics(metrics: &ChromeMetrics, surf: &DwmSurface) -> Rect {
    if !surf.decorated {
        return surf.rect;
    }
    let b = metrics.border_width;
    let t = metrics.titlebar_height;
    Rect::new(
        surf.rect.left + b,
        surf.rect.top + b + t,
        (surf.rect.right - b).max(surf.rect.left + b),
        (surf.rect.bottom - b).max(surf.rect.top + b + t),
    )
}

fn compute_backdrop_blur_rects_for(
    fb_w: u32,
    fb_h: u32,
    metrics: &ChromeMetrics,
    surf: &DwmSurface,
) -> Vec<Rect> {
    if !metrics.has_glass_tint
        || !surf.visible
        || surf.minimized
        || surf.cloaked
        || surf.rect.is_empty()
    {
        return Vec::new();
    }

    let bounds = Rect::from_xywh(0, 0, fb_w as i32, fb_h as i32);
    let Some(win) = surf.rect.intersect(bounds) else {
        return Vec::new();
    };

    if surf.blur_behind || surf.glass_margins.is_sheet_of_glass() {
        return vec![win];
    }

    let mut rects = Vec::with_capacity(4);
    let b = if surf.decorated { metrics.border_width } else { 0 };
    let t = if surf.decorated { metrics.titlebar_height } else { 0 };

    let top_h = (b + t + surf.glass_margins.top.max(0)).min(win.height());
    let left_w = (b + surf.glass_margins.left.max(0)).min(win.width());
    let right_w = (b + surf.glass_margins.right.max(0)).min(win.width());
    let bottom_h = (b + surf.glass_margins.bottom.max(0)).min(win.height());

    if top_h > 0 {
        rects.push(Rect::new(win.left, win.top, win.right, win.top + top_h));
    }
    let mid_top = (win.top + top_h).min(win.bottom);
    let mid_bottom = (win.bottom - bottom_h).max(mid_top);
    if mid_bottom > mid_top {
        if left_w > 0 {
            rects.push(Rect::new(
                win.left,
                mid_top,
                (win.left + left_w).min(win.right),
                mid_bottom,
            ));
        }
        if right_w > 0 {
            rects.push(Rect::new(
                (win.right - right_w).max(win.left),
                mid_top,
                win.right,
                mid_bottom,
            ));
        }
    }
    if bottom_h > 0 && mid_bottom < win.bottom {
        rects.push(Rect::new(win.left, mid_bottom, win.right, win.bottom));
    }
    rects
}

fn effective_glass_tint_for(
    profile: DwmStyleProfile,
    colorization_argb: u32,
    metrics: &ChromeMetrics,
    surf: &DwmSurface,
) -> [u8; 4] {
    let argb = if profile == DwmStyleProfile::Mica11 && surf.dark_mode {
        0xD0_202020
    } else if colorization_argb != 0 {
        colorization_argb
    } else {
        metrics.colors.glass_tint_argb
    };
    let a = ((argb >> 24) & 0xFF) as u8;
    let r = ((argb >> 16) & 0xFF) as u8;
    let g = ((argb >> 8) & 0xFF) as u8;
    let b = (argb & 0xFF) as u8;
    [r, g, b, if surf.active { a } else { a / 2 }]
}

fn draw_window_chrome_fb(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    metrics: &ChromeMetrics,
    surf: &DwmSurface,
    clip: Rect,
) {
    let c = metrics.colors;
    let b = metrics.border_width;
    let t = metrics.titlebar_height;

    // Outer border (non-glass profiles fill solid frame)
    if !metrics.has_glass_tint {
        fill_fb_rect_clipped(fb, fb_w, fb_h, surf.rect, clip, c.frame_border.to_rgba(255));
    } else {
        // Subtle 1px outer glass rim
        let top_rim = Rect::new(surf.rect.left, surf.rect.top, surf.rect.right, surf.rect.top + 1);
        let bot_rim = Rect::new(surf.rect.left, surf.rect.bottom - 1, surf.rect.right, surf.rect.bottom);
        let left_rim = Rect::new(surf.rect.left, surf.rect.top, surf.rect.left + 1, surf.rect.bottom);
        let right_rim = Rect::new(surf.rect.right - 1, surf.rect.top, surf.rect.right, surf.rect.bottom);
        let rim = c.frame_border.to_rgba(220);
        for r in [top_rim, bot_rim, left_rim, right_rim] {
            if let Some(inter) = r.intersect(clip) {
                blend_fb_rect_rgba(fb, fb_w, fb_h, inter, rim);
            }
        }
    }

    // Titlebar strip with horizontal gradient
    let title_rect = Rect::new(
        surf.rect.left + b,
        surf.rect.top + b,
        (surf.rect.right - b).max(surf.rect.left + b),
        (surf.rect.top + b + t).min(surf.rect.bottom - b),
    );
    let fb_bounds = Rect::from_xywh(0, 0, fb_w as i32, fb_h as i32);
    if let Some(vis_title) = title_rect.intersect(clip).and_then(|r| r.intersect(fb_bounds)) {
        let (left_col, right_col) = if surf.active {
            (c.active_caption, c.active_caption_gradient)
        } else {
            (c.inactive_caption, c.inactive_caption_gradient)
        };
        let span = title_rect.width().max(1);
        let alpha = if metrics.has_glass_tint { 160 } else { 255 };
        let stride = (fb_w as usize) * 4;
        let x_off = (vis_title.left as usize) * 4;
        let span_bytes = ((vis_title.right - vis_title.left) as usize) * 4;

        if alpha == 255 {
            // Compute the horizontal gradient once on the first row, then copy_within.
            let first_off = (vis_title.top as usize) * stride + x_off;
            for (i, px) in fb[first_off..first_off + span_bytes]
                .chunks_exact_mut(4)
                .enumerate()
            {
                let x = vis_title.left + i as i32;
                let frac = ((x - title_rect.left) * 255) / span;
                let inv = 255 - frac;
                px[0] = ((left_col.r() as i32 * inv + right_col.r() as i32 * frac) / 255) as u8;
                px[1] = ((left_col.g() as i32 * inv + right_col.g() as i32 * frac) / 255) as u8;
                px[2] = ((left_col.b() as i32 * inv + right_col.b() as i32 * frac) / 255) as u8;
                px[3] = 255;
            }
            for y in (vis_title.top + 1)..vis_title.bottom {
                let row_off = (y as usize) * stride + x_off;
                fb.copy_within(first_off..first_off + span_bytes, row_off);
            }
        } else {
            let a = alpha as u32;
            let inv_a = 255 - a;
            for y in vis_title.top..vis_title.bottom {
                let row_off = (y as usize) * stride + x_off;
                for (i, px) in fb[row_off..row_off + span_bytes]
                    .chunks_exact_mut(4)
                    .enumerate()
                {
                    let x = vis_title.left + i as i32;
                    let frac = ((x - title_rect.left) * 255) / span;
                    let inv = 255 - frac;
                    let sr = ((left_col.r() as i32 * inv + right_col.r() as i32 * frac) / 255) as u32;
                    let sg = ((left_col.g() as i32 * inv + right_col.g() as i32 * frac) / 255) as u32;
                    let sb = ((left_col.b() as i32 * inv + right_col.b() as i32 * frac) / 255) as u32;
                    px[0] = ((sr * a + (px[0] as u32) * inv_a + 127) / 255).min(255) as u8;
                    px[1] = ((sg * a + (px[1] as u32) * inv_a + 127) / 255).min(255) as u8;
                    px[2] = ((sb * a + (px[2] as u32) * inv_a + 127) / 255).min(255) as u8;
                    px[3] = 255;
                }
            }
        }
    }

    // Close button in upper-right of titlebar
    let close_w = metrics.close_button_width;
    let close_h = metrics.caption_button_height.min(t);
    let close_rect = Rect::new(
        (title_rect.right - close_w).max(title_rect.left),
        title_rect.top,
        title_rect.right,
        (title_rect.top + close_h).min(title_rect.bottom),
    );
    fill_fb_rect_clipped(fb, fb_w, fb_h, close_rect, clip, c.close_button_bg.to_rgba(255));
}

fn blit_client_surface_fb(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    metrics: &ChromeMetrics,
    surf: &DwmSurface,
    client_rect: Rect,
    vis: Rect,
) {
    let fb_bounds = Rect::from_xywh(0, 0, fb_w as i32, fb_h as i32);
    let Some(vis) = vis.intersect(fb_bounds) else {
        return;
    };
    let cw = surf.client_width as i32;
    let ch = surf.client_height as i32;
    let opacity = surf.opacity as u32;
    let fallback = metrics.colors.client_bg.to_rgba(255);

    let full_pixels_valid = (cw > 0)
        && (ch > 0)
        && surf.pixels.len() >= (surf.client_width as usize) * (surf.client_height as usize) * 4;
    let client_data_rect = Rect::from_xywh(client_rect.left, client_rect.top, cw, ch);
    let in_data = if full_pixels_valid {
        vis.intersect(client_data_rect)
    } else {
        None
    };

    // Fast path: the entire visible rect maps inside `surf.pixels`.
    if let Some(copy_rect) = in_data {
        if copy_rect != vis {
            // Paint fallback color on out-of-bounds client strips.
            let fb_rgba = [fallback[0], fallback[1], fallback[2], surf.opacity];
            let strips = [
                Rect::new(vis.left, vis.top, vis.right, copy_rect.top),
                Rect::new(vis.left, copy_rect.bottom, vis.right, vis.bottom),
                Rect::new(vis.left, copy_rect.top, copy_rect.left, copy_rect.bottom),
                Rect::new(copy_rect.right, copy_rect.top, vis.right, copy_rect.bottom),
            ];
            for strip in strips {
                if !strip.is_empty() {
                    if opacity == 255 {
                        fill_fb_rect_clipped(fb, fb_w, fb_h, strip, strip, fallback);
                    } else if opacity > 0 {
                        blend_fb_rect_rgba(fb, fb_w, fb_h, strip, fb_rgba);
                    }
                }
            }
        }

        let fb_stride = (fb_w as usize) * 4;
        let src_stride = (surf.client_width as usize) * 4;
        let span_bytes = ((copy_rect.right - copy_rect.left) as usize) * 4;
        let dst_x_off = (copy_rect.left as usize) * 4;
        let src_x_off = ((copy_rect.left - client_rect.left) as usize) * 4;

        if opacity == 255 {
            for y in copy_rect.top..copy_rect.bottom {
                let sy = (y - client_rect.top) as usize;
                let dst_off = (y as usize) * fb_stride + dst_x_off;
                let src_off = sy * src_stride + src_x_off;
                let src_row = &surf.pixels[src_off..src_off + span_bytes];
                let dst_row = &mut fb[dst_off..dst_off + span_bytes];

                let mut all_opaque = 0xFFu8;
                for px in src_row.chunks_exact(4) {
                    all_opaque &= px[3];
                }
                if all_opaque == 255 {
                    dst_row.copy_from_slice(src_row);
                } else {
                    for (s, d) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
                        let a = s[3] as u32;
                        if a == 255 {
                            d.copy_from_slice(s);
                        } else if a > 0 {
                            let inv = 255 - a;
                            d[0] = (((s[0] as u32) * a + (d[0] as u32) * inv + 127) / 255).min(255) as u8;
                            d[1] = (((s[1] as u32) * a + (d[1] as u32) * inv + 127) / 255).min(255) as u8;
                            d[2] = (((s[2] as u32) * a + (d[2] as u32) * inv + 127) / 255).min(255) as u8;
                            d[3] = 255;
                        }
                    }
                }
            }
        } else if opacity > 0 {
            for y in copy_rect.top..copy_rect.bottom {
                let sy = (y - client_rect.top) as usize;
                let dst_off = (y as usize) * fb_stride + dst_x_off;
                let src_off = sy * src_stride + src_x_off;
                let src_row = &surf.pixels[src_off..src_off + span_bytes];
                let dst_row = &mut fb[dst_off..dst_off + span_bytes];
                for (s, d) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
                    let eff_a = ((s[3] as u32) * opacity + 127) / 255;
                    if eff_a == 255 {
                        d[0] = s[0];
                        d[1] = s[1];
                        d[2] = s[2];
                        d[3] = 255;
                    } else if eff_a > 0 {
                        let inv = 255 - eff_a;
                        d[0] = (((s[0] as u32) * eff_a + (d[0] as u32) * inv + 127) / 255).min(255) as u8;
                        d[1] = (((s[1] as u32) * eff_a + (d[1] as u32) * inv + 127) / 255).min(255) as u8;
                        d[2] = (((s[2] as u32) * eff_a + (d[2] as u32) * inv + 127) / 255).min(255) as u8;
                        d[3] = 255;
                    }
                }
            }
        }
        return;
    }

    // Fallback path when surface pixel buffer is undersized or entirely out of bounds.
    if opacity == 255 {
        fill_fb_rect_clipped(fb, fb_w, fb_h, vis, vis, fallback);
    } else if opacity > 0 {
        blend_fb_rect_rgba(
            fb,
            fb_w,
            fb_h,
            vis,
            [fallback[0], fallback[1], fallback[2], surf.opacity],
        );
    }
}

fn fill_fb_rect_clipped(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    rect: Rect,
    clip: Rect,
    rgba: [u8; 4],
) {
    let bounds = Rect::from_xywh(0, 0, fb_w as i32, fb_h as i32);
    let Some(vis) = rect.intersect(clip).and_then(|r| r.intersect(bounds)) else {
        return;
    };
    let stride = (fb_w as usize) * 4;
    let x_off = (vis.left as usize) * 4;
    let span_bytes = ((vis.right - vis.left) as usize) * 4;

    if rgba[0] == rgba[1] && rgba[1] == rgba[2] && rgba[2] == rgba[3] {
        let byte = rgba[0];
        for y in vis.top..vis.bottom {
            let row_off = (y as usize) * stride + x_off;
            fb[row_off..row_off + span_bytes].fill(byte);
        }
        return;
    }

    let first_off = (vis.top as usize) * stride + x_off;
    for px in fb[first_off..first_off + span_bytes].chunks_exact_mut(4) {
        px.copy_from_slice(&rgba);
    }
    for y in (vis.top + 1)..vis.bottom {
        let row_off = (y as usize) * stride + x_off;
        fb.copy_within(first_off..first_off + span_bytes, row_off);
    }
}

fn blend_fb_rect_rgba(fb: &mut [u8], fb_w: u32, fb_h: u32, rect: Rect, src: [u8; 4]) {
    let bounds = Rect::from_xywh(0, 0, fb_w as i32, fb_h as i32);
    let Some(vis) = rect.intersect(bounds) else {
        return;
    };
    let a = src[3] as u32;
    if a == 0 {
        return;
    }
    if a == 255 {
        fill_fb_rect_clipped(fb, fb_w, fb_h, vis, vis, [src[0], src[1], src[2], 255]);
        return;
    }
    let inv = 255 - a;
    let sr_a = (src[0] as u32) * a + 127;
    let sg_a = (src[1] as u32) * a + 127;
    let sb_a = (src[2] as u32) * a + 127;
    let stride = (fb_w as usize) * 4;
    let x_off = (vis.left as usize) * 4;
    let span_bytes = ((vis.right - vis.left) as usize) * 4;

    for y in vis.top..vis.bottom {
        let row_off = (y as usize) * stride + x_off;
        for px in fb[row_off..row_off + span_bytes].chunks_exact_mut(4) {
            px[0] = ((sr_a + (px[0] as u32) * inv) / 255).min(255) as u8;
            px[1] = ((sg_a + (px[1] as u32) * inv) / 255).min(255) as u8;
            px[2] = ((sb_a + (px[2] as u32) * inv) / 255).min(255) as u8;
            px[3] = 255;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn era_chrome_metrics_coverage() {
        let win31 = ChromeMetrics::for_era(WindowsEra::Win31);
        assert_eq!(win31.titlebar_height, 19);
        assert!(!win31.composition_enabled);

        let xp = ChromeMetrics::for_era(WindowsEra::WinXp);
        assert_eq!(xp.profile, DwmStyleProfile::LunaBlue);
        assert_eq!(xp.titlebar_height, 30);
        assert_eq!(xp.corner_radius, 8);

        let win7 = ChromeMetrics::for_era(WindowsEra::Win7);
        assert_eq!(win7.profile, DwmStyleProfile::AeroGlass);
        assert!(win7.composition_enabled);
        assert!(win7.has_glass_tint);
        assert_eq!(win7.backdrop_blur_px, 12);

        let win10 = ChromeMetrics::for_era(WindowsEra::Win10);
        assert_eq!(win10.border_width, 1);
        assert_eq!(win10.corner_radius, 0);

        let win11 = ChromeMetrics::for_era(WindowsEra::Win11);
        assert_eq!(win11.profile, DwmStyleProfile::Mica11);
        assert_eq!(win11.corner_radius, 8);
        assert_eq!(win11.backdrop_blur_px, 20);
    }

    #[test]
    fn aero_glass_backdrop_blur_rects_and_sheet_of_glass() {
        let mut comp = DwmCompositor::new(400, 300, DwmStyleProfile::AeroGlass);
        let surf = DwmSurface::new(1, Rect::from_xywh(40, 30, 200, 150), 1);
        comp.upsert_surface(surf);

        let rects = comp.compute_backdrop_blur_rects(1);
        assert_eq!(rects.len(), 4); // top, left, right, bottom glass strips
        assert_eq!(rects[0].height(), 8 + 30); // border + titlebar

        comp.extend_frame_into_client_area(1, DwmMargins::SHEET_OF_GLASS);
        let sheet = comp.compute_backdrop_blur_rects(1);
        assert_eq!(sheet, vec![Rect::from_xywh(40, 30, 200, 150)]);
    }

    #[test]
    fn dirty_region_coalescing_and_z_order_compositing() {
        let mut comp = DwmCompositor::new(160, 120, DwmStyleProfile::Classic95);

        let mut s1 = DwmSurface::new(1, Rect::from_xywh(10, 10, 80, 60), 1);
        s1.decorated = false;
        for px in s1.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[255, 0, 0, 255]);
        }

        let mut s2 = DwmSurface::new(2, Rect::from_xywh(30, 20, 80, 60), 2);
        s2.decorated = false;
        for px in s2.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[0, 255, 0, 255]);
        }

        comp.upsert_surface(s1);
        comp.upsert_surface(s2);
        assert!(comp.dirty_region().is_dirty());

        comp.compose();
        assert!(!comp.dirty_region().is_dirty());
        assert_eq!(comp.frame_count(), 1);

        // Background desktop pixel (Classic95 teal)
        assert_eq!(comp.get_fb_pixel(0, 0), Some([0, 128, 128, 255]));
        // Only s1 visible at (15, 15)
        assert_eq!(comp.get_fb_pixel(15, 15), Some([255, 0, 0, 255]));
        // Overlap at (40, 30) shows s2 (higher z_order)
        assert_eq!(comp.get_fb_pixel(40, 30), Some([0, 255, 0, 255]));
    }

    #[test]
    fn dirty_rect_clipping_bit_exact_with_full_redraw() {
        let mut comp_dirty = DwmCompositor::new(320, 240, DwmStyleProfile::AeroGlass);
        let mut comp_full = DwmCompositor::new(320, 240, DwmStyleProfile::AeroGlass);

        let mut w1 = DwmSurface::new(1, Rect::from_xywh(20, 20, 180, 140), 1);
        w1.active = false;
        for px in w1.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[200, 50, 50, 255]);
        }

        let mut w2 = DwmSurface::new(2, Rect::from_xywh(90, 60, 180, 140), 2);
        w2.active = true;
        w2.opacity = 220;
        for px in w2.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[40, 180, 90, 255]);
        }

        comp_dirty.upsert_surface(w1.clone());
        comp_dirty.upsert_surface(w2.clone());
        comp_full.upsert_surface(w1);
        comp_full.upsert_surface(w2.clone());

        comp_dirty.compose();
        comp_full.compose();
        assert_eq!(comp_dirty.framebuffer(), comp_full.framebuffer());

        // Update a small dirty region on w2 and compare dirty-clipped compose vs full redraw.
        for px in w2.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[20, 80, 220, 255]);
        }
        comp_dirty.surfaces.insert(2, w2.clone());
        comp_dirty.mark_dirty(Rect::from_xywh(120, 100, 48, 32));
        comp_dirty.compose();

        // Full redraw only inside that same updated region vs full redraw of whole window:
        // update w2 on comp_full, mark only that rect on comp_dirty? For exact parity,
        // update the exact same pixels in w2's client buffer corresponding to [120..168, 100..132).
        let mut comp_a = DwmCompositor::new(320, 240, DwmStyleProfile::AeroGlass);
        let mut comp_b = DwmCompositor::new(320, 240, DwmStyleProfile::AeroGlass);
        let mut s = DwmSurface::new(10, Rect::from_xywh(10, 10, 200, 160), 1);
        s.active = true;
        for px in s.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[100, 100, 100, 255]);
        }
        comp_a.upsert_surface(s.clone());
        comp_b.upsert_surface(s.clone());
        comp_a.compose();
        comp_b.compose();

        let client = comp_a.client_rect_for(&s);
        let dirty_box = Rect::from_xywh(client.left + 10, client.top + 10, 40, 30);
        for y in 10..40 {
            for x in 10..50 {
                let idx = (y * s.client_width as usize + x) * 4;
                s.pixels[idx..idx + 4].copy_from_slice(&[10, 240, 180, 255]);
            }
        }
        comp_a.surfaces.insert(10, s.clone());
        comp_a.mark_dirty(dirty_box);
        comp_a.compose();

        comp_b.surfaces.insert(10, s);
        comp_b.mark_all_dirty();
        comp_b.compose();

        assert_eq!(comp_a.framebuffer(), comp_b.framebuffer());
    }

    #[test]
    fn bench_dwm_1080p_dirty_rect_vs_fullscreen() {
        let mut comp = DwmCompositor::new(1920, 1080, DwmStyleProfile::AeroGlass);
        for i in 0..4u32 {
            let mut s = DwmSurface::new(
                i + 1,
                Rect::from_xywh((i as i32) * 180 + 40, (i as i32) * 90 + 40, 800, 600),
                i as i32,
            );
            s.active = i == 3;
            for px in s.pixels.chunks_exact_mut(4) {
                px.copy_from_slice(&[40 + (i as u8) * 40, 120, 200, 255]);
            }
            comp.upsert_surface(s);
        }
        comp.compose();

        let full_iters = 10u32;
        let t0 = std::time::Instant::now();
        for _ in 0..full_iters {
            comp.mark_all_dirty();
            let _ = comp.compose();
        }
        let dt_full = t0.elapsed();

        let dirty_iters = 200u32;
        let t1 = std::time::Instant::now();
        for i in 0..dirty_iters {
            let x = 200 + ((i as i32 * 13) % 400);
            comp.mark_dirty(Rect::from_xywh(x, 200, 64, 64));
            let _ = comp.compose();
        }
        let dt_dirty = t1.elapsed();

        eprintln!(
            "[bench] DwmCompositor 1080p (4 AeroGlass windows): fullscreen {:.2} ms/frame ({:.1} FPS), 64x64 dirty-rect {:.4} ms/frame ({:.0} FPS)",
            dt_full.as_secs_f64() * 1e3 / full_iters as f64,
            full_iters as f64 / dt_full.as_secs_f64(),
            dt_dirty.as_secs_f64() * 1e3 / dirty_iters as f64,
            dirty_iters as f64 / dt_dirty.as_secs_f64(),
        );
    }
}
