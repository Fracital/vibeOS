//! Clock & Calendar flyout with exact Gregorian calendar math, agenda events, and Win 11 Focus Session timer.

use super::{Rect, WindowsEdition};

/// Returns `true` if `year` is a leap year in the proleptic Gregorian calendar.
pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Returns the number of days in `(year, month)` where `month` is `1..=12`.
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

/// Returns the day of week for a valid Gregorian date: `0 = Sunday, 1 = Monday, ..., 6 = Saturday`.
/// Uses Tomohiko Sakamoto's algorithm (exact across all Gregorian years).
pub const fn day_of_week(year: i32, month: u8, day: u8) -> u8 {
    const OFFSETS: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let m = if month < 1 {
        1
    } else if month > 12 {
        12
    } else {
        month
    };
    let y = if m < 3 { year - 1 } else { year };
    let w = (y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400)
        + OFFSETS[(m - 1) as usize]
        + day as i32)
        .rem_euclid(7);
    w as u8
}

/// Calendar date (year, month 1..=12, day 1..=31).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct CalendarDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
}

impl CalendarDate {
    pub fn new(year: i32, month: u8, day: u8) -> Self {
        let m = month.clamp(1, 12);
        let d = day.clamp(1, days_in_month(year, m));
        Self {
            year,
            month: m,
            day: d,
        }
    }

    pub const fn weekday(self) -> u8 {
        day_of_week(self.year, self.month, self.day)
    }

    pub const fn month_name(self) -> &'static str {
        month_name(self.month)
    }

    pub fn next_day(self) -> Self {
        let dim = days_in_month(self.year, self.month);
        if self.day < dim {
            Self {
                year: self.year,
                month: self.month,
                day: self.day + 1,
            }
        } else if self.month < 12 {
            Self {
                year: self.year,
                month: self.month + 1,
                day: 1,
            }
        } else {
            Self {
                year: self.year + 1,
                month: 1,
                day: 1,
            }
        }
    }
}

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

/// One cell in the 6x7 (42-cell) Windows calendar month grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarCell {
    pub date: CalendarDate,
    pub in_current_month: bool,
    pub is_today: bool,
    pub is_selected: bool,
    pub has_events: bool,
}

/// Live clock state supporting both digital HH:MM:SS and analog clock hands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockTime {
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub is_24h: bool,
}

impl ClockTime {
    pub fn new(hour: u8, minute: u8, second: u8, is_24h: bool) -> Self {
        Self {
            hour: hour % 24,
            minute: minute % 60,
            second: second % 60,
            is_24h,
        }
    }

    /// Advances the clock by `dt_secs` and returns how many midnight day rollovers occurred.
    pub fn tick_seconds(&mut self, dt_secs: u32) -> u32 {
        let total = u32::from(self.hour) * 3600
            + u32::from(self.minute) * 60
            + u32::from(self.second)
            + dt_secs;
        let days = total / 86_400;
        let rem = total % 86_400;
        self.hour = (rem / 3600) as u8;
        self.minute = ((rem % 3600) / 60) as u8;
        self.second = (rem % 60) as u8;
        days
    }

    /// Formats `HH:MM:SS` (24-hour) or `h:MM:SS AM/PM` (12-hour).
    pub fn format_hms(&self) -> String {
        if self.is_24h {
            format!("{:02}:{:02}:{:02}", self.hour, self.minute, self.second)
        } else {
            let (h12, suffix) = match self.hour {
                0 => (12, "AM"),
                1..=11 => (self.hour, "AM"),
                12 => (12, "PM"),
                _ => (self.hour - 12, "PM"),
            };
            format!("{}:{:02}:{:02} {}", h12, self.minute, self.second, suffix)
        }
    }

    /// Analog clock angles in degrees (`0.0` at 12 o'clock, clockwise).
    pub fn analog_angles_deg(&self) -> (f32, f32, f32) {
        let sec_deg = f32::from(self.second) * 6.0;
        let min_deg = f32::from(self.minute) * 6.0 + f32::from(self.second) * 0.1;
        let hour_deg = f32::from(self.hour % 12) * 30.0 + f32::from(self.minute) * 0.5;
        (hour_deg, min_deg, sec_deg)
    }
}

/// Agenda event displayed in the Win 10/11 Calendar flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgendaEvent {
    pub id: u64,
    pub date: CalendarDate,
    pub start_hour: u8,
    pub start_minute: u8,
    pub duration_minutes: u16,
    pub title: String,
    pub location: String,
}

impl AgendaEvent {
    pub fn new(
        id: u64,
        date: CalendarDate,
        start_hour: u8,
        start_minute: u8,
        duration_minutes: u16,
        title: impl Into<String>,
        location: impl Into<String>,
    ) -> Self {
        Self {
            id,
            date,
            start_hour: start_hour % 24,
            start_minute: start_minute % 60,
            duration_minutes,
            title: title.into(),
            location: location.into(),
        }
    }
}

/// Windows 11 Focus Session duration preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FocusPreset {
    Minutes15,
    Minutes30,
    Minutes45,
    Custom(u32),
}

impl FocusPreset {
    pub const fn minutes(self) -> u32 {
        match self {
            Self::Minutes15 => 15,
            Self::Minutes30 => 30,
            Self::Minutes45 => 45,
            Self::Custom(m) => {
                if m == 0 {
                    1
                } else {
                    m
                }
            }
        }
    }

    pub const fn seconds(self) -> u32 {
        self.minutes().saturating_mul(60)
    }
}

/// Windows 11 Focus Session timer state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FocusSessionStatus {
    #[default]
    Idle,
    Running,
    Paused,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusSessionTimer {
    pub preset: FocusPreset,
    pub total_seconds: u32,
    pub remaining_seconds: u32,
    pub status: FocusSessionStatus,
    pub enable_do_not_disturb: bool,
}

impl Default for FocusSessionTimer {
    fn default() -> Self {
        let preset = FocusPreset::Minutes30;
        let secs = preset.seconds();
        Self {
            preset,
            total_seconds: secs,
            remaining_seconds: secs,
            status: FocusSessionStatus::Idle,
            enable_do_not_disturb: true,
        }
    }
}

impl FocusSessionTimer {
    pub fn select_preset(&mut self, preset: FocusPreset) {
        self.preset = preset;
        let secs = preset.seconds();
        self.total_seconds = secs;
        self.remaining_seconds = secs;
        self.status = FocusSessionStatus::Idle;
    }

    pub fn start(&mut self) {
        if matches!(self.status, FocusSessionStatus::Idle | FocusSessionStatus::Completed) {
            self.total_seconds = self.preset.seconds();
            self.remaining_seconds = self.total_seconds;
        }
        self.status = FocusSessionStatus::Running;
    }

    pub fn pause(&mut self) {
        if self.status == FocusSessionStatus::Running {
            self.status = FocusSessionStatus::Paused;
        }
    }

    pub fn resume(&mut self) {
        if self.status == FocusSessionStatus::Paused {
            self.status = FocusSessionStatus::Running;
        }
    }

    pub fn stop(&mut self) {
        self.status = FocusSessionStatus::Idle;
        self.remaining_seconds = self.preset.seconds();
        self.total_seconds = self.remaining_seconds;
    }

    /// Advances the Focus Session countdown by `dt_secs`. Returns `true` when it reaches `0`.
    pub fn tick(&mut self, dt_secs: u32) -> bool {
        if self.status != FocusSessionStatus::Running {
            return false;
        }
        if dt_secs >= self.remaining_seconds {
            self.remaining_seconds = 0;
            self.status = FocusSessionStatus::Completed;
            return true;
        }
        self.remaining_seconds -= dt_secs;
        false
    }

    pub fn format_remaining(&self) -> String {
        let mins = self.remaining_seconds / 60;
        let secs = self.remaining_seconds % 60;
        format!("{:02}:{:02}", mins, secs)
    }

    pub fn is_dnd_active(&self) -> bool {
        self.status == FocusSessionStatus::Running && self.enable_do_not_disturb
    }
}

/// Clock & Calendar flyout controller.
#[derive(Debug, Clone)]
pub struct ClockCalendarFlyout {
    pub edition: WindowsEdition,
    pub is_open: bool,
    pub today: CalendarDate,
    pub selected_date: CalendarDate,
    pub view_year: i32,
    pub view_month: u8,
    /// `0 = Sunday`, `1 = Monday`.
    pub first_day_of_week: u8,
    pub clock: ClockTime,
    pub events: Vec<AgendaEvent>,
    pub focus_timer: FocusSessionTimer,
    next_event_id: u64,
}

impl ClockCalendarFlyout {
    pub fn new(edition: WindowsEdition, today: CalendarDate, clock: ClockTime) -> Self {
        Self {
            edition,
            is_open: false,
            today,
            selected_date: today,
            view_year: today.year,
            view_month: today.month,
            first_day_of_week: 0,
            clock,
            events: Vec::new(),
            focus_timer: FocusSessionTimer::default(),
            next_event_id: 1,
        }
    }

    pub fn open(&mut self) {
        self.is_open = true;
    }

    pub fn close(&mut self) {
        self.is_open = false;
    }

    pub fn toggle(&mut self) {
        self.is_open = !self.is_open;
    }

    pub fn prev_month(&mut self) {
        if self.view_month == 1 {
            self.view_month = 12;
            self.view_year -= 1;
        } else {
            self.view_month -= 1;
        }
    }

    pub fn next_month(&mut self) {
        if self.view_month == 12 {
            self.view_month = 1;
            self.view_year += 1;
        } else {
            self.view_month += 1;
        }
    }

    pub fn prev_year(&mut self) {
        self.view_year -= 1;
    }

    pub fn next_year(&mut self) {
        self.view_year += 1;
    }

    pub fn go_to_today(&mut self) {
        self.view_year = self.today.year;
        self.view_month = self.today.month;
        self.selected_date = self.today;
    }

    pub fn select_date(&mut self, date: CalendarDate) {
        self.selected_date = date;
        self.view_year = date.year;
        self.view_month = date.month;
    }

    /// Advances live clock and Focus Session timer by `dt_secs`.
    pub fn tick_seconds(&mut self, dt_secs: u32) -> bool {
        let day_rollovers = self.clock.tick_seconds(dt_secs);
        for _ in 0..day_rollovers {
            self.today = self.today.next_day();
        }
        self.focus_timer.tick(dt_secs)
    }

    pub fn add_event(
        &mut self,
        date: CalendarDate,
        start_hour: u8,
        start_minute: u8,
        duration_minutes: u16,
        title: impl Into<String>,
        location: impl Into<String>,
    ) -> u64 {
        let id = self.next_event_id;
        self.next_event_id += 1;
        self.events.push(AgendaEvent::new(
            id,
            date,
            start_hour,
            start_minute,
            duration_minutes,
            title,
            location,
        ));
        id
    }

    pub fn remove_event(&mut self, event_id: u64) -> bool {
        let before = self.events.len();
        self.events.retain(|e| e.id != event_id);
        self.events.len() != before
    }

    pub fn events_for_date(&self, date: CalendarDate) -> Vec<&AgendaEvent> {
        let mut list: Vec<&AgendaEvent> = self.events.iter().filter(|e| e.date == date).collect();
        list.sort_by_key(|e| (e.start_hour, e.start_minute, e.id));
        list
    }

    pub fn events_for_selected_date(&self) -> Vec<&AgendaEvent> {
        self.events_for_date(self.selected_date)
    }

    /// Builds the exact 6x7 (42-cell) Gregorian calendar grid for `(view_year, view_month)`.
    pub fn build_month_grid(&self) -> [CalendarCell; 42] {
        let first_dow = day_of_week(self.view_year, self.view_month, 1);
        let leading = ((first_dow as i32 - self.first_day_of_week as i32).rem_euclid(7)) as u8;

        let (prev_year, prev_month) = if self.view_month == 1 {
            (self.view_year - 1, 12)
        } else {
            (self.view_year, self.view_month - 1)
        };
        let (next_year, next_month) = if self.view_month == 12 {
            (self.view_year + 1, 1)
        } else {
            (self.view_year, self.view_month + 1)
        };

        let prev_dim = days_in_month(prev_year, prev_month);
        let curr_dim = days_in_month(self.view_year, self.view_month);

        let dummy = CalendarCell {
            date: CalendarDate::new(self.view_year, self.view_month, 1),
            in_current_month: false,
            is_today: false,
            is_selected: false,
            has_events: false,
        };
        let mut cells = [dummy; 42];

        for idx in 0..42u8 {
            let (date, in_current_month) = if idx < leading {
                let day = prev_dim - leading + 1 + idx;
                (CalendarDate::new(prev_year, prev_month, day), false)
            } else if idx < leading + curr_dim {
                let day = idx - leading + 1;
                (CalendarDate::new(self.view_year, self.view_month, day), true)
            } else {
                let day = idx - leading - curr_dim + 1;
                (CalendarDate::new(next_year, next_month, day), false)
            };

            let has_events = self.events.iter().any(|e| e.date == date);
            cells[idx as usize] = CalendarCell {
                date,
                in_current_month,
                is_today: date == self.today,
                is_selected: date == self.selected_date,
                has_events,
            };
        }

        cells
    }

    /// Returns whether this edition shows the analog clock face alongside the calendar.
    pub const fn shows_analog_clock(&self) -> bool {
        matches!(
            self.edition,
            WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81
        )
    }

    /// Returns whether this edition displays the Focus Session timer bar at the bottom of the flyout.
    pub const fn shows_focus_session(&self) -> bool {
        self.edition.supports_focus_sessions()
    }

    /// Computes anchored flyout bounding rect near the system tray clock.
    pub fn popup_rect(&self, monitor: Rect, taskbar_rect: Rect) -> Rect {
        let width = 340;
        let height = if self.shows_focus_session() {
            436
        } else if matches!(self.edition, WindowsEdition::Win10) {
            460
        } else {
            280
        };
        let x = (monitor.right() - width - 12).max(monitor.x + 4);
        let y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
            (taskbar_rect.y - height - 12).max(monitor.y + 4)
        } else {
            (taskbar_rect.bottom() + 12).min(monitor.bottom() - height - 4)
        };
        Rect::new(x, y, width, height)
    }
}
