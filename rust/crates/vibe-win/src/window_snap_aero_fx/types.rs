//! Shared geometry, edition, and window state types for Windows edge snapping
//! and desktop shell visual effects.

/// Supported Windows editions from Windows 1.0 through Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WinEdition {
    Win1,
    Win2,
    Win31,
    Win95,
    Win98,
    WinMe,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WinEdition {
    /// All supported Windows editions in chronological release order.
    pub const ALL: [WinEdition; 14] = [
        Self::Win1,
        Self::Win2,
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::Win2000,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win8,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Aero Snap (left/right half and top maximize) is enabled on Vista through Win 11.
    /// Windows 1.0 through XP have zero Aero Snap.
    pub const fn supports_aero_snap(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// 2x2 corner quadrant snapping (top-left, top-right, bottom-left, bottom-right)
    /// is enabled on Windows 8.1, 10, and 11 (including Win8 mapped from 8.1).
    pub const fn supports_corner_snap(self) -> bool {
        matches!(self, Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    /// Modern DWM zoom/fade window animations are enabled on Vista through Win 11 only.
    /// Windows 1.0 through XP have zero DWM zoom/fade animations.
    pub const fn supports_dwm_animations(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Snap Assist thumbnail picker and shared-edge divider arrived in Windows 10.
    pub const fn supports_snap_assist(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// Maximize-button hover Snap Layouts flyout (6 grids) arrived in Windows 11.
    pub const fn supports_snap_layouts(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Aero Shake arrived in Windows 7.
    pub const fn supports_aero_shake(self) -> bool {
        matches!(
            self,
            Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Aero Peek (Show Desktop sliver hover) arrived in Windows 7.
    pub const fn supports_aero_peek(self) -> bool {
        matches!(
            self,
            Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Win+Tab Task View and multiple virtual desktops arrived in Windows 10.
    pub const fn supports_virtual_desktops(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// Default snap preview overlay style for the edition.
    pub const fn default_preview_style(self) -> SnapPreviewStyle {
        match self {
            Self::Win11 => SnapPreviewStyle::RoundedAcrylic11,
            Self::Win10 | Self::Win81 | Self::Win8 => SnapPreviewStyle::Frosted10,
            _ => SnapPreviewStyle::AeroGlass7,
        }
    }

    /// Default Alt+Tab task switcher visual style for the edition.
    pub const fn default_alt_tab_style(self) -> AltTabStyle {
        match self {
            Self::Win1
            | Self::Win2
            | Self::Win31
            | Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::Win2000
            | Self::WinXp => AltTabStyle::Classic95Xp,
            Self::WinVista | Self::Win7 => AltTabStyle::AeroGlass7,
            Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11 => AltTabStyle::AcrylicMica10_11,
        }
    }

    /// Default DWM window open/close/minimize/maximize animation duration in milliseconds.
    /// Returns 0 for Windows 1.0 through XP (no DWM zoom/fade animations).
    pub const fn default_animation_duration_ms(self) -> u32 {
        match self {
            Self::Win1
            | Self::Win2
            | Self::Win31
            | Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::Win2000
            | Self::WinXp => 0,
            Self::WinVista | Self::Win7 => 200,
            Self::Win8 | Self::Win81 => 160,
            Self::Win10 => 150,
            Self::Win11 => 160,
        }
    }
}

/// Visual style of the snap preview ghost overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapPreviewStyle {
    /// Windows 7 Aero Glass translucent blue-tinted outline with inner glow.
    AeroGlass7,
    /// Windows 10 crisp translucent frosted rectangle.
    Frosted10,
    /// Windows 11 rounded acrylic preview with subtle border and padding.
    RoundedAcrylic11,
}

/// Visual style of the Alt+Tab task switcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AltTabStyle {
    /// Windows 95 through XP classic 3D beveled dialog with icon grid,
    /// selection box, and bottom title strip.
    Classic95Xp,
    /// Windows Vista/7 Aero Glass live thumbnails with glass border.
    AeroGlass7,
    /// Windows 10/11 Acrylic/Mica live thumbnails with per-card Close X button.
    AcrylicMica10_11,
}

/// Integer 2D point in screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Integer axis-aligned rectangle in screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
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

    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    pub const fn contains_point(self, pt: Point) -> bool {
        pt.x >= self.x && pt.x < self.right() && pt.y >= self.y && pt.y < self.bottom()
    }

    pub const fn intersects(self, other: Self) -> bool {
        self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    /// Linearly interpolate between `self` and `target` by `t` in `[0.0, 1.0]`.
    pub fn lerp(self, target: Self, t: f32) -> Self {
        let clamped = t.clamp(0.0, 1.0);
        let lerp_i32 = |a: i32, b: i32| -> i32 {
            (a as f32 + (b - a) as f32 * clamped).round() as i32
        };
        Self {
            x: lerp_i32(self.x, target.x),
            y: lerp_i32(self.y, target.y),
            width: lerp_i32(self.width, target.width).max(0),
            height: lerp_i32(self.height, target.height).max(0),
        }
    }

    /// Clamp a rectangle so it fits within `bounds` while keeping its size if possible.
    pub fn clamp_to(self, bounds: Self) -> Self {
        let width = self.width.min(bounds.width).max(0);
        let height = self.height.min(bounds.height).max(0);
        let max_x = bounds.right() - width;
        let max_y = bounds.bottom() - height;
        Self {
            x: self.x.clamp(bounds.x, max_x.max(bounds.x)),
            y: self.y.clamp(bounds.y, max_y.max(bounds.y)),
            width,
            height,
        }
    }
}

/// Unique identifier for a managed desktop window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WindowId(pub u64);

/// All 6 Windows 11 Snap Layout grid configurations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapLayoutKind {
    /// 50% / 50% two-column split.
    TwoEqual,
    /// 66% / 33% two-column split.
    TwoAsymmetric,
    /// 33% / 33% / 33% three-column split.
    ThreeColumns,
    /// 50% left, 25% top-right, 25% bottom-right.
    HalfAndTwoQuarters,
    /// 2x2 four-quadrant grid (25% each).
    FourQuadrants,
    /// 25% left, 50% center, 25% right.
    ThreeCenterWide,
}

impl SnapLayoutKind {
    pub const ALL: [SnapLayoutKind; 6] = [
        Self::TwoEqual,
        Self::TwoAsymmetric,
        Self::ThreeColumns,
        Self::HalfAndTwoQuarters,
        Self::FourQuadrants,
        Self::ThreeCenterWide,
    ];

    pub const fn slot_count(self) -> usize {
        match self {
            Self::TwoEqual | Self::TwoAsymmetric => 2,
            Self::ThreeColumns | Self::HalfAndTwoQuarters | Self::ThreeCenterWide => 3,
            Self::FourQuadrants => 4,
        }
    }
}

/// Target snap zone for edge/corner snapping, keyboard snapping, and Snap Layouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapZone {
    LeftHalf,
    RightHalf,
    TopMaximize,
    TopLeftQuarter,
    TopRightQuarter,
    BottomLeftQuarter,
    BottomRightQuarter,
    VerticalMaximize,
    CustomSlot {
        layout: SnapLayoutKind,
        slot_index: usize,
        rect: Rect,
    },
}

/// High-level window placement state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowState {
    Normal,
    Minimized,
    Maximized,
    Snapped(SnapZone),
    VerticalMaximized,
}

impl WindowState {
    pub const fn is_snapped_or_maximized(self) -> bool {
        matches!(
            self,
            Self::Maximized | Self::Snapped(_) | Self::VerticalMaximized
        )
    }
}

/// Desktop window record managed by the snapping and effects subsystems.
#[derive(Debug, Clone, PartialEq)]
pub struct ManagedWindow {
    pub id: WindowId,
    pub title: String,
    pub bounds: Rect,
    pub restore_bounds: Rect,
    pub min_size: (i32, i32),
    pub state: WindowState,
    pub z_order: u32,
    pub opacity: f32,
    pub visible: bool,
    pub resizable: bool,
    pub maximizable: bool,
    pub pinned_all_desktops: bool,
    pub desktop_id: u64,
    pub icon_id: u32,
}

impl ManagedWindow {
    pub fn new(id: WindowId, title: impl Into<String>, bounds: Rect) -> Self {
        Self {
            id,
            title: title.into(),
            bounds,
            restore_bounds: bounds,
            min_size: (200, 120),
            state: WindowState::Normal,
            z_order: 0,
            opacity: 1.0,
            visible: true,
            resizable: true,
            maximizable: true,
            pinned_all_desktops: false,
            desktop_id: 1,
            icon_id: 0,
        }
    }

    /// Save `bounds` into `restore_bounds` only when leaving the `Normal` state.
    pub fn capture_restore_bounds_if_normal(&mut self) {
        if self.state == WindowState::Normal {
            self.restore_bounds = self.bounds;
        }
    }
}
