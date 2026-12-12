//! Clean-room 1:1 Windows Explorer hot-path accelerators across Windows 7, 8.1, 10, and 11.
//!
//! Edition profiles, window class lists, registered message names, and hot API xref rankings
//! are derived from IDA Pro 9.5 analysis of `explorer.exe` across all four Windows editions.

pub mod start_hot;
pub mod tray_wnd;

pub use start_hot::{
    DesktopHostState, DesktopIcon, DesktopMetrics, StartButtonState, StartHotController,
    StartLauncherKind, StartMetrics, StartPinnedItem, StartVisibility, VK_ESCAPE, VK_LWIN,
    VK_RWIN,
};
pub use tray_wnd::{
    CoalescedTimer, CoalescedTimerTable, NotifyIconEntry, Rect, ShellTrayData, ShellTrayHost,
    TaskbarButton, TrayDispatchResult, TrayHitTarget, TrayMetrics, TrayWindowNode, TrayWindowRole,
    ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, HSHELL_ACCESSIBILITYSTATE,
    HSHELL_ACTIVATESHELLWINDOW, HSHELL_APPCOMMAND, HSHELL_FLASH, HSHELL_GETMINRECT,
    HSHELL_LANGUAGE, HSHELL_REDRAW, HSHELL_RUDEAPPACTIVATED, HSHELL_TASKMAN,
    HSHELL_WINDOWACTIVATED, HSHELL_WINDOWCREATED, HSHELL_WINDOWDESTROYED, HSHELL_WINDOWREPLACED,
    MSG_SHELLHOOK, MSG_TASKBAR_BUTTON_CREATED, MSG_TASKBAR_CREATED, NIF_GUID, NIF_ICON, NIF_INFO,
    NIF_MESSAGE, NIF_REALTIME, NIF_SHOWTIP, NIF_STATE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY,
    NIM_SETFOCUS, NIM_SETVERSION, SHELLTRAYDATA_APPBAR, SHELLTRAYDATA_NOTIFY_ICON,
    TIMER_ID_ANIMATION_STEP, TIMER_ID_AUTO_HIDE, TIMER_ID_CLOCK_TICK, TIMER_ID_FLASH_BLINK,
    TIMER_ID_THUMBNAIL_HOVER, WM_COPYDATA, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_LBUTTONDOWN,
    WM_LBUTTONUP, WM_MOUSELEAVE, WM_MOUSEMOVE, WM_PAINT, WM_RBUTTONUP, WM_SETTINGCHANGE, WM_SIZE,
    WM_THEMECHANGED, WM_TIMER,
};

/// Supported Windows Explorer editions profiled with IDA Pro 9.5.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerEdition {
    Win7,
    Win81,
    Win10,
    Win11,
}

impl ExplorerEdition {
    pub const ALL: [Self; 4] = [Self::Win7, Self::Win81, Self::Win10, Self::Win11];

    pub const fn profile(self) -> &'static EditionProfile {
        match self {
            Self::Win7 => &PROFILE_WIN7,
            Self::Win81 => &PROFILE_WIN81,
            Self::Win10 => &PROFILE_WIN10,
            Self::Win11 => &PROFILE_WIN11,
        }
    }
}

/// Top imported API entry with IDA Pro 9.5 xref count.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HotApiEntry {
    pub dll: &'static str,
    pub api: &'static str,
    pub ida_xrefs: u32,
}

/// IDA Pro 9.5 verified Explorer binary profile for a Windows edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EditionProfile {
    pub edition: ExplorerEdition,
    pub binary_size_bytes: u32,
    pub ida_function_count: u32,
    pub import_module_count: u16,
    pub window_classes: &'static [&'static str],
    pub registered_messages: &'static [&'static str],
    pub top_hot_apis: &'static [HotApiEntry],
    pub uses_api_sets: bool,
    pub uses_dcomp: bool,
    pub uses_dpi_metrics: bool,
    pub centered_taskbar_default: bool,
    pub default_taskbar_height_96dpi: i32,
}

pub const REGISTERED_SHELL_MESSAGES: &[&str] = &[
    "TaskbarCreated",
    "TaskbarButtonCreated",
    "SHELLHOOK",
];

pub const PROFILE_WIN7: EditionProfile = EditionProfile {
    edition: ExplorerEdition::Win7,
    binary_size_bytes: 2_613_248,
    ida_function_count: 4_184,
    import_module_count: 28,
    window_classes: &[
        "Shell_TrayWnd",
        "TrayNotifyWnd",
        "MSTaskSwWClass",
        "MSTaskListWClass",
        "TrayClockWClass",
        "TrayShowDesktopButtonWClass",
        "DV2ControlHost",
        "Progman",
        "SysPager",
        "ToolbarWindow32",
        "NotifyIconOverflowWindow",
        "TaskListThumbnailWnd",
    ],
    registered_messages: REGISTERED_SHELL_MESSAGES,
    top_hot_apis: &[
        HotApiEntry { dll: "user32", api: "SendMessageW", ida_xrefs: 960 },
        HotApiEntry { dll: "ole32", api: "CoTaskMemFree", ida_xrefs: 272 },
        HotApiEntry { dll: "user32", api: "GetSystemMetrics", ida_xrefs: 236 },
        HotApiEntry { dll: "shell32", api: "ILFree", ida_xrefs: 215 },
        HotApiEntry { dll: "user32", api: "KillTimer", ida_xrefs: 204 },
        HotApiEntry { dll: "ole32", api: "CoCreateInstance", ida_xrefs: 192 },
        HotApiEntry { dll: "user32", api: "GetWindowRect", ida_xrefs: 182 },
        HotApiEntry { dll: "user32", api: "PostMessageW", ida_xrefs: 170 },
        HotApiEntry { dll: "user32", api: "PtInRect", ida_xrefs: 122 },
        HotApiEntry { dll: "user32", api: "InvalidateRect", ida_xrefs: 122 },
        HotApiEntry { dll: "user32", api: "SetTimer", ida_xrefs: 116 },
        HotApiEntry { dll: "uxtheme", api: "DrawThemeBackground", ida_xrefs: 73 },
        HotApiEntry { dll: "uxtheme", api: "BeginBufferedPaint", ida_xrefs: 22 },
        HotApiEntry { dll: "dwmapi", api: "DwmEnableBlurBehindWindow", ida_xrefs: 12 },
    ],
    uses_api_sets: false,
    uses_dcomp: false,
    uses_dpi_metrics: false,
    centered_taskbar_default: false,
    default_taskbar_height_96dpi: 40,
};

pub const PROFILE_WIN81: EditionProfile = EditionProfile {
    edition: ExplorerEdition::Win81,
    binary_size_bytes: 2_207_488,
    ida_function_count: 4_842,
    import_module_count: 91,
    window_classes: &[
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "TrayNotifyWnd",
        "MSTaskSwWClass",
        "MSTaskListWClass",
        "TrayClockWClass",
        "TrayShowDesktopButtonWClass",
        "TrayInputIndicatorWClass",
        "Start",
        "DV2ControlHost",
        "ImmersiveLauncher",
        "Progman",
        "SysPager",
        "ToolbarWindow32",
        "NotifyIconOverflowWindow",
        "TaskListThumbnailWnd",
    ],
    registered_messages: REGISTERED_SHELL_MESSAGES,
    top_hot_apis: &[
        HotApiEntry { dll: "user32", api: "SendMessageW", ida_xrefs: 872 },
        HotApiEntry { dll: "user32", api: "GetSystemMetrics", ida_xrefs: 278 },
        HotApiEntry { dll: "api-ms-win-core-com-l1-1-1", api: "CoTaskMemFree", ida_xrefs: 203 },
        HotApiEntry { dll: "user32", api: "PostMessageW", ida_xrefs: 192 },
        HotApiEntry { dll: "user32", api: "GetWindowRect", ida_xrefs: 188 },
        HotApiEntry { dll: "user32", api: "KillTimer", ida_xrefs: 144 },
        HotApiEntry { dll: "user32", api: "PtInRect", ida_xrefs: 138 },
        HotApiEntry { dll: "user32", api: "InvalidateRect", ida_xrefs: 128 },
        HotApiEntry { dll: "user32", api: "SetTimer", ida_xrefs: 76 },
        HotApiEntry { dll: "uxtheme", api: "DrawThemeBackground", ida_xrefs: 66 },
        HotApiEntry { dll: "dwmapi", api: "DwmSetWindowAttribute", ida_xrefs: 42 },
        HotApiEntry { dll: "uxtheme", api: "BeginBufferedPaint", ida_xrefs: 30 },
    ],
    uses_api_sets: true,
    uses_dcomp: true,
    uses_dpi_metrics: false,
    centered_taskbar_default: false,
    default_taskbar_height_96dpi: 40,
};

pub const PROFILE_WIN10: EditionProfile = EditionProfile {
    edition: ExplorerEdition::Win10,
    binary_size_bytes: 3_888_664,
    ida_function_count: 10_472,
    import_module_count: 171,
    window_classes: &[
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "TrayNotifyWnd",
        "MSTaskSwWClass",
        "MSTaskListWClass",
        "TrayClockWClass",
        "ClockButton",
        "TrayButton",
        "TrayShowDesktopButtonWClass",
        "TrayInputIndicatorWClass",
        "Start",
        "ImmersiveLauncher",
        "Progman",
        "WorkerW",
        "SysPager",
        "ToolbarWindow32",
        "NotifyIconOverflowWindow",
        "TaskListThumbnailWnd",
    ],
    registered_messages: REGISTERED_SHELL_MESSAGES,
    top_hot_apis: &[
        HotApiEntry { dll: "user32", api: "SendMessageW", ida_xrefs: 707 },
        HotApiEntry { dll: "api-ms-win-core-com-l1-1-0", api: "CoTaskMemFree", ida_xrefs: 620 },
        HotApiEntry { dll: "api-ms-win-core-com-l1-1-0", api: "CoCreateInstance", ida_xrefs: 319 },
        HotApiEntry { dll: "gdi32", api: "DeleteObject", ida_xrefs: 262 },
        HotApiEntry { dll: "ext-ms-win-ntuser-draw-l1-1-0", api: "InvalidateRect", ida_xrefs: 230 },
        HotApiEntry { dll: "api-ms-win-shcore-comhelpers-l1-1-0", api: "IUnknown_Set", ida_xrefs: 208 },
        HotApiEntry { dll: "user32", api: "PostMessageW", ida_xrefs: 185 },
        HotApiEntry { dll: "user32", api: "DestroyIcon", ida_xrefs: 184 },
        HotApiEntry { dll: "user32", api: "KillTimer", ida_xrefs: 179 },
        HotApiEntry { dll: "api-ms-win-shcore-taskpool-l1-1-0", api: "SHTaskPoolQueueTask", ida_xrefs: 116 },
        HotApiEntry { dll: "user32", api: "SetTimer", ida_xrefs: 75 },
        HotApiEntry { dll: "dwmapi", api: "DwmSetWindowAttribute", ida_xrefs: 62 },
        HotApiEntry { dll: "uxtheme", api: "BeginBufferedPaint", ida_xrefs: 36 },
    ],
    uses_api_sets: true,
    uses_dcomp: true,
    uses_dpi_metrics: false,
    centered_taskbar_default: false,
    default_taskbar_height_96dpi: 40,
};

pub const PROFILE_WIN11: EditionProfile = EditionProfile {
    edition: ExplorerEdition::Win11,
    binary_size_bytes: 4_433_096,
    ida_function_count: 12_383,
    import_module_count: 190,
    window_classes: &[
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "TrayNotifyWnd",
        "MSTaskSwWClass",
        "MSTaskListWClass",
        "TrayClockWClass",
        "ClockButton",
        "TrayButton",
        "TrayShowDesktopButtonWClass",
        "TrayInputIndicatorWClass",
        "Start",
        "ImmersiveLauncher",
        "StartMenuExperienceHost",
        "Progman",
        "WorkerW",
        "SysPager",
        "ToolbarWindow32",
        "NotifyIconOverflowWindow",
        "TaskListThumbnailWnd",
    ],
    registered_messages: REGISTERED_SHELL_MESSAGES,
    top_hot_apis: &[
        HotApiEntry { dll: "user32", api: "SendMessageW", ida_xrefs: 709 },
        HotApiEntry { dll: "api-ms-win-core-com-l1-1-0", api: "CoTaskMemFree", ida_xrefs: 588 },
        HotApiEntry { dll: "api-ms-win-core-com-l1-1-0", api: "CoCreateInstance", ida_xrefs: 311 },
        HotApiEntry { dll: "ext-ms-win-ntuser-draw-l1-1-0", api: "InvalidateRect", ida_xrefs: 231 },
        HotApiEntry { dll: "gdi32", api: "DeleteObject", ida_xrefs: 204 },
        HotApiEntry { dll: "user32", api: "PostMessageW", ida_xrefs: 193 },
        HotApiEntry { dll: "user32", api: "KillTimer", ida_xrefs: 181 },
        HotApiEntry { dll: "api-ms-win-shcore-taskpool-l1-1-0", api: "SHTaskPoolQueueTask", ida_xrefs: 123 },
        HotApiEntry { dll: "user32", api: "SetTimer", ida_xrefs: 77 },
        HotApiEntry { dll: "dwmapi", api: "DwmSetWindowAttribute", ida_xrefs: 64 },
        HotApiEntry { dll: "user32", api: "GetSystemMetricsForDpi", ida_xrefs: 56 },
        HotApiEntry { dll: "uxtheme", api: "BeginBufferedPaint", ida_xrefs: 36 },
    ],
    uses_api_sets: true,
    uses_dcomp: true,
    uses_dpi_metrics: true,
    centered_taskbar_default: true,
    default_taskbar_height_96dpi: 48,
};

/// Unified Explorer shell accelerator combining `ShellTrayHost`, `StartHotController`,
/// and `DesktopHostState` for a single desktop session.
#[derive(Debug, Clone)]
pub struct ExplorerHotShell {
    pub edition: ExplorerEdition,
    pub tray: ShellTrayHost,
    pub start: StartHotController,
    pub desktop: DesktopHostState,
}

impl ExplorerHotShell {
    pub fn new(edition: ExplorerEdition, screen_width: i32, screen_height: i32, dpi: u32) -> Self {
        let tray = ShellTrayHost::new(edition, screen_width, screen_height, dpi);
        let taskbar_h = tray.taskbar_height();
        let start = StartHotController::new(
            edition,
            screen_width,
            screen_height,
            taskbar_h,
            tray.start_rect(),
            dpi,
        );
        let desktop = DesktopHostState::new(edition, screen_width, screen_height, taskbar_h, dpi);
        Self {
            edition,
            tray,
            start,
            desktop,
        }
    }

    /// Routes a desktop/taskbar left click across Start popup, taskbar, and desktop icon grid.
    pub fn handle_left_click(&mut self, x: i32, y: i32) {
        if self.tray.tray_rect().contains(x, y) {
            let res = self.tray.pointer_click(x, y);
            if res.toggle_start_requested {
                self.start.toggle();
            } else if res.show_desktop_requested {
                self.start.set_visibility(StartVisibility::Closed);
                self.desktop.toggle_show_desktop();
            } else if res.activated_window.is_some() {
                self.start.set_visibility(StartVisibility::Closed);
            }
            return;
        }
        if self.start.visibility != StartVisibility::Closed {
            if self.start.hit_test_pinned(x, y).is_some() {
                self.start.set_visibility(StartVisibility::Closed);
                return;
            }
            self.start.handle_outside_click(x, y);
        }
        let hit_icon = self.desktop.hit_test_icon(x, y);
        self.desktop.select_single(hit_icon);
    }

    /// Handles display resolution or DPI changes across all three Explorer subsystems.
    pub fn handle_display_or_dpi_change(&mut self, screen_width: i32, screen_height: i32, dpi: u32) {
        self.tray.screen_width = screen_width.max(320);
        self.tray.screen_height = screen_height.max(240);
        self.tray.dpi = dpi.max(96);
        self.tray.relayout();
        let taskbar_h = self.tray.taskbar_height();
        self.start.update_geometry(
            self.tray.screen_width,
            self.tray.screen_height,
            taskbar_h,
            self.tray.start_rect(),
            self.tray.dpi,
        );
        self.desktop.update_work_area(
            self.tray.screen_width,
            self.tray.screen_height,
            taskbar_h,
            self.tray.dpi,
        );
    }

    /// Collects all pending dirty rectangles across tray, Start, and desktop subsystems.
    pub fn drain_all_dirty_rects(&mut self) -> Vec<Rect> {
        let mut all = self.tray.take_dirty_rects();
        all.extend(self.start.take_dirty_rects());
        all.extend(self.desktop.take_dirty_rects());
        all
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edition_profiles_match_ida_catalog() {
        for edition in ExplorerEdition::ALL {
            let p = edition.profile();
            assert_eq!(p.edition, edition);
            assert!(p.ida_function_count > 4_000);
            assert!(p.window_classes.contains(&"Shell_TrayWnd"));
            assert!(p.window_classes.contains(&"TrayNotifyWnd"));
            assert!(p.window_classes.contains(&"MSTaskSwWClass"));
            assert!(p.window_classes.contains(&"MSTaskListWClass"));
            assert!(p.window_classes.contains(&"TrayClockWClass"));
            assert!(p.window_classes.contains(&"TrayShowDesktopButtonWClass"));
            assert!(p.window_classes.contains(&"Progman"));
            assert_eq!(p.registered_messages, REGISTERED_SHELL_MESSAGES);
            assert!(!p.top_hot_apis.is_empty());
        }
        assert!(PROFILE_WIN7.window_classes.contains(&"DV2ControlHost"));
        assert!(PROFILE_WIN81.window_classes.contains(&"ImmersiveLauncher"));
        assert!(PROFILE_WIN10.window_classes.contains(&"ClockButton"));
        assert!(PROFILE_WIN11.window_classes.contains(&"StartMenuExperienceHost"));
        assert!(PROFILE_WIN11.centered_taskbar_default);
        assert_eq!(PROFILE_WIN11.default_taskbar_height_96dpi, 48);
    }

    #[test]
    fn copydata_suppresses_nif_info_balloons_without_redraw() {
        let mut tray = ShellTrayHost::new(ExplorerEdition::Win10, 1920, 1080, 96);
        let mut add = ShellTrayData::notify_icon(NIM_ADD, 0x1001, 1, NIF_ICON | NIF_TIP);
        add.icon_handle = 0xAA;
        add.tip = String::from("Network");
        let r1 = tray.handle_copydata(&add);
        assert!(r1.handled && r1.dirty_rect_added);
        assert_eq!(tray.notify_icons.len(), 1);
        let _ = tray.take_dirty_rects();

        // Balloon-only NIF_INFO update must be suppressed with zero dirty rects.
        let mut balloon = ShellTrayData::notify_icon(NIM_MODIFY, 0x1001, 1, NIF_INFO);
        balloon.info_title = String::from("Update");
        balloon.info_text = String::from("Noisy balloon");
        let r2 = tray.handle_copydata(&balloon);
        assert!(r2.handled);
        assert!(!r2.dirty_rect_added);
        assert_eq!(tray.metrics.suppressed_balloons, 1);
        assert!(tray.take_dirty_rects().is_empty());

        // Delete removes icon and emits dirty rect.
        let del = ShellTrayData::notify_icon(NIM_DELETE, 0x1001, 1, 0);
        let r3 = tray.handle_copydata(&del);
        assert!(r3.handled && r3.dirty_rect_added);
        assert!(tray.notify_icons.is_empty());
    }

    #[test]
    fn shellhook_and_o1_taskbar_hit_test_win7_and_win11() {
        for edition in [ExplorerEdition::Win7, ExplorerEdition::Win11] {
            let mut tray = ShellTrayHost::new(edition, 1920, 1080, 96);
            tray.handle_shellhook(HSHELL_WINDOWCREATED, 0x2001, Some("Notepad"));
            tray.handle_shellhook(HSHELL_WINDOWCREATED, 0x2002, Some("Calculator"));
            tray.handle_shellhook(HSHELL_WINDOWACTIVATED, 0x2002, None);
            assert_eq!(tray.active_hwnd, Some(0x2002));
            assert!(tray.buttons[1].active);

            // Redundant activation must not emit dirty rects.
            let _ = tray.take_dirty_rects();
            let dup = tray.handle_shellhook(HSHELL_WINDOWACTIVATED, 0x2002, None);
            assert!(!dup.dirty_rect_added);
            assert!(tray.metrics.skipped_redundant_redraws >= 1);

            // O(1) hit test on second button center.
            let b1 = tray.buttons[1].rect;
            let hit = tray.hit_test((b1.left + b1.right) / 2, (b1.top + b1.bottom) / 2);
            assert_eq!(hit, TrayHitTarget::TaskButton(0x2002));

            // Flash and destroy lifecycle.
            let flash = tray.handle_shellhook(HSHELL_FLASH, 0x2001, None);
            assert!(flash.dirty_rect_added);
            assert!(tray.buttons[0].flashing);

            let del = tray.handle_shellhook(HSHELL_WINDOWDESTROYED, 0x2002, None);
            assert!(del.dirty_rect_added);
            assert_eq!(tray.buttons.len(), 1);
            assert_eq!(tray.active_hwnd, None);
        }
    }

    #[test]
    fn zero_redraw_hover_and_timer_coalescing() {
        let mut tray = ShellTrayHost::new(ExplorerEdition::Win81, 1280, 720, 96);
        let sr = tray.start_rect();
        let cx = (sr.left + sr.right) / 2;
        let cy = (sr.top + sr.bottom) / 2;

        // First move onto Start button emits dirty rect.
        let m1 = tray.pointer_move(cx, cy);
        assert!(m1.dirty_rect_added);
        // Second move inside same Start button skips redraw.
        let m2 = tray.pointer_move(cx + 1, cy);
        assert!(!m2.dirty_rect_added);
        assert!(tray.metrics.skipped_redundant_redraws >= 1);

        // Coalesced timers: animation timer suppressed, duplicate clock interval coalesced.
        assert!(!tray.timers.set_timer(TIMER_ID_ANIMATION_STEP, 16, 100));
        assert_eq!(tray.timers.skipped_animation_timers, 1);
        assert!(tray.timers.set_timer(TIMER_ID_CLOCK_TICK, 1000, 100));
        assert!(!tray.timers.set_timer(TIMER_ID_CLOCK_TICK, 1000, 200));
        assert_eq!(tray.timers.coalesced_updates, 1);

        let _ = tray.take_dirty_rects();
        let fired = tray.advance_time_ms(5000, Some("12:01"));
        assert_eq!(fired, vec![TIMER_ID_CLOCK_TICK]);
        assert_eq!(tray.clock_text, "12:01");
        assert_eq!(tray.take_dirty_rects().len(), 1);

        // Next tick with unchanged minute skips clock redraw.
        let fired2 = tray.advance_time_ms(6000, Some("12:01"));
        assert_eq!(fired2, vec![TIMER_ID_CLOCK_TICK]);
        assert!(tray.take_dirty_rects().is_empty());
    }

    #[test]
    fn start_toggle_and_desktop_grid_o1_integration() {
        let mut shell = ExplorerHotShell::new(ExplorerEdition::Win11, 1920, 1080, 96);
        assert_eq!(
            shell.start.launcher_kind,
            StartLauncherKind::StartMenuExperienceHost
        );
        assert!(shell.desktop.worker_w_hwnd.is_some());

        shell.desktop.add_icon(1, "Recycle Bin", 0, 0, 101);
        shell.desktop.add_icon(2, "This PC", 0, 1, 102);
        let _ = shell.drain_all_dirty_rects();

        // Clicking Start button opens Start instantaneously with zero animation loops.
        let sr = shell.tray.start_rect();
        shell.handle_left_click((sr.left + sr.right) / 2, (sr.top + sr.bottom) / 2);
        assert_eq!(shell.start.visibility, StartVisibility::Open);
        assert_eq!(shell.start.metrics.animation_frames_elided, 12);
        assert!(!shell.drain_all_dirty_rects().is_empty());

        // Clicking desktop icon closes Start and selects only that icon with minimal dirty rect.
        let icon_rect = shell.desktop.icons[1].rect;
        shell.handle_left_click(
            (icon_rect.left + icon_rect.right) / 2,
            (icon_rect.top + icon_rect.bottom) / 2,
        );
        assert_eq!(shell.start.visibility, StartVisibility::Closed);
        assert!(!shell.desktop.icons[0].selected);
        assert!(shell.desktop.icons[1].selected);
        assert_eq!(shell.desktop.metrics.o1_grid_hit_tests, 1);

        // Clicking Show Desktop toggles show_desktop_active.
        let sd = shell.tray.show_desktop_rect();
        shell.handle_left_click((sd.left + sd.right) / 2, (sd.top + sd.bottom) / 2);
        assert!(shell.desktop.show_desktop_active);

        // DPI change updates all three subsystems cleanly.
        shell.handle_display_or_dpi_change(2560, 1440, 144);
        assert_eq!(shell.tray.taskbar_height(), 72);
        assert_eq!(shell.start.dpi, 144);
        assert_eq!(shell.desktop.dpi, 144);
    }
}
