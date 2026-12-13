//! NT 5.1 Classic and Windows XP two-column Start Menu layout.
//!
//! Reference files studied:
//! - `shell/explorer/startmnu.cpp` / `startmnu.h` (`CStartMenuHost`)
//! - `shell/explorer/desktop2/deskhost.cpp` (`CDesktopHost::_ComputeActualSize`,
//!   `SPP_USERPANE`, `SPP_PROGLIST`, `SPP_MOREPROGRAMS`, `SPP_PLACESLIST`,
//!   `SPP_LOGOFF`)

use alloc::string::String;
use alloc::vec::Vec;

use super::nc_draw::Rect;
use super::tray_layout::TrayEdge;

// Default pane dimensions from `shell/explorer/desktop2/deskhost.cpp:145-149`.
pub const XP_USER_PANE_WIDTH: i32 = 380;
pub const XP_USER_PANE_HEIGHT: i32 = 40;
pub const XP_PROGLIST_WIDTH: i32 = 190;
pub const XP_PROGLIST_DEFAULT_HEIGHT: i32 = 330;
pub const XP_MOREPROG_WIDTH: i32 = 190;
pub const XP_MOREPROG_HEIGHT: i32 = 30;
pub const XP_PLACES_WIDTH: i32 = 190;
pub const XP_PLACES_DEFAULT_HEIGHT: i32 = 360;
pub const XP_LOGOFF_WIDTH: i32 = 380;
pub const XP_LOGOFF_HEIGHT: i32 = 40;

pub const CLASSIC_BANNER_WIDTH: i32 = 21;
pub const CLASSIC_MENU_WIDTH: i32 = 176;
pub const CLASSIC_ITEM_HEIGHT_LARGE: i32 = 32;
pub const CLASSIC_ITEM_HEIGHT_SMALL: i32 = 22;
pub const CLASSIC_SEPARATOR_HEIGHT: i32 = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuStyle {
    Classic { small_icons: bool },
    XpTwoColumn,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuItem {
    pub id: u32,
    pub label: String,
    pub has_submenu: bool,
    pub is_separator: bool,
}

impl StartMenuItem {
    pub fn item(id: u32, label: &str, has_submenu: bool) -> Self {
        Self {
            id,
            label: String::from(label),
            has_submenu,
            is_separator: false,
        }
    }

    pub fn separator() -> Self {
        Self {
            id: 0,
            label: String::new(),
            has_submenu: false,
            is_separator: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PositionedMenuItem {
    pub id: u32,
    pub label: String,
    pub rect: Rect,
    pub has_submenu: bool,
    pub is_separator: bool,
}

/// Which region of the Start Menu was hit by a pointer coordinate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuHit {
    UserPane,
    ProgramItem(u32),
    AllPrograms,
    PlacesItem(u32),
    LogOff,
    TurnOffComputer,
    ClassicBanner,
    ClassicItem(u32),
}

/// Computed layout for either the Classic or XP two-column Start Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuLayout {
    pub style: StartMenuStyle,
    pub window_rect: Rect,
    pub clipped: bool,
    // XP two-column 5-pane geometry (`deskhost.cpp:455-459`).
    pub user_pane_rect: Rect,
    pub prog_list_rect: Rect,
    pub more_programs_rect: Rect,
    pub places_list_rect: Rect,
    pub logoff_pane_rect: Rect,
    pub logoff_button_rect: Rect,
    pub turnoff_button_rect: Rect,
    // Classic banner rect.
    pub classic_banner_rect: Rect,
    // Positioned entries.
    pub left_items: Vec<PositionedMenuItem>,
    pub right_items: Vec<PositionedMenuItem>,
}

impl StartMenuLayout {
    /// Compute the XP two-column Start Menu layout (`CDesktopHost::_ComputeActualSize`).
    pub fn compute_xp_two_column(
        monitor_rect: Rect,
        start_button_rect: Rect,
        edge: TrayEdge,
        mfu_items: &[StartMenuItem],
        places_items: &[StartMenuItem],
    ) -> Self {
        let cy_max = (start_button_rect.top - monitor_rect.top)
            .max(monitor_rect.bottom - start_button_rect.bottom);

        let user_h = XP_USER_PANE_HEIGHT;
        let more_prog_h = XP_MOREPROG_HEIGHT;
        let logoff_h = XP_LOGOFF_HEIGHT;

        let desired_mfu_h = Self::measure_xp_column_height(mfu_items, 36).max(XP_PROGLIST_DEFAULT_HEIGHT);
        let desired_places_h =
            Self::measure_xp_column_height(places_items, 28).max(XP_PLACES_DEFAULT_HEIGHT);

        let cy_places_max = (cy_max - (user_h + logoff_h)).max(more_prog_h);
        let cy_mfu_max = (cy_places_max - more_prog_h).max(0);

        let mut clipped = false;
        let mut mfu_h = desired_mfu_h;
        if mfu_h > cy_mfu_max {
            mfu_h = cy_mfu_max;
            clipped = true;
        }
        let mut places_h = desired_places_h;
        if places_h > cy_places_max {
            places_h = cy_places_max;
            clipped = true;
        }

        // Exact column balancing from `deskhost.cpp:432-435`:
        // ensure places_h == mfu_h + more_prog_h by growing the smaller side.
        if places_h > mfu_h + more_prog_h {
            mfu_h = places_h - more_prog_h;
        } else {
            places_h = mfu_h + more_prog_h;
        }

        let total_w = XP_USER_PANE_WIDTH;
        let total_h = user_h + mfu_h + more_prog_h + logoff_h;
        let window_rect = Self::anchor_popup(monitor_rect, start_button_rect, edge, total_w, total_h);

        let ox = window_rect.left;
        let oy = window_rect.top;
        let user_bottom = oy + user_h;
        let mfu_right = ox + XP_PROGLIST_WIDTH;
        let mfu_bottom = user_bottom + mfu_h;
        let more_bottom = mfu_bottom + more_prog_h;

        let user_pane_rect = Rect::new(ox, oy, ox + total_w, user_bottom);
        let prog_list_rect = Rect::new(ox, user_bottom, mfu_right, mfu_bottom);
        let more_programs_rect = Rect::new(ox, mfu_bottom, mfu_right, more_bottom);
        let places_list_rect = Rect::new(mfu_right, user_bottom, ox + total_w, user_bottom + places_h);
        let logoff_pane_rect = Rect::new(ox, more_bottom, ox + total_w, more_bottom + logoff_h);

        let turnoff_button_rect = Rect::new(
            logoff_pane_rect.right - 130,
            logoff_pane_rect.top + 6,
            logoff_pane_rect.right - 8,
            logoff_pane_rect.bottom - 6,
        );
        let logoff_button_rect = Rect::new(
            turnoff_button_rect.left - 86,
            logoff_pane_rect.top + 6,
            turnoff_button_rect.left - 6,
            logoff_pane_rect.bottom - 6,
        );

        let left_items = Self::position_column_items(prog_list_rect, mfu_items, 36);
        let right_items = Self::position_column_items(places_list_rect, places_items, 28);

        Self {
            style: StartMenuStyle::XpTwoColumn,
            window_rect,
            clipped,
            user_pane_rect,
            prog_list_rect,
            more_programs_rect,
            places_list_rect,
            logoff_pane_rect,
            logoff_button_rect,
            turnoff_button_rect,
            classic_banner_rect: Rect::default(),
            left_items,
            right_items,
        }
    }

    /// Compute the Classic single-column Start Menu layout (`startmnu.cpp`).
    pub fn compute_classic(
        monitor_rect: Rect,
        start_button_rect: Rect,
        edge: TrayEdge,
        small_icons: bool,
        items: &[StartMenuItem],
    ) -> Self {
        let item_h = if small_icons {
            CLASSIC_ITEM_HEIGHT_SMALL
        } else {
            CLASSIC_ITEM_HEIGHT_LARGE
        };
        let border = 3;
        let mut content_h = 0;
        for item in items {
            content_h += if item.is_separator {
                CLASSIC_SEPARATOR_HEIGHT
            } else {
                item_h
            };
        }
        let total_w = CLASSIC_BANNER_WIDTH + CLASSIC_MENU_WIDTH + border * 2;
        let total_h = (content_h + border * 2).max(item_h + border * 2);
        let window_rect = Self::anchor_popup(monitor_rect, start_button_rect, edge, total_w, total_h);

        let classic_banner_rect = Rect::new(
            window_rect.left + border,
            window_rect.top + border,
            window_rect.left + border + CLASSIC_BANNER_WIDTH,
            window_rect.bottom - border,
        );
        let list_rect = Rect::new(
            classic_banner_rect.right,
            window_rect.top + border,
            window_rect.right - border,
            window_rect.bottom - border,
        );

        let mut left_items = Vec::with_capacity(items.len());
        let mut y = list_rect.top;
        for item in items {
            let h = if item.is_separator {
                CLASSIC_SEPARATOR_HEIGHT
            } else {
                item_h
            };
            left_items.push(PositionedMenuItem {
                id: item.id,
                label: item.label.clone(),
                rect: Rect::new(list_rect.left, y, list_rect.right, y + h),
                has_submenu: item.has_submenu,
                is_separator: item.is_separator,
            });
            y += h;
        }

        Self {
            style: StartMenuStyle::Classic { small_icons },
            window_rect,
            clipped: false,
            user_pane_rect: Rect::default(),
            prog_list_rect: list_rect,
            more_programs_rect: Rect::default(),
            places_list_rect: Rect::default(),
            logoff_pane_rect: Rect::default(),
            logoff_button_rect: Rect::default(),
            turnoff_button_rect: Rect::default(),
            classic_banner_rect,
            left_items,
            right_items: Vec::new(),
        }
    }

    /// Hit-test a screen point against the computed Start Menu geometry.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<StartMenuHit> {
        if !self.window_rect.contains(x, y) {
            return None;
        }
        match self.style {
            StartMenuStyle::XpTwoColumn => {
                if self.user_pane_rect.contains(x, y) {
                    return Some(StartMenuHit::UserPane);
                }
                if self.more_programs_rect.contains(x, y) {
                    return Some(StartMenuHit::AllPrograms);
                }
                if self.logoff_button_rect.contains(x, y) {
                    return Some(StartMenuHit::LogOff);
                }
                if self.turnoff_button_rect.contains(x, y) {
                    return Some(StartMenuHit::TurnOffComputer);
                }
                for item in &self.left_items {
                    if !item.is_separator && item.rect.contains(x, y) {
                        return Some(StartMenuHit::ProgramItem(item.id));
                    }
                }
                for item in &self.right_items {
                    if !item.is_separator && item.rect.contains(x, y) {
                        return Some(StartMenuHit::PlacesItem(item.id));
                    }
                }
                None
            }
            StartMenuStyle::Classic { .. } => {
                if self.classic_banner_rect.contains(x, y) {
                    return Some(StartMenuHit::ClassicBanner);
                }
                for item in &self.left_items {
                    if !item.is_separator && item.rect.contains(x, y) {
                        return Some(StartMenuHit::ClassicItem(item.id));
                    }
                }
                None
            }
        }
    }

    fn measure_xp_column_height(items: &[StartMenuItem], row_h: i32) -> i32 {
        let mut h = 8;
        for item in items {
            h += if item.is_separator { 9 } else { row_h };
        }
        h
    }

    fn position_column_items(
        column_rect: Rect,
        items: &[StartMenuItem],
        row_h: i32,
    ) -> Vec<PositionedMenuItem> {
        let mut out = Vec::with_capacity(items.len());
        let mut y = column_rect.top + 4;
        for item in items {
            let h = if item.is_separator { 9 } else { row_h };
            if y + h > column_rect.bottom {
                break;
            }
            out.push(PositionedMenuItem {
                id: item.id,
                label: item.label.clone(),
                rect: Rect::new(column_rect.left + 6, y, column_rect.right - 6, y + h),
                has_submenu: item.has_submenu,
                is_separator: item.is_separator,
            });
            y += h;
        }
        out
    }

    fn anchor_popup(
        monitor_rect: Rect,
        start_button_rect: Rect,
        edge: TrayEdge,
        width: i32,
        height: i32,
    ) -> Rect {
        let (mut x, mut y) = match edge {
            TrayEdge::Bottom => (start_button_rect.left, start_button_rect.top - height),
            TrayEdge::Top => (start_button_rect.left, start_button_rect.bottom),
            TrayEdge::Left => (start_button_rect.right, start_button_rect.top),
            TrayEdge::Right => (start_button_rect.left - width, start_button_rect.top),
        };
        if x + width > monitor_rect.right {
            x = monitor_rect.right - width;
        }
        if x < monitor_rect.left {
            x = monitor_rect.left;
        }
        if y + height > monitor_rect.bottom {
            y = monitor_rect.bottom - height;
        }
        if y < monitor_rect.top {
            y = monitor_rect.top;
        }
        Rect::from_xywh(x, y, width, height)
    }
}
