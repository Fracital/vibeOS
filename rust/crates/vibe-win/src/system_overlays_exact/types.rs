//! Shared types, edition descriptors, geometry, and RGBA surface helpers for
//! Windows OS-level overlays across WinXP through Win11.

/// Supported Windows editions for OS-level overlay rendering and behavior.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    WinXP,
    WinVista,
    Win7,
    Win8_1,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Returns true if this edition presents the Lock Screen before Sign-In.
    pub fn has_lock_screen(self) -> bool {
        matches!(
            self,
            Self::Win7 | Self::Win8_1 | Self::Win10 | Self::Win11
        )
    }

    /// Returns true if this edition uses the WinXP Welcome screen instead of a Lock Screen.
    pub fn uses_xp_welcome(self) -> bool {
        matches!(self, Self::WinXP)
    }

    /// Returns true if User Account Control (consent.exe) exists on this edition.
    pub fn has_uac(self) -> bool {
        !matches!(self, Self::WinXP)
    }

    /// Returns true if modern toast notifications exist on this edition.
    pub fn has_toast_notifications(self) -> bool {
        matches!(self, Self::Win8_1 | Self::Win10 | Self::Win11)
    }

    /// Returns true if Win+V Clipboard History and Win+. Emoji Picker exist on this edition.
    pub fn has_clipboard_and_emoji_overlay(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// Returns true if Win+Shift+S fullscreen Screen Snip overlay exists on this edition.
    pub fn has_screen_snip_overlay(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// Returns true if hardware OSD uses the Win11 bottom-center rounded pill style.
    pub fn uses_win11_pill_osd(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Returns true if hardware OSD uses the Win8.1/Win10 top-left vertical bar and SMTC card.
    pub fn uses_top_left_osd(self) -> bool {
        matches!(self, Self::Win8_1 | Self::Win10)
    }

    /// Returns the default system accent color for this edition.
    pub fn default_accent_color(self) -> Rgba {
        match self {
            Self::WinXP => Rgba::rgb(0x00, 0x30, 0x9C),
            Self::WinVista => Rgba::rgb(0x1F, 0x62, 0xA8),
            Self::Win7 => Rgba::rgb(0x1B, 0x67, 0xB3),
            Self::Win8_1 => Rgba::rgb(0x00, 0x78, 0xD7),
            Self::Win10 => Rgba::rgb(0x00, 0x78, 0xD7),
            Self::Win11 => Rgba::rgb(0x00, 0x67, 0xC0),
        }
    }

    /// Returns the standard taskbar height in logical pixels for layout offsets.
    pub fn taskbar_height(self) -> i32 {
        match self {
            Self::WinXP => 30,
            Self::WinVista | Self::Win7 | Self::Win8_1 | Self::Win10 => 40,
            Self::Win11 => 48,
        }
    }
}

/// 2D integer rectangle in screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    /// Builds a normalized rectangle from any two corner points.
    pub fn from_points(x0: i32, y0: i32, x1: i32, y1: i32) -> Self {
        let min_x = x0.min(x1);
        let max_x = x0.max(x1);
        let min_y = y0.min(y1);
        let max_y = y0.max(y1);
        Self {
            x: min_x,
            y: min_y,
            width: max_x - min_x,
            height: max_y - min_y,
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    pub const fn is_empty(self) -> bool {
        self.width <= 0 || self.height <= 0
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    /// Intersects this rectangle with `bounds`, returning an empty rect if disjoint.
    pub fn intersect(self, bounds: Self) -> Self {
        let x0 = self.x.max(bounds.x);
        let y0 = self.y.max(bounds.y);
        let x1 = self.right().min(bounds.right());
        let y1 = self.bottom().min(bounds.bottom());
        if x1 <= x0 || y1 <= y0 {
            Self::new(x0, y0, 0, 0)
        } else {
            Self::new(x0, y0, x1 - x0, y1 - y0)
        }
    }
}

/// 8-bit per channel RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }
}

/// Tightly packed RGBA8888 pixel buffer used for screen captures and Secure Desktop dimming.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaSurface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl RgbaSurface {
    /// Creates a solid-color surface of `width x height` pixels.
    pub fn solid(width: u32, height: u32, color: Rgba) -> Self {
        let count = (width as usize).saturating_mul(height as usize);
        let mut pixels = Vec::with_capacity(count.saturating_mul(4));
        for _ in 0..count {
            pixels.push(color.r);
            pixels.push(color.g);
            pixels.push(color.b);
            pixels.push(color.a);
        }
        Self {
            width,
            height,
            pixels,
        }
    }

    /// Returns the pixel at `(x, y)` if in bounds.
    pub fn get_pixel(&self, x: u32, y: u32) -> Option<Rgba> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if idx + 3 >= self.pixels.len() {
            return None;
        }
        Some(Rgba::new(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ))
    }

    /// Sets the pixel at `(x, y)` if in bounds.
    pub fn set_pixel(&mut self, x: u32, y: u32, color: Rgba) {
        if x >= self.width || y >= self.height {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if idx + 3 < self.pixels.len() {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = color.a;
        }
    }

    /// Crops the surface to `region`, clamped to the surface bounds.
    pub fn crop(&self, region: Rect) -> Option<Self> {
        let bounds = Rect::new(0, 0, self.width as i32, self.height as i32);
        let clipped = region.intersect(bounds);
        if clipped.is_empty() {
            return None;
        }
        let out_w = clipped.width as u32;
        let out_h = clipped.height as u32;
        let mut pixels = Vec::with_capacity((out_w as usize) * (out_h as usize) * 4);
        let src_stride = (self.width as usize) * 4;
        for row in 0..out_h {
            let src_y = (clipped.y as u32 + row) as usize;
            let src_x = (clipped.x as u32) as usize;
            let start = src_y * src_stride + src_x * 4;
            let end = start + (out_w as usize) * 4;
            if end <= self.pixels.len() {
                pixels.extend_from_slice(&self.pixels[start..end]);
            }
        }
        Some(Self {
            width: out_w,
            height: out_h,
            pixels,
        })
    }

    /// Produces a dimmed copy by blending black with `dim_alpha` (0..=255) over RGB channels.
    pub fn dimmed(&self, dim_alpha: u8) -> Self {
        let keep = 255u16 - (dim_alpha as u16);
        let mut out = self.pixels.clone();
        for chunk in out.chunks_exact_mut(4) {
            chunk[0] = ((chunk[0] as u16 * keep) / 255) as u8;
            chunk[1] = ((chunk[1] as u16 * keep) / 255) as u8;
            chunk[2] = ((chunk[2] as u16 * keep) / 255) as u8;
        }
        Self {
            width: self.width,
            height: self.height,
            pixels: out,
        }
    }
}

/// Power submenu actions shared by Lock/Sign-In and Ctrl+Alt+Del security screens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerMenuAction {
    Sleep,
    ShutDown,
    Restart,
    Hibernate,
}

/// Bottom-right system utility controls on Logon UI and Ctrl+Alt+Del screens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemUtilityAction {
    Network,
    EaseOfAccess,
    Power(PowerMenuAction),
}

/// Interactive hit-testable layout element exposed by overlays for rendering and input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverlayLayoutBox {
    pub id: String,
    pub label: String,
    pub rect: Rect,
    pub enabled: bool,
    pub focused: bool,
}

impl OverlayLayoutBox {
    pub fn new(
        id: impl Into<String>,
        label: impl Into<String>,
        rect: Rect,
        enabled: bool,
        focused: bool,
    ) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            rect,
            enabled,
            focused,
        }
    }
}
