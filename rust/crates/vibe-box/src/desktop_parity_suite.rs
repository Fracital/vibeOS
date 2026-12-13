#![forbid(unsafe_code)]

//! Automated all-edition desktop, interaction, button/hover/shortcut, and visual parity
//! test suite with percentage scoring and weirdness diagnostics.
//!
//! Pure `std` module designed to run both standalone (`rustc --test`) and as a submodule
//! inside `vibe-box`. Covers all 12 Windows editions (`win31` through `win11`), enforces
//! graphical themes as the default on every themed edition (Luna Blue on XP, Aero Glass
//! on Vista/7, Modern/Fluent on 8.1/10, Mica on 11), compares RGBA frames in 32x32 UI
//! regions, detects specific visual defects, verifies interactive UI and keyboard shortcut
//! state transitions, and formats a human-readable percentage scorecard.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

/// All 12 Windows editions covered by the parity suite.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DesktopEdition {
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

/// Ordered list of all 12 supported Windows editions.
pub const ALL_EDITIONS: [DesktopEdition; 12] = [
    DesktopEdition::Win31,
    DesktopEdition::Win95,
    DesktopEdition::Win98,
    DesktopEdition::WinMe,
    DesktopEdition::WinNt4,
    DesktopEdition::Win2k,
    DesktopEdition::WinXp,
    DesktopEdition::WinVista,
    DesktopEdition::Win7,
    DesktopEdition::Win81,
    DesktopEdition::Win10,
    DesktopEdition::Win11,
];

/// Expected default visual theme family for each Windows edition.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DefaultGraphicalTheme {
    ProgramManager,
    ClassicShell,
    LunaBlue,
    AeroGlass,
    ModernFluent,
    Mica,
}

impl DefaultGraphicalTheme {
    /// Human-readable theme name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::ProgramManager => "Program Manager",
            Self::ClassicShell => "Windows Classic",
            Self::LunaBlue => "Luna Blue",
            Self::AeroGlass => "Aero Glass",
            Self::ModernFluent => "Modern/Fluent",
            Self::Mica => "Mica",
        }
    }

    /// True if this edition must boot into a graphical theme rather than Windows Classic.
    pub const fn is_graphical_themed(self) -> bool {
        matches!(
            self,
            Self::LunaBlue | Self::AeroGlass | Self::ModernFluent | Self::Mica
        )
    }
}

/// Expected shell chrome geometry at 96 DPI for an edition.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EditionChromeMetrics {
    pub taskbar_height: u32,
    pub start_button_width: u32,
    pub tray_width: u32,
    pub titlebar_height: u32,
    pub caption_buttons_width: u32,
    pub centered_taskbar: bool,
    pub expects_start_menu_shadow: bool,
}

impl DesktopEdition {
    /// Short CLI slug matching `vibebox` preset names.
    pub const fn slug(self) -> &'static str {
        match self {
            Self::Win31 => "win31",
            Self::Win95 => "win95",
            Self::Win98 => "win98",
            Self::WinMe => "winme",
            Self::WinNt4 => "winnt4",
            Self::Win2k => "win2k",
            Self::WinXp => "winxp",
            Self::WinVista => "winvista",
            Self::Win7 => "win7",
            Self::Win81 => "win81",
            Self::Win10 => "win10",
            Self::Win11 => "win11",
        }
    }

    /// Display name for reports.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2k => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// Parse a CLI slug into a `DesktopEdition`.
    pub fn from_slug(slug: &str) -> Option<Self> {
        match slug.to_ascii_lowercase().as_str() {
            "win31" | "win3.1" => Some(Self::Win31),
            "win95" => Some(Self::Win95),
            "win98" => Some(Self::Win98),
            "winme" => Some(Self::WinMe),
            "winnt4" | "nt4" => Some(Self::WinNt4),
            "win2k" | "win2000" => Some(Self::Win2k),
            "winxp" | "xp" => Some(Self::WinXp),
            "winvista" | "vista" => Some(Self::WinVista),
            "win7" => Some(Self::Win7),
            "win81" | "win8.1" => Some(Self::Win81),
            "win10" => Some(Self::Win10),
            "win11" => Some(Self::Win11),
            _ => None,
        }
    }

    /// Default graphical theme expected for this edition.
    pub const fn default_theme(self) -> DefaultGraphicalTheme {
        match self {
            Self::Win31 => DefaultGraphicalTheme::ProgramManager,
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2k => {
                DefaultGraphicalTheme::ClassicShell
            }
            Self::WinXp => DefaultGraphicalTheme::LunaBlue,
            Self::WinVista | Self::Win7 => DefaultGraphicalTheme::AeroGlass,
            Self::Win81 | Self::Win10 => DefaultGraphicalTheme::ModernFluent,
            Self::Win11 => DefaultGraphicalTheme::Mica,
        }
    }

    /// True if falling back to Windows Classic is a parity failure for this edition.
    pub const fn requires_graphical_theme(self) -> bool {
        self.default_theme().is_graphical_themed()
    }

    /// True if this edition has a bottom taskbar and Start button.
    pub const fn has_taskbar(self) -> bool {
        !matches!(self, Self::Win31)
    }

    /// Baseline 96 DPI shell geometry for region classification and defect checks.
    pub const fn chrome_metrics(self) -> EditionChromeMetrics {
        match self {
            Self::Win31 => EditionChromeMetrics {
                taskbar_height: 0,
                start_button_width: 0,
                tray_width: 0,
                titlebar_height: 20,
                caption_buttons_width: 40,
                centered_taskbar: false,
                expects_start_menu_shadow: false,
            },
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2k => {
                EditionChromeMetrics {
                    taskbar_height: 28,
                    start_button_width: 54,
                    tray_width: 96,
                    titlebar_height: 19,
                    caption_buttons_width: 54,
                    centered_taskbar: false,
                    expects_start_menu_shadow: false,
                }
            }
            Self::WinXp => EditionChromeMetrics {
                taskbar_height: 30,
                start_button_width: 98,
                tray_width: 118,
                titlebar_height: 30,
                caption_buttons_width: 72,
                centered_taskbar: false,
                expects_start_menu_shadow: true,
            },
            Self::WinVista => EditionChromeMetrics {
                taskbar_height: 40,
                start_button_width: 54,
                tray_width: 132,
                titlebar_height: 29,
                caption_buttons_width: 104,
                centered_taskbar: false,
                expects_start_menu_shadow: true,
            },
            Self::Win7 => EditionChromeMetrics {
                taskbar_height: 40,
                start_button_width: 54,
                tray_width: 132,
                titlebar_height: 29,
                caption_buttons_width: 104,
                centered_taskbar: false,
                expects_start_menu_shadow: true,
            },
            Self::Win81 | Self::Win10 => EditionChromeMetrics {
                taskbar_height: 40,
                start_button_width: 48,
                tray_width: 140,
                titlebar_height: 30,
                caption_buttons_width: 138,
                centered_taskbar: false,
                expects_start_menu_shadow: true,
            },
            Self::Win11 => EditionChromeMetrics {
                taskbar_height: 48,
                start_button_width: 44,
                tray_width: 148,
                titlebar_height: 32,
                caption_buttons_width: 138,
                centered_taskbar: true,
                expects_start_menu_shadow: true,
            },
        }
    }
}

/// Axis-aligned rectangle in screen pixel coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct RectU32 {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl RectU32 {
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(self) -> u32 {
        self.x.saturating_add(self.width)
    }

    pub const fn bottom(self) -> u32 {
        self.y.saturating_add(self.height)
    }

    pub const fn contains(self, px: u32, py: u32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn is_empty(self) -> bool {
        self.width == 0 || self.height == 0
    }
}

/// Semantic UI region used to attribute pixel divergence and visual defects.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum UiRegion {
    StartButton,
    Taskbar,
    SystemTray,
    DesktopIcons,
    DesktopWallpaper,
    WindowTitlebar,
    CaptionButtons,
    ExplorerSidebar,
    ExplorerMainPane,
    StartMenu,
    WindowBorder,
}

impl UiRegion {
    pub const fn name(self) -> &'static str {
        match self {
            Self::StartButton => "StartButton",
            Self::Taskbar => "Taskbar",
            Self::SystemTray => "SystemTray",
            Self::DesktopIcons => "DesktopIcons",
            Self::DesktopWallpaper => "DesktopWallpaper",
            Self::WindowTitlebar => "WindowTitlebar",
            Self::CaptionButtons => "CaptionButtons",
            Self::ExplorerSidebar => "ExplorerSidebar",
            Self::ExplorerMainPane => "ExplorerMainPane",
            Self::StartMenu => "StartMenu",
            Self::WindowBorder => "WindowBorder",
        }
    }
}

/// Optional layout metadata describing active windows and overlays in a frame.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct SceneLayout {
    /// Active top-level window rectangle, if one is open.
    pub active_window: Option<RectU32>,
    /// Width of the Explorer sidebar inside `active_window`, if the active window is Explorer.
    pub explorer_sidebar_width: Option<u32>,
    /// Open Start Menu rectangle, if the Start Menu is visible.
    pub start_menu: Option<RectU32>,
    /// Bounding rectangle for desktop icon columns (defaults to left 176px strip).
    pub desktop_icons_area: Option<RectU32>,
}

impl SceneLayout {
    /// Layout for a bare desktop with no open windows or Start Menu.
    pub fn desktop_only(screen_w: u32, screen_h: u32, edition: DesktopEdition) -> Self {
        let tb = edition.chrome_metrics().taskbar_height;
        Self {
            active_window: None,
            explorer_sidebar_width: None,
            start_menu: None,
            desktop_icons_area: Some(RectU32::new(
                0,
                0,
                176.min(screen_w),
                screen_h.saturating_sub(tb),
            )),
        }
    }

    /// Layout with an open Explorer window (titlebar + sidebar + main pane).
    pub fn with_explorer(
        screen_w: u32,
        screen_h: u32,
        edition: DesktopEdition,
        window: RectU32,
        sidebar_width: u32,
    ) -> Self {
        let mut layout = Self::desktop_only(screen_w, screen_h, edition);
        layout.active_window = Some(window);
        layout.explorer_sidebar_width = Some(sidebar_width);
        layout
    }

    /// Layout with the Start Menu open.
    pub fn with_start_menu(
        screen_w: u32,
        screen_h: u32,
        edition: DesktopEdition,
        start_menu: RectU32,
    ) -> Self {
        let mut layout = Self::desktop_only(screen_w, screen_h, edition);
        layout.start_menu = Some(start_menu);
        layout
    }
}

/// Compute the Start button rectangle for the given screen size and edition.
pub fn start_button_rect(w: u32, h: u32, edition: DesktopEdition) -> RectU32 {
    let m = edition.chrome_metrics();
    if m.taskbar_height == 0 || m.start_button_width == 0 || h < m.taskbar_height {
        return RectU32::default();
    }
    let y = h.saturating_sub(m.taskbar_height);
    if m.centered_taskbar {
        let group_w = 240u32.min(w);
        let x = w.saturating_sub(group_w) / 2;
        RectU32::new(x, y, m.start_button_width.min(w), m.taskbar_height)
    } else {
        RectU32::new(0, y, m.start_button_width.min(w), m.taskbar_height)
    }
}

/// Compute the system tray rectangle for the given screen size and edition.
pub fn system_tray_rect(w: u32, h: u32, edition: DesktopEdition) -> RectU32 {
    let m = edition.chrome_metrics();
    if m.taskbar_height == 0 || m.tray_width == 0 || h < m.taskbar_height {
        return RectU32::default();
    }
    let tray_w = m.tray_width.min(w);
    RectU32::new(
        w.saturating_sub(tray_w),
        h.saturating_sub(m.taskbar_height),
        tray_w,
        m.taskbar_height,
    )
}

/// Classify a pixel coordinate `(px, py)` into its semantic `UiRegion`.
pub fn classify_ui_region(
    px: u32,
    py: u32,
    w: u32,
    h: u32,
    edition: DesktopEdition,
    layout: &SceneLayout,
) -> UiRegion {
    if let Some(menu) = layout.start_menu {
        if menu.contains(px, py) {
            return UiRegion::StartMenu;
        }
    }

    let m = edition.chrome_metrics();
    if m.taskbar_height > 0 && py >= h.saturating_sub(m.taskbar_height) {
        let start_r = start_button_rect(w, h, edition);
        if start_r.contains(px, py) {
            return UiRegion::StartButton;
        }
        let tray_r = system_tray_rect(w, h, edition);
        if tray_r.contains(px, py) {
            return UiRegion::SystemTray;
        }
        return UiRegion::Taskbar;
    }

    if let Some(win) = layout.active_window {
        if win.contains(px, py) {
            let on_border = px == win.x
                || px + 1 == win.right()
                || py == win.y
                || py + 1 == win.bottom();
            if on_border {
                return UiRegion::WindowBorder;
            }
            if py < win.y.saturating_add(m.titlebar_height) {
                let cap_left = win.right().saturating_sub(m.caption_buttons_width);
                if px >= cap_left {
                    return UiRegion::CaptionButtons;
                }
                return UiRegion::WindowTitlebar;
            }
            if let Some(sb_w) = layout.explorer_sidebar_width {
                if px < win.x.saturating_add(sb_w) {
                    return UiRegion::ExplorerSidebar;
                }
            }
            return UiRegion::ExplorerMainPane;
        }
    }

    let icons_rect = layout.desktop_icons_area.unwrap_or_else(|| {
        RectU32::new(
            0,
            0,
            176.min(w),
            h.saturating_sub(m.taskbar_height),
        )
    });
    if icons_rect.contains(px, py) {
        return UiRegion::DesktopIcons;
    }

    UiRegion::DesktopWallpaper
}

/// A 32x32 screen tile where candidate and reference frames diverge.
#[derive(Clone, Debug, PartialEq)]
pub struct MismatchRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub region: UiRegion,
    pub mean_abs_error: f64,
    pub max_channel_diff: u8,
    pub mismatched_pixels: u32,
    pub total_pixels: u32,
    pub mismatch_pct: f64,
    pub summary: String,
}

/// Per-UI-region parity score aggregated across the frame.
#[derive(Clone, Debug, PartialEq)]
pub struct RegionScore {
    pub region: UiRegion,
    pub within_tolerance_pct: f64,
    pub mean_abs_error: f64,
    pub total_pixels: u64,
}

/// Result of comparing a rendered RGBA frame against a reference RGBA frame.
#[derive(Clone, Debug, PartialEq)]
pub struct PixelDiffReport {
    pub width: u32,
    pub height: u32,
    pub exact_match_pct: f64,
    pub within_tolerance_pct: f64,
    pub mean_abs_error: f64,
    pub max_channel_diff: u8,
    pub changed_pixels: u64,
    pub total_pixels: u64,
    pub hot_mismatch_regions: Vec<MismatchRegion>,
    pub region_scores: Vec<RegionScore>,
}

/// Compare two RGBA8 frames using default Windows XP desktop region mapping and
/// a per-channel tolerance of 6 levels.
pub fn compare_rgba_frames(
    candidate: &[u8],
    reference: &[u8],
    w: u32,
    h: u32,
) -> PixelDiffReport {
    let layout = SceneLayout::desktop_only(w, h, DesktopEdition::WinXp);
    compare_rgba_frames_with_layout(
        candidate,
        reference,
        w,
        h,
        DesktopEdition::WinXp,
        &layout,
        6,
    )
}

/// Compare two RGBA8 frames with explicit edition, scene layout, and channel tolerance.
/// Divides the screen into 32x32 tiles and attributes every diverging tile to its exact
/// `UiRegion`.
pub fn compare_rgba_frames_with_layout(
    candidate: &[u8],
    reference: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    layout: &SceneLayout,
    channel_tolerance: u8,
) -> PixelDiffReport {
    let total_pixels = (w as u64).saturating_mul(h as u64);
    let expected_len = (total_pixels as usize).saturating_mul(4);
    if total_pixels == 0 || candidate.len() != expected_len || reference.len() != expected_len {
        return PixelDiffReport {
            width: w,
            height: h,
            exact_match_pct: 0.0,
            within_tolerance_pct: 0.0,
            mean_abs_error: 255.0,
            max_channel_diff: 255,
            changed_pixels: total_pixels,
            total_pixels,
            hot_mismatch_regions: Vec::new(),
            region_scores: Vec::new(),
        };
    }

    let mut exact_matches: u64 = 0;
    let mut tol_matches: u64 = 0;
    let mut abs_err_sum: u64 = 0;
    let mut max_diff: u8 = 0;
    let mut changed_pixels: u64 = 0;

    // Accumulators per semantic UI region: (total_px, tol_ok_px, abs_err_sum)
    let mut region_acc: BTreeMap<UiRegion, (u64, u64, u64)> = BTreeMap::new();
    let mut hot_regions: Vec<MismatchRegion> = Vec::new();

    const TILE: u32 = 32;
    let mut ty = 0u32;
    while ty < h {
        let th = TILE.min(h - ty);
        let mut tx = 0u32;
        while tx < w {
            let tw = TILE.min(w - tx);
            let mut tile_mismatched: u32 = 0;
            let mut tile_abs_sum: u64 = 0;
            let mut tile_max: u8 = 0;
            let tile_total = tw * th;

            for py in ty..(ty + th) {
                let row_base = (py as usize) * (w as usize) * 4;
                for px in tx..(tx + tw) {
                    let idx = row_base + (px as usize) * 4;
                    let dr = candidate[idx].abs_diff(reference[idx]);
                    let dg = candidate[idx + 1].abs_diff(reference[idx + 1]);
                    let db = candidate[idx + 2].abs_diff(reference[idx + 2]);
                    let da = candidate[idx + 3].abs_diff(reference[idx + 3]);

                    let px_max = dr.max(dg).max(db).max(da);
                    let px_sum = (dr as u64) + (dg as u64) + (db as u64) + (da as u64);

                    abs_err_sum += px_sum;
                    tile_abs_sum += px_sum;
                    if px_max > max_diff {
                        max_diff = px_max;
                    }
                    if px_max > tile_max {
                        tile_max = px_max;
                    }

                    if px_max == 0 {
                        exact_matches += 1;
                    } else {
                        changed_pixels += 1;
                    }

                    let within_tol = px_max <= channel_tolerance;
                    if within_tol {
                        tol_matches += 1;
                    } else {
                        tile_mismatched += 1;
                    }

                    let reg = classify_ui_region(px, py, w, h, edition, layout);
                    let entry = region_acc.entry(reg).or_insert((0, 0, 0));
                    entry.0 += 1;
                    if within_tol {
                        entry.1 += 1;
                    }
                    entry.2 += px_sum;
                }
            }

            if tile_mismatched > 0 {
                let cx = tx + tw / 2;
                let cy = ty + th / 2;
                let region = classify_ui_region(cx, cy, w, h, edition, layout);
                let tile_mae = (tile_abs_sum as f64) / ((tile_total as f64) * 4.0);
                let mismatch_pct = (tile_mismatched as f64) * 100.0 / (tile_total as f64);
                let summary = format!(
                    "{} tile ({},{}) {}x{}: {:.1}% off, MAE {:.1}, max diff {}",
                    region.name(),
                    tx,
                    ty,
                    tw,
                    th,
                    mismatch_pct,
                    tile_mae,
                    tile_max
                );
                hot_regions.push(MismatchRegion {
                    x: tx,
                    y: ty,
                    width: tw,
                    height: th,
                    region,
                    mean_abs_error: tile_mae,
                    max_channel_diff: tile_max,
                    mismatched_pixels: tile_mismatched,
                    total_pixels: tile_total,
                    mismatch_pct,
                    summary,
                });
            }

            tx += TILE;
        }
        ty += TILE;
    }

    hot_regions.sort_by(|a, b| {
        b.mean_abs_error
            .partial_cmp(&a.mean_abs_error)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.mismatched_pixels.cmp(&a.mismatched_pixels))
    });

    let region_scores = region_acc
        .into_iter()
        .map(|(region, (tot, ok, err_sum))| RegionScore {
            region,
            within_tolerance_pct: if tot > 0 {
                (ok as f64) * 100.0 / (tot as f64)
            } else {
                100.0
            },
            mean_abs_error: if tot > 0 {
                (err_sum as f64) / ((tot as f64) * 4.0)
            } else {
                0.0
            },
            total_pixels: tot,
        })
        .collect();

    PixelDiffReport {
        width: w,
        height: h,
        exact_match_pct: (exact_matches as f64) * 100.0 / (total_pixels as f64),
        within_tolerance_pct: (tol_matches as f64) * 100.0 / (total_pixels as f64),
        mean_abs_error: (abs_err_sum as f64) / ((total_pixels as f64) * 4.0),
        max_channel_diff: max_diff,
        changed_pixels,
        total_pixels,
        hot_mismatch_regions: hot_regions,
        region_scores,
    }
}

/// Count how many pixels changed by more than `tolerance` between two RGBA8 frames,
/// optionally restricted to `rect`.
pub fn count_changed_pixels(
    before: &[u8],
    after: &[u8],
    w: u32,
    h: u32,
    rect: Option<RectU32>,
    tolerance: u8,
) -> u64 {
    let expected = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    if before.len() != expected || after.len() != expected || w == 0 || h == 0 {
        return 0;
    }
    let bounds = rect.unwrap_or_else(|| RectU32::new(0, 0, w, h));
    let x0 = bounds.x.min(w);
    let y0 = bounds.y.min(h);
    let x1 = bounds.right().min(w);
    let y1 = bounds.bottom().min(h);
    let mut changed = 0u64;
    for py in y0..y1 {
        let row = (py as usize) * (w as usize) * 4;
        for px in x0..x1 {
            let idx = row + (px as usize) * 4;
            let diff = before[idx]
                .abs_diff(after[idx])
                .max(before[idx + 1].abs_diff(after[idx + 1]))
                .max(before[idx + 2].abs_diff(after[idx + 2]))
                .max(before[idx + 3].abs_diff(after[idx + 3]));
            if diff > tolerance {
                changed += 1;
            }
        }
    }
    changed
}

/// Severity level for visual weirdness findings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WeirdnessSeverity {
    Critical,
    Warning,
    Info,
}

impl WeirdnessSeverity {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Critical => "CRITICAL",
            Self::Warning => "WARNING",
            Self::Info => "INFO",
        }
    }
}

/// Specific class of visual defect detected in a rendered frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WeirdnessKind {
    DimensionMismatch,
    XpStartButtonBottomGap,
    ClassicThemeFallback,
    MissingGraphicalStartChrome,
    Win7TitlebarWhiteBox,
    SolidGrayDeadClientArea,
    ClippedWindowBorder,
    MissingStartMenuShadow,
    NonCenteredTrayIcons,
    StartMenuOverlapsTaskbar,
    StartMenuMfuOverBold,
    FallbackCursorSprite,
    HarshExplorerSidebarDivider,
    ExplorerIconTextMisaligned,
    DuplicateIconHash,
    TaskbarClockMarginOrContrast,
}

impl WeirdnessKind {
    pub const fn code(self) -> &'static str {
        match self {
            Self::DimensionMismatch => "dimension-mismatch",
            Self::XpStartButtonBottomGap => "xp-start-bottom-gap",
            Self::ClassicThemeFallback => "classic-theme-fallback",
            Self::MissingGraphicalStartChrome => "missing-graphical-start-chrome",
            Self::Win7TitlebarWhiteBox => "win7-titlebar-white-box",
            Self::SolidGrayDeadClientArea => "solid-gray-dead-client",
            Self::ClippedWindowBorder => "clipped-window-border",
            Self::MissingStartMenuShadow => "missing-start-menu-shadow",
            Self::NonCenteredTrayIcons => "non-centered-tray-icons",
            Self::StartMenuOverlapsTaskbar => "start_menu_overlaps_taskbar",
            Self::StartMenuMfuOverBold => "start_menu_mfu_over_bold",
            Self::FallbackCursorSprite => "fallback_cursor_sprite",
            Self::HarshExplorerSidebarDivider => "harsh_explorer_sidebar_divider",
            Self::ExplorerIconTextMisaligned => "explorer_icon_text_misaligned",
            Self::DuplicateIconHash => "duplicate_icon_hash",
            Self::TaskbarClockMarginOrContrast => "taskbar_clock_margin_or_contrast",
        }
    }
}

/// Actionable visual defect detected on a rendered desktop frame.
#[derive(Clone, Debug, PartialEq)]
pub struct WeirdnessFinding {
    pub kind: WeirdnessKind,
    pub severity: WeirdnessSeverity,
    pub region: UiRegion,
    pub rect: RectU32,
    pub penalty_pct: f64,
    pub message: String,
}

#[inline]
fn read_rgba(rgba: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
    [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
}

#[inline]
fn luma(px: [u8; 4]) -> f64 {
    0.299 * (px[0] as f64) + 0.587 * (px[1] as f64) + 0.114 * (px[2] as f64)
}

#[inline]
fn is_neutral_classic_gray(px: [u8; 4]) -> bool {
    let r = px[0] as i32;
    let g = px[1] as i32;
    let b = px[2] as i32;
    let spread = (r - g).abs().max((g - b).abs()).max((r - b).abs());
    let lum = luma(px);
    spread <= 14 && (165.0..=232.0).contains(&lum)
}

#[inline]
fn is_luna_green(px: [u8; 4]) -> bool {
    let r = px[0] as i32;
    let g = px[1] as i32;
    let b = px[2] as i32;
    g >= 95 && g > r + 15 && g > b + 15
}

#[inline]
fn is_luna_blue(px: [u8; 4]) -> bool {
    let r = px[0] as i32;
    let g = px[1] as i32;
    let b = px[2] as i32;
    b >= 110 && b > r + 30 && b > g + 10
}

#[inline]
fn is_aero_orb_color(px: [u8; 4]) -> bool {
    let r = px[0] as i32;
    let g = px[1] as i32;
    let b = px[2] as i32;
    let spread = (r - g).abs().max((g - b).abs()).max((r - b).abs());
    // Aero Start Orb contains saturated cyan/blue glass and four-color flag petals.
    spread >= 24 && (b >= 90 || g >= 90 || r >= 120)
}

/// Inspect a rendered desktop frame for known visual defects using default desktop layout.
pub fn detect_visual_weirdness(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
) -> Vec<WeirdnessFinding> {
    let layout = SceneLayout::desktop_only(w, h, edition);
    detect_visual_weirdness_with_layout(rgba, w, h, edition, &layout)
}

/// Inspect a rendered frame for visual defects with explicit window and Start Menu rects.
pub fn detect_visual_weirdness_with_layout(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    layout: &SceneLayout,
) -> Vec<WeirdnessFinding> {
    let mut findings = Vec::new();
    let expected_len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    if w < 64 || h < 64 || rgba.len() != expected_len {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::DimensionMismatch,
            severity: WeirdnessSeverity::Critical,
            region: UiRegion::DesktopWallpaper,
            rect: RectU32::new(0, 0, w, h),
            penalty_pct: 100.0,
            message: format!(
                "invalid RGBA buffer length {} for {}x{} frame (expected {})",
                rgba.len(),
                w,
                h,
                expected_len
            ),
        });
        return findings;
    }

    // 1. Default graphical theme active & Classic fallback detection.
    check_default_graphical_theme(rgba, w, h, edition, &mut findings);

    // 2. XP Luna Start button bottom 2px blue/non-green gap.
    if edition == DesktopEdition::WinXp {
        check_xp_start_button_bottom_gap(rgba, w, h, &mut findings);
    }

    // 3. System tray icon vertical centering and taskbar clock readability/margins.
    if edition.has_taskbar() {
        check_tray_icon_centering(rgba, w, h, edition, &mut findings);
        check_taskbar_clock_readability_and_margin(rgba, w, h, edition, &mut findings);
    }

    // 4. Active window checks: Win7 titlebar white box, dead solid-gray client, clipped borders,
    //    Explorer sidebar divider contrast, and Explorer icon-text alignment.
    if let Some(win) = layout.active_window {
        if matches!(edition, DesktopEdition::WinVista | DesktopEdition::Win7) {
            check_win7_titlebar_white_box(rgba, w, h, edition, win, &mut findings);
        }
        check_solid_gray_dead_client(rgba, w, h, edition, win, &mut findings);
        check_clipped_window_borders(rgba, w, h, win, &mut findings);
        if let Some(sb_w) = layout.explorer_sidebar_width {
            check_explorer_sidebar_divider(rgba, w, h, edition, win, sb_w, &mut findings);
            check_explorer_icon_text_alignment(rgba, w, h, edition, win, sb_w, &mut findings);
        }
    }

    // 5. Start Menu checks: drop shadow, taskbar overlap, and MFU typography/over-boldness.
    if let Some(menu) = layout.start_menu {
        if edition.chrome_metrics().expects_start_menu_shadow {
            check_start_menu_drop_shadow(rgba, w, h, menu, &mut findings);
        }
        if edition.has_taskbar() {
            check_start_menu_taskbar_overlap(rgba, w, h, edition, menu, &mut findings);
        }
        check_start_menu_mfu_typography(rgba, w, h, edition, menu, &mut findings);
    }

    findings
}

fn check_default_graphical_theme(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    findings: &mut Vec<WeirdnessFinding>,
) {
    if !edition.requires_graphical_theme() || !edition.has_taskbar() {
        return;
    }
    let m = edition.chrome_metrics();
    if h <= m.taskbar_height + 4 || w <= m.start_button_width + 64 {
        return;
    }
    let tb_y0 = h - m.taskbar_height;
    let start_r = start_button_rect(w, h, edition);

    // Sample the Start button interior.
    let sx0 = start_r.x + 6.min(start_r.width / 4);
    let sx1 = start_r.right().saturating_sub(8.min(start_r.width / 4));
    let sy0 = tb_y0 + 6;
    let sy1 = h.saturating_sub(6);

    let mut start_total = 0u32;
    let mut start_gray = 0u32;
    let mut start_green = 0u32;
    let mut start_aero = 0u32;
    for py in sy0..sy1 {
        for px in sx0..sx1 {
            let px_c = read_rgba(rgba, w, px, py);
            start_total += 1;
            if is_neutral_classic_gray(px_c) {
                start_gray += 1;
            }
            if is_luna_green(px_c) {
                start_green += 1;
            }
            if is_aero_orb_color(px_c) {
                start_aero += 1;
            }
        }
    }

    // Sample the open taskbar band outside Start button and tray.
    let tx0 = (start_r.right() + 24).min(w.saturating_sub(1));
    let tx1 = w.saturating_sub(m.tray_width + 16).max(tx0 + 1).min(w);
    let mut tb_total = 0u32;
    let mut tb_gray = 0u32;
    let mut tb_blue = 0u32;
    for py in (tb_y0 + 6)..(h.saturating_sub(6)) {
        for px in (tx0..tx1).step_by(2) {
            let px_c = read_rgba(rgba, w, px, py);
            tb_total += 1;
            if is_neutral_classic_gray(px_c) {
                tb_gray += 1;
            }
            if is_luna_blue(px_c) {
                tb_blue += 1;
            }
        }
    }

    let start_gray_ratio = if start_total > 0 {
        (start_gray as f64) / (start_total as f64)
    } else {
        0.0
    };
    let tb_gray_ratio = if tb_total > 0 {
        (tb_gray as f64) / (tb_total as f64)
    } else {
        0.0
    };

    if start_gray_ratio >= 0.55 && tb_gray_ratio >= 0.65 {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::ClassicThemeFallback,
            severity: WeirdnessSeverity::Critical,
            region: UiRegion::Taskbar,
            rect: RectU32::new(0, tb_y0, w, m.taskbar_height),
            penalty_pct: 25.0,
            message: format!(
                "{} fell back to Windows Classic gray taskbar ({:.0}% gray Start, {:.0}% gray taskbar); expected default {} theme",
                edition.display_name(),
                start_gray_ratio * 100.0,
                tb_gray_ratio * 100.0,
                edition.default_theme().name()
            ),
        });
        return;
    }

    match edition {
        DesktopEdition::WinXp => {
            let green_ratio = if start_total > 0 {
                (start_green as f64) / (start_total as f64)
            } else {
                0.0
            };
            let blue_ratio = if tb_total > 0 {
                (tb_blue as f64) / (tb_total as f64)
            } else {
                0.0
            };
            if green_ratio < 0.35 || blue_ratio < 0.45 {
                findings.push(WeirdnessFinding {
                    kind: WeirdnessKind::MissingGraphicalStartChrome,
                    severity: WeirdnessSeverity::Critical,
                    region: UiRegion::StartButton,
                    rect: start_r,
                    penalty_pct: 18.0,
                    message: format!(
                        "Windows XP Luna Blue chrome missing: Start button is only {:.0}% Luna green and taskbar is {:.0}% Luna blue",
                        green_ratio * 100.0,
                        blue_ratio * 100.0
                    ),
                });
            }
        }
        DesktopEdition::WinVista | DesktopEdition::Win7 => {
            let orb_ratio = if start_total > 0 {
                (start_aero as f64) / (start_total as f64)
            } else {
                0.0
            };
            if orb_ratio < 0.18 {
                findings.push(WeirdnessFinding {
                    kind: WeirdnessKind::MissingGraphicalStartChrome,
                    severity: WeirdnessSeverity::Critical,
                    region: UiRegion::StartButton,
                    rect: start_r,
                    penalty_pct: 16.0,
                    message: format!(
                        "{} Aero Start Orb missing or flat ({:.0}% Aero-colored orb pixels in Start region)",
                        edition.display_name(),
                        orb_ratio * 100.0
                    ),
                });
            }
        }
        _ => {}
    }
}

fn check_xp_start_button_bottom_gap(
    rgba: &[u8],
    w: u32,
    h: u32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let start_r = start_button_rect(w, h, DesktopEdition::WinXp);
    if start_r.width < 24 || h < 30 {
        return;
    }
    // Check that the main Start pill body is actually Luna green so we do not double-flag Classic.
    let bx0 = start_r.x + 8;
    let bx1 = start_r.right().saturating_sub(14);
    let mut body_green = 0u32;
    let mut body_total = 0u32;
    for py in (h - 22)..(h - 8) {
        for px in bx0..bx1 {
            body_total += 1;
            if is_luna_green(read_rgba(rgba, w, px, py)) {
                body_green += 1;
            }
        }
    }
    if body_total == 0 || (body_green as f64) / (body_total as f64) < 0.35 {
        return;
    }

    // Inspect bottom 2 scanlines y = h - 2..h under the green Start pill.
    let mut non_green = 0u32;
    let mut blue_gap = 0u32;
    let mut total = 0u32;
    for py in (h - 2)..h {
        for px in bx0..bx1 {
            let px_c = read_rgba(rgba, w, px, py);
            total += 1;
            if !is_luna_green(px_c) {
                non_green += 1;
                if is_luna_blue(px_c) {
                    blue_gap += 1;
                }
            }
        }
    }
    if total == 0 {
        return;
    }
    let non_green_ratio = (non_green as f64) / (total as f64);
    let blue_ratio = (blue_gap as f64) / (total as f64);
    if non_green_ratio >= 0.35 || blue_ratio >= 0.20 {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::XpStartButtonBottomGap,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::StartButton,
            rect: RectU32::new(bx0, h - 2, bx1 - bx0, 2),
            penalty_pct: 6.5,
            message: format!(
                "XP Start button bottom gap at y={}..{}: {:.0}% non-green pixels ({:.0}% taskbar blue) bleeding under the Luna start pill",
                h - 2,
                h,
                non_green_ratio * 100.0,
                blue_ratio * 100.0
            ),
        });
    }
}

fn check_win7_titlebar_white_box(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    win: RectU32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let m = edition.chrome_metrics();
    if win.width < m.caption_buttons_width + 60 || win.height < m.titlebar_height + 16 {
        return;
    }
    let x0 = (win.x + 24).min(w);
    let x1 = win
        .right()
        .saturating_sub(m.caption_buttons_width + 10)
        .min(w);
    let y0 = (win.y + 4).min(h);
    let y1 = (win.y + m.titlebar_height.saturating_sub(4)).min(h);
    if x1 <= x0 + 16 || y1 <= y0 + 6 {
        return;
    }

    // Look for a harsh solid white rectangular box behind titlebar text:
    // high-luma near-white interior pixels with a sharp 1px luma jump (> 50) at the box top/bottom.
    let mut sharp_white_columns = 0u32;
    let mut first_box_x = x1;
    let mut last_box_x = x0;
    for px in x0..x1 {
        let mut bright_run = 0u32;
        let mut sharp_edge = false;
        for py in y0..y1 {
            let c = read_rgba(rgba, w, px, py);
            let is_harsh_white = c[0] >= 242 && c[1] >= 242 && c[2] >= 242;
            if is_harsh_white {
                bright_run += 1;
                if py > win.y + 1 {
                    let above = read_rgba(rgba, w, px, py - 1);
                    if (luma(c) - luma(above)) >= 50.0 {
                        sharp_edge = true;
                    }
                }
                if py + 1 < win.y + m.titlebar_height && py + 1 < h {
                    let below = read_rgba(rgba, w, px, py + 1);
                    if (luma(c) - luma(below)) >= 50.0 {
                        sharp_edge = true;
                    }
                }
            }
        }
        if bright_run >= 6 && sharp_edge {
            sharp_white_columns += 1;
            first_box_x = first_box_x.min(px);
            last_box_x = last_box_x.max(px);
        }
    }

    if sharp_white_columns >= 14 {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::Win7TitlebarWhiteBox,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::WindowTitlebar,
            rect: RectU32::new(first_box_x, y0, (last_box_x - first_box_x).max(1), y1 - y0),
            penalty_pct: 5.5,
            message: format!(
                "{} Aero titlebar has a harsh white rectangular box behind caption text ({}px wide with >50 luma jump instead of soft Aero glow)",
                edition.display_name(),
                sharp_white_columns
            ),
        });
    }
}

fn check_solid_gray_dead_client(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    win: RectU32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let m = edition.chrome_metrics();
    let cx0 = (win.x + 12).min(w);
    let cy0 = (win.y + m.titlebar_height + 12).min(h);
    let cx1 = win.right().saturating_sub(12).min(w);
    let cy1 = win.bottom().saturating_sub(12).min(h);
    if cx1 <= cx0 + 48 || cy1 <= cy0 + 48 {
        return;
    }

    let seed = read_rgba(rgba, w, cx0 + (cx1 - cx0) / 2, cy0 + (cy1 - cy0) / 2);
    let spread = (seed[0] as i32 - seed[1] as i32)
        .abs()
        .max((seed[1] as i32 - seed[2] as i32).abs())
        .max((seed[0] as i32 - seed[2] as i32).abs());
    let seed_lum = luma(seed);
    if spread > 10 || !(110.0..=225.0).contains(&seed_lum) {
        return;
    }

    let mut total = 0u32;
    let mut matching_seed = 0u32;
    for py in (cy0..cy1).step_by(2) {
        for px in (cx0..cx1).step_by(2) {
            let c = read_rgba(rgba, w, px, py);
            total += 1;
            let diff = c[0]
                .abs_diff(seed[0])
                .max(c[1].abs_diff(seed[1]))
                .max(c[2].abs_diff(seed[2]));
            if diff <= 3 {
                matching_seed += 1;
            }
        }
    }

    if total > 0 && (matching_seed as f64) / (total as f64) >= 0.96 {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::SolidGrayDeadClientArea,
            severity: WeirdnessSeverity::Critical,
            region: UiRegion::ExplorerMainPane,
            rect: RectU32::new(cx0, cy0, cx1 - cx0, cy1 - cy0),
            penalty_pct: 15.0,
            message: format!(
                "window client area {}x{} is {:.1}% uniform solid gray rgb({},{},{}) (blank or frozen canvas)",
                cx1 - cx0,
                cy1 - cy0,
                (matching_seed as f64) * 100.0 / (total as f64),
                seed[0],
                seed[1],
                seed[2]
            ),
        });
    }
}

fn check_clipped_window_borders(
    rgba: &[u8],
    w: u32,
    h: u32,
    win: RectU32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    // Only check edges that are strictly inside the viewport with 2px margin.
    if win.width < 32 || win.height < 32 {
        return;
    }
    let mut missing_edges: Vec<&'static str> = Vec::new();

    // Left edge
    if win.x >= 2 && win.right() < w && win.bottom() <= h {
        if edge_blends_with_outside(rgba, w, win.x, win.y + 8, win.x - 2, win.y + 8, win.height - 16, true) {
            missing_edges.push("left");
        }
    }
    // Right edge
    if win.right() + 2 <= w && win.bottom() <= h {
        if edge_blends_with_outside(
            rgba,
            w,
            win.right() - 1,
            win.y + 8,
            win.right() + 1,
            win.y + 8,
            win.height - 16,
            true,
        ) {
            missing_edges.push("right");
        }
    }
    // Top edge
    if win.y >= 2 && win.right() <= w {
        if edge_blends_with_outside(rgba, w, win.x + 8, win.y, win.x + 8, win.y - 2, win.width - 16, false) {
            missing_edges.push("top");
        }
    }
    // Bottom edge
    if win.bottom() + 2 <= h && win.right() <= w {
        if edge_blends_with_outside(
            rgba,
            w,
            win.x + 8,
            win.bottom() - 1,
            win.x + 8,
            win.bottom() + 1,
            win.width - 16,
            false,
        ) {
            missing_edges.push("bottom");
        }
    }

    if !missing_edges.is_empty() {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::ClippedWindowBorder,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::WindowBorder,
            rect: win,
            penalty_pct: 4.0 * (missing_edges.len() as f64),
            message: format!(
                "window border clipped or missing on edge(s): {} (1px border has <6 RGB contrast against exterior)",
                missing_edges.join(", ")
            ),
        });
    }
}

fn edge_blends_with_outside(
    rgba: &[u8],
    w: u32,
    edge_x: u32,
    edge_y: u32,
    out_x: u32,
    out_y: u32,
    len: u32,
    vertical: bool,
) -> bool {
    if len == 0 {
        return false;
    }
    let mut low_contrast = 0u32;
    for i in 0..len {
        let (ex, ey, ox, oy) = if vertical {
            (edge_x, edge_y + i, out_x, out_y + i)
        } else {
            (edge_x + i, edge_y, out_x + i, out_y)
        };
        let e = read_rgba(rgba, w, ex, ey);
        let o = read_rgba(rgba, w, ox, oy);
        let diff = e[0]
            .abs_diff(o[0])
            .max(e[1].abs_diff(o[1]))
            .max(e[2].abs_diff(o[2]));
        if diff < 6 {
            low_contrast += 1;
        }
    }
    (low_contrast as f64) / (len as f64) >= 0.92
}

fn check_start_menu_drop_shadow(
    rgba: &[u8],
    w: u32,
    h: u32,
    menu: RectU32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let sx0 = menu.right();
    let sx1 = (sx0 + 4).min(w);
    let bx0 = sx0 + 10;
    let bx1 = (bx0 + 4).min(w);
    let y0 = (menu.y + 8).min(h);
    let y1 = menu.bottom().saturating_sub(8).min(h);
    if sx1 <= sx0 || bx1 <= bx0 || y1 <= y0 + 16 {
        return;
    }

    let mut shadow_luma_sum = 0.0f64;
    let mut shadow_count = 0u32;
    let mut bg_luma_sum = 0.0f64;
    let mut bg_count = 0u32;

    for py in y0..y1 {
        for px in sx0..sx1 {
            shadow_luma_sum += luma(read_rgba(rgba, w, px, py));
            shadow_count += 1;
        }
        for px in bx0..bx1 {
            bg_luma_sum += luma(read_rgba(rgba, w, px, py));
            bg_count += 1;
        }
    }

    if shadow_count == 0 || bg_count == 0 {
        return;
    }
    let shadow_mean = shadow_luma_sum / (shadow_count as f64);
    let bg_mean = bg_luma_sum / (bg_count as f64);
    let darkening = bg_mean - shadow_mean;
    if darkening < 3.0 {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::MissingStartMenuShadow,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::StartMenu,
            rect: RectU32::new(sx0, y0, sx1 - sx0, y1 - y0),
            penalty_pct: 3.5,
            message: format!(
                "Start Menu right edge lacks drop shadow (adjacent luma {:.1} vs background {:.1}, darkening {:.1} < 3.0)",
                shadow_mean, bg_mean, darkening
            ),
        });
    }
}

fn check_tray_icon_centering(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let tray = system_tray_rect(w, h, edition);
    if tray.width < 68 || tray.height < 20 {
        return;
    }
    // Exclude the far-right clock area (~52px) so we inspect the icon cluster (^ chevron, net, speaker).
    let ix0 = tray.x + 6;
    let ix1 = tray.right().saturating_sub(52);
    let iy0 = tray.y + 2;
    let iy1 = tray.bottom().saturating_sub(2);
    if ix1 <= ix0 + 8 || iy1 <= iy0 + 8 {
        return;
    }

    // Reference tray background sampled from the first column just inside the tray.
    let bg = read_rgba(rgba, w, tray.x + 2, tray.y + tray.height / 2);
    let mut fg_y_sum = 0.0f64;
    let mut fg_count = 0u32;

    // Track per-column foreground stats to measure individual tray icons (^ chevron, Ethernet, speaker).
    let span_w = (ix1 - ix0) as usize;
    let mut col_fg_count = vec![0u32; span_w];
    let mut col_fg_ysum = vec![0.0f64; span_w];

    for py in iy0..iy1 {
        for px in ix0..ix1 {
            let c = read_rgba(rgba, w, px, py);
            let diff = c[0]
                .abs_diff(bg[0])
                .max(c[1].abs_diff(bg[1]))
                .max(c[2].abs_diff(bg[2]));
            if diff >= 28 {
                fg_y_sum += py as f64;
                fg_count += 1;
                let ci = (px - ix0) as usize;
                col_fg_count[ci] += 1;
                col_fg_ysum[ci] += py as f64;
            }
        }
    }

    if fg_count < 12 {
        return;
    }
    let mid_y = (tray.y as f64) + ((tray.height as f64) - 1.0) * 0.5;
    let overall_centroid_y = fg_y_sum / (fg_count as f64);
    let mut worst_offset = overall_centroid_y - mid_y;
    let mut worst_centroid_y = overall_centroid_y;

    // Also measure each separated icon cluster horizontally inside the notification area.
    let mut ci = 0usize;
    while ci < span_w {
        if col_fg_count[ci] == 0 {
            ci += 1;
            continue;
        }
        let start = ci;
        let mut c_cnt = 0u32;
        let mut c_ysum = 0.0f64;
        while ci < span_w && col_fg_count[ci] > 0 {
            c_cnt += col_fg_count[ci];
            c_ysum += col_fg_ysum[ci];
            ci += 1;
        }
        let cluster_w = ci - start;
        if cluster_w >= 3 && c_cnt >= 6 {
            let cy = c_ysum / (c_cnt as f64);
            let off = cy - mid_y;
            if off.abs() > worst_offset.abs() {
                worst_offset = off;
                worst_centroid_y = cy;
            }
        }
    }

    // Real Windows keeps tray icons vertically centered within +/-2.0px of taskbar_y + taskbar_h / 2.
    const MAX_ALLOWED_PX: f64 = 2.0;
    if worst_offset.abs() > MAX_ALLOWED_PX {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::NonCenteredTrayIcons,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::SystemTray,
            rect: RectU32::new(ix0, iy0, ix1 - ix0, iy1 - iy0),
            penalty_pct: 3.5,
            message: format!(
                "system tray icons are off vertical center by {:+.1}px (centroid y={:.1}, taskbar center y={:.1}, limit +/-{:.1}px)",
                worst_offset, worst_centroid_y, mid_y, MAX_ALLOWED_PX
            ),
        });
    }
}

fn check_taskbar_clock_readability_and_margin(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let tray = system_tray_rect(w, h, edition);
    if tray.width < 56 || tray.height < 20 {
        return;
    }
    // Exclude the 15px Show Desktop glass sliver on Vista/Win7 when present at the right edge.
    let show_desktop_w = match edition {
        DesktopEdition::WinVista | DesktopEdition::Win7 => 15,
        _ => 0,
    };
    let cx0 = tray.right().saturating_sub(52 + show_desktop_w);
    let cx1 = tray.right().min(w);
    let clock_scan_x1 = if show_desktop_w > 0 {
        let div_x = cx1.saturating_sub(show_desktop_w);
        let top_px = read_rgba(rgba, w, div_x, tray.y + 4);
        let mid_px = read_rgba(rgba, w, div_x, tray.y + tray.height / 2);
        let left_px = read_rgba(rgba, w, div_x.saturating_sub(2), tray.y + tray.height / 2);
        let has_sliver = top_px[0].abs_diff(left_px[0]).max(top_px[1].abs_diff(left_px[1])).max(top_px[2].abs_diff(left_px[2])) >= 12
            || mid_px[0].abs_diff(left_px[0]).max(mid_px[1].abs_diff(left_px[1])).max(mid_px[2].abs_diff(left_px[2])) >= 12;
        if has_sliver { div_x } else { cx1 }
    } else {
        cx1
    };
    let cy0 = tray.y + 4;
    let cy1 = tray.bottom().saturating_sub(4);
    if clock_scan_x1 <= cx0 + 12 || cy1 <= cy0 + 8 {
        return;
    }

    let mut ink_count = 0u32;
    let mut contrast_sum = 0.0f64;
    let mut ink_y_sum = 0.0f64;
    let mut min_y = cy1;
    let mut max_y = cy0;
    let mut max_x = cx0;

    for py in cy0..cy1 {
        // Determine the row background via the mode color across [cx0 - 8 .. clock_scan_x1],
        // which is always dominated by the taskbar/tray surface (handling vertical Luna/Aero
        // gradients, 3D sunken Classic borders, and adjacent tray icons cleanly).
        let sample_x0 = cx0.saturating_sub(8);
        let mut best_bg = read_rgba(rgba, w, sample_x0, py);
        let mut best_votes = 0u32;
        for sx in (sample_x0..clock_scan_x1).step_by(3) {
            let cand = read_rgba(rgba, w, sx, py);
            let mut votes = 0u32;
            for tx in (sample_x0..clock_scan_x1).step_by(3) {
                let p = read_rgba(rgba, w, tx, py);
                if p[0].abs_diff(cand[0]).max(p[1].abs_diff(cand[1])).max(p[2].abs_diff(cand[2])) <= 10 {
                    votes += 1;
                }
            }
            if votes > best_votes {
                best_votes = votes;
                best_bg = cand;
            }
        }
        let bg = best_bg;
        let bg_lum = luma(bg);
        for px in cx0..clock_scan_x1 {
            let c = read_rgba(rgba, w, px, py);
            let rgb_diff = c[0]
                .abs_diff(bg[0])
                .max(c[1].abs_diff(bg[1]))
                .max(c[2].abs_diff(bg[2]));
            if rgb_diff >= 16 {
                ink_count += 1;
                contrast_sum += (luma(c) - bg_lum).abs();
                ink_y_sum += py as f64;
                min_y = min_y.min(py);
                max_y = max_y.max(py);
                max_x = max_x.max(px);
            }
        }
    }

    // Synthetic minimal frames without clock text do not trigger false positives.
    if ink_count < 6 {
        return;
    }

    let contrast = contrast_sum / (ink_count as f64);
    let mid_y = (tray.y as f64) + ((tray.height as f64) - 1.0) * 0.5;
    let clock_cy = ink_y_sum / (ink_count as f64);
    let cy_off = clock_cy - mid_y;
    let right_margin = clock_scan_x1.saturating_sub(max_x + 1);

    let mut problems: Vec<String> = Vec::new();
    if contrast < 45.0 {
        problems.push(format!(
            "low contrast ({:.1} luma diff < 45.0)",
            contrast
        ));
    }
    if right_margin == 0 {
        problems.push("0px right edge margin (clipped)".to_string());
    }
    if cy_off.abs() > 3.5 {
        problems.push(format!("vertical center off by {:+.1}px", cy_off));
    }

    if !problems.is_empty() {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::TaskbarClockMarginOrContrast,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::SystemTray,
            rect: RectU32::new(cx0, cy0, cx1 - cx0, cy1 - cy0),
            penalty_pct: 3.5,
            message: format!(
                "taskbar clock readability/margin defect: {}",
                problems.join("; ")
            ),
        });
    }
}

fn check_start_menu_taskbar_overlap(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    menu: RectU32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    let m = edition.chrome_metrics();
    if m.taskbar_height == 0 || h <= m.taskbar_height || menu.is_empty() {
        return;
    }
    let taskbar_y = h - m.taskbar_height;

    // 1. Direct geometry overlap check: menu bottom extends into y >= taskbar_y.
    let geom_overlap_rows = menu.bottom().saturating_sub(taskbar_y);
    let geom_overlap_px = geom_overlap_rows.saturating_mul(menu.width);

    // 2. Pixel-level intrusion check at y >= taskbar_y outside the Start button.
    let start_r = start_button_rect(w, h, edition);
    let tray_r = system_tray_rect(w, h, edition);
    let check_x0 = menu.x.max(start_r.right() + 2).min(w);
    let check_x1 = menu.right().min(w);
    let ref_x0 = (menu.right() + 16).min(w);
    let ref_x1 = tray_r.x.saturating_sub(12).min(w);

    let mut pixel_overlap_rows = 0u32;
    let mut pixel_overlap_px = 0u32;

    if check_x1 > check_x0 + 16 && ref_x1 > ref_x0 + 12 {
        let check_w = check_x1 - check_x0;
        let max_scan_rows = m.taskbar_height.min(12);
        for dy in 0..max_scan_rows {
            let py = taskbar_y + dy;
            if py >= h {
                break;
            }
            // Compute average RGB of the unoccluded taskbar at row py.
            let mut rr = 0u64;
            let mut rg = 0u64;
            let mut rb = 0u64;
            let mut rc = 0u64;
            for rx in (ref_x0..ref_x1).step_by(2) {
                let c = read_rgba(rgba, w, rx, py);
                rr += c[0] as u64;
                rg += c[1] as u64;
                rb += c[2] as u64;
                rc += 1;
            }
            if rc == 0 {
                break;
            }
            let ref_r = (rr / rc) as u8;
            let ref_g = (rg / rc) as u8;
            let ref_b = (rb / rc) as u8;

            let mut row_diff_px = 0u32;
            for px in check_x0..check_x1 {
                let c = read_rgba(rgba, w, px, py);
                let diff = c[0]
                    .abs_diff(ref_r)
                    .max(c[1].abs_diff(ref_g))
                    .max(c[2].abs_diff(ref_b));
                if diff >= 24 {
                    row_diff_px += 1;
                }
            }
            if (row_diff_px as f64) / (check_w as f64) >= 0.40 {
                pixel_overlap_rows += 1;
                pixel_overlap_px += row_diff_px;
            } else {
                // Stop scanning once contiguous overlap from taskbar_y ends.
                break;
            }
        }
    }

    let overlap_rows = geom_overlap_rows.max(pixel_overlap_rows);
    let overlap_px = geom_overlap_px.max(pixel_overlap_px);
    if overlap_rows > 0 && overlap_px > 0 {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::StartMenuOverlapsTaskbar,
            severity: WeirdnessSeverity::Critical,
            region: UiRegion::StartMenu,
            rect: RectU32::new(
                menu.x.min(w),
                taskbar_y,
                menu.width.min(w.saturating_sub(menu.x)),
                overlap_rows.min(m.taskbar_height),
            ),
            penalty_pct: 15.0,
            message: format!(
                "Start Menu overlaps taskbar at y >= {} by {} row(s) ({} overlapping pixels)",
                taskbar_y, overlap_rows, overlap_px
            ),
        });
    }
}

/// Exact two-frame Start Menu taskbar overlap detector comparing an idle desktop frame
/// against a frame with the Start Menu open. Reports exact pixel overlap count at `y >= taskbar_y`.
pub fn check_start_menu_taskbar_overlap_delta(
    before: &[u8],
    after: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    menu: RectU32,
) -> Option<WeirdnessFinding> {
    let m = edition.chrome_metrics();
    let expected = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    if m.taskbar_height == 0
        || h <= m.taskbar_height
        || menu.is_empty()
        || before.len() != expected
        || after.len() != expected
    {
        return None;
    }
    let taskbar_y = h - m.taskbar_height;
    let start_r = start_button_rect(w, h, edition);
    let check_x0 = menu.x.max(start_r.right() + 2).min(w);
    let check_x1 = menu.right().min(w);
    if check_x1 <= check_x0 + 8 {
        return None;
    }
    let check_w = check_x1 - check_x0;
    let mut overlap_rows = 0u32;
    let mut overlap_px = 0u32;
    let max_scan = m.taskbar_height.min(16);

    for dy in 0..max_scan {
        let py = taskbar_y + dy;
        if py >= h {
            break;
        }
        let mut row_changed = 0u32;
        for px in check_x0..check_x1 {
            let b = read_rgba(before, w, px, py);
            let a = read_rgba(after, w, px, py);
            let diff = b[0]
                .abs_diff(a[0])
                .max(b[1].abs_diff(a[1]))
                .max(b[2].abs_diff(a[2]));
            if diff > 12 {
                row_changed += 1;
            }
        }
        if (row_changed as f64) / (check_w as f64) >= 0.25 {
            overlap_rows += 1;
            overlap_px += row_changed;
        } else {
            break;
        }
    }

    if overlap_rows > 0 && overlap_px > 0 {
        Some(WeirdnessFinding {
            kind: WeirdnessKind::StartMenuOverlapsTaskbar,
            severity: WeirdnessSeverity::Critical,
            region: UiRegion::StartMenu,
            rect: RectU32::new(check_x0, taskbar_y, check_w, overlap_rows),
            penalty_pct: 15.0,
            message: format!(
                "Start Menu draws into taskbar (y >= {}) across {} row(s) with {} overlapping pixels",
                taskbar_y, overlap_rows, overlap_px
            ),
        })
    } else {
        None
    }
}

fn check_start_menu_mfu_typography(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    menu: RectU32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    if !matches!(
        edition,
        DesktopEdition::WinXp | DesktopEdition::WinVista | DesktopEdition::Win7
    ) {
        return;
    }
    if menu.width < 220 || menu.height < 200 {
        return;
    }

    // Left white MFU column text region (skip icon strip on the left).
    let (col_x0, col_x1, col_y0, col_y1, pinned_skip_px) = match edition {
        DesktopEdition::WinXp => (
            (menu.x + 48).min(w),
            (menu.x + menu.width / 2 - 8).min(w),
            (menu.y + 68).min(h),
            menu.bottom().saturating_sub(74).min(h),
            76u32, // Top 2 pinned Internet/E-mail items legitimately have 2 lines on XP.
        ),
        DesktopEdition::WinVista | DesktopEdition::Win7 => (
            (menu.x + 48).min(w),
            (menu.x + (menu.width * 56) / 100 - 8).min(w),
            (menu.y + 12).min(h),
            menu.bottom().saturating_sub(68).min(h),
            0u32,
        ),
        _ => return,
    };

    if col_x1 <= col_x0 + 32 || col_y1 <= col_y0 + 64 {
        return;
    }

    // Confirm the MFU column has a light white background (so blank/dark synthetic boxes are ignored).
    let mut light_samples = 0u32;
    let mut total_samples = 0u32;
    let mut bg_luma_sum = 0.0f64;
    for py in (col_y0..col_y1).step_by(4) {
        for px in (col_x0..col_x1).step_by(4) {
            let lum = luma(read_rgba(rgba, w, px, py));
            total_samples += 1;
            if lum >= 220.0 {
                light_samples += 1;
                bg_luma_sum += lum;
            }
        }
    }
    if total_samples == 0 || (light_samples as f64) / (total_samples as f64) < 0.55 {
        return;
    }
    let bg_luma = bg_luma_sum / (light_samples.max(1) as f64);

    // Group contiguous scanlines with ink pixels into text bands.
    #[derive(Clone, Copy)]
    struct TextBand {
        y0: u32,
        y1: u32,
        density: f64,
        mean_run: f64,
    }
    let mut bands: Vec<TextBand> = Vec::new();
    let mut py = col_y0;
    while py < col_y1 {
        let mut line_ink = 0u32;
        for px in col_x0..col_x1 {
            if bg_luma - luma(read_rgba(rgba, w, px, py)) >= 45.0 {
                line_ink += 1;
            }
        }
        if line_ink < 3 {
            py += 1;
            continue;
        }
        let b_y0 = py;
        let mut min_x = col_x1;
        let mut max_x = col_x0;
        let mut band_ink = 0u32;
        let mut band_runs = 0u32;
        while py < col_y1 {
            let mut row_ink = 0u32;
            let mut in_run = false;
            for px in col_x0..col_x1 {
                let is_ink = bg_luma - luma(read_rgba(rgba, w, px, py)) >= 45.0;
                if is_ink {
                    row_ink += 1;
                    min_x = min_x.min(px);
                    max_x = max_x.max(px);
                    if !in_run {
                        band_runs += 1;
                        in_run = true;
                    }
                } else {
                    in_run = false;
                }
            }
            if row_ink < 3 {
                break;
            }
            band_ink += row_ink;
            py += 1;
        }
        let b_y1 = py;
        let bh = b_y1 - b_y0;
        if (5..=16).contains(&bh) && max_x > min_x + 18 && band_runs > 0 {
            let bw = max_x - min_x + 1;
            let density = (band_ink as f64) / ((bw * bh) as f64);
            let mean_run = (band_ink as f64) / (band_runs as f64);
            bands.push(TextBand {
                y0: b_y0,
                y1: b_y1,
                density,
                mean_run,
            });
        }
    }

    if bands.is_empty() {
        return;
    }

    let heavy_bands = bands
        .iter()
        .filter(|b| b.density >= 0.42 && b.mean_run >= 2.2)
        .count();
    let mean_density = bands.iter().map(|b| b.density).sum::<f64>() / (bands.len() as f64);
    let mean_run = bands.iter().map(|b| b.mean_run).sum::<f64>() / (bands.len() as f64);

    // Check for unexpected 2-line subtitle crowding in non-pinned MFU slots.
    let mfu_start_y = col_y0 + pinned_skip_px;
    let mfu_bands: Vec<&TextBand> = bands.iter().filter(|b| b.y0 >= mfu_start_y).collect();
    let mut crowded_pairs = 0usize;
    let mut bi = 0usize;
    while bi + 1 < mfu_bands.len() {
        let gap = mfu_bands[bi + 1].y0.saturating_sub(mfu_bands[bi].y1);
        let pair_span = mfu_bands[bi + 1].y1.saturating_sub(mfu_bands[bi].y0);
        if (1..=6).contains(&gap) && pair_span <= 26 {
            crowded_pairs += 1;
            bi += 2;
        } else {
            bi += 1;
        }
    }

    let over_bold = heavy_bands >= 2 || (bands.len() >= 3 && mean_density >= 0.43 && mean_run >= 2.1);
    let subtitle_crowded = crowded_pairs >= 2;

    if over_bold || subtitle_crowded {
        let mut reasons: Vec<String> = Vec::new();
        if over_bold {
            reasons.push(format!(
                "over-bold MFU ink ({}/{} heavy rows, mean density {:.2}, mean stroke {:.1}px)",
                heavy_bands,
                bands.len(),
                mean_density,
                mean_run
            ));
        }
        if subtitle_crowded {
            reasons.push(format!(
                "unexpected 2-line subtitle crowding ({} paired rows in single-line MFU list)",
                crowded_pairs
            ));
        }
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::StartMenuMfuOverBold,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::StartMenu,
            rect: RectU32::new(col_x0, col_y0, col_x1 - col_x0, col_y1 - col_y0),
            penalty_pct: 5.0,
            message: format!(
                "{} Start Menu MFU typography defect: {}",
                edition.display_name(),
                reasons.join("; ")
            ),
        });
    }
}

/// Expected cursor asset directory under `public/vibedos-boot/` for an edition.
pub const fn expected_cursor_era_dir(edition: DesktopEdition) -> &'static str {
    match edition {
        DesktopEdition::Win31 | DesktopEdition::Win95 | DesktopEdition::Win98 | DesktopEdition::WinNt4 => {
            "cursors-nt4"
        }
        DesktopEdition::WinMe | DesktopEdition::Win2k => "cursors-win2k",
        DesktopEdition::WinXp => "cursors-xp",
        DesktopEdition::WinVista | DesktopEdition::Win7 => "cursors-win7",
        DesktopEdition::Win81 => "cursors-win81",
        DesktopEdition::Win10 => "cursors-win10",
        DesktopEdition::Win11 => "cursors-win11",
    }
}

/// Verify that a rendered cursor at `(cursor_x, cursor_y)` uses a real era cursor PNG
/// (with smooth alpha shadow/antialiasing on Vista/7/8.1/10/11 Aero/Fluent) rather than
/// an unaliased 1-bit hardcoded fallback.
pub fn detect_cursor_sprite_quality(
    before_without_cursor: &[u8],
    after_with_cursor: &[u8],
    w: u32,
    h: u32,
    cursor_x: u32,
    cursor_y: u32,
    edition: DesktopEdition,
) -> Option<WeirdnessFinding> {
    let expected = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    if before_without_cursor.len() != expected
        || after_with_cursor.len() != expected
        || cursor_x >= w
        || cursor_y >= h
    {
        return None;
    }

    let x0 = cursor_x.saturating_sub(4);
    let y0 = cursor_y.saturating_sub(4);
    let x1 = (cursor_x + 32).min(w);
    let y1 = (cursor_y + 32).min(h);

    let mut changed = 0u32;
    let mut pure_bw = 0u32;
    let mut smooth_alpha_or_shadow = 0u32;

    for py in y0..y1 {
        for px in x0..x1 {
            let b = read_rgba(before_without_cursor, w, px, py);
            let a = read_rgba(after_with_cursor, w, px, py);
            let diff = b[0]
                .abs_diff(a[0])
                .max(b[1].abs_diff(a[1]))
                .max(b[2].abs_diff(a[2]));
            if diff <= 2 {
                continue;
            }
            changed += 1;
            let is_pure_white = a[0] >= 245 && a[1] >= 245 && a[2] >= 245;
            let is_pure_black = a[0] <= 15 && a[1] <= 15 && a[2] <= 15;
            if is_pure_white || is_pure_black {
                pure_bw += 1;
            } else {
                smooth_alpha_or_shadow += 1;
            }
        }
    }

    if changed < 12 {
        return None;
    }

    let expects_smooth_aero = matches!(
        edition,
        DesktopEdition::WinVista
            | DesktopEdition::Win7
            | DesktopEdition::Win81
            | DesktopEdition::Win10
            | DesktopEdition::Win11
    );

    if expects_smooth_aero {
        let smooth_ratio = (smooth_alpha_or_shadow as f64) / (changed as f64);
        if smooth_alpha_or_shadow < 6 || smooth_ratio < 0.08 {
            return Some(WeirdnessFinding {
                kind: WeirdnessKind::FallbackCursorSprite,
                severity: WeirdnessSeverity::Warning,
                region: UiRegion::DesktopWallpaper,
                rect: RectU32::new(x0, y0, x1 - x0, y1 - y0),
                penalty_pct: 4.5,
                message: format!(
                    "{} cursor at ({},{}) looks like an unaliased 1-bit fallback ({} changed px, {} pure B/W, only {} smooth alpha/shadow px); expected real public/vibedos-boot/{}/ sprite",
                    edition.display_name(),
                    cursor_x,
                    cursor_y,
                    changed,
                    pure_bw,
                    smooth_alpha_or_shadow,
                    expected_cursor_era_dir(edition)
                ),
            });
        }
    }

    None
}

fn check_explorer_sidebar_divider(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    win: RectU32,
    sidebar_w: u32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    if !matches!(
        edition,
        DesktopEdition::WinVista
            | DesktopEdition::Win7
            | DesktopEdition::Win81
            | DesktopEdition::Win10
            | DesktopEdition::Win11
    ) {
        return;
    }
    if sidebar_w < 40 || win.width < sidebar_w + 80 || win.height < 140 {
        return;
    }
    let m = edition.chrome_metrics();
    let y0 = (win.y + m.titlebar_height + 68).min(h);
    let y1 = win.bottom().saturating_sub(36).min(h);
    if y1 <= y0 + 40 {
        return;
    }

    // Search around win.x + sidebar_w (accounting for 1px..8px window frame border).
    let base_x = win.x.saturating_add(sidebar_w);
    let search_x0 = base_x.saturating_sub(2).max(win.x + 8).min(w);
    let search_x1 = (base_x + 12).min(win.right().saturating_sub(8)).min(w);
    if search_x1 <= search_x0 {
        return;
    }

    let col_h = y1 - y0;
    let mut worst_x: Option<u32> = None;
    let mut worst_luma = 255.0f64;
    let mut worst_bg_luma = 255.0f64;

    for px in search_x0..search_x1 {
        if px < 4 || px + 4 >= w {
            continue;
        }
        let mut col_luma_sum = 0.0f64;
        let mut bg_luma_sum = 0.0f64;
        let mut harsh_px = 0u32;
        for py in y0..y1 {
            let c_lum = luma(read_rgba(rgba, w, px, py));
            let l_lum = luma(read_rgba(rgba, w, px - 4, py));
            let r_lum = luma(read_rgba(rgba, w, px + 4, py));
            let adj_lum = (l_lum + r_lum) * 0.5;
            col_luma_sum += c_lum;
            bg_luma_sum += adj_lum;
            if adj_lum >= 210.0 && (adj_lum - c_lum) >= 75.0 {
                harsh_px += 1;
            }
        }
        let mean_col = col_luma_sum / (col_h as f64);
        let mean_bg = bg_luma_sum / (col_h as f64);
        let harsh_ratio = (harsh_px as f64) / (col_h as f64);
        if mean_bg >= 210.0 && mean_col < 145.0 && harsh_ratio >= 0.65 && mean_col < worst_luma {
            worst_x = Some(px);
            worst_luma = mean_col;
            worst_bg_luma = mean_bg;
        }
    }

    if let Some(div_x) = worst_x {
        findings.push(WeirdnessFinding {
            kind: WeirdnessKind::HarshExplorerSidebarDivider,
            severity: WeirdnessSeverity::Warning,
            region: UiRegion::ExplorerSidebar,
            rect: RectU32::new(div_x, y0, 1, col_h),
            penalty_pct: 4.0,
            message: format!(
                "{} Explorer sidebar vertical divider at x={} is harsh dark (luma {:.1} vs pane {:.1}); real Aero/Fluent uses subtle #D6E5F5/#E5E5E5 separator",
                edition.display_name(),
                div_x,
                worst_luma,
                worst_bg_luma
            ),
        });
    }
}

fn check_explorer_icon_text_alignment(
    rgba: &[u8],
    w: u32,
    h: u32,
    edition: DesktopEdition,
    win: RectU32,
    sidebar_w: u32,
    findings: &mut Vec<WeirdnessFinding>,
) {
    if sidebar_w < 96 || win.width < sidebar_w + 60 || win.height < 160 {
        return;
    }
    let m = edition.chrome_metrics();
    let sx0 = (win.x + 8).min(w);
    let sx1 = (win.x + sidebar_w).saturating_sub(6).min(w);
    let sy0 = (win.y + m.titlebar_height + 72).min(h);
    let sy1 = win.bottom().saturating_sub(36).min(h);
    if sx1 <= sx0 + 64 || sy1 <= sy0 + 48 {
        return;
    }

    // Sample sidebar pane background from top-right corner of the sidebar strip.
    let bg = read_rgba(rgba, w, sx1 - 2, sy0 + 2);
    let bg_lum = luma(bg);
    if bg_lum < 180.0 {
        return;
    }

    // Icon column sits in the left ~34px of the sidebar; label text sits to its right.
    let icon_x0 = sx0 + 6;
    let icon_x1 = (sx0 + 38).min(sx1);
    let text_x0 = (icon_x1 + 2).min(sx1);
    let text_x1 = sx1;
    if text_x1 <= text_x0 + 24 {
        return;
    }

    let mut measured_rows = 0u32;
    let mut offset_sum = 0.0f64;
    let mut max_offset = 0.0f64;
    let mut py = sy0;
    while py < sy1 {
        // Find a vertical row span containing non-background pixels in the icon column.
        let mut row_has_icon = false;
        for px in icon_x0..icon_x1 {
            let c = read_rgba(rgba, w, px, py);
            let diff = c[0]
                .abs_diff(bg[0])
                .max(c[1].abs_diff(bg[1]))
                .max(c[2].abs_diff(bg[2]));
            if diff >= 28 {
                row_has_icon = true;
                break;
            }
        }
        if !row_has_icon {
            py += 1;
            continue;
        }

        let r_y0 = py;
        let mut icon_y_sum = 0.0f64;
        let mut icon_cnt = 0u32;
        let mut text_y_sum = 0.0f64;
        let mut text_cnt = 0u32;
        let mut empty_streak = 0u32;

        while py < sy1 && py - r_y0 < 26 {
            let mut line_icon = 0u32;
            for px in icon_x0..icon_x1 {
                let c = read_rgba(rgba, w, px, py);
                let diff = c[0]
                    .abs_diff(bg[0])
                    .max(c[1].abs_diff(bg[1]))
                    .max(c[2].abs_diff(bg[2]));
                if diff >= 28 {
                    line_icon += 1;
                    icon_y_sum += py as f64;
                    icon_cnt += 1;
                }
            }
            for px in text_x0..text_x1 {
                let c = read_rgba(rgba, w, px, py);
                if bg_lum - luma(c) >= 40.0 {
                    text_y_sum += py as f64;
                    text_cnt += 1;
                }
            }
            if line_icon == 0 {
                empty_streak += 1;
                if empty_streak >= 2 {
                    break;
                }
            } else {
                empty_streak = 0;
            }
            py += 1;
        }

        let row_h = py - r_y0;
        if (10..=26).contains(&row_h) && icon_cnt >= 20 && text_cnt >= 12 {
            let icon_cy = icon_y_sum / (icon_cnt as f64);
            let text_cy = text_y_sum / (text_cnt as f64);
            let off = (text_cy - icon_cy).abs();
            measured_rows += 1;
            offset_sum += off;
            if off > max_offset {
                max_offset = off;
            }
        }
    }

    if measured_rows >= 2 {
        let mean_off = offset_sum / (measured_rows as f64);
        if mean_off > 3.5 || (max_offset > 4.5 && mean_off > 2.5) {
            findings.push(WeirdnessFinding {
                kind: WeirdnessKind::ExplorerIconTextMisaligned,
                severity: WeirdnessSeverity::Warning,
                region: UiRegion::ExplorerSidebar,
                rect: RectU32::new(sx0, sy0, sx1 - sx0, sy1 - sy0),
                penalty_pct: 4.0,
                message: format!(
                    "Explorer item labels are vertically misaligned relative to row icon centers across {} rows (mean {:.1}px, max {:.1}px)",
                    measured_rows, mean_off, max_offset
                ),
            });
        }
    }
}

/// Deterministic 64-bit FNV-1a hash for icon distinctness checks.
pub fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Audit a list of `(icon_role_name, hash)` pairs for forbidden icon collisions,
/// such as `Favorites`, `Libraries`, `Run`, or `Task Manager` colliding with
/// generic `folder` or `cmd` icons or with each other.
pub fn audit_icon_distinctness(icons: &[(&str, u64)]) -> Vec<WeirdnessFinding> {
    let mut findings = Vec::new();
    let mut by_hash: BTreeMap<u64, Vec<&str>> = BTreeMap::new();
    for &(name, hash) in icons {
        by_hash.entry(hash).or_default().push(name);
    }

    let watched_roles = ["favorites", "libraries", "run", "task manager", "taskmgr"];
    for (hash, names) in by_hash {
        if names.len() < 2 {
            continue;
        }
        let involves_watched = names.iter().any(|n| {
            let low = n.to_ascii_lowercase();
            watched_roles.iter().any(|w| low.contains(w))
        });
        if involves_watched {
            findings.push(WeirdnessFinding {
                kind: WeirdnessKind::DuplicateIconHash,
                severity: WeirdnessSeverity::Warning,
                region: UiRegion::ExplorerSidebar,
                rect: RectU32::default(),
                penalty_pct: 4.5,
                message: format!(
                    "distinct icon roles share identical hash 0x{:016x}: {}",
                    hash,
                    names.join(", ")
                ),
            });
        }
    }
    findings
}

/// Audit icon PNG files inside an edition's icon directory (for example
/// `public/icons/windows-real/win7/`) so distinct roles do not collide with
/// `folder.png` or `cmd.png`.
pub fn audit_icon_files_distinctness(edition_icon_dir: &Path) -> Vec<WeirdnessFinding> {
    let candidates = [
        ("folder", "folder.png"),
        ("cmd", "cmd.png"),
        ("Favorites", "favorites.png"),
        ("Libraries", "libraries.png"),
        ("Run", "run.png"),
        ("Task Manager", "taskmgr.png"),
    ];
    let mut hashed: Vec<(&str, u64)> = Vec::new();
    for (role, file) in candidates {
        let p = edition_icon_dir.join(file);
        if let Ok(bytes) = fs::read(&p) {
            if !bytes.is_empty() {
                hashed.push((role, fnv1a_64(&bytes)));
            }
        }
    }
    audit_icon_distinctness(&hashed)
}

/// Audit rendered RGBA icon patches extracted from a frame for duplicate icon hashes.
/// Uniform single-color patches are skipped so blank regions do not false-positive.
pub fn check_icon_patch_distinctness(
    named_patches: &[(&str, &[u8], u32, u32, RectU32)],
) -> Vec<WeirdnessFinding> {
    let mut hashed: Vec<(&str, u64)> = Vec::new();
    for &(role, rgba, w, h, rect) in named_patches {
        let expected = (w as usize).saturating_mul(h as usize).saturating_mul(4);
        if rgba.len() != expected || rect.is_empty() || rect.right() > w || rect.bottom() > h {
            continue;
        }
        let first = read_rgba(rgba, w, rect.x, rect.y);
        let mut varied = false;
        let mut patch_bytes = Vec::with_capacity((rect.width * rect.height * 3) as usize);
        for py in rect.y..rect.bottom() {
            for px in rect.x..rect.right() {
                let c = read_rgba(rgba, w, px, py);
                if c[0].abs_diff(first[0]) > 8
                    || c[1].abs_diff(first[1]) > 8
                    || c[2].abs_diff(first[2]) > 8
                {
                    varied = true;
                }
                // Quantize slightly by 4 to avoid 1-level dithering noise while catching exact reuse.
                patch_bytes.push(c[0] & 0xFC);
                patch_bytes.push(c[1] & 0xFC);
                patch_bytes.push(c[2] & 0xFC);
            }
        }
        if varied {
            hashed.push((role, fnv1a_64(&patch_bytes)));
        }
    }
    audit_icon_distinctness(&hashed)
}

/// Structural and region-level similarity score between a rendered frame and a real
/// booted Windows reference screenshot (for example `/tmp/real-ref-winxp.png`).
#[derive(Clone, Debug, PartialEq)]
pub struct RealRefSimilarityReport {
    pub reference_path: PathBuf,
    pub reference_width: u32,
    pub reference_height: u32,
    pub taskbar_band_pct: f64,
    pub desktop_icon_column_pct: f64,
    pub chrome_luminance_pct: f64,
    pub overall_similarity_pct: f64,
}

fn sample_region_mean_rgb_and_luma(
    rgba: &[u8],
    w: u32,
    h: u32,
    rect: RectU32,
) -> ([f64; 3], f64, f64) {
    let x0 = rect.x.min(w);
    let y0 = rect.y.min(h);
    let x1 = rect.right().min(w);
    let y1 = rect.bottom().min(h);
    if x1 <= x0 || y1 <= y0 {
        return ([0.0, 0.0, 0.0], 0.0, 0.0);
    }
    let step_x = ((x1 - x0) / 32).max(1);
    let step_y = ((y1 - y0) / 32).max(1);
    let mut r_sum = 0.0f64;
    let mut g_sum = 0.0f64;
    let mut b_sum = 0.0f64;
    let mut l_sum = 0.0f64;
    let mut l_sq_sum = 0.0f64;
    let mut n = 0.0f64;
    let mut py = y0;
    while py < y1 {
        let mut px = x0;
        while px < x1 {
            let c = read_rgba(rgba, w, px, py);
            let lum = luma(c);
            r_sum += c[0] as f64;
            g_sum += c[1] as f64;
            b_sum += c[2] as f64;
            l_sum += lum;
            l_sq_sum += lum * lum;
            n += 1.0;
            px = px.saturating_add(step_x);
        }
        py = py.saturating_add(step_y);
    }
    if n == 0.0 {
        return ([0.0, 0.0, 0.0], 0.0, 0.0);
    }
    let mean_l = l_sum / n;
    let var = (l_sq_sum / n - mean_l * mean_l).max(0.0);
    ([r_sum / n, g_sum / n, b_sum / n], mean_l, var.sqrt())
}

/// Compute structural and region-level similarity between a candidate RGBA frame and a
/// real booted Windows reference screenshot across taskbar band, desktop icon column,
/// and chrome luminance. Supports differing resolutions via proportional region mapping.
pub fn compute_real_ref_similarity(
    candidate: &[u8],
    cw: u32,
    ch: u32,
    reference: &[u8],
    rw: u32,
    rh: u32,
    edition: DesktopEdition,
    reference_path: PathBuf,
) -> RealRefSimilarityReport {
    let c_exp = (cw as usize).saturating_mul(ch as usize).saturating_mul(4);
    let r_exp = (rw as usize).saturating_mul(rh as usize).saturating_mul(4);
    if cw == 0 || ch == 0 || rw == 0 || rh == 0 || candidate.len() != c_exp || reference.len() != r_exp {
        return RealRefSimilarityReport {
            reference_path,
            reference_width: rw,
            reference_height: rh,
            taskbar_band_pct: 0.0,
            desktop_icon_column_pct: 0.0,
            chrome_luminance_pct: 0.0,
            overall_similarity_pct: 0.0,
        };
    }

    let m = edition.chrome_metrics();
    let c_tb_h = m.taskbar_height.min(ch);
    let r_tb_h = if m.taskbar_height > 0 {
        ((m.taskbar_height as u64 * rh as u64) / (ch as u64).max(1))
            .max(20)
            .min(rh as u64) as u32
    } else {
        0
    };

    // 1. Taskbar band similarity across 32 horizontal buckets.
    let taskbar_band_pct = if c_tb_h > 0 && r_tb_h > 0 {
        let buckets = 32u32;
        let mut sim_sum = 0.0f64;
        for bi in 0..buckets {
            let cx0 = (bi * cw) / buckets;
            let cx1 = (((bi + 1) * cw) / buckets).max(cx0 + 1).min(cw);
            let rx0 = (bi * rw) / buckets;
            let rx1 = (((bi + 1) * rw) / buckets).max(rx0 + 1).min(rw);
            let (c_rgb, _, _) = sample_region_mean_rgb_and_luma(
                candidate,
                cw,
                ch,
                RectU32::new(cx0, ch - c_tb_h, cx1 - cx0, c_tb_h),
            );
            let (r_rgb, _, _) = sample_region_mean_rgb_and_luma(
                reference,
                rw,
                rh,
                RectU32::new(rx0, rh - r_tb_h, rx1 - rx0, r_tb_h),
            );
            let mae = ((c_rgb[0] - r_rgb[0]).abs()
                + (c_rgb[1] - r_rgb[1]).abs()
                + (c_rgb[2] - r_rgb[2]).abs())
                / 3.0;
            sim_sum += (1.0 - mae / 255.0).clamp(0.0, 1.0) * 100.0;
        }
        sim_sum / (buckets as f64)
    } else {
        100.0
    };

    // 2. Desktop icon column similarity (left ~17% of screen width, above taskbar) in 4x8 blocks.
    let c_work_h = ch.saturating_sub(c_tb_h).max(1);
    let r_work_h = rh.saturating_sub(r_tb_h).max(1);
    let c_col_w = ((cw as f64) * 0.17).round().max(32.0) as u32;
    let r_col_w = ((rw as f64) * 0.17).round().max(32.0) as u32;
    let mut icon_sim_sum = 0.0f64;
    let mut icon_blocks = 0u32;
    for by in 0..8u32 {
        for bx in 0..4u32 {
            let cx0 = (bx * c_col_w) / 4;
            let cx1 = (((bx + 1) * c_col_w) / 4).max(cx0 + 1).min(cw);
            let cy0 = (by * c_work_h) / 8;
            let cy1 = (((by + 1) * c_work_h) / 8).max(cy0 + 1).min(c_work_h);

            let rx0 = (bx * r_col_w) / 4;
            let rx1 = (((bx + 1) * r_col_w) / 4).max(rx0 + 1).min(rw);
            let ry0 = (by * r_work_h) / 8;
            let ry1 = (((by + 1) * r_work_h) / 8).max(ry0 + 1).min(r_work_h);

            let (_, cl, cstd) = sample_region_mean_rgb_and_luma(
                candidate,
                cw,
                ch,
                RectU32::new(cx0, cy0, cx1 - cx0, cy1 - cy0),
            );
            let (_, rl, rstd) = sample_region_mean_rgb_and_luma(
                reference,
                rw,
                rh,
                RectU32::new(rx0, ry0, rx1 - rx0, ry1 - ry0),
            );
            let l_sim = (1.0 - (cl - rl).abs() / 255.0).clamp(0.0, 1.0);
            let s_sim = (1.0 - (cstd - rstd).abs() / 128.0).clamp(0.0, 1.0);
            icon_sim_sum += (0.65 * l_sim + 0.35 * s_sim) * 100.0;
            icon_blocks += 1;
        }
    }
    let desktop_icon_column_pct = if icon_blocks > 0 {
        icon_sim_sum / (icon_blocks as f64)
    } else {
        0.0
    };

    // 3. Chrome luminance similarity (taskbar band + Start button + desktop wallpaper).
    let (_, c_wall_l, _) = sample_region_mean_rgb_and_luma(
        candidate,
        cw,
        ch,
        RectU32::new(cw / 3, ch / 4, cw / 3, c_work_h / 2),
    );
    let (_, r_wall_l, _) = sample_region_mean_rgb_and_luma(
        reference,
        rw,
        rh,
        RectU32::new(rw / 3, rh / 4, rw / 3, r_work_h / 2),
    );
    let wall_l_sim = (1.0 - (c_wall_l - r_wall_l).abs() / 255.0).clamp(0.0, 1.0) * 100.0;

    let chrome_luminance_pct = if c_tb_h > 0 && r_tb_h > 0 {
        let (_, c_tb_l, c_tb_std) = sample_region_mean_rgb_and_luma(
            candidate,
            cw,
            ch,
            RectU32::new(0, ch - c_tb_h, cw, c_tb_h),
        );
        let (_, r_tb_l, r_tb_std) = sample_region_mean_rgb_and_luma(
            reference,
            rw,
            rh,
            RectU32::new(0, rh - r_tb_h, rw, r_tb_h),
        );
        let tb_l_sim = (1.0 - (c_tb_l - r_tb_l).abs() / 255.0).clamp(0.0, 1.0) * 100.0;
        let tb_s_sim = (1.0 - (c_tb_std - r_tb_std).abs() / 128.0).clamp(0.0, 1.0) * 100.0;
        0.45 * tb_l_sim + 0.25 * tb_s_sim + 0.30 * wall_l_sim
    } else {
        wall_l_sim
    };

    let overall_similarity_pct =
        (0.45 * taskbar_band_pct + 0.30 * desktop_icon_column_pct + 0.25 * chrome_luminance_pct)
            .clamp(0.0, 100.0);

    RealRefSimilarityReport {
        reference_path,
        reference_width: rw,
        reference_height: rh,
        taskbar_band_pct,
        desktop_icon_column_pct,
        chrome_luminance_pct,
        overall_similarity_pct,
    }
}

/// Functional category for interactive verification checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InteractionCategory {
    HoverFeedback,
    CaptionButtonSemantics,
    ExplorerSelection,
    StartMenuFlow,
    TaskManagerControl,
    CmdConsoleBehavior,
    KeyboardShortcuts,
    ContextMenus,
}

impl InteractionCategory {
    pub const fn name(self) -> &'static str {
        match self {
            Self::HoverFeedback => "Hover Feedback",
            Self::CaptionButtonSemantics => "Caption Button Semantics",
            Self::ExplorerSelection => "Explorer Selection",
            Self::StartMenuFlow => "Start Menu Flow",
            Self::TaskManagerControl => "Task Manager Control",
            Self::CmdConsoleBehavior => "CMD Console Behavior",
            Self::KeyboardShortcuts => "Keyboard Shortcuts",
            Self::ContextMenus => "Context Menus",
        }
    }
}

/// Every required interactive probe in the desktop parity test suite.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InteractionCheckId {
    HoverStartButton,
    HoverCaptionClose,
    HoverCaptionMaximize,
    HoverCaptionMinimize,
    HoverDesktopIcon,
    HoverTaskbarItem,
    CaptionPressDragOffCancels,
    CaptionPressReleaseCloses,
    CaptionPressReleaseMaximizes,
    CaptionPressReleaseMinimizes,
    ExplorerSingleClickSelectsOnly,
    ExplorerDoubleClickOpens,
    StartMenuOpens,
    StartMenuAllProgramsExpands,
    StartMenuSearchFilters,
    StartMenuPowerMenuWorks,
    TaskManagerEndProcessClosesTarget,
    CmdColor0AChangesPalette,
    CmdDirAdvancesLines,
    CmdStartNotepadSpawnsWindow,
    ShortcutCtrlA,
    ShortcutCtrlC,
    ShortcutCtrlV,
    ShortcutAltF4,
    ShortcutWinKey,
    ShortcutWinR,
    ShortcutF5,
    ShortcutArrowKeys,
    ContextMenuOpens,
    ContextMenuDismisses,
}

/// Complete checklist of all 30 interaction checks exercised per edition.
pub const ALL_INTERACTION_CHECKS: [InteractionCheckId; 30] = [
    InteractionCheckId::HoverStartButton,
    InteractionCheckId::HoverCaptionClose,
    InteractionCheckId::HoverCaptionMaximize,
    InteractionCheckId::HoverCaptionMinimize,
    InteractionCheckId::HoverDesktopIcon,
    InteractionCheckId::HoverTaskbarItem,
    InteractionCheckId::CaptionPressDragOffCancels,
    InteractionCheckId::CaptionPressReleaseCloses,
    InteractionCheckId::CaptionPressReleaseMaximizes,
    InteractionCheckId::CaptionPressReleaseMinimizes,
    InteractionCheckId::ExplorerSingleClickSelectsOnly,
    InteractionCheckId::ExplorerDoubleClickOpens,
    InteractionCheckId::StartMenuOpens,
    InteractionCheckId::StartMenuAllProgramsExpands,
    InteractionCheckId::StartMenuSearchFilters,
    InteractionCheckId::StartMenuPowerMenuWorks,
    InteractionCheckId::TaskManagerEndProcessClosesTarget,
    InteractionCheckId::CmdColor0AChangesPalette,
    InteractionCheckId::CmdDirAdvancesLines,
    InteractionCheckId::CmdStartNotepadSpawnsWindow,
    InteractionCheckId::ShortcutCtrlA,
    InteractionCheckId::ShortcutCtrlC,
    InteractionCheckId::ShortcutCtrlV,
    InteractionCheckId::ShortcutAltF4,
    InteractionCheckId::ShortcutWinKey,
    InteractionCheckId::ShortcutWinR,
    InteractionCheckId::ShortcutF5,
    InteractionCheckId::ShortcutArrowKeys,
    InteractionCheckId::ContextMenuOpens,
    InteractionCheckId::ContextMenuDismisses,
];

impl InteractionCheckId {
    pub const fn category(self) -> InteractionCategory {
        match self {
            Self::HoverStartButton
            | Self::HoverCaptionClose
            | Self::HoverCaptionMaximize
            | Self::HoverCaptionMinimize
            | Self::HoverDesktopIcon
            | Self::HoverTaskbarItem => InteractionCategory::HoverFeedback,
            Self::CaptionPressDragOffCancels
            | Self::CaptionPressReleaseCloses
            | Self::CaptionPressReleaseMaximizes
            | Self::CaptionPressReleaseMinimizes => InteractionCategory::CaptionButtonSemantics,
            Self::ExplorerSingleClickSelectsOnly | Self::ExplorerDoubleClickOpens => {
                InteractionCategory::ExplorerSelection
            }
            Self::StartMenuOpens
            | Self::StartMenuAllProgramsExpands
            | Self::StartMenuSearchFilters
            | Self::StartMenuPowerMenuWorks => InteractionCategory::StartMenuFlow,
            Self::TaskManagerEndProcessClosesTarget => InteractionCategory::TaskManagerControl,
            Self::CmdColor0AChangesPalette
            | Self::CmdDirAdvancesLines
            | Self::CmdStartNotepadSpawnsWindow => InteractionCategory::CmdConsoleBehavior,
            Self::ShortcutCtrlA
            | Self::ShortcutCtrlC
            | Self::ShortcutCtrlV
            | Self::ShortcutAltF4
            | Self::ShortcutWinKey
            | Self::ShortcutWinR
            | Self::ShortcutF5
            | Self::ShortcutArrowKeys => InteractionCategory::KeyboardShortcuts,
            Self::ContextMenuOpens | Self::ContextMenuDismisses => {
                InteractionCategory::ContextMenus
            }
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::HoverStartButton => "Hover Start button changes pixels",
            Self::HoverCaptionClose => "Hover Close caption button changes pixels",
            Self::HoverCaptionMaximize => "Hover Maximize caption button changes pixels",
            Self::HoverCaptionMinimize => "Hover Minimize caption button changes pixels",
            Self::HoverDesktopIcon => "Hover desktop icon changes pixels",
            Self::HoverTaskbarItem => "Hover taskbar item changes pixels",
            Self::CaptionPressDragOffCancels => {
                "Caption button press-hold-drag-off cancels without closing"
            }
            Self::CaptionPressReleaseCloses => "Close caption press-release inside closes window",
            Self::CaptionPressReleaseMaximizes => {
                "Maximize caption press-release inside maximizes window"
            }
            Self::CaptionPressReleaseMinimizes => {
                "Minimize caption press-release inside minimizes window"
            }
            Self::ExplorerSingleClickSelectsOnly => "Explorer single-click selects without opening",
            Self::ExplorerDoubleClickOpens => "Explorer double-click opens target item",
            Self::StartMenuOpens => "Start Menu opens on click",
            Self::StartMenuAllProgramsExpands => "Start Menu All Programs expands submenu",
            Self::StartMenuSearchFilters => "Start Menu Search filters results",
            Self::StartMenuPowerMenuWorks => "Start Menu Power menu opens and offers actions",
            Self::TaskManagerEndProcessClosesTarget => {
                "Task Manager End Process closes live target window"
            }
            Self::CmdColor0AChangesPalette => "CMD COLOR 0A switches console to green-on-black",
            Self::CmdDirAdvancesLines => "CMD DIR advances output lines cleanly",
            Self::CmdStartNotepadSpawnsWindow => "CMD START notepad spawns a live Notepad window",
            Self::ShortcutCtrlA => "Shortcut Ctrl+A selects all",
            Self::ShortcutCtrlC => "Shortcut Ctrl+C copies selection",
            Self::ShortcutCtrlV => "Shortcut Ctrl+V pastes clipboard",
            Self::ShortcutAltF4 => "Shortcut Alt+F4 closes active window",
            Self::ShortcutWinKey => "Shortcut Win toggles Start Menu",
            Self::ShortcutWinR => "Shortcut Win+R opens Run dialog",
            Self::ShortcutF5 => "Shortcut F5 refreshes desktop/Explorer",
            Self::ShortcutArrowKeys => "Arrow keys move focus/selection",
            Self::ContextMenuOpens => "Right-click opens context menu",
            Self::ContextMenuDismisses => "Context menu dismisses cleanly on outside click/Esc",
        }
    }
}

/// Outcome of one interactive UI or shortcut verification check.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InteractionCheckResult {
    pub id: InteractionCheckId,
    pub category: InteractionCategory,
    pub passed: bool,
    pub changed_pixels: u64,
    pub detail: String,
}

/// Aggregated interaction audit report for a single Windows edition.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InteractionAuditReport {
    pub edition: DesktopEdition,
    pub checks: Vec<InteractionCheckResult>,
}

impl InteractionAuditReport {
    pub fn new(edition: DesktopEdition) -> Self {
        Self {
            edition,
            checks: Vec::new(),
        }
    }

    pub fn record(&mut self, result: InteractionCheckResult) {
        self.checks.push(result);
    }

    /// Verify a hover interaction by checking that `changed_pixels > 0` inside `region_rect`.
    pub fn record_hover_check(
        &mut self,
        id: InteractionCheckId,
        before: &[u8],
        after: &[u8],
        w: u32,
        h: u32,
        region_rect: Option<RectU32>,
    ) {
        let changed = count_changed_pixels(before, after, w, h, region_rect, 2);
        let passed = changed > 0;
        let detail = if passed {
            format!("{} pixels updated on hover", changed)
        } else {
            "0 pixels changed on hover (missing hover feedback)".to_string()
        };
        self.record(InteractionCheckResult {
            id,
            category: id.category(),
            passed,
            changed_pixels: changed,
            detail,
        });
    }

    /// Verify a boolean state transition with an optional visual pixel delta.
    pub fn record_state_check(
        &mut self,
        id: InteractionCheckId,
        passed: bool,
        changed_pixels: u64,
        detail: impl Into<String>,
    ) {
        self.record(InteractionCheckResult {
            id,
            category: id.category(),
            passed,
            changed_pixels,
            detail: detail.into(),
        });
    }

    /// Build a baseline report where every check in `ALL_INTERACTION_CHECKS` passed.
    pub fn all_passed(edition: DesktopEdition) -> Self {
        let mut report = Self::new(edition);
        for id in ALL_INTERACTION_CHECKS {
            report.record_state_check(id, true, 128, "verified");
        }
        report
    }

    pub fn passed_count(&self) -> usize {
        self.checks.iter().filter(|c| c.passed).count()
    }

    pub fn total_count(&self) -> usize {
        self.checks.len()
    }

    pub fn pass_rate_pct(&self) -> f64 {
        if self.checks.is_empty() {
            return 0.0;
        }
        (self.passed_count() as f64) * 100.0 / (self.checks.len() as f64)
    }

    pub fn category_score_pct(&self, cat: InteractionCategory) -> f64 {
        let mut total = 0usize;
        let mut passed = 0usize;
        for c in &self.checks {
            if c.category == cat {
                total += 1;
                if c.passed {
                    passed += 1;
                }
            }
        }
        if total == 0 {
            100.0
        } else {
            (passed as f64) * 100.0 / (total as f64)
        }
    }

    pub fn failed_checks(&self) -> Vec<&InteractionCheckResult> {
        self.checks.iter().filter(|c| !c.passed).collect()
    }
}

/// Five scorecard categories reported per Windows edition.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ParityCategoryScores {
    pub theme_and_chrome: f64,
    pub start_menu_and_taskbar: f64,
    pub explorer_and_icons: f64,
    pub inbox_apps: f64,
    pub interaction_and_shortcuts: f64,
}

impl ParityCategoryScores {
    pub fn weighted_overall(self) -> f64 {
        (self.theme_and_chrome * 0.25
            + self.start_menu_and_taskbar * 0.25
            + self.explorer_and_icons * 0.15
            + self.inbox_apps * 0.15
            + self.interaction_and_shortcuts * 0.20)
            .clamp(0.0, 100.0)
    }
}

/// Win32 graphics/UI layer recorded in the Mona Lisa golden draw-call corpus.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DrawLayer {
    Gdi32,
    User32,
    UxTheme,
    DwmApi,
    ComCtl32,
}

/// Ordered list of all 5 Win32 UI draw-call layers.
pub const ALL_DRAW_LAYERS: [DrawLayer; 5] = [
    DrawLayer::Gdi32,
    DrawLayer::User32,
    DrawLayer::UxTheme,
    DrawLayer::DwmApi,
    DrawLayer::ComCtl32,
];

impl DrawLayer {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Gdi32 => "Gdi32",
            Self::User32 => "User32",
            Self::UxTheme => "UxTheme",
            Self::DwmApi => "DwmApi",
            Self::ComCtl32 => "ComCtl32",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "Gdi32" => Some(Self::Gdi32),
            "User32" => Some(Self::User32),
            "UxTheme" => Some(Self::UxTheme),
            "DwmApi" | "uDwm" => Some(Self::DwmApi),
            "ComCtl32" => Some(Self::ComCtl32),
            _ => None,
        }
    }
}

/// Per-layer call counts matching `tooling/golden-draws/<edition>.json`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LayerCounts {
    pub gdi32: usize,
    pub user32: usize,
    pub uxtheme: usize,
    pub dwm_api: usize,
    pub comctl32: usize,
}

impl LayerCounts {
    pub fn total(self) -> usize {
        self.gdi32 + self.user32 + self.uxtheme + self.dwm_api + self.comctl32
    }

    pub fn get(self, layer: DrawLayer) -> usize {
        match layer {
            DrawLayer::Gdi32 => self.gdi32,
            DrawLayer::User32 => self.user32,
            DrawLayer::UxTheme => self.uxtheme,
            DrawLayer::DwmApi => self.dwm_api,
            DrawLayer::ComCtl32 => self.comctl32,
        }
    }

    pub fn increment(&mut self, layer: DrawLayer) {
        match layer {
            DrawLayer::Gdi32 => self.gdi32 += 1,
            DrawLayer::User32 => self.user32 += 1,
            DrawLayer::UxTheme => self.uxtheme += 1,
            DrawLayer::DwmApi => self.dwm_api += 1,
            DrawLayer::ComCtl32 => self.comctl32 += 1,
        }
    }
}

/// Edition theme/metrics header stored inside each golden draw-call bundle.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GoldenEditionMetrics {
    pub taskbar_height: i32,
    pub border_thickness: i32,
    pub caption_height: i32,
    pub uses_uxtheme: bool,
    pub uses_dwm: bool,
    pub uses_aero_glass: bool,
    pub uses_mica: bool,
}

/// A single captured Win32 draw call from `tooling/golden-draws/<edition>.json`
/// or a live `UiStateExerciser` trace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GoldenDrawCall {
    pub seq: u32,
    pub layer: DrawLayer,
    pub api: String,
    pub theme_class: Option<String>,
    pub part_id: Option<i32>,
    pub state_id: Option<i32>,
    pub rect: Option<[i32; 4]>,
    pub text: Option<String>,
    pub color: Option<String>,
    pub icon_id: Option<String>,
}

/// A single UI state trace (one of the 22 golden states per edition).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GoldenStateTrace {
    pub edition: String,
    pub state: String,
    pub viewport: [u32; 2],
    pub call_count: usize,
    pub layers: LayerCounts,
    pub calls: Vec<GoldenDrawCall>,
}

/// Complete golden draw-call bundle for one Windows edition (`vibeos.golden_draw_bundle.v1`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GoldenEditionBundle {
    pub schema: String,
    pub edition: String,
    pub display_name: String,
    pub viewport: [u32; 2],
    pub state_count: usize,
    pub total_calls: usize,
    pub metrics: GoldenEditionMetrics,
    pub layer_counts: LayerCounts,
    pub states: Vec<GoldenStateTrace>,
}

/// Category of structural divergence between a candidate draw call and a golden draw call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DrawCallMismatchKind {
    LayerMismatch,
    ApiMismatch,
    ThemeClassMismatch,
    PartStateMismatch,
    RectMismatch,
    TextMismatch,
    ColorMismatch,
    IconMismatch,
    MissingCall,
    ExtraCall,
    ClassicFallbackNoUxTheme,
    MissingDwmComposition,
}

impl DrawCallMismatchKind {
    pub const fn code(self) -> &'static str {
        match self {
            Self::LayerMismatch => "layer-mismatch",
            Self::ApiMismatch => "api-mismatch",
            Self::ThemeClassMismatch => "theme-class-mismatch",
            Self::PartStateMismatch => "part-state-mismatch",
            Self::RectMismatch => "rect-mismatch",
            Self::TextMismatch => "text-mismatch",
            Self::ColorMismatch => "color-mismatch",
            Self::IconMismatch => "icon-mismatch",
            Self::MissingCall => "missing-call",
            Self::ExtraCall => "extra-call",
            Self::ClassicFallbackNoUxTheme => "classic-fallback-no-uxtheme",
            Self::MissingDwmComposition => "missing-dwm-composition",
        }
    }
}

/// Specific draw-call mismatch found while diffing against a golden trace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DrawCallMismatch {
    pub state: String,
    pub seq: usize,
    pub layer: DrawLayer,
    pub api: String,
    pub kind: DrawCallMismatchKind,
    pub detail: String,
}

/// Per-state draw-call parity report (`0.0..=100.0%`).
#[derive(Clone, Debug, PartialEq)]
pub struct StateDrawDiffReport {
    pub state: String,
    pub golden_calls: usize,
    pub candidate_calls: usize,
    pub exact_matches: usize,
    pub parity_pct: f64,
    pub mismatches: Vec<DrawCallMismatch>,
}

/// Full edition draw-call parity report across all 22 UI states and all 5 Win32 layers.
#[derive(Clone, Debug, PartialEq)]
pub struct EditionDrawCallParityReport {
    pub edition: DesktopEdition,
    pub overall_draw_parity_pct: f64,
    pub total_golden_calls: usize,
    pub total_candidate_calls: usize,
    pub total_exact_matches: usize,
    pub layer_parity_pct: BTreeMap<DrawLayer, f64>,
    pub state_reports: Vec<StateDrawDiffReport>,
    pub theme_violations: Vec<String>,
}

/// Locate the repository's `tooling/golden-draws` directory.
pub fn default_golden_draws_dir() -> PathBuf {
    let candidates = [
        PathBuf::from("tooling/golden-draws"),
        PathBuf::from("../tooling/golden-draws"),
        PathBuf::from("../../tooling/golden-draws"),
        PathBuf::from("../../../tooling/golden-draws"),
        PathBuf::from("/home/dev/src/vibeos/tooling/golden-draws"),
    ];
    for p in candidates {
        if p.join("manifest.json").is_file() {
            return p;
        }
    }
    PathBuf::from("tooling/golden-draws")
}

/// Load a single edition's golden draw-call bundle from `<golden_dir>/<edition>.json`.
pub fn load_golden_edition_bundle(
    golden_dir: &Path,
    edition: DesktopEdition,
) -> Result<GoldenEditionBundle, String> {
    let path = golden_dir.join(format!("{}.json", edition.slug()));
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
    parse_golden_edition_bundle_json(&text)
}

/// Load all 12 editions' golden draw-call bundles from `golden_dir`.
pub fn load_all_golden_bundles(golden_dir: &Path) -> Result<Vec<GoldenEditionBundle>, String> {
    let mut bundles = Vec::with_capacity(ALL_EDITIONS.len());
    for edition in ALL_EDITIONS {
        bundles.push(load_golden_edition_bundle(golden_dir, edition)?);
    }
    Ok(bundles)
}

/// Verify graphical-theme draw-call invariants for an edition's captured bundle.
pub fn audit_golden_theme_invariants(
    bundle: &GoldenEditionBundle,
    edition: DesktopEdition,
) -> Vec<String> {
    let mut violations = Vec::new();
    let mut recomputed = LayerCounts::default();
    let mut has_start_theme = false;
    let mut has_taskbar_theme = false;
    let mut has_taskband_theme = false;
    let mut has_start_panel_theme = false;

    for st in &bundle.states {
        for c in &st.calls {
            recomputed.increment(c.layer);
            if c.layer == DrawLayer::UxTheme {
                if let Some(cls) = c.theme_class.as_deref() {
                    if cls == "Start" {
                        has_start_theme = true;
                    } else if cls == "TaskBar" {
                        has_taskbar_theme = true;
                    } else if cls == "TaskBand" {
                        has_taskband_theme = true;
                    } else if cls == "StartPanel" {
                        has_start_panel_theme = true;
                    }
                }
            }
        }
    }

    if edition.requires_graphical_theme() {
        if !bundle.metrics.uses_uxtheme || recomputed.uxtheme == 0 {
            violations.push(format!(
                "{} must use UxTheme graphical theme (expected {}, got uses_uxtheme={} and {} UxTheme calls)",
                edition.display_name(),
                edition.default_theme().name(),
                bundle.metrics.uses_uxtheme,
                recomputed.uxtheme
            ));
        }
        let taskbar_ok = if edition == DesktopEdition::WinXp {
            has_taskbar_theme && has_start_panel_theme
        } else {
            has_taskbar_theme || has_taskband_theme
        };
        if !has_start_theme || !taskbar_ok {
            violations.push(format!(
                "{} missing UxTheme Start/TaskBar draw calls (Start={}, TaskBar={}, TaskBand={}, StartPanel={})",
                edition.display_name(),
                has_start_theme,
                has_taskbar_theme,
                has_taskband_theme,
                has_start_panel_theme
            ));
        }
    }

    if matches!(edition, DesktopEdition::WinVista | DesktopEdition::Win7) {
        if !bundle.metrics.uses_dwm || !bundle.metrics.uses_aero_glass || recomputed.dwm_api == 0 {
            violations.push(format!(
                "{} must use Aero Glass + DWM composition (uses_dwm={}, uses_aero_glass={}, DwmApi calls={})",
                edition.display_name(),
                bundle.metrics.uses_dwm,
                bundle.metrics.uses_aero_glass,
                recomputed.dwm_api
            ));
        }
    }

    if matches!(
        edition,
        DesktopEdition::Win81 | DesktopEdition::Win10 | DesktopEdition::Win11
    ) && recomputed.dwm_api == 0
    {
        violations.push(format!(
            "{} must emit DwmApi composition calls (got 0)",
            edition.display_name()
        ));
    }

    if edition == DesktopEdition::Win11 && !bundle.metrics.uses_mica {
        violations.push("Windows 11 bundle must enable Mica (uses_mica=true)".to_string());
    }

    violations
}

/// Compare a candidate UI state draw trace against the golden reference trace.
pub fn diff_draw_traces(
    golden: &GoldenStateTrace,
    candidate: &GoldenStateTrace,
) -> StateDrawDiffReport {
    let mut mismatches = Vec::new();
    let max_len = golden.calls.len().max(candidate.calls.len());
    let min_len = golden.calls.len().min(candidate.calls.len());
    let mut exact_matches = 0usize;
    let mut credit = 0.0f64;

    for i in 0..min_len {
        let g = &golden.calls[i];
        let c = &candidate.calls[i];

        if g.layer != c.layer {
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::LayerMismatch,
                detail: format!(
                    "expected layer {}::{}, got {}::{}",
                    g.layer.as_str(),
                    g.api,
                    c.layer.as_str(),
                    c.api
                ),
            });
            continue;
        }

        if g.api != c.api {
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::ApiMismatch,
                detail: format!("expected API {}, got {}", g.api, c.api),
            });
            credit += 0.25;
            continue;
        }

        let mut call_exact = true;
        let mut call_credit = 1.0f64;

        if g.theme_class != c.theme_class {
            call_exact = false;
            call_credit -= 0.35;
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::ThemeClassMismatch,
                detail: format!(
                    "theme class expected {:?}, got {:?}",
                    g.theme_class, c.theme_class
                ),
            });
        }

        if g.part_id != c.part_id || g.state_id != c.state_id {
            call_exact = false;
            call_credit -= 0.35;
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::PartStateMismatch,
                detail: format!(
                    "part/state expected ({:?},{:?}), got ({:?},{:?})",
                    g.part_id, g.state_id, c.part_id, c.state_id
                ),
            });
        }

        if let (Some(gr), Some(cr)) = (g.rect, c.rect) {
            let max_delta = (gr[0] - cr[0])
                .abs()
                .max((gr[1] - cr[1]).abs())
                .max((gr[2] - cr[2]).abs())
                .max((gr[3] - cr[3]).abs());
            if max_delta > 0 {
                call_exact = false;
                call_credit -= if max_delta <= 2 { 0.15 } else { 0.35 };
                mismatches.push(DrawCallMismatch {
                    state: golden.state.clone(),
                    seq: i,
                    layer: g.layer,
                    api: g.api.clone(),
                    kind: DrawCallMismatchKind::RectMismatch,
                    detail: format!(
                        "rect expected {:?}, got {:?} (max delta {}px)",
                        gr, cr, max_delta
                    ),
                });
            }
        } else if g.rect != c.rect {
            call_exact = false;
            call_credit -= 0.30;
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::RectMismatch,
                detail: format!("rect expected {:?}, got {:?}", g.rect, c.rect),
            });
        }

        if g.text != c.text {
            call_exact = false;
            call_credit -= 0.25;
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::TextMismatch,
                detail: format!("text expected {:?}, got {:?}", g.text, c.text),
            });
        }

        if g.color != c.color {
            call_exact = false;
            call_credit -= 0.20;
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::ColorMismatch,
                detail: format!("color expected {:?}, got {:?}", g.color, c.color),
            });
        }

        if g.icon_id != c.icon_id {
            call_exact = false;
            call_credit -= 0.25;
            mismatches.push(DrawCallMismatch {
                state: golden.state.clone(),
                seq: i,
                layer: g.layer,
                api: g.api.clone(),
                kind: DrawCallMismatchKind::IconMismatch,
                detail: format!("icon_id expected {:?}, got {:?}", g.icon_id, c.icon_id),
            });
        }

        if call_exact {
            exact_matches += 1;
        }
        credit += call_credit.clamp(0.0, 1.0);
    }

    for i in min_len..golden.calls.len() {
        let g = &golden.calls[i];
        mismatches.push(DrawCallMismatch {
            state: golden.state.clone(),
            seq: i,
            layer: g.layer,
            api: g.api.clone(),
            kind: DrawCallMismatchKind::MissingCall,
            detail: format!("missing golden call {}::{}", g.layer.as_str(), g.api),
        });
    }
    for i in min_len..candidate.calls.len() {
        let c = &candidate.calls[i];
        mismatches.push(DrawCallMismatch {
            state: golden.state.clone(),
            seq: i,
            layer: c.layer,
            api: c.api.clone(),
            kind: DrawCallMismatchKind::ExtraCall,
            detail: format!("unexpected extra call {}::{}", c.layer.as_str(), c.api),
        });
    }

    let parity_pct = if max_len == 0 {
        100.0
    } else {
        (credit * 100.0 / (max_len as f64)).clamp(0.0, 100.0)
    };

    StateDrawDiffReport {
        state: golden.state.clone(),
        golden_calls: golden.calls.len(),
        candidate_calls: candidate.calls.len(),
        exact_matches,
        parity_pct,
        mismatches,
    }
}

/// Compare an entire edition's candidate draw-call bundle against its golden corpus bundle.
pub fn diff_edition_draw_bundles(
    edition: DesktopEdition,
    golden: &GoldenEditionBundle,
    candidate: &GoldenEditionBundle,
) -> EditionDrawCallParityReport {
    let mut cand_by_state: BTreeMap<&str, &GoldenStateTrace> = BTreeMap::new();
    for st in &candidate.states {
        cand_by_state.insert(st.state.as_str(), st);
    }

    let mut state_reports = Vec::with_capacity(golden.states.len());
    let mut total_golden_calls = 0usize;
    let mut total_candidate_calls = 0usize;
    let mut total_exact_matches = 0usize;
    let mut weighted_score_sum = 0.0f64;

    // Per-layer accumulators: (total_golden_or_max, matched_calls)
    let mut layer_acc: BTreeMap<DrawLayer, (usize, usize)> = BTreeMap::new();
    for layer in ALL_DRAW_LAYERS {
        layer_acc.insert(layer, (0, 0));
    }

    for g_state in &golden.states {
        let empty_state = GoldenStateTrace {
            edition: candidate.edition.clone(),
            state: g_state.state.clone(),
            viewport: candidate.viewport,
            call_count: 0,
            layers: LayerCounts::default(),
            calls: Vec::new(),
        };
        let c_state = cand_by_state
            .get(g_state.state.as_str())
            .copied()
            .unwrap_or(&empty_state);

        let st_diff = diff_draw_traces(g_state, c_state);
        let weight = g_state.calls.len().max(c_state.calls.len()).max(1);
        total_golden_calls += st_diff.golden_calls;
        total_candidate_calls += st_diff.candidate_calls;
        total_exact_matches += st_diff.exact_matches;
        weighted_score_sum += st_diff.parity_pct * (weight as f64);

        // Update per-layer exact match ratios.
        let min_len = g_state.calls.len().min(c_state.calls.len());
        for i in 0..min_len {
            let g = &g_state.calls[i];
            let c = &c_state.calls[i];
            let entry = layer_acc.entry(g.layer).or_insert((0, 0));
            entry.0 += 1;
            if g.layer == c.layer
                && g.api == c.api
                && g.theme_class == c.theme_class
                && g.part_id == c.part_id
                && g.state_id == c.state_id
                && g.rect == c.rect
                && g.text == c.text
                && g.color == c.color
                && g.icon_id == c.icon_id
            {
                entry.1 += 1;
            }
        }
        for i in min_len..g_state.calls.len() {
            let entry = layer_acc.entry(g_state.calls[i].layer).or_insert((0, 0));
            entry.0 += 1;
        }

        state_reports.push(st_diff);
    }

    let theme_violations = audit_golden_theme_invariants(candidate, edition);
    let total_weight: usize = state_reports
        .iter()
        .map(|s| s.golden_calls.max(s.candidate_calls).max(1))
        .sum();
    let mut overall = if total_weight == 0 {
        100.0
    } else {
        weighted_score_sum / (total_weight as f64)
    };
    if !theme_violations.is_empty() {
        overall = (overall - (theme_violations.len() as f64) * 15.0).clamp(0.0, 100.0);
    }

    let mut layer_parity_pct = BTreeMap::new();
    for (layer, (tot, ok)) in layer_acc {
        let pct = if tot == 0 {
            100.0
        } else {
            (ok as f64) * 100.0 / (tot as f64)
        };
        layer_parity_pct.insert(layer, pct);
    }

    EditionDrawCallParityReport {
        edition,
        overall_draw_parity_pct: overall,
        total_golden_calls,
        total_candidate_calls,
        total_exact_matches,
        layer_parity_pct,
        state_reports,
        theme_violations,
    }
}

// ---------------------------------------------------------------------------
// Minimal zero-dependency JSON parser for `vibeos.golden_draw_bundle.v1`
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
enum JsonVal {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<JsonVal>),
    Obj(Vec<(String, JsonVal)>),
}

impl JsonVal {
    fn get(&self, key: &str) -> Option<&JsonVal> {
        if let Self::Obj(entries) = self {
            for (k, v) in entries {
                if k == key {
                    return Some(v);
                }
            }
        }
        None
    }

    fn as_str(&self) -> Option<&str> {
        if let Self::Str(s) = self {
            Some(s.as_str())
        } else {
            None
        }
    }

    fn as_i64(&self) -> Option<i64> {
        if let Self::Num(n) = self {
            Some(*n as i64)
        } else {
            None
        }
    }

    fn as_bool(&self) -> Option<bool> {
        if let Self::Bool(b) = self {
            Some(*b)
        } else {
            None
        }
    }

    fn as_arr(&self) -> Option<&[JsonVal]> {
        if let Self::Arr(a) = self {
            Some(a.as_slice())
        } else {
            None
        }
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn parse_val(&mut self) -> Result<JsonVal, String> {
        self.skip_ws();
        if self.pos >= self.bytes.len() {
            return Err("unexpected end of JSON".to_string());
        }
        match self.bytes[self.pos] {
            b'{' => self.parse_obj(),
            b'[' => self.parse_arr(),
            b'"' => self.parse_str().map(JsonVal::Str),
            b't' => self.expect_lit(b"true", JsonVal::Bool(true)),
            b'f' => self.expect_lit(b"false", JsonVal::Bool(false)),
            b'n' => self.expect_lit(b"null", JsonVal::Null),
            b'-' | b'0'..=b'9' => self.parse_num(),
            ch => Err(format!("unexpected JSON byte '{}' at {}", ch as char, self.pos)),
        }
    }

    fn expect_lit(&mut self, lit: &[u8], val: JsonVal) -> Result<JsonVal, String> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(format!("invalid JSON literal at {}", self.pos))
        }
    }

    fn parse_str(&mut self) -> Result<String, String> {
        if self.bytes.get(self.pos) != Some(&b'"') {
            return Err(format!("expected '\"' at {}", self.pos));
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            self.pos += 1;
            if b == b'"' {
                return Ok(out);
            }
            if b == b'\\' {
                if self.pos >= self.bytes.len() {
                    return Err("unterminated JSON escape".to_string());
                }
                let esc = self.bytes[self.pos];
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        if self.pos + 4 > self.bytes.len() {
                            return Err("truncated \\u escape".to_string());
                        }
                        let hex = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                            .map_err(|_| "invalid utf8 in \\u escape".to_string())?;
                        let cp = u32::from_str_radix(hex, 16)
                            .map_err(|_| format!("invalid hex in \\u{}", hex))?;
                        self.pos += 4;
                        if let Some(ch) = char::from_u32(cp) {
                            out.push(ch);
                        }
                    }
                    other => out.push(other as char),
                }
            } else {
                out.push(b as char);
            }
        }
        Err("unterminated JSON string".to_string())
    }

    fn parse_num(&mut self) -> Result<JsonVal, String> {
        let start = self.pos;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'-' | b'+' | b'0'..=b'9' | b'.' | b'e' | b'E' => self.pos += 1,
                _ => break,
            }
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "invalid utf8 in JSON number".to_string())?;
        let n = s
            .parse::<f64>()
            .map_err(|e| format!("invalid JSON number '{}': {}", s, e))?;
        Ok(JsonVal::Num(n))
    }

    fn parse_arr(&mut self) -> Result<JsonVal, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        loop {
            self.skip_ws();
            if self.pos >= self.bytes.len() {
                return Err("unterminated JSON array".to_string());
            }
            if self.bytes[self.pos] == b']' {
                self.pos += 1;
                return Ok(JsonVal::Arr(items));
            }
            items.push(self.parse_val()?);
            self.skip_ws();
            match self.bytes.get(self.pos) {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonVal::Arr(items));
                }
                _ => return Err(format!("expected ',' or ']' in array at {}", self.pos)),
            }
        }
    }

    fn parse_obj(&mut self) -> Result<JsonVal, String> {
        self.pos += 1; // '{'
        let mut entries = Vec::new();
        loop {
            self.skip_ws();
            if self.pos >= self.bytes.len() {
                return Err("unterminated JSON object".to_string());
            }
            if self.bytes[self.pos] == b'}' {
                self.pos += 1;
                return Ok(JsonVal::Obj(entries));
            }
            let key = self.parse_str()?;
            self.skip_ws();
            if self.bytes.get(self.pos) != Some(&b':') {
                return Err(format!("expected ':' after key '{}' at {}", key, self.pos));
            }
            self.pos += 1;
            let val = self.parse_val()?;
            entries.push((key, val));
            self.skip_ws();
            match self.bytes.get(self.pos) {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonVal::Obj(entries));
                }
                _ => return Err(format!("expected ',' or '}}' in object at {}", self.pos)),
            }
        }
    }
}

fn parse_layer_counts(v: Option<&JsonVal>) -> LayerCounts {
    let Some(obj) = v else {
        return LayerCounts::default();
    };
    LayerCounts {
        gdi32: obj.get("Gdi32").and_then(JsonVal::as_i64).unwrap_or(0).max(0) as usize,
        user32: obj.get("User32").and_then(JsonVal::as_i64).unwrap_or(0).max(0) as usize,
        uxtheme: obj.get("UxTheme").and_then(JsonVal::as_i64).unwrap_or(0).max(0) as usize,
        dwm_api: obj.get("DwmApi").and_then(JsonVal::as_i64).unwrap_or(0).max(0) as usize,
        comctl32: obj.get("ComCtl32").and_then(JsonVal::as_i64).unwrap_or(0).max(0) as usize,
    }
}

fn parse_rect4(v: Option<&JsonVal>) -> Option<[i32; 4]> {
    let arr = v?.as_arr()?;
    if arr.len() != 4 {
        return None;
    }
    Some([
        arr[0].as_i64()? as i32,
        arr[1].as_i64()? as i32,
        arr[2].as_i64()? as i32,
        arr[3].as_i64()? as i32,
    ])
}

/// Parse a `vibeos.golden_draw_bundle.v1` JSON string into a `GoldenEditionBundle`.
pub fn parse_golden_edition_bundle_json(json_str: &str) -> Result<GoldenEditionBundle, String> {
    let mut parser = JsonParser::new(json_str);
    let root = parser.parse_val()?;

    let schema = root
        .get("schema")
        .and_then(JsonVal::as_str)
        .unwrap_or("")
        .to_string();
    let edition = root
        .get("edition")
        .and_then(JsonVal::as_str)
        .ok_or_else(|| "missing 'edition' in golden draw bundle".to_string())?
        .to_string();
    let display_name = root
        .get("display_name")
        .and_then(JsonVal::as_str)
        .unwrap_or(&edition)
        .to_string();

    let viewport = root
        .get("viewport")
        .and_then(JsonVal::as_arr)
        .and_then(|a| {
            if a.len() == 2 {
                Some([a[0].as_i64()? as u32, a[1].as_i64()? as u32])
            } else {
                None
            }
        })
        .unwrap_or([1024, 768]);

    let m_obj = root.get("metrics");
    let metrics = GoldenEditionMetrics {
        taskbar_height: m_obj
            .and_then(|m| m.get("taskbar_height"))
            .and_then(JsonVal::as_i64)
            .unwrap_or(0) as i32,
        border_thickness: m_obj
            .and_then(|m| m.get("border_thickness"))
            .and_then(JsonVal::as_i64)
            .unwrap_or(0) as i32,
        caption_height: m_obj
            .and_then(|m| m.get("caption_height"))
            .and_then(JsonVal::as_i64)
            .unwrap_or(0) as i32,
        uses_uxtheme: m_obj
            .and_then(|m| m.get("uses_uxtheme"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
        uses_dwm: m_obj
            .and_then(|m| m.get("uses_dwm"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
        uses_aero_glass: m_obj
            .and_then(|m| m.get("uses_aero_glass"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
        uses_mica: m_obj
            .and_then(|m| m.get("uses_mica"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
    };

    let layer_counts = parse_layer_counts(root.get("layer_counts"));
    let states_arr = root
        .get("states")
        .and_then(JsonVal::as_arr)
        .ok_or_else(|| "missing 'states' array in golden draw bundle".to_string())?;

    let mut states = Vec::with_capacity(states_arr.len());
    for st_val in states_arr {
        let st_edition = st_val
            .get("edition")
            .and_then(JsonVal::as_str)
            .unwrap_or(&edition)
            .to_string();
        let st_name = st_val
            .get("state")
            .and_then(JsonVal::as_str)
            .unwrap_or("unknown")
            .to_string();
        let st_vp = st_val
            .get("viewport")
            .and_then(JsonVal::as_arr)
            .and_then(|a| {
                if a.len() == 2 {
                    Some([a[0].as_i64()? as u32, a[1].as_i64()? as u32])
                } else {
                    None
                }
            })
            .unwrap_or(viewport);
        let st_layers = parse_layer_counts(st_val.get("layers"));
        let calls_arr = st_val
            .get("calls")
            .and_then(JsonVal::as_arr)
            .map(|a| a.to_vec())
            .unwrap_or_default();

        let mut calls = Vec::with_capacity(calls_arr.len());
        for c_val in &calls_arr {
            let seq = c_val.get("seq").and_then(JsonVal::as_i64).unwrap_or(0) as u32;
            let layer_str = c_val
                .get("layer")
                .and_then(JsonVal::as_str)
                .unwrap_or("Gdi32");
            let layer = DrawLayer::from_str(layer_str).unwrap_or(DrawLayer::Gdi32);
            let api = c_val
                .get("api")
                .and_then(JsonVal::as_str)
                .unwrap_or("")
                .to_string();
            let args = c_val.get("args");
            let theme_class = args
                .and_then(|a| a.get("class"))
                .and_then(JsonVal::as_str)
                .map(ToString::to_string);
            let part_id = args
                .and_then(|a| a.get("part_id"))
                .and_then(JsonVal::as_i64)
                .map(|n| n as i32);
            let state_id = args
                .and_then(|a| a.get("state_id"))
                .and_then(JsonVal::as_i64)
                .map(|n| n as i32);
            let rect = args
                .and_then(|a| parse_rect4(a.get("rect")).or_else(|| parse_rect4(a.get("dst"))));
            let text = args
                .and_then(|a| a.get("text").or_else(|| a.get("label")))
                .and_then(JsonVal::as_str)
                .map(ToString::to_string);
            let color = args
                .and_then(|a| a.get("color"))
                .and_then(JsonVal::as_str)
                .map(ToString::to_string);
            let icon_id = args
                .and_then(|a| a.get("icon_id"))
                .and_then(JsonVal::as_str)
                .map(ToString::to_string);

            calls.push(GoldenDrawCall {
                seq,
                layer,
                api,
                theme_class,
                part_id,
                state_id,
                rect,
                text,
                color,
                icon_id,
            });
        }

        let call_count = calls.len();
        states.push(GoldenStateTrace {
            edition: st_edition,
            state: st_name,
            viewport: st_vp,
            call_count,
            layers: st_layers,
            calls,
        });
    }

    let state_count = states.len();
    let total_calls: usize = states.iter().map(|s| s.calls.len()).sum();

    Ok(GoldenEditionBundle {
        schema,
        edition,
        display_name,
        viewport,
        state_count,
        total_calls,
        metrics,
        layer_counts,
        states,
    })
}

/// Full parity report for a single Windows edition.
#[derive(Clone, Debug, PartialEq)]
pub struct EditionParityReport {
    pub edition: DesktopEdition,
    pub expected_theme: DefaultGraphicalTheme,
    pub overall_pct: f64,
    pub categories: ParityCategoryScores,
    pub pixel_diff: Option<PixelDiffReport>,
    pub draw_call_parity: Option<EditionDrawCallParityReport>,
    pub weirdness: Vec<WeirdnessFinding>,
    pub interactions: InteractionAuditReport,
}

/// Aggregated parity report across multiple or all 12 Windows editions.
#[derive(Clone, Debug, PartialEq)]
pub struct SuiteParityReport {
    pub editions: Vec<EditionParityReport>,
    pub overall_pct: f64,
}

/// Hook trait implemented by a live desktop engine (`native_win_engine`) or test mock
/// so `DesktopParitySuite` can drive rendering, draw-call capture, and interaction probes
/// across all 12 Windows editions.
pub trait DesktopParityTarget {
    /// Boot or switch the desktop to `edition` with its default graphical theme.
    fn reset_edition(&mut self, edition: DesktopEdition);
    /// Capture the current desktop RGBA8 frame and its active layout metadata.
    fn capture_frame(&mut self) -> (Vec<u8>, u32, u32, SceneLayout);
    /// Optional reference RGBA8 frame for pixel comparison.
    fn reference_frame(&self, _edition: DesktopEdition) -> Option<(Vec<u8>, u32, u32)> {
        None
    }
    /// Optional candidate draw-call bundle (e.g. from `vibe_win::draw_call_harness::UiStateExerciser`)
    /// to diff against `tooling/golden-draws/<edition>.json`.
    fn capture_draw_bundle(&mut self, _edition: DesktopEdition) -> Option<GoldenEditionBundle> {
        None
    }
    /// Run the edition's interactive hover, click, app, and shortcut audit.
    fn run_interactions(&mut self, edition: DesktopEdition) -> InteractionAuditReport;
}

/// Top-level orchestrator that scores frames, golden draw calls, weirdness findings,
/// and interactions across all 12 Windows editions.
#[derive(Clone, Debug)]
pub struct DesktopParitySuite {
    pub channel_tolerance: u8,
    pub golden_draws_dir: Option<PathBuf>,
}

impl Default for DesktopParitySuite {
    fn default() -> Self {
        Self::new()
    }
}

impl DesktopParitySuite {
    pub const fn new() -> Self {
        Self {
            channel_tolerance: 6,
            golden_draws_dir: None,
        }
    }

    pub fn with_golden_draws_dir(mut self, dir: PathBuf) -> Self {
        self.golden_draws_dir = Some(dir);
        self
    }

    /// Evaluate a single edition from already-captured frame, optional reference frame,
    /// layout, and interaction audit report.
    pub fn evaluate_edition(
        &self,
        edition: DesktopEdition,
        candidate_rgba: &[u8],
        reference_rgba: Option<&[u8]>,
        w: u32,
        h: u32,
        layout: &SceneLayout,
        interactions: InteractionAuditReport,
    ) -> EditionParityReport {
        self.evaluate_edition_with_draws(
            edition,
            candidate_rgba,
            reference_rgba,
            w,
            h,
            layout,
            interactions,
            None,
        )
    }

    /// Evaluate a single edition with both pixel/weirdness checks AND golden draw-call diffing.
    #[allow(clippy::too_many_arguments)]
    pub fn evaluate_edition_with_draws(
        &self,
        edition: DesktopEdition,
        candidate_rgba: &[u8],
        reference_rgba: Option<&[u8]>,
        w: u32,
        h: u32,
        layout: &SceneLayout,
        interactions: InteractionAuditReport,
        draw_call_parity: Option<EditionDrawCallParityReport>,
    ) -> EditionParityReport {
        let pixel_diff = reference_rgba.map(|ref_buf| {
            compare_rgba_frames_with_layout(
                candidate_rgba,
                ref_buf,
                w,
                h,
                edition,
                layout,
                self.channel_tolerance,
            )
        });
        let weirdness = detect_visual_weirdness_with_layout(candidate_rgba, w, h, edition, layout);

        let categories = compute_category_scores(
            pixel_diff.as_ref(),
            draw_call_parity.as_ref(),
            &weirdness,
            &interactions,
        );
        let overall_pct = categories.weighted_overall();

        EditionParityReport {
            edition,
            expected_theme: edition.default_theme(),
            overall_pct,
            categories,
            pixel_diff,
            draw_call_parity,
            weirdness,
            interactions,
        }
    }

    /// Run the suite against a `DesktopParityTarget` for the requested editions.
    pub fn run_editions<T: DesktopParityTarget>(
        &self,
        target: &mut T,
        editions: &[DesktopEdition],
    ) -> SuiteParityReport {
        let golden_dir = self
            .golden_draws_dir
            .clone()
            .unwrap_or_else(default_golden_draws_dir);
        let mut reports = Vec::with_capacity(editions.len());
        for &edition in editions {
            target.reset_edition(edition);
            let (frame, w, h, layout) = target.capture_frame();
            let ref_frame = target.reference_frame(edition);
            let ref_slice = ref_frame.as_ref().and_then(|(buf, rw, rh)| {
                if *rw == w && *rh == h {
                    Some(buf.as_slice())
                } else {
                    None
                }
            });
            let draw_call_parity = target.capture_draw_bundle(edition).and_then(|cand| {
                load_golden_edition_bundle(&golden_dir, edition)
                    .ok()
                    .map(|golden| diff_edition_draw_bundles(edition, &golden, &cand))
            });
            let interactions = target.run_interactions(edition);
            reports.push(self.evaluate_edition_with_draws(
                edition,
                &frame,
                ref_slice,
                w,
                h,
                &layout,
                interactions,
                draw_call_parity,
            ));
        }
        Self::aggregate(reports)
    }

    /// Run the suite across all 12 Windows editions (`win31` through `win11`).
    pub fn run_all_editions<T: DesktopParityTarget>(&self, target: &mut T) -> SuiteParityReport {
        self.run_editions(target, &ALL_EDITIONS)
    }

    /// Aggregate individual edition reports into a `SuiteParityReport`.
    pub fn aggregate(editions: Vec<EditionParityReport>) -> SuiteParityReport {
        let overall_pct = if editions.is_empty() {
            0.0
        } else {
            editions.iter().map(|e| e.overall_pct).sum::<f64>() / (editions.len() as f64)
        };
        SuiteParityReport {
            editions,
            overall_pct,
        }
    }
}

fn region_match_or(diff: Option<&PixelDiffReport>, regions: &[UiRegion], fallback: f64) -> f64 {
    let Some(diff) = diff else {
        return fallback;
    };
    let mut weighted_sum = 0.0f64;
    let mut total_px = 0u64;
    for rs in &diff.region_scores {
        if regions.contains(&rs.region) {
            weighted_sum += rs.within_tolerance_pct * (rs.total_pixels as f64);
            total_px += rs.total_pixels;
        }
    }
    if total_px == 0 {
        diff.within_tolerance_pct
    } else {
        weighted_sum / (total_px as f64)
    }
}

fn compute_category_scores(
    pixel_diff: Option<&PixelDiffReport>,
    draw_call_parity: Option<&EditionDrawCallParityReport>,
    weirdness: &[WeirdnessFinding],
    interactions: &InteractionAuditReport,
) -> ParityCategoryScores {
    let mut theme_and_chrome = region_match_or(
        pixel_diff,
        &[
            UiRegion::WindowTitlebar,
            UiRegion::CaptionButtons,
            UiRegion::WindowBorder,
            UiRegion::DesktopWallpaper,
        ],
        100.0,
    );
    let mut start_menu_and_taskbar = region_match_or(
        pixel_diff,
        &[
            UiRegion::StartButton,
            UiRegion::Taskbar,
            UiRegion::SystemTray,
            UiRegion::StartMenu,
        ],
        100.0,
    );
    let mut explorer_and_icons = region_match_or(
        pixel_diff,
        &[
            UiRegion::DesktopIcons,
            UiRegion::ExplorerSidebar,
            UiRegion::ExplorerMainPane,
        ],
        100.0,
    );

    let mut inbox_apps = (interactions.category_score_pct(InteractionCategory::TaskManagerControl)
        + interactions.category_score_pct(InteractionCategory::CmdConsoleBehavior))
        * 0.5;

    let interaction_and_shortcuts = if interactions.total_count() > 0 {
        interactions.pass_rate_pct()
    } else {
        100.0
    };

    // Blend golden draw-call parity across Theme/Chrome, Start/Taskbar, Explorer, and Inbox Apps.
    if let Some(dc) = draw_call_parity {
        let mut chrome_sum = 0.0f64;
        let mut chrome_n = 0usize;
        let mut start_sum = 0.0f64;
        let mut start_n = 0usize;
        let mut exp_sum = 0.0f64;
        let mut exp_n = 0usize;
        let mut apps_sum = 0.0f64;
        let mut apps_n = 0usize;

        for st in &dc.state_reports {
            if st.state.starts_with("window_") || st.state == "desktop_idle" {
                chrome_sum += st.parity_pct;
                chrome_n += 1;
            } else if st.state.starts_with("taskbar_") || st.state.starts_with("start_menu_") {
                start_sum += st.parity_pct;
                start_n += 1;
            } else if st.state.starts_with("explorer_") {
                exp_sum += st.parity_pct;
                exp_n += 1;
            } else if st.state.starts_with("inbox_apps_") {
                apps_sum += st.parity_pct;
                apps_n += 1;
            }
        }

        if chrome_n > 0 {
            theme_and_chrome = theme_and_chrome * 0.5 + (chrome_sum / chrome_n as f64) * 0.5;
        }
        if start_n > 0 {
            start_menu_and_taskbar =
                start_menu_and_taskbar * 0.5 + (start_sum / start_n as f64) * 0.5;
        }
        if exp_n > 0 {
            explorer_and_icons = explorer_and_icons * 0.5 + (exp_sum / exp_n as f64) * 0.5;
        }
        if apps_n > 0 {
            inbox_apps = inbox_apps * 0.5 + (apps_sum / apps_n as f64) * 0.5;
        }
        if !dc.theme_violations.is_empty() {
            let penalty = (dc.theme_violations.len() as f64) * 15.0;
            theme_and_chrome -= penalty;
            start_menu_and_taskbar -= penalty;
        }
    }

    // Apply weirdness penalties directly to the affected category.
    for w in weirdness {
        match w.kind {
            WeirdnessKind::ClassicThemeFallback => {
                theme_and_chrome -= w.penalty_pct;
                start_menu_and_taskbar -= w.penalty_pct;
            }
            WeirdnessKind::XpStartButtonBottomGap
            | WeirdnessKind::MissingGraphicalStartChrome
            | WeirdnessKind::MissingStartMenuShadow
            | WeirdnessKind::NonCenteredTrayIcons
            | WeirdnessKind::StartMenuOverlapsTaskbar
            | WeirdnessKind::StartMenuMfuOverBold
            | WeirdnessKind::TaskbarClockMarginOrContrast => {
                start_menu_and_taskbar -= w.penalty_pct;
            }
            WeirdnessKind::Win7TitlebarWhiteBox
            | WeirdnessKind::ClippedWindowBorder
            | WeirdnessKind::FallbackCursorSprite => {
                theme_and_chrome -= w.penalty_pct;
            }
            WeirdnessKind::HarshExplorerSidebarDivider
            | WeirdnessKind::ExplorerIconTextMisaligned
            | WeirdnessKind::DuplicateIconHash => {
                explorer_and_icons -= w.penalty_pct;
            }
            WeirdnessKind::SolidGrayDeadClientArea => {
                explorer_and_icons -= w.penalty_pct;
                inbox_apps -= w.penalty_pct;
            }
            WeirdnessKind::DimensionMismatch => {
                theme_and_chrome = 0.0;
                start_menu_and_taskbar = 0.0;
                explorer_and_icons = 0.0;
                inbox_apps = 0.0;
            }
        }
    }

    // Blend Start Menu and Explorer interaction health into their categories.
    if interactions.total_count() > 0 {
        let start_flow = interactions.category_score_pct(InteractionCategory::StartMenuFlow);
        let explorer_sel = interactions.category_score_pct(InteractionCategory::ExplorerSelection);
        start_menu_and_taskbar = start_menu_and_taskbar * 0.8 + start_flow * 0.2;
        explorer_and_icons = explorer_and_icons * 0.8 + explorer_sel * 0.2;
    }

    ParityCategoryScores {
        theme_and_chrome: theme_and_chrome.clamp(0.0, 100.0),
        start_menu_and_taskbar: start_menu_and_taskbar.clamp(0.0, 100.0),
        explorer_and_icons: explorer_and_icons.clamp(0.0, 100.0),
        inbox_apps: inbox_apps.clamp(0.0, 100.0),
        interaction_and_shortcuts: interaction_and_shortcuts.clamp(0.0, 100.0),
    }
}

/// Format a human-readable multi-edition percentage scorecard with category breakdowns,
/// golden draw-call layer scores, hot pixel-mismatch regions, weirdness diagnostics,
/// and failed interaction details.
pub fn format_scorecard(report: &SuiteParityReport) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "=== vibeDOS Desktop Parity Scorecard ===");

    // Compact summary bar: win31: 98.0% | ... | overall: 97.2%
    for ed in &report.editions {
        let _ = write!(out, "{}: {:.1}% | ", ed.edition.slug(), ed.overall_pct);
    }
    let _ = writeln!(out, "overall: {:.1}%", report.overall_pct);
    let _ = writeln!(out);

    for ed in &report.editions {
        let _ = writeln!(
            out,
            "[{}] {} (default theme: {}) -> {:.1}%",
            ed.edition.slug(),
            ed.edition.display_name(),
            ed.expected_theme.name(),
            ed.overall_pct
        );
        let _ = writeln!(
            out,
            "  Theme & Chrome: {:.1}% | Start Menu & Taskbar: {:.1}% | Explorer & Icons: {:.1}% | Inbox Apps: {:.1}% | Interaction & Shortcuts: {:.1}%",
            ed.categories.theme_and_chrome,
            ed.categories.start_menu_and_taskbar,
            ed.categories.explorer_and_icons,
            ed.categories.inbox_apps,
            ed.categories.interaction_and_shortcuts,
        );

        if let Some(dc) = &ed.draw_call_parity {
            let gdi = dc.layer_parity_pct.get(&DrawLayer::Gdi32).copied().unwrap_or(100.0);
            let usr = dc.layer_parity_pct.get(&DrawLayer::User32).copied().unwrap_or(100.0);
            let uxt = dc.layer_parity_pct.get(&DrawLayer::UxTheme).copied().unwrap_or(100.0);
            let dwm = dc.layer_parity_pct.get(&DrawLayer::DwmApi).copied().unwrap_or(100.0);
            let ctl = dc.layer_parity_pct.get(&DrawLayer::ComCtl32).copied().unwrap_or(100.0);
            let _ = writeln!(
                out,
                "  Draw Calls: {:.1}% ({}/{} exact) [Gdi32 {:.1}% | User32 {:.1}% | UxTheme {:.1}% | DwmApi {:.1}% | ComCtl32 {:.1}%]",
                dc.overall_draw_parity_pct,
                dc.total_exact_matches,
                dc.total_golden_calls,
                gdi,
                usr,
                uxt,
                dwm,
                ctl
            );
            for v in &dc.theme_violations {
                let _ = writeln!(out, "  ! [THEME-DRAW-VIOLATION] {}", v);
            }
            let mut printed = 0usize;
            for st in &dc.state_reports {
                for mm in &st.mismatches {
                    if printed >= 5 {
                        break;
                    }
                    let _ = writeln!(
                        out,
                        "    * DrawDiff [{} seq={} {}::{} {}]: {}",
                        mm.state,
                        mm.seq,
                        mm.layer.as_str(),
                        mm.api,
                        mm.kind.code(),
                        mm.detail
                    );
                    printed += 1;
                }
            }
        }

        if let Some(diff) = &ed.pixel_diff {
            let _ = writeln!(
                out,
                "  Pixels: {:.1}% exact, {:.1}% within tol, MAE {:.2}, max diff {}",
                diff.exact_match_pct,
                diff.within_tolerance_pct,
                diff.mean_abs_error,
                diff.max_channel_diff
            );
            for hot in diff.hot_mismatch_regions.iter().take(5) {
                let _ = writeln!(out, "    * Mismatch: {}", hot.summary);
            }
        }

        if ed.weirdness.is_empty() {
            let _ = writeln!(out, "  Weirdness: none");
        } else {
            for w in &ed.weirdness {
                let _ = writeln!(
                    out,
                    "  ! [{} {} @ {}] {}",
                    w.severity.label(),
                    w.kind.code(),
                    w.region.name(),
                    w.message
                );
            }
        }

        let failed = ed.interactions.failed_checks();
        if !failed.is_empty() {
            let _ = writeln!(
                out,
                "  Interactions: {}/{} passed ({} failed):",
                ed.interactions.passed_count(),
                ed.interactions.total_count(),
                failed.len()
            );
            for f in failed {
                let _ = writeln!(out, "    - [{}] {}: {}", f.category.name(), f.id.label(), f.detail);
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill_rect(buf: &mut [u8], w: u32, h: u32, rect: RectU32, rgba: [u8; 4]) {
        let x0 = rect.x.min(w);
        let y0 = rect.y.min(h);
        let x1 = rect.right().min(w);
        let y1 = rect.bottom().min(h);
        for py in y0..y1 {
            let row = (py as usize) * (w as usize) * 4;
            for px in x0..x1 {
                let idx = row + (px as usize) * 4;
                buf[idx] = rgba[0];
                buf[idx + 1] = rgba[1];
                buf[idx + 2] = rgba[2];
                buf[idx + 3] = rgba[3];
            }
        }
    }

    fn make_synthetic_desktop(w: u32, h: u32, edition: DesktopEdition) -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        let wall = match edition {
            DesktopEdition::Win31 => [0, 128, 128, 255],
            DesktopEdition::Win95
            | DesktopEdition::Win98
            | DesktopEdition::WinMe
            | DesktopEdition::WinNt4
            | DesktopEdition::Win2k => [0, 128, 128, 255],
            DesktopEdition::WinXp => [58, 110, 165, 255],
            DesktopEdition::WinVista | DesktopEdition::Win7 => [28, 92, 160, 255],
            DesktopEdition::Win81 | DesktopEdition::Win10 => [16, 78, 139, 255],
            DesktopEdition::Win11 => [24, 58, 128, 255],
        };
        fill_rect(&mut buf, w, h, RectU32::new(0, 0, w, h), wall);

        let m = edition.chrome_metrics();
        if m.taskbar_height > 0 {
            let tb_y = h - m.taskbar_height;
            let tb_color = match edition {
                DesktopEdition::WinXp => [36, 94, 219, 255],
                DesktopEdition::WinVista | DesktopEdition::Win7 => [32, 62, 98, 255],
                DesktopEdition::Win81 | DesktopEdition::Win10 => [24, 28, 36, 255],
                DesktopEdition::Win11 => [32, 38, 48, 255],
                _ => [192, 192, 192, 255],
            };
            fill_rect(
                &mut buf,
                w,
                h,
                RectU32::new(0, tb_y, w, m.taskbar_height),
                tb_color,
            );

            let start_r = start_button_rect(w, h, edition);
            let start_color = match edition {
                DesktopEdition::WinXp => [62, 158, 62, 255],
                DesktopEdition::WinVista | DesktopEdition::Win7 => [36, 152, 224, 255],
                DesktopEdition::Win81 | DesktopEdition::Win10 => [34, 40, 50, 255],
                DesktopEdition::Win11 => [48, 124, 220, 255],
                _ => [198, 198, 198, 255],
            };
            fill_rect(&mut buf, w, h, start_r, start_color);

            // Centered tray icon in the system tray.
            let tray = system_tray_rect(w, h, edition);
            let icon_y = tray.y + (tray.height.saturating_sub(12)) / 2;
            fill_rect(
                &mut buf,
                w,
                h,
                RectU32::new(tray.x + 14, icon_y, 12, 12),
                [240, 240, 240, 255],
            );
        }

        buf
    }

    #[test]
    fn identical_frames_score_100_percent() {
        let w = 640;
        let h = 480;
        let frame = make_synthetic_desktop(w, h, DesktopEdition::WinXp);
        let report = compare_rgba_frames(&frame, &frame, w, h);
        assert!((report.exact_match_pct - 100.0).abs() < 1e-9);
        assert!((report.within_tolerance_pct - 100.0).abs() < 1e-9);
        assert_eq!(report.max_channel_diff, 0);
        assert!(report.hot_mismatch_regions.is_empty());
    }

    #[test]
    fn catches_xp_start_button_2px_blue_bottom_gap() {
        let w = 640;
        let h = 480;
        let mut frame = make_synthetic_desktop(w, h, DesktopEdition::WinXp);
        let clean = detect_visual_weirdness(&frame, w, h, DesktopEdition::WinXp);
        assert!(
            clean.is_empty(),
            "clean Luna XP desktop should have no weirdness, got {:?}",
            clean
        );

        // Inject a 2px blue taskbar strip bleeding under the green XP Start button.
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(0, h - 2, 98, 2),
            [36, 94, 219, 255],
        );
        let findings = detect_visual_weirdness(&frame, w, h, DesktopEdition::WinXp);
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::XpStartButtonBottomGap),
            "expected XpStartButtonBottomGap, got {:?}",
            findings
        );
    }

    #[test]
    fn catches_classic_theme_fallback_on_xp() {
        let w = 640;
        let h = 480;
        // Render a Windows 2000 Classic taskbar while claiming it is Windows XP.
        let classic_frame = make_synthetic_desktop(w, h, DesktopEdition::Win2k);
        let findings = detect_visual_weirdness(&classic_frame, w, h, DesktopEdition::WinXp);
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::ClassicThemeFallback),
            "expected ClassicThemeFallback on XP, got {:?}",
            findings
        );
    }

    #[test]
    fn catches_solid_gray_dead_client_window() {
        let w = 640;
        let h = 480;
        let mut frame = make_synthetic_desktop(w, h, DesktopEdition::WinXp);
        let win = RectU32::new(120, 60, 320, 240);
        // Border + titlebar + dead uniform gray client area.
        fill_rect(&mut frame, w, h, win, [24, 68, 178, 255]);
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(win.x + 2, win.y + 30, win.width - 4, win.height - 32),
            [192, 192, 192, 255],
        );
        let layout = SceneLayout::with_explorer(w, h, DesktopEdition::WinXp, win, 100);
        let findings = detect_visual_weirdness_with_layout(
            &frame,
            w,
            h,
            DesktopEdition::WinXp,
            &layout,
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::SolidGrayDeadClientArea),
            "expected SolidGrayDeadClientArea, got {:?}",
            findings
        );
    }

    #[test]
    fn catches_win7_titlebar_white_box_and_missing_start_shadow() {
        let w = 640;
        let h = 480;
        let mut frame = make_synthetic_desktop(w, h, DesktopEdition::Win7);
        let win = RectU32::new(140, 40, 340, 220);
        // Aero-tinted titlebar + crisp border + varied client content.
        fill_rect(&mut frame, w, h, win, [50, 96, 148, 255]);
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(win.x + 1, win.y + 29, win.width - 2, win.height - 30),
            [250, 250, 252, 255],
        );
        // Harsh pure-white rectangular box behind titlebar caption text.
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(win.x + 32, win.y + 7, 90, 14),
            [255, 255, 255, 255],
        );

        let menu = RectU32::new(0, h - 40 - 240, 200, 240);
        fill_rect(&mut frame, w, h, menu, [242, 246, 250, 255]);

        let mut layout = SceneLayout::with_explorer(w, h, DesktopEdition::Win7, win, 90);
        layout.start_menu = Some(menu);
        let findings = detect_visual_weirdness_with_layout(
            &frame,
            w,
            h,
            DesktopEdition::Win7,
            &layout,
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::Win7TitlebarWhiteBox),
            "expected Win7TitlebarWhiteBox, got {:?}",
            findings
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::MissingStartMenuShadow),
            "expected MissingStartMenuShadow, got {:?}",
            findings
        );
    }

    #[test]
    fn hover_pixel_delta_and_region_attribution_work() {
        let w = 640;
        let h = 480;
        let before = make_synthetic_desktop(w, h, DesktopEdition::WinXp);
        let mut after = before.clone();
        let start_r = start_button_rect(w, h, DesktopEdition::WinXp);
        // Brighten XP Start button on hover.
        fill_rect(&mut after, w, h, start_r, [86, 188, 86, 255]);

        let diff = compare_rgba_frames(&after, &before, w, h);
        assert!(!diff.hot_mismatch_regions.is_empty());
        assert_eq!(diff.hot_mismatch_regions[0].region, UiRegion::StartButton);

        let mut audit = InteractionAuditReport::new(DesktopEdition::WinXp);
        audit.record_hover_check(
            InteractionCheckId::HoverStartButton,
            &before,
            &after,
            w,
            h,
            Some(start_r),
        );
        assert_eq!(audit.passed_count(), 1);
        assert!(audit.checks[0].changed_pixels > 0);
    }

    #[test]
    fn formats_full_12_edition_scorecard() {
        let suite = DesktopParitySuite::new();
        let w = 640;
        let h = 480;
        let mut reports = Vec::new();
        for edition in ALL_EDITIONS {
            let frame = make_synthetic_desktop(w, h, edition);
            let layout = SceneLayout::desktop_only(w, h, edition);
            let interactions = InteractionAuditReport::all_passed(edition);
            reports.push(suite.evaluate_edition(
                edition,
                &frame,
                Some(&frame),
                w,
                h,
                &layout,
                interactions,
            ));
        }
        let summary = DesktopParitySuite::aggregate(reports);
        assert_eq!(summary.editions.len(), 12);
        assert!((summary.overall_pct - 100.0).abs() < 1e-6);

        let scorecard = format_scorecard(&summary);
        for edition in ALL_EDITIONS {
            assert!(
                scorecard.contains(edition.slug()),
                "scorecard missing edition {}",
                edition.slug()
            );
        }
        assert!(scorecard.contains("Luna Blue"));
        assert!(scorecard.contains("Aero Glass"));
        assert!(scorecard.contains("Modern/Fluent"));
        assert!(scorecard.contains("Mica"));
        assert!(scorecard.contains("overall: 100.0%"));
        println!("{}", scorecard);
    }

    #[test]
    fn loads_all_12_mona_lisa_golden_draw_bundles_and_scores_100_percent() {
        let dir = default_golden_draws_dir();
        let bundles = load_all_golden_bundles(&dir)
            .expect("should load all 12 tooling/golden-draws/*.json bundles");
        assert_eq!(bundles.len(), 12);

        let mut total_states = 0usize;
        let mut total_calls = 0usize;
        let suite = DesktopParitySuite::new();
        let w = 640;
        let h = 480;
        let mut combined_reports = Vec::new();

        for (edition, bundle) in ALL_EDITIONS.iter().copied().zip(bundles.iter()) {
            assert_eq!(bundle.edition, edition.slug());
            assert_eq!(bundle.states.len(), 22);
            total_states += bundle.states.len();
            total_calls += bundle.total_calls;

            let diff = diff_edition_draw_bundles(edition, bundle, bundle);
            assert!(
                diff.theme_violations.is_empty(),
                "{} golden bundle should satisfy graphical theme invariants, got {:?}",
                edition.slug(),
                diff.theme_violations
            );
            assert!(
                (diff.overall_draw_parity_pct - 100.0).abs() < 1e-6,
                "{} self-diff should be 100.0%, got {}",
                edition.slug(),
                diff.overall_draw_parity_pct
            );

            let frame = make_synthetic_desktop(w, h, edition);
            let layout = SceneLayout::desktop_only(w, h, edition);
            let interactions = InteractionAuditReport::all_passed(edition);
            combined_reports.push(suite.evaluate_edition_with_draws(
                edition,
                &frame,
                Some(&frame),
                w,
                h,
                &layout,
                interactions,
                Some(diff),
            ));
        }

        assert_eq!(total_states, 264);
        assert_eq!(total_calls, 6482);

        let summary = DesktopParitySuite::aggregate(combined_reports);
        let scorecard = format_scorecard(&summary);
        assert!(scorecard.contains("Draw Calls: 100.0%"));
        assert!(scorecard.contains("UxTheme 100.0%"));
        assert!(scorecard.contains("DwmApi 100.0%"));
        println!("{}", scorecard);
    }

    #[test]
    fn draw_call_diff_catches_xp_classic_fallback_and_start_hover_regression() {
        let dir = default_golden_draws_dir();
        let golden_xp = load_golden_edition_bundle(&dir, DesktopEdition::WinXp)
            .expect("should load winxp.json golden draw bundle");

        // 1. Simulate Classic fallback: strip UxTheme calls and set uses_uxtheme = false.
        let mut classic_cand = golden_xp.clone();
        classic_cand.metrics.uses_uxtheme = false;
        for st in &mut classic_cand.states {
            st.calls.retain(|c| c.layer != DrawLayer::UxTheme);
            st.call_count = st.calls.len();
        }
        let classic_diff =
            diff_edition_draw_bundles(DesktopEdition::WinXp, &golden_xp, &classic_cand);
        assert!(
            !classic_diff.theme_violations.is_empty(),
            "stripping UxTheme on XP must flag a theme violation"
        );
        assert!(
            classic_diff.overall_draw_parity_pct < 60.0,
            "XP Classic fallback draw parity should drop sharply, got {:.1}%",
            classic_diff.overall_draw_parity_pct
        );

        // 2. Simulate Start hover regression: revert state_id 2 -> 1 and shift Start rect by 4px.
        let mut hover_cand = golden_xp.clone();
        let hover_st = hover_cand
            .states
            .iter_mut()
            .find(|s| s.state == "taskbar_start_hover")
            .expect("winxp must have taskbar_start_hover state");
        for c in &mut hover_st.calls {
            if c.layer == DrawLayer::UxTheme
                && c.api == "DrawThemeBackground"
                && c.theme_class.as_deref() == Some("Start")
            {
                c.state_id = Some(1);
                if let Some(ref mut r) = c.rect {
                    r[3] -= 4;
                }
            }
        }
        let hover_golden = golden_xp
            .states
            .iter()
            .find(|s| s.state == "taskbar_start_hover")
            .unwrap();
        let st_diff = diff_draw_traces(hover_golden, hover_st);
        assert!(st_diff.parity_pct < 100.0);
        assert!(st_diff
            .mismatches
            .iter()
            .any(|m| m.kind == DrawCallMismatchKind::PartStateMismatch));
        assert!(st_diff
            .mismatches
            .iter()
            .any(|m| m.kind == DrawCallMismatchKind::RectMismatch));
    }

    #[test]
    fn catches_start_menu_taskbar_overlap_geometry_and_pixels() {
        let w = 640;
        let h = 480;
        let before = make_synthetic_desktop(w, h, DesktopEdition::Win7);
        let mut after = before.clone();
        let taskbar_y = h - DesktopEdition::Win7.chrome_metrics().taskbar_height;

        // Draw Start Menu overlapping 3px into the taskbar (y = taskbar_y..taskbar_y + 3).
        let menu_geom = RectU32::new(0, taskbar_y - 260, 260, 260);
        fill_rect(
            &mut after,
            w,
            h,
            RectU32::new(0, taskbar_y - 260, 260, 263),
            [245, 248, 252, 255],
        );

        let layout = SceneLayout::with_start_menu(w, h, DesktopEdition::Win7, menu_geom);
        let findings = detect_visual_weirdness_with_layout(
            &after,
            w,
            h,
            DesktopEdition::Win7,
            &layout,
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::StartMenuOverlapsTaskbar),
            "single-frame detector must catch Start Menu taskbar overlap, got {:?}",
            findings
        );

        let delta_finding = check_start_menu_taskbar_overlap_delta(
            &before,
            &after,
            w,
            h,
            DesktopEdition::Win7,
            menu_geom,
        )
        .expect("two-frame delta detector must catch Start Menu taskbar overlap");
        assert_eq!(delta_finding.kind, WeirdnessKind::StartMenuOverlapsTaskbar);
        assert!(delta_finding.message.contains("3 row(s)"));
    }

    #[test]
    fn catches_start_menu_mfu_over_bold_and_subtitle_crowding() {
        let w = 800;
        let h = 600;
        let mut frame = make_synthetic_desktop(w, h, DesktopEdition::Win7);
        let taskbar_y = h - DesktopEdition::Win7.chrome_metrics().taskbar_height;
        let menu = RectU32::new(0, taskbar_y - 440, 406, 440);
        // White left MFU column + dark right column.
        fill_rect(&mut frame, w, h, menu, [252, 252, 252, 255]);

        // Draw overly heavy solid-ink faux-bold MFU rows (high ink density & wide stroke runs).
        for row in 0..4u32 {
            let ry = menu.y + 24 + row * 34;
            fill_rect(&mut frame, w, h, RectU32::new(menu.x + 56, ry, 110, 9), [20, 20, 20, 255]);
            // Crowded 2nd subtitle line right underneath in the same row slot.
            fill_rect(
                &mut frame,
                w,
                h,
                RectU32::new(menu.x + 56, ry + 12, 84, 7),
                [60, 60, 60, 255],
            );
        }

        let layout = SceneLayout::with_start_menu(w, h, DesktopEdition::Win7, menu);
        let findings = detect_visual_weirdness_with_layout(
            &frame,
            w,
            h,
            DesktopEdition::Win7,
            &layout,
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::StartMenuMfuOverBold),
            "expected StartMenuMfuOverBold, got {:?}",
            findings
        );
    }

    #[test]
    fn catches_fallback_1bit_cursor_vs_smooth_aero_cursor() {
        let w = 320;
        let h = 240;
        let before = make_synthetic_desktop(w, h, DesktopEdition::Win7);

        // 1. Unaliased 1-bit hardcoded fallback cursor: only pure black + pure white pixels.
        let mut fallback = before.clone();
        fill_rect(&mut fallback, w, h, RectU32::new(100, 100, 12, 16), [0, 0, 0, 255]);
        fill_rect(&mut fallback, w, h, RectU32::new(101, 101, 10, 14), [255, 255, 255, 255]);
        let bad = detect_cursor_sprite_quality(
            &before,
            &fallback,
            w,
            h,
            100,
            100,
            DesktopEdition::Win7,
        );
        assert!(
            bad.as_ref()
                .map(|f| f.kind == WeirdnessKind::FallbackCursorSprite)
                .unwrap_or(false),
            "1-bit cursor on Win7 should trigger FallbackCursorSprite, got {:?}",
            bad
        );

        // 2. Real Aero cursor with smooth alpha drop shadow around the arrow.
        let mut aero = fallback.clone();
        fill_rect(&mut aero, w, h, RectU32::new(112, 102, 3, 15), [18, 56, 98, 255]);
        let good = detect_cursor_sprite_quality(
            &before,
            &aero,
            w,
            h,
            100,
            100,
            DesktopEdition::Win7,
        );
        assert!(
            good.is_none(),
            "smooth Aero cursor with alpha shadow should pass, got {:?}",
            good
        );
    }

    #[test]
    fn catches_harsh_explorer_sidebar_divider_and_icon_text_misalignment() {
        let w = 800;
        let h = 600;
        let mut frame = make_synthetic_desktop(w, h, DesktopEdition::Win7);
        let win = RectU32::new(60, 40, 680, 440);
        let sb_w = 190u32;

        // Window frame + white Explorer interior.
        fill_rect(&mut frame, w, h, win, [50, 96, 148, 255]);
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(win.x + 2, win.y + 30, win.width - 4, win.height - 32),
            [250, 252, 255, 255],
        );

        // Harsh near-black vertical divider at x = win.x + sb_w.
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(win.x + sb_w, win.y + 96, 1, 310),
            [24, 24, 24, 255],
        );

        // Misaligned sidebar rows: 16x16 icon at y..y+16, text drawn 6px lower.
        for row in 0..3u32 {
            let ry = win.y + 120 + row * 32;
            fill_rect(&mut frame, w, h, RectU32::new(win.x + 18, ry, 16, 16), [40, 120, 210, 255]);
            fill_rect(&mut frame, w, h, RectU32::new(win.x + 48, ry + 12, 80, 6), [20, 20, 20, 255]);
        }

        let layout = SceneLayout::with_explorer(w, h, DesktopEdition::Win7, win, sb_w);
        let findings = detect_visual_weirdness_with_layout(
            &frame,
            w,
            h,
            DesktopEdition::Win7,
            &layout,
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::HarshExplorerSidebarDivider),
            "expected HarshExplorerSidebarDivider, got {:?}",
            findings
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::ExplorerIconTextMisaligned),
            "expected ExplorerIconTextMisaligned, got {:?}",
            findings
        );
    }

    #[test]
    fn catches_duplicate_icon_hashes() {
        let folder_hash = fnv1a_64(b"generic-folder-png");
        let cmd_hash = fnv1a_64(b"generic-cmd-png");
        let findings = audit_icon_distinctness(&[
            ("folder", folder_hash),
            ("Favorites", folder_hash),
            ("Libraries", fnv1a_64(b"libraries-unique")),
            ("cmd", cmd_hash),
            ("Task Manager", cmd_hash),
        ]);
        assert_eq!(findings.len(), 2);
        assert!(findings
            .iter()
            .all(|f| f.kind == WeirdnessKind::DuplicateIconHash));
    }

    #[test]
    fn catches_off_center_tray_icons_and_low_contrast_clock() {
        let w = 640;
        let h = 480;
        let mut frame = make_synthetic_desktop(w, h, DesktopEdition::Win7);
        let tray = system_tray_rect(w, h, DesktopEdition::Win7);
        // Clear centered tray icon and draw an off-center icon pushed near the top of the tray.
        fill_rect(&mut frame, w, h, tray, [32, 62, 98, 255]);
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(tray.x + 14, tray.y + 3, 12, 10),
            [240, 240, 240, 255],
        );
        // Draw low-contrast clock text touching the right edge (0px margin).
        fill_rect(
            &mut frame,
            w,
            h,
            RectU32::new(w - 28, tray.y + 15, 28, 10),
            [52, 82, 118, 255],
        );

        let findings = detect_visual_weirdness(&frame, w, h, DesktopEdition::Win7);
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::NonCenteredTrayIcons),
            "expected NonCenteredTrayIcons for >2px offset, got {:?}",
            findings
        );
        assert!(
            findings
                .iter()
                .any(|f| f.kind == WeirdnessKind::TaskbarClockMarginOrContrast),
            "expected TaskbarClockMarginOrContrast, got {:?}",
            findings
        );
    }

    #[test]
    fn computes_real_ref_similarity_scores() {
        let frame_a = make_synthetic_desktop(640, 480, DesktopEdition::WinXp);
        let frame_b = make_synthetic_desktop(800, 600, DesktopEdition::WinXp);
        let sim = compute_real_ref_similarity(
            &frame_a,
            640,
            480,
            &frame_b,
            800,
            600,
            DesktopEdition::WinXp,
            PathBuf::from("/tmp/real-ref-winxp.png"),
        );
        assert!(
            sim.overall_similarity_pct > 90.0,
            "same-edition frames at different resolutions should score >90%, got {:.2}%",
            sim.overall_similarity_pct
        );
        assert!(sim.taskbar_band_pct > 90.0);
        assert!(sim.chrome_luminance_pct > 90.0);
    }
}
