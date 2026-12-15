//! Layout geometry, hit-testing, and screen-clamped popup positioning for
//! modern (Win8.1/Win10/Win11) and legacy (Classic/XP/Win7) context menus.

use alloc::vec::Vec;

use super::{MenuEra, MenuItem, QuickActionButton, Rect};

/// Era-specific geometry metrics in logical 96 DPI pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuMetrics {
    pub corner_radius: i32,
    pub shadow_radius: i32,
    pub shadow_offset_y: i32,
    pub border_thickness: i32,
    pub padding_x: i32,
    pub padding_y: i32,
    pub quick_bar_height: i32,
    pub quick_btn_size: i32,
    pub quick_btn_radius: i32,
    pub quick_btn_gap: i32,
    pub row_height: i32,
    pub row_inset_x: i32,
    pub row_pill_radius: i32,
    pub separator_height: i32,
    pub icon_gutter_w: i32,
    pub icon_size: i32,
    pub chevron_gutter_w: i32,
    pub shortcut_gap: i32,
    pub right_text_padding: i32,
    pub min_width: i32,
    pub max_width: i32,
    pub submenu_overlap_x: i32,
    pub gutter_separator_x: Option<i32>,
    pub glyph_advance: i32,
}

impl MenuMetrics {
    pub const fn for_era(era: MenuEra) -> Self {
        match era {
            MenuEra::Win11Light | MenuEra::Win11Dark => Self {
                corner_radius: 8,
                shadow_radius: 12,
                shadow_offset_y: 4,
                border_thickness: 1,
                padding_x: 4,
                padding_y: 4,
                quick_bar_height: 44,
                quick_btn_size: 32,
                quick_btn_radius: 4,
                quick_btn_gap: 6,
                row_height: 32,
                row_inset_x: 4,
                row_pill_radius: 4,
                separator_height: 9,
                icon_gutter_w: 32,
                icon_size: 16,
                chevron_gutter_w: 22,
                shortcut_gap: 20,
                right_text_padding: 12,
                min_width: 248,
                max_width: 368,
                submenu_overlap_x: 4,
                gutter_separator_x: None,
                glyph_advance: 7,
            },
            MenuEra::Win10Light | MenuEra::Win10Dark => Self {
                corner_radius: 0,
                shadow_radius: 8,
                shadow_offset_y: 3,
                border_thickness: 1,
                padding_x: 0,
                padding_y: 4,
                quick_bar_height: 0,
                quick_btn_size: 0,
                quick_btn_radius: 0,
                quick_btn_gap: 0,
                row_height: 30,
                row_inset_x: 0,
                row_pill_radius: 0,
                separator_height: 9,
                icon_gutter_w: 32,
                icon_size: 16,
                chevron_gutter_w: 22,
                shortcut_gap: 20,
                right_text_padding: 12,
                min_width: 224,
                max_width: 352,
                submenu_overlap_x: 2,
                gutter_separator_x: None,
                glyph_advance: 7,
            },
            MenuEra::Win81Metro => Self {
                corner_radius: 0,
                shadow_radius: 4,
                shadow_offset_y: 2,
                border_thickness: 1,
                padding_x: 0,
                padding_y: 4,
                quick_bar_height: 0,
                quick_btn_size: 0,
                quick_btn_radius: 0,
                quick_btn_gap: 0,
                row_height: 32,
                row_inset_x: 0,
                row_pill_radius: 0,
                separator_height: 9,
                icon_gutter_w: 32,
                icon_size: 16,
                chevron_gutter_w: 22,
                shortcut_gap: 20,
                right_text_padding: 12,
                min_width: 224,
                max_width: 352,
                submenu_overlap_x: 2,
                gutter_separator_x: None,
                glyph_advance: 7,
            },
            MenuEra::Win7 => Self {
                corner_radius: 0,
                shadow_radius: 4,
                shadow_offset_y: 2,
                border_thickness: 2,
                padding_x: 2,
                padding_y: 2,
                quick_bar_height: 0,
                quick_btn_size: 0,
                quick_btn_radius: 0,
                quick_btn_gap: 0,
                row_height: 22,
                row_inset_x: 2,
                row_pill_radius: 2,
                separator_height: 7,
                icon_gutter_w: 32,
                icon_size: 16,
                chevron_gutter_w: 18,
                shortcut_gap: 18,
                right_text_padding: 10,
                min_width: 192,
                max_width: 320,
                submenu_overlap_x: 3,
                gutter_separator_x: Some(28),
                glyph_advance: 6,
            },
            MenuEra::Xp => Self {
                corner_radius: 0,
                shadow_radius: 3,
                shadow_offset_y: 2,
                border_thickness: 1,
                padding_x: 2,
                padding_y: 2,
                quick_bar_height: 0,
                quick_btn_size: 0,
                quick_btn_radius: 0,
                quick_btn_gap: 0,
                row_height: 22,
                row_inset_x: 2,
                row_pill_radius: 0,
                separator_height: 7,
                icon_gutter_w: 22,
                icon_size: 16,
                chevron_gutter_w: 16,
                shortcut_gap: 16,
                right_text_padding: 8,
                min_width: 172,
                max_width: 300,
                submenu_overlap_x: 3,
                gutter_separator_x: None,
                glyph_advance: 6,
            },
            MenuEra::Classic => Self {
                corner_radius: 0,
                shadow_radius: 0,
                shadow_offset_y: 0,
                border_thickness: 3,
                padding_x: 3,
                padding_y: 3,
                quick_bar_height: 0,
                quick_btn_size: 0,
                quick_btn_radius: 0,
                quick_btn_gap: 0,
                row_height: 22,
                row_inset_x: 3,
                row_pill_radius: 0,
                separator_height: 8,
                icon_gutter_w: 22,
                icon_size: 16,
                chevron_gutter_w: 16,
                shortcut_gap: 16,
                right_text_padding: 8,
                min_width: 172,
                max_width: 300,
                submenu_overlap_x: 3,
                gutter_separator_x: None,
                glyph_advance: 6,
            },
        }
    }
}

/// Layout rectangle for one Windows 11 quick-action bar button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuickActionLayout {
    pub index: usize,
    pub rect: Rect,
    pub icon_rect: Rect,
}

/// Layout rectangles for one vertical menu row (action, submenu, or separator).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RowLayout {
    pub item_index: usize,
    pub rect: Rect,
    pub pill_rect: Rect,
    pub icon_rect: Rect,
    pub label_x: i32,
    pub shortcut_right_x: i32,
    pub chevron_rect: Rect,
    pub is_separator: bool,
}

/// Computed layout for a single popup menu panel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuLayout {
    pub width: i32,
    pub height: i32,
    pub quick_bar_rect: Option<Rect>,
    pub quick_bar_separator_rect: Option<Rect>,
    pub quick_actions: Vec<QuickActionLayout>,
    pub rows: Vec<RowLayout>,
}

/// Hit-test result in menu-local coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HitTarget {
    None,
    QuickAction(usize),
    Item(usize),
}

impl MenuLayout {
    pub fn hit_test(&self, local_x: i32, local_y: i32) -> HitTarget {
        if local_x < 0 || local_y < 0 || local_x >= self.width || local_y >= self.height {
            return HitTarget::None;
        }
        for qa in &self.quick_actions {
            if qa.rect.contains(local_x, local_y) {
                return HitTarget::QuickAction(qa.index);
            }
        }
        for row in &self.rows {
            if !row.is_separator && row.rect.contains(local_x, local_y) {
                return HitTarget::Item(row.item_index);
            }
        }
        HitTarget::None
    }
}

fn measure_text_px(text: &str, glyph_advance: i32, bold: bool) -> i32 {
    if crate::ported::text_render::has_host_text_renderer() {
        crate::ported::text_render::measure_text_px(
            text,
            crate::ported::text_render::TextStyle::new(11.0, bold, false, false),
        )
    } else {
        (text.chars().count() as i32) * glyph_advance
    }
}

/// Computes exact panel dimensions, quick-action bar slots, and item row bounds.
pub fn compute_menu_layout(
    era: MenuEra,
    quick_actions: &[QuickActionButton],
    items: &[MenuItem],
) -> MenuLayout {
    let m = MenuMetrics::for_era(era);
    let has_quick_bar = era.is_win11() && !quick_actions.is_empty();

    // Determine required width from labels, shortcuts, and quick-action bar.
    let mut content_w = m.min_width;
    if has_quick_bar {
        let count = quick_actions.len() as i32;
        let bar_needed =
            m.padding_x * 2 + 12 + count * m.quick_btn_size + (count - 1).max(0) * m.quick_btn_gap;
        if bar_needed > content_w {
            content_w = bar_needed;
        }
    }

    for item in items {
        if item.is_separator() {
            continue;
        }
        let display_label = super::parse_mnemonic(&item.label).display_text;
        let label_w = measure_text_px(&display_label, m.glyph_advance, item.default_bold);
        let shortcut_w = item
            .shortcut
            .as_deref()
            .map(|s| m.shortcut_gap + measure_text_px(s, m.glyph_advance, false))
            .unwrap_or(0);
        let trailing_w = if item.is_submenu() {
            m.chevron_gutter_w + m.right_text_padding
        } else {
            m.right_text_padding
        };
        let row_w = m.row_inset_x * 2
            + m.icon_gutter_w
            + 4
            + label_w
            + shortcut_w
            + trailing_w;
        if row_w > content_w {
            content_w = row_w;
        }
    }

    let width = content_w.clamp(m.min_width, m.max_width);
    let mut y = m.padding_y;

    let mut quick_bar_rect = None;
    let mut quick_bar_separator_rect = None;
    let mut qa_layouts = Vec::new();

    if has_quick_bar {
        let bar = Rect::new(m.border_thickness, y, width - m.border_thickness * 2, m.quick_bar_height);
        quick_bar_rect = Some(bar);

        let count = quick_actions.len() as i32;
        let total_btns_w = count * m.quick_btn_size + (count - 1).max(0) * m.quick_btn_gap;
        let start_x = ((width - total_btns_w) / 2).max(m.padding_x + 4);
        let btn_y = y + (m.quick_bar_height - m.quick_btn_size) / 2;

        for (i, _) in quick_actions.iter().enumerate() {
            let bx = start_x + (i as i32) * (m.quick_btn_size + m.quick_btn_gap);
            let rect = Rect::new(bx, btn_y, m.quick_btn_size, m.quick_btn_size);
            let icon_rect = Rect::new(
                bx + (m.quick_btn_size - m.icon_size) / 2,
                btn_y + (m.quick_btn_size - m.icon_size) / 2,
                m.icon_size,
                m.icon_size,
            );
            qa_layouts.push(QuickActionLayout {
                index: i,
                rect,
                icon_rect,
            });
        }

        y += m.quick_bar_height;
        quick_bar_separator_rect = Some(Rect::new(0, y, width, m.separator_height));
        y += m.separator_height;
    }

    let mut rows = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        if item.is_separator() {
            let rect = Rect::new(0, y, width, m.separator_height);
            rows.push(RowLayout {
                item_index: idx,
                rect,
                pill_rect: rect,
                icon_rect: Rect::default(),
                label_x: 0,
                shortcut_right_x: 0,
                chevron_rect: Rect::default(),
                is_separator: true,
            });
            y += m.separator_height;
        } else {
            let h = m.row_height;
            let rect = Rect::new(0, y, width, h);
            let pill_rect = Rect::new(
                m.row_inset_x,
                y,
                (width - m.row_inset_x * 2).max(1),
                h,
            );
            let icon_x = pill_rect.x + (m.icon_gutter_w - m.icon_size) / 2;
            let icon_y = y + (h - m.icon_size) / 2;
            let icon_rect = Rect::new(icon_x, icon_y, m.icon_size, m.icon_size);
            let label_x = pill_rect.x + m.icon_gutter_w + 4;
            let chevron_rect = Rect::new(
                pill_rect.right() - m.chevron_gutter_w,
                y + (h - 12) / 2,
                m.chevron_gutter_w,
                12,
            );
            let shortcut_right_x = pill_rect.right() - m.right_text_padding;

            rows.push(RowLayout {
                item_index: idx,
                rect,
                pill_rect,
                icon_rect,
                label_x,
                shortcut_right_x,
                chevron_rect,
                is_separator: false,
            });
            y += h;
        }
    }

    let height = y + m.padding_y;

    MenuLayout {
        width,
        height,
        quick_bar_rect,
        quick_bar_separator_rect,
        quick_actions: qa_layouts,
        rows,
    }
}

/// Clamps the root popup at `(x, y)` inside `work_area`, flipping left or
/// upward when it would overflow the right or bottom edge so the menu never
/// clips offscreen or overlaps a taskbar on any edge.
pub fn clamp_root_popup_in_work_area(
    x: i32,
    y: i32,
    menu_w: i32,
    menu_h: i32,
    work_area: Rect,
) -> Rect {
    let min_x = work_area.x;
    let min_y = work_area.y;
    let max_x = work_area.right();
    let max_y = work_area.bottom();

    let mut px = x;
    let mut py = y;

    if px + menu_w > max_x {
        let flipped = x - menu_w;
        px = if flipped >= min_x && flipped + menu_w <= max_x {
            flipped
        } else {
            (max_x - menu_w).max(min_x)
        };
    }
    if px < min_x {
        px = min_x;
    }

    if py + menu_h > max_y {
        let flipped = y - menu_h;
        py = if flipped >= min_y && flipped + menu_h <= max_y {
            flipped
        } else {
            (max_y - menu_h).max(min_y)
        };
    }
    if py < min_y {
        py = min_y;
    }

    Rect::new(px, py, menu_w, menu_h)
}

/// Clamps the root popup at `(x, y)` inside `(screen_w, screen_h)`, flipping
/// left or upward when it would overflow the right or bottom edge.
pub fn clamp_root_popup(
    x: i32,
    y: i32,
    menu_w: i32,
    menu_h: i32,
    screen_w: i32,
    screen_h: i32,
) -> Rect {
    clamp_root_popup_in_work_area(x, y, menu_w, menu_h, Rect::new(0, 0, screen_w, screen_h))
}

/// Positions a cascading submenu adjacent to its parent item row inside
/// `work_area`, flipping left on right-edge overflow and upward on bottom-edge
/// overflow so the submenu never clips offscreen or overlaps the taskbar.
pub fn place_submenu_popup_in_work_area(
    parent_rect: Rect,
    item_rect: Rect,
    sub_w: i32,
    sub_h: i32,
    work_area: Rect,
    era: MenuEra,
) -> Rect {
    let m = MenuMetrics::for_era(era);
    let min_x = work_area.x;
    let min_y = work_area.y;
    let max_x = work_area.right();
    let max_y = work_area.bottom();

    let right_x = parent_rect.right() - m.submenu_overlap_x;
    let mut px = if right_x + sub_w <= max_x {
        right_x
    } else {
        let left_x = parent_rect.x - sub_w + m.submenu_overlap_x;
        if left_x >= min_x {
            left_x
        } else {
            (max_x - sub_w).max(min_x)
        }
    };
    if px < min_x {
        px = min_x;
    }

    let mut py = item_rect.y - m.padding_y;
    if py + sub_h > max_y {
        let flipped_up = item_rect.bottom() + m.padding_y - sub_h;
        py = if flipped_up >= min_y {
            flipped_up
        } else {
            (max_y - sub_h).max(min_y)
        };
    }
    if py < min_y {
        py = min_y;
    }

    Rect::new(px, py, sub_w, sub_h)
}

/// Positions a cascading submenu adjacent to its parent item row, flipping to
/// the left side if opening to the right would overflow `screen_w`.
pub fn place_submenu_popup(
    parent_rect: Rect,
    item_rect: Rect,
    sub_w: i32,
    sub_h: i32,
    screen_w: i32,
    screen_h: i32,
    era: MenuEra,
) -> Rect {
    place_submenu_popup_in_work_area(
        parent_rect,
        item_rect,
        sub_w,
        sub_h,
        Rect::new(0, 0, screen_w, screen_h),
        era,
    )
}
