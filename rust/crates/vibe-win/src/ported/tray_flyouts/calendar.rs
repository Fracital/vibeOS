#![forbid(unsafe_code)]

//! Authentic per-edition Windows Clock & Calendar tray flyouts.
//!
//! Renders and handles interaction for all four Windows taskbar clock flyout eras:
//! - `Classic2kXp`: Windows 2000 / XP 3D beveled Date & Time popup with calendar and analog clock.
//! - `Win7Aero`: Windows 7 Aero Glass flyout with 7-column calendar on the left, live analog
//!   clock with hour/minute/second hands on the right, and bottom settings link.
//! - `Win10Fluent`: Windows 10 tall Acrylic panel with large live digital clock, accented date
//!   subtitle, 7-column calendar with solid accent today tile and selected border, and agenda bar.
//! - `Win11Mica`: Windows 11 WinUI 3 8px SDF rounded Mica floating card with collapsible header,
//!   7-column calendar with circular blue today pill, crisp chevrons, and Focus timer bar.
//!
//! PORT-REF: explorer.exe:trayclock.cpp:CClockFlyout
//! PORT-REF: timedate.cpl:clock.c:DrawAnalogClock
//! PORT-REF: ShellExperienceHost.exe:ClockFlyoutView
//! PORT-REF: Windows.UI.Shell.dll:CalendarAndClockFlyout

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use core::f32::consts::PI;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32,
    CornerRadii, ElevationPreset, Rect, Rgba,
};
use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};

/// Windows visual era for system tray flyouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TrayFlyoutEra {
    /// Windows 2000 / Windows XP classic 3D beveled popup.
    Classic2kXp,
    /// Windows 7 Aero Glass flyout with side-by-side calendar and analog clock.
    Win7Aero,
    /// Windows 10 Fluent Acrylic tall flyout with large digital clock and agenda.
    Win10Fluent,
    /// Windows 11 WinUI 3 floating Mica card with 8px rounded corners and Focus timer.
    Win11Mica,
}

impl TrayFlyoutEra {
    /// Returns the authentic default `(width, height)` in logical pixels for this era.
    pub const fn default_size(self) -> (u32, u32) {
        match self {
            Self::Classic2kXp => (336, 248),
            Self::Win7Aero => (356, 244),
            Self::Win10Fluent => (360, 480),
            Self::Win11Mica => (336, 424),
        }
    }
}

/// Returns the authentic Windows font smoothing pipeline for `era`.
pub const fn era_font_smoothing_mode(era: TrayFlyoutEra) -> WindowsFontSmoothingMode {
    match era {
        TrayFlyoutEra::Classic2kXp => WindowsFontSmoothingMode::Aliased1Bit,
        TrayFlyoutEra::Win7Aero => WindowsFontSmoothingMode::ClearTypeGdiRgb,
        TrayFlyoutEra::Win10Fluent | TrayFlyoutEra::Win11Mica => {
            WindowsFontSmoothingMode::DirectWriteClearType
        }
    }
}

/// Active calendar grid zoom level for month and year navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum CalendarViewMode {
    /// Standard 6x7 day-of-month calendar grid.
    #[default]
    Month,
    /// 4x3 twelve-month year picker grid for fast month and year jumps.
    Year,
}

/// Scheduled agenda entry displayed in the calendar flyout agenda pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgendaItem {
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub time_label: String,
    pub title: String,
    /// 24-bit RGB hex color for the left agenda accent strip (e.g. `0x0078D7`).
    pub accent_hex: u32,
}

impl AgendaItem {
    /// Creates a new agenda entry for `(year, month, day)`.
    pub fn new(
        year: i32,
        month: u8,
        day: u8,
        time_label: impl Into<String>,
        title: impl Into<String>,
        accent_hex: u32,
    ) -> Self {
        Self {
            year,
            month: month.clamp(1, 12),
            day: day.clamp(1, days_in_month(year, month.clamp(1, 12))),
            time_label: time_label.into(),
            title: title.into(),
            accent_hex,
        }
    }
}

/// Complete interactive state for the Clock & Calendar tray flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarFlyoutState {
    pub era: TrayFlyoutEra,
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub selected_day: u8,
    pub view_month: u8,
    pub view_year: i32,
    pub focus_minutes: u16,
    pub focus_active: bool,
    pub calendar_collapsed: bool,
    pub agenda_expanded: bool,
    pub dark_mode: bool,
    pub view_mode: CalendarViewMode,
    pub agenda_items: Vec<AgendaItem>,
}

impl Default for CalendarFlyoutState {
    fn default() -> Self {
        Self::new(TrayFlyoutEra::Win11Mica, 2026, 12, 14, 13, 47, 2)
    }
}

impl CalendarFlyoutState {
    /// Creates a new flyout state initialized to the given date and time.
    pub fn new(
        era: TrayFlyoutEra,
        year: i32,
        month: u8,
        day: u8,
        hour: u8,
        minute: u8,
        second: u8,
    ) -> Self {
        let clamped_month = month.clamp(1, 12);
        let max_day = days_in_month(year, clamped_month);
        let clamped_day = day.clamp(1, max_day);
        Self {
            era,
            year,
            month: clamped_month,
            day: clamped_day,
            hour: hour % 24,
            minute: minute % 60,
            second: second % 60,
            selected_day: clamped_day,
            view_month: clamped_month,
            view_year: year,
            focus_minutes: 30,
            focus_active: false,
            calendar_collapsed: false,
            agenda_expanded: true,
            dark_mode: matches!(era, TrayFlyoutEra::Win10Fluent),
            view_mode: CalendarViewMode::Month,
            agenda_items: Vec::new(),
        }
    }

    /// Moves the viewed calendar one month backward and clamps `selected_day`.
    pub fn prev_month(&mut self) {
        if self.view_month <= 1 {
            self.view_month = 12;
            self.view_year -= 1;
        } else {
            self.view_month -= 1;
        }
        let max_d = days_in_month(self.view_year, self.view_month);
        if self.selected_day > max_d {
            self.selected_day = max_d;
        }
    }

    /// Moves the viewed calendar one month forward and clamps `selected_day`.
    pub fn next_month(&mut self) {
        if self.view_month >= 12 {
            self.view_month = 1;
            self.view_year += 1;
        } else {
            self.view_month += 1;
        }
        let max_d = days_in_month(self.view_year, self.view_month);
        if self.selected_day > max_d {
            self.selected_day = max_d;
        }
    }

    /// Moves the viewed calendar one year backward and clamps `selected_day`.
    pub fn prev_year(&mut self) {
        self.view_year -= 1;
        let max_d = days_in_month(self.view_year, self.view_month);
        if self.selected_day > max_d {
            self.selected_day = max_d;
        }
    }

    /// Moves the viewed calendar one year forward and clamps `selected_day`.
    pub fn next_year(&mut self) {
        self.view_year += 1;
        let max_d = days_in_month(self.view_year, self.view_month);
        if self.selected_day > max_d {
            self.selected_day = max_d;
        }
    }

    /// Toggles between the monthly day grid and the 12-month year picker.
    pub fn toggle_view_mode(&mut self) {
        self.view_mode = match self.view_mode {
            CalendarViewMode::Month => CalendarViewMode::Year,
            CalendarViewMode::Year => CalendarViewMode::Month,
        };
    }

    /// Selects a month (`1..=12`) in `view_year`, clamps `selected_day`, and returns
    /// to [`CalendarViewMode::Month`].
    pub fn select_month(&mut self, month: u8) {
        self.view_month = month.clamp(1, 12);
        let max_d = days_in_month(self.view_year, self.view_month);
        if self.selected_day > max_d {
            self.selected_day = max_d;
        }
        self.view_mode = CalendarViewMode::Month;
    }

    /// Appends a scheduled event to the flyout's agenda list.
    pub fn add_agenda_item(&mut self, item: AgendaItem) {
        self.agenda_items.push(item);
    }

    /// Returns all agenda entries matching the currently selected `(view_year, view_month, selected_day)`.
    pub fn agenda_items_for_selected_day(&self) -> Vec<&AgendaItem> {
        self.agenda_items
            .iter()
            .filter(|item| {
                item.year == self.view_year
                    && item.month == self.view_month
                    && item.day == self.selected_day
            })
            .collect()
    }

    /// Returns `true` if at least one agenda entry exists on `(year, month, day)`.
    pub fn has_agenda_on(&self, year: i32, month: u8, day: u8) -> bool {
        self.agenda_items
            .iter()
            .any(|item| item.year == year && item.month == month && item.day == day)
    }

    /// Selects a day in the currently viewed month (clamped to valid range).
    pub fn select_day(&mut self, day: u8) {
        let max_d = days_in_month(self.view_year, self.view_month);
        self.selected_day = day.clamp(1, max_d);
    }

    /// Resets the viewed month and selection back to today's date.
    pub fn jump_to_today(&mut self) {
        self.view_year = self.year;
        self.view_month = self.month;
        self.selected_day = self.day;
        self.view_mode = CalendarViewMode::Month;
    }

    /// Toggles the Windows 11 Focus session timer on or off.
    pub fn toggle_focus(&mut self) {
        self.focus_active = !self.focus_active;
    }

    /// Adjusts `focus_minutes` in 15-minute increments, clamped to `15..=240`.
    pub fn adjust_focus_minutes(&mut self, delta: i16) {
        let next = (self.focus_minutes as i32 + delta as i32).clamp(15, 240);
        self.focus_minutes = next as u16;
    }

    /// Toggles the Windows 11 collapsible calendar body.
    pub fn toggle_collapse(&mut self) {
        self.calendar_collapsed = !self.calendar_collapsed;
    }

    /// Toggles the Windows 10 agenda drawer.
    pub fn toggle_agenda(&mut self) {
        self.agenda_expanded = !self.agenda_expanded;
    }
}

/// Action produced by [`handle_click`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalendarClickAction {
    None,
    PrevMonth,
    NextMonth,
    SelectDay { year: i32, month: u8, day: u8 },
    ToggleFocus { active: bool },
    FocusDecrement,
    FocusIncrement,
    ToggleCollapse { collapsed: bool },
    ToggleAgenda { expanded: bool },
    OpenDateTimeSettings,
    JumpToToday,
    PrevYear,
    NextYear,
    ToggleViewMode { mode: CalendarViewMode },
    SelectMonth { year: i32, month: u8 },
}

/// A single cell in a 6x7 (42-cell) monthly calendar grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarCell {
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub is_current_month: bool,
    pub is_today: bool,
    pub is_selected: bool,
}

/// Returns `true` if `year` is a Gregorian leap year.
pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Returns the number of days in `(year, month)` for `month` in `1..=12`.
pub const fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Returns the Gregorian day of week for `(year, month, day)`:
/// `0 = Sunday`, `1 = Monday`, ..., `6 = Saturday`.
///
/// Uses Sakamoto's algorithm, valid for all proleptic Gregorian dates.
pub const fn day_of_week(year: i32, month: u8, day: u8) -> u8 {
    const TABLE: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let m = if month < 1 {
        1
    } else if month > 12 {
        12
    } else {
        month
    };
    let y = if m < 3 { year - 1 } else { year };
    let raw = y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400)
        + TABLE[(m - 1) as usize]
        + day as i32;
    raw.rem_euclid(7) as u8
}

/// Returns the English name of `month` (`1..=12`).
pub const fn month_name(month: u8) -> &'static str {
    match month {
        1 => "January",
        2 => "February",
        3 => "March",
        4 => "April",
        5 => "May",
        6 => "June",
        7 => "July",
        8 => "August",
        9 => "September",
        10 => "October",
        11 => "November",
        12 => "December",
        _ => "Unknown",
    }
}

/// Returns the 3-letter English abbreviation of `month` (`1..=12`).
pub const fn month_short_name(month: u8) -> &'static str {
    match month {
        1 => "Jan",
        2 => "Feb",
        3 => "Mar",
        4 => "Apr",
        5 => "May",
        6 => "Jun",
        7 => "Jul",
        8 => "Aug",
        9 => "Sep",
        10 => "Oct",
        11 => "Nov",
        12 => "Dec",
        _ => "???",
    }
}

/// Returns the English name of weekday `dow` (`0 = Sunday ..= 6 = Saturday`).
pub const fn weekday_name(dow: u8) -> &'static str {
    match dow % 7 {
        0 => "Sunday",
        1 => "Monday",
        2 => "Tuesday",
        3 => "Wednesday",
        4 => "Thursday",
        5 => "Friday",
        _ => "Saturday",
    }
}

/// Formats 24-hour `(hour, minute, second)` as 12-hour Windows clock string,
/// for example `"1:47:02 PM"` or `"12:00:00 AM"`.
pub fn format_time_12h(hour: u8, minute: u8, second: u8) -> String {
    let h24 = hour % 24;
    let (h12, meridiem) = match h24 {
        0 => (12, "AM"),
        1..=11 => (h24, "AM"),
        12 => (12, "PM"),
        _ => (h24 - 12, "PM"),
    };
    format!("{h12}:{:02}:{:02} {meridiem}", minute % 60, second % 60)
}

/// Formats a full Windows date subtitle, e.g. `"Monday, December 14, 2026"`.
pub fn format_full_date(year: i32, month: u8, day: u8) -> String {
    let dow = day_of_week(year, month, day);
    format!("{}, {} {}, {}", weekday_name(dow), month_name(month), day, year)
}

/// Formats a Windows 11 short header date, e.g. `"Monday, December 14"`.
pub fn format_short_date(year: i32, month: u8, day: u8) -> String {
    let dow = day_of_week(year, month, day);
    format!("{}, {} {}", weekday_name(dow), month_name(month), day)
}

/// Builds the 42-cell (6 rows x 7 columns, Sunday-first) calendar grid for `state`.
pub fn build_month_grid(state: &CalendarFlyoutState) -> [CalendarCell; 42] {
    let view_year = state.view_year;
    let view_month = state.view_month.clamp(1, 12);
    let first_dow = day_of_week(view_year, view_month, 1) as usize;
    let cur_days = days_in_month(view_year, view_month) as usize;

    let (prev_year, prev_month) = if view_month == 1 {
        (view_year - 1, 12u8)
    } else {
        (view_year, view_month - 1)
    };
    let prev_days = days_in_month(prev_year, prev_month) as usize;

    let (next_year, next_month) = if view_month == 12 {
        (view_year + 1, 1u8)
    } else {
        (view_year, view_month + 1)
    };

    let mut cells = [CalendarCell {
        year: view_year,
        month: view_month,
        day: 1,
        is_current_month: false,
        is_today: false,
        is_selected: false,
    }; 42];

    for (idx, cell) in cells.iter_mut().enumerate() {
        let (y, m, d, in_cur) = if idx < first_dow {
            let d = (prev_days - first_dow + idx + 1) as u8;
            (prev_year, prev_month, d, false)
        } else if idx < first_dow + cur_days {
            let d = (idx - first_dow + 1) as u8;
            (view_year, view_month, d, true)
        } else {
            let d = (idx - first_dow - cur_days + 1) as u8;
            (next_year, next_month, d, false)
        };

        let is_today = y == state.year && m == state.month && d == state.day;
        let is_selected = in_cur && d == state.selected_day;
        *cell = CalendarCell {
            year: y,
            month: m,
            day: d,
            is_current_month: in_cur,
            is_today,
            is_selected,
        };
    }

    cells
}

/// Shared layout geometry used by both rendering and click hit-testing.
#[derive(Debug, Clone, Copy)]
struct FlyoutLayout {
    card: Rect,
    header_bar: Rect,
    clock_header: Option<Rect>,
    nav_title_rect: Rect,
    prev_btn: Rect,
    next_btn: Rect,
    weekday_bar: Rect,
    grid_rect: Rect,
    year_grid_rect: Rect,
    analog_clock_rect: Option<Rect>,
    settings_link: Option<Rect>,
    agenda_btn: Option<Rect>,
    collapse_btn: Option<Rect>,
    focus_minus_btn: Option<Rect>,
    focus_plus_btn: Option<Rect>,
    focus_btn: Option<Rect>,
    footer_bar: Option<Rect>,
}

#[inline]
const fn rect_contains(r: Rect, x: i32, y: i32) -> bool {
    !r.is_empty() && x >= r.x && x < r.right() && y >= r.y && y < r.bottom()
}

fn compute_layout(state: &CalendarFlyoutState, width: u32, height: u32) -> FlyoutLayout {
    let w = width as i32;
    let h = height as i32;

    match state.era {
        TrayFlyoutEra::Classic2kXp => {
            let card = Rect::new(0, 0, w, h);
            let header_bar = Rect::new(3, 3, (w - 6).max(0), 20);
            let body_top = header_bar.bottom() + 6;
            let footer_h = 22;
            let body_h = (h - body_top - footer_h - 6).max(80);
            let cal_w = ((w - 18) * 58 / 100).max(140);
            let cal_x = 8;
            let nav_h = 20;
            let prev_btn = Rect::new(cal_x + 4, body_top + 2, 18, nav_h - 4);
            let next_btn = Rect::new(cal_x + cal_w - 22, body_top + 2, 18, nav_h - 4);
            let nav_title_rect = Rect::new(
                prev_btn.right() + 2,
                body_top + 2,
                (next_btn.x - prev_btn.right() - 4).max(0),
                nav_h - 4,
            );
            let weekday_bar = Rect::new(cal_x + 2, body_top + nav_h + 2, cal_w - 4, 16);
            let grid_top = weekday_bar.bottom() + 2;
            let grid_h = (body_h - nav_h - 22).max(60);
            let grid_rect = Rect::new(cal_x + 2, grid_top, cal_w - 4, grid_h);
            let year_grid_rect = Rect::new(
                grid_rect.x,
                weekday_bar.y,
                grid_rect.w,
                (grid_rect.bottom() - weekday_bar.y).max(60),
            );

            let clock_x = cal_x + cal_w + 8;
            let clock_w = (w - clock_x - 8).max(72);
            let analog_clock_rect = Some(Rect::new(clock_x, body_top, clock_w, body_h));
            let footer_bar = Some(Rect::new(4, h - footer_h - 2, (w - 8).max(0), footer_h));
            let settings_link = Some(Rect::new(8, h - footer_h, (w - 16).max(0), footer_h - 2));

            FlyoutLayout {
                card,
                header_bar,
                clock_header: None,
                nav_title_rect,
                prev_btn,
                next_btn,
                weekday_bar,
                grid_rect,
                year_grid_rect,
                analog_clock_rect,
                settings_link,
                agenda_btn: None,
                collapse_btn: None,
                focus_minus_btn: None,
                focus_plus_btn: None,
                focus_btn: None,
                footer_bar,
            }
        }
        TrayFlyoutEra::Win7Aero => {
            let pad = 8;
            let card = Rect::new(pad, pad, (w - pad * 2).max(0), (h - pad * 2).max(0));
            let inner = Rect::new(
                card.x + 6,
                card.y + 6,
                (card.w - 12).max(0),
                (card.h - 12).max(0),
            );
            let header_bar = Rect::new(inner.x + 8, inner.y + 4, (inner.w - 16).max(0), 22);
            let footer_h = 24;
            let body_top = header_bar.bottom() + 4;
            let body_h = (inner.bottom() - body_top - footer_h - 4).max(84);

            let cal_w = ((inner.w - 20) * 55 / 100).max(150);
            let cal_x = inner.x + 8;
            let nav_h = 20;
            let prev_btn = Rect::new(cal_x, body_top, 20, nav_h);
            let next_btn = Rect::new(cal_x + cal_w - 20, body_top, 20, nav_h);
            let nav_title_rect = Rect::new(
                prev_btn.right() + 2,
                body_top,
                (next_btn.x - prev_btn.right() - 4).max(0),
                nav_h,
            );
            let weekday_bar = Rect::new(cal_x, body_top + nav_h + 2, cal_w, 16);
            let grid_top = weekday_bar.bottom() + 3;
            let grid_h = (body_h - nav_h - 21).max(60);
            let grid_rect = Rect::new(cal_x, grid_top, cal_w, grid_h);
            let year_grid_rect = Rect::new(
                grid_rect.x,
                weekday_bar.y,
                grid_rect.w,
                (grid_rect.bottom() - weekday_bar.y).max(60),
            );

            let clock_x = cal_x + cal_w + 10;
            let clock_w = (inner.right() - clock_x - 8).max(80);
            let analog_clock_rect = Some(Rect::new(clock_x, body_top, clock_w, body_h));
            let settings_link = Some(Rect::new(
                inner.x + 8,
                inner.bottom() - footer_h,
                (inner.w - 16).max(0),
                footer_h,
            ));

            FlyoutLayout {
                card,
                header_bar,
                clock_header: Some(header_bar),
                nav_title_rect,
                prev_btn,
                next_btn,
                weekday_bar,
                grid_rect,
                year_grid_rect,
                analog_clock_rect,
                settings_link,
                agenda_btn: None,
                collapse_btn: None,
                focus_minus_btn: None,
                focus_plus_btn: None,
                focus_btn: None,
                footer_bar: settings_link,
            }
        }
        TrayFlyoutEra::Win10Fluent => {
            let pad = 4;
            let card = Rect::new(pad, pad, (w - pad * 2).max(0), (h - pad * 2).max(0));
            let header_bar = Rect::new(card.x + 20, card.y + 18, (card.w - 40).max(0), 74);
            let nav_y = header_bar.bottom() + 14;
            let nav_h = 26;
            let next_btn = Rect::new(card.right() - 44, nav_y, 26, nav_h);
            let prev_btn = Rect::new(next_btn.x - 32, nav_y, 26, nav_h);
            let nav_title_rect = Rect::new(
                card.x + 16,
                nav_y,
                (prev_btn.x - (card.x + 22)).max(0),
                nav_h,
            );
            let weekday_bar = Rect::new(card.x + 16, nav_y + nav_h + 6, (card.w - 32).max(0), 22);

            let footer_h = if state.agenda_expanded { 108 } else { 42 };
            let grid_top = weekday_bar.bottom() + 4;
            let grid_h = (card.bottom() - grid_top - footer_h - 8).max(120);
            let grid_rect = Rect::new(card.x + 16, grid_top, (card.w - 32).max(0), grid_h);
            let year_grid_rect = Rect::new(
                grid_rect.x,
                weekday_bar.y,
                grid_rect.w,
                (grid_rect.bottom() - weekday_bar.y).max(120),
            );

            let footer_y = card.bottom() - footer_h;
            let footer_bar = Some(Rect::new(card.x, footer_y, card.w, footer_h));
            let agenda_btn = Some(Rect::new(card.x + 16, footer_y + 8, (card.w - 32).max(0), 26));

            FlyoutLayout {
                card,
                header_bar,
                clock_header: Some(header_bar),
                nav_title_rect,
                prev_btn,
                next_btn,
                weekday_bar,
                grid_rect,
                year_grid_rect,
                analog_clock_rect: None,
                settings_link: None,
                agenda_btn,
                collapse_btn: None,
                focus_minus_btn: None,
                focus_plus_btn: None,
                focus_btn: None,
                footer_bar,
            }
        }
        TrayFlyoutEra::Win11Mica => {
            let pad = 8;
            let card_h = if state.calendar_collapsed {
                104.min(h - pad * 2).max(88)
            } else {
                (h - pad * 2).max(0)
            };
            let card_y = (h - pad - card_h).max(pad);
            let card = Rect::new(pad, card_y, (w - pad * 2).max(0), card_h);
            let header_bar = Rect::new(card.x, card.y, card.w, 48);
            let collapse_btn = Some(Rect::new(card.right() - 40, card.y + 10, 28, 28));

            let footer_h = 52;
            let footer_y = card.bottom() - footer_h;
            let footer_bar = Some(Rect::new(card.x, footer_y, card.w, footer_h));

            let focus_minus_btn = Some(Rect::new(card.x + 16, footer_y + 12, 28, 28));
            let focus_plus_btn = Some(Rect::new(card.x + 118, footer_y + 12, 28, 28));
            let focus_btn_w = 96;
            let focus_btn = Some(Rect::new(
                card.right() - focus_btn_w - 16,
                footer_y + 10,
                focus_btn_w,
                32,
            ));

            let (nav_title_rect, prev_btn, next_btn, weekday_bar, grid_rect, year_grid_rect) =
                if state.calendar_collapsed {
                    (
                        Rect::new(0, 0, 0, 0),
                        Rect::new(0, 0, 0, 0),
                        Rect::new(0, 0, 0, 0),
                        Rect::new(0, 0, 0, 0),
                        Rect::new(0, 0, 0, 0),
                        Rect::new(0, 0, 0, 0),
                    )
                } else {
                    let nav_y = header_bar.bottom() + 10;
                    let nav_h = 28;
                    let next = Rect::new(card.right() - 44, nav_y, 28, nav_h);
                    let prev = Rect::new(next.x - 32, nav_y, 28, nav_h);
                    let nav_title = Rect::new(
                        card.x + 14,
                        nav_y,
                        (prev.x - (card.x + 20)).max(0),
                        nav_h,
                    );
                    let wd = Rect::new(card.x + 14, nav_y + nav_h + 6, (card.w - 28).max(0), 22);
                    let g_top = wd.bottom() + 4;
                    let g_h = (footer_y - g_top - 8).max(120);
                    let grid = Rect::new(card.x + 14, g_top, (card.w - 28).max(0), g_h);
                    let ygrid = Rect::new(
                        grid.x,
                        wd.y,
                        grid.w,
                        (grid.bottom() - wd.y).max(120),
                    );
                    (nav_title, prev, next, wd, grid, ygrid)
                };

            FlyoutLayout {
                card,
                header_bar,
                clock_header: Some(Rect::new(
                    header_bar.x + 16,
                    header_bar.y + 8,
                    (header_bar.w - 64).max(0),
                    32,
                )),
                nav_title_rect,
                prev_btn,
                next_btn,
                weekday_bar,
                grid_rect,
                year_grid_rect,
                analog_clock_rect: None,
                settings_link: None,
                agenda_btn: None,
                collapse_btn,
                focus_minus_btn,
                focus_plus_btn,
                focus_btn,
                footer_bar,
            }
        }
    }
}

/// Handles a mouse click at `(x, y)` inside a flyout rendered at `(width, height)`.
///
/// Updates `state` in place (month navigation, day selection, focus timer toggle,
/// collapse/agenda toggles) and returns the triggered [`CalendarClickAction`].
pub fn handle_click(
    state: &mut CalendarFlyoutState,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> CalendarClickAction {
    if width == 0 || height == 0 {
        return CalendarClickAction::None;
    }

    let layout = compute_layout(state, width, height);

    if let Some(btn) = layout.collapse_btn {
        if rect_contains(btn, x, y) {
            state.toggle_collapse();
            return CalendarClickAction::ToggleCollapse {
                collapsed: state.calendar_collapsed,
            };
        }
    }

    if let Some(btn) = layout.focus_btn {
        if rect_contains(btn, x, y) {
            state.toggle_focus();
            return CalendarClickAction::ToggleFocus {
                active: state.focus_active,
            };
        }
    }

    if let Some(btn) = layout.focus_minus_btn {
        if rect_contains(btn, x, y) {
            state.adjust_focus_minutes(-15);
            return CalendarClickAction::FocusDecrement;
        }
    }

    if let Some(btn) = layout.focus_plus_btn {
        if rect_contains(btn, x, y) {
            state.adjust_focus_minutes(15);
            return CalendarClickAction::FocusIncrement;
        }
    }

    if let Some(btn) = layout.agenda_btn {
        if rect_contains(btn, x, y) {
            state.toggle_agenda();
            return CalendarClickAction::ToggleAgenda {
                expanded: state.agenda_expanded,
            };
        }
    }

    if let Some(link) = layout.settings_link {
        if rect_contains(link, x, y) {
            return CalendarClickAction::OpenDateTimeSettings;
        }
    }

    if rect_contains(layout.prev_btn, x, y) {
        return match state.view_mode {
            CalendarViewMode::Month => {
                state.prev_month();
                CalendarClickAction::PrevMonth
            }
            CalendarViewMode::Year => {
                state.prev_year();
                CalendarClickAction::PrevYear
            }
        };
    }

    if rect_contains(layout.next_btn, x, y) {
        return match state.view_mode {
            CalendarViewMode::Month => {
                state.next_month();
                CalendarClickAction::NextMonth
            }
            CalendarViewMode::Year => {
                state.next_year();
                CalendarClickAction::NextYear
            }
        };
    }

    if rect_contains(layout.nav_title_rect, x, y) {
        state.toggle_view_mode();
        return CalendarClickAction::ToggleViewMode {
            mode: state.view_mode,
        };
    }

    match state.view_mode {
        CalendarViewMode::Month => {
            if rect_contains(layout.grid_rect, x, y) {
                let grid = build_month_grid(state);
                let col = (((x - layout.grid_rect.x) * 7) / layout.grid_rect.w.max(1)).clamp(0, 6);
                let row = (((y - layout.grid_rect.y) * 6) / layout.grid_rect.h.max(1)).clamp(0, 5);
                let cell = grid[(row * 7 + col) as usize];
                state.view_year = cell.year;
                state.view_month = cell.month;
                state.selected_day = cell.day;
                return CalendarClickAction::SelectDay {
                    year: cell.year,
                    month: cell.month,
                    day: cell.day,
                };
            }
        }
        CalendarViewMode::Year => {
            if rect_contains(layout.year_grid_rect, x, y) {
                let col = (((x - layout.year_grid_rect.x) * 4) / layout.year_grid_rect.w.max(1))
                    .clamp(0, 3);
                let row = (((y - layout.year_grid_rect.y) * 3) / layout.year_grid_rect.h.max(1))
                    .clamp(0, 2);
                let month = (row * 4 + col + 1) as u8;
                state.select_month(month);
                return CalendarClickAction::SelectMonth {
                    year: state.view_year,
                    month,
                };
            }
        }
    }

    if let Some(hdr) = layout.clock_header {
        if rect_contains(hdr, x, y) {
            state.jump_to_today();
            return CalendarClickAction::JumpToToday;
        }
    }

    CalendarClickAction::None
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing primitives
// ---------------------------------------------------------------------------

struct Canvas {
    buf: Vec<u8>,
    w: u32,
    h: u32,
}

impl Canvas {
    fn new(w: u32, h: u32) -> Self {
        let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
        Self {
            buf: vec![0u8; len],
            w,
            h,
        }
    }

    #[inline]
    fn blend_px(&mut self, x: i32, y: i32, c: Rgba) {
        if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 || c.a == 0 {
            return;
        }
        let idx = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        if c.a == 255 {
            self.buf[idx] = c.r;
            self.buf[idx + 1] = c.g;
            self.buf[idx + 2] = c.b;
            self.buf[idx + 3] = 255;
            return;
        }
        let sa = c.a as f32 / 255.0;
        let da = self.buf[idx + 3] as f32 / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 0.0 {
            return;
        }
        let inv = 1.0 - sa;
        let r = (c.r as f32 * sa + self.buf[idx] as f32 * da * inv) / out_a;
        let g = (c.g as f32 * sa + self.buf[idx + 1] as f32 * da * inv) / out_a;
        let b = (c.b as f32 * sa + self.buf[idx + 2] as f32 * da * inv) / out_a;
        self.buf[idx] = r.round().clamp(0.0, 255.0) as u8;
        self.buf[idx + 1] = g.round().clamp(0.0, 255.0) as u8;
        self.buf[idx + 2] = b.round().clamp(0.0, 255.0) as u8;
        self.buf[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
    }

    fn fill_rect(&mut self, r: Rect, c: Rgba) {
        if r.is_empty() || c.a == 0 {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w as i32);
        let y1 = r.bottom().min(self.h as i32);
        for y in y0..y1 {
            for x in x0..x1 {
                self.blend_px(x, y, c);
            }
        }
    }

    fn fill_vgrad(&mut self, r: Rect, top: Rgba, bot: Rgba) {
        if r.is_empty() {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w as i32);
        let y1 = r.bottom().min(self.h as i32);
        let denom = (r.h - 1).max(1) as f32;
        for y in y0..y1 {
            let t = ((y - r.y) as f32 / denom).clamp(0.0, 1.0);
            let c = lerp_rgba(top, bot, t);
            for x in x0..x1 {
                self.blend_px(x, y, c);
            }
        }
    }

    fn fill_hgrad(&mut self, r: Rect, left: Rgba, right: Rgba) {
        if r.is_empty() {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w as i32);
        let y1 = r.bottom().min(self.h as i32);
        let denom = (r.w - 1).max(1) as f32;
        for x in x0..x1 {
            let t = ((x - r.x) as f32 / denom).clamp(0.0, 1.0);
            let c = lerp_rgba(left, right, t);
            for y in y0..y1 {
                self.blend_px(x, y, c);
            }
        }
    }

    fn hline(&mut self, x0: i32, x1: i32, y: i32, c: Rgba) {
        let a = x0.min(x1);
        let b = x0.max(x1);
        for x in a..b {
            self.blend_px(x, y, c);
        }
    }

    fn draw_bevel(&mut self, r: Rect, raised: bool) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        let (tl_out, tl_in, br_in, br_out) = if raised {
            (
                Rgba::from_hex(0xFFFFFF),
                Rgba::from_hex(0xDFDFDF),
                Rgba::from_hex(0x808080),
                Rgba::from_hex(0x404040),
            )
        } else {
            (
                Rgba::from_hex(0x808080),
                Rgba::from_hex(0x404040),
                Rgba::from_hex(0xDFDFDF),
                Rgba::from_hex(0xFFFFFF),
            )
        };
        // Outer ring
        for x in r.x..r.right() {
            self.blend_px(x, r.y, tl_out);
            self.blend_px(x, r.bottom() - 1, br_out);
        }
        for y in r.y..r.bottom() {
            self.blend_px(r.x, y, tl_out);
            self.blend_px(r.right() - 1, y, br_out);
        }
        if r.w < 4 || r.h < 4 {
            return;
        }
        // Inner ring
        for x in (r.x + 1)..(r.right() - 1) {
            self.blend_px(x, r.y + 1, tl_in);
            self.blend_px(x, r.bottom() - 2, br_in);
        }
        for y in (r.y + 1)..(r.bottom() - 1) {
            self.blend_px(r.x + 1, y, tl_in);
            self.blend_px(r.right() - 2, y, br_in);
        }
    }

    /// Crisp 1px axis-aligned rectangle outline with zero half-pixel blur.
    fn stroke_rect_1px(&mut self, r: Rect, c: Rgba) {
        if r.w < 2 || r.h < 2 || c.a == 0 {
            return;
        }
        for x in r.x..r.right() {
            self.blend_px(x, r.y, c);
            self.blend_px(x, r.bottom() - 1, c);
        }
        for y in (r.y + 1)..(r.bottom() - 1) {
            self.blend_px(r.x, y, c);
            self.blend_px(r.right() - 1, y, c);
        }
    }

    fn fill_rounded(&mut self, r: Rect, radii: CornerRadii, c: Rgba) {
        fill_rounded_rect_sdf_rgba32(&mut self.buf, self.w, self.h, r, radii, c);
    }

    /// Anti-aliased SDF rounded rectangle filled with a smooth vertical gradient.
    fn fill_rounded_vgrad(&mut self, r: Rect, radii: CornerRadii, top: Rgba, bot: Rgba) {
        if r.is_empty() {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w as i32);
        let y1 = r.bottom().min(self.h as i32);
        let half_w = r.w as f32 * 0.5;
        let half_h = r.h as f32 * 0.5;
        let cx = r.x as f32 + half_w;
        let cy = r.y as f32 + half_h;
        let max_r = half_w.min(half_h);
        let denom = (r.h - 1).max(1) as f32;

        for y in y0..y1 {
            let py = (y as f32 + 0.5) - cy;
            let t = ((y - r.y) as f32 / denom).clamp(0.0, 1.0);
            let row_col = lerp_rgba(top, bot, t);
            if row_col.a == 0 {
                continue;
            }
            for x in x0..x1 {
                let px = (x as f32 + 0.5) - cx;
                let corner_r = if px < 0.0 {
                    if py < 0.0 {
                        radii.tl
                    } else {
                        radii.bl
                    }
                } else if py < 0.0 {
                    radii.tr
                } else {
                    radii.br
                }
                .min(max_r)
                .max(0.0);

                let qx = px.abs() - (half_w - corner_r);
                let qy = py.abs() - (half_h - corner_r);
                let dist = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - corner_r;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = (row_col.a as f32 * cov).round().clamp(0.0, 255.0) as u8;
                    self.blend_px(x, y, Rgba::new(row_col.r, row_col.g, row_col.b, a));
                }
            }
        }
    }

    fn stroke_rounded(&mut self, r: Rect, radii: CornerRadii, width_px: f32, c: Rgba) {
        stroke_rounded_rect_sdf_rgba32(&mut self.buf, self.w, self.h, r, radii, width_px, c);
    }

    fn shadow(&mut self, r: Rect, radii: CornerRadii, preset: ElevationPreset) {
        draw_elevation_shadow_rgba32(&mut self.buf, self.w, self.h, r, radii, preset);
    }

    /// Anti-aliased filled triangle (crisp Win7 arrows and Win11 Focus play icon).
    fn fill_triangle_aa(
        &mut self,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        x2: f32,
        y2: f32,
        c: Rgba,
    ) {
        if c.a == 0 {
            return;
        }
        let min_x = (x0.min(x1).min(x2) - 1.5).floor().max(0.0) as i32;
        let min_y = (y0.min(y1).min(y2) - 1.5).floor().max(0.0) as i32;
        let max_x = (x0.max(x1).max(x2) + 1.5).ceil().min(self.w as f32) as i32;
        let max_y = (y0.max(y1).max(y2) + 1.5).ceil().min(self.h as f32) as i32;

        // Normalize winding so positive signed distance is inside.
        let area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
        if area.abs() < 1e-4 {
            return;
        }
        let sign = if area > 0.0 { 1.0 } else { -1.0 };

        let edges = [
            (x0, y0, x1, y1),
            (x1, y1, x2, y2),
            (x2, y2, x0, y0),
        ];
        let mut norms = [(0.0f32, 0.0f32, 0.0f32); 3];
        for (i, &(ax, ay, bx, by)) in edges.iter().enumerate() {
            let ex = bx - ax;
            let ey = by - ay;
            let len = ex.hypot(ey).max(1e-5);
            let nx = -ey * sign / len;
            let ny = ex * sign / len;
            norms[i] = (nx, ny, -(nx * ax + ny * ay));
        }

        for y in min_y..max_y {
            let py = y as f32 + 0.5;
            for x in min_x..max_x {
                let px = x as f32 + 0.5;
                let mut min_d = f32::MAX;
                for &(nx, ny, d) in &norms {
                    let sd = nx * px + ny * py + d;
                    if sd < min_d {
                        min_d = sd;
                    }
                }
                let cov = (min_d + 0.5).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = (c.a as f32 * cov).round().clamp(0.0, 255.0) as u8;
                    self.blend_px(x, y, Rgba::new(c.r, c.g, c.b, a));
                }
            }
        }
    }

    fn draw_filled_arrow(&mut self, r: Rect, dir: ChevronDir, c: Rgba) {
        let cx = r.x as f32 + r.w as f32 * 0.5;
        let cy = r.y as f32 + r.h as f32 * 0.5;
        let s = (r.w.min(r.h) as f32 * 0.22).clamp(3.0, 4.8);
        match dir {
            ChevronDir::Left => {
                self.fill_triangle_aa(cx - s * 0.7, cy, cx + s * 0.55, cy - s, cx + s * 0.55, cy + s, c);
            }
            ChevronDir::Right => {
                self.fill_triangle_aa(cx + s * 0.7, cy, cx - s * 0.55, cy - s, cx - s * 0.55, cy + s, c);
            }
            ChevronDir::Up => {
                self.fill_triangle_aa(cx, cy - s * 0.65, cx - s, cy + s * 0.55, cx + s, cy + s * 0.55, c);
            }
            ChevronDir::Down => {
                self.fill_triangle_aa(cx, cy + s * 0.65, cx - s, cy - s * 0.55, cx + s, cy - s * 0.55, c);
            }
        }
    }

    /// Anti-aliased SDF filled circle.
    fn fill_circle_aa(&mut self, cx: f32, cy: f32, radius: f32, c: Rgba) {
        if radius <= 0.0 || c.a == 0 {
            return;
        }
        let x0 = ((cx - radius - 1.5).floor() as i32).max(0);
        let y0 = ((cy - radius - 1.5).floor() as i32).max(0);
        let x1 = ((cx + radius + 1.5).ceil() as i32).min(self.w as i32);
        let y1 = ((cy + radius + 1.5).ceil() as i32).min(self.h as i32);
        for y in y0..y1 {
            let dy = (y as f32 + 0.5) - cy;
            for x in x0..x1 {
                let dx = (x as f32 + 0.5) - cx;
                let dist = (dx * dx + dy * dy).sqrt() - radius;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = (c.a as f32 * cov).round().clamp(0.0, 255.0) as u8;
                    self.blend_px(x, y, Rgba::new(c.r, c.g, c.b, a));
                }
            }
        }
    }

    /// Anti-aliased SDF circle ring stroke.
    fn stroke_circle_aa(&mut self, cx: f32, cy: f32, radius: f32, thickness: f32, c: Rgba) {
        if radius <= 0.0 || thickness <= 0.0 || c.a == 0 {
            return;
        }
        let half = thickness * 0.5;
        let outer = radius + half + 1.5;
        let x0 = ((cx - outer).floor() as i32).max(0);
        let y0 = ((cy - outer).floor() as i32).max(0);
        let x1 = ((cx + outer).ceil() as i32).min(self.w as i32);
        let y1 = ((cy + outer).ceil() as i32).min(self.h as i32);
        for y in y0..y1 {
            let dy = (y as f32 + 0.5) - cy;
            for x in x0..x1 {
                let dx = (x as f32 + 0.5) - cx;
                let dist = ((dx * dx + dy * dy).sqrt() - radius).abs() - half;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = (c.a as f32 * cov).round().clamp(0.0, 255.0) as u8;
                    self.blend_px(x, y, Rgba::new(c.r, c.g, c.b, a));
                }
            }
        }
    }

    /// Anti-aliased capsule line segment (crisp clock hands, ticks, and chevrons).
    fn draw_line_aa(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, thickness: f32, c: Rgba) {
        if thickness <= 0.0 || c.a == 0 {
            return;
        }
        let half = thickness * 0.5;
        let pad = half + 1.5;
        let min_x = (x0.min(x1) - pad).floor().max(0.0) as i32;
        let min_y = (y0.min(y1) - pad).floor().max(0.0) as i32;
        let max_x = (x0.max(x1) + pad).ceil().min(self.w as f32) as i32;
        let max_y = (y0.max(y1) + pad).ceil().min(self.h as f32) as i32;

        let vx = x1 - x0;
        let vy = y1 - y0;
        let len_sq = vx * vx + vy * vy;

        for y in min_y..max_y {
            let py = y as f32 + 0.5;
            for x in min_x..max_x {
                let px = x as f32 + 0.5;
                let t = if len_sq > 1e-6 {
                    (((px - x0) * vx + (py - y0) * vy) / len_sq).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let cx = x0 + vx * t;
                let cy = y0 + vy * t;
                let dist = ((px - cx).powi(2) + (py - cy).powi(2)).sqrt() - half;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = (c.a as f32 * cov).round().clamp(0.0, 255.0) as u8;
                    self.blend_px(x, y, Rgba::new(c.r, c.g, c.b, a));
                }
            }
        }
    }

    fn draw_chevron(&mut self, r: Rect, dir: ChevronDir, c: Rgba) {
        let cx = r.x as f32 + r.w as f32 * 0.5;
        let cy = r.y as f32 + r.h as f32 * 0.5;
        let s = (r.w.min(r.h) as f32 * 0.22).clamp(3.0, 5.5);
        match dir {
            ChevronDir::Left => {
                self.draw_line_aa(cx + s * 0.45, cy - s, cx - s * 0.55, cy, 1.4, c);
                self.draw_line_aa(cx - s * 0.55, cy, cx + s * 0.45, cy + s, 1.4, c);
            }
            ChevronDir::Right => {
                self.draw_line_aa(cx - s * 0.45, cy - s, cx + s * 0.55, cy, 1.4, c);
                self.draw_line_aa(cx + s * 0.55, cy, cx - s * 0.45, cy + s, 1.4, c);
            }
            ChevronDir::Up => {
                self.draw_line_aa(cx - s, cy + s * 0.45, cx, cy - s * 0.55, 1.4, c);
                self.draw_line_aa(cx, cy - s * 0.55, cx + s, cy + s * 0.45, 1.4, c);
            }
            ChevronDir::Down => {
                self.draw_line_aa(cx - s, cy - s * 0.45, cx, cy + s * 0.55, 1.4, c);
                self.draw_line_aa(cx, cy + s * 0.55, cx + s, cy - s * 0.45, 1.4, c);
            }
        }
    }

    fn text(&mut self, x: i32, y: i32, s: &str, c: Rgba, style: TextStyle, max_x: i32) {
        draw_text_rgba32(
            &mut self.buf,
            self.w as usize,
            x,
            y,
            s,
            [c.r, c.g, c.b, c.a],
            style,
            max_x,
        );
    }

    fn text_centered(&mut self, r: Rect, s: &str, c: Rgba, style: TextStyle) {
        let tw = measure_text_px(s, style);
        let th = (style.size_px.round() as i32).max(7);
        let x = r.x + ((r.w - tw) / 2).max(0);
        let y = r.y + ((r.h - th) / 2).max(0);
        self.text(x, y, s, c, style, r.right());
    }
}

#[derive(Clone, Copy)]
enum ChevronDir {
    Left,
    Right,
    Up,
    Down,
}

#[inline]
fn lerp_rgba(a: Rgba, b: Rgba, t: f32) -> Rgba {
    let inv = 1.0 - t;
    Rgba::new(
        (a.r as f32 * inv + b.r as f32 * t).round().clamp(0.0, 255.0) as u8,
        (a.g as f32 * inv + b.g as f32 * t).round().clamp(0.0, 255.0) as u8,
        (a.b as f32 * inv + b.b as f32 * t).round().clamp(0.0, 255.0) as u8,
        (a.a as f32 * inv + b.a as f32 * t).round().clamp(0.0, 255.0) as u8,
    )
}

/// Renders an authentic analog clock dial with live hour, minute, and second hands.
fn draw_analog_clock(
    canvas: &mut Canvas,
    cx: f32,
    cy: f32,
    radius: f32,
    hour: u8,
    minute: u8,
    second: u8,
    aero_style: bool,
) {
    if radius < 14.0 {
        return;
    }

    if aero_style {
        // Soft drop shadow behind bezel
        canvas.fill_circle_aa(cx, cy + 1.8, radius + 2.2, Rgba::new(0, 0, 0, 34));
        // Outer metallic slate bezel border
        canvas.fill_circle_aa(cx, cy, radius + 1.5, Rgba::from_hex(0x7E97B2));
        // Brushed vertical silver-blue metallic bezel ring
        let x0 = ((cx - radius - 1.0).floor() as i32).max(0);
        let y0 = ((cy - radius - 1.0).floor() as i32).max(0);
        let x1 = ((cx + radius + 1.0).ceil() as i32).min(canvas.w as i32);
        let y1 = ((cy + radius + 1.0).ceil() as i32).min(canvas.h as i32);
        let inner_r = radius - 3.0;
        for y in y0..y1 {
            let dy = (y as f32 + 0.5) - cy;
            let grad_t = ((dy + radius) / (2.0 * radius)).clamp(0.0, 1.0);
            let bezel_col = lerp_rgba(
                Rgba::from_hex(0xF2F7FC),
                Rgba::from_hex(0xB4C7DC),
                grad_t,
            );
            for x in x0..x1 {
                let dx = (x as f32 + 0.5) - cx;
                let dist_center = dx.hypot(dy);
                if dist_center >= inner_r - 0.5 && dist_center <= radius + 0.5 {
                    let cov_out = (0.5 - (dist_center - radius)).clamp(0.0, 1.0);
                    let cov_in = (0.5 - (inner_r - dist_center)).clamp(0.0, 1.0);
                    let cov = cov_out.min(cov_in);
                    if cov > 0.0 {
                        let a = (bezel_col.a as f32 * cov).round().clamp(0.0, 255.0) as u8;
                        canvas.blend_px(x, y, Rgba::new(bezel_col.r, bezel_col.g, bezel_col.b, a));
                    }
                }
            }
        }
        // Crisp porcelain dial face with subtle upper Aero glass sheen
        canvas.fill_circle_aa(cx, cy, inner_r, Rgba::from_hex(0xF9FBFD));
        canvas.fill_circle_aa(
            cx,
            cy - inner_r * 0.28,
            inner_r * 0.72,
            Rgba::new(255, 255, 255, 110),
        );
        canvas.stroke_circle_aa(cx, cy, inner_r, 1.0, Rgba::new(112, 138, 168, 185));
    } else {
        // Classic 2k/XP dial face
        canvas.fill_circle_aa(cx, cy, radius, Rgba::from_hex(0xD4D0C8));
        canvas.stroke_circle_aa(cx, cy, radius, 1.0, Rgba::from_hex(0x808080));
        canvas.fill_circle_aa(cx, cy, radius - 2.0, Rgba::from_hex(0xF8F8F8));
    }

    // 12 hour markers and subtle minute ticks
    let dial_r = radius - 5.0;
    for i in 0..60 {
        let angle = (i as f32) * (PI / 30.0) - PI * 0.5;
        let cos_a = angle.cos();
        let sin_a = angle.sin();
        if i % 5 == 0 {
            let major = i % 15 == 0;
            let inner = dial_r - if major { 7.0 } else { 4.5 };
            let outer = dial_r - 1.0;
            let color = if aero_style {
                if major {
                    Rgba::from_hex(0x2B4C7E)
                } else {
                    Rgba::from_hex(0x637E9E)
                }
            } else {
                Rgba::from_hex(0x008080)
            };
            let thick = if major { 2.0 } else { 1.3 };
            canvas.draw_line_aa(
                cx + cos_a * inner,
                cy + sin_a * inner,
                cx + cos_a * outer,
                cy + sin_a * outer,
                thick,
                color,
            );
        } else if aero_style && radius >= 38.0 {
            let inner = dial_r - 2.2;
            let outer = dial_r - 0.8;
            canvas.draw_line_aa(
                cx + cos_a * inner,
                cy + sin_a * inner,
                cx + cos_a * outer,
                cy + sin_a * outer,
                0.8,
                Rgba::new(140, 160, 185, 160),
            );
        }
    }

    // Live hand angles (0 rad = 12 o'clock, clockwise)
    let sec_f = (second % 60) as f32;
    let min_f = (minute % 60) as f32 + sec_f / 60.0;
    let hour_f = (hour % 12) as f32 + min_f / 60.0;

    let hour_angle = hour_f * (PI / 6.0) - PI * 0.5;
    let min_angle = min_f * (PI / 30.0) - PI * 0.5;
    let sec_angle = sec_f * (PI / 30.0) - PI * 0.5;

    let hour_len = dial_r * 0.54;
    let min_len = dial_r * 0.76;
    let sec_len = dial_r * 0.84;
    let sec_tail = dial_r * 0.18;

    let (hour_col, min_col, sec_col, hub_col) = if aero_style {
        (
            Rgba::from_hex(0x1E2D3D),
            Rgba::from_hex(0x2C3E50),
            Rgba::from_hex(0x0066CC),
            Rgba::from_hex(0x3A5878),
        )
    } else {
        (
            Rgba::from_hex(0x004040),
            Rgba::from_hex(0x006060),
            Rgba::from_hex(0xCC0000),
            Rgba::from_hex(0x202020),
        )
    };

    // Subtle 3D hand drop shadows on Windows 7 Aero dial
    if aero_style {
        let shadow_col = Rgba::new(0, 0, 0, 42);
        canvas.draw_line_aa(
            cx + 1.2,
            cy + 1.5,
            cx + 1.2 + hour_angle.cos() * hour_len,
            cy + 1.5 + hour_angle.sin() * hour_len,
            2.8,
            shadow_col,
        );
        canvas.draw_line_aa(
            cx + 1.2,
            cy + 1.5,
            cx + 1.2 + min_angle.cos() * min_len,
            cy + 1.5 + min_angle.sin() * min_len,
            2.0,
            shadow_col,
        );
    }

    // Hour hand
    canvas.draw_line_aa(
        cx,
        cy,
        cx + hour_angle.cos() * hour_len,
        cy + hour_angle.sin() * hour_len,
        2.8,
        hour_col,
    );
    // Minute hand
    canvas.draw_line_aa(
        cx,
        cy,
        cx + min_angle.cos() * min_len,
        cy + min_angle.sin() * min_len,
        2.0,
        min_col,
    );
    // Second hand with counterweight tail
    canvas.draw_line_aa(
        cx - sec_angle.cos() * sec_tail,
        cy - sec_angle.sin() * sec_tail,
        cx + sec_angle.cos() * sec_len,
        cy + sec_angle.sin() * sec_len,
        1.1,
        sec_col,
    );

    // Center hub pin
    canvas.fill_circle_aa(cx, cy, 3.0, hub_col);
    canvas.fill_circle_aa(cx, cy, 1.3, Rgba::from_hex(0xFFFFFF));
}

// ---------------------------------------------------------------------------
// Per-era flyout renderers
// ---------------------------------------------------------------------------

fn render_classic_2k_xp(canvas: &mut Canvas, state: &CalendarFlyoutState, layout: &FlyoutLayout) {
    let face = Rgba::from_hex(0xD4D0C8);
    canvas.fill_rect(layout.card, face);
    canvas.draw_bevel(layout.card, true);

    // Classic blue gradient title bar
    canvas.fill_hgrad(
        layout.header_bar,
        Rgba::from_hex(0x0A246A),
        Rgba::from_hex(0xA6CAF0),
    );
    canvas.text(
        layout.header_bar.x + 6,
        layout.header_bar.y + 4,
        "Date and Time",
        Rgba::from_hex(0xFFFFFF),
        TextStyle::bold(11.0),
        layout.header_bar.right() - 4,
    );

    // Left calendar sunken box
    let cal_box = Rect::new(
        layout.grid_rect.x - 2,
        layout.prev_btn.y - 2,
        layout.grid_rect.w + 4,
        (layout.grid_rect.bottom() - layout.prev_btn.y) + 4,
    );
    canvas.fill_rect(cal_box, Rgba::from_hex(0xFFFFFF));
    canvas.draw_bevel(cal_box, false);

    // Navy month banner inside calendar box
    let nav_rect = Rect::new(
        cal_box.x + 2,
        cal_box.y + 2,
        (cal_box.w - 4).max(0),
        layout.prev_btn.h + 2,
    );
    canvas.fill_rect(nav_rect, Rgba::from_hex(0x0A246A));

    canvas.fill_rect(layout.prev_btn, face);
    canvas.draw_bevel(layout.prev_btn, true);
    canvas.draw_filled_arrow(layout.prev_btn, ChevronDir::Left, Rgba::from_hex(0x000000));

    canvas.fill_rect(layout.next_btn, face);
    canvas.draw_bevel(layout.next_btn, true);
    canvas.draw_filled_arrow(layout.next_btn, ChevronDir::Right, Rgba::from_hex(0x000000));

    let nav_title = match state.view_mode {
        CalendarViewMode::Month => format!("{} {}", month_name(state.view_month), state.view_year),
        CalendarViewMode::Year => format!("{}", state.view_year),
    };
    canvas.text_centered(
        nav_rect,
        &nav_title,
        Rgba::from_hex(0xFFFFFF),
        TextStyle::bold(11.0),
    );

    match state.view_mode {
        CalendarViewMode::Month => {
            // Weekday headers
            const DAYS_SHORT: [&str; 7] = ["S", "M", "T", "W", "T", "F", "S"];
            for (col, label) in DAYS_SHORT.iter().enumerate() {
                let cell_r = grid_cell_rect(layout.weekday_bar, col as i32, 0, 7, 1);
                canvas.text_centered(
                    cell_r,
                    label,
                    Rgba::from_hex(0x0A246A),
                    TextStyle::bold(10.0),
                );
            }
            canvas.hline(
                layout.weekday_bar.x + 4,
                layout.weekday_bar.right() - 4,
                layout.weekday_bar.bottom(),
                Rgba::from_hex(0x808080),
            );

            // 6x7 day grid
            let cells = build_month_grid(state);
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let cell_r = grid_cell_rect(layout.grid_rect, col, row, 7, 6);
                let box_r = Rect::new(
                    cell_r.x + 1,
                    cell_r.y + 1,
                    (cell_r.w - 2).max(0),
                    (cell_r.h - 2).max(0),
                );
                let text_col = if cell.is_selected {
                    canvas.fill_rect(box_r, Rgba::from_hex(0x0A246A));
                    Rgba::from_hex(0xFFFFFF)
                } else if cell.is_current_month {
                    Rgba::from_hex(0x000000)
                } else {
                    Rgba::from_hex(0x808080)
                };
                if cell.is_today {
                    canvas.stroke_rect_1px(box_r, Rgba::from_hex(0xCC0000));
                }
                let label = format!("{}", cell.day);
                canvas.text_centered(cell_r, &label, text_col, TextStyle::regular(10.0));
            }
        }
        CalendarViewMode::Year => {
            for m in 1u8..=12 {
                let idx = (m - 1) as i32;
                let cell_r = grid_cell_rect(layout.year_grid_rect, idx % 4, idx / 4, 4, 3);
                let box_r = Rect::new(
                    cell_r.x + 2,
                    cell_r.y + 2,
                    (cell_r.w - 4).max(0),
                    (cell_r.h - 4).max(0),
                );
                let is_this_month = state.view_year == state.year && m == state.month;
                let is_selected = m == state.view_month;
                let text_col = if is_selected {
                    canvas.fill_rect(box_r, Rgba::from_hex(0x0A246A));
                    Rgba::from_hex(0xFFFFFF)
                } else {
                    Rgba::from_hex(0x000000)
                };
                if is_this_month {
                    canvas.stroke_rect_1px(box_r, Rgba::from_hex(0xCC0000));
                }
                canvas.text_centered(
                    cell_r,
                    month_short_name(m),
                    text_col,
                    TextStyle::regular(10.0),
                );
            }
        }
    }

    // Right analog clock well
    if let Some(clk_r) = layout.analog_clock_rect {
        canvas.fill_rect(clk_r, face);
        canvas.draw_bevel(clk_r, false);
        let radius = ((clk_r.w.min(clk_r.h - 32)) as f32 * 0.42).max(20.0);
        let cx = clk_r.x as f32 + clk_r.w as f32 * 0.5;
        let cy = clk_r.y as f32 + (clk_r.h - 28) as f32 * 0.5;
        draw_analog_clock(
            canvas,
            cx,
            cy,
            radius,
            state.hour,
            state.minute,
            state.second,
            false,
        );
        let time_box = Rect::new(clk_r.x + 8, clk_r.bottom() - 26, (clk_r.w - 16).max(0), 20);
        canvas.fill_rect(time_box, Rgba::from_hex(0xFFFFFF));
        canvas.draw_bevel(time_box, false);
        let time_str = format_time_12h(state.hour, state.minute, state.second);
        canvas.text_centered(
            time_box,
            &time_str,
            Rgba::from_hex(0x000000),
            TextStyle::regular(10.0),
        );
    }

    // Bottom link
    if let Some(link) = layout.settings_link {
        canvas.text_centered(
            link,
            "Adjust Date/Time...",
            Rgba::from_hex(0x000080),
            TextStyle::regular(11.0),
        );
    }
}

fn render_win7_aero(canvas: &mut Canvas, state: &CalendarFlyoutState, layout: &FlyoutLayout) {
    let radii = CornerRadii::uniform(6.0);
    canvas.shadow(layout.card, radii, ElevationPreset::Win7AeroWindow);

    // Translucent Aero glass outer frame with sky-blue vertical luminosity gradient
    canvas.fill_rounded_vgrad(
        layout.card,
        radii,
        Rgba::new(204, 227, 248, 234),
        Rgba::new(164, 198, 232, 226),
    );
    // Top Aero glass specular sheen
    let sheen = Rect::new(
        layout.card.x + 2,
        layout.card.y + 2,
        (layout.card.w - 4).max(0),
        (layout.card.h / 3).max(16),
    );
    canvas.fill_rounded_vgrad(
        sheen,
        CornerRadii::top_only(4.0),
        Rgba::new(255, 255, 255, 110),
        Rgba::new(255, 255, 255, 12),
    );
    // Crisp 1px dark outer glass edge + 1px bright white inner specular rim
    canvas.stroke_rounded(layout.card, radii, 1.0, Rgba::new(42, 72, 108, 225));
    let inner_rim = Rect::new(
        layout.card.x + 1,
        layout.card.y + 1,
        (layout.card.w - 2).max(0),
        (layout.card.h - 2).max(0),
    );
    canvas.stroke_rounded(
        inner_rim,
        CornerRadii::uniform(5.0),
        1.0,
        Rgba::new(255, 255, 255, 175),
    );

    // Crisp white inner client surface with 1px Aero frame border
    let inner = Rect::new(
        layout.card.x + 6,
        layout.card.y + 6,
        (layout.card.w - 12).max(0),
        (layout.card.h - 12).max(0),
    );
    canvas.fill_rounded(inner, CornerRadii::uniform(2.0), Rgba::from_hex(0xFFFFFF));
    canvas.stroke_rounded(
        inner,
        CornerRadii::uniform(2.0),
        1.0,
        Rgba::from_hex(0x8FA9C5),
    );

    // Top centered full date header in Aero blue
    let full_date = format_full_date(state.year, state.month, state.day);
    canvas.text_centered(
        layout.header_bar,
        &full_date,
        Rgba::from_hex(0x003399),
        TextStyle::regular(12.0),
    );
    canvas.hline(
        inner.x + 8,
        inner.right() - 8,
        layout.header_bar.bottom() + 1,
        Rgba::from_hex(0xE8F0F8),
    );

    // Left monthly/yearly calendar navigation with crisp Aero arrow plates
    let nav_btn_radii = CornerRadii::uniform(2.0);
    for &(btn, dir) in &[
        (layout.prev_btn, ChevronDir::Left),
        (layout.next_btn, ChevronDir::Right),
    ] {
        let plate = Rect::new(btn.x + 1, btn.y + 1, (btn.w - 2).max(0), (btn.h - 2).max(0));
        canvas.fill_rounded_vgrad(
            plate,
            nav_btn_radii,
            Rgba::from_hex(0xF6FAFE),
            Rgba::from_hex(0xE7F1FC),
        );
        canvas.stroke_rounded(plate, nav_btn_radii, 1.0, Rgba::from_hex(0xC5D8EC));
        canvas.draw_filled_arrow(btn, dir, Rgba::from_hex(0x2B4C7E));
    }

    let nav_title = match state.view_mode {
        CalendarViewMode::Month => format!("{} {}", month_name(state.view_month), state.view_year),
        CalendarViewMode::Year => format!("{}", state.view_year),
    };
    canvas.text_centered(
        layout.nav_title_rect,
        &nav_title,
        Rgba::from_hex(0x1E395B),
        TextStyle::bold(11.0),
    );

    match state.view_mode {
        CalendarViewMode::Month => {
            // Weekday row + thin Aero divider
            const DAYS: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
            for (col, label) in DAYS.iter().enumerate() {
                let cell_r = grid_cell_rect(layout.weekday_bar, col as i32, 0, 7, 1);
                canvas.text_centered(
                    cell_r,
                    label,
                    Rgba::from_hex(0x4C607A),
                    TextStyle::regular(10.0),
                );
            }
            canvas.hline(
                layout.weekday_bar.x + 2,
                layout.weekday_bar.right() - 2,
                layout.weekday_bar.bottom(),
                Rgba::from_hex(0xD5E2F0),
            );

            // 7-column calendar cells with authentic Win7 Aero today highlight ring
            let cells = build_month_grid(state);
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let cell_r = grid_cell_rect(layout.grid_rect, col, row, 7, 6);
                let box_r = Rect::new(
                    cell_r.x + 1,
                    cell_r.y + 1,
                    (cell_r.w - 2).max(0),
                    (cell_r.h - 2).max(0),
                );
                let cell_radii = CornerRadii::uniform(2.0);
                if cell.is_today && cell.is_selected {
                    canvas.fill_rounded_vgrad(
                        box_r,
                        cell_radii,
                        Rgba::from_hex(0xE3F0FC),
                        Rgba::from_hex(0xB8D8FA),
                    );
                    let gloss = Rect::new(
                        box_r.x + 1,
                        box_r.y + 1,
                        (box_r.w - 2).max(0),
                        (box_r.h - 2).max(0),
                    );
                    canvas.stroke_rounded(
                        gloss,
                        CornerRadii::uniform(1.0),
                        1.0,
                        Rgba::new(255, 255, 255, 165),
                    );
                    canvas.stroke_rounded(box_r, cell_radii, 1.0, Rgba::from_hex(0x2B6BB8));
                } else if cell.is_today {
                    // Today retains a crisp Aero blue highlight ring even when another day is selected
                    canvas.fill_rounded_vgrad(
                        box_r,
                        cell_radii,
                        Rgba::from_hex(0xF1F7FE),
                        Rgba::from_hex(0xDCEBFC),
                    );
                    canvas.stroke_rounded(box_r, cell_radii, 1.0, Rgba::from_hex(0x3399FF));
                } else if cell.is_selected {
                    canvas.fill_rounded_vgrad(
                        box_r,
                        cell_radii,
                        Rgba::from_hex(0xECF5FF),
                        Rgba::from_hex(0xD2E7FC),
                    );
                    canvas.stroke_rounded(box_r, cell_radii, 1.0, Rgba::from_hex(0x7DA2CE));
                }

                let text_col = if cell.is_today {
                    Rgba::from_hex(0x003399)
                } else if cell.is_current_month {
                    Rgba::from_hex(0x1E1E1E)
                } else {
                    Rgba::from_hex(0x969696)
                };
                let style = if cell.is_today {
                    TextStyle::bold(10.5)
                } else {
                    TextStyle::regular(10.5)
                };
                let label = format!("{}", cell.day);
                canvas.text_centered(cell_r, &label, text_col, style);

                if state.has_agenda_on(cell.year, cell.month, cell.day) {
                    canvas.fill_circle_aa(
                        cell_r.x as f32 + cell_r.w as f32 * 0.5,
                        cell_r.bottom() as f32 - 3.0,
                        1.4,
                        Rgba::from_hex(0x0066CC),
                    );
                }
            }
        }
        CalendarViewMode::Year => {
            canvas.hline(
                layout.year_grid_rect.x + 2,
                layout.year_grid_rect.right() - 2,
                layout.year_grid_rect.y,
                Rgba::from_hex(0xD5E2F0),
            );
            for m in 1u8..=12 {
                let idx = (m - 1) as i32;
                let cell_r = grid_cell_rect(layout.year_grid_rect, idx % 4, idx / 4, 4, 3);
                let box_r = Rect::new(
                    cell_r.x + 2,
                    cell_r.y + 3,
                    (cell_r.w - 4).max(0),
                    (cell_r.h - 6).max(0),
                );
                let tile_r = CornerRadii::uniform(2.0);
                let is_this_month = state.view_year == state.year && m == state.month;
                let is_selected = m == state.view_month;
                if is_this_month {
                    canvas.fill_rounded_vgrad(
                        box_r,
                        tile_r,
                        Rgba::from_hex(0xE3F0FC),
                        Rgba::from_hex(0xB8D8FA),
                    );
                    canvas.stroke_rounded(box_r, tile_r, 1.0, Rgba::from_hex(0x3399FF));
                } else if is_selected {
                    canvas.fill_rounded_vgrad(
                        box_r,
                        tile_r,
                        Rgba::from_hex(0xECF5FF),
                        Rgba::from_hex(0xD2E7FC),
                    );
                    canvas.stroke_rounded(box_r, tile_r, 1.0, Rgba::from_hex(0x7DA2CE));
                }
                let text_col = if is_this_month {
                    Rgba::from_hex(0x003399)
                } else {
                    Rgba::from_hex(0x1E1E1E)
                };
                let style = if is_this_month || is_selected {
                    TextStyle::bold(10.5)
                } else {
                    TextStyle::regular(10.5)
                };
                canvas.text_centered(cell_r, month_short_name(m), text_col, style);
            }
        }
    }

    // Right analog clock face with live hands + digital readout below
    if let Some(clk_r) = layout.analog_clock_rect {
        let dial_space_h = (clk_r.h - 36).max(40);
        let radius = ((clk_r.w.min(dial_space_h)) as f32 * 0.44).max(24.0);
        let cx = clk_r.x as f32 + clk_r.w as f32 * 0.5;
        let cy = clk_r.y as f32 + dial_space_h as f32 * 0.5 + 2.0;
        draw_analog_clock(
            canvas,
            cx,
            cy,
            radius,
            state.hour,
            state.minute,
            state.second,
            true,
        );

        let time_str = format_time_12h(state.hour, state.minute, state.second);
        let time_r = Rect::new(clk_r.x, clk_r.bottom() - 32, clk_r.w, 16);
        canvas.text_centered(
            time_r,
            &time_str,
            Rgba::from_hex(0x1E1E1E),
            TextStyle::regular(11.0),
        );

        let dow = weekday_name(day_of_week(state.year, state.month, state.day));
        let dow_r = Rect::new(clk_r.x, clk_r.bottom() - 16, clk_r.w, 14);
        canvas.text_centered(
            dow_r,
            dow,
            Rgba::from_hex(0x5B6E84),
            TextStyle::regular(10.0),
        );
    }

    // Bottom blue link: "Change date and time settings..."
    if let Some(link) = layout.settings_link {
        canvas.hline(
            inner.x + 8,
            inner.right() - 8,
            link.y,
            Rgba::from_hex(0xE1EAF3),
        );
        canvas.text_centered(
            link,
            "Change date and time settings...",
            Rgba::from_hex(0x0066CC),
            TextStyle::regular(11.0),
        );
    }
}

fn render_win10_fluent(canvas: &mut Canvas, state: &CalendarFlyoutState, layout: &FlyoutLayout) {
    canvas.shadow(layout.card, CornerRadii::ZERO, ElevationPreset::Win10FluentMenu);

    let (
        bg_top,
        bg_bot,
        border,
        divider,
        fg,
        fg_muted,
        accent,
        accent_text,
        sel_tint,
        input_bg,
        input_border,
        row_bg,
    ) = if state.dark_mode {
        (
            Rgba::new(34, 34, 34, 240),
            Rgba::new(26, 26, 26, 244),
            Rgba::new(68, 68, 68, 255),
            Rgba::new(56, 56, 56, 255),
            Rgba::from_hex(0xFFFFFF),
            Rgba::from_hex(0x9A9A9A),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x60CDFF),
            Rgba::new(0, 120, 215, 34),
            Rgba::new(45, 45, 45, 220),
            Rgba::new(92, 92, 92, 255),
            Rgba::new(255, 255, 255, 14),
        )
    } else {
        (
            Rgba::new(245, 245, 245, 242),
            Rgba::new(236, 236, 236, 246),
            Rgba::new(196, 196, 196, 255),
            Rgba::new(214, 214, 214, 255),
            Rgba::from_hex(0x141414),
            Rgba::from_hex(0x6E6E6E),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x0067C0),
            Rgba::new(0, 120, 215, 24),
            Rgba::new(255, 255, 255, 230),
            Rgba::new(178, 178, 178, 255),
            Rgba::new(0, 0, 0, 10),
        )
    };

    // Tall Acrylic panel (0px sharp Fluent corners + crisp 1px outer border)
    canvas.fill_vgrad(layout.card, bg_top, bg_bot);
    canvas.stroke_rect_1px(layout.card, border);

    // Top large live digital clock (split digits + smaller AM/PM suffix) + accented date subtitle
    let time_full = format_time_12h(state.hour, state.minute, state.second);
    let (time_digits, meridiem) = time_full
        .rsplit_once(' ')
        .unwrap_or((time_full.as_str(), ""));
    let digit_style = TextStyle::regular(28.0);
    canvas.text(
        layout.header_bar.x,
        layout.header_bar.y + 4,
        time_digits,
        fg,
        digit_style,
        layout.header_bar.right() - 36,
    );
    let digits_w = measure_text_px(time_digits, digit_style);
    if !meridiem.is_empty() {
        canvas.text(
            (layout.header_bar.x + digits_w + 6).min(layout.header_bar.right() - 30),
            layout.header_bar.y + 15,
            meridiem,
            fg_muted,
            TextStyle::regular(14.0),
            layout.header_bar.right(),
        );
    }

    let full_date = format_full_date(state.year, state.month, state.day);
    canvas.text(
        layout.header_bar.x,
        layout.header_bar.y + 48,
        &full_date,
        accent_text,
        TextStyle::regular(12.5),
        layout.header_bar.right(),
    );

    canvas.hline(
        layout.card.x + 1,
        layout.card.right() - 1,
        layout.header_bar.bottom() + 4,
        divider,
    );

    // Month / Year navigation header & chevrons
    let nav_title = match state.view_mode {
        CalendarViewMode::Month => format!("{} {}", month_name(state.view_month), state.view_year),
        CalendarViewMode::Year => format!("{}", state.view_year),
    };
    let nav_style = TextStyle::regular(13.0);
    canvas.text(
        layout.card.x + 20,
        layout.prev_btn.y + 5,
        &nav_title,
        fg,
        nav_style,
        layout.prev_btn.x - 16,
    );
    let title_w = measure_text_px(&nav_title, nav_style);
    let drop_x = (layout.card.x + 20 + title_w + 6).min(layout.prev_btn.x - 14);
    let drop_dir = match state.view_mode {
        CalendarViewMode::Month => ChevronDir::Down,
        CalendarViewMode::Year => ChevronDir::Up,
    };
    canvas.draw_chevron(
        Rect::new(drop_x, layout.prev_btn.y + 7, 12, 12),
        drop_dir,
        fg_muted,
    );
    canvas.draw_chevron(layout.prev_btn, ChevronDir::Up, fg);
    canvas.draw_chevron(layout.next_btn, ChevronDir::Down, fg);

    match state.view_mode {
        CalendarViewMode::Month => {
            // Weekday row
            const DAYS: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
            for (col, label) in DAYS.iter().enumerate() {
                let cell_r = grid_cell_rect(layout.weekday_bar, col as i32, 0, 7, 1);
                canvas.text_centered(cell_r, label, fg, TextStyle::regular(11.0));
            }

            // 7-column calendar with solid accent square on today + crisp border on selected day
            let cells = build_month_grid(state);
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let cell_r = grid_cell_rect(layout.grid_rect, col, row, 7, 6);
                let tile = Rect::new(
                    cell_r.x + 2,
                    cell_r.y + 2,
                    (cell_r.w - 4).max(0),
                    (cell_r.h - 4).max(0),
                );

                if cell.is_today {
                    canvas.fill_rect(tile, accent);
                    if cell.is_selected {
                        // Authentic Win10 today + selected inner gap ring
                        let inner_ring = Rect::new(
                            tile.x + 2,
                            tile.y + 2,
                            (tile.w - 4).max(0),
                            (tile.h - 4).max(0),
                        );
                        canvas.stroke_rect_1px(inner_ring, bg_top);
                    }
                } else if cell.is_selected {
                    canvas.fill_rect(tile, sel_tint);
                    canvas.stroke_rect_1px(tile, accent);
                    let inner_border = Rect::new(
                        tile.x + 1,
                        tile.y + 1,
                        (tile.w - 2).max(0),
                        (tile.h - 2).max(0),
                    );
                    canvas.stroke_rect_1px(inner_border, accent);
                }

                let text_col = if cell.is_today {
                    Rgba::from_hex(0xFFFFFF)
                } else if cell.is_current_month {
                    fg
                } else {
                    fg_muted
                };
                let style = if cell.is_today {
                    TextStyle::bold(12.0)
                } else {
                    TextStyle::regular(12.0)
                };
                let label = format!("{}", cell.day);
                canvas.text_centered(cell_r, &label, text_col, style);

                if state.has_agenda_on(cell.year, cell.month, cell.day) {
                    let dot_col = if cell.is_today {
                        Rgba::from_hex(0xFFFFFF)
                    } else {
                        accent_text
                    };
                    canvas.fill_circle_aa(
                        cell_r.x as f32 + cell_r.w as f32 * 0.5,
                        tile.bottom() as f32 - 3.5,
                        1.5,
                        dot_col,
                    );
                }
            }
        }
        CalendarViewMode::Year => {
            for m in 1u8..=12 {
                let idx = (m - 1) as i32;
                let cell_r = grid_cell_rect(layout.year_grid_rect, idx % 4, idx / 4, 4, 3);
                let tile = Rect::new(
                    cell_r.x + 3,
                    cell_r.y + 4,
                    (cell_r.w - 6).max(0),
                    (cell_r.h - 8).max(0),
                );
                let is_this_month = state.view_year == state.year && m == state.month;
                let is_selected = m == state.view_month;
                if is_this_month {
                    canvas.fill_rect(tile, accent);
                    if is_selected {
                        let inner_ring = Rect::new(
                            tile.x + 2,
                            tile.y + 2,
                            (tile.w - 4).max(0),
                            (tile.h - 4).max(0),
                        );
                        canvas.stroke_rect_1px(inner_ring, bg_top);
                    }
                } else if is_selected {
                    canvas.fill_rect(tile, sel_tint);
                    canvas.stroke_rect_1px(tile, accent);
                    canvas.stroke_rect_1px(
                        Rect::new(
                            tile.x + 1,
                            tile.y + 1,
                            (tile.w - 2).max(0),
                            (tile.h - 2).max(0),
                        ),
                        accent,
                    );
                }
                let text_col = if is_this_month {
                    Rgba::from_hex(0xFFFFFF)
                } else {
                    fg
                };
                let style = if is_this_month || is_selected {
                    TextStyle::bold(12.0)
                } else {
                    TextStyle::regular(12.0)
                };
                canvas.text_centered(cell_r, month_short_name(m), text_col, style);
            }
        }
    }

    // Bottom agenda footer
    if let Some(footer) = layout.footer_bar {
        canvas.hline(
            layout.card.x + 1,
            layout.card.right() - 1,
            footer.y,
            divider,
        );
        if let Some(btn) = layout.agenda_btn {
            let toggle_text = if state.agenda_expanded {
                "Hide agenda"
            } else {
                "Show agenda"
            };
            canvas.text(
                btn.x,
                btn.y + 6,
                toggle_text,
                accent_text,
                TextStyle::regular(11.5),
                btn.right() - 24,
            );
            let dir = if state.agenda_expanded {
                ChevronDir::Down
            } else {
                ChevronDir::Up
            };
            canvas.draw_chevron(
                Rect::new(btn.right() - 22, btn.y + 2, 20, 20),
                dir,
                accent_text,
            );
        }

        if state.agenda_expanded {
            let is_today_selected = state.view_year == state.year
                && state.view_month == state.month
                && state.selected_day == state.day;
            let sel_label = if is_today_selected {
                String::from("Today")
            } else {
                format!(
                    "{}, {} {}",
                    weekday_name(day_of_week(
                        state.view_year,
                        state.view_month,
                        state.selected_day
                    )),
                    month_name(state.view_month),
                    state.selected_day
                )
            };
            canvas.text(
                footer.x + 18,
                footer.y + 36,
                &sel_label,
                fg,
                TextStyle::bold(11.5),
                footer.right() - 18,
            );

            let items = state.agenda_items_for_selected_day();
            if items.is_empty() {
                canvas.text(
                    footer.x + 18,
                    footer.y + 55,
                    "No events",
                    fg_muted,
                    TextStyle::regular(11.0),
                    footer.right() - 18,
                );
                // Authentic Win10 quick-add event input chrome
                let input_r = Rect::new(
                    footer.x + 18,
                    footer.y + 74,
                    (footer.w - 36).max(0),
                    24,
                );
                canvas.fill_rect(input_r, input_bg);
                canvas.stroke_rect_1px(input_r, input_border);
                canvas.text(
                    input_r.x + 8,
                    input_r.y + 6,
                    "Add an event or reminder",
                    fg_muted,
                    TextStyle::regular(10.5),
                    input_r.right() - 8,
                );
            } else {
                for (row_idx, item) in items.iter().take(2).enumerate() {
                    let row_y = footer.y + 54 + (row_idx as i32) * 24;
                    let row_r = Rect::new(
                        footer.x + 18,
                        row_y,
                        (footer.w - 36).max(0),
                        20,
                    );
                    canvas.fill_rect(row_r, row_bg);
                    // 3px crisp left accent bar
                    canvas.fill_rect(
                        Rect::new(row_r.x, row_r.y, 3, row_r.h),
                        Rgba::from_hex(item.accent_hex),
                    );
                    let time_style = TextStyle::regular(10.0);
                    let time_w = measure_text_px(&item.time_label, time_style).min(68);
                    canvas.text(
                        row_r.x + 8,
                        row_r.y + 5,
                        &item.time_label,
                        fg_muted,
                        time_style,
                        row_r.x + 8 + time_w,
                    );
                    canvas.text(
                        row_r.x + 14 + time_w,
                        row_r.y + 5,
                        &item.title,
                        fg,
                        TextStyle::regular(10.5),
                        row_r.right() - 6,
                    );
                }
            }
        }
    }
}

fn render_win11_mica(canvas: &mut Canvas, state: &CalendarFlyoutState, layout: &FlyoutLayout) {
    let card_radii = CornerRadii::uniform(8.0);
    canvas.shadow(layout.card, card_radii, ElevationPreset::Win11MenuFlyout);

    let (
        card_top,
        card_bot,
        header_bg,
        border_col,
        top_highlight,
        divider_col,
        fg,
        fg_muted,
        ctrl_bg,
        ctrl_border,
        accent,
        on_accent,
        sel_tint,
    ) = if state.dark_mode {
        (
            Rgba::new(43, 43, 46, 244),
            Rgba::new(36, 36, 38, 246),
            Rgba::new(31, 31, 34, 248),
            Rgba::new(255, 255, 255, 26),
            Rgba::new(255, 255, 255, 16),
            Rgba::new(255, 255, 255, 18),
            Rgba::from_hex(0xFFFFFF),
            Rgba::from_hex(0x9E9E9E),
            Rgba::new(255, 255, 255, 18),
            Rgba::new(255, 255, 255, 28),
            Rgba::from_hex(0x60CDFF),
            Rgba::from_hex(0x000000),
            Rgba::new(96, 205, 255, 26),
        )
    } else {
        (
            Rgba::new(245, 247, 250, 246),
            Rgba::new(238, 241, 246, 248),
            Rgba::new(233, 237, 243, 250),
            Rgba::new(0, 0, 0, 28),
            Rgba::new(255, 255, 255, 150),
            Rgba::new(0, 0, 0, 16),
            Rgba::from_hex(0x1A1A1A),
            Rgba::from_hex(0x767676),
            Rgba::new(255, 255, 255, 210),
            Rgba::new(0, 0, 0, 28),
            Rgba::from_hex(0x0067C0),
            Rgba::from_hex(0xFFFFFF),
            Rgba::new(0, 103, 192, 20),
        )
    };

    // 8px SDF rounded Mica floating card with subtle vertical luminosity gradient
    canvas.fill_rounded_vgrad(layout.card, card_radii, card_top, card_bot);

    // Subtle top header band with top-only 8px rounding
    canvas.fill_rounded(layout.header_bar, CornerRadii::top_only(8.0), header_bg);
    canvas.hline(
        layout.card.x + 8,
        layout.card.right() - 8,
        layout.card.y + 1,
        top_highlight,
    );
    canvas.hline(
        layout.card.x + 1,
        layout.card.right() - 1,
        layout.header_bar.bottom(),
        divider_col,
    );

    // Header date ("Monday, December 14") + compact live digital clock beside collapse button
    let short_date = format_short_date(state.year, state.month, state.day);
    let h12 = match state.hour % 12 {
        0 => 12,
        n => n,
    };
    let ampm = if state.hour < 12 { "AM" } else { "PM" };
    let compact_time = format!("{h12}:{:02} {ampm}", state.minute);
    let time_style = TextStyle::regular(11.5);
    let time_w = measure_text_px(&compact_time, time_style);
    let time_right = layout
        .collapse_btn
        .map_or(layout.header_bar.right() - 16, |btn| btn.x - 10);
    let time_x = (time_right - time_w).max(layout.header_bar.x + 16);
    canvas.text(
        layout.header_bar.x + 16,
        layout.header_bar.y + 17,
        &short_date,
        fg,
        TextStyle::regular(13.0),
        (time_x - 8).max(layout.header_bar.x + 16),
    );
    if time_x > layout.header_bar.x + 120 {
        canvas.text(
            time_x,
            layout.header_bar.y + 18,
            &compact_time,
            fg_muted,
            time_style,
            time_right,
        );
    }

    // Collapsible header chevron button (4px WinUI 3 corner)
    if let Some(btn) = layout.collapse_btn {
        let btn_r = CornerRadii::uniform(4.0);
        canvas.fill_rounded(btn, btn_r, ctrl_bg);
        canvas.stroke_rounded(btn, btn_r, 1.0, ctrl_border);
        let dir = if state.calendar_collapsed {
            ChevronDir::Up
        } else {
            ChevronDir::Down
        };
        canvas.draw_chevron(btn, dir, fg);
    }

    // Calendar body (hidden when collapsed)
    if !state.calendar_collapsed {
        let nav_title = match state.view_mode {
            CalendarViewMode::Month => {
                format!("{} {}", month_name(state.view_month), state.view_year)
            }
            CalendarViewMode::Year => format!("{}", state.view_year),
        };
        let nav_style = TextStyle::bold(13.0);
        canvas.text(
            layout.card.x + 18,
            layout.prev_btn.y + 7,
            &nav_title,
            fg,
            nav_style,
            layout.prev_btn.x - 16,
        );
        let title_w = measure_text_px(&nav_title, nav_style);
        let drop_x = (layout.card.x + 18 + title_w + 5).min(layout.prev_btn.x - 14);
        let drop_dir = match state.view_mode {
            CalendarViewMode::Month => ChevronDir::Down,
            CalendarViewMode::Year => ChevronDir::Up,
        };
        canvas.draw_chevron(
            Rect::new(drop_x, layout.prev_btn.y + 8, 12, 12),
            drop_dir,
            fg_muted,
        );

        // Crisp 4px WinUI 3 prev / next button plates + chevrons
        let nav_btn_r = CornerRadii::uniform(4.0);
        for &(btn, dir) in &[
            (layout.prev_btn, ChevronDir::Up),
            (layout.next_btn, ChevronDir::Down),
        ] {
            canvas.fill_rounded(btn, nav_btn_r, ctrl_bg);
            canvas.stroke_rounded(btn, nav_btn_r, 1.0, ctrl_border);
            canvas.draw_chevron(btn, dir, fg);
        }

        match state.view_mode {
            CalendarViewMode::Month => {
                // Weekday row
                const DAYS: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
                for (col, label) in DAYS.iter().enumerate() {
                    let cell_r = grid_cell_rect(layout.weekday_bar, col as i32, 0, 7, 1);
                    canvas.text_centered(cell_r, label, fg, TextStyle::bold(10.5));
                }

                // 7-column calendar with WinUI 3 circular today highlight ring + pill
                let cells = build_month_grid(state);
                for (idx, cell) in cells.iter().enumerate() {
                    let col = (idx % 7) as i32;
                    let row = (idx / 7) as i32;
                    let cell_r = grid_cell_rect(layout.grid_rect, col, row, 7, 6);
                    let cx = cell_r.x as f32 + cell_r.w as f32 * 0.5;
                    let cy = cell_r.y as f32 + cell_r.h as f32 * 0.5;
                    let pill_r = (cell_r.w.min(cell_r.h) as f32 * 0.44).clamp(10.0, 18.0);

                    if cell.is_today && cell.is_selected {
                        // Concentric WinUI 3 today + selected highlight ring
                        canvas.stroke_circle_aa(cx, cy, pill_r, 1.5, accent);
                        canvas.fill_circle_aa(cx, cy, (pill_r - 2.6).max(6.0), accent);
                    } else if cell.is_today {
                        canvas.fill_circle_aa(cx, cy, pill_r, accent);
                    } else if cell.is_selected {
                        canvas.fill_circle_aa(cx, cy, pill_r, sel_tint);
                        canvas.stroke_circle_aa(cx, cy, pill_r, 1.5, accent);
                    }

                    let text_col = if cell.is_today {
                        on_accent
                    } else if cell.is_current_month {
                        fg
                    } else {
                        fg_muted
                    };
                    let style = if cell.is_today {
                        TextStyle::bold(11.5)
                    } else {
                        TextStyle::regular(11.5)
                    };
                    let label = format!("{}", cell.day);
                    canvas.text_centered(cell_r, &label, text_col, style);

                    if state.has_agenda_on(cell.year, cell.month, cell.day) {
                        let dot_col = if cell.is_today { on_accent } else { accent };
                        canvas.fill_circle_aa(cx, cy + pill_r - 3.0, 1.4, dot_col);
                    }
                }
            }
            CalendarViewMode::Year => {
                for m in 1u8..=12 {
                    let idx = (m - 1) as i32;
                    let cell_r = grid_cell_rect(layout.year_grid_rect, idx % 4, idx / 4, 4, 3);
                    let cx = cell_r.x as f32 + cell_r.w as f32 * 0.5;
                    let cy = cell_r.y as f32 + cell_r.h as f32 * 0.5;
                    let pill_r = (cell_r.w.min(cell_r.h) as f32 * 0.42).clamp(16.0, 24.0);
                    let is_this_month = state.view_year == state.year && m == state.month;
                    let is_selected = m == state.view_month;

                    if is_this_month && is_selected {
                        canvas.stroke_circle_aa(cx, cy, pill_r, 1.5, accent);
                        canvas.fill_circle_aa(cx, cy, (pill_r - 2.6).max(12.0), accent);
                    } else if is_this_month {
                        canvas.fill_circle_aa(cx, cy, pill_r, accent);
                    } else if is_selected {
                        canvas.fill_circle_aa(cx, cy, pill_r, sel_tint);
                        canvas.stroke_circle_aa(cx, cy, pill_r, 1.5, accent);
                    }

                    let text_col = if is_this_month { on_accent } else { fg };
                    let style = if is_this_month || is_selected {
                        TextStyle::bold(11.5)
                    } else {
                        TextStyle::regular(11.5)
                    };
                    canvas.text_centered(cell_r, month_short_name(m), text_col, style);
                }
            }
        }
    }

    // Bottom Focus timer bar
    if let Some(footer) = layout.footer_bar {
        canvas.hline(
            layout.card.x + 1,
            layout.card.right() - 1,
            footer.y,
            divider_col,
        );

        let small_r = CornerRadii::uniform(4.0);
        if let Some(minus) = layout.focus_minus_btn {
            canvas.fill_rounded(minus, small_r, ctrl_bg);
            canvas.stroke_rounded(minus, small_r, 1.0, ctrl_border);
            let cy = minus.y as f32 + minus.h as f32 * 0.5;
            canvas.draw_line_aa(
                minus.x as f32 + 9.0,
                cy,
                minus.right() as f32 - 9.0,
                cy,
                1.4,
                fg,
            );
        }

        let mins_label = format!("{} mins", state.focus_minutes);
        let mins_r = Rect::new(layout.card.x + 46, footer.y + 12, 70, 28);
        canvas.text_centered(mins_r, &mins_label, fg, TextStyle::regular(11.5));

        if let Some(plus) = layout.focus_plus_btn {
            canvas.fill_rounded(plus, small_r, ctrl_bg);
            canvas.stroke_rounded(plus, small_r, 1.0, ctrl_border);
            let cx = plus.x as f32 + plus.w as f32 * 0.5;
            let cy = plus.y as f32 + plus.h as f32 * 0.5;
            canvas.draw_line_aa(
                plus.x as f32 + 9.0,
                cy,
                plus.right() as f32 - 9.0,
                cy,
                1.4,
                fg,
            );
            canvas.draw_line_aa(
                cx,
                plus.y as f32 + 9.0,
                cx,
                plus.bottom() as f32 - 9.0,
                1.4,
                fg,
            );
        }

        if let Some(fbtn) = layout.focus_btn {
            let pill_radii = CornerRadii::uniform(fbtn.h as f32 * 0.5);
            let (btn_fill, btn_stroke, btn_fg, label) = if state.focus_active {
                (accent, accent, on_accent, "End focus")
            } else {
                (ctrl_bg, ctrl_border, fg, "Focus")
            };
            canvas.fill_rounded(fbtn, pill_radii, btn_fill);
            canvas.stroke_rounded(fbtn, pill_radii, 1.0, btn_stroke);

            // Crisp filled play triangle or rounded stop square inside the pill
            let ix = fbtn.x as f32 + 16.0;
            let iy = fbtn.y as f32 + fbtn.h as f32 * 0.5;
            if state.focus_active {
                canvas.fill_rounded(
                    Rect::new((ix - 3.5) as i32, (iy - 3.5) as i32, 7, 7),
                    CornerRadii::uniform(1.0),
                    btn_fg,
                );
            } else {
                canvas.fill_triangle_aa(
                    ix - 3.0,
                    iy - 4.2,
                    ix + 4.2,
                    iy,
                    ix - 3.0,
                    iy + 4.2,
                    btn_fg,
                );
            }

            let text_r = Rect::new(fbtn.x + 24, fbtn.y, (fbtn.w - 30).max(0), fbtn.h);
            canvas.text_centered(text_r, label, btn_fg, TextStyle::bold(11.0));
        }
    }

    // Crisp 1px outer card stroke
    canvas.stroke_rounded(layout.card, card_radii, 1.0, border_col);
}

#[inline]
fn grid_cell_rect(grid: Rect, col: i32, row: i32, cols: i32, rows: i32) -> Rect {
    let x0 = grid.x + (col * grid.w) / cols;
    let x1 = grid.x + ((col + 1) * grid.w) / cols;
    let y0 = grid.y + (row * grid.h) / rows;
    let y1 = grid.y + ((row + 1) * grid.h) / rows;
    Rect::new(x0, y0, (x1 - x0).max(0), (y1 - y0).max(0))
}

/// Renders the Clock & Calendar tray flyout for `state` into a newly allocated
/// straight-alpha RGBA32 pixel buffer (`width * height * 4` bytes).
pub fn render_calendar_flyout_rgba32(
    state: &CalendarFlyoutState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    if width == 0 || height == 0 {
        return Vec::new();
    }
    let _smoothing_guard = install_font_smoothing_mode(era_font_smoothing_mode(state.era));
    let mut canvas = Canvas::new(width, height);
    let layout = compute_layout(state, width, height);

    match state.era {
        TrayFlyoutEra::Classic2kXp => render_classic_2k_xp(&mut canvas, state, &layout),
        TrayFlyoutEra::Win7Aero => render_win7_aero(&mut canvas, state, &layout),
        TrayFlyoutEra::Win10Fluent => render_win10_fluent(&mut canvas, state, &layout),
        TrayFlyoutEra::Win11Mica => render_win11_mica(&mut canvas, state, &layout),
    }

    canvas.buf
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel_at(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * w + x) * 4) as usize;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn leap_year_and_days_in_month_rules() {
        assert!(is_leap_year(2000));
        assert!(is_leap_year(2024));
        assert!(is_leap_year(2028));
        assert!(!is_leap_year(1900));
        assert!(!is_leap_year(2026));
        assert!(!is_leap_year(2100));

        assert_eq!(days_in_month(2024, 2), 29);
        assert_eq!(days_in_month(2026, 2), 28);
        assert_eq!(days_in_month(2000, 2), 29);
        assert_eq!(days_in_month(1900, 2), 28);
        assert_eq!(days_in_month(2026, 1), 31);
        assert_eq!(days_in_month(2026, 4), 30);
        assert_eq!(days_in_month(2026, 12), 31);
    }

    #[test]
    fn day_of_week_and_formatting_known_dates() {
        // 2026-12-14 is Monday (1)
        assert_eq!(day_of_week(2026, 12, 14), 1);
        assert_eq!(format_full_date(2026, 12, 14), "Monday, December 14, 2026");
        assert_eq!(format_short_date(2026, 12, 14), "Monday, December 14");

        // 2000-02-29 was Tuesday (2)
        assert_eq!(day_of_week(2000, 2, 29), 2);
        // 2024-02-29 was Thursday (4)
        assert_eq!(day_of_week(2024, 2, 29), 4);
        // 1970-01-01 was Thursday (4)
        assert_eq!(day_of_week(1970, 1, 1), 4);

        assert_eq!(format_time_12h(13, 47, 2), "1:47:02 PM");
        assert_eq!(format_time_12h(0, 5, 9), "12:05:09 AM");
        assert_eq!(format_time_12h(12, 0, 0), "12:00:00 PM");
        assert_eq!(format_time_12h(23, 59, 59), "11:59:59 PM");
    }

    #[test]
    fn month_grid_has_42_cells_and_exact_december_2026_layout() {
        let state = CalendarFlyoutState::new(TrayFlyoutEra::Win11Mica, 2026, 12, 14, 13, 47, 2);
        let grid = build_month_grid(&state);
        assert_eq!(grid.len(), 42);

        // Dec 1, 2026 is Tuesday (index 2), so indices 0..2 are Nov 29, Nov 30.
        assert_eq!((grid[0].month, grid[0].day, grid[0].is_current_month), (11, 29, false));
        assert_eq!((grid[1].month, grid[1].day, grid[1].is_current_month), (11, 30, false));
        assert_eq!((grid[2].month, grid[2].day, grid[2].is_current_month), (12, 1, true));
        // Dec 14 is at index 2 + 13 = 15
        assert!(grid[15].is_today);
        assert!(grid[15].is_selected);
        assert_eq!(grid[15].day, 14);
        // Dec 31 is at index 2 + 30 = 32, followed by Jan 1..Jan 9 2027
        assert_eq!((grid[32].month, grid[32].day, grid[32].is_current_month), (12, 31, true));
        assert_eq!((grid[33].year, grid[33].month, grid[33].day, grid[33].is_current_month), (2027, 1, 1, false));
    }

    #[test]
    fn month_navigation_wraps_years_and_clamps_leap_day() {
        let mut state = CalendarFlyoutState::new(TrayFlyoutEra::Win10Fluent, 2024, 3, 31, 9, 0, 0);
        state.prev_month();
        assert_eq!((state.view_year, state.view_month, state.selected_day), (2024, 2, 29));
        state.prev_month();
        assert_eq!((state.view_year, state.view_month, state.selected_day), (2024, 1, 29));
        state.prev_month();
        assert_eq!((state.view_year, state.view_month, state.selected_day), (2023, 12, 29));
        state.next_month();
        assert_eq!((state.view_year, state.view_month), (2024, 1));
    }

    #[test]
    fn renders_all_four_eras_with_distinct_nonempty_output() {
        let eras = [
            TrayFlyoutEra::Classic2kXp,
            TrayFlyoutEra::Win7Aero,
            TrayFlyoutEra::Win10Fluent,
            TrayFlyoutEra::Win11Mica,
        ];
        let mut buffers = Vec::new();
        for era in eras {
            let (w, h) = era.default_size();
            let state = CalendarFlyoutState::new(era, 2026, 12, 14, 13, 47, 2);
            let buf = render_calendar_flyout_rgba32(&state, w, h);
            assert_eq!(buf.len(), (w * h * 4) as usize);
            let opaque_count = buf.chunks_exact(4).filter(|p| p[3] > 200).count();
            assert!(
                opaque_count > (w * h / 2) as usize,
                "era {era:?} rendered too few visible pixels: {opaque_count}"
            );
            buffers.push((era, buf));
        }

        // Every pair of eras should produce different framebuffers.
        for i in 0..buffers.len() {
            for j in (i + 1)..buffers.len() {
                assert_ne!(
                    buffers[i].1, buffers[j].1,
                    "eras {:?} and {:?} produced identical pixels",
                    buffers[i].0, buffers[j].0
                );
            }
        }
    }

    #[test]
    fn win7_aero_analog_clock_changes_with_live_hands() {
        let (w, h) = TrayFlyoutEra::Win7Aero.default_size();
        let s1 = CalendarFlyoutState::new(TrayFlyoutEra::Win7Aero, 2026, 12, 14, 13, 47, 2);
        let s2 = CalendarFlyoutState::new(TrayFlyoutEra::Win7Aero, 2026, 12, 14, 15, 10, 35);
        let b1 = render_calendar_flyout_rgba32(&s1, w, h);
        let b2 = render_calendar_flyout_rgba32(&s2, w, h);
        assert_ne!(b1, b2, "moving analog clock hands must update rendered pixels");
    }

    #[test]
    fn win11_mica_has_rounded_transparent_corners_and_today_blue_pill() {
        let (w, h) = TrayFlyoutEra::Win11Mica.default_size();
        let state = CalendarFlyoutState::new(TrayFlyoutEra::Win11Mica, 2026, 12, 14, 13, 47, 2);
        let buf = render_calendar_flyout_rgba32(&state, w, h);

        // Outer corner at (0, 0) lies outside the 8px rounded Mica card + shadow.
        assert!(
            pixel_at(&buf, w, 0, 0)[3] < 40,
            "expected transparent/shadow corner outside Win11 Mica card"
        );

        // Verify circular blue pill exists around today's cell (Dec 14, col 1, row 2).
        let layout = compute_layout(&state, w, h);
        let today_cell = grid_cell_rect(layout.grid_rect, 1, 2, 7, 6);
        let mut saw_accent_blue = false;
        for y in today_cell.y..today_cell.bottom() {
            for x in today_cell.x..today_cell.right() {
                let p = pixel_at(&buf, w, x as u32, y as u32);
                if p[2] > 160 && p[0] < 40 {
                    saw_accent_blue = true;
                }
            }
        }
        assert!(saw_accent_blue, "expected Win11 circular accent blue pill on today");
    }

    #[test]
    fn win10_fluent_has_solid_accent_today_and_selected_day_border() {
        let (w, h) = TrayFlyoutEra::Win10Fluent.default_size();
        let mut state = CalendarFlyoutState::new(TrayFlyoutEra::Win10Fluent, 2026, 12, 14, 13, 47, 2);
        state.select_day(20);
        let buf = render_calendar_flyout_rgba32(&state, w, h);
        let layout = compute_layout(&state, w, h);

        // Today is Dec 14 (index 15 -> col 1, row 2); solid accent #0078D7 at tile corner.
        let today_cell = grid_cell_rect(layout.grid_rect, 1, 2, 7, 6);
        let tp = pixel_at(&buf, w, (today_cell.x + 3) as u32, (today_cell.y + 3) as u32);
        assert!(
            tp[2] > 180 && tp[0] < 30,
            "expected solid Win10 accent square on today, got {tp:?}"
        );

        // Selected day is Dec 20 (index 21 -> col 0, row 3); border should be accent blue.
        let sel_cell = grid_cell_rect(layout.grid_rect, 0, 3, 7, 6);
        let sp = pixel_at(&buf, w, (sel_cell.x + 2) as u32, (sel_cell.y + 2) as u32);
        assert!(
            sp[2] > 150 && sp[0] < 40,
            "expected Win10 accent border on selected day, got {sp:?}"
        );
    }

    #[test]
    fn interactive_clicks_navigate_months_select_days_and_toggle_focus() {
        let (w, h) = TrayFlyoutEra::Win11Mica.default_size();
        let mut state = CalendarFlyoutState::new(TrayFlyoutEra::Win11Mica, 2026, 12, 14, 13, 47, 2);
        let layout = compute_layout(&state, w, h);

        // Click next month -> Jan 2027
        let act = handle_click(
            &mut state,
            layout.next_btn.x + layout.next_btn.w / 2,
            layout.next_btn.y + layout.next_btn.h / 2,
            w,
            h,
        );
        assert_eq!(act, CalendarClickAction::NextMonth);
        assert_eq!((state.view_year, state.view_month), (2027, 1));

        // Click prev month -> back to Dec 2026
        let act = handle_click(
            &mut state,
            layout.prev_btn.x + layout.prev_btn.w / 2,
            layout.prev_btn.y + layout.prev_btn.h / 2,
            w,
            h,
        );
        assert_eq!(act, CalendarClickAction::PrevMonth);
        assert_eq!((state.view_year, state.view_month), (2026, 12));

        // Click Dec 25 (index 2 + 24 = 26 -> col 5, row 3)
        let cell_25 = grid_cell_rect(layout.grid_rect, 5, 3, 7, 6);
        let act = handle_click(
            &mut state,
            cell_25.x + cell_25.w / 2,
            cell_25.y + cell_25.h / 2,
            w,
            h,
        );
        assert_eq!(
            act,
            CalendarClickAction::SelectDay {
                year: 2026,
                month: 12,
                day: 25
            }
        );
        assert_eq!(state.selected_day, 25);

        // Click Focus +15 mins, then toggle Focus on and off
        let plus = layout.focus_plus_btn.expect("Win11 has focus plus button");
        let act = handle_click(&mut state, plus.x + plus.w / 2, plus.y + plus.h / 2, w, h);
        assert_eq!(act, CalendarClickAction::FocusIncrement);
        assert_eq!(state.focus_minutes, 45);

        let fbtn = layout.focus_btn.expect("Win11 has focus button");
        let act = handle_click(&mut state, fbtn.x + fbtn.w / 2, fbtn.y + fbtn.h / 2, w, h);
        assert_eq!(act, CalendarClickAction::ToggleFocus { active: true });
        assert!(state.focus_active);

        let act = handle_click(&mut state, fbtn.x + fbtn.w / 2, fbtn.y + fbtn.h / 2, w, h);
        assert_eq!(act, CalendarClickAction::ToggleFocus { active: false });
        assert!(!state.focus_active);

        // Click collapse button
        let cbtn = layout.collapse_btn.expect("Win11 has collapse button");
        let act = handle_click(&mut state, cbtn.x + cbtn.w / 2, cbtn.y + cbtn.h / 2, w, h);
        assert_eq!(act, CalendarClickAction::ToggleCollapse { collapsed: true });
        assert!(state.calendar_collapsed);
        let collapsed_buf = render_calendar_flyout_rgba32(&state, w, h);
        assert_eq!(collapsed_buf.len(), (w * h * 4) as usize);
    }

    #[test]
    fn win7_settings_link_and_win10_agenda_toggle_clicks() {
        let (w7, h7) = TrayFlyoutEra::Win7Aero.default_size();
        let mut s7 = CalendarFlyoutState::new(TrayFlyoutEra::Win7Aero, 2026, 12, 14, 13, 47, 2);
        let l7 = compute_layout(&s7, w7, h7);
        let link = l7.settings_link.expect("Win7 has settings link");
        let act = handle_click(&mut s7, link.x + link.w / 2, link.y + link.h / 2, w7, h7);
        assert_eq!(act, CalendarClickAction::OpenDateTimeSettings);

        let (w10, h10) = TrayFlyoutEra::Win10Fluent.default_size();
        let mut s10 =
            CalendarFlyoutState::new(TrayFlyoutEra::Win10Fluent, 2026, 12, 14, 13, 47, 2);
        let l10 = compute_layout(&s10, w10, h10);
        let abtn = l10.agenda_btn.expect("Win10 has agenda button");
        let act = handle_click(&mut s10, abtn.x + abtn.w / 2, abtn.y + abtn.h / 2, w10, h10);
        assert_eq!(act, CalendarClickAction::ToggleAgenda { expanded: false });
        assert!(!s10.agenda_expanded);
    }

    #[test]
    fn zero_sized_render_and_click_are_safe() {
        let mut state = CalendarFlyoutState::default();
        assert!(render_calendar_flyout_rgba32(&state, 0, 0).is_empty());
        assert!(render_calendar_flyout_rgba32(&state, 100, 0).is_empty());
        assert_eq!(handle_click(&mut state, 10, 10, 0, 0), CalendarClickAction::None);
    }

    #[test]
    fn era_cleartype_font_smoothing_modes_and_raii_restoration() {
        use crate::ported::text_render::current_font_smoothing_mode;

        assert_eq!(
            era_font_smoothing_mode(TrayFlyoutEra::Classic2kXp),
            WindowsFontSmoothingMode::Aliased1Bit
        );
        assert_eq!(
            era_font_smoothing_mode(TrayFlyoutEra::Win7Aero),
            WindowsFontSmoothingMode::ClearTypeGdiRgb
        );
        assert_eq!(
            era_font_smoothing_mode(TrayFlyoutEra::Win10Fluent),
            WindowsFontSmoothingMode::DirectWriteClearType
        );
        assert_eq!(
            era_font_smoothing_mode(TrayFlyoutEra::Win11Mica),
            WindowsFontSmoothingMode::DirectWriteClearType
        );

        let before = current_font_smoothing_mode();
        for era in [
            TrayFlyoutEra::Classic2kXp,
            TrayFlyoutEra::Win7Aero,
            TrayFlyoutEra::Win10Fluent,
            TrayFlyoutEra::Win11Mica,
        ] {
            let (w, h) = era.default_size();
            let state = CalendarFlyoutState::new(era, 2026, 12, 14, 13, 47, 2);
            let _ = render_calendar_flyout_rgba32(&state, w, h);
            assert_eq!(
                current_font_smoothing_mode(),
                before,
                "font smoothing mode must be restored after rendering {era:?}"
            );
        }
    }

    #[test]
    fn year_view_navigation_and_month_picker_across_eras() {
        for era in [
            TrayFlyoutEra::Win7Aero,
            TrayFlyoutEra::Win10Fluent,
            TrayFlyoutEra::Win11Mica,
        ] {
            let (w, h) = era.default_size();
            let mut state = CalendarFlyoutState::new(era, 2024, 2, 29, 10, 15, 0);
            let month_buf = render_calendar_flyout_rgba32(&state, w, h);
            let layout = compute_layout(&state, w, h);

            // Click nav title to switch to 12-month Year picker.
            let act = handle_click(
                &mut state,
                layout.nav_title_rect.x + layout.nav_title_rect.w / 2,
                layout.nav_title_rect.y + layout.nav_title_rect.h / 2,
                w,
                h,
            );
            assert_eq!(
                act,
                CalendarClickAction::ToggleViewMode {
                    mode: CalendarViewMode::Year
                }
            );
            assert_eq!(state.view_mode, CalendarViewMode::Year);

            let year_buf = render_calendar_flyout_rgba32(&state, w, h);
            assert_ne!(
                month_buf, year_buf,
                "Year view must render distinct 4x3 month grid for {era:?}"
            );

            // Step backward one year (2024-02-29 -> 2023-02-28 leap-day clamp).
            let act = handle_click(
                &mut state,
                layout.prev_btn.x + layout.prev_btn.w / 2,
                layout.prev_btn.y + layout.prev_btn.h / 2,
                w,
                h,
            );
            assert_eq!(act, CalendarClickAction::PrevYear);
            assert_eq!((state.view_year, state.selected_day), (2023, 28));

            // Step forward one year back to 2024.
            let act = handle_click(
                &mut state,
                layout.next_btn.x + layout.next_btn.w / 2,
                layout.next_btn.y + layout.next_btn.h / 2,
                w,
                h,
            );
            assert_eq!(act, CalendarClickAction::NextYear);
            assert_eq!(state.view_year, 2024);

            // Click July (month 7 -> row 1, col 2 in 4x3 grid).
            let jul_cell = grid_cell_rect(layout.year_grid_rect, 2, 1, 4, 3);
            let act = handle_click(
                &mut state,
                jul_cell.x + jul_cell.w / 2,
                jul_cell.y + jul_cell.h / 2,
                w,
                h,
            );
            assert_eq!(
                act,
                CalendarClickAction::SelectMonth {
                    year: 2024,
                    month: 7
                }
            );
            assert_eq!(state.view_mode, CalendarViewMode::Month);
            assert_eq!(state.view_month, 7);
        }
    }

    #[test]
    fn today_highlight_ring_renders_for_win7_win10_and_win11() {
        for era in [
            TrayFlyoutEra::Win7Aero,
            TrayFlyoutEra::Win10Fluent,
            TrayFlyoutEra::Win11Mica,
        ] {
            let (w, h) = era.default_size();
            let mut state = CalendarFlyoutState::new(era, 2026, 12, 14, 13, 47, 2);
            let today_selected_buf = render_calendar_flyout_rgba32(&state, w, h);

            state.select_day(20);
            let other_selected_buf = render_calendar_flyout_rgba32(&state, w, h);
            assert_ne!(
                today_selected_buf, other_selected_buf,
                "selecting another day must update highlight ring in {era:?}"
            );

            // Verify today cell (Dec 14 -> col 1, row 2) retains blue accent highlight.
            let layout = compute_layout(&state, w, h);
            let today_cell = grid_cell_rect(layout.grid_rect, 1, 2, 7, 6);
            let mut blue_pixels = 0usize;
            for y in today_cell.y..today_cell.bottom() {
                for x in today_cell.x..today_cell.right() {
                    let p = pixel_at(&other_selected_buf, w, x as u32, y as u32);
                    if p[2] > 170 && p[2] > p[0].saturating_add(40) {
                        blue_pixels += 1;
                    }
                }
            }
            assert!(
                blue_pixels > 20,
                "expected crisp today highlight ring in {era:?}, found {blue_pixels} blue pixels"
            );
        }
    }

    #[test]
    fn win10_agenda_pane_renders_empty_prompt_and_scheduled_events() {
        let (w, h) = TrayFlyoutEra::Win10Fluent.default_size();
        let mut state = CalendarFlyoutState::new(TrayFlyoutEra::Win10Fluent, 2026, 12, 14, 13, 47, 2);
        let empty_buf = render_calendar_flyout_rgba32(&state, w, h);

        state.add_agenda_item(AgendaItem::new(
            2026,
            12,
            14,
            "2:00 PM",
            "Kernel design review",
            0xE74856,
        ));
        state.add_agenda_item(AgendaItem::new(
            2026,
            12,
            14,
            "4:30 PM",
            "Ship vibeOS release",
            0x00CC6A,
        ));
        assert_eq!(state.agenda_items_for_selected_day().len(), 2);
        assert!(state.has_agenda_on(2026, 12, 14));
        assert!(!state.has_agenda_on(2026, 12, 15));

        let populated_buf = render_calendar_flyout_rgba32(&state, w, h);
        assert_ne!(
            empty_buf, populated_buf,
            "adding agenda items must update rendered Win10 agenda pane"
        );

        // Verify the red accent bar (#E74856) appears in the footer agenda pane.
        let layout = compute_layout(&state, w, h);
        let footer = layout.footer_bar.expect("Win10 has agenda footer");
        let mut saw_event_accent = false;
        for y in footer.y..footer.bottom() {
            for x in footer.x..footer.right() {
                let p = pixel_at(&populated_buf, w, x as u32, y as u32);
                if p[0] > 210 && p[1] < 90 && p[2] < 100 {
                    saw_event_accent = true;
                }
            }
        }
        assert!(
            saw_event_accent,
            "expected colored 3px left accent strip for scheduled Win10 agenda item"
        );
    }

    #[test]
    fn win11_mica_dark_and_light_modes_render_distinct_cards() {
        let (w, h) = TrayFlyoutEra::Win11Mica.default_size();
        let mut light = CalendarFlyoutState::new(TrayFlyoutEra::Win11Mica, 2026, 12, 14, 13, 47, 2);
        light.dark_mode = false;
        let mut dark = light.clone();
        dark.dark_mode = true;

        let light_buf = render_calendar_flyout_rgba32(&light, w, h);
        let dark_buf = render_calendar_flyout_rgba32(&dark, w, h);
        assert_ne!(light_buf, dark_buf);
        assert!(pixel_at(&dark_buf, w, 0, 0)[3] < 40);
    }

    #[test]
    fn distinct_rgba32_frames_across_all_eras_and_month_nav_visual_diff() {
        let eras = [
            TrayFlyoutEra::Classic2kXp,
            TrayFlyoutEra::Win7Aero,
            TrayFlyoutEra::Win10Fluent,
            TrayFlyoutEra::Win11Mica,
        ];
        let (w, h) = (360u32, 420u32);
        let mut frames = Vec::new();
        for era in eras {
            let mut state = CalendarFlyoutState::new(era, 2026, 12, 14, 13, 47, 2);
            let before = render_calendar_flyout_rgba32(&state, w, h);
            let layout = compute_layout(&state, w, h);
            assert_eq!(
                handle_click(
                    &mut state,
                    layout.next_btn.x + layout.next_btn.w / 2,
                    layout.next_btn.y + layout.next_btn.h / 2,
                    w,
                    h,
                ),
                CalendarClickAction::NextMonth
            );
            assert_eq!((state.view_year, state.view_month), (2027, 1));
            let after_next = render_calendar_flyout_rgba32(&state, w, h);
            assert_ne!(
                before, after_next,
                "clicking next month must visibly update calendar frame for {era:?}"
            );
            assert_eq!(
                handle_click(
                    &mut state,
                    layout.prev_btn.x + layout.prev_btn.w / 2,
                    layout.prev_btn.y + layout.prev_btn.h / 2,
                    w,
                    h,
                ),
                CalendarClickAction::PrevMonth
            );
            assert_eq!((state.view_year, state.view_month), (2026, 12));
            frames.push((era, before));
        }

        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                let diff_px = frames[i]
                    .1
                    .chunks_exact(4)
                    .zip(frames[j].1.chunks_exact(4))
                    .filter(|(a, b)| a != b)
                    .count();
                assert!(
                    diff_px > 1000,
                    "expected distinct RGBA32 frames between {:?} and {:?}, diff_px={diff_px}",
                    frames[i].0,
                    frames[j].0
                );
            }
        }
    }
}
