//! Fast-path Windows Explorer taskbar and system tray window hierarchy and message router.
//!
//! Covers `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`, `ReBarWindow32`, `MSTaskSwWClass`,
//! `MSTaskListWClass`, `TrayNotifyWnd`, `SysPager`, `ToolbarWindow32`, `TrayClockWClass`,
//! `TrayShowDesktopButtonWClass`, `TrayInputIndicatorWClass`, `ClockButton`, and `TrayButton`.

use std::collections::HashMap;

use super::ExplorerEdition;

// Win32 window message constants verified across Explorer WndProcs.
pub const WM_SIZE: u32 = 0x0005;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_COPYDATA: u32 = 0x004A;
pub const WM_DISPLAYCHANGE: u32 = 0x007E;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_MOUSELEAVE: u32 = 0x02A3;
pub const WM_DPICHANGED: u32 = 0x02E0;
pub const WM_THEMECHANGED: u32 = 0x031A;

// Registered shell message identifiers (allocated dynamically via RegisterWindowMessageW in Win32).
pub const MSG_TASKBAR_CREATED: u32 = 0xC001;
pub const MSG_TASKBAR_BUTTON_CREATED: u32 = 0xC002;
pub const MSG_SHELLHOOK: u32 = 0xC003;

// SHELLHOOK event codes (wParam of the registered SHELLHOOK message).
pub const HSHELL_WINDOWCREATED: u32 = 1;
pub const HSHELL_WINDOWDESTROYED: u32 = 2;
pub const HSHELL_ACTIVATESHELLWINDOW: u32 = 3;
pub const HSHELL_WINDOWACTIVATED: u32 = 4;
pub const HSHELL_GETMINRECT: u32 = 5;
pub const HSHELL_REDRAW: u32 = 6;
pub const HSHELL_TASKMAN: u32 = 7;
pub const HSHELL_LANGUAGE: u32 = 8;
pub const HSHELL_ACCESSIBILITYSTATE: u32 = 11;
pub const HSHELL_APPCOMMAND: u32 = 12;
pub const HSHELL_WINDOWREPLACED: u32 = 13;
pub const HSHELL_RUDEAPPACTIVATED: u32 = 0x8004;
pub const HSHELL_FLASH: u32 = 0x8006;

// SHELLTRAYDATA / Shell_NotifyIcon constants.
pub const SHELLTRAYDATA_NOTIFY_ICON: u32 = 1;
pub const SHELLTRAYDATA_APPBAR: u32 = 2;

pub const NIM_ADD: u32 = 0;
pub const NIM_MODIFY: u32 = 1;
pub const NIM_DELETE: u32 = 2;
pub const NIM_SETFOCUS: u32 = 3;
pub const NIM_SETVERSION: u32 = 4;

pub const NIF_MESSAGE: u32 = 0x0000_0001;
pub const NIF_ICON: u32 = 0x0000_0002;
pub const NIF_TIP: u32 = 0x0000_0004;
pub const NIF_STATE: u32 = 0x0000_0008;
pub const NIF_INFO: u32 = 0x0000_0010;
pub const NIF_GUID: u32 = 0x0000_0020;
pub const NIF_REALTIME: u32 = 0x0000_0040;
pub const NIF_SHOWTIP: u32 = 0x0000_0080;

// AppBar edge constants.
pub const ABE_LEFT: u32 = 0;
pub const ABE_TOP: u32 = 1;
pub const ABE_RIGHT: u32 = 2;
pub const ABE_BOTTOM: u32 = 3;

// Common Explorer timer IDs used in coalescing.
pub const TIMER_ID_CLOCK_TICK: u32 = 1;
pub const TIMER_ID_AUTO_HIDE: u32 = 2;
pub const TIMER_ID_THUMBNAIL_HOVER: u32 = 3;
pub const TIMER_ID_FLASH_BLINK: u32 = 4;
pub const TIMER_ID_ANIMATION_STEP: u32 = 5;

/// Axis-aligned integer rectangle matching Win32 `RECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }

    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    /// 1:1 equivalent of `user32!PtInRect` (inclusive left/top, exclusive right/bottom).
    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub fn union(self, other: Self) -> Self {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

/// Logical role of a child window inside the Explorer taskbar hierarchy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TrayWindowRole {
    ShellTrayWnd,
    ShellSecondaryTrayWnd,
    StartButton,
    ReBarWindow32,
    MsTaskSwWClass,
    MsTaskListWClass,
    TrayNotifyWnd,
    SysPager,
    ToolbarWindow32,
    TrayInputIndicatorWClass,
    TrayClockWClass,
    ClockButton,
    TrayShowDesktopButtonWClass,
    TrayButton,
}

impl TrayWindowRole {
    pub const fn class_name(self) -> &'static str {
        match self {
            Self::ShellTrayWnd => "Shell_TrayWnd",
            Self::ShellSecondaryTrayWnd => "Shell_SecondaryTrayWnd",
            Self::StartButton => "Start",
            Self::ReBarWindow32 => "ReBarWindow32",
            Self::MsTaskSwWClass => "MSTaskSwWClass",
            Self::MsTaskListWClass => "MSTaskListWClass",
            Self::TrayNotifyWnd => "TrayNotifyWnd",
            Self::SysPager => "SysPager",
            Self::ToolbarWindow32 => "ToolbarWindow32",
            Self::TrayInputIndicatorWClass => "TrayInputIndicatorWClass",
            Self::TrayClockWClass => "TrayClockWClass",
            Self::ClockButton => "ClockButton",
            Self::TrayShowDesktopButtonWClass => "TrayShowDesktopButtonWClass",
            Self::TrayButton => "TrayButton",
        }
    }
}

/// Node in the taskbar window tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayWindowNode {
    pub hwnd: u64,
    pub parent_hwnd: u64,
    pub role: TrayWindowRole,
    pub rect: Rect,
    pub visible: bool,
    pub dpi: u32,
}

/// Decoded `WM_COPYDATA` `SHELLTRAYDATA` payload for `Shell_NotifyIconW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellTrayData {
    pub dw_data: u32,
    pub message: u32,
    pub owner_hwnd: u64,
    pub uid: u32,
    pub flags: u32,
    pub callback_message: u32,
    pub icon_handle: u64,
    pub tip: String,
    pub info_title: String,
    pub info_text: String,
    pub version: u32,
    pub hidden: bool,
}

impl ShellTrayData {
    pub fn notify_icon(message: u32, owner_hwnd: u64, uid: u32, flags: u32) -> Self {
        Self {
            dw_data: SHELLTRAYDATA_NOTIFY_ICON,
            message,
            owner_hwnd,
            uid,
            flags,
            callback_message: 0,
            icon_handle: 0,
            tip: String::new(),
            info_title: String::new(),
            info_text: String::new(),
            version: 4,
            hidden: false,
        }
    }
}

/// Stored system tray notification icon inside `TrayNotifyWnd` / `ToolbarWindow32`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyIconEntry {
    pub owner_hwnd: u64,
    pub uid: u32,
    pub callback_message: u32,
    pub icon_handle: u64,
    pub tip: String,
    pub version: u32,
    pub hidden: bool,
    pub rect: Rect,
}

/// Entry in `MSTaskListWClass` representing a top-level shell window button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarButton {
    pub hwnd: u64,
    pub title: String,
    pub active: bool,
    pub flashing: bool,
    pub minimized: bool,
    pub pinned: bool,
    pub progress_percent: u8,
    pub rect: Rect,
    pub icon_id: u64,
}

/// Coalesced timer entry for `WM_TIMER` fast-path scheduling.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoalescedTimer {
    pub timer_id: u32,
    pub interval_ms: u32,
    pub next_fire_ms: u64,
    pub is_animation: bool,
    pub fire_count: u64,
}

/// Coalescing timer table that eliminates redundant `SetTimer`/`KillTimer` churn.
#[derive(Debug, Clone, Default)]
pub struct CoalescedTimerTable {
    timers: HashMap<u32, CoalescedTimer>,
    pub suppress_animations: bool,
    pub coalesced_updates: u64,
    pub skipped_animation_timers: u64,
}

impl CoalescedTimerTable {
    pub fn new(suppress_animations: bool) -> Self {
        Self {
            timers: HashMap::new(),
            suppress_animations,
            coalesced_updates: 0,
            skipped_animation_timers: 0,
        }
    }

    /// Registers or updates a timer. Identical active intervals are coalesced in O(1).
    pub fn set_timer(&mut self, timer_id: u32, interval_ms: u32, now_ms: u64) -> bool {
        let is_animation = timer_id == TIMER_ID_ANIMATION_STEP || timer_id == TIMER_ID_FLASH_BLINK;
        if self.suppress_animations && is_animation {
            self.skipped_animation_timers += 1;
            return false;
        }
        let clamped_ms = interval_ms.max(10);
        if let Some(existing) = self.timers.get_mut(&timer_id) {
            if existing.interval_ms == clamped_ms {
                self.coalesced_updates += 1;
                return false;
            }
            existing.interval_ms = clamped_ms;
            existing.next_fire_ms = now_ms.saturating_add(u64::from(clamped_ms));
            return true;
        }
        self.timers.insert(
            timer_id,
            CoalescedTimer {
                timer_id,
                interval_ms: clamped_ms,
                next_fire_ms: now_ms.saturating_add(u64::from(clamped_ms)),
                is_animation,
                fire_count: 0,
            },
        );
        true
    }

    pub fn kill_timer(&mut self, timer_id: u32) -> bool {
        self.timers.remove(&timer_id).is_some()
    }

    /// Advances wall time and returns all timer IDs due at `now_ms`, rescheduling each once.
    pub fn advance_time_ms(&mut self, now_ms: u64) -> Vec<u32> {
        let mut fired = Vec::new();
        for timer in self.timers.values_mut() {
            if now_ms >= timer.next_fire_ms {
                timer.fire_count += 1;
                // Advance directly past now_ms so missed ticks coalesce into a single wake-up.
                timer.next_fire_ms = now_ms.saturating_add(u64::from(timer.interval_ms));
                fired.push(timer.timer_id);
            }
        }
        fired.sort_unstable();
        fired
    }

    pub fn active_count(&self) -> usize {
        self.timers.len()
    }
}

/// Hit-test target returned in O(1) by `ShellTrayHost::hit_test`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayHitTarget {
    None,
    StartButton,
    TaskButton(u64),
    NotifyIcon { owner_hwnd: u64, uid: u32 },
    Clock,
    ShowDesktop,
    TrayBackground,
}

/// Result of dispatching a message to `ShellTrayHost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayDispatchResult {
    pub handled: bool,
    pub lresult: isize,
    pub dirty_rect_added: bool,
    pub toggle_start_requested: bool,
    pub show_desktop_requested: bool,
    pub activated_window: Option<u64>,
}

impl TrayDispatchResult {
    pub const fn unhandled() -> Self {
        Self {
            handled: false,
            lresult: 0,
            dirty_rect_added: false,
            toggle_start_requested: false,
            show_desktop_requested: false,
            activated_window: None,
        }
    }

    pub const fn ok(lresult: isize, dirty_rect_added: bool) -> Self {
        Self {
            handled: true,
            lresult,
            dirty_rect_added,
            toggle_start_requested: false,
            show_desktop_requested: false,
            activated_window: None,
        }
    }
}

/// Performance counters for `ShellTrayHost` hot paths.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TrayMetrics {
    pub copydata_handled: u64,
    pub suppressed_balloons: u64,
    pub shellhook_events: u64,
    pub o1_hit_tests: u64,
    pub skipped_redundant_redraws: u64,
    pub dirty_rects_emitted: u64,
    pub timer_ticks_dispatched: u64,
}

/// Fast-path `Shell_TrayWnd` window hierarchy, taskbar layout, and message router.
#[derive(Debug, Clone)]
pub struct ShellTrayHost {
    pub edition: ExplorerEdition,
    pub edge: u32,
    pub dpi: u32,
    pub screen_width: i32,
    pub screen_height: i32,
    pub centered_taskbar: bool,
    pub suppress_balloon_tips: bool,
    pub nodes: Vec<TrayWindowNode>,
    pub buttons: Vec<TaskbarButton>,
    button_index: HashMap<u64, usize>,
    pub notify_icons: Vec<NotifyIconEntry>,
    notify_index: HashMap<(u64, u32), usize>,
    pub timers: CoalescedTimerTable,
    pub hovered_target: TrayHitTarget,
    pub active_hwnd: Option<u64>,
    pub clock_text: String,
    dirty_rects: Vec<Rect>,
    // Cached uniform-slot geometry for O(1) arithmetic hit-testing.
    task_list_rect: Rect,
    task_slot_origin_x: i32,
    task_slot_width: i32,
    task_slot_gap: i32,
    notify_origin_x: i32,
    notify_slot_width: i32,
    start_rect: Rect,
    clock_rect: Rect,
    show_desktop_rect: Rect,
    tray_rect: Rect,
    pub metrics: TrayMetrics,
}

impl ShellTrayHost {
    pub fn new(edition: ExplorerEdition, screen_width: i32, screen_height: i32, dpi: u32) -> Self {
        let mut host = Self {
            edition,
            edge: ABE_BOTTOM,
            dpi: dpi.max(96),
            screen_width: screen_width.max(320),
            screen_height: screen_height.max(240),
            centered_taskbar: matches!(edition, ExplorerEdition::Win11),
            suppress_balloon_tips: true,
            nodes: Vec::with_capacity(12),
            buttons: Vec::new(),
            button_index: HashMap::new(),
            notify_icons: Vec::new(),
            notify_index: HashMap::new(),
            timers: CoalescedTimerTable::new(true),
            hovered_target: TrayHitTarget::None,
            active_hwnd: None,
            clock_text: String::from("12:00"),
            dirty_rects: Vec::new(),
            task_list_rect: Rect::default(),
            task_slot_origin_x: 0,
            task_slot_width: 48,
            task_slot_gap: 4,
            notify_origin_x: 0,
            notify_slot_width: 24,
            start_rect: Rect::default(),
            clock_rect: Rect::default(),
            show_desktop_rect: Rect::default(),
            tray_rect: Rect::default(),
            metrics: TrayMetrics::default(),
        };
        host.rebuild_hierarchy();
        host.relayout();
        host
    }

    pub fn taskbar_height(&self) -> i32 {
        let base = match self.edition {
            ExplorerEdition::Win11 => 48,
            ExplorerEdition::Win7 | ExplorerEdition::Win81 | ExplorerEdition::Win10 => 40,
        };
        (base * self.dpi as i32) / 96
    }

    pub fn tray_rect(&self) -> Rect {
        self.tray_rect
    }

    pub fn start_rect(&self) -> Rect {
        self.start_rect
    }

    pub fn clock_rect(&self) -> Rect {
        self.clock_rect
    }

    pub fn show_desktop_rect(&self) -> Rect {
        self.show_desktop_rect
    }

    pub fn task_list_rect(&self) -> Rect {
        self.task_list_rect
    }

    /// Rebuilds the edition-accurate Explorer taskbar window tree.
    pub fn rebuild_hierarchy(&mut self) {
        self.nodes.clear();
        let tray_hwnd = 0x0001_0010;
        let rebar_hwnd = 0x0001_0020;
        let task_sw_hwnd = 0x0001_0030;
        let notify_hwnd = 0x0001_0040;
        let pager_hwnd = 0x0001_0050;

        let mut push_node = |hwnd: u64, parent_hwnd: u64, role: TrayWindowRole| {
            self.nodes.push(TrayWindowNode {
                hwnd,
                parent_hwnd,
                role,
                rect: Rect::default(),
                visible: true,
                dpi: self.dpi,
            });
        };

        push_node(tray_hwnd, 0, TrayWindowRole::ShellTrayWnd);
        push_node(0x0001_0011, tray_hwnd, TrayWindowRole::StartButton);
        push_node(rebar_hwnd, tray_hwnd, TrayWindowRole::ReBarWindow32);
        push_node(task_sw_hwnd, rebar_hwnd, TrayWindowRole::MsTaskSwWClass);
        push_node(0x0001_0031, task_sw_hwnd, TrayWindowRole::MsTaskListWClass);
        push_node(notify_hwnd, tray_hwnd, TrayWindowRole::TrayNotifyWnd);
        push_node(pager_hwnd, notify_hwnd, TrayWindowRole::SysPager);
        push_node(0x0001_0051, pager_hwnd, TrayWindowRole::ToolbarWindow32);

        if !matches!(self.edition, ExplorerEdition::Win7) {
            push_node(
                0x0001_0052,
                notify_hwnd,
                TrayWindowRole::TrayInputIndicatorWClass,
            );
        }

        match self.edition {
            ExplorerEdition::Win10 | ExplorerEdition::Win11 => {
                push_node(0x0001_0060, notify_hwnd, TrayWindowRole::ClockButton);
                push_node(0x0001_0061, notify_hwnd, TrayWindowRole::TrayClockWClass);
                push_node(0x0001_0062, notify_hwnd, TrayWindowRole::TrayButton);
            }
            ExplorerEdition::Win7 | ExplorerEdition::Win81 => {
                push_node(0x0001_0061, notify_hwnd, TrayWindowRole::TrayClockWClass);
            }
        }

        push_node(
            0x0001_0070,
            notify_hwnd,
            TrayWindowRole::TrayShowDesktopButtonWClass,
        );
    }

    /// Recomputes layout rectangles for the taskbar, Start button, task list, and tray notify area.
    pub fn relayout(&mut self) {
        let h = self.taskbar_height();
        let top = self.screen_height - h;
        let w = self.screen_width;
        self.tray_rect = Rect::new(0, top, w, self.screen_height);

        let scale = |px: i32| (px * self.dpi as i32) / 96;
        let start_w = scale(match self.edition {
            ExplorerEdition::Win7 => 54,
            ExplorerEdition::Win81 | ExplorerEdition::Win10 => 48,
            ExplorerEdition::Win11 => 44,
        });
        let show_desk_w = scale(match self.edition {
            ExplorerEdition::Win7 => 15,
            ExplorerEdition::Win81 | ExplorerEdition::Win10 | ExplorerEdition::Win11 => 8,
        });
        let clock_w = scale(76);
        let notify_slot_w = scale(24);
        self.notify_slot_width = notify_slot_w.max(16);

        let visible_icons = self.notify_icons.iter().filter(|i| !i.hidden).count() as i32;
        let notify_icons_w = visible_icons * self.notify_slot_width;

        self.show_desktop_rect = Rect::new(w - show_desk_w, top, w, self.screen_height);
        self.clock_rect = Rect::new(
            self.show_desktop_rect.left - clock_w,
            top,
            self.show_desktop_rect.left,
            self.screen_height,
        );
        self.notify_origin_x = self.clock_rect.left - notify_icons_w;
        let notify_rect = Rect::new(self.notify_origin_x, top, w, self.screen_height);

        // Update notify icon slots in O(N) only on relayout.
        let mut cursor_x = self.notify_origin_x;
        for icon in &mut self.notify_icons {
            if icon.hidden {
                icon.rect = Rect::default();
            } else {
                icon.rect = Rect::from_xywh(cursor_x, top, self.notify_slot_width, h);
                cursor_x += self.notify_slot_width;
            }
        }

        let slot_w = scale(match self.edition {
            ExplorerEdition::Win7 => 60,
            ExplorerEdition::Win81 | ExplorerEdition::Win10 => 48,
            ExplorerEdition::Win11 => 44,
        });
        let slot_gap = scale(4);
        self.task_slot_width = slot_w.max(24);
        self.task_slot_gap = slot_gap;

        let count = self.buttons.len() as i32;
        let stride = self.task_slot_width + self.task_slot_gap;
        let buttons_total_w = if count > 0 {
            count * stride - self.task_slot_gap
        } else {
            0
        };

        if self.centered_taskbar {
            let group_w = start_w + self.task_slot_gap + buttons_total_w;
            let group_left = ((w - group_w) / 2).max(0).min(
                (self.notify_origin_x - group_w).max(0),
            );
            self.start_rect = Rect::from_xywh(group_left, top, start_w, h);
            self.task_slot_origin_x = self.start_rect.right + self.task_slot_gap;
            self.task_list_rect = Rect::new(
                self.task_slot_origin_x,
                top,
                self.notify_origin_x.max(self.task_slot_origin_x),
                self.screen_height,
            );
        } else {
            self.start_rect = Rect::from_xywh(0, top, start_w, h);
            self.task_slot_origin_x = self.start_rect.right + self.task_slot_gap;
            self.task_list_rect = Rect::new(
                self.task_slot_origin_x,
                top,
                self.notify_origin_x.max(self.task_slot_origin_x),
                self.screen_height,
            );
        }

        // Compress slot width if buttons overflow available task list width.
        let avail_w = self.task_list_rect.width().max(1);
        if count > 0 && buttons_total_w > avail_w {
            let compressed_stride = (avail_w / count).max(16);
            self.task_slot_width = (compressed_stride - self.task_slot_gap).max(12);
        }

        let final_stride = self.task_slot_width + self.task_slot_gap;
        for (i, btn) in self.buttons.iter_mut().enumerate() {
            let bx = self.task_slot_origin_x + (i as i32) * final_stride;
            btn.rect = Rect::from_xywh(bx, top, self.task_slot_width, h);
        }

        // Sync window hierarchy node rects.
        for node in &mut self.nodes {
            node.dpi = self.dpi;
            node.rect = match node.role {
                TrayWindowRole::ShellTrayWnd | TrayWindowRole::ShellSecondaryTrayWnd => {
                    self.tray_rect
                }
                TrayWindowRole::StartButton => self.start_rect,
                TrayWindowRole::ReBarWindow32
                | TrayWindowRole::MsTaskSwWClass
                | TrayWindowRole::MsTaskListWClass => self.task_list_rect,
                TrayWindowRole::TrayNotifyWnd
                | TrayWindowRole::SysPager
                | TrayWindowRole::ToolbarWindow32
                | TrayWindowRole::TrayInputIndicatorWClass
                | TrayWindowRole::TrayButton => notify_rect,
                TrayWindowRole::TrayClockWClass | TrayWindowRole::ClockButton => self.clock_rect,
                TrayWindowRole::TrayShowDesktopButtonWClass => self.show_desktop_rect,
            };
        }
    }

    fn mark_dirty(&mut self, rect: Rect) -> bool {
        if rect.is_empty() {
            return false;
        }
        self.dirty_rects.push(rect);
        self.metrics.dirty_rects_emitted += 1;
        true
    }

    pub fn take_dirty_rects(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.dirty_rects)
    }

    /// O(1) hit-test across Start button, taskbar buttons, tray icons, clock, and show-desktop.
    pub fn hit_test(&mut self, x: i32, y: i32) -> TrayHitTarget {
        self.metrics.o1_hit_tests += 1;
        if !self.tray_rect.contains(x, y) {
            return TrayHitTarget::None;
        }
        if self.start_rect.contains(x, y) {
            return TrayHitTarget::StartButton;
        }
        if self.show_desktop_rect.contains(x, y) {
            return TrayHitTarget::ShowDesktop;
        }
        if self.clock_rect.contains(x, y) {
            return TrayHitTarget::Clock;
        }
        // O(1) arithmetic lookup into MSTaskListWClass uniform slots.
        if x >= self.task_slot_origin_x && x < self.task_list_rect.right && !self.buttons.is_empty()
        {
            let stride = self.task_slot_width + self.task_slot_gap;
            if stride > 0 {
                let rel = x - self.task_slot_origin_x;
                let idx = (rel / stride) as usize;
                let offset_in_slot = rel % stride;
                if idx < self.buttons.len() && offset_in_slot < self.task_slot_width {
                    return TrayHitTarget::TaskButton(self.buttons[idx].hwnd);
                }
            }
        }
        // O(1) arithmetic lookup into visible notify icons.
        if x >= self.notify_origin_x && x < self.clock_rect.left && self.notify_slot_width > 0 {
            let target_slot = ((x - self.notify_origin_x) / self.notify_slot_width) as usize;
            if let Some(icon) = self
                .notify_icons
                .iter()
                .filter(|i| !i.hidden)
                .nth(target_slot)
            {
                return TrayHitTarget::NotifyIcon {
                    owner_hwnd: icon.owner_hwnd,
                    uid: icon.uid,
                };
            }
        }
        TrayHitTarget::TrayBackground
    }

    /// Handles `WM_COPYDATA` `SHELLTRAYDATA` (`Shell_NotifyIconW`) with optional `NIF_INFO` suppression.
    pub fn handle_copydata(&mut self, data: &ShellTrayData) -> TrayDispatchResult {
        if data.dw_data != SHELLTRAYDATA_NOTIFY_ICON {
            return TrayDispatchResult::unhandled();
        }
        self.metrics.copydata_handled += 1;

        let balloon_only = (data.flags & NIF_INFO) != 0
            && (data.flags & (NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_STATE)) == 0;
        if self.suppress_balloon_tips && (data.flags & NIF_INFO) != 0 {
            self.metrics.suppressed_balloons += 1;
            if balloon_only && data.message == NIM_MODIFY {
                self.metrics.skipped_redundant_redraws += 1;
                return TrayDispatchResult::ok(1, false);
            }
        }

        let key = (data.owner_hwnd, data.uid);
        match data.message {
            NIM_ADD => {
                if self.notify_index.contains_key(&key) {
                    return TrayDispatchResult::ok(0, false);
                }
                let idx = self.notify_icons.len();
                self.notify_icons.push(NotifyIconEntry {
                    owner_hwnd: data.owner_hwnd,
                    uid: data.uid,
                    callback_message: if (data.flags & NIF_MESSAGE) != 0 {
                        data.callback_message
                    } else {
                        0
                    },
                    icon_handle: if (data.flags & NIF_ICON) != 0 {
                        data.icon_handle
                    } else {
                        0
                    },
                    tip: if (data.flags & NIF_TIP) != 0 {
                        data.tip.clone()
                    } else {
                        String::new()
                    },
                    version: data.version,
                    hidden: data.hidden,
                    rect: Rect::default(),
                });
                self.notify_index.insert(key, idx);
                self.relayout();
                let dirty = self.mark_dirty(Rect::new(
                    self.notify_origin_x,
                    self.tray_rect.top,
                    self.clock_rect.left,
                    self.tray_rect.bottom,
                ));
                TrayDispatchResult::ok(1, dirty)
            }
            NIM_MODIFY => {
                let Some(&idx) = self.notify_index.get(&key) else {
                    return TrayDispatchResult::ok(0, false);
                };
                let entry = &mut self.notify_icons[idx];
                let mut visual_changed = false;
                let mut layout_changed = false;

                if (data.flags & NIF_MESSAGE) != 0 {
                    entry.callback_message = data.callback_message;
                }
                if (data.flags & NIF_ICON) != 0 && entry.icon_handle != data.icon_handle {
                    entry.icon_handle = data.icon_handle;
                    visual_changed = true;
                }
                if (data.flags & NIF_TIP) != 0 && entry.tip != data.tip {
                    entry.tip = data.tip.clone();
                }
                if (data.flags & NIF_STATE) != 0 && entry.hidden != data.hidden {
                    entry.hidden = data.hidden;
                    layout_changed = true;
                    visual_changed = true;
                }

                let dirty_rect = entry.rect;
                if layout_changed {
                    self.relayout();
                    let dirty = self.mark_dirty(Rect::new(
                        self.notify_origin_x,
                        self.tray_rect.top,
                        self.clock_rect.left,
                        self.tray_rect.bottom,
                    ));
                    TrayDispatchResult::ok(1, dirty)
                } else if visual_changed {
                    let dirty = self.mark_dirty(dirty_rect);
                    TrayDispatchResult::ok(1, dirty)
                } else {
                    self.metrics.skipped_redundant_redraws += 1;
                    TrayDispatchResult::ok(1, false)
                }
            }
            NIM_DELETE => {
                let Some(idx) = self.notify_index.remove(&key) else {
                    return TrayDispatchResult::ok(0, false);
                };
                let old_left = self.notify_origin_x;
                self.notify_icons.remove(idx);
                for (i, icon) in self.notify_icons.iter().enumerate().skip(idx) {
                    self.notify_index.insert((icon.owner_hwnd, icon.uid), i);
                }
                self.relayout();
                let dirty = self.mark_dirty(Rect::new(
                    old_left.min(self.notify_origin_x),
                    self.tray_rect.top,
                    self.clock_rect.left,
                    self.tray_rect.bottom,
                ));
                TrayDispatchResult::ok(1, dirty)
            }
            NIM_SETVERSION => {
                if let Some(&idx) = self.notify_index.get(&key) {
                    self.notify_icons[idx].version = data.version;
                    TrayDispatchResult::ok(1, false)
                } else {
                    TrayDispatchResult::ok(0, false)
                }
            }
            NIM_SETFOCUS => TrayDispatchResult::ok(1, false),
            _ => TrayDispatchResult::unhandled(),
        }
    }

    /// Handles `SHELLHOOK` events (`HSHELL_WINDOWCREATED`, `DESTROYED`, `ACTIVATESHELLWINDOW`, `REDRAW`, `FLASH`).
    pub fn handle_shellhook(
        &mut self,
        code: u32,
        target_hwnd: u64,
        title: Option<&str>,
    ) -> TrayDispatchResult {
        self.metrics.shellhook_events += 1;
        match code {
            HSHELL_WINDOWCREATED => {
                if self.button_index.contains_key(&target_hwnd) {
                    self.metrics.skipped_redundant_redraws += 1;
                    return TrayDispatchResult::ok(1, false);
                }
                let idx = self.buttons.len();
                self.buttons.push(TaskbarButton {
                    hwnd: target_hwnd,
                    title: title.unwrap_or("Window").to_string(),
                    active: false,
                    flashing: false,
                    minimized: false,
                    pinned: false,
                    progress_percent: 0,
                    rect: Rect::default(),
                    icon_id: 0,
                });
                self.button_index.insert(target_hwnd, idx);
                self.relayout();
                let dirty = self.mark_dirty(self.task_list_rect);
                TrayDispatchResult::ok(1, dirty)
            }
            HSHELL_WINDOWDESTROYED => {
                let Some(idx) = self.button_index.remove(&target_hwnd) else {
                    return TrayDispatchResult::ok(0, false);
                };
                self.buttons.remove(idx);
                for (i, btn) in self.buttons.iter().enumerate().skip(idx) {
                    self.button_index.insert(btn.hwnd, i);
                }
                if self.active_hwnd == Some(target_hwnd) {
                    self.active_hwnd = None;
                }
                if self.hovered_target == TrayHitTarget::TaskButton(target_hwnd) {
                    self.hovered_target = TrayHitTarget::None;
                }
                self.relayout();
                let dirty = self.mark_dirty(self.task_list_rect);
                TrayDispatchResult::ok(1, dirty)
            }
            HSHELL_ACTIVATESHELLWINDOW | HSHELL_WINDOWACTIVATED | HSHELL_RUDEAPPACTIVATED => {
                let new_active = if target_hwnd == 0 {
                    None
                } else {
                    Some(target_hwnd)
                };
                if self.active_hwnd == new_active {
                    self.metrics.skipped_redundant_redraws += 1;
                    return TrayDispatchResult::ok(1, false);
                }
                let mut dirty_any = false;
                if let Some(prev) = self.active_hwnd {
                    if let Some(&prev_idx) = self.button_index.get(&prev) {
                        self.buttons[prev_idx].active = false;
                        dirty_any |= self.mark_dirty(self.buttons[prev_idx].rect);
                    }
                }
                self.active_hwnd = new_active;
                if let Some(curr) = new_active {
                    if let Some(&curr_idx) = self.button_index.get(&curr) {
                        self.buttons[curr_idx].active = true;
                        self.buttons[curr_idx].flashing = false;
                        dirty_any |= self.mark_dirty(self.buttons[curr_idx].rect);
                    }
                }
                let mut res = TrayDispatchResult::ok(1, dirty_any);
                res.activated_window = new_active;
                res
            }
            HSHELL_REDRAW => {
                let Some(&idx) = self.button_index.get(&target_hwnd) else {
                    return TrayDispatchResult::ok(0, false);
                };
                let mut changed = false;
                if let Some(new_title) = title {
                    if self.buttons[idx].title != new_title {
                        self.buttons[idx].title = new_title.to_string();
                        changed = true;
                    }
                } else {
                    changed = true;
                }
                if changed {
                    let dirty = self.mark_dirty(self.buttons[idx].rect);
                    TrayDispatchResult::ok(1, dirty)
                } else {
                    self.metrics.skipped_redundant_redraws += 1;
                    TrayDispatchResult::ok(1, false)
                }
            }
            HSHELL_FLASH => {
                let Some(&idx) = self.button_index.get(&target_hwnd) else {
                    return TrayDispatchResult::ok(0, false);
                };
                if self.buttons[idx].flashing {
                    self.metrics.skipped_redundant_redraws += 1;
                    return TrayDispatchResult::ok(1, false);
                }
                self.buttons[idx].flashing = true;
                let dirty = self.mark_dirty(self.buttons[idx].rect);
                TrayDispatchResult::ok(1, dirty)
            }
            _ => TrayDispatchResult::unhandled(),
        }
    }

    fn rect_for_target(&self, target: TrayHitTarget) -> Rect {
        match target {
            TrayHitTarget::StartButton => self.start_rect,
            TrayHitTarget::Clock => self.clock_rect,
            TrayHitTarget::ShowDesktop => self.show_desktop_rect,
            TrayHitTarget::TaskButton(hwnd) => self
                .button_index
                .get(&hwnd)
                .map(|&idx| self.buttons[idx].rect)
                .unwrap_or_default(),
            TrayHitTarget::NotifyIcon { owner_hwnd, uid } => self
                .notify_index
                .get(&(owner_hwnd, uid))
                .map(|&idx| self.notify_icons[idx].rect)
                .unwrap_or_default(),
            TrayHitTarget::None | TrayHitTarget::TrayBackground => Rect::default(),
        }
    }

    /// Zero-redraw pointer hover tracking: only invalidates old/new rects on target change.
    pub fn pointer_move(&mut self, x: i32, y: i32) -> TrayDispatchResult {
        let next = self.hit_test(x, y);
        if next == self.hovered_target {
            self.metrics.skipped_redundant_redraws += 1;
            return TrayDispatchResult::ok(0, false);
        }
        let prev = self.hovered_target;
        self.hovered_target = next;
        let prev_rect = self.rect_for_target(prev);
        let next_rect = self.rect_for_target(next);
        let mut dirty = false;
        dirty |= self.mark_dirty(prev_rect);
        dirty |= self.mark_dirty(next_rect);
        TrayDispatchResult::ok(0, dirty)
    }

    /// Handles a left click at `(x, y)` on the taskbar.
    pub fn pointer_click(&mut self, x: i32, y: i32) -> TrayDispatchResult {
        match self.hit_test(x, y) {
            TrayHitTarget::StartButton => {
                let mut res = TrayDispatchResult::ok(0, self.mark_dirty(self.start_rect));
                res.toggle_start_requested = true;
                res
            }
            TrayHitTarget::ShowDesktop => {
                let mut res = TrayDispatchResult::ok(0, self.mark_dirty(self.show_desktop_rect));
                res.show_desktop_requested = true;
                res
            }
            TrayHitTarget::TaskButton(hwnd) => {
                self.handle_shellhook(HSHELL_WINDOWACTIVATED, hwnd, None)
            }
            TrayHitTarget::Clock => TrayDispatchResult::ok(0, self.mark_dirty(self.clock_rect)),
            TrayHitTarget::NotifyIcon { .. } | TrayHitTarget::TrayBackground => {
                TrayDispatchResult::ok(0, false)
            }
            TrayHitTarget::None => TrayDispatchResult::unhandled(),
        }
    }

    /// Advances coalesced timers and dispatches due `WM_TIMER` ticks.
    pub fn advance_time_ms(&mut self, now_ms: u64, formatted_clock: Option<&str>) -> Vec<u32> {
        let fired = self.timers.advance_time_ms(now_ms);
        for &timer_id in &fired {
            self.metrics.timer_ticks_dispatched += 1;
            if timer_id == TIMER_ID_CLOCK_TICK {
                if let Some(next_clock) = formatted_clock {
                    if self.clock_text != next_clock {
                        self.clock_text = next_clock.to_string();
                        self.mark_dirty(self.clock_rect);
                    } else {
                        self.metrics.skipped_redundant_redraws += 1;
                    }
                }
            }
        }
        fired
    }

    /// Generic Win32 WndProc-style message router for `Shell_TrayWnd`.
    pub fn dispatch_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> TrayDispatchResult {
        match msg {
            WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.pointer_move(x, y)
            }
            WM_MOUSELEAVE => {
                if self.hovered_target == TrayHitTarget::None {
                    self.metrics.skipped_redundant_redraws += 1;
                    return TrayDispatchResult::ok(0, false);
                }
                let prev = self.hovered_target;
                self.hovered_target = TrayHitTarget::None;
                let dirty = self.mark_dirty(self.rect_for_target(prev));
                TrayDispatchResult::ok(0, dirty)
            }
            WM_LBUTTONUP => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.pointer_click(x, y)
            }
            WM_DISPLAYCHANGE => {
                let new_w = (lparam & 0xFFFF) as i32;
                let new_h = ((lparam >> 16) & 0xFFFF) as i32;
                if new_w > 0 && new_h > 0 {
                    self.screen_width = new_w;
                    self.screen_height = new_h;
                    self.relayout();
                    let dirty = self.mark_dirty(self.tray_rect);
                    return TrayDispatchResult::ok(0, dirty);
                }
                TrayDispatchResult::ok(0, false)
            }
            WM_DPICHANGED => {
                let new_dpi = (wparam & 0xFFFF) as u32;
                if new_dpi >= 96 && new_dpi != self.dpi {
                    self.dpi = new_dpi;
                    self.relayout();
                    let dirty = self.mark_dirty(self.tray_rect);
                    return TrayDispatchResult::ok(0, dirty);
                }
                TrayDispatchResult::ok(0, false)
            }
            WM_THEMECHANGED | WM_SETTINGCHANGE => {
                self.relayout();
                let dirty = self.mark_dirty(self.tray_rect);
                TrayDispatchResult::ok(0, dirty)
            }
            MSG_TASKBAR_CREATED => {
                self.notify_icons.clear();
                self.notify_index.clear();
                self.relayout();
                let dirty = self.mark_dirty(self.tray_rect);
                TrayDispatchResult::ok(1, dirty)
            }
            MSG_SHELLHOOK => self.handle_shellhook(wparam as u32, lparam as u64, None),
            WM_TIMER => {
                self.metrics.timer_ticks_dispatched += 1;
                TrayDispatchResult::ok(0, false)
            }
            WM_PAINT => TrayDispatchResult::ok(0, false),
            _ => TrayDispatchResult::unhandled(),
        }
    }
}
