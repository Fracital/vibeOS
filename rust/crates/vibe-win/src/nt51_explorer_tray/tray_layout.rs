//! NT 5.1 Explorer taskbar, notification area, clock, and taskband layout.
//!
//! Reference files studied:
//! - `shell/explorer/tray.cpp` / `tray.h` (`CTray`, `_AlignStartButton`,
//!   `SBSM_NORMAL` / `SBSM_SPACTIVE` / `SBSM_EATING`, `ABE_*` edges)
//! - `shell/explorer/traynot.cpp` / `traynot.h` (`CTrayNotify::_SizeWindows`,
//!   `_CanShowBalloon`, `_ShowBalloonTip`, `_ShowInfoTip`, `TNUP_DEMOTED`)
//! - `shell/explorer/trayclok.cpp` (`CClockCtl::_RecalcCurTime`, `_CalcMinSize`)
//! - `shell/explorer/taskband.cpp` / `taskband.h` (`CTaskBand::_GetIdealWidth`,
//!   `_CheckSize`, `_SizeItems`, `GLOM_SIZE`)

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::nc_draw::{
    BF_ADJUST, BF_MIDDLE, BF_RECT, BDR_SUNKENOUTER, DFCS_CHECKED, DFCS_PUSHED, Rect, RgbaSurface,
    SysColors, SystemMetrics, draw_ascii_text, draw_edge, draw_push_button,
};

/// Taskbar screen edge (`ABE_LEFT`, `ABE_TOP`, `ABE_RIGHT`, `ABE_BOTTOM`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayEdge {
    Left = 0,
    Top = 1,
    Right = 2,
    Bottom = 3,
}

impl TrayEdge {
    #[inline]
    pub const fn is_horizontal(self) -> bool {
        matches!(self, Self::Top | Self::Bottom)
    }
}

/// Start button click state machine from `shell/explorer/tray.cpp:688-690`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum StartButtonState {
    #[default]
    Normal = 0,
    StartPaneActive = 1,
    EatingClick = 2,
}

// ---------------------------------------------------------------------------
// System Tray Clock (`shell/explorer/trayclok.cpp`)
// ---------------------------------------------------------------------------

/// Clock time input for deterministic formatting and layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayClockTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    /// 0 = Sunday .. 6 = Saturday.
    pub day_of_week: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl TrayClockTime {
    /// Milliseconds until the next minute boundary (`trayclok.cpp:178`).
    pub const fn ms_until_next_tick(self) -> u32 {
        let sec = if self.second >= 60 { 59 } else { self.second };
        1000 * (60 - sec as u32)
    }

    /// Format time without seconds (`TIME_NOSECONDS`, `trayclok.cpp:147`).
    pub fn format_time(self, use_24_hour: bool) -> String {
        if use_24_hour {
            format!("{:02}:{:02}", self.hour % 24, self.minute % 60)
        } else {
            let is_pm = self.hour >= 12;
            let h12 = match self.hour % 12 {
                0 => 12,
                h => h,
            };
            let suffix = if is_pm { "PM" } else { "AM" };
            format!("{}:{:02} {}", h12, self.minute % 60, suffix)
        }
    }

    /// Day name (`dddd`, `trayclok.cpp:155`).
    pub const fn day_name(self) -> &'static str {
        match self.day_of_week % 7 {
            0 => "Sunday",
            1 => "Monday",
            2 => "Tuesday",
            3 => "Wednesday",
            4 => "Thursday",
            5 => "Friday",
            _ => "Saturday",
        }
    }

    /// Short date string (`LOCALE_SSHORTDATE`, `trayclok.cpp:151`).
    pub fn format_short_date(self) -> String {
        format!("{}/{}/{}", self.month, self.day, self.year)
    }
}

/// Clock minimum size calculation matching `CClockCtl::_CalcMinSize` (`trayclok.cpp:532-614`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockLayout {
    pub width: i32,
    pub height: i32,
    pub show_day: bool,
    pub show_date: bool,
}

impl ClockLayout {
    pub fn calc_min_size(
        cx_max: i32,
        cy_max: i32,
        use_24_hour: bool,
        metrics: &SystemMetrics,
    ) -> Self {
        let char_w = 6;
        let line_h = 11;
        // Max time width: "12:59 PM" (8 chars) or "23:59" (5 chars) + 2 slop digits.
        let time_chars = if use_24_hour { 7 } else { 10 };
        let time_w = time_chars * char_w;
        let day_w = 11 * char_w; // "Wednesday" + 2 slop
        let date_w = 12 * char_w; // "12/31/2001" + 2 slop

        let cy_space = line_h / 2;
        let mut cx = time_w;
        let mut cy = line_h;
        let mut show_day = false;
        let mut show_date = false;

        if cy + line_h + cy_space < cy_max && day_w < cx_max {
            cy += line_h + cy_space;
            cx = cx.max(day_w);
            show_day = true;

            if cy + line_h + cy_space < cy_max && date_w < cx_max {
                cy += line_h + cy_space;
                cx = cx.max(date_w);
                show_date = true;
            }
        }

        let min_h = metrics.cy_size + metrics.cy_edge;
        let final_h = (cy + 4 * metrics.cy_border).max(min_h);
        Self {
            width: cx,
            height: final_h,
            show_day,
            show_date,
        }
    }
}

// ---------------------------------------------------------------------------
// Notification Area & Balloon Suppression (`shell/explorer/traynot.cpp`)
// ---------------------------------------------------------------------------

pub const NIIF_NOSOUND: u32 = 0x0000_0010;
pub const BALLOON_SOUND_THROTTLE_MS: u32 = 5000;

/// User preference for a tray notification icon (`TNUP_*` in `traynot.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NotifyIconPref {
    #[default]
    HideWhenInactive = 0,
    Demoted = 1,
    Promoted = 2,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyIcon {
    pub hwnd: u64,
    pub uid: u32,
    pub tooltip: String,
    pub hidden: bool,
    pub pref: NotifyIconPref,
    pub icon_color: u32,
}

/// Balloon notification request (`NIF_INFO`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BalloonRequest {
    pub hwnd: u64,
    pub uid: u32,
    pub title: String,
    pub body: String,
    pub info_flags: u32,
    pub timeout_ms: u32,
}

/// Suppression state checked by `CTrayNotify::_CanShowBalloon()` (`traynot.cpp:599-606`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BalloonSuppressionState {
    pub enable_balloon_tips: bool,
    pub no_tray_items_policy: bool,
    pub start_menu_allows_balloon: bool,
    pub waiting_between_balloons: bool,
    pub workstation_locked: bool,
    pub rude_app_launched: bool,
    pub directx_fullscreen: bool,
    pub wait_after_rude_app_hide: bool,
    pub screen_saver_running: bool,
    pub last_sound_tick_ms: u32,
}

impl Default for BalloonSuppressionState {
    fn default() -> Self {
        Self {
            enable_balloon_tips: true,
            no_tray_items_policy: false,
            start_menu_allows_balloon: true,
            waiting_between_balloons: false,
            workstation_locked: false,
            rude_app_launched: false,
            directx_fullscreen: false,
            wait_after_rude_app_hide: false,
            screen_saver_running: false,
            last_sound_tick_ms: 0,
        }
    }
}

/// Outcome of evaluating a balloon notification request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BalloonDecision {
    Show { play_sound: bool },
    SuppressedPolicy,
    SuppressedEnvironment,
    SuppressedIconHiddenOrDemoted,
}

impl BalloonSuppressionState {
    /// Exact predicate from `CTrayNotify::_CanShowBalloon` (`traynot.cpp:599-606`).
    pub const fn can_show_balloon(&self) -> bool {
        self.start_menu_allows_balloon
            && !self.waiting_between_balloons
            && !self.workstation_locked
            && !self.rude_app_launched
            && !self.directx_fullscreen
            && !self.wait_after_rude_app_hide
            && !self.screen_saver_running
    }

    /// Evaluate whether a balloon for `icon` should display and play sound.
    pub fn evaluate(
        &mut self,
        request: &BalloonRequest,
        icon: Option<&NotifyIcon>,
        now_ms: u32,
    ) -> BalloonDecision {
        if self.no_tray_items_policy || !self.enable_balloon_tips {
            return BalloonDecision::SuppressedPolicy;
        }
        if !self.can_show_balloon() {
            return BalloonDecision::SuppressedEnvironment;
        }
        match icon {
            Some(ic) if !ic.hidden && ic.pref != NotifyIconPref::Demoted => {}
            _ => return BalloonDecision::SuppressedIconHiddenOrDemoted,
        }

        let play_sound = if (request.info_flags & NIIF_NOSOUND) != 0 {
            false
        } else if now_ms.wrapping_sub(self.last_sound_tick_ms) >= BALLOON_SOUND_THROTTLE_MS {
            self.last_sound_tick_ms = now_ms;
            true
        } else {
            false
        };
        BalloonDecision::Show { play_sound }
    }
}

// ---------------------------------------------------------------------------
// TaskBand button layout & window grouping (`shell/explorer/taskband.cpp`)
// ---------------------------------------------------------------------------

/// Minimum group size to glom (`taskband.cpp:40`).
pub const GLOM_SIZE: usize = 2;

/// Classic toolbar button spacing in pixels.
pub const TASKBAND_BUTTON_SPACING: i32 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskBandItem {
    pub hwnd: u64,
    pub group_key: String,
    pub title: String,
    pub active: bool,
    pub flashing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskBandButtonLayout {
    pub rect: Rect,
    pub label: String,
    pub active: bool,
    pub flashing: bool,
    pub grouped_count: usize,
    pub hwnds: Vec<u64>,
}

/// TaskBand layout calculator matching `CTaskBand::_GetIdealWidth` and `_CheckSize`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskBandLayout {
    pub buttons: Vec<TaskBandButtonLayout>,
    pub ideal_width: i32,
    pub min_width: i32,
    pub max_width: i32,
    pub glommed: bool,
}

impl TaskBandLayout {
    /// Compute taskbar button rects and grouping for `items` inside `bounds`.
    pub fn compute(
        bounds: Rect,
        items: &[TaskBandItem],
        horizontal: bool,
        glom_enabled: bool,
        group_size_threshold: usize,
        metrics: &SystemMetrics,
    ) -> Self {
        if bounds.is_empty() || items.is_empty() {
            return Self {
                buttons: Vec::new(),
                ideal_width: metrics.cx_minimized,
                min_width: metrics.cy_size + 2 * metrics.cx_edge,
                max_width: metrics.cx_minimized,
                glommed: false,
            };
        }

        let spacing = TASKBAND_BUTTON_SPACING;
        let row_h = (metrics.cy_size + 2 * metrics.cy_edge).max(20);
        let rows = ((bounds.height() + spacing) / (row_h + spacing)).max(1);

        let base_min = metrics.cy_size + 2 * metrics.cx_edge;
        let min_w = if horizontal {
            (base_min * 18) / 10
        } else {
            base_min
        };
        let text_space = if glom_enabled && horizontal && group_size_threshold < GLOM_SIZE {
            // `tm.tmAveCharWidth * 8` (`taskband.cpp:1542`)
            6 * 8
        } else {
            0
        };
        let glom_trigger_min = min_w + text_space;
        let max_w = if horizontal {
            metrics.cx_minimized
        } else {
            bounds.width()
        };

        // Check if we should group items by `group_key`.
        let raw_cols = ((items.len() as i32) + rows - 1) / rows;
        let raw_ideal = Self::calc_ideal_width(bounds.width(), raw_cols, spacing, max_w);
        let needs_glom_by_space = glom_enabled && horizontal && raw_ideal <= glom_trigger_min;
        let needs_glom_by_size = glom_enabled && group_size_threshold >= GLOM_SIZE;

        let mut logical_entries: Vec<(String, bool, bool, Vec<u64>)> = Vec::new();
        let mut glommed = false;

        if needs_glom_by_space || needs_glom_by_size {
            let threshold = if needs_glom_by_space {
                GLOM_SIZE
            } else {
                group_size_threshold
            };
            // Count occurrences of each group key.
            let mut key_counts: Vec<(&str, usize)> = Vec::new();
            for item in items {
                if let Some(entry) = key_counts.iter_mut().find(|(k, _)| *k == item.group_key) {
                    entry.1 += 1;
                } else {
                    key_counts.push((&item.group_key, 1));
                }
            }
            let mut emitted_groups: Vec<&str> = Vec::new();
            for item in items {
                let count = key_counts
                    .iter()
                    .find(|(k, _)| *k == item.group_key)
                    .map(|(_, c)| *c)
                    .unwrap_or(1);
                if count >= threshold {
                    if !emitted_groups.contains(&item.group_key.as_str()) {
                        emitted_groups.push(&item.group_key);
                        let mut hwnds = Vec::new();
                        let mut any_active = false;
                        let mut any_flashing = false;
                        for other in items.iter().filter(|o| o.group_key == item.group_key) {
                            hwnds.push(other.hwnd);
                            any_active |= other.active;
                            any_flashing |= other.flashing;
                        }
                        let label = format!("{} {}", count, item.group_key);
                        logical_entries.push((label, any_active, any_flashing, hwnds));
                        glommed = true;
                    }
                } else {
                    logical_entries.push((
                        item.title.clone(),
                        item.active,
                        item.flashing,
                        alloc::vec![item.hwnd],
                    ));
                }
            }
        } else {
            for item in items {
                logical_entries.push((
                    item.title.clone(),
                    item.active,
                    item.flashing,
                    alloc::vec![item.hwnd],
                ));
            }
        }

        let count = logical_entries.len().max(1) as i32;
        let cols = if horizontal {
            ((count + rows - 1) / rows).max(1)
        } else {
            1
        };

        let mut ideal_w = Self::calc_ideal_width(bounds.width(), cols, spacing, max_w);
        if ideal_w < min_w {
            ideal_w = min_w;
        }

        // Exact remainder distribution from `taskband.cpp:1466-1470`.
        let mut remainder = if horizontal && ideal_w != max_w && rows == 1 && ideal_w >= min_w {
            (bounds.width() - cols * (ideal_w + spacing)).max(0)
        } else {
            0
        };

        let mut buttons = Vec::with_capacity(logical_entries.len());
        let mut x = bounds.left;
        let mut y = bounds.top;
        let mut col_idx = 0;

        for (label, active, flashing, hwnds) in logical_entries {
            let extra = if remainder > 0 {
                remainder -= 1;
                1
            } else {
                0
            };
            let w = if horizontal {
                ideal_w + extra
            } else {
                bounds.width()
            };
            let h = if horizontal {
                if rows == 1 {
                    bounds.height()
                } else {
                    row_h
                }
            } else {
                row_h
            };

            let grouped_count = hwnds.len();
            buttons.push(TaskBandButtonLayout {
                rect: Rect::from_xywh(x, y, w, h),
                label,
                active,
                flashing,
                grouped_count,
                hwnds,
            });

            if horizontal {
                x += w + spacing;
                col_idx += 1;
                if col_idx >= cols {
                    col_idx = 0;
                    x = bounds.left;
                    y += row_h + spacing;
                }
            } else {
                y += row_h + spacing;
            }
        }

        Self {
            buttons,
            ideal_width: ideal_w,
            min_width: min_w,
            max_width: max_w,
            glommed,
        }
    }

    fn calc_ideal_width(win_width: i32, cols: i32, spacing: i32, max_w: i32) -> i32 {
        let mut ideal = win_width / cols.max(1);
        if cols > 1 {
            ideal -= spacing;
        }
        ideal.min(max_w)
    }
}

// ---------------------------------------------------------------------------
// CTray overall state & layout (`shell/explorer/tray.cpp`)
// ---------------------------------------------------------------------------

/// Computed geometry of all taskbar regions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayGeometry {
    pub taskbar_rect: Rect,
    pub work_area: Rect,
    pub start_button_rect: Rect,
    pub taskband_rect: Rect,
    pub notify_rect: Rect,
    pub chevron_rect: Rect,
    pub icon_rects: Vec<Rect>,
    pub clock_rect: Rect,
    pub taskband: TaskBandLayout,
}

/// Complete NT 5.1 `CTray` state machine and layout model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayState {
    pub screen_rect: Rect,
    pub edge: TrayEdge,
    pub auto_hide: bool,
    pub auto_hide_visible: bool,
    pub always_on_top: bool,
    pub locked: bool,
    pub show_clock: bool,
    pub use_24_hour_clock: bool,
    pub themed: bool,
    pub row_count: i32,
    pub start_button_state: StartButtonState,
    pub glom_enabled: bool,
    pub group_size_threshold: usize,
    pub tasks: Vec<TaskBandItem>,
    pub notify_icons: Vec<NotifyIcon>,
    pub balloon_suppression: BalloonSuppressionState,
    pub clock_time: TrayClockTime,
}

impl TrayState {
    pub fn new(screen_width: i32, screen_height: i32) -> Self {
        Self {
            screen_rect: Rect::from_xywh(0, 0, screen_width, screen_height),
            edge: TrayEdge::Bottom,
            auto_hide: false,
            auto_hide_visible: true,
            always_on_top: true,
            locked: true,
            show_clock: true,
            use_24_hour_clock: false,
            themed: false,
            row_count: 1,
            start_button_state: StartButtonState::Normal,
            glom_enabled: true,
            group_size_threshold: 0,
            tasks: Vec::new(),
            notify_icons: Vec::new(),
            balloon_suppression: BalloonSuppressionState::default(),
            clock_time: TrayClockTime {
                year: 2001,
                month: 10,
                day: 25,
                day_of_week: 4,
                hour: 12,
                minute: 0,
                second: 0,
            },
        }
    }

    /// Start button click state machine (`tray.cpp:663-715`).
    /// Returns `true` if the click should open the Start Menu, `false` if it dismissed/ate it.
    pub fn on_start_button_click(&mut self) -> bool {
        match self.start_button_state {
            StartButtonState::Normal => {
                self.start_button_state = StartButtonState::StartPaneActive;
                self.balloon_suppression.start_menu_allows_balloon = false;
                true
            }
            StartButtonState::StartPaneActive => {
                self.start_button_state = StartButtonState::EatingClick;
                self.balloon_suppression.start_menu_allows_balloon = true;
                false
            }
            StartButtonState::EatingClick => {
                self.start_button_state = StartButtonState::Normal;
                false
            }
        }
    }

    /// Dismiss Start Menu and reset Start button state (`tray.cpp:703-712`).
    pub fn on_start_menu_dismissed(&mut self) {
        if self.start_button_state != StartButtonState::EatingClick {
            self.start_button_state = StartButtonState::Normal;
        }
        self.balloon_suppression.start_menu_allows_balloon = true;
    }

    /// Compute exact taskbar, Start button, TaskBand, TrayNotify, and Clock rects.
    pub fn compute_layout(&self, metrics: &SystemMetrics) -> TrayGeometry {
        let rows = self.row_count.max(1);
        let row_h = if self.themed {
            30
        } else {
            metrics.cy_size + 2 * metrics.cy_edge + 6
        };
        let full_bar_h = row_h * rows;
        let vertical_bar_w = 84.max(metrics.cx_size * 4);
        let hidden_sliver = 2;

        let visible = !self.auto_hide || self.auto_hide_visible;
        let taskbar_rect = match self.edge {
            TrayEdge::Bottom => {
                let h = if visible { full_bar_h } else { hidden_sliver };
                Rect::new(
                    self.screen_rect.left,
                    self.screen_rect.bottom - h,
                    self.screen_rect.right,
                    self.screen_rect.bottom,
                )
            }
            TrayEdge::Top => {
                let h = if visible { full_bar_h } else { hidden_sliver };
                Rect::new(
                    self.screen_rect.left,
                    self.screen_rect.top,
                    self.screen_rect.right,
                    self.screen_rect.top + h,
                )
            }
            TrayEdge::Left => {
                let w = if visible {
                    vertical_bar_w
                } else {
                    hidden_sliver
                };
                Rect::new(
                    self.screen_rect.left,
                    self.screen_rect.top,
                    self.screen_rect.left + w,
                    self.screen_rect.bottom,
                )
            }
            TrayEdge::Right => {
                let w = if visible {
                    vertical_bar_w
                } else {
                    hidden_sliver
                };
                Rect::new(
                    self.screen_rect.right - w,
                    self.screen_rect.top,
                    self.screen_rect.right,
                    self.screen_rect.bottom,
                )
            }
        };

        // Work area excludes taskbar only when always_on_top and not auto_hide.
        let mut work_area = self.screen_rect;
        if self.always_on_top && !self.auto_hide {
            match self.edge {
                TrayEdge::Bottom => work_area.bottom = taskbar_rect.top,
                TrayEdge::Top => work_area.top = taskbar_rect.bottom,
                TrayEdge::Left => work_area.left = taskbar_rect.right,
                TrayEdge::Right => work_area.right = taskbar_rect.left,
            }
        }

        let pad = 2;
        let inner = Rect::new(
            taskbar_rect.left + pad,
            taskbar_rect.top + pad + metrics.cy_border,
            taskbar_rect.right - pad,
            taskbar_rect.bottom - pad,
        );

        let start_w = if self.themed { 98 } else { 54 };
        let start_h = (metrics.cy_size + 2 * metrics.cy_edge).min(inner.height().max(1));

        let visible_icons: Vec<&NotifyIcon> = self
            .notify_icons
            .iter()
            .filter(|ic| !ic.hidden && ic.pref != NotifyIconPref::Demoted)
            .collect();
        let has_demoted = self
            .notify_icons
            .iter()
            .any(|ic| !ic.hidden && ic.pref == NotifyIconPref::Demoted);
        let chevron_w = if has_demoted && !self.balloon_suppression.no_tray_items_policy {
            16
        } else {
            0
        };

        let icon_cell = 18;
        let clock_layout = if self.show_clock {
            ClockLayout::calc_min_size(inner.width(), inner.height(), self.use_24_hour_clock, metrics)
        } else {
            ClockLayout {
                width: 0,
                height: 0,
                show_day: false,
                show_date: false,
            }
        };

        if self.edge.is_horizontal() {
            let start_button_rect = Rect::from_xywh(
                inner.left,
                inner.top,
                start_w.min(inner.width().max(0)),
                start_h,
            );

            let icons_w = (visible_icons.len() as i32) * icon_cell;
            let notify_w =
                metrics.cx_border * 2 + 4 + chevron_w + icons_w + clock_layout.width;
            let notify_rect = Rect::new(
                (inner.right - notify_w).max(start_button_rect.right + 4),
                inner.top,
                inner.right,
                inner.bottom,
            );

            let mut cursor_x = notify_rect.left + metrics.cx_border + 2;
            let chevron_rect = if chevron_w > 0 {
                let r = Rect::from_xywh(cursor_x, notify_rect.top + 1, chevron_w, notify_rect.height() - 2);
                cursor_x += chevron_w;
                r
            } else {
                Rect::default()
            };

            let mut icon_rects = Vec::with_capacity(visible_icons.len());
            let icon_y = notify_rect.top + ((notify_rect.height() - 16) / 2).max(0);
            for _ in &visible_icons {
                icon_rects.push(Rect::from_xywh(cursor_x, icon_y, 16, 16));
                cursor_x += icon_cell;
            }

            let clock_rect = if self.show_clock {
                Rect::new(
                    cursor_x,
                    notify_rect.top + 1,
                    notify_rect.right - metrics.cx_border - 2,
                    notify_rect.bottom - 1,
                )
            } else {
                Rect::default()
            };

            let taskband_rect = Rect::new(
                start_button_rect.right + 4,
                inner.top,
                (notify_rect.left - 4).max(start_button_rect.right + 4),
                inner.bottom,
            );

            let taskband = TaskBandLayout::compute(
                taskband_rect,
                &self.tasks,
                true,
                self.glom_enabled,
                self.group_size_threshold,
                metrics,
            );

            TrayGeometry {
                taskbar_rect,
                work_area,
                start_button_rect,
                taskband_rect,
                notify_rect,
                chevron_rect,
                icon_rects,
                clock_rect,
                taskband,
            }
        } else {
            // Vertical taskbar (`traynot.cpp:2021-2050`): Start at top, TaskBand middle, Notify+Clock bottom.
            let start_button_rect = Rect::from_xywh(inner.left, inner.top, inner.width(), start_h);
            let icons_per_row = (inner.width() / icon_cell).max(1);
            let icon_rows = ((visible_icons.len() as i32) + icons_per_row - 1) / icons_per_row;
            let chevron_h = if chevron_w > 0 { 16 } else { 0 };
            let notify_h = metrics.cy_border * 2
                + 4
                + chevron_h
                + icon_rows * icon_cell
                + clock_layout.height;
            let notify_rect = Rect::new(
                inner.left,
                (inner.bottom - notify_h).max(start_button_rect.bottom + 4),
                inner.right,
                inner.bottom,
            );

            let mut cursor_y = notify_rect.top + metrics.cy_border + 2;
            let chevron_rect = if chevron_h > 0 {
                let r = Rect::from_xywh(notify_rect.left + 2, cursor_y, notify_rect.width() - 4, chevron_h);
                cursor_y += chevron_h;
                r
            } else {
                Rect::default()
            };

            let mut icon_rects = Vec::with_capacity(visible_icons.len());
            for (idx, _) in visible_icons.iter().enumerate() {
                let r_i = (idx as i32) / icons_per_row;
                let c_i = (idx as i32) % icons_per_row;
                icon_rects.push(Rect::from_xywh(
                    notify_rect.left + 2 + c_i * icon_cell,
                    cursor_y + r_i * icon_cell,
                    16,
                    16,
                ));
            }
            cursor_y += icon_rows * icon_cell;

            let clock_rect = if self.show_clock {
                Rect::new(
                    notify_rect.left + 2,
                    cursor_y,
                    notify_rect.right - 2,
                    notify_rect.bottom - 2,
                )
            } else {
                Rect::default()
            };

            let taskband_rect = Rect::new(
                inner.left,
                start_button_rect.bottom + 4,
                inner.right,
                (notify_rect.top - 4).max(start_button_rect.bottom + 4),
            );

            let taskband = TaskBandLayout::compute(
                taskband_rect,
                &self.tasks,
                false,
                self.glom_enabled,
                self.group_size_threshold,
                metrics,
            );

            TrayGeometry {
                taskbar_rect,
                work_area,
                start_button_rect,
                taskband_rect,
                notify_rect,
                chevron_rect,
                icon_rects,
                clock_rect,
                taskband,
            }
        }
    }

    /// Render the classic NT 5.1 taskbar onto `surface`.
    pub fn render_classic(
        &self,
        surface: &mut RgbaSurface,
        colors: &SysColors,
        metrics: &SystemMetrics,
    ) -> TrayGeometry {
        let geom = self.compute_layout(metrics);
        surface.fill_rect(geom.taskbar_rect, colors.btn_face);

        // Top highlight bevel line for bottom-docked taskbar.
        if self.edge == TrayEdge::Bottom {
            surface.fill_rect(
                Rect::from_xywh(
                    geom.taskbar_rect.left,
                    geom.taskbar_rect.top,
                    geom.taskbar_rect.width(),
                    metrics.cy_border,
                ),
                colors.btn_hilight,
            );
        }

        // Start button.
        let mut start_rc = geom.start_button_rect;
        let start_state = if self.start_button_state == StartButtonState::StartPaneActive {
            DFCS_PUSHED
        } else {
            0
        };
        draw_push_button(surface, &mut start_rc, start_state, BF_ADJUST, colors, metrics);
        let text_y = start_rc.top + ((start_rc.height() - 7) / 2).max(0);
        draw_ascii_text(surface, start_rc, start_rc.left + 16, text_y, "START", colors.btn_text);

        // TaskBand buttons.
        for btn in &geom.taskband.buttons {
            let mut brc = btn.rect;
            let state = if btn.active { DFCS_CHECKED } else { 0 };
            draw_push_button(surface, &mut brc, state, BF_ADJUST, colors, metrics);
            let ty = brc.top + ((brc.height() - 7) / 2).max(0);
            draw_ascii_text(surface, brc, brc.left + 4, ty, &btn.label, colors.btn_text);
        }

        // Sunken TrayNotify well (`BDR_SUNKENOUTER`).
        let mut notify_rc = geom.notify_rect;
        draw_edge(
            surface,
            &mut notify_rc,
            BDR_SUNKENOUTER,
            BF_RECT | BF_MIDDLE,
            colors,
            metrics,
        );

        let visible_icons: Vec<&NotifyIcon> = self
            .notify_icons
            .iter()
            .filter(|ic| !ic.hidden && ic.pref != NotifyIconPref::Demoted)
            .collect();
        for (icon, rect) in visible_icons.iter().zip(geom.icon_rects.iter()) {
            surface.fill_rect(*rect, icon.icon_color);
        }

        if self.show_clock && !geom.clock_rect.is_empty() {
            let time_str = self.clock_time.format_time(self.use_24_hour_clock);
            let ty = geom.clock_rect.top + ((geom.clock_rect.height() - 7) / 2).max(0);
            draw_ascii_text(
                surface,
                geom.clock_rect,
                geom.clock_rect.left + 4,
                ty,
                &time_str,
                colors.btn_text,
            );
        }

        geom
    }
}
