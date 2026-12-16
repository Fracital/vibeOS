//! Reassembled Windows DWM compositor, IDA-verified shell draw routines,
//! and per-edition C11-to-Rust DWM / win32k compositors (Win 3.1 through Win 11).

#![forbid(unsafe_code)]

pub mod compositor;
pub mod ida_draw_routines;

pub mod win10;
pub mod win11;
pub mod win2k;
pub mod win31;
pub mod win7;
pub mod win81;
pub mod win95;
pub mod win98;
pub mod winvista;
pub mod winxp;

#[cfg(test)]
mod parity_suite;

pub const UNIFIED_SPLIT_TOLERANCE_PX: i32 = 8;
pub const UNIFIED_MIN_SHARED_SPAN_PX: i32 = 32;

/// Windows edition selector for `DwmCompositorEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DwmEdition {
    Win31,
    Win95,
    Win98,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl DwmEdition {
    pub fn from_edition_name(name: &str) -> Self {
        let lower = name.trim().to_ascii_lowercase();
        if lower.contains("win11") || lower.contains("tiny11") || lower.contains("11") {
            Self::Win11
        } else if lower.contains("win10") || lower.contains("tiny10") || lower.contains("10") {
            Self::Win10
        } else if lower.contains("win81") || lower.contains("8.1") || lower.contains("win8") {
            Self::Win81
        } else if lower.contains("win7") || lower.contains("tiny7") {
            Self::Win7
        } else if lower.contains("vista") {
            Self::WinVista
        } else if lower.contains("winxp") || lower.contains("xp") {
            Self::WinXp
        } else if lower.contains("win2k") || lower.contains("2000") {
            Self::Win2k
        } else if lower.contains("win98") || lower.contains("winme") || lower.contains("98") {
            Self::Win98
        } else if lower.contains("win95") || lower.contains("nt4") || lower.contains("95") {
            Self::Win95
        } else if lower.contains("win3") || lower.contains("3.1") {
            Self::Win31
        } else {
            Self::Win10
        }
    }
}

/// Axis-aligned desktop rectangle in physical client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct UnifiedRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl UnifiedRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }
}

/// Orientation of a shared split-screen border between two adjacent windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UnifiedSplitAxis {
    Vertical,
    Horizontal,
}

/// Window edge being resized.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UnifiedResizeEdge {
    Left,
    Right,
    Top,
    Bottom,
}

/// Snapshot of a visible top-level window passed into `DwmCompositorEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnifiedWindowEntry {
    pub id: u32,
    pub rect: UnifiedRect,
    pub min_width: i32,
    pub min_height: i32,
    pub visible: bool,
    pub minimized: bool,
    pub maximized: bool,
}

/// Detected pair of adjacent windows sharing a split-screen divider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnifiedSplitPair {
    pub primary_id: u32,
    pub partner_id: u32,
    pub axis: UnifiedSplitAxis,
    pub divider_pos: i32,
    pub span_start: i32,
    pub span_end: i32,
    pub pill_rect: UnifiedRect,
}

/// Edition-accurate window frame metrics returned by `DwmCompositorEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnifiedFrameMetrics {
    pub edition: DwmEdition,
    pub caption_height_px: i32,
    pub border_width_px: i32,
    pub corner_radius_px: i32,
    pub divider_thickness_px: i32,
    pub divider_color_rgb: u32,
    pub supports_quadrant_snap: bool,
    pub supports_aero_glass: bool,
    pub opaque_black_maximized: bool,
}

/// Unified Windows DWM / win32k compositor delegating to the 10 per-edition ports.
#[derive(Debug, Clone, Copy)]
pub struct DwmCompositorEngine {
    pub edition: DwmEdition,
    pub workarea: UnifiedRect,
}

impl DwmCompositorEngine {
    pub const fn new(edition: DwmEdition, workarea: UnifiedRect) -> Self {
        Self { edition, workarea }
    }

    /// Return authentic frame and split-divider metrics for the active Windows edition.
    pub fn frame_metrics(&self, maximized: bool) -> UnifiedFrameMetrics {
        match self.edition {
            DwmEdition::Win11 => {
                let m = win11::Win11FrameMetrics::for_window(maximized, win11::Win11BackdropKind::Mica);
                UnifiedFrameMetrics {
                    edition: self.edition,
                    caption_height_px: m.titlebar_height_px,
                    border_width_px: 1,
                    corner_radius_px: m.corner_radius_px,
                    divider_thickness_px: win11::WIN11_DIVIDER_PILL_THICKNESS_PX,
                    divider_color_rgb: 0x0067C0,
                    supports_quadrant_snap: true,
                    supports_aero_glass: false,
                    opaque_black_maximized: false,
                }
            }
            DwmEdition::Win10 => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 32,
                border_width_px: 1,
                corner_radius_px: 0,
                divider_thickness_px: 4,
                divider_color_rgb: 0x0078D7,
                supports_quadrant_snap: true,
                supports_aero_glass: false,
                opaque_black_maximized: false,
            },
            DwmEdition::Win81 => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 30,
                border_width_px: 1,
                corner_radius_px: 0,
                divider_thickness_px: 6,
                divider_color_rgb: 0x1F1F1F,
                supports_quadrant_snap: false,
                supports_aero_glass: false,
                opaque_black_maximized: false,
            },
            DwmEdition::Win7 => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 30,
                border_width_px: 8,
                corner_radius_px: if maximized { 0 } else { 8 },
                divider_thickness_px: 4,
                divider_color_rgb: 0x4580C4,
                supports_quadrant_snap: false,
                supports_aero_glass: true,
                opaque_black_maximized: false,
            },
            DwmEdition::WinVista => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 30,
                border_width_px: 8,
                corner_radius_px: if maximized { 0 } else { 8 },
                divider_thickness_px: 4,
                divider_color_rgb: 0x2F5E94,
                supports_quadrant_snap: false,
                supports_aero_glass: true,
                opaque_black_maximized: true,
            },
            DwmEdition::WinXp => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 26,
                border_width_px: 4,
                corner_radius_px: if maximized { 0 } else { 6 },
                divider_thickness_px: 4,
                divider_color_rgb: 0x0054E3,
                supports_quadrant_snap: false,
                supports_aero_glass: false,
                opaque_black_maximized: false,
            },
            DwmEdition::Win2k | DwmEdition::Win98 | DwmEdition::Win95 => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 18,
                border_width_px: 4,
                corner_radius_px: 0,
                divider_thickness_px: 4,
                divider_color_rgb: 0x000080,
                supports_quadrant_snap: false,
                supports_aero_glass: false,
                opaque_black_maximized: false,
            },
            DwmEdition::Win31 => UnifiedFrameMetrics {
                edition: self.edition,
                caption_height_px: 19,
                border_width_px: 3,
                corner_radius_px: 0,
                divider_thickness_px: 4,
                divider_color_rgb: 0x000080,
                supports_quadrant_snap: false,
                supports_aero_glass: false,
                opaque_black_maximized: false,
            },
        }
    }

    /// Detect all pairs of visible non-minimized, non-maximized windows sharing an
    /// adjacent vertical or horizontal border within `UNIFIED_SPLIT_TOLERANCE_PX` (8px).
    pub fn detect_split_pairs(&self, windows: &[UnifiedWindowEntry]) -> Vec<UnifiedSplitPair> {
        let mut pairs = Vec::new();
        let thick = self.frame_metrics(false).divider_thickness_px.max(4);
        for i in 0..windows.len() {
            let a = windows[i];
            if !a.visible || a.minimized || a.maximized {
                continue;
            }
            for b in windows.iter().skip(i + 1).copied() {
                if !b.visible || b.minimized || b.maximized {
                    continue;
                }
                if let Some(p) = Self::check_pair(a, b, thick) {
                    pairs.push(p);
                } else if let Some(p) = Self::check_pair(b, a, thick) {
                    pairs.push(p);
                }
            }
        }
        pairs
    }

    fn check_pair(
        a: UnifiedWindowEntry,
        b: UnifiedWindowEntry,
        thick: i32,
    ) -> Option<UnifiedSplitPair> {
        let v_top = a.rect.y.max(b.rect.y);
        let v_bot = a.rect.bottom().min(b.rect.bottom());
        if v_bot - v_top >= UNIFIED_MIN_SHARED_SPAN_PX
            && (a.rect.right() - b.rect.x).abs() <= UNIFIED_SPLIT_TOLERANCE_PX
        {
            let div_x = (a.rect.right() + b.rect.x) / 2;
            let mid_y = (v_top + v_bot) / 2;
            let pill_h = 48.min((v_bot - v_top - 8).max(16));
            return Some(UnifiedSplitPair {
                primary_id: a.id,
                partner_id: b.id,
                axis: UnifiedSplitAxis::Vertical,
                divider_pos: div_x,
                span_start: v_top,
                span_end: v_bot,
                pill_rect: UnifiedRect::new(div_x - thick / 2, mid_y - pill_h / 2, thick, pill_h),
            });
        }

        let h_left = a.rect.x.max(b.rect.x);
        let h_right = a.rect.right().min(b.rect.right());
        if h_right - h_left >= UNIFIED_MIN_SHARED_SPAN_PX
            && (a.rect.bottom() - b.rect.y).abs() <= UNIFIED_SPLIT_TOLERANCE_PX
        {
            let div_y = (a.rect.bottom() + b.rect.y) / 2;
            let mid_x = (h_left + h_right) / 2;
            let pill_w = 48.min((h_right - h_left - 8).max(16));
            return Some(UnifiedSplitPair {
                primary_id: a.id,
                partner_id: b.id,
                axis: UnifiedSplitAxis::Horizontal,
                divider_pos: div_y,
                span_start: h_left,
                span_end: h_right,
                pill_rect: UnifiedRect::new(mid_x - pill_w / 2, div_y - thick / 2, pill_w, thick),
            });
        }

        None
    }

    /// Find the split-screen partner whose opposite edge touches `resizing_id`'s `edge`
    /// within `<= 8px`, so dragging that border resizes BOTH windows in lockstep.
    pub fn find_partner_for_resize(
        &self,
        windows: &[UnifiedWindowEntry],
        resizing_id: u32,
        edge: UnifiedResizeEdge,
    ) -> Option<UnifiedSplitPair> {
        for pair in self.detect_split_pairs(windows) {
            match (pair.axis, edge) {
                (UnifiedSplitAxis::Vertical, UnifiedResizeEdge::Right)
                    if pair.primary_id == resizing_id =>
                {
                    return Some(pair);
                }
                (UnifiedSplitAxis::Vertical, UnifiedResizeEdge::Left)
                    if pair.partner_id == resizing_id =>
                {
                    return Some(pair);
                }
                (UnifiedSplitAxis::Horizontal, UnifiedResizeEdge::Bottom)
                    if pair.primary_id == resizing_id =>
                {
                    return Some(pair);
                }
                (UnifiedSplitAxis::Horizontal, UnifiedResizeEdge::Top)
                    if pair.partner_id == resizing_id =>
                {
                    return Some(pair);
                }
                _ => {}
            }
        }
        None
    }

    /// Compute lockstep resized rectangles `(primary_rect, partner_rect)` for a
    /// synchronized divider drag at `target_divider_pos`, clamped to each window's
    /// `min_width`/`min_height` and `self.workarea` with zero gap and zero overlap.
    pub fn compute_synchronized_resize(
        &self,
        pair: UnifiedSplitPair,
        windows: &[UnifiedWindowEntry],
        target_divider_pos: i32,
    ) -> Option<(UnifiedRect, UnifiedRect, i32)> {
        let a = windows.iter().copied().find(|w| w.id == pair.primary_id)?;
        let b = windows.iter().copied().find(|w| w.id == pair.partner_id)?;
        let wa = self.workarea;
        match pair.axis {
            UnifiedSplitAxis::Vertical => {
                let b_right = b.rect.right().min(wa.right());
                let lo = (a.rect.x + a.min_width).max(wa.x);
                let hi = b_right - b.min_width;
                if lo > hi {
                    return None;
                }
                let next_x = target_divider_pos.clamp(lo, hi);
                let next_a = UnifiedRect::new(a.rect.x, a.rect.y, next_x - a.rect.x, a.rect.h);
                let next_b = UnifiedRect::new(next_x, b.rect.y, b_right - next_x, b.rect.h);
                Some((next_a, next_b, next_x))
            }
            UnifiedSplitAxis::Horizontal => {
                let b_bottom = b.rect.bottom().min(wa.bottom());
                let lo = (a.rect.y + a.min_height).max(wa.y);
                let hi = b_bottom - b.min_height;
                if lo > hi {
                    return None;
                }
                let next_y = target_divider_pos.clamp(lo, hi);
                let next_a = UnifiedRect::new(a.rect.x, a.rect.y, a.rect.w, next_y - a.rect.y);
                let next_b = UnifiedRect::new(b.rect.x, next_y, b.rect.w, b_bottom - next_y);
                Some((next_a, next_b, next_y))
            }
        }
    }

    /// Magnetically dock a moved/resized window's borders flush against any adjacent
    /// visible peer window's opposite border when within `<= 8px`.
    pub fn magnetic_dock_rect(
        &self,
        moving_id: u32,
        mut candidate: UnifiedRect,
        windows: &[UnifiedWindowEntry],
    ) -> UnifiedRect {
        let wa = self.workarea;
        for other in windows.iter().copied() {
            if other.id == moving_id || !other.visible || other.minimized || other.maximized {
                continue;
            }
            let v_overlap =
                candidate.bottom().min(other.rect.bottom()) - candidate.y.max(other.rect.y);
            if v_overlap >= UNIFIED_MIN_SHARED_SPAN_PX {
                if (candidate.right() - other.rect.x).abs() <= UNIFIED_SPLIT_TOLERANCE_PX {
                    candidate.x = (other.rect.x - candidate.w).max(wa.x);
                } else if (candidate.x - other.rect.right()).abs() <= UNIFIED_SPLIT_TOLERANCE_PX {
                    candidate.x = other.rect.right().min((wa.right() - candidate.w).max(wa.x));
                }
            }
            let h_overlap =
                candidate.right().min(other.rect.right()) - candidate.x.max(other.rect.x);
            if h_overlap >= UNIFIED_MIN_SHARED_SPAN_PX {
                if (candidate.bottom() - other.rect.y).abs() <= UNIFIED_SPLIT_TOLERANCE_PX {
                    candidate.y = (other.rect.y - candidate.h).max(wa.y);
                } else if (candidate.y - other.rect.bottom()).abs() <= UNIFIED_SPLIT_TOLERANCE_PX {
                    candidate.y = other.rect.bottom().min((wa.bottom() - candidate.h).max(wa.y));
                }
            }
        }
        candidate
    }
}

#[cfg(test)]
mod unified_tests {
    use super::*;

    #[test]
    fn unified_engine_detects_split_pair_and_resizes_both_windows_in_lockstep() {
        let wa = UnifiedRect::new(0, 0, 1200, 720);
        let engine = DwmCompositorEngine::new(DwmEdition::Win11, wa);
        let wins = [
            UnifiedWindowEntry {
                id: 1,
                rect: UnifiedRect::new(0, 0, 600, 720),
                min_width: 240,
                min_height: 160,
                visible: true,
                minimized: false,
                maximized: false,
            },
            UnifiedWindowEntry {
                id: 2,
                rect: UnifiedRect::new(600, 0, 600, 720),
                min_width: 240,
                min_height: 160,
                visible: true,
                minimized: false,
                maximized: false,
            },
        ];

        let pair = engine
            .find_partner_for_resize(&wins, 1, UnifiedResizeEdge::Right)
            .expect("expected split partner on right edge");
        assert_eq!(pair.primary_id, 1);
        assert_eq!(pair.partner_id, 2);

        let (a, b, div_x) = engine.compute_synchronized_resize(pair, &wins, 740).unwrap();
        assert_eq!(div_x, 740);
        assert_eq!(a, UnifiedRect::new(0, 0, 740, 720));
        assert_eq!(b, UnifiedRect::new(740, 0, 460, 720));
        assert_eq!(a.right(), b.x);
    }

    #[test]
    fn unified_engine_magnetic_docks_adjacent_window_within_8px() {
        let wa = UnifiedRect::new(0, 0, 1200, 720);
        let engine = DwmCompositorEngine::new(DwmEdition::Win10, wa);
        let wins = [UnifiedWindowEntry {
            id: 2,
            rect: UnifiedRect::new(600, 0, 600, 720),
            min_width: 240,
            min_height: 160,
            visible: true,
            minimized: false,
            maximized: false,
        }];
        let docked = engine.magnetic_dock_rect(1, UnifiedRect::new(95, 0, 500, 720), &wins);
        assert_eq!(docked.right(), 600);
    }
}
