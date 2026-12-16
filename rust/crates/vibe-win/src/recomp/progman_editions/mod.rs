//! Unified per-edition Program Manager (`progman.exe`) C11 -> 1:1 Rust port
//! across all 6 classic Windows eras:
//! Windows 3.0, Windows 3.1/3.11, Windows NT 3.1, Windows NT 3.51,
//! Windows 95/NT 4.0, and Windows 2000/XP.

#![forbid(unsafe_code)]

pub mod nt31;
pub mod nt351;
pub mod win2k_xp;
pub mod win30;
pub mod win31;
pub mod win95_nt4;

#[cfg(test)]
mod parity_suite;

/// Supported Windows eras for authentic `progman.exe` MDI shell dispatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProgmanEdition {
    Win30,
    Win31,
    Nt31,
    Nt351,
    Win95Nt4,
    Win2kXp,
}

impl ProgmanEdition {
    /// All 6 supported Program Manager eras from oldest to newest.
    pub const ALL: [Self; 6] = [
        Self::Win30,
        Self::Win31,
        Self::Nt31,
        Self::Nt351,
        Self::Win95Nt4,
        Self::Win2kXp,
    ];

    /// Authentic Win3.1-era `SM_CYCAPTION` interior height (18px across all 6 eras).
    pub const fn caption_height_px(self) -> i32 {
        18
    }

    /// Whether this era supports Windows NT Common vs Personal program groups.
    pub const fn has_common_groups(self) -> bool {
        matches!(self, Self::Nt31 | Self::Nt351 | Self::Win95Nt4 | Self::Win2kXp)
    }

    /// Whether this era uses Windows 95+ 3D caption chrome (`[_][口][X]`).
    pub const fn is_win95_chrome(self) -> bool {
        matches!(self, Self::Win95Nt4 | Self::Win2kXp)
    }

    /// Whether this era supports desktop/background right-click context menus (Win95+ only).
    pub const fn supports_desktop_context_menu(self) -> bool {
        matches!(self, Self::Win95Nt4 | Self::Win2kXp)
    }
}

/// Unified MDI coordinate rectangle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgmanRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl ProgmanRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
}

/// Era-independent summary of a Program Manager MDI child group window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanGroupSummary {
    pub id: u32,
    pub title: String,
    pub rect: ProgmanRect,
    pub minimized: bool,
    pub maximized: bool,
    pub is_common: bool,
    pub z_order: i32,
    pub item_count: usize,
}

/// Era-independent launch result when a Program Manager item is executed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanLaunchOutcome {
    pub group_id: u32,
    pub title: String,
    pub command: String,
}

/// Unified dispatcher wrapping all 6 authentic per-edition `progman.exe` engines.
#[derive(Debug, Clone)]
pub enum ProgmanEditionEngine {
    Win30(win30::ProgmanWin30),
    Win31(win31::ProgmanWin31State),
    Nt31(nt31::ProgmanNt31Shell),
    Nt351(nt351::ProgmanNt351State),
    Win95Nt4(win95_nt4::Win95Nt4Progman),
    Win2kXp(win2k_xp::ProgmanWin2kXp),
}

impl ProgmanEditionEngine {
    /// Creates an authentic per-edition `progman.exe` instance for `client_area`.
    pub fn new(edition: ProgmanEdition, client_area: ProgmanRect) -> Self {
        match edition {
            ProgmanEdition::Win30 => Self::Win30(win30::ProgmanWin30::new(
                win30::ProgmanWin30Rect::new(client_area.x, client_area.y, client_area.w, client_area.h),
            )),
            ProgmanEdition::Win31 => Self::Win31(win31::ProgmanWin31State::new(
                win31::ProgmanWin31Rect::new(client_area.x, client_area.y, client_area.w, client_area.h),
            )),
            ProgmanEdition::Nt31 => Self::Nt31(nt31::ProgmanNt31Shell::new(
                nt31::ProgmanNt31Rect::new(client_area.x, client_area.y, client_area.w, client_area.h),
            )),
            ProgmanEdition::Nt351 => Self::Nt351(nt351::ProgmanNt351State::new(
                nt351::ProgmanNt351Rect::new(client_area.x, client_area.y, client_area.w, client_area.h),
            )),
            ProgmanEdition::Win95Nt4 => Self::Win95Nt4(win95_nt4::Win95Nt4Progman::new(
                win95_nt4::Progman95Rect::new(client_area.x, client_area.y, client_area.w, client_area.h),
            )),
            ProgmanEdition::Win2kXp => Self::Win2kXp(win2k_xp::ProgmanWin2kXp::new(
                win2k_xp::ProgmanWin2kXpTheme::Win2000Classic,
                win2k_xp::MdiRect::new(client_area.x, client_area.y, client_area.w, client_area.h),
            )),
        }
    }

    pub const fn edition(&self) -> ProgmanEdition {
        match self {
            Self::Win30(_) => ProgmanEdition::Win30,
            Self::Win31(_) => ProgmanEdition::Win31,
            Self::Nt31(_) => ProgmanEdition::Nt31,
            Self::Nt351(_) => ProgmanEdition::Nt351,
            Self::Win95Nt4(_) => ProgmanEdition::Win95Nt4,
            Self::Win2kXp(_) => ProgmanEdition::Win2kXp,
        }
    }

    pub const fn caption_height_px(&self) -> i32 {
        match self {
            Self::Win30(_) => win30::ProgmanWin30Metrics::authentic().caption_interior_height,
            Self::Win31(_) => win31::PROGMAN_WIN31_CAPTION_INTERIOR_PX,
            Self::Nt31(_) => nt31::PROGMAN_NT31_CAPTION_HEIGHT_PX,
            Self::Nt351(_) => nt351::PROGMAN_NT351_CAPTION_HEIGHT_PX,
            Self::Win95Nt4(_) => win95_nt4::PROGMAN95_CAPTION_HEIGHT,
            Self::Win2kXp(_) => win2k_xp::PM_WIN2K_CAPTION_HEIGHT,
        }
    }

    /// Returns all MDI child groups in the current Program Manager instance.
    pub fn groups(&self) -> Vec<ProgmanGroupSummary> {
        match self {
            Self::Win30(s) => s
                .groups()
                .map(|g| ProgmanGroupSummary {
                    id: g.group_id,
                    title: g.title.clone(),
                    rect: ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height),
                    minimized: g.state == win30::ProgmanWin30GroupState::Minimized,
                    maximized: g.state == win30::ProgmanWin30GroupState::Maximized,
                    is_common: false,
                    z_order: g.z_order,
                    item_count: g.items.len(),
                })
                .collect(),
            Self::Win31(s) => s
                .groups()
                .map(|g| ProgmanGroupSummary {
                    id: g.id,
                    title: g.title.clone(),
                    rect: ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height),
                    minimized: g.state == win31::ProgmanWin31GroupState::Minimized,
                    maximized: g.state == win31::ProgmanWin31GroupState::Maximized,
                    is_common: false,
                    z_order: g.z_order,
                    item_count: g.items.len(),
                })
                .collect(),
            Self::Nt31(s) => s
                .groups()
                .iter()
                .map(|g| ProgmanGroupSummary {
                    id: g.group_id,
                    title: g.title.clone(),
                    rect: ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height),
                    minimized: g.state == nt31::ProgmanNt31GroupState::Minimized,
                    maximized: g.state == nt31::ProgmanNt31GroupState::Maximized,
                    is_common: g.scope == nt31::ProgmanNt31GroupScope::Common,
                    z_order: g.z_order,
                    item_count: g.items.len(),
                })
                .collect(),
            Self::Nt351(s) => s
                .groups()
                .iter()
                .map(|g| ProgmanGroupSummary {
                    id: g.id,
                    title: g.title.clone(),
                    rect: ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height),
                    minimized: g.state == nt351::ProgmanNt351WindowState::Minimized,
                    maximized: g.state == nt351::ProgmanNt351WindowState::Maximized,
                    is_common: g.is_common(),
                    z_order: g.z_order,
                    item_count: g.items.len(),
                })
                .collect(),
            Self::Win95Nt4(s) => s
                .groups_by_z_order()
                .into_iter()
                .map(|g| ProgmanGroupSummary {
                    id: g.id,
                    title: g.title.clone(),
                    rect: ProgmanRect::new(g.rect.x, g.rect.y, g.rect.w, g.rect.h),
                    minimized: g.state == win95_nt4::Progman95GroupState::Minimized,
                    maximized: g.state == win95_nt4::Progman95GroupState::Maximized,
                    is_common: g.is_common,
                    z_order: g.z_order as i32,
                    item_count: g.items.len(),
                })
                .collect(),
            Self::Win2kXp(s) => s
                .groups
                .iter()
                .map(|g| ProgmanGroupSummary {
                    id: g.id,
                    title: g.title.clone(),
                    rect: ProgmanRect::new(g.rect.x, g.rect.y, g.rect.w, g.rect.h),
                    minimized: g.minimized,
                    maximized: g.maximized,
                    is_common: g.is_common,
                    z_order: g.z_order as i32,
                    item_count: g.items.len(),
                })
                .collect(),
        }
    }

    pub fn group_rect(&self, group_id: u32) -> Option<ProgmanRect> {
        match self {
            Self::Win30(s) => s.group(group_id).map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height)),
            Self::Win31(s) => s.group(group_id).map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height)),
            Self::Nt31(s) => s.group(group_id).map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height)),
            Self::Nt351(s) => s.group(group_id).map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.width, g.rect.height)),
            Self::Win95Nt4(s) => s.group(group_id).map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.w, g.rect.h)),
            Self::Win2kXp(s) => s.group(group_id).map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.w, g.rect.h)),
        }
    }

    pub fn is_group_minimized(&self, group_id: u32) -> bool {
        match self {
            Self::Win30(s) => s
                .group(group_id)
                .is_some_and(|g| g.state == win30::ProgmanWin30GroupState::Minimized),
            Self::Win31(s) => s
                .group(group_id)
                .is_some_and(|g| g.state == win31::ProgmanWin31GroupState::Minimized),
            Self::Nt31(s) => s
                .group(group_id)
                .is_some_and(|g| g.state == nt31::ProgmanNt31GroupState::Minimized),
            Self::Nt351(s) => s
                .group(group_id)
                .is_some_and(|g| g.state == nt351::ProgmanNt351WindowState::Minimized),
            Self::Win95Nt4(s) => s
                .group(group_id)
                .is_some_and(|g| g.state == win95_nt4::Progman95GroupState::Minimized),
            Self::Win2kXp(s) => s.group(group_id).is_some_and(|g| g.minimized),
        }
    }

    pub fn active_group_id(&self) -> Option<u32> {
        match self {
            Self::Win30(s) => s.active_group_id(),
            Self::Win31(s) => s.active_group().map(|g| g.id),
            Self::Nt31(s) => s.active_group().map(|g| g.group_id),
            Self::Nt351(s) => s.active_group().map(|g| g.id),
            Self::Win95Nt4(s) => s.active_group_id,
            Self::Win2kXp(s) => s.active_group_id,
        }
    }

    /// Raises `group_id` to the top of the MDI z-order and marks it active.
    pub fn focus_group(&mut self, group_id: u32) -> bool {
        match self {
            Self::Win30(s) => s.focus_group(group_id),
            Self::Win31(s) => s.focus_group(group_id),
            Self::Nt31(s) => s.focus_group(group_id),
            Self::Nt351(s) => s.focus_group(group_id),
            Self::Win95Nt4(s) => s.focus_group(group_id),
            Self::Win2kXp(s) => s.focus_group(group_id),
        }
    }

    /// Drags an open MDI child group window by `(dx, dy)` inside the MDI client area.
    pub fn drag_group_by(&mut self, group_id: u32, dx: i32, dy: i32) -> Option<ProgmanRect> {
        match self {
            Self::Win30(s) => s
                .drag_group_titlebar(group_id, dx, dy)
                .map(|r| ProgmanRect::new(r.x, r.y, r.width, r.height)),
            Self::Win31(s) => {
                s.focus_group(group_id);
                let r = s.group(group_id)?.rect;
                let gx = r.x + 28;
                let gy = r.y + 8;
                s.begin_group_drag(gx, gy)?;
                let next = s.update_group_drag(gx + dx, gy + dy);
                s.end_group_drag();
                next.map(|nr| ProgmanRect::new(nr.x, nr.y, nr.width, nr.height))
            }
            Self::Nt31(s) => {
                let r = s.group(group_id)?.rect;
                let gx = r.x + 24;
                let gy = r.y + 8;
                if !s.begin_group_drag(group_id, gx, gy) {
                    return None;
                }
                let next = s.update_group_drag(gx + dx, gy + dy);
                s.end_group_drag(true);
                next.map(|nr| ProgmanRect::new(nr.x, nr.y, nr.width, nr.height))
            }
            Self::Nt351(s) => {
                let r = s.group(group_id)?.rect;
                s.drag_group_to(group_id, r.x + dx, r.y + dy)
                    .map(|nr| ProgmanRect::new(nr.x, nr.y, nr.width, nr.height))
            }
            Self::Win95Nt4(s) => {
                let r = s.group(group_id)?.rect;
                let gx = r.x + 24;
                let gy = r.y + 8;
                if !s.begin_group_drag(group_id, gx, gy) {
                    return None;
                }
                let next = s.update_group_drag(gx + dx, gy + dy);
                s.end_group_drag();
                next.map(|nr| ProgmanRect::new(nr.x, nr.y, nr.w, nr.h))
            }
            Self::Win2kXp(s) => {
                let r = s.group(group_id)?.rect;
                let gx = r.x + 24;
                let gy = r.y + 8;
                if !s.begin_group_drag(group_id, gx, gy) {
                    return None;
                }
                s.update_group_drag(gx + dx, gy + dy);
                s.end_drag();
                s.group(group_id)
                    .map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.w, g.rect.h))
            }
        }
    }

    /// Resizes an open MDI child group window to `(new_w, new_h)`.
    pub fn resize_group(&mut self, group_id: u32, new_w: i32, new_h: i32) -> Option<ProgmanRect> {
        match self {
            Self::Win30(s) => s
                .resize_group(group_id, new_w, new_h)
                .map(|r| ProgmanRect::new(r.x, r.y, r.width, r.height)),
            Self::Win31(s) => s
                .resize_group(group_id, new_w, new_h)
                .map(|r| ProgmanRect::new(r.x, r.y, r.width, r.height)),
            Self::Nt31(s) => s
                .resize_group(group_id, new_w, new_h)
                .map(|r| ProgmanRect::new(r.x, r.y, r.width, r.height)),
            Self::Nt351(s) => s
                .resize_group(group_id, new_w, new_h)
                .map(|r| ProgmanRect::new(r.x, r.y, r.width, r.height)),
            Self::Win95Nt4(s) => {
                if s.resize_group(group_id, new_w, new_h) {
                    self.group_rect(group_id)
                } else {
                    None
                }
            }
            Self::Win2kXp(s) => {
                let r = s.group(group_id)?.rect;
                let sx = r.x + r.w;
                let sy = r.y + r.h;
                if !s.begin_group_resize(group_id, sx, sy) {
                    return None;
                }
                s.update_group_resize(r.x + new_w, r.y + new_h);
                s.end_drag();
                s.group(group_id)
                    .map(|g| ProgmanRect::new(g.rect.x, g.rect.y, g.rect.w, g.rect.h))
            }
        }
    }

    /// Minimizes a group window to a uniform icon at the bottom of the MDI client.
    pub fn minimize_group(&mut self, group_id: u32) -> bool {
        match self {
            Self::Win30(s) => s.minimize_group(group_id).is_some(),
            Self::Win31(s) => s.minimize_group(group_id),
            Self::Nt31(s) => s.minimize_group(group_id),
            Self::Nt351(s) => s.minimize_group(group_id),
            Self::Win95Nt4(s) => s.minimize_group(group_id),
            Self::Win2kXp(s) => s.minimize_group(group_id),
        }
    }

    /// Restores a minimized or maximized group window to its saved bounds.
    pub fn restore_group(&mut self, group_id: u32) -> bool {
        match self {
            Self::Win30(s) => s.restore_group(group_id).is_some(),
            Self::Win31(s) => s.restore_group(group_id).is_some(),
            Self::Nt31(s) => s.restore_group(group_id),
            Self::Nt351(s) => s.restore_group(group_id),
            Self::Win95Nt4(s) => s.restore_group(group_id),
            Self::Win2kXp(s) => s.restore_group(group_id),
        }
    }

    /// Maximizes a group window across the MDI client area.
    pub fn maximize_group(&mut self, group_id: u32) -> bool {
        match self {
            Self::Win30(s) => s.maximize_group(group_id).is_some(),
            Self::Win31(s) => s.maximize_group(group_id).is_some(),
            Self::Nt31(s) => s.maximize_group(group_id),
            Self::Nt351(s) => s.maximize_group(group_id),
            Self::Win95Nt4(s) => s.maximize_group(group_id),
            Self::Win2kXp(s) => s.maximize_group(group_id),
        }
    }

    /// Window -> Cascade across all open MDI groups.
    pub fn cascade_groups(&mut self) {
        match self {
            Self::Win30(s) => {
                let _ = s.window_cascade();
            }
            Self::Win31(s) => {
                let _ = s.cascade_groups();
            }
            Self::Nt31(s) => {
                let _ = s.cascade_groups();
            }
            Self::Nt351(s) => s.cascade_groups(),
            Self::Win95Nt4(s) => {
                let _ = s.cascade_groups();
            }
            Self::Win2kXp(s) => {
                let _ = s.window_cascade();
            }
        }
    }

    /// Window -> Tile across all open MDI groups.
    pub fn tile_groups(&mut self) {
        match self {
            Self::Win30(s) => {
                let _ = s.window_tile();
            }
            Self::Win31(s) => {
                let _ = s.tile_groups();
            }
            Self::Nt31(s) => {
                let _ = s.tile_groups();
            }
            Self::Nt351(s) => s.tile_groups(),
            Self::Win95Nt4(s) => {
                let _ = s.tile_groups(true);
            }
            Self::Win2kXp(s) => {
                let _ = s.window_tile();
            }
        }
    }

    /// Window -> Arrange Icons for the active group and minimized group icons.
    pub fn arrange_icons(&mut self) {
        match self {
            Self::Win30(s) => {
                s.window_arrange_icons();
                s.arrange_minimized_group_icons();
            }
            Self::Win31(s) => {
                let _ = s.arrange_icons();
                let _ = s.arrange_minimized_group_icons();
            }
            Self::Nt31(s) => {
                let _ = s.arrange_icons();
                let _ = s.arrange_minimized_icons();
            }
            Self::Nt351(s) => s.arrange_icons(),
            Self::Win95Nt4(s) => {
                if let Some(id) = s.active_group_id {
                    let _ = s.arrange_icons(id);
                }
                let _ = s.arrange_minimized_icons();
            }
            Self::Win2kXp(s) => {
                let _ = s.window_arrange_icons();
            }
        }
    }

    /// Launches the first program item inside `group_id`.
    pub fn launch_first_item(&mut self, group_id: u32) -> Option<ProgmanLaunchOutcome> {
        match self {
            Self::Win30(s) => {
                let item_id = s.group(group_id)?.items.first()?.item_id;
                let ev = s.file_open_item(group_id, item_id)?;
                Some(ProgmanLaunchOutcome {
                    group_id,
                    title: ev.title,
                    command: ev.command_line,
                })
            }
            Self::Win31(s) => {
                let item_id = s.group(group_id)?.items.first()?.id;
                let req = s.double_click_item(group_id, item_id)?;
                Some(ProgmanLaunchOutcome {
                    group_id,
                    title: req.title,
                    command: req.command_line,
                })
            }
            Self::Nt31(s) => {
                let item_id = s.group(group_id)?.items.first()?.item_id;
                let res = s.launch_item(group_id, item_id)?;
                Some(ProgmanLaunchOutcome {
                    group_id,
                    title: res.title,
                    command: res.command,
                })
            }
            Self::Nt351(s) => {
                let item_id = s.group(group_id)?.items.first()?.id;
                let rec = s.launch_item(group_id, item_id)?;
                Some(ProgmanLaunchOutcome {
                    group_id,
                    title: rec.item_title,
                    command: rec.command_line,
                })
            }
            Self::Win95Nt4(s) => {
                let ev = s.launch_item(group_id, 0)?;
                Some(ProgmanLaunchOutcome {
                    group_id,
                    title: ev.title,
                    command: ev.command,
                })
            }
            Self::Win2kXp(s) => {
                let ev = s.launch_item(group_id, 0)?;
                Some(ProgmanLaunchOutcome {
                    group_id,
                    title: ev.title,
                    command: ev.command,
                })
            }
        }
    }
}

#[cfg(test)]
mod unified_tests {
    use super::*;

    #[test]
    fn unified_engine_supports_multi_group_drag_resize_focus_min_restore_cascade_tile_and_launch() {
        let client = ProgmanRect::new(0, 0, 640, 440);
        for edition in ProgmanEdition::ALL {
            let mut eng = ProgmanEditionEngine::new(edition, client);
            assert_eq!(eng.edition(), edition);
            assert_eq!(eng.caption_height_px(), 18);

            let groups = eng.groups();
            assert!(
                groups.len() >= 5,
                "{edition:?} must expose >= 5 MDI groups, got {}",
                groups.len()
            );

            // Pick two distinct groups and ensure both are restored/open.
            let g0 = groups[0].id;
            let g1 = groups[1].id;
            let _ = eng.restore_group(g0);
            let _ = eng.restore_group(g1);

            // Focus switching updates active_group_id cleanly.
            assert!(eng.focus_group(g1));
            assert_eq!(eng.active_group_id(), Some(g1));
            assert!(eng.focus_group(g0));
            assert_eq!(eng.active_group_id(), Some(g0));

            // Multi-group dragging: move g0 and g1 independently.
            let r0_before = eng.group_rect(g0).unwrap();
            let r0_after = eng.drag_group_by(g0, 32, 24).unwrap();
            assert_ne!(
                (r0_after.x, r0_after.y),
                (r0_before.x, r0_before.y),
                "{edition:?} dragging g0 must change its position"
            );
            let r1_before = eng.group_rect(g1).unwrap();
            let r1_after = eng.drag_group_by(g1, 24, 18).unwrap();
            assert_ne!(
                (r1_after.x, r1_after.y),
                (r1_before.x, r1_before.y),
                "{edition:?} dragging g1 must change its position"
            );

            // Resizing g0 changes dimensions cleanly.
            let resized = eng.resize_group(g0, 300, 210).unwrap();
            assert!(resized.w >= 120 && resized.h >= 80);

            // Minimize -> verify minimized -> Restore -> verify restored.
            assert!(eng.minimize_group(g1));
            assert!(eng.is_group_minimized(g1));
            eng.arrange_icons();
            assert!(eng.restore_group(g1));
            assert!(!eng.is_group_minimized(g1));

            // Cascade and Tile run cleanly across all open groups.
            eng.cascade_groups();
            eng.tile_groups();

            // Launch first item from g0 succeeds with non-empty command.
            let launched = eng.launch_first_item(g0).expect("launch first item");
            assert_eq!(launched.group_id, g0);
            assert!(!launched.command.is_empty());
        }
    }
}
