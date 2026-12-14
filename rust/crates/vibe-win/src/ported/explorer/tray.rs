//! 1:1 port of `CTray` (`Shell_TrayWnd`), Start Menu static menu builder,
//! `ReBarWindow32`/`MSTaskSwWClass` task band, `TrayNotifyWnd`, and `TrayClockWClass`
//! from NT 5.1 `shell/explorer/tray.cpp`, `startmnu.cpp`, and `trayclok.cpp`.

use super::rc::{
    self, CSIDL_CONNECTIONS, CSIDL_CONTROLS, CSIDL_DRIVES, CSIDL_PERSONAL, CSIDL_PRINTERS,
    FCIDM_FINDCOMPUTER, FCIDM_FINDFILES, FCIDM_NEXTCTL, FCIDM_REFRESH, IDC_ASYNCSTART, IDC_KBSTART,
    IDC_START, IDM_CASCADE, IDM_CONTROLS, IDM_CSC, IDM_EJECTPC, IDM_EXITWIN, IDM_FAVORITES,
    IDM_FILERUN, IDM_HELPSEARCH, IDM_HORIZTILE, IDM_LOCKTASKBAR, IDM_LOGOFF, IDM_MENU_FIND,
    IDM_MINIMIZEALL, IDM_MINIMIZEALLHOTKEY, IDM_MU_DISCONNECT, IDM_MU_SECURITY, IDM_MYCOMPUTER,
    IDM_MYDOCUMENTS, IDM_NETCONNECT, IDM_NOTIFYCUST, IDM_PRINTERS, IDM_RECENT, IDM_SEP2,
    IDM_SETTIME, IDM_SETTINGS, IDM_SETTINGSASSIST, IDM_SHOWTASKMAN, IDM_TOGGLEDESKTOP,
    IDM_TRAYCONTEXTFIRST, IDM_TRAYPROPERTIES, IDM_UNDO, IDM_VERTTILE, IDSYSPOPUP_STARTMENUPROP,
    IDS_CASCADE, IDS_HIDEDESKTOP, IDS_LOGOFFNOUSER, IDS_MINIMIZEALL, IDS_START, IDS_STARTCLASSIC,
    IDS_TILE, IDS_TURNOFFCOMPUTER, IDS_UNDOTEMPLATE, MenuItemDef, MenuItemKind, TCDM_APPBAR,
    TCDM_NOTIFY, WM_COMMAND, WM_COPYDATA, WM_CREATE, WM_DESTROY, WM_ENDSESSION, WM_NCLBUTTONDBLCLK,
    WM_SIZE, WMTRAY_QUERY_MENU, WMTRAY_QUERY_VIEW, WMTRAY_REGISTERHOTKEY, WMTRAY_SETHOTKEYENABLE,
    WMTRAY_TOGGLEQL, WMTRAY_UNREGISTERHOTKEY,
};

// PORT-REF: explorer.exe:cabinet.h:STICK_LEFT
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum TaskbarEdge {
    Left = 0,
    Top = 1,
    Right = 2,
    Bottom = 3,
}

impl TaskbarEdge {
    // PORT-REF: explorer.exe:tray.cpp:STUCK_HORIZONTAL
    pub fn is_horizontal(self) -> bool {
        matches!(self, Self::Top | Self::Bottom)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TrayRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl TrayRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayFocusTarget {
    StartButton,
    RebarTasks,
    TrayNotify,
    Desktop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowArrangeMode {
    Cascade,
    TileHorizontal,
    TileVertical,
}

/// Side-effect returned by `CTray::_Command` and `CTray::v_WndProc` so callers
/// execute real shell actions with zero fake redirects.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayAction {
    OpenSpecialFolder(u32),
    ShowRunDialog,
    LogoffDialog,
    DisconnectDialog,
    ShutdownDialog,
    EjectPc,
    ToggleDesktop(bool),
    MinimizeAll,
    UndoWindowArrange,
    RunControlPanel(&'static str),
    ShowTrayProperties { customize_notifications: bool },
    TaskbarLockChanged(bool),
    RunTaskManager,
    ArrangeWindows(WindowArrangeMode),
    LaunchHelp(&'static str),
    ShowWindowsSecurity,
    SettingsAssist,
    StartMenuToggled(bool),
    FindFiles,
    FindComputer,
    RefreshStartMenu,
    FocusChanged(TrayFocusTarget),
    QuickLaunchToggled(bool),
    SessionEnded { logoff: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarButton {
    pub hwnd: u32,
    pub title: String,
    pub minimized: bool,
    pub flashing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayNotifyIcon {
    pub owner_hwnd: u32,
    pub uid: u32,
    pub tooltip: String,
    pub hidden: bool,
}

/// `TrayClockWClass` state from `trayclok.cpp`.
// PORT-REF: explorer.exe:trayclok.cpp:CClockCtl
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClockState {
    pub hour: u16,
    pub minute: u16,
    pub time_text: String,
    pub date_text: String,
    pub running: bool,
}

impl ClockState {
    pub fn new(hour: u16, minute: u16, date_text: &str) -> Self {
        let mut s = Self {
            hour,
            minute,
            time_text: String::new(),
            date_text: date_text.to_string(),
            running: true,
        };
        s.recalc_cur_time();
        s
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_RecalcCurTime
    pub fn recalc_cur_time(&mut self) {
        let h12 = match self.hour % 12 {
            0 => 12,
            h => h,
        };
        let suffix = if self.hour < 12 { "AM" } else { "PM" };
        self.time_text = format!("{}:{:02} {}", h12, self.minute % 60, suffix);
    }

    pub fn set_time(&mut self, hour: u16, minute: u16) {
        self.hour = hour % 24;
        self.minute = minute % 60;
        self.recalc_cur_time();
    }
}

/// Policy and user-setting flags checked by `GetStaticStartMenu` (`startmnu.cpp`)
/// and `CTray::BuildContextMenu` (`tray.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuRestrictions {
    pub no_run: bool,
    pub no_sm_help: bool,
    pub no_close: bool,
    pub no_find: bool,
    pub no_recent_docs: bool,
    pub no_favorites: bool,
    pub no_set_taskbar: bool,
    pub no_set_folders: bool,
    pub no_control_panel: bool,
    pub no_network_connections: bool,
    pub no_security: bool,
    pub no_csc: bool,
    pub no_eject_pc: bool,
    pub disable_task_mgr: bool,
    pub no_tray_items_display: bool,
    pub no_auto_tray: bool,
    pub auto_tray_enabled: bool,
    pub size_move_restricted: bool,
    pub remote_session: bool,
    pub show_logoff: bool,
    pub show_eject: bool,
    pub can_shutdown: bool,
}

impl Default for StartMenuRestrictions {
    fn default() -> Self {
        Self {
            no_run: false,
            no_sm_help: false,
            no_close: false,
            no_find: false,
            no_recent_docs: false,
            no_favorites: true,
            no_set_taskbar: false,
            no_set_folders: false,
            no_control_panel: false,
            no_network_connections: false,
            no_security: false,
            no_csc: true,
            no_eject_pc: false,
            disable_task_mgr: false,
            no_tray_items_display: false,
            no_auto_tray: false,
            auto_tray_enabled: true,
            size_move_restricted: false,
            remote_session: false,
            show_logoff: true,
            show_eject: false,
            can_shutdown: true,
        }
    }
}

/// `CTray` (`Shell_TrayWnd`) state machine ported from `shell/explorer/tray.cpp`.
// PORT-REF: explorer.exe:tray.cpp:CTray
#[derive(Debug, Clone)]
pub struct CTray {
    // Window handles for the 5-node taskbar hierarchy.
    pub hwnd_tray: u32,
    pub hwnd_start: u32,
    pub hwnd_rebar: u32,
    pub hwnd_tasks: u32,
    pub hwnd_notify: u32,
    pub hwnd_clock: u32,
    pub hmenu_start: u32,

    // Geometry and docking state.
    pub stuck_place: TaskbarEdge,
    pub client_rect: TrayRect,
    pub start_rect: TrayRect,
    pub rebar_rect: TrayRect,
    pub notify_rect: TrayRect,
    pub clock_rect: TrayRect,
    pub start_width: i32,
    pub start_height: i32,
    pub frame_gap: i32,

    // Taskbar options and live state.
    pub locked: bool,
    pub auto_hide: bool,
    pub auto_hide_hiding: bool,
    pub hide_clock: bool,
    pub quick_launch_visible: bool,
    pub desktop_raised: bool,
    pub start_pushed: bool,
    pub start_menu_open: bool,
    pub start_label: String,
    pub focus: TrayFocusTarget,
    pub undo_enabled: bool,
    pub undo_res_id: u16,
    pub hotkeys_enabled: bool,
    pub registered_hotkeys: Vec<i32>,
    pub logoff_in_progress: bool,

    // Child state.
    pub tasks: Vec<TaskbarButton>,
    pub active_task_hwnd: Option<u32>,
    pub notify_icons: Vec<TrayNotifyIcon>,
    pub show_hidden_icons: bool,
    pub clock: ClockState,
    pub restrictions: StartMenuRestrictions,
    pub last_action: Option<TrayAction>,
}

impl CTray {
    // PORT-REF: explorer.exe:tray.cpp:CTray::_CreateWindows
    pub fn new(width: i32, height: i32, classic_start: bool) -> Self {
        let start_label = rc::load_string(if classic_start {
            IDS_STARTCLASSIC
        } else {
            IDS_START
        })
        .unwrap_or("start")
        .to_string();

        let mut tray = Self {
            hwnd_tray: 0x0001_0001,
            hwnd_start: 0x0001_0002,
            hwnd_rebar: 0x0001_0003,
            hwnd_tasks: 0x0001_0004,
            hwnd_notify: 0x0001_0005,
            hwnd_clock: 0x0001_0006,
            hmenu_start: 0x0002_0001,
            stuck_place: TaskbarEdge::Bottom,
            client_rect: TrayRect::new(0, 0, width.max(0), height.max(0)),
            start_rect: TrayRect::default(),
            rebar_rect: TrayRect::default(),
            notify_rect: TrayRect::default(),
            clock_rect: TrayRect::default(),
            start_width: 98,
            start_height: height.clamp(22, 30),
            frame_gap: 4,
            locked: true,
            auto_hide: false,
            auto_hide_hiding: false,
            hide_clock: false,
            quick_launch_visible: false,
            desktop_raised: false,
            start_pushed: false,
            start_menu_open: false,
            start_label,
            focus: TrayFocusTarget::Desktop,
            undo_enabled: false,
            undo_res_id: 0,
            hotkeys_enabled: true,
            registered_hotkeys: Vec::new(),
            logoff_in_progress: false,
            tasks: Vec::new(),
            active_task_hwnd: None,
            notify_icons: Vec::new(),
            show_hidden_icons: false,
            clock: ClockState::new(12, 0, "Monday, December 14, 2026"),
            restrictions: StartMenuRestrictions::default(),
            last_action: None,
        };
        tray.size_windows();
        tray
    }

    /// Computes child rects for `Button` (Start), `ReBarWindow32`/`MSTaskSwWClass`,
    /// `TrayNotifyWnd`, and `TrayClockWClass` matching `CTray::_GetWindowSizes`.
    // PORT-REF: explorer.exe:tray.cpp:CTray::_GetWindowSizes
    pub fn compute_window_sizes(&self) -> (TrayRect, TrayRect, TrayRect, TrayRect) {
        let rc_client = self.client_rect;
        let visible_icons = self
            .notify_icons
            .iter()
            .filter(|i| self.show_hidden_icons || !i.hidden)
            .count() as i32;
        let clock_w = if self.hide_clock { 0 } else { 64 };
        let notify_w = (visible_icons * 18 + clock_w + 12).min(rc_client.width() / 2);

        if self.stuck_place.is_horizontal() {
            let start_rect = TrayRect::new(
                0,
                0,
                self.start_width.min(rc_client.width()),
                rc_client.height(),
            );
            let notify_left = (rc_client.right - notify_w).max(start_rect.right);
            let notify_rect = TrayRect::new(notify_left, 0, rc_client.right, rc_client.bottom);
            let rebar_left = (start_rect.right + self.frame_gap + 1).min(notify_rect.left);
            let rebar_rect = TrayRect::new(rebar_left, 0, notify_rect.left, rc_client.bottom);
            let clock_rect = if self.hide_clock {
                TrayRect::default()
            } else {
                TrayRect::new(
                    (notify_rect.right - clock_w).max(notify_rect.left),
                    notify_rect.top,
                    notify_rect.right,
                    notify_rect.bottom,
                )
            };
            (start_rect, rebar_rect, notify_rect, clock_rect)
        } else {
            let start_rect = TrayRect::new(
                0,
                0,
                rc_client.width(),
                self.start_height.min(rc_client.height()),
            );
            let notify_h = (if self.hide_clock { 24 } else { 44 } + visible_icons * 18)
                .min(rc_client.height() / 2);
            let notify_top = (rc_client.bottom - notify_h).max(start_rect.bottom);
            let notify_rect = TrayRect::new(0, notify_top, rc_client.right, rc_client.bottom);
            let rebar_top = (start_rect.bottom + self.frame_gap).min(notify_rect.top);
            let rebar_rect = TrayRect::new(0, rebar_top, rc_client.right, notify_rect.top);
            let clock_rect = if self.hide_clock {
                TrayRect::default()
            } else {
                TrayRect::new(
                    notify_rect.left,
                    (notify_rect.bottom - 24).max(notify_rect.top),
                    notify_rect.right,
                    notify_rect.bottom,
                )
            };
            (start_rect, rebar_rect, notify_rect, clock_rect)
        }
    }

    // PORT-REF: explorer.exe:tray.cpp:CTray::SizeWindows
    pub fn size_windows(&mut self) {
        let (start_rect, rebar_rect, notify_rect, clock_rect) = self.compute_window_sizes();
        self.start_rect = start_rect;
        self.rebar_rect = rebar_rect;
        self.notify_rect = notify_rect;
        self.clock_rect = clock_rect;
    }

    pub fn add_task(&mut self, hwnd: u32, title: &str) {
        if let Some(existing) = self.tasks.iter_mut().find(|t| t.hwnd == hwnd) {
            existing.title = title.to_string();
            return;
        }
        self.tasks.push(TaskbarButton {
            hwnd,
            title: title.to_string(),
            minimized: false,
            flashing: false,
        });
        self.active_task_hwnd = Some(hwnd);
    }

    pub fn remove_task(&mut self, hwnd: u32) {
        self.tasks.retain(|t| t.hwnd != hwnd);
        if self.active_task_hwnd == Some(hwnd) {
            self.active_task_hwnd = self.tasks.last().map(|t| t.hwnd);
        }
    }

    pub fn add_notify_icon(&mut self, owner_hwnd: u32, uid: u32, tooltip: &str, hidden: bool) {
        if let Some(existing) = self
            .notify_icons
            .iter_mut()
            .find(|i| i.owner_hwnd == owner_hwnd && i.uid == uid)
        {
            existing.tooltip = tooltip.to_string();
            existing.hidden = hidden;
        } else {
            self.notify_icons.push(TrayNotifyIcon {
                owner_hwnd,
                uid,
                tooltip: tooltip.to_string(),
                hidden,
            });
        }
        self.size_windows();
    }

    pub fn remove_notify_icon(&mut self, owner_hwnd: u32, uid: u32) {
        self.notify_icons
            .retain(|i| !(i.owner_hwnd == owner_hwnd && i.uid == uid));
        self.size_windows();
    }

    pub fn can_tile_any_windows(&self) -> bool {
        self.tasks.iter().any(|t| !t.minimized)
    }

    /// Builds `MENU_TRAYCONTEXT` following `CTray::BuildContextMenu` line-by-line.
    // PORT-REF: explorer.exe:tray.cpp:CTray::BuildContextMenu
    pub fn build_context_menu(&self, include_time: bool) -> Vec<MenuItemDef> {
        let mut items = rc::tray_context_menu_template();

        if include_time {
            if self.restrictions.no_tray_items_display {
                // Position 1 is IDM_NOTIFYCUST in MENU_TRAYCONTEXT.
                if items.len() > 1 {
                    items.remove(1);
                }
            } else {
                let enable_cust =
                    !self.restrictions.no_auto_tray && self.restrictions.auto_tray_enabled;
                set_menu_enabled(&mut items, IDM_NOTIFYCUST, enable_cust);
            }
        } else {
            // Remove separator, IDM_NOTIFYCUST, IDM_SETTIME (positions 2, 1, 0).
            for idx in (0..=2).rev() {
                if idx < items.len() {
                    items.remove(idx);
                }
            }
        }

        // Check/uncheck Lock the Taskbar (checked when !_fCanSizeMove).
        set_menu_checked(&mut items, IDM_LOCKTASKBAR, self.locked);
        let lock_enabled = !self.restrictions.size_move_restricted && self.client_rect.height() > 0;
        set_menu_enabled(&mut items, IDM_LOCKTASKBAR, lock_enabled);

        if !self.undo_enabled || self.undo_res_id == 0 {
            items.retain(|m| m.id() != IDM_UNDO);
        } else {
            let tpl = rc::load_string(IDS_UNDOTEMPLATE).unwrap_or("&Undo %s");
            let cmd_name = rc::load_string(self.undo_res_id).unwrap_or("");
            let formatted = tpl.replace("%s", cmd_name);
            set_menu_text(&mut items, IDM_UNDO, &formatted);
        }

        if self.desktop_raised {
            if let Some(show_open) = rc::load_string(IDS_HIDEDESKTOP) {
                set_menu_text(&mut items, IDM_TOGGLEDESKTOP, show_open);
            }
        }

        if !self.can_tile_any_windows() {
            set_menu_enabled(&mut items, IDM_CASCADE, false);
            set_menu_enabled(&mut items, IDM_HORIZTILE, false);
            set_menu_enabled(&mut items, IDM_VERTTILE, false);
        }

        if self.restrictions.disable_task_mgr {
            set_menu_enabled(&mut items, IDM_SHOWTASKMAN, false);
        }

        items
    }

    /// Builds `MENU_START` following `GetStaticStartMenu` in `startmnu.cpp`.
    // PORT-REF: explorer.exe:startmnu.cpp:GetStaticStartMenu
    pub fn build_static_start_menu(
        &self,
        username: Option<&str>,
        friendly_ui: bool,
    ) -> Vec<MenuItemDef> {
        const CITEMS_MISSING: usize = 4;
        const CITEMS_SETTINGS: usize = 5;

        let mut items = rc::start_menu_template();
        let mut sep2_items_missing = 0usize;

        if self.restrictions.no_run {
            items.retain(|m| m.id() != IDM_FILERUN);
        }

        if self.restrictions.no_sm_help {
            items.retain(|m| m.id() != IDM_HELPSEARCH);
        }

        if self.restrictions.no_csc {
            items.retain(|m| m.id() != IDM_CSC);
            sep2_items_missing += 1;
        }

        if self.restrictions.show_logoff {
            let label = match username {
                Some(name) if !name.is_empty() => format!("&Log Off {}...", name),
                _ => rc::load_string(IDS_LOGOFFNOUSER)
                    .unwrap_or("&Log Off...")
                    .to_string(),
            };
            set_menu_text(&mut items, IDM_LOGOFF, &label);
        } else {
            items.retain(|m| m.id() != IDM_LOGOFF);
            sep2_items_missing += 1;
        }

        let show_shutdown = !self.restrictions.no_close
            && !self.restrictions.remote_session
            && (!friendly_ui || self.restrictions.can_shutdown);

        if !show_shutdown {
            items.retain(|m| m.id() != IDM_EXITWIN);
            sep2_items_missing += 1;
        } else if friendly_ui {
            if self.restrictions.can_shutdown && !self.restrictions.remote_session {
                if let Some(turn_off) = rc::load_string(IDS_TURNOFFCOMPUTER) {
                    set_menu_text(&mut items, IDM_EXITWIN, turn_off);
                }
            } else {
                items.retain(|m| m.id() != IDM_EXITWIN);
                sep2_items_missing += 1;
            }
        }

        if !self.restrictions.remote_session {
            items.retain(|m| m.id() != IDM_MU_DISCONNECT);
            sep2_items_missing += 1;
        }

        if sep2_items_missing >= CITEMS_MISSING {
            items.retain(|m| m.id() != IDM_SEP2);
        }

        let show_eject = self.restrictions.show_eject
            && !self.restrictions.no_eject_pc
            && !self.restrictions.remote_session;
        if !show_eject {
            items.retain(|m| m.id() != IDM_EJECTPC);
        }

        // Settings submenu pruning (startmnu.cpp lines 659-713).
        let mut remove_settings = false;
        if let Some(MenuItemDef {
            kind: MenuItemKind::Popup { children, .. },
        }) = items.iter_mut().find(|m| m.id() == IDM_SETTINGS)
        {
            let mut missing_settings = 0usize;

            if self.restrictions.no_set_taskbar {
                children.retain(|m| m.id() != IDM_TRAYPROPERTIES);
                missing_settings += 1;
            }
            if self.restrictions.no_set_folders || self.restrictions.no_control_panel {
                children.retain(|m| m.id() != IDM_CONTROLS);
                // Remove leading separator left at position 0.
                if matches!(
                    children.first(),
                    Some(MenuItemDef {
                        kind: MenuItemKind::Separator { .. }
                    })
                ) {
                    children.remove(0);
                }
                missing_settings += 1;
            }
            if self.restrictions.no_set_folders {
                children.retain(|m| m.id() != IDM_PRINTERS);
                missing_settings += 1;
            }
            if self.restrictions.no_set_folders || self.restrictions.no_network_connections {
                children.retain(|m| m.id() != IDM_NETCONNECT);
                missing_settings += 1;
            }
            if !self.restrictions.remote_session || self.restrictions.no_security {
                children.retain(|m| m.id() != IDM_MU_SECURITY);
                missing_settings += 1;
            }

            if missing_settings == CITEMS_SETTINGS {
                remove_settings = true;
            }
        }
        if remove_settings {
            items.retain(|m| m.id() != IDM_SETTINGS);
        }

        if self.restrictions.no_find {
            items.retain(|m| m.id() != IDM_MENU_FIND);
        }

        if self.restrictions.no_recent_docs {
            items.retain(|m| m.id() != IDM_RECENT);
        }

        if self.restrictions.no_favorites {
            items.retain(|m| m.id() != IDM_FAVORITES);
        }

        items
    }

    /// Main `Shell_TrayWnd` window procedure ported from `CTray::v_WndProc`.
    // PORT-REF: explorer.exe:tray.cpp:CTray::v_WndProc
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WMTRAY_REGISTERHOTKEY => {
                let id = wparam as i32;
                if !self.registered_hotkeys.contains(&id) {
                    self.registered_hotkeys.push(id);
                }
                1
            }
            WMTRAY_UNREGISTERHOTKEY => {
                let id = wparam as i32;
                self.registered_hotkeys.retain(|&h| h != id);
                1
            }
            WMTRAY_SETHOTKEYENABLE => {
                self.hotkeys_enabled = wparam != 0;
                1
            }
            WMTRAY_QUERY_MENU => self.hmenu_start as isize,
            WMTRAY_QUERY_VIEW => self.hwnd_tasks as isize,
            WMTRAY_TOGGLEQL => {
                self.quick_launch_visible = lparam != 0;
                self.last_action = Some(TrayAction::QuickLaunchToggled(self.quick_launch_visible));
                self.size_windows();
                1
            }
            WM_COPYDATA => match wparam as u32 {
                TCDM_NOTIFY => {
                    self.size_windows();
                    1
                }
                TCDM_APPBAR => 1,
                _ => 0,
            },
            WM_NCLBUTTONDBLCLK => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if self.notify_rect.contains(x, y) {
                    self.command(IDM_SETTIME);
                }
                0
            }
            WM_CREATE => {
                self.size_windows();
                0
            }
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as i16 as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.client_rect = TrayRect::new(0, 0, w.max(0), h.max(0));
                self.size_windows();
                0
            }
            WM_COMMAND => {
                let id_cmd = (wparam & 0xFFFF) as u16;
                self.command(id_cmd);
                0
            }
            WM_ENDSESSION => {
                if wparam != 0 {
                    let logoff = (lparam as u32 & 0x8000_0000) != 0;
                    self.logoff_in_progress = logoff;
                    self.last_action = Some(TrayAction::SessionEnded { logoff });
                }
                0
            }
            WM_DESTROY => {
                self.start_menu_open = false;
                0
            }
            _ => 0,
        }
    }

    /// Context menu command router matching `CTray::ContextMenuInvoke`.
    // PORT-REF: explorer.exe:tray.cpp:CTray::ContextMenuInvoke
    pub fn context_menu_invoke(&mut self, id_cmd: u16) -> Option<TrayAction> {
        if id_cmd == 0 {
            return None;
        }
        if id_cmd >= IDM_TRAYCONTEXTFIRST || id_cmd == IDSYSPOPUP_STARTMENUPROP {
            self.command(id_cmd)
        } else {
            None
        }
    }

    /// Exact `WM_COMMAND` dispatcher ported from `CTray::_Command`.
    // PORT-REF: explorer.exe:tray.cpp:CTray::_Command
    pub fn command(&mut self, id_cmd: u16) -> Option<TrayAction> {
        let action = match id_cmd {
            IDM_CONTROLS => Some(TrayAction::OpenSpecialFolder(CSIDL_CONTROLS)),
            IDM_PRINTERS => Some(TrayAction::OpenSpecialFolder(CSIDL_PRINTERS)),
            IDM_NETCONNECT => Some(TrayAction::OpenSpecialFolder(CSIDL_CONNECTIONS)),
            IDM_MYCOMPUTER => Some(TrayAction::OpenSpecialFolder(CSIDL_DRIVES)),
            IDM_MYDOCUMENTS => Some(TrayAction::OpenSpecialFolder(CSIDL_PERSONAL)),
            IDM_EJECTPC => Some(TrayAction::EjectPc),
            IDM_LOGOFF => Some(TrayAction::LogoffDialog),
            IDM_MU_DISCONNECT => Some(TrayAction::DisconnectDialog),
            IDM_EXITWIN => Some(TrayAction::ShutdownDialog),
            IDM_TOGGLEDESKTOP => {
                self.desktop_raised = !self.desktop_raised;
                for task in &mut self.tasks {
                    task.minimized = self.desktop_raised;
                }
                Some(TrayAction::ToggleDesktop(self.desktop_raised))
            }
            IDM_FILERUN => Some(TrayAction::ShowRunDialog),
            IDM_MINIMIZEALL | IDM_MINIMIZEALLHOTKEY => {
                for task in &mut self.tasks {
                    task.minimized = true;
                }
                self.undo_enabled = true;
                self.undo_res_id = IDS_MINIMIZEALL;
                Some(TrayAction::MinimizeAll)
            }
            IDM_UNDO => {
                if self.undo_enabled {
                    for task in &mut self.tasks {
                        task.minimized = false;
                    }
                    self.undo_enabled = false;
                    self.undo_res_id = 0;
                    Some(TrayAction::UndoWindowArrange)
                } else {
                    None
                }
            }
            IDM_SETTIME => Some(TrayAction::RunControlPanel("timedate.cpl")),
            IDM_NOTIFYCUST => Some(TrayAction::ShowTrayProperties {
                customize_notifications: true,
            }),
            IDM_LOCKTASKBAR => {
                self.locked = !self.locked;
                Some(TrayAction::TaskbarLockChanged(self.locked))
            }
            IDM_SHOWTASKMAN => Some(TrayAction::RunTaskManager),
            IDM_CASCADE | IDM_HORIZTILE | IDM_VERTTILE => {
                if self.can_tile_any_windows() {
                    self.undo_enabled = true;
                    self.undo_res_id = if id_cmd == IDM_CASCADE {
                        IDS_CASCADE
                    } else {
                        IDS_TILE
                    };
                    let mode = match id_cmd {
                        IDM_CASCADE => WindowArrangeMode::Cascade,
                        IDM_HORIZTILE => WindowArrangeMode::TileHorizontal,
                        _ => WindowArrangeMode::TileVertical,
                    };
                    Some(TrayAction::ArrangeWindows(mode))
                } else {
                    None
                }
            }
            IDM_TRAYPROPERTIES | IDSYSPOPUP_STARTMENUPROP => Some(TrayAction::ShowTrayProperties {
                customize_notifications: false,
            }),
            IDM_SETTINGSASSIST => Some(TrayAction::SettingsAssist),
            IDM_HELPSEARCH => Some(TrayAction::LaunchHelp("helpctr.exe -FromStartHelp")),
            IDC_START | IDC_KBSTART | IDC_ASYNCSTART => {
                self.start_menu_open = !self.start_menu_open;
                self.start_pushed = self.start_menu_open;
                if self.start_menu_open {
                    self.focus = TrayFocusTarget::StartButton;
                }
                Some(TrayAction::StartMenuToggled(self.start_menu_open))
            }
            FCIDM_FINDFILES => Some(TrayAction::FindFiles),
            FCIDM_FINDCOMPUTER => Some(TrayAction::FindComputer),
            FCIDM_REFRESH => Some(TrayAction::RefreshStartMenu),
            FCIDM_NEXTCTL => {
                self.focus = match self.focus {
                    TrayFocusTarget::Desktop => TrayFocusTarget::StartButton,
                    TrayFocusTarget::StartButton => TrayFocusTarget::RebarTasks,
                    TrayFocusTarget::RebarTasks => TrayFocusTarget::TrayNotify,
                    TrayFocusTarget::TrayNotify => TrayFocusTarget::Desktop,
                };
                Some(TrayAction::FocusChanged(self.focus))
            }
            IDM_MU_SECURITY => Some(TrayAction::ShowWindowsSecurity),
            _ => None,
        };

        self.last_action = action.clone();
        action
    }
}

fn set_menu_enabled(items: &mut [MenuItemDef], id: u16, enabled_val: bool) {
    for item in items.iter_mut() {
        if let MenuItemKind::Command {
            id: item_id,
            enabled,
            ..
        } = &mut item.kind
        {
            if *item_id == id {
                *enabled = enabled_val;
            }
        }
    }
}

fn set_menu_checked(items: &mut [MenuItemDef], id: u16, checked_val: bool) {
    for item in items.iter_mut() {
        if let MenuItemKind::Command {
            id: item_id,
            checked,
            ..
        } = &mut item.kind
        {
            if *item_id == id {
                *checked = checked_val;
            }
        }
    }
}

fn set_menu_text(items: &mut [MenuItemDef], id: u16, new_text: &str) {
    for item in items.iter_mut() {
        if let MenuItemKind::Command {
            id: item_id, text, ..
        } = &mut item.kind
        {
            if *item_id == id {
                *text = new_text.to_string();
            }
        }
    }
}
