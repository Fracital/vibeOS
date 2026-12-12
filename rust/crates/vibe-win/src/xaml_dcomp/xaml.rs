//! `Windows.UI.Xaml.dll` / `Microsoft.UI.Xaml.dll` XAML Parser & Layout Engine.
//!
//! Provides:
//! - Zero-dependency XML parser building [`XamlNode`] trees (`Grid`,
//!   `StackPanel`, `Border`, `TextBlock`, `Button`, `Image`, `ScrollViewer`,
//!   `ListView`, `ToggleSwitch`).
//! - 2-pass `measure(avail_w, avail_h)` + `arrange(rect)` layout engine.
//! - [`ResourceDictionary`] theme lookup (`Light`, `Dark`, `HighContrast`
//!   Windows 11 Fluent Design tokens).
//! - `VisualTree` -> [`DCompVisual`] emitter via [`emit_to_dcomp`].

use std::collections::BTreeMap;

use super::dcomp::{
    DCompBrush, DCompDevice, RectF, Rgba32, RoundedRectClip, TextOverlay, VisualId,
};

/// Active Windows 11 theme mode for Fluent token resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ThemeMode {
    Light,
    #[default]
    Dark,
    HighContrast,
}

/// Typed value stored in a [`ResourceDictionary`].
#[derive(Debug, Clone, PartialEq)]
pub enum ResourceValue {
    Color(Rgba32),
    Thickness(Thickness),
    Scalar(f32),
    Text(String),
}

/// XAML `ResourceDictionary` supporting `{ThemeResource}` and `{StaticResource}` lookup.
#[derive(Debug, Clone)]
pub struct ResourceDictionary {
    pub theme: ThemeMode,
    entries: BTreeMap<String, ResourceValue>,
}

impl Default for ResourceDictionary {
    fn default() -> Self {
        Self::fluent_win11(ThemeMode::Dark)
    }
}

impl ResourceDictionary {
    pub fn new(theme: ThemeMode) -> Self {
        Self {
            theme,
            entries: BTreeMap::new(),
        }
    }

    /// Standard Windows 11 Fluent Design System theme tokens.
    pub fn fluent_win11(theme: ThemeMode) -> Self {
        let mut dict = Self::new(theme);
        match theme {
            ThemeMode::Dark => {
                dict.insert_color("SolidBackgroundFillColorBase", Rgba32::rgb(32, 32, 32));
                dict.insert_color("LayerFillColorDefault", Rgba32::new(58, 58, 58, 128));
                dict.insert_color("CardBackgroundFillColorDefault", Rgba32::new(255, 255, 255, 14));
                dict.insert_color("ControlFillColorDefault", Rgba32::new(255, 255, 255, 18));
                dict.insert_color("ControlFillColorSecondary", Rgba32::new(255, 255, 255, 26));
                dict.insert_color("ControlStrokeColorDefault", Rgba32::new(255, 255, 255, 24));
                dict.insert_color("SurfaceStrokeColorFlyout", Rgba32::new(0, 0, 0, 64));
                dict.insert_color("TextFillColorPrimary", Rgba32::rgb(255, 255, 255));
                dict.insert_color("TextFillColorSecondary", Rgba32::new(255, 255, 255, 197));
                dict.insert_color("TextFillColorDisabled", Rgba32::new(255, 255, 255, 92));
                dict.insert_color("AccentFillColorDefault", Rgba32::rgb(96, 205, 255));
                dict.insert_color("AccentTextFillColorPrimary", Rgba32::rgb(0, 0, 0));
                dict.insert_color("MicaBackdropTint", Rgba32::rgb(32, 32, 32));
                dict.insert_color("AcrylicBackdropTint", Rgba32::rgb(44, 44, 44));
                dict.insert_color("TaskbarBackgroundFill", Rgba32::new(28, 28, 28, 224));
            }
            ThemeMode::Light => {
                dict.insert_color("SolidBackgroundFillColorBase", Rgba32::rgb(243, 243, 243));
                dict.insert_color("LayerFillColorDefault", Rgba32::new(255, 255, 255, 178));
                dict.insert_color("CardBackgroundFillColorDefault", Rgba32::new(255, 255, 255, 190));
                dict.insert_color("ControlFillColorDefault", Rgba32::new(255, 255, 255, 180));
                dict.insert_color("ControlFillColorSecondary", Rgba32::new(249, 249, 249, 128));
                dict.insert_color("ControlStrokeColorDefault", Rgba32::new(0, 0, 0, 22));
                dict.insert_color("SurfaceStrokeColorFlyout", Rgba32::new(0, 0, 0, 24));
                dict.insert_color("TextFillColorPrimary", Rgba32::rgb(26, 26, 26));
                dict.insert_color("TextFillColorSecondary", Rgba32::new(0, 0, 0, 156));
                dict.insert_color("TextFillColorDisabled", Rgba32::new(0, 0, 0, 92));
                dict.insert_color("AccentFillColorDefault", Rgba32::rgb(0, 103, 192));
                dict.insert_color("AccentTextFillColorPrimary", Rgba32::rgb(255, 255, 255));
                dict.insert_color("MicaBackdropTint", Rgba32::rgb(243, 243, 243));
                dict.insert_color("AcrylicBackdropTint", Rgba32::rgb(252, 252, 252));
                dict.insert_color("TaskbarBackgroundFill", Rgba32::new(243, 243, 243, 224));
            }
            ThemeMode::HighContrast => {
                dict.insert_color("SolidBackgroundFillColorBase", Rgba32::BLACK);
                dict.insert_color("LayerFillColorDefault", Rgba32::BLACK);
                dict.insert_color("CardBackgroundFillColorDefault", Rgba32::BLACK);
                dict.insert_color("ControlFillColorDefault", Rgba32::BLACK);
                dict.insert_color("ControlFillColorSecondary", Rgba32::rgb(32, 32, 32));
                dict.insert_color("ControlStrokeColorDefault", Rgba32::WHITE);
                dict.insert_color("SurfaceStrokeColorFlyout", Rgba32::rgb(255, 255, 0));
                dict.insert_color("TextFillColorPrimary", Rgba32::WHITE);
                dict.insert_color("TextFillColorSecondary", Rgba32::rgb(255, 255, 0));
                dict.insert_color("TextFillColorDisabled", Rgba32::rgb(63, 255, 63));
                dict.insert_color("AccentFillColorDefault", Rgba32::rgb(26, 235, 255));
                dict.insert_color("AccentTextFillColorPrimary", Rgba32::BLACK);
                dict.insert_color("MicaBackdropTint", Rgba32::BLACK);
                dict.insert_color("AcrylicBackdropTint", Rgba32::BLACK);
                dict.insert_color("TaskbarBackgroundFill", Rgba32::BLACK);
            }
        }
        dict.insert_scalar("ControlCornerRadius", 4.0);
        dict.insert_scalar("OverlayCornerRadius", 8.0);
        dict
    }

    pub fn insert(&mut self, key: impl Into<String>, value: ResourceValue) {
        self.entries.insert(key.into(), value);
    }

    pub fn insert_color(&mut self, key: impl Into<String>, color: Rgba32) {
        self.entries.insert(key.into(), ResourceValue::Color(color));
    }

    pub fn insert_scalar(&mut self, key: impl Into<String>, val: f32) {
        self.entries.insert(key.into(), ResourceValue::Scalar(val));
    }

    pub fn get(&self, key: &str) -> Option<&ResourceValue> {
        self.entries.get(key)
    }

    pub fn get_color(&self, key: &str) -> Option<Rgba32> {
        match self.entries.get(key) {
            Some(ResourceValue::Color(c)) => Some(*c),
            _ => None,
        }
    }

    pub fn get_scalar(&self, key: &str) -> Option<f32> {
        match self.entries.get(key) {
            Some(ResourceValue::Scalar(v)) => Some(*v),
            _ => None,
        }
    }

    /// Resolve a markup extension like `{ThemeResource Key}` or `{StaticResource Key}`.
    pub fn resolve_markup<'a>(&'a self, raw: &'a str) -> Option<&'a ResourceValue> {
        let trimmed = raw.trim();
        let inner = trimmed.strip_prefix('{')?.strip_suffix('}')?.trim();
        let key = inner
            .strip_prefix("ThemeResource")
            .or_else(|| inner.strip_prefix("StaticResource"))?
            .trim();
        self.entries.get(key)
    }
}

/// Edge insets (margin or padding).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Thickness {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl Thickness {
    pub const ZERO: Self = Self { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 };

    pub const fn uniform(v: f32) -> Self {
        Self { left: v, top: v, right: v, bottom: v }
    }

    pub const fn new(left: f32, top: f32, right: f32, bottom: f32) -> Self {
        Self { left, top, right, bottom }
    }

    pub fn horizontal(&self) -> f32 {
        self.left + self.right
    }

    pub fn vertical(&self) -> f32 {
        self.top + self.bottom
    }

    pub fn parse(s: &str) -> Self {
        let parts: Vec<f32> = s
            .split(|c: char| c == ',' || c.is_ascii_whitespace())
            .filter(|p| !p.is_empty())
            .filter_map(|p| p.parse::<f32>().ok())
            .collect();
        match parts.as_slice() {
            [v] => Self::uniform(*v),
            [h, v] => Self::new(*h, *v, *h, *v),
            [l, t, r, b] => Self::new(*l, *t, *r, *b),
            _ => Self::ZERO,
        }
    }
}

/// Grid row/column sizing specification.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GridLength {
    Auto,
    Pixel(f32),
    Star(f32),
}

impl GridLength {
    pub fn parse(s: &str) -> Self {
        let t = s.trim();
        if t.eq_ignore_ascii_case("auto") {
            Self::Auto
        } else if let Some(prefix) = t.strip_suffix('*') {
            let weight = if prefix.trim().is_empty() {
                1.0
            } else {
                prefix.trim().parse::<f32>().unwrap_or(1.0).max(0.0)
            };
            Self::Star(weight)
        } else {
            Self::Pixel(t.parse::<f32>().unwrap_or(0.0).max(0.0))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Orientation {
    #[default]
    Vertical,
    Horizontal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum HorizontalAlignment {
    Left,
    Center,
    Right,
    #[default]
    Stretch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum VerticalAlignment {
    Top,
    Center,
    Bottom,
    #[default]
    Stretch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BackdropKind {
    #[default]
    None,
    Acrylic,
    Mica,
    MicaAlt,
}

/// Supported WinUI / XAML element types.
#[derive(Debug, Clone, PartialEq)]
pub enum XamlElementKind {
    Grid {
        row_defs: Vec<GridLength>,
        col_defs: Vec<GridLength>,
        row_spacing: f32,
        col_spacing: f32,
    },
    StackPanel {
        orientation: Orientation,
        spacing: f32,
    },
    Border {
        background: Option<Rgba32>,
        border_brush: Option<Rgba32>,
        border_thickness: f32,
        corner_radius: f32,
        padding: Thickness,
        backdrop: BackdropKind,
    },
    TextBlock {
        text: String,
        font_size: f32,
        foreground: Option<Rgba32>,
        bold: bool,
        text_wrapping: bool,
    },
    Button {
        content: String,
        background: Option<Rgba32>,
        foreground: Option<Rgba32>,
        corner_radius: f32,
        is_accent: bool,
        command: Option<String>,
    },
    Image {
        source: String,
        tint: Option<Rgba32>,
    },
    ScrollViewer {
        scroll_offset_x: f32,
        scroll_offset_y: f32,
        horizontal_enabled: bool,
        vertical_enabled: bool,
    },
    ListView {
        items: Vec<String>,
        selected_index: Option<usize>,
        item_height: f32,
    },
    ToggleSwitch {
        header: String,
        is_on: bool,
        on_content: String,
        off_content: String,
    },
}

/// Node in the parsed and laid-out XAML element tree.
#[derive(Debug, Clone)]
pub struct XamlNode {
    pub id: u32,
    pub name: Option<String>,
    pub kind: XamlElementKind,
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub min_width: f32,
    pub min_height: f32,
    pub max_width: f32,
    pub max_height: f32,
    pub margin: Thickness,
    pub h_align: HorizontalAlignment,
    pub v_align: VerticalAlignment,
    pub grid_row: usize,
    pub grid_col: usize,
    pub grid_row_span: usize,
    pub grid_col_span: usize,
    pub opacity: f32,
    pub visible: bool,
    pub z_index: i32,
    pub desired_size: (f32, f32),
    pub arranged_rect: RectF,
    pub children: Vec<XamlNode>,
    pub attributes: BTreeMap<String, String>,
}

impl XamlNode {
    pub fn new(id: u32, kind: XamlElementKind) -> Self {
        Self {
            id,
            name: None,
            kind,
            width: None,
            height: None,
            min_width: 0.0,
            min_height: 0.0,
            max_width: f32::INFINITY,
            max_height: f32::INFINITY,
            margin: Thickness::ZERO,
            h_align: HorizontalAlignment::Stretch,
            v_align: VerticalAlignment::Stretch,
            grid_row: 0,
            grid_col: 0,
            grid_row_span: 1,
            grid_col_span: 1,
            opacity: 1.0,
            visible: true,
            z_index: 0,
            desired_size: (0.0, 0.0),
            arranged_rect: RectF::ZERO,
            children: Vec::new(),
            attributes: BTreeMap::new(),
        }
    }

    pub fn find_by_name(&self, name: &str) -> Option<&XamlNode> {
        if self.name.as_deref() == Some(name) {
            return Some(self);
        }
        for child in &self.children {
            if let Some(found) = child.find_by_name(name) {
                return Some(found);
            }
        }
        None
    }

    pub fn find_by_name_mut(&mut self, name: &str) -> Option<&mut XamlNode> {
        if self.name.as_deref() == Some(name) {
            return Some(self);
        }
        for child in &mut self.children {
            if let Some(found) = child.find_by_name_mut(name) {
                return Some(found);
            }
        }
        None
    }

    /// Deepest visible node whose arranged rect contains `(x, y)`.
    pub fn hit_test(&self, x: f32, y: f32) -> Option<&XamlNode> {
        if !self.visible || !self.arranged_rect.contains_point(x, y) {
            return None;
        }
        for child in self.children.iter().rev() {
            if let Some(hit) = child.hit_test(x, y) {
                return Some(hit);
            }
        }
        Some(self)
    }

    /// Run both layout passes (`measure` then `arrange`) inside a viewport.
    pub fn layout(&mut self, viewport_w: f32, viewport_h: f32) {
        self.measure(viewport_w, viewport_h);
        self.arrange(RectF::new(0.0, 0.0, viewport_w, viewport_h));
    }

    /// Pass 1 of the 2-pass XAML layout engine: compute `desired_size`.
    pub fn measure(&mut self, avail_w: f32, avail_h: f32) -> (f32, f32) {
        if !self.visible {
            self.desired_size = (0.0, 0.0);
            return (0.0, 0.0);
        }

        let inner_avail_w = (avail_w - self.margin.horizontal()).max(0.0);
        let inner_avail_h = (avail_h - self.margin.vertical()).max(0.0);
        let target_w = self
            .width
            .map(|w| w.min(inner_avail_w))
            .unwrap_or(inner_avail_w)
            .clamp(self.min_width, self.max_width);
        let target_h = self
            .height
            .map(|h| h.min(inner_avail_h))
            .unwrap_or(inner_avail_h)
            .clamp(self.min_height, self.max_height);

        let content_size = match &self.kind {
            XamlElementKind::Grid {
                row_defs,
                col_defs,
                row_spacing,
                col_spacing,
            } => {
                let row_defs = row_defs.clone();
                let col_defs = col_defs.clone();
                let row_spacing = *row_spacing;
                let col_spacing = *col_spacing;
                self.measure_grid(target_w, target_h, &row_defs, &col_defs, row_spacing, col_spacing)
            }
            XamlElementKind::StackPanel { orientation, spacing } => {
                let orientation = *orientation;
                let spacing = *spacing;
                self.measure_stack(target_w, target_h, orientation, spacing)
            }
            XamlElementKind::Border {
                padding,
                border_thickness,
                ..
            } => {
                let pad_w = padding.horizontal() + border_thickness * 2.0;
                let pad_h = padding.vertical() + border_thickness * 2.0;
                let cw = (target_w - pad_w).max(0.0);
                let ch = (target_h - pad_h).max(0.0);
                let mut max_w = 0.0f32;
                let mut max_h = 0.0f32;
                for child in &mut self.children {
                    let (w, h) = child.measure(cw, ch);
                    max_w = max_w.max(w);
                    max_h = max_h.max(h);
                }
                (max_w + pad_w, max_h + pad_h)
            }
            XamlElementKind::TextBlock {
                text,
                font_size,
                text_wrapping,
                ..
            } => measure_text(text, *font_size, *text_wrapping, target_w),
            XamlElementKind::Button { content, .. } => {
                let (tw, th) = measure_text(content, 13.0, false, target_w);
                let mut child_w = 0.0f32;
                let mut child_h = 0.0f32;
                for child in &mut self.children {
                    let (cw, ch) = child.measure((target_w - 16.0).max(0.0), (target_h - 10.0).max(0.0));
                    child_w = child_w.max(cw);
                    child_h = child_h.max(ch);
                }
                ((tw.max(child_w) + 20.0).max(36.0), (th.max(child_h) + 12.0).max(28.0))
            }
            XamlElementKind::Image { .. } => {
                (self.width.unwrap_or(32.0), self.height.unwrap_or(32.0))
            }
            XamlElementKind::ScrollViewer {
                horizontal_enabled,
                vertical_enabled,
                ..
            } => {
                let child_avail_w = if *horizontal_enabled { f32::INFINITY } else { target_w };
                let child_avail_h = if *vertical_enabled { f32::INFINITY } else { target_h };
                let mut max_w = 0.0f32;
                let mut max_h = 0.0f32;
                for child in &mut self.children {
                    let (cw, ch) = child.measure(child_avail_w, child_avail_h);
                    max_w = max_w.max(cw);
                    max_h = max_h.max(ch);
                }
                (max_w.min(target_w), max_h.min(target_h))
            }
            XamlElementKind::ListView {
                items,
                item_height,
                ..
            } => {
                let count = items.len().max(self.children.len());
                let total_h = count as f32 * (*item_height);
                for child in &mut self.children {
                    child.measure(target_w, *item_height);
                }
                (target_w, total_h.min(target_h))
            }
            XamlElementKind::ToggleSwitch { header, .. } => {
                let header_h = if header.is_empty() { 0.0 } else { 18.0 };
                let (tw, _) = measure_text(header, 13.0, false, target_w);
                ((tw.max(88.0) + 12.0).min(target_w), header_h + 26.0)
            }
        };

        let final_w = self
            .width
            .unwrap_or(content_size.0)
            .clamp(self.min_width, self.max_width)
            + self.margin.horizontal();
        let final_h = self
            .height
            .unwrap_or(content_size.1)
            .clamp(self.min_height, self.max_height)
            + self.margin.vertical();
        self.desired_size = (final_w, final_h);
        self.desired_size
    }

    fn measure_stack(
        &mut self,
        avail_w: f32,
        avail_h: f32,
        orientation: Orientation,
        spacing: f32,
    ) -> (f32, f32) {
        let mut total_w = 0.0f32;
        let mut total_h = 0.0f32;
        let mut visible_count = 0usize;
        for child in &mut self.children {
            if !child.visible {
                continue;
            }
            let (cw, ch) = match orientation {
                Orientation::Vertical => child.measure(avail_w, f32::INFINITY),
                Orientation::Horizontal => child.measure(f32::INFINITY, avail_h),
            };
            match orientation {
                Orientation::Vertical => {
                    total_w = total_w.max(cw);
                    total_h += ch;
                }
                Orientation::Horizontal => {
                    total_w += cw;
                    total_h = total_h.max(ch);
                }
            }
            visible_count += 1;
        }
        if visible_count > 1 {
            let gaps = spacing * (visible_count - 1) as f32;
            match orientation {
                Orientation::Vertical => total_h += gaps,
                Orientation::Horizontal => total_w += gaps,
            }
        }
        (total_w, total_h)
    }

    fn measure_grid(
        &mut self,
        avail_w: f32,
        avail_h: f32,
        row_defs: &[GridLength],
        col_defs: &[GridLength],
        row_spacing: f32,
        col_spacing: f32,
    ) -> (f32, f32) {
        let rows = if row_defs.is_empty() {
            vec![GridLength::Star(1.0)]
        } else {
            row_defs.to_vec()
        };
        let cols = if col_defs.is_empty() {
            vec![GridLength::Star(1.0)]
        } else {
            col_defs.to_vec()
        };

        let mut col_sizes = resolve_tracks_initial(&cols);
        let mut row_sizes = resolve_tracks_initial(&rows);

        // Measure Auto cells first.
        for child in &mut self.children {
            if !child.visible {
                continue;
            }
            let r = child.grid_row.min(rows.len() - 1);
            let c = child.grid_col.min(cols.len() - 1);
            let is_auto_c = matches!(cols[c], GridLength::Auto) && child.grid_col_span <= 1;
            let is_auto_r = matches!(rows[r], GridLength::Auto) && child.grid_row_span <= 1;
            if is_auto_c || is_auto_r {
                let cw = match cols[c] {
                    GridLength::Pixel(p) => p,
                    _ => avail_w,
                };
                let ch = match rows[r] {
                    GridLength::Pixel(p) => p,
                    _ => avail_h,
                };
                let (dw, dh) = child.measure(cw, ch);
                if is_auto_c {
                    col_sizes[c] = col_sizes[c].max(dw);
                }
                if is_auto_r {
                    row_sizes[r] = row_sizes[r].max(dh);
                }
            }
        }

        distribute_stars(&cols, &mut col_sizes, avail_w, col_spacing);
        distribute_stars(&rows, &mut row_sizes, avail_h, row_spacing);

        // Measure all children with resolved cell sizes.
        for child in &mut self.children {
            if !child.visible {
                continue;
            }
            let cell_w = span_size(&col_sizes, child.grid_col, child.grid_col_span, col_spacing);
            let cell_h = span_size(&row_sizes, child.grid_row, child.grid_row_span, row_spacing);
            let (dw, dh) = child.measure(cell_w, cell_h);
            let c = child.grid_col.min(cols.len() - 1);
            let r = child.grid_row.min(rows.len() - 1);
            if matches!(cols[c], GridLength::Auto) && child.grid_col_span <= 1 {
                col_sizes[c] = col_sizes[c].max(dw);
            }
            if matches!(rows[r], GridLength::Auto) && child.grid_row_span <= 1 {
                row_sizes[r] = row_sizes[r].max(dh);
            }
        }

        let total_w = col_sizes.iter().sum::<f32>()
            + col_spacing * (cols.len().saturating_sub(1)) as f32;
        let total_h = row_sizes.iter().sum::<f32>()
            + row_spacing * (rows.len().saturating_sub(1)) as f32;
        (total_w, total_h)
    }

    /// Pass 2 of the 2-pass XAML layout engine: assign `arranged_rect` recursively.
    pub fn arrange(&mut self, slot: RectF) {
        if !self.visible {
            self.arranged_rect = RectF::ZERO;
            return;
        }

        let avail_w = (slot.width - self.margin.horizontal()).max(0.0);
        let avail_h = (slot.height - self.margin.vertical()).max(0.0);
        let desired_inner_w = (self.desired_size.0 - self.margin.horizontal()).max(0.0);
        let desired_inner_h = (self.desired_size.1 - self.margin.vertical()).max(0.0);

        let w = if let Some(explicit_w) = self.width {
            explicit_w.min(avail_w)
        } else if self.h_align == HorizontalAlignment::Stretch {
            avail_w
        } else {
            desired_inner_w.min(avail_w)
        }
        .clamp(self.min_width.min(avail_w), self.max_width);

        let h = if let Some(explicit_h) = self.height {
            explicit_h.min(avail_h)
        } else if self.v_align == VerticalAlignment::Stretch {
            avail_h
        } else {
            desired_inner_h.min(avail_h)
        }
        .clamp(self.min_height.min(avail_h), self.max_height);

        let x = match self.h_align {
            HorizontalAlignment::Left | HorizontalAlignment::Stretch => slot.x + self.margin.left,
            HorizontalAlignment::Center => slot.x + self.margin.left + (avail_w - w) * 0.5,
            HorizontalAlignment::Right => slot.x + self.margin.left + (avail_w - w),
        };
        let y = match self.v_align {
            VerticalAlignment::Top | VerticalAlignment::Stretch => slot.y + self.margin.top,
            VerticalAlignment::Center => slot.y + self.margin.top + (avail_h - h) * 0.5,
            VerticalAlignment::Bottom => slot.y + self.margin.top + (avail_h - h),
        };

        let my_rect = RectF::new(x, y, w, h);
        self.arranged_rect = my_rect;

        match &self.kind {
            XamlElementKind::Grid {
                row_defs,
                col_defs,
                row_spacing,
                col_spacing,
            } => {
                let rows = if row_defs.is_empty() {
                    vec![GridLength::Star(1.0)]
                } else {
                    row_defs.clone()
                };
                let cols = if col_defs.is_empty() {
                    vec![GridLength::Star(1.0)]
                } else {
                    col_defs.clone()
                };
                let row_spacing = *row_spacing;
                let col_spacing = *col_spacing;

                let mut col_sizes = resolve_tracks_initial(&cols);
                let mut row_sizes = resolve_tracks_initial(&rows);
                for child in &self.children {
                    if !child.visible {
                        continue;
                    }
                    let c = child.grid_col.min(cols.len() - 1);
                    let r = child.grid_row.min(rows.len() - 1);
                    if matches!(cols[c], GridLength::Auto) && child.grid_col_span <= 1 {
                        col_sizes[c] = col_sizes[c].max(child.desired_size.0);
                    }
                    if matches!(rows[r], GridLength::Auto) && child.grid_row_span <= 1 {
                        row_sizes[r] = row_sizes[r].max(child.desired_size.1);
                    }
                }
                distribute_stars(&cols, &mut col_sizes, my_rect.width, col_spacing);
                distribute_stars(&rows, &mut row_sizes, my_rect.height, row_spacing);

                let col_offsets = track_offsets(&col_sizes, col_spacing);
                let row_offsets = track_offsets(&row_sizes, row_spacing);

                for child in &mut self.children {
                    if !child.visible {
                        continue;
                    }
                    let c = child.grid_col.min(cols.len() - 1);
                    let r = child.grid_row.min(rows.len() - 1);
                    let cw = span_size(&col_sizes, c, child.grid_col_span, col_spacing);
                    let ch = span_size(&row_sizes, r, child.grid_row_span, row_spacing);
                    child.arrange(RectF::new(
                        my_rect.x + col_offsets[c],
                        my_rect.y + row_offsets[r],
                        cw,
                        ch,
                    ));
                }
            }
            XamlElementKind::StackPanel { orientation, spacing } => {
                let orientation = *orientation;
                let spacing = *spacing;
                let mut cursor = 0.0f32;
                for child in &mut self.children {
                    if !child.visible {
                        continue;
                    }
                    match orientation {
                        Orientation::Vertical => {
                            let ch = child.desired_size.1;
                            child.arrange(RectF::new(my_rect.x, my_rect.y + cursor, my_rect.width, ch));
                            cursor += ch + spacing;
                        }
                        Orientation::Horizontal => {
                            let cw = child.desired_size.0;
                            child.arrange(RectF::new(my_rect.x + cursor, my_rect.y, cw, my_rect.height));
                            cursor += cw + spacing;
                        }
                    }
                }
            }
            XamlElementKind::Border {
                padding,
                border_thickness,
                ..
            } => {
                let inset_l = padding.left + *border_thickness;
                let inset_t = padding.top + *border_thickness;
                let inner_w = (my_rect.width - padding.horizontal() - *border_thickness * 2.0).max(0.0);
                let inner_h = (my_rect.height - padding.vertical() - *border_thickness * 2.0).max(0.0);
                let inner_rect = RectF::new(my_rect.x + inset_l, my_rect.y + inset_t, inner_w, inner_h);
                for child in &mut self.children {
                    child.arrange(inner_rect);
                }
            }
            XamlElementKind::ScrollViewer {
                scroll_offset_x,
                scroll_offset_y,
                ..
            } => {
                let ox = *scroll_offset_x;
                let oy = *scroll_offset_y;
                for child in &mut self.children {
                    let cw = child.desired_size.0.max(my_rect.width);
                    let ch = child.desired_size.1.max(my_rect.height);
                    child.arrange(RectF::new(my_rect.x - ox, my_rect.y - oy, cw, ch));
                }
            }
            XamlElementKind::ListView { item_height, .. } => {
                let ih = *item_height;
                for (i, child) in self.children.iter_mut().enumerate() {
                    child.arrange(RectF::new(
                        my_rect.x,
                        my_rect.y + (i as f32) * ih,
                        my_rect.width,
                        ih,
                    ));
                }
            }
            XamlElementKind::Button { .. } => {
                let inner = RectF::new(
                    my_rect.x + 8.0,
                    my_rect.y + 4.0,
                    (my_rect.width - 16.0).max(0.0),
                    (my_rect.height - 8.0).max(0.0),
                );
                for child in &mut self.children {
                    child.arrange(inner);
                }
            }
            XamlElementKind::TextBlock { .. }
            | XamlElementKind::Image { .. }
            | XamlElementKind::ToggleSwitch { .. } => {}
        }
    }
}

fn resolve_tracks_initial(defs: &[GridLength]) -> Vec<f32> {
    defs.iter()
        .map(|d| match *d {
            GridLength::Pixel(p) => p,
            GridLength::Auto | GridLength::Star(_) => 0.0,
        })
        .collect()
}

fn distribute_stars(defs: &[GridLength], sizes: &mut [f32], total_avail: f32, spacing: f32) {
    if !total_avail.is_finite() {
        return;
    }
    let gaps = spacing * defs.len().saturating_sub(1) as f32;
    let mut fixed = gaps;
    let mut total_star = 0.0f32;
    for (i, d) in defs.iter().enumerate() {
        match *d {
            GridLength::Star(w) => total_star += w,
            GridLength::Pixel(_) | GridLength::Auto => fixed += sizes[i],
        }
    }
    if total_star > 0.0 {
        let remaining = (total_avail - fixed).max(0.0);
        for (i, d) in defs.iter().enumerate() {
            if let GridLength::Star(w) = *d {
                sizes[i] = remaining * (w / total_star);
            }
        }
    }
}

fn track_offsets(sizes: &[f32], spacing: f32) -> Vec<f32> {
    let mut out = Vec::with_capacity(sizes.len());
    let mut acc = 0.0f32;
    for &s in sizes {
        out.push(acc);
        acc += s + spacing;
    }
    out
}

fn span_size(sizes: &[f32], start: usize, span: usize, spacing: f32) -> f32 {
    if sizes.is_empty() {
        return 0.0;
    }
    let s = start.min(sizes.len() - 1);
    let count = span.max(1).min(sizes.len() - s);
    let mut total = 0.0f32;
    for i in s..s + count {
        total += sizes[i];
    }
    if count > 1 {
        total += spacing * (count - 1) as f32;
    }
    total
}

fn measure_text(text: &str, font_size: f32, wrap: bool, avail_w: f32) -> (f32, f32) {
    let char_w = (font_size * 0.56).max(5.0);
    let line_h = (font_size * 1.3).max(12.0);
    if text.is_empty() {
        return (0.0, line_h);
    }
    let mut max_w = 0.0f32;
    let mut lines = 0usize;
    for raw_line in text.split('\n') {
        let line_w = raw_line.chars().count() as f32 * char_w;
        if wrap && avail_w.is_finite() && avail_w > char_w && line_w > avail_w {
            let chars_per_line = (avail_w / char_w).floor().max(1.0) as usize;
            let count = raw_line.chars().count();
            let wrapped_lines = count.div_ceil(chars_per_line).max(1);
            lines += wrapped_lines;
            max_w = max_w.max(avail_w);
        } else {
            lines += 1;
            max_w = max_w.max(line_w);
        }
    }
    (max_w, lines.max(1) as f32 * line_h)
}

/// Errors produced by the zero-dep XAML XML parser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XamlParseError {
    UnexpectedEof,
    MalformedTag(String),
    MismatchedClosingTag { expected: String, found: String },
    EmptyDocument,
}

/// Parse a XAML XML document into a [`XamlNode`] tree using `resources` for
/// `{ThemeResource}` / `{StaticResource}` lookups.
pub fn parse_xaml(xml: &str, resources: &ResourceDictionary) -> Result<XamlNode, XamlParseError> {
    let mut parser = XmlParser {
        src: xml.as_bytes(),
        pos: 0,
        next_id: 1,
        resources,
    };
    parser.skip_ws_and_misc();
    if parser.eof() {
        return Err(XamlParseError::EmptyDocument);
    }
    let raw = parser.parse_element()?;
    Ok(parser.build_xaml_node(&raw))
}

struct RawXmlElement {
    tag: String,
    attrs: BTreeMap<String, String>,
    text: String,
    children: Vec<RawXmlElement>,
}

struct XmlParser<'a> {
    src: &'a [u8],
    pos: usize,
    next_id: u32,
    resources: &'a ResourceDictionary,
}

impl<'a> XmlParser<'a> {
    fn eof(&self) -> bool {
        self.pos >= self.src.len()
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn starts_with(&self, s: &str) -> bool {
        self.src[self.pos..].starts_with(s.as_bytes())
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if b.is_ascii_whitespace() {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn skip_ws_and_misc(&mut self) {
        loop {
            self.skip_ws();
            if self.starts_with("<!--") {
                self.pos += 4;
                while !self.eof() && !self.starts_with("-->") {
                    self.pos += 1;
                }
                if self.starts_with("-->") {
                    self.pos += 3;
                }
            } else if self.starts_with("<?") {
                self.pos += 2;
                while !self.eof() && !self.starts_with("?>") {
                    self.pos += 1;
                }
                if self.starts_with("?>") {
                    self.pos += 2;
                }
            } else {
                break;
            }
        }
    }

    fn parse_name(&mut self) -> Result<String, XamlParseError> {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.' || b == b':' {
                self.pos += 1;
            } else {
                break;
            }
        }
        if self.pos == start {
            return Err(XamlParseError::MalformedTag("expected identifier".into()));
        }
        Ok(String::from_utf8_lossy(&self.src[start..self.pos]).into_owned())
    }

    fn parse_attr_value(&mut self) -> Result<String, XamlParseError> {
        self.skip_ws();
        let quote = self.peek().ok_or(XamlParseError::UnexpectedEof)?;
        if quote != b'"' && quote != b'\'' {
            return Err(XamlParseError::MalformedTag("expected quoted attribute".into()));
        }
        self.pos += 1;
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b == quote {
                let raw = String::from_utf8_lossy(&self.src[start..self.pos]);
                self.pos += 1;
                return Ok(unescape_xml(&raw));
            }
            self.pos += 1;
        }
        Err(XamlParseError::UnexpectedEof)
    }

    fn parse_element(&mut self) -> Result<RawXmlElement, XamlParseError> {
        self.skip_ws_and_misc();
        if self.peek() != Some(b'<') {
            return Err(XamlParseError::MalformedTag("expected '<'".into()));
        }
        self.pos += 1;
        let tag = self.parse_name()?;
        let mut attrs = BTreeMap::new();

        loop {
            self.skip_ws();
            if self.starts_with("/>") {
                self.pos += 2;
                return Ok(RawXmlElement {
                    tag,
                    attrs,
                    text: String::new(),
                    children: Vec::new(),
                });
            }
            if self.peek() == Some(b'>') {
                self.pos += 1;
                break;
            }
            if self.eof() {
                return Err(XamlParseError::UnexpectedEof);
            }
            let attr_name = self.parse_name()?;
            self.skip_ws();
            if self.peek() != Some(b'=') {
                return Err(XamlParseError::MalformedTag(format!(
                    "expected '=' after attribute {attr_name}"
                )));
            }
            self.pos += 1;
            let attr_val = self.parse_attr_value()?;
            attrs.insert(attr_name, attr_val);
        }

        let mut children = Vec::new();
        let mut text = String::new();

        loop {
            if self.eof() {
                return Err(XamlParseError::UnexpectedEof);
            }
            if self.starts_with("<!--") {
                self.skip_ws_and_misc();
                continue;
            }
            if self.starts_with("</") {
                self.pos += 2;
                let close_tag = self.parse_name()?;
                self.skip_ws();
                if self.peek() != Some(b'>') {
                    return Err(XamlParseError::MalformedTag("expected '>' on closing tag".into()));
                }
                self.pos += 1;
                if close_tag != tag {
                    return Err(XamlParseError::MismatchedClosingTag {
                        expected: tag,
                        found: close_tag,
                    });
                }
                break;
            }
            if self.peek() == Some(b'<') {
                children.push(self.parse_element()?);
            } else {
                let start = self.pos;
                while let Some(b) = self.peek() {
                    if b == b'<' {
                        break;
                    }
                    self.pos += 1;
                }
                let slice = String::from_utf8_lossy(&self.src[start..self.pos]);
                let trimmed = slice.trim();
                if !trimmed.is_empty() {
                    if !text.is_empty() {
                        text.push(' ');
                    }
                    text.push_str(&unescape_xml(trimmed));
                }
            }
        }

        Ok(RawXmlElement {
            tag,
            attrs,
            text,
            children,
        })
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn resolve_color(&self, attr: Option<&String>) -> Option<Rgba32> {
        let raw = attr?.trim();
        if let Some(ResourceValue::Color(c)) = self.resources.resolve_markup(raw) {
            return Some(*c);
        }
        parse_color(raw, self.resources)
    }

    fn resolve_scalar(&self, attr: Option<&String>, default: f32) -> f32 {
        let Some(raw) = attr else {
            return default;
        };
        if let Some(ResourceValue::Scalar(v)) = self.resources.resolve_markup(raw) {
            return *v;
        }
        raw.trim().parse::<f32>().unwrap_or(default)
    }

    fn build_xaml_node(&mut self, raw: &RawXmlElement) -> XamlNode {
        // Strip XML namespace prefixes (e.g. `muxc:NavigationView` -> `NavigationView`).
        let short_tag = raw.tag.rsplit(':').next().unwrap_or(&raw.tag);
        let id = self.alloc_id();

        let mut child_nodes = Vec::new();
        let mut row_defs = Vec::new();
        let mut col_defs = Vec::new();
        let mut list_items = Vec::new();

        for child in &raw.children {
            let ctag = child.tag.rsplit(':').next().unwrap_or(&child.tag);
            if ctag == "Grid.RowDefinitions" {
                for r in &child.children {
                    let h = r.attrs.get("Height").map(|s| s.as_str()).unwrap_or("*");
                    row_defs.push(GridLength::parse(h));
                }
            } else if ctag == "Grid.ColumnDefinitions" {
                for c in &child.children {
                    let w = c.attrs.get("Width").map(|s| s.as_str()).unwrap_or("*");
                    col_defs.push(GridLength::parse(w));
                }
            } else if short_tag == "ListView" && ctag == "ListViewItem" {
                let label = child
                    .attrs
                    .get("Content")
                    .cloned()
                    .unwrap_or_else(|| child.text.clone());
                list_items.push(label);
            } else {
                child_nodes.push(self.build_xaml_node(child));
            }
        }

        let kind = match short_tag {
            "Grid" => {
                if let Some(rs) = raw.attrs.get("RowDefinitions") {
                    if row_defs.is_empty() {
                        row_defs = rs.split(',').map(GridLength::parse).collect();
                    }
                }
                if let Some(cs) = raw.attrs.get("ColumnDefinitions") {
                    if col_defs.is_empty() {
                        col_defs = cs.split(',').map(GridLength::parse).collect();
                    }
                }
                XamlElementKind::Grid {
                    row_defs,
                    col_defs,
                    row_spacing: self.resolve_scalar(raw.attrs.get("RowSpacing"), 0.0),
                    col_spacing: self.resolve_scalar(raw.attrs.get("ColumnSpacing"), 0.0),
                }
            }
            "StackPanel" => {
                let orientation = match raw.attrs.get("Orientation").map(|s| s.as_str()) {
                    Some("Horizontal") => Orientation::Horizontal,
                    _ => Orientation::Vertical,
                };
                XamlElementKind::StackPanel {
                    orientation,
                    spacing: self.resolve_scalar(raw.attrs.get("Spacing"), 0.0),
                }
            }
            "Border" => {
                let backdrop = match raw.attrs.get("Backdrop").map(|s| s.as_str()) {
                    Some("Acrylic") => BackdropKind::Acrylic,
                    Some("Mica") => BackdropKind::Mica,
                    Some("MicaAlt") => BackdropKind::MicaAlt,
                    _ => BackdropKind::None,
                };
                XamlElementKind::Border {
                    background: self.resolve_color(raw.attrs.get("Background")),
                    border_brush: self.resolve_color(raw.attrs.get("BorderBrush")),
                    border_thickness: self.resolve_scalar(raw.attrs.get("BorderThickness"), 0.0),
                    corner_radius: self.resolve_scalar(raw.attrs.get("CornerRadius"), 0.0),
                    padding: raw
                        .attrs
                        .get("Padding")
                        .map(|s| Thickness::parse(s))
                        .unwrap_or(Thickness::ZERO),
                    backdrop,
                }
            }
            "TextBlock" => {
                let text = raw
                    .attrs
                    .get("Text")
                    .cloned()
                    .unwrap_or_else(|| raw.text.clone());
                let bold = raw
                    .attrs
                    .get("FontWeight")
                    .map(|w| w.eq_ignore_ascii_case("Bold") || w.eq_ignore_ascii_case("SemiBold"))
                    .unwrap_or(false);
                let text_wrapping = raw
                    .attrs
                    .get("TextWrapping")
                    .map(|w| !w.eq_ignore_ascii_case("NoWrap"))
                    .unwrap_or(false);
                XamlElementKind::TextBlock {
                    text,
                    font_size: self.resolve_scalar(raw.attrs.get("FontSize"), 14.0),
                    foreground: self.resolve_color(raw.attrs.get("Foreground")),
                    bold,
                    text_wrapping,
                }
            }
            "Button" => {
                let content = raw
                    .attrs
                    .get("Content")
                    .cloned()
                    .unwrap_or_else(|| raw.text.clone());
                let is_accent = raw
                    .attrs
                    .get("Style")
                    .map(|s| s.contains("Accent"))
                    .unwrap_or(false);
                XamlElementKind::Button {
                    content,
                    background: self.resolve_color(raw.attrs.get("Background")),
                    foreground: self.resolve_color(raw.attrs.get("Foreground")),
                    corner_radius: self.resolve_scalar(
                        raw.attrs.get("CornerRadius"),
                        self.resources.get_scalar("ControlCornerRadius").unwrap_or(4.0),
                    ),
                    is_accent,
                    command: raw.attrs.get("Command").cloned(),
                }
            }
            "Image" => XamlElementKind::Image {
                source: raw.attrs.get("Source").cloned().unwrap_or_default(),
                tint: self.resolve_color(raw.attrs.get("Tint")),
            },
            "ScrollViewer" => XamlElementKind::ScrollViewer {
                scroll_offset_x: self.resolve_scalar(raw.attrs.get("HorizontalScrollOffset"), 0.0),
                scroll_offset_y: self.resolve_scalar(raw.attrs.get("VerticalScrollOffset"), 0.0),
                horizontal_enabled: raw
                    .attrs
                    .get("HorizontalScrollBarVisibility")
                    .map(|v| !v.eq_ignore_ascii_case("Disabled"))
                    .unwrap_or(false),
                vertical_enabled: raw
                    .attrs
                    .get("VerticalScrollBarVisibility")
                    .map(|v| !v.eq_ignore_ascii_case("Disabled"))
                    .unwrap_or(true),
            },
            "ListView" => {
                if let Some(items_attr) = raw.attrs.get("Items") {
                    if list_items.is_empty() {
                        list_items = items_attr
                            .split('|')
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                    }
                }
                let selected_index = raw
                    .attrs
                    .get("SelectedIndex")
                    .and_then(|s| s.parse::<usize>().ok());
                XamlElementKind::ListView {
                    items: list_items,
                    selected_index,
                    item_height: self.resolve_scalar(raw.attrs.get("ItemHeight"), 36.0),
                }
            }
            "ToggleSwitch" => {
                let is_on = raw
                    .attrs
                    .get("IsOn")
                    .map(|v| v.eq_ignore_ascii_case("true"))
                    .unwrap_or(false);
                XamlElementKind::ToggleSwitch {
                    header: raw.attrs.get("Header").cloned().unwrap_or_default(),
                    is_on,
                    on_content: raw
                        .attrs
                        .get("OnContent")
                        .cloned()
                        .unwrap_or_else(|| "On".into()),
                    off_content: raw
                        .attrs
                        .get("OffContent")
                        .cloned()
                        .unwrap_or_else(|| "Off".into()),
                }
            }
            // Unknown container tags fall back to a transparent Grid container.
            _ => XamlElementKind::Grid {
                row_defs,
                col_defs,
                row_spacing: 0.0,
                col_spacing: 0.0,
            },
        };

        let mut node = XamlNode::new(id, kind);
        node.name = raw
            .attrs
            .get("x:Name")
            .or_else(|| raw.attrs.get("Name"))
            .cloned();
        node.width = raw.attrs.get("Width").and_then(|s| s.parse::<f32>().ok());
        node.height = raw.attrs.get("Height").and_then(|s| s.parse::<f32>().ok());
        node.min_width = self.resolve_scalar(raw.attrs.get("MinWidth"), 0.0);
        node.min_height = self.resolve_scalar(raw.attrs.get("MinHeight"), 0.0);
        if let Some(mw) = raw.attrs.get("MaxWidth").and_then(|s| s.parse::<f32>().ok()) {
            node.max_width = mw;
        }
        if let Some(mh) = raw.attrs.get("MaxHeight").and_then(|s| s.parse::<f32>().ok()) {
            node.max_height = mh;
        }
        if let Some(m) = raw.attrs.get("Margin") {
            node.margin = Thickness::parse(m);
        }
        if let Some(ha) = raw.attrs.get("HorizontalAlignment") {
            node.h_align = match ha.as_str() {
                "Left" => HorizontalAlignment::Left,
                "Center" => HorizontalAlignment::Center,
                "Right" => HorizontalAlignment::Right,
                _ => HorizontalAlignment::Stretch,
            };
        }
        if let Some(va) = raw.attrs.get("VerticalAlignment") {
            node.v_align = match va.as_str() {
                "Top" => VerticalAlignment::Top,
                "Center" => VerticalAlignment::Center,
                "Bottom" => VerticalAlignment::Bottom,
                _ => VerticalAlignment::Stretch,
            };
        }
        node.grid_row = raw
            .attrs
            .get("Grid.Row")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        node.grid_col = raw
            .attrs
            .get("Grid.Column")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        node.grid_row_span = raw
            .attrs
            .get("Grid.RowSpan")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        node.grid_col_span = raw
            .attrs
            .get("Grid.ColumnSpan")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        node.opacity = self
            .resolve_scalar(raw.attrs.get("Opacity"), 1.0)
            .clamp(0.0, 1.0);
        node.visible = raw
            .attrs
            .get("Visibility")
            .map(|v| !v.eq_ignore_ascii_case("Collapsed") && !v.eq_ignore_ascii_case("Hidden"))
            .unwrap_or(true);
        node.z_index = raw
            .attrs
            .get("Canvas.ZIndex")
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(0);
        node.children = child_nodes;
        node.attributes = raw.attrs.clone();
        node
    }
}

fn unescape_xml(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// Parse `#RGB`, `#RRGGBB`, `#AARRGGBB`, or named XAML colors.
pub fn parse_color(raw: &str, resources: &ResourceDictionary) -> Option<Rgba32> {
    let t = raw.trim();
    if let Some(hex) = t.strip_prefix('#') {
        return match hex.len() {
            3 => {
                let r = u8::from_str_radix(&hex[0..1], 16).ok()? * 17;
                let g = u8::from_str_radix(&hex[1..2], 16).ok()? * 17;
                let b = u8::from_str_radix(&hex[2..3], 16).ok()? * 17;
                Some(Rgba32::rgb(r, g, b))
            }
            6 => {
                let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
                let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
                let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
                Some(Rgba32::rgb(r, g, b))
            }
            8 => {
                let a = u8::from_str_radix(&hex[0..2], 16).ok()?;
                let r = u8::from_str_radix(&hex[2..4], 16).ok()?;
                let g = u8::from_str_radix(&hex[4..6], 16).ok()?;
                let b = u8::from_str_radix(&hex[6..8], 16).ok()?;
                Some(Rgba32::new(r, g, b, a))
            }
            _ => None,
        };
    }
    match t.to_ascii_lowercase().as_str() {
        "transparent" => Some(Rgba32::TRANSPARENT),
        "white" => Some(Rgba32::WHITE),
        "black" => Some(Rgba32::BLACK),
        "red" => Some(Rgba32::rgb(232, 17, 35)),
        "green" => Some(Rgba32::rgb(16, 124, 16)),
        "blue" => Some(Rgba32::rgb(0, 120, 212)),
        "gray" | "grey" => Some(Rgba32::rgb(128, 128, 128)),
        "accent" => resources.get_color("AccentFillColorDefault"),
        _ => None,
    }
}

/// Emit a laid-out [`XamlNode`] visual tree into a [`DCompDevice`], returning
/// the root [`VisualId`].
pub fn emit_to_dcomp(
    node: &XamlNode,
    device: &mut DCompDevice,
    resources: &ResourceDictionary,
) -> VisualId {
    emit_node_recursive(node, (0.0, 0.0), device, resources)
}

fn emit_node_recursive(
    node: &XamlNode,
    parent_origin: (f32, f32),
    device: &mut DCompDevice,
    resources: &ResourceDictionary,
) -> VisualId {
    let label = node
        .name
        .clone()
        .unwrap_or_else(|| format!("xaml_{}", node.id));
    let vid = device.create_named_visual(label);
    let r = node.arranged_rect;
    let rel_x = r.x - parent_origin.0;
    let rel_y = r.y - parent_origin.1;

    let text_primary = resources
        .get_color("TextFillColorPrimary")
        .unwrap_or(Rgba32::WHITE);
    let accent = resources
        .get_color("AccentFillColorDefault")
        .unwrap_or(Rgba32::rgb(96, 205, 255));
    let accent_text = resources
        .get_color("AccentTextFillColorPrimary")
        .unwrap_or(Rgba32::BLACK);
    let control_fill = resources
        .get_color("ControlFillColorDefault")
        .unwrap_or(Rgba32::new(255, 255, 255, 24));
    let control_stroke = resources
        .get_color("ControlStrokeColorDefault")
        .unwrap_or(Rgba32::new(255, 255, 255, 32));

    {
        let v = device.visual_mut(vid).expect("newly created visual exists");
        v.offset_x = rel_x;
        v.offset_y = rel_y;
        v.width = r.width;
        v.height = r.height;
        v.opacity = node.opacity;
        v.visible = node.visible;
        v.z_index = node.z_index;

        match &node.kind {
            XamlElementKind::Grid { .. } | XamlElementKind::StackPanel { .. } => {
                v.brush = DCompBrush::None;
            }
            XamlElementKind::Border {
                background,
                border_brush,
                border_thickness,
                corner_radius,
                backdrop,
                ..
            } => {
                v.brush = match backdrop {
                    BackdropKind::Mica => DCompBrush::BackdropMica {
                        tint: resources
                            .get_color("MicaBackdropTint")
                            .unwrap_or(Rgba32::rgb(32, 32, 32)),
                        tint_opacity: 0.78,
                        luminosity_opacity: 0.9,
                        alt: false,
                    },
                    BackdropKind::MicaAlt => DCompBrush::BackdropMica {
                        tint: resources
                            .get_color("MicaBackdropTint")
                            .unwrap_or(Rgba32::rgb(32, 32, 32)),
                        tint_opacity: 0.72,
                        luminosity_opacity: 0.85,
                        alt: true,
                    },
                    BackdropKind::Acrylic => DCompBrush::BackdropAcrylic {
                        tint: resources
                            .get_color("AcrylicBackdropTint")
                            .unwrap_or(Rgba32::rgb(44, 44, 44)),
                        tint_opacity: 0.65,
                        luminosity_opacity: 0.82,
                        blur_radius: 5,
                    },
                    BackdropKind::None => background.map(DCompBrush::Color).unwrap_or(DCompBrush::None),
                };
                v.border_color = *border_brush;
                v.border_thickness = *border_thickness;
                if *corner_radius > 0.0 {
                    v.rounded_clip = Some(RoundedRectClip::uniform(
                        RectF::new(0.0, 0.0, r.width, r.height),
                        *corner_radius,
                    ));
                }
            }
            XamlElementKind::TextBlock {
                text,
                font_size,
                foreground,
                ..
            } => {
                v.brush = DCompBrush::None;
                let scale = if *font_size >= 20.0 { 2 } else { 1 };
                v.text_overlay = Some(TextOverlay {
                    text: text.clone(),
                    color: foreground.unwrap_or(text_primary),
                    scale,
                    offset_x: 2.0,
                    offset_y: 2.0,
                });
            }
            XamlElementKind::Button {
                content,
                background,
                foreground,
                corner_radius,
                is_accent,
                ..
            } => {
                let bg = background.unwrap_or(if *is_accent { accent } else { control_fill });
                let fg = foreground.unwrap_or(if *is_accent { accent_text } else { text_primary });
                v.brush = DCompBrush::Color(bg);
                v.border_color = Some(control_stroke);
                v.border_thickness = 1.0;
                if *corner_radius > 0.0 {
                    v.rounded_clip = Some(RoundedRectClip::uniform(
                        RectF::new(0.0, 0.0, r.width, r.height),
                        *corner_radius,
                    ));
                }
                if !content.is_empty() {
                    v.text_overlay = Some(TextOverlay {
                        text: content.clone(),
                        color: fg,
                        scale: 1,
                        offset_x: 8.0,
                        offset_y: ((r.height - 7.0) * 0.5).max(2.0),
                    });
                }
            }
            XamlElementKind::Image { tint, .. } => {
                v.brush = DCompBrush::Color(tint.unwrap_or(accent));
                v.rounded_clip = Some(RoundedRectClip::uniform(
                    RectF::new(0.0, 0.0, r.width, r.height),
                    4.0,
                ));
            }
            XamlElementKind::ScrollViewer { .. } => {
                v.brush = DCompBrush::None;
                v.clip_rect = Some(RectF::new(0.0, 0.0, r.width, r.height));
            }
            XamlElementKind::ListView { .. } => {
                v.brush = DCompBrush::None;
                v.clip_rect = Some(RectF::new(0.0, 0.0, r.width, r.height));
            }
            XamlElementKind::ToggleSwitch { header, .. } => {
                v.brush = DCompBrush::None;
                if !header.is_empty() {
                    v.text_overlay = Some(TextOverlay {
                        text: header.clone(),
                        color: text_primary,
                        scale: 1,
                        offset_x: 0.0,
                        offset_y: 2.0,
                    });
                }
            }
        }
    }

    // Emit synthetic child visuals for ListView items and ToggleSwitch pill + knob.
    match &node.kind {
        XamlElementKind::ListView {
            items,
            selected_index,
            item_height,
        } => {
            for (idx, item) in items.iter().enumerate() {
                let row_vid = device.create_named_visual(format!("listview_item_{idx}"));
                let is_selected = *selected_index == Some(idx);
                {
                    let rv = device.visual_mut(row_vid).unwrap();
                    rv.offset_x = 0.0;
                    rv.offset_y = (idx as f32) * (*item_height);
                    rv.width = r.width;
                    rv.height = (*item_height - 2.0).max(16.0);
                    rv.brush = DCompBrush::Color(if is_selected {
                        accent.with_alpha(96)
                    } else {
                        control_fill
                    });
                    rv.rounded_clip = Some(RoundedRectClip::uniform(
                        RectF::new(0.0, 0.0, rv.width, rv.height),
                        4.0,
                    ));
                    rv.text_overlay = Some(TextOverlay {
                        text: item.clone(),
                        color: text_primary,
                        scale: 1,
                        offset_x: 10.0,
                        offset_y: ((rv.height - 7.0) * 0.5).max(2.0),
                    });
                }
                let _ = device.add_child(vid, row_vid);
            }
        }
        XamlElementKind::ToggleSwitch {
            header,
            is_on,
            on_content,
            off_content,
        } => {
            let pill_y = if header.is_empty() { 2.0 } else { 18.0 };
            let pill_vid = device.create_named_visual("toggle_pill");
            {
                let pv = device.visual_mut(pill_vid).unwrap();
                pv.offset_x = 0.0;
                pv.offset_y = pill_y;
                pv.width = 40.0;
                pv.height = 20.0;
                pv.brush = DCompBrush::Color(if *is_on { accent } else { control_fill });
                pv.border_color = Some(if *is_on { accent } else { control_stroke });
                pv.border_thickness = 1.0;
                pv.rounded_clip = Some(RoundedRectClip::uniform(
                    RectF::new(0.0, 0.0, 40.0, 20.0),
                    10.0,
                ));
            }
            let knob_vid = device.create_named_visual("toggle_knob");
            {
                let kv = device.visual_mut(knob_vid).unwrap();
                kv.offset_x = if *is_on { 24.0 } else { 4.0 };
                kv.offset_y = 4.0;
                kv.width = 12.0;
                kv.height = 12.0;
                kv.brush = DCompBrush::Color(if *is_on { accent_text } else { text_primary });
                kv.rounded_clip = Some(RoundedRectClip::uniform(
                    RectF::new(0.0, 0.0, 12.0, 12.0),
                    6.0,
                ));
            }
            let state_label_vid = device.create_named_visual("toggle_state");
            {
                let sv = device.visual_mut(state_label_vid).unwrap();
                sv.offset_x = 48.0;
                sv.offset_y = pill_y + 6.0;
                sv.width = (r.width - 48.0).max(24.0);
                sv.height = 14.0;
                sv.text_overlay = Some(TextOverlay {
                    text: if *is_on {
                        on_content.clone()
                    } else {
                        off_content.clone()
                    },
                    color: text_primary,
                    scale: 1,
                    offset_x: 0.0,
                    offset_y: 0.0,
                });
            }
            let _ = device.add_child(pill_vid, knob_vid);
            let _ = device.add_child(vid, pill_vid);
            let _ = device.add_child(vid, state_label_vid);
        }
        _ => {}
    }

    for child in &node.children {
        let child_vid = emit_node_recursive(child, (r.x, r.y), device, resources);
        let _ = device.add_child(vid, child_vid);
    }

    vid
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_grid_star_auto_px_and_layout() {
        let res = ResourceDictionary::fluent_win11(ThemeMode::Dark);
        let xaml = r#"
        <Grid x:Name="RootGrid" RowSpacing="4" ColumnSpacing="8">
            <Grid.RowDefinitions>
                <RowDefinition Height="40" />
                <RowDefinition Height="*" />
                <RowDefinition Height="Auto" />
            </Grid.RowDefinitions>
            <Grid.ColumnDefinitions>
                <ColumnDefinition Width="1*" />
                <ColumnDefinition Width="2*" />
            </Grid.ColumnDefinitions>
            <Border x:Name="Header" Grid.Row="0" Grid.ColumnSpan="2" Background="{ThemeResource CardBackgroundFillColorDefault}" CornerRadius="8">
                <TextBlock Text="Win11 Header" FontSize="16" />
            </Border>
            <Button x:Name="LeftBtn" Grid.Row="1" Grid.Column="0" Content="Left" Style="Accent" />
            <Button x:Name="RightBtn" Grid.Row="1" Grid.Column="1" Content="Right" />
            <TextBlock x:Name="Footer" Grid.Row="2" Grid.ColumnSpan="2" Text="Status Ready" />
        </Grid>
        "#;

        let mut root = parse_xaml(xaml, &res).unwrap();
        root.layout(308.0, 200.0);

        let header = root.find_by_name("Header").unwrap();
        assert_eq!(header.arranged_rect.y, 0.0);
        assert_eq!(header.arranged_rect.height, 40.0);
        assert_eq!(header.arranged_rect.width, 308.0);

        let left = root.find_by_name("LeftBtn").unwrap();
        let right = root.find_by_name("RightBtn").unwrap();
        // 308 - 8 spacing = 300 -> 1* = 100, 2* = 200.
        assert!((left.arranged_rect.width - 100.0).abs() < 0.5);
        assert!((right.arranged_rect.width - 200.0).abs() < 0.5);
        assert!((right.arranged_rect.x - 108.0).abs() < 0.5);
    }

    #[test]
    fn stack_panel_and_toggle_switch_emit_to_dcomp() {
        let res = ResourceDictionary::fluent_win11(ThemeMode::Light);
        let xaml = r#"
        <Border Backdrop="Mica" CornerRadius="8" Padding="12">
            <StackPanel Orientation="Vertical" Spacing="8">
                <TextBlock Text="Settings" FontSize="18" />
                <ToggleSwitch x:Name="WifiToggle" Header="Wi-Fi" IsOn="true" />
                <ListView x:Name="NetList" Items="HomeWiFi|Guest5G|WorkCorp" SelectedIndex="0" ItemHeight="30" />
            </StackPanel>
        </Border>
        "#;
        let mut root = parse_xaml(xaml, &res).unwrap();
        root.layout(240.0, 220.0);

        let mut dev = DCompDevice::new();
        let target = dev.create_target_for_hwnd(0x4004, 240, 220, false);
        let root_vid = emit_to_dcomp(&root, &mut dev, &res);
        dev.set_target_root(target, Some(root_vid)).unwrap();

        let (surf, stats) = dev.commit_to_surface(target).unwrap();
        assert!(stats.visuals_drawn >= 5);
        assert_eq!(surf.get_pixel(120, 110).a, 255);
    }
}
