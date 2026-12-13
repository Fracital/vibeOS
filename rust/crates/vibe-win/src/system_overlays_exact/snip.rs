//! Authentic Windows Snipping Tool / Screen Snip Overlay (`Win+Shift+S`).
//!
//! Captures a frozen desktop snapshot, renders a dimmed fullscreen overlay with
//! the centered top toolbar (`Rectangular Snip`, `Freeform Snip`, `Window Snip`,
//! `Fullscreen Snip`, `Close`), supports drag-rect / freeform / window /
//! fullscreen selection, crops the exact RGBA region, and pushes the capture
//! directly into `ClipboardEmojiOverlay`.

use super::clipboard_emoji::ClipboardEmojiOverlay;
use super::types::{OverlayLayoutBox, Rect, RgbaSurface, WindowsEdition};

/// Capture mode selectable from the top Screen Snip toolbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnipMode {
    Rectangular,
    Freeform,
    Window,
    Fullscreen,
}

/// Lifecycle phase of the Screen Snip overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnipPhase {
    Inactive,
    Selecting,
    Dragging,
    Captured,
    Cancelled,
}

/// Captured RGBA region produced by completing a snip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnipCaptureResult {
    pub mode: SnipMode,
    pub region: Rect,
    pub surface: RgbaSurface,
}

/// Screen Snip (`Win+Shift+S`) fullscreen overlay state.
#[derive(Debug, Clone)]
pub struct ScreenSnipOverlay {
    pub edition: WindowsEdition,
    pub phase: SnipPhase,
    pub mode: SnipMode,
    pub dim_alpha: u8,
    pub frozen_desktop: Option<RgbaSurface>,
    pub window_rects: Vec<Rect>,
    pub hovered_window: Option<Rect>,
    pub drag_start: Option<(i32, i32)>,
    pub drag_current: Option<(i32, i32)>,
    pub freeform_points: Vec<(i32, i32)>,
    pub last_capture: Option<SnipCaptureResult>,
}

impl ScreenSnipOverlay {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            phase: SnipPhase::Inactive,
            mode: SnipMode::Rectangular,
            dim_alpha: 128,
            frozen_desktop: None,
            window_rects: Vec::new(),
            hovered_window: None,
            drag_start: None,
            drag_current: None,
            freeform_points: Vec::new(),
            last_capture: None,
        }
    }

    pub fn is_active(&self) -> bool {
        matches!(self.phase, SnipPhase::Selecting | SnipPhase::Dragging)
    }

    /// Activates `Win+Shift+S` with a frozen desktop framebuffer and optional window bounds.
    pub fn activate(&mut self, desktop: RgbaSurface, window_rects: Vec<Rect>) {
        self.frozen_desktop = Some(desktop);
        self.window_rects = window_rects;
        self.hovered_window = None;
        self.drag_start = None;
        self.drag_current = None;
        self.freeform_points.clear();
        self.last_capture = None;
        self.mode = SnipMode::Rectangular;
        self.phase = SnipPhase::Selecting;
    }

    /// Switches capture mode from the top toolbar.
    pub fn set_mode(&mut self, mode: SnipMode) {
        if !self.is_active() {
            return;
        }
        self.mode = mode;
        self.drag_start = None;
        self.drag_current = None;
        self.freeform_points.clear();
        self.phase = SnipPhase::Selecting;
    }

    /// Closes / cancels the snip overlay (`Close` toolbar button or `Escape`).
    pub fn cancel(&mut self) {
        self.phase = SnipPhase::Cancelled;
        self.drag_start = None;
        self.drag_current = None;
        self.freeform_points.clear();
        self.hovered_window = None;
    }

    /// Renders the dimmed fullscreen backdrop over the frozen desktop snapshot.
    pub fn render_dimmed_backdrop(&self) -> Option<RgbaSurface> {
        let desktop = self.frozen_desktop.as_ref()?;
        Some(desktop.dimmed(self.dim_alpha))
    }

    /// Begins a drag selection or triggers window/fullscreen capture at `(x, y)`.
    pub fn pointer_down(&mut self, x: i32, y: i32) {
        if self.phase != SnipPhase::Selecting {
            return;
        }
        match self.mode {
            SnipMode::Rectangular => {
                self.drag_start = Some((x, y));
                self.drag_current = Some((x, y));
                self.phase = SnipPhase::Dragging;
            }
            SnipMode::Freeform => {
                self.freeform_points.clear();
                self.freeform_points.push((x, y));
                self.drag_start = Some((x, y));
                self.drag_current = Some((x, y));
                self.phase = SnipPhase::Dragging;
            }
            SnipMode::Window => {
                self.hovered_window = self
                    .window_rects
                    .iter()
                    .copied()
                    .find(|r| r.contains(x, y));
            }
            SnipMode::Fullscreen => {}
        }
    }

    /// Updates pointer position during selection or hover.
    pub fn pointer_move(&mut self, x: i32, y: i32) {
        match self.phase {
            SnipPhase::Dragging => {
                self.drag_current = Some((x, y));
                if self.mode == SnipMode::Freeform {
                    self.freeform_points.push((x, y));
                }
            }
            SnipPhase::Selecting if self.mode == SnipMode::Window => {
                self.hovered_window = self
                    .window_rects
                    .iter()
                    .copied()
                    .find(|r| r.contains(x, y));
            }
            _ => {}
        }
    }

    /// Returns the currently active selection rectangle, if any.
    pub fn current_selection_rect(&self) -> Option<Rect> {
        match self.mode {
            SnipMode::Rectangular => {
                let (x0, y0) = self.drag_start?;
                let (x1, y1) = self.drag_current?;
                Some(Rect::from_points(x0, y0, x1, y1))
            }
            SnipMode::Freeform => {
                let &(first_x, first_y) = self.freeform_points.first()?;
                let mut min_x = first_x;
                let mut max_x = first_x;
                let mut min_y = first_y;
                let mut max_y = first_y;
                for &(px, py) in &self.freeform_points {
                    min_x = min_x.min(px);
                    max_x = max_x.max(px);
                    min_y = min_y.min(py);
                    max_y = max_y.max(py);
                }
                Some(Rect::from_points(min_x, min_y, max_x, max_y))
            }
            SnipMode::Window => self.hovered_window,
            SnipMode::Fullscreen => self
                .frozen_desktop
                .as_ref()
                .map(|d| Rect::new(0, 0, d.width as i32, d.height as i32)),
        }
    }

    /// Finishes selection at `(x, y)`, crops the exact RGBA region, and pushes it to Clipboard History.
    pub fn pointer_up_to_clipboard(
        &mut self,
        x: i32,
        y: i32,
        clipboard: &mut ClipboardEmojiOverlay,
        timestamp_ms: u64,
    ) -> Option<SnipCaptureResult> {
        if self.phase == SnipPhase::Dragging {
            self.pointer_move(x, y);
        } else if self.phase == SnipPhase::Selecting && self.mode == SnipMode::Window {
            self.hovered_window = self
                .window_rects
                .iter()
                .copied()
                .find(|r| r.contains(x, y));
        }

        let region = self.current_selection_rect()?;
        let desktop = self.frozen_desktop.as_ref()?;
        let cropped = desktop.crop(region)?;

        let bounds = Rect::new(0, 0, desktop.width as i32, desktop.height as i32);
        let clipped_region = region.intersect(bounds);
        let result = SnipCaptureResult {
            mode: self.mode,
            region: clipped_region,
            surface: cropped.clone(),
        };

        let label = format!(
            "Screen Snip ({}x{})",
            result.surface.width, result.surface.height
        );
        clipboard.push_image(label, cropped, timestamp_ms);

        self.last_capture = Some(result.clone());
        self.phase = SnipPhase::Captured;
        Some(result)
    }

    /// Triggers an immediate Fullscreen Snip and pushes the full desktop RGBA buffer to Clipboard History.
    pub fn capture_fullscreen_to_clipboard(
        &mut self,
        clipboard: &mut ClipboardEmojiOverlay,
        timestamp_ms: u64,
    ) -> Option<SnipCaptureResult> {
        if !self.is_active() {
            return None;
        }
        self.mode = SnipMode::Fullscreen;
        self.pointer_up_to_clipboard(0, 0, clipboard, timestamp_ms)
    }

    /// Computes layout boxes for the centered top Screen Snip toolbar.
    pub fn toolbar_boxes(&self, viewport: Rect) -> Vec<OverlayLayoutBox> {
        if !self.is_active() {
            return Vec::new();
        }
        let buttons = [
            ("snip_rect", "Rectangular Snip", Some(SnipMode::Rectangular)),
            ("snip_freeform", "Freeform Snip", Some(SnipMode::Freeform)),
            ("snip_window", "Window Snip", Some(SnipMode::Window)),
            ("snip_full", "Fullscreen Snip", Some(SnipMode::Fullscreen)),
            ("snip_close", "Close", None),
        ];
        let btn_w = 44;
        let btn_h = 36;
        let gap = 4;
        let total_w = (buttons.len() as i32) * btn_w + ((buttons.len() as i32 - 1) * gap);
        let start_x = viewport.x + (viewport.width - total_w) / 2;
        let y = viewport.y + 12;

        buttons
            .iter()
            .enumerate()
            .map(|(i, (id, label, mode))| {
                let x = start_x + (i as i32) * (btn_w + gap);
                OverlayLayoutBox::new(
                    *id,
                    *label,
                    Rect::new(x, y, btn_w, btn_h),
                    true,
                    mode.map(|m| m == self.mode).unwrap_or(false),
                )
            })
            .collect()
    }
}
