//! Clean-room Win32 Shell and Explorer COM/API layer.
//!
//! Implements faithful Win32 structs, constants, `HRESULT`/`BOOL`/`UINT_PTR` return
//! semantics, and stateful hosts for:
//! - `SHAppBarMessage` (`ABM_*`, `ABE_*`, `APPBARDATA`, `SPI_SETWORKAREA`)
//! - `Shell_NotifyIconW`, `Shell_NotifyIconA`, `Shell_NotifyIconGetRect`
//! - `RegisterShellHookWindow`, `DeregisterShellHookWindow`, `SetTaskmanWindow`,
//!   `SetProgmanWindow`, `GetShellWindow`, `GetTaskmanWindow`
//! - `ITaskbarList`, `ITaskbarList2`, `ITaskbarList3`, `ITaskbarList4`
//! - `IShellBrowser`, `IShellView`, `IFolderView`
//! - `IStartMenuPinnedList`, `ITrayDeskBand`

use std::collections::HashMap;

pub type Hwnd = u64;
pub type Hicon = u64;
pub type Hresult = i32;
pub type Bool = i32;
pub type UintPtr = usize;

pub const FALSE: Bool = 0;
pub const TRUE: Bool = 1;

// Standard Win32 HRESULT values.
pub const S_OK: Hresult = 0x0000_0000;
pub const S_FALSE: Hresult = 0x0000_0001;
pub const E_NOTIMPL: Hresult = 0x8000_4001_u32 as i32;
pub const E_NOINTERFACE: Hresult = 0x8000_4002_u32 as i32;
pub const E_POINTER: Hresult = 0x8000_4003_u32 as i32;
pub const E_FAIL: Hresult = 0x8000_4005_u32 as i32;
pub const E_HANDLE: Hresult = 0x8007_0006_u32 as i32;
pub const E_INVALIDARG: Hresult = 0x8007_0057_u32 as i32;

// SystemParametersInfo workarea action codes.
pub const SPI_SETWORKAREA: u32 = 0x002F;
pub const SPI_GETWORKAREA: u32 = 0x0030;

// SHAppBarMessage command codes.
pub const ABM_NEW: u32 = 0x0000_0000;
pub const ABM_REMOVE: u32 = 0x0000_0001;
pub const ABM_QUERYPOS: u32 = 0x0000_0002;
pub const ABM_SETPOS: u32 = 0x0000_0003;
pub const ABM_GETSTATE: u32 = 0x0000_0004;
pub const ABM_GETTASKBARPOS: u32 = 0x0000_0005;
pub const ABM_ACTIVATE: u32 = 0x0000_0006;
pub const ABM_GETAUTOHIDEBAR: u32 = 0x0000_0007;
pub const ABM_SETAUTOHIDEBAR: u32 = 0x0000_0008;
pub const ABM_WINDOWPOSCHANGED: u32 = 0x0000_0009;
pub const ABM_SETSTATE: u32 = 0x0000_000A;
pub const ABM_GETAUTOHIDEBAREX: u32 = 0x0000_000B;
pub const ABM_SETAUTOHIDEBAREX: u32 = 0x0000_000C;

// AppBar screen edges.
pub const ABE_LEFT: u32 = 0;
pub const ABE_TOP: u32 = 1;
pub const ABE_RIGHT: u32 = 2;
pub const ABE_BOTTOM: u32 = 3;

// AppBar taskbar state bitmask.
pub const ABS_AUTOHIDE: u32 = 0x0000_0001;
pub const ABS_ALWAYSONTOP: u32 = 0x0000_0002;

// AppBar callback notifications.
pub const ABN_STATECHANGE: u32 = 0x0000_0000;
pub const ABN_POSCHANGED: u32 = 0x0000_0001;
pub const ABN_FULLSCREENAPP: u32 = 0x0000_0002;
pub const ABN_WINDOWARRANGE: u32 = 0x0000_0003;

// Shell_NotifyIcon message constants.
pub const NIM_ADD: u32 = 0x0000_0000;
pub const NIM_MODIFY: u32 = 0x0000_0001;
pub const NIM_DELETE: u32 = 0x0000_0002;
pub const NIM_SETFOCUS: u32 = 0x0000_0003;
pub const NIM_SETVERSION: u32 = 0x0000_0004;

// Shell_NotifyIcon version values.
pub const NOTIFYICON_VERSION_LEGACY: u32 = 0;
pub const NOTIFYICON_VERSION: u32 = 3;
pub const NOTIFYICON_VERSION_4: u32 = 4;

// Shell_NotifyIcon uFlags bitmask.
pub const NIF_MESSAGE: u32 = 0x0000_0001;
pub const NIF_ICON: u32 = 0x0000_0002;
pub const NIF_TIP: u32 = 0x0000_0004;
pub const NIF_STATE: u32 = 0x0000_0008;
pub const NIF_INFO: u32 = 0x0000_0010;
pub const NIF_GUID: u32 = 0x0000_0020;
pub const NIF_REALTIME: u32 = 0x0000_0040;
pub const NIF_SHOWTIP: u32 = 0x0000_0080;

// Shell_NotifyIcon dwState flags.
pub const NIS_HIDDEN: u32 = 0x0000_0001;
pub const NIS_SHAREDICON: u32 = 0x0000_0002;

// Shell_NotifyIcon balloon icon flags.
pub const NIIF_NONE: u32 = 0x0000_0000;
pub const NIIF_INFO: u32 = 0x0000_0001;
pub const NIIF_WARNING: u32 = 0x0000_0002;
pub const NIIF_ERROR: u32 = 0x0000_0003;
pub const NIIF_USER: u32 = 0x0000_0004;
pub const NIIF_NOSOUND: u32 = 0x0000_0010;

// SHELLHOOK event codes.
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

// ITaskbarList3 progress states (TBPFLAG).
pub const TBPF_NOPROGRESS: u32 = 0x0000_0000;
pub const TBPF_INDETERMINATE: u32 = 0x0000_0001;
pub const TBPF_NORMAL: u32 = 0x0000_0002;
pub const TBPF_ERROR: u32 = 0x0000_0004;
pub const TBPF_PAUSED: u32 = 0x0000_0008;

// ITaskbarList3 THUMBBUTTON masks and flags.
pub const THB_BITMAP: u32 = 0x0000_0001;
pub const THB_ICON: u32 = 0x0000_0002;
pub const THB_TOOLTIP: u32 = 0x0000_0004;
pub const THB_FLAGS: u32 = 0x0000_0008;

pub const THBF_ENABLED: u32 = 0x0000_0000;
pub const THBF_DISABLED: u32 = 0x0000_0001;
pub const THBF_DISMISSONCLICK: u32 = 0x0000_0002;
pub const THBF_NOBACKGROUND: u32 = 0x0000_0004;
pub const THBF_HIDDEN: u32 = 0x0000_0008;
pub const THBF_NONINTERACTIVE: u32 = 0x0000_0010;

pub const THBN_CLICKED: u32 = 0x1800;
pub const MAX_THUMBBUTTONS: usize = 7;

// ITaskbarList4 SetTabProperties flags (STPFLAG).
pub const STPF_NONE: u32 = 0x0000_0000;
pub const STPF_USEAPPTHUMBNAILALWAYS: u32 = 0x0000_0001;
pub const STPF_USEAPPTHUMBNAILWHENACTIVE: u32 = 0x0000_0002;
pub const STPF_USEAPPPEEKALWAYS: u32 = 0x0000_0004;
pub const STPF_USEAPPPEEKWHENACTIVE: u32 = 0x0000_0008;

// IShellBrowser::BrowseObject navigation flags (SBSP_*).
pub const SBSP_DEFBROWSER: u32 = 0x0000;
pub const SBSP_SAMEBROWSER: u32 = 0x0001;
pub const SBSP_NEWBROWSER: u32 = 0x0002;
pub const SBSP_ABSOLUTE: u32 = 0x0000;
pub const SBSP_RELATIVE: u32 = 0x1000;
pub const SBSP_PARENT: u32 = 0x2000;
pub const SBSP_NAVIGATEBACK: u32 = 0x4000;
pub const SBSP_NAVIGATEFORWARD: u32 = 0x8000;

// IFolderView view mode constants (FOLDERVIEWMODE / FVM_*).
pub const FVM_ICON: u32 = 1;
pub const FVM_SMALLICON: u32 = 2;
pub const FVM_LIST: u32 = 3;
pub const FVM_DETAILS: u32 = 4;
pub const FVM_THUMBNAIL: u32 = 5;
pub const FVM_TILE: u32 = 6;

// Standard Windows DeskBand CLSIDs.
pub const CLSID_QUICK_LAUNCH_BAND: Guid = Guid::new(
    0x540B_0990,
    0xD3B1,
    0x11D1,
    [0xB3, 0x00, 0x00, 0xA0, 0xC9, 0x03, 0x48, 0x37],
);
pub const CLSID_ADDRESS_BAND: Guid = Guid::new(
    0x01E0_4581,
    0x4EEE,
    0x11D0,
    [0xBF, 0xE9, 0x00, 0xAA, 0x00, 0x5B, 0x43, 0x83],
);
pub const CLSID_DESKTOP_BAND: Guid = Guid::new(
    0x0002_1400,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);

/// Win32 `GUID` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const ZERO: Self = Self::new(0, 0, 0, [0; 8]);

    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    pub const fn is_zero(self) -> bool {
        self.data1 == 0
            && self.data2 == 0
            && self.data3 == 0
            && self.data4[0] == 0
            && self.data4[1] == 0
            && self.data4[2] == 0
            && self.data4[3] == 0
            && self.data4[4] == 0
            && self.data4[5] == 0
            && self.data4[6] == 0
            && self.data4[7] == 0
    }
}

/// Axis-aligned integer rectangle matching Win32 `RECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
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

    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

// ============================================================================
// 1. SHAppBarMessage (APPBARDATA, workarea subtraction via SPI_SETWORKAREA)
// ============================================================================

/// Win32 `APPBARDATA` structure passed to `SHAppBarMessage`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AppBarData {
    pub cb_size: u32,
    pub hwnd: Hwnd,
    pub callback_message: u32,
    pub edge: u32,
    pub rc: Rect,
    pub lparam: isize,
}

impl AppBarData {
    pub const STRUCT_SIZE: u32 = 48;

    pub const fn new(hwnd: Hwnd) -> Self {
        Self {
            cb_size: Self::STRUCT_SIZE,
            hwnd,
            callback_message: 0,
            edge: ABE_BOTTOM,
            rc: Rect::new(0, 0, 0, 0),
            lparam: 0,
        }
    }
}

/// Registered application desktop toolbar tracked by `AppBarManager`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegisteredAppBar {
    pub hwnd: Hwnd,
    pub callback_message: u32,
    pub edge: u32,
    pub rect: Rect,
    pub docked: bool,
    pub active: bool,
}

/// Queued `ABN_*` callback notification destined for a registered AppBar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppBarNotification {
    pub target_hwnd: Hwnd,
    pub callback_message: u32,
    pub notification_code: u32,
    pub lparam: isize,
}

/// Manages `SHAppBarMessage`, desktop workarea subtraction (`SPI_SETWORKAREA`),
/// taskbar position/state, and per-edge autohide bars.
#[derive(Debug, Clone)]
pub struct AppBarManager {
    pub screen_rect: Rect,
    pub taskbar_hwnd: Hwnd,
    pub taskbar_edge: u32,
    pub taskbar_thickness: i32,
    pub taskbar_state: u32,
    pub work_area: Rect,
    pub appbars: Vec<RegisteredAppBar>,
    pub autohide_bars: [Option<Hwnd>; 4],
    pub autohide_bars_ex: HashMap<(u32, Rect), Hwnd>,
    pub pending_notifications: Vec<AppBarNotification>,
    pub spi_setworkarea_history: Vec<Rect>,
    pub last_activated_hwnd: Option<Hwnd>,
}

impl AppBarManager {
    pub fn new(
        screen_width: i32,
        screen_height: i32,
        taskbar_hwnd: Hwnd,
        taskbar_edge: u32,
        taskbar_thickness: i32,
    ) -> Self {
        let screen_rect = Rect::new(0, 0, screen_width.max(320), screen_height.max(240));
        let mut mgr = Self {
            screen_rect,
            taskbar_hwnd,
            taskbar_edge,
            taskbar_thickness: taskbar_thickness.max(0),
            taskbar_state: ABS_ALWAYSONTOP,
            work_area: screen_rect,
            appbars: Vec::new(),
            autohide_bars: [None; 4],
            autohide_bars_ex: HashMap::new(),
            pending_notifications: Vec::new(),
            spi_setworkarea_history: Vec::new(),
            last_activated_hwnd: None,
        };
        mgr.recompute_work_area();
        mgr
    }

    /// Computes the taskbar rectangle on the current screen edge.
    pub fn taskbar_rect(&self) -> Rect {
        if self.taskbar_thickness <= 0 {
            return Rect::default();
        }
        match self.taskbar_edge {
            ABE_LEFT => Rect::new(
                self.screen_rect.left,
                self.screen_rect.top,
                self.screen_rect.left + self.taskbar_thickness,
                self.screen_rect.bottom,
            ),
            ABE_TOP => Rect::new(
                self.screen_rect.left,
                self.screen_rect.top,
                self.screen_rect.right,
                self.screen_rect.top + self.taskbar_thickness,
            ),
            ABE_RIGHT => Rect::new(
                self.screen_rect.right - self.taskbar_thickness,
                self.screen_rect.top,
                self.screen_rect.right,
                self.screen_rect.bottom,
            ),
            _ => Rect::new(
                self.screen_rect.left,
                self.screen_rect.bottom - self.taskbar_thickness,
                self.screen_rect.right,
                self.screen_rect.bottom,
            ),
        }
    }

    /// Updates display geometry and recomputes the desktop workarea (`SPI_SETWORKAREA`).
    pub fn set_screen_size(&mut self, width: i32, height: i32) {
        self.screen_rect = Rect::new(0, 0, width.max(320), height.max(240));
        self.recompute_work_area();
        self.notify_all(ABN_POSCHANGED, 0);
    }

    fn subtract_edge(area: &mut Rect, edge: u32, bar: Rect) {
        if bar.is_empty() {
            return;
        }
        match edge {
            ABE_LEFT => area.left = area.left.max(bar.right),
            ABE_TOP => area.top = area.top.max(bar.bottom),
            ABE_RIGHT => area.right = area.right.min(bar.left),
            ABE_BOTTOM => area.bottom = area.bottom.min(bar.top),
            _ => {}
        }
        if area.right < area.left {
            area.right = area.left;
        }
        if area.bottom < area.top {
            area.bottom = area.top;
        }
    }

    /// Computes available space before docking `exclude_hwnd`.
    fn available_rect_excluding(&self, exclude_hwnd: Hwnd) -> Rect {
        let mut area = self.screen_rect;
        if self.taskbar_thickness > 0 && (self.taskbar_state & ABS_AUTOHIDE) == 0 {
            Self::subtract_edge(&mut area, self.taskbar_edge, self.taskbar_rect());
        }
        for bar in &self.appbars {
            if bar.hwnd != exclude_hwnd && bar.docked {
                Self::subtract_edge(&mut area, bar.edge, bar.rect);
            }
        }
        area
    }

    /// Recomputes `work_area` and records a `SPI_SETWORKAREA` update whenever it changes.
    pub fn recompute_work_area(&mut self) {
        let new_area = self.available_rect_excluding(0);
        if new_area != self.work_area || self.spi_setworkarea_history.is_empty() {
            self.work_area = new_area;
            self.spi_setworkarea_history.push(new_area);
        }
    }

    fn notify_all(&mut self, code: u32, lparam: isize) {
        for bar in &self.appbars {
            if bar.callback_message != 0 {
                self.pending_notifications.push(AppBarNotification {
                    target_hwnd: bar.hwnd,
                    callback_message: bar.callback_message,
                    notification_code: code,
                    lparam,
                });
            }
        }
    }

    fn clamp_appbar_rect(&self, hwnd: Hwnd, edge: u32, requested: Rect) -> Rect {
        let avail = self.available_rect_excluding(hwnd);
        let req_w = requested.width().max(1);
        let req_h = requested.height().max(1);
        match edge {
            ABE_LEFT => Rect::new(
                avail.left,
                avail.top,
                (avail.left + req_w).min(avail.right),
                avail.bottom,
            ),
            ABE_TOP => Rect::new(
                avail.left,
                avail.top,
                avail.right,
                (avail.top + req_h).min(avail.bottom),
            ),
            ABE_RIGHT => Rect::new(
                (avail.right - req_w).max(avail.left),
                avail.top,
                avail.right,
                avail.bottom,
            ),
            ABE_BOTTOM => Rect::new(
                avail.left,
                (avail.bottom - req_h).max(avail.top),
                avail.right,
                avail.bottom,
            ),
            _ => requested,
        }
    }

    /// Win32 `SHAppBarMessage(DWORD dwMessage, PAPPBARDATA pData) -> UINT_PTR`.
    pub fn sh_app_bar_message(&mut self, message: u32, data: &mut AppBarData) -> UintPtr {
        match message {
            ABM_NEW => {
                if data.hwnd == 0 || self.appbars.iter().any(|b| b.hwnd == data.hwnd) {
                    return 0;
                }
                self.appbars.push(RegisteredAppBar {
                    hwnd: data.hwnd,
                    callback_message: data.callback_message,
                    edge: data.edge,
                    rect: Rect::default(),
                    docked: false,
                    active: false,
                });
                1
            }
            ABM_REMOVE => {
                let before = self.appbars.len();
                self.appbars.retain(|b| b.hwnd != data.hwnd);
                for slot in &mut self.autohide_bars {
                    if *slot == Some(data.hwnd) {
                        *slot = None;
                    }
                }
                self.autohide_bars_ex.retain(|_, &mut h| h != data.hwnd);
                if self.appbars.len() != before {
                    self.recompute_work_area();
                    self.notify_all(ABN_POSCHANGED, 0);
                }
                1
            }
            ABM_QUERYPOS => {
                if data.edge > ABE_BOTTOM {
                    return 0;
                }
                data.rc = self.clamp_appbar_rect(data.hwnd, data.edge, data.rc);
                1
            }
            ABM_SETPOS => {
                if data.edge > ABE_BOTTOM {
                    return 0;
                }
                let adjusted = self.clamp_appbar_rect(data.hwnd, data.edge, data.rc);
                data.rc = adjusted;
                if let Some(bar) = self.appbars.iter_mut().find(|b| b.hwnd == data.hwnd) {
                    bar.edge = data.edge;
                    bar.rect = adjusted;
                    bar.docked = true;
                } else {
                    return 0;
                }
                self.recompute_work_area();
                self.notify_all(ABN_POSCHANGED, 0);
                1
            }
            ABM_GETSTATE => self.taskbar_state as UintPtr,
            ABM_SETSTATE => {
                let new_state = (data.lparam as u32) & (ABS_AUTOHIDE | ABS_ALWAYSONTOP);
                if new_state != self.taskbar_state {
                    self.taskbar_state = new_state;
                    self.recompute_work_area();
                    self.notify_all(ABN_STATECHANGE, new_state as isize);
                }
                1
            }
            ABM_GETTASKBARPOS => {
                data.edge = self.taskbar_edge;
                data.rc = self.taskbar_rect();
                1
            }
            ABM_ACTIVATE => {
                self.last_activated_hwnd = Some(data.hwnd);
                for bar in &mut self.appbars {
                    bar.active = bar.hwnd == data.hwnd;
                }
                1
            }
            ABM_WINDOWPOSCHANGED => {
                if self.appbars.iter().any(|b| b.hwnd == data.hwnd) {
                    self.notify_all(ABN_POSCHANGED, 0);
                }
                1
            }
            ABM_GETAUTOHIDEBAR => {
                if data.edge > ABE_BOTTOM {
                    return 0;
                }
                self.autohide_bars[data.edge as usize].unwrap_or(0) as UintPtr
            }
            ABM_SETAUTOHIDEBAR => {
                if data.edge > ABE_BOTTOM {
                    return 0;
                }
                let slot = &mut self.autohide_bars[data.edge as usize];
                if data.lparam != 0 {
                    if let Some(existing) = *slot {
                        if existing != data.hwnd {
                            return 0;
                        }
                    }
                    *slot = Some(data.hwnd);
                    1
                } else {
                    if *slot == Some(data.hwnd) {
                        *slot = None;
                    }
                    1
                }
            }
            ABM_GETAUTOHIDEBAREX => {
                if data.edge > ABE_BOTTOM {
                    return 0;
                }
                let key = (data.edge, data.rc);
                self.autohide_bars_ex
                    .get(&key)
                    .copied()
                    .or(self.autohide_bars[data.edge as usize])
                    .unwrap_or(0) as UintPtr
            }
            ABM_SETAUTOHIDEBAREX => {
                if data.edge > ABE_BOTTOM {
                    return 0;
                }
                let key = (data.edge, data.rc);
                if data.lparam != 0 {
                    if let Some(&existing) = self.autohide_bars_ex.get(&key) {
                        if existing != data.hwnd {
                            return 0;
                        }
                    }
                    self.autohide_bars_ex.insert(key, data.hwnd);
                    1
                } else {
                    if self.autohide_bars_ex.get(&key) == Some(&data.hwnd) {
                        self.autohide_bars_ex.remove(&key);
                    }
                    1
                }
            }
            _ => 0,
        }
    }
}

// ============================================================================
// 2. Shell_NotifyIconW / Shell_NotifyIconA / Shell_NotifyIconGetRect
// ============================================================================

/// Win32 `NOTIFYICONDATAW` payload.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NotifyIconDataW {
    pub cb_size: u32,
    pub hwnd: Hwnd,
    pub id: u32,
    pub flags: u32,
    pub callback_message: u32,
    pub icon: Hicon,
    pub tip: String,
    pub state: u32,
    pub state_mask: u32,
    pub info: String,
    pub timeout_or_version: u32,
    pub info_title: String,
    pub info_flags: u32,
    pub guid_item: Guid,
    pub balloon_icon: Hicon,
}

/// Win32 `NOTIFYICONDATAA` payload (ANSI byte strings).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NotifyIconDataA {
    pub cb_size: u32,
    pub hwnd: Hwnd,
    pub id: u32,
    pub flags: u32,
    pub callback_message: u32,
    pub icon: Hicon,
    pub tip: Vec<u8>,
    pub state: u32,
    pub state_mask: u32,
    pub info: Vec<u8>,
    pub timeout_or_version: u32,
    pub info_title: Vec<u8>,
    pub info_flags: u32,
    pub guid_item: Guid,
    pub balloon_icon: Hicon,
}

fn decode_ansi_cstr(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    bytes[..end].iter().map(|&b| char::from(b)).collect()
}

impl NotifyIconDataA {
    pub fn to_wide(&self) -> NotifyIconDataW {
        NotifyIconDataW {
            cb_size: self.cb_size,
            hwnd: self.hwnd,
            id: self.id,
            flags: self.flags,
            callback_message: self.callback_message,
            icon: self.icon,
            tip: decode_ansi_cstr(&self.tip),
            state: self.state,
            state_mask: self.state_mask,
            info: decode_ansi_cstr(&self.info),
            timeout_or_version: self.timeout_or_version,
            info_title: decode_ansi_cstr(&self.info_title),
            info_flags: self.info_flags,
            guid_item: self.guid_item,
            balloon_icon: self.balloon_icon,
        }
    }
}

/// Win32 `NOTIFYICONIDENTIFIER` passed to `Shell_NotifyIconGetRect`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NotifyIconIdentifier {
    pub cb_size: u32,
    pub hwnd: Hwnd,
    pub id: u32,
    pub guid_item: Guid,
}

/// Stored notification area icon record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayNotifyIcon {
    pub hwnd: Hwnd,
    pub id: u32,
    pub callback_message: u32,
    pub icon: Hicon,
    pub tip: String,
    pub state: u32,
    pub version: u32,
    pub guid_item: Guid,
    pub show_standard_tip: bool,
    pub realtime: bool,
}

/// Captured balloon notification (only queued when balloon suppression is disabled).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BalloonNotification {
    pub hwnd: Hwnd,
    pub id: u32,
    pub title: String,
    pub text: String,
    pub info_flags: u32,
    pub balloon_icon: Hicon,
}

/// Manages `Shell_NotifyIconW`, `Shell_NotifyIconA`, and `Shell_NotifyIconGetRect`.
#[derive(Debug, Clone)]
pub struct NotifyIconManager {
    pub icons: Vec<TrayNotifyIcon>,
    pub focused_icon: Option<(Hwnd, u32)>,
    pub suppress_balloons: bool,
    pub suppressed_balloon_count: u64,
    pub delivered_balloons: Vec<BalloonNotification>,
    pub tray_origin_x: i32,
    pub tray_origin_y: i32,
    pub icon_size: i32,
    pub icon_padding: i32,
}

impl NotifyIconManager {
    pub fn new(tray_origin_x: i32, tray_origin_y: i32, icon_size: i32, icon_padding: i32) -> Self {
        Self {
            icons: Vec::new(),
            focused_icon: None,
            // Suppress noisy XP/2000 NIF_INFO balloons by default; callers can opt in.
            suppress_balloons: true,
            suppressed_balloon_count: 0,
            delivered_balloons: Vec::new(),
            tray_origin_x,
            tray_origin_y,
            icon_size: icon_size.max(16),
            icon_padding: icon_padding.max(0),
        }
    }

    pub fn set_suppress_balloons(&mut self, suppress: bool) {
        self.suppress_balloons = suppress;
    }

    fn find_icon_index(&self, hwnd: Hwnd, id: u32, guid: Guid, use_guid: bool) -> Option<usize> {
        if use_guid && !guid.is_zero() {
            if let Some(pos) = self.icons.iter().position(|i| i.guid_item == guid) {
                return Some(pos);
            }
        }
        self.icons.iter().position(|i| i.hwnd == hwnd && i.id == id)
    }

    fn handle_balloon(&mut self, data: &NotifyIconDataW) {
        if (data.flags & NIF_INFO) == 0 {
            return;
        }
        if data.info.is_empty() && data.info_title.is_empty() {
            return;
        }
        if self.suppress_balloons {
            self.suppressed_balloon_count += 1;
        } else {
            self.delivered_balloons.push(BalloonNotification {
                hwnd: data.hwnd,
                id: data.id,
                title: data.info_title.clone(),
                text: data.info.clone(),
                info_flags: data.info_flags,
                balloon_icon: data.balloon_icon,
            });
        }
    }

    /// Win32 `Shell_NotifyIconW(DWORD dwMessage, PNOTIFYICONDATAW lpData) -> BOOL`.
    pub fn shell_notify_icon_w(&mut self, message: u32, data: &NotifyIconDataW) -> Bool {
        let use_guid = (data.flags & NIF_GUID) != 0 && !data.guid_item.is_zero();
        if data.hwnd == 0 && !use_guid {
            return FALSE;
        }

        match message {
            NIM_ADD => {
                if self
                    .find_icon_index(data.hwnd, data.id, data.guid_item, use_guid)
                    .is_some()
                {
                    return FALSE;
                }
                let mut entry = TrayNotifyIcon {
                    hwnd: data.hwnd,
                    id: data.id,
                    callback_message: 0,
                    icon: 0,
                    tip: String::new(),
                    state: 0,
                    version: NOTIFYICON_VERSION_LEGACY,
                    guid_item: if use_guid { data.guid_item } else { Guid::ZERO },
                    show_standard_tip: (data.flags & NIF_SHOWTIP) != 0,
                    realtime: (data.flags & NIF_REALTIME) != 0,
                };
                if (data.flags & NIF_MESSAGE) != 0 {
                    entry.callback_message = data.callback_message;
                }
                if (data.flags & NIF_ICON) != 0 {
                    entry.icon = data.icon;
                }
                if (data.flags & NIF_TIP) != 0 {
                    entry.tip = data.tip.clone();
                }
                if (data.flags & NIF_STATE) != 0 {
                    entry.state = data.state & data.state_mask;
                }
                self.icons.push(entry);
                self.handle_balloon(data);
                TRUE
            }
            NIM_MODIFY => {
                let Some(idx) = self.find_icon_index(data.hwnd, data.id, data.guid_item, use_guid)
                else {
                    return FALSE;
                };
                let entry = &mut self.icons[idx];
                if (data.flags & NIF_MESSAGE) != 0 {
                    entry.callback_message = data.callback_message;
                }
                if (data.flags & NIF_ICON) != 0 {
                    entry.icon = data.icon;
                }
                if (data.flags & NIF_TIP) != 0 {
                    entry.tip = data.tip.clone();
                }
                if (data.flags & NIF_STATE) != 0 {
                    entry.state = (entry.state & !data.state_mask) | (data.state & data.state_mask);
                }
                if (data.flags & NIF_SHOWTIP) != 0 {
                    entry.show_standard_tip = true;
                }
                if (data.flags & NIF_REALTIME) != 0 {
                    entry.realtime = true;
                }
                self.handle_balloon(data);
                TRUE
            }
            NIM_DELETE => {
                let Some(idx) = self.find_icon_index(data.hwnd, data.id, data.guid_item, use_guid)
                else {
                    return FALSE;
                };
                let removed = self.icons.remove(idx);
                if self.focused_icon == Some((removed.hwnd, removed.id)) {
                    self.focused_icon = None;
                }
                TRUE
            }
            NIM_SETFOCUS => {
                let Some(idx) = self.find_icon_index(data.hwnd, data.id, data.guid_item, use_guid)
                else {
                    return FALSE;
                };
                let entry = &self.icons[idx];
                self.focused_icon = Some((entry.hwnd, entry.id));
                TRUE
            }
            NIM_SETVERSION => {
                if !matches!(
                    data.timeout_or_version,
                    NOTIFYICON_VERSION_LEGACY | NOTIFYICON_VERSION | NOTIFYICON_VERSION_4
                ) {
                    return FALSE;
                }
                let Some(idx) = self.find_icon_index(data.hwnd, data.id, data.guid_item, use_guid)
                else {
                    return FALSE;
                };
                self.icons[idx].version = data.timeout_or_version;
                TRUE
            }
            _ => FALSE,
        }
    }

    /// Win32 `Shell_NotifyIconA(DWORD dwMessage, PNOTIFYICONDATAA lpData) -> BOOL`.
    pub fn shell_notify_icon_a(&mut self, message: u32, data: &NotifyIconDataA) -> Bool {
        let wide = data.to_wide();
        self.shell_notify_icon_w(message, &wide)
    }

    /// Win32 `Shell_NotifyIconGetRect(const NOTIFYICONIDENTIFIER *identifier, RECT *iconLocation) -> HRESULT`.
    pub fn shell_notify_icon_get_rect(
        &self,
        identifier: &NotifyIconIdentifier,
        out_rect: &mut Rect,
    ) -> Hresult {
        let use_guid = !identifier.guid_item.is_zero();
        if identifier.hwnd == 0 && !use_guid {
            return E_INVALIDARG;
        }
        let Some(target_idx) =
            self.find_icon_index(identifier.hwnd, identifier.id, identifier.guid_item, use_guid)
        else {
            return E_FAIL;
        };
        if (self.icons[target_idx].state & NIS_HIDDEN) != 0 {
            return E_FAIL;
        }
        let visible_slot = self.icons[..target_idx]
            .iter()
            .filter(|i| (i.state & NIS_HIDDEN) == 0)
            .count() as i32;
        let stride = self.icon_size + self.icon_padding;
        let x = self.tray_origin_x + visible_slot * stride;
        let y = self.tray_origin_y;
        *out_rect = Rect::from_xywh(x, y, self.icon_size, self.icon_size);
        S_OK
    }
}

// ============================================================================
// 3. Shell Hook & Shell Window Registration APIs
// ============================================================================

/// Delivered `SHELLHOOK` notification record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShellHookEvent {
    pub target_hwnd: Hwnd,
    pub code: u32,
    pub subject_hwnd: Hwnd,
}

/// Manages `RegisterShellHookWindow`, `DeregisterShellHookWindow`,
/// `SetTaskmanWindow`, `SetProgmanWindow`, `GetShellWindow`, and `GetTaskmanWindow`.
#[derive(Debug, Clone, Default)]
pub struct ShellHookRegistry {
    shell_window: Hwnd,
    progman_window: Hwnd,
    taskman_window: Hwnd,
    hook_windows: Vec<Hwnd>,
    pub delivered_events: Vec<ShellHookEvent>,
}

impl ShellHookRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Win32 `RegisterShellHookWindow(HWND hwnd) -> BOOL`.
    pub fn register_shell_hook_window(&mut self, hwnd: Hwnd) -> Bool {
        if hwnd == 0 {
            return FALSE;
        }
        if !self.hook_windows.contains(&hwnd) {
            self.hook_windows.push(hwnd);
        }
        TRUE
    }

    /// Win32 `DeregisterShellHookWindow(HWND hwnd) -> BOOL`.
    pub fn deregister_shell_hook_window(&mut self, hwnd: Hwnd) -> Bool {
        let before = self.hook_windows.len();
        self.hook_windows.retain(|&h| h != hwnd);
        if self.hook_windows.len() != before {
            TRUE
        } else {
            FALSE
        }
    }

    /// Win32 `SetTaskmanWindow(HWND hwnd) -> BOOL`.
    pub fn set_taskman_window(&mut self, hwnd: Hwnd) -> Bool {
        self.taskman_window = hwnd;
        TRUE
    }

    /// Win32 `SetProgmanWindow(HWND hwnd) -> BOOL`.
    /// On Windows, setting the Progman desktop window also establishes the shell window
    /// returned by `GetShellWindow()` when no separate shell window is set.
    pub fn set_progman_window(&mut self, hwnd: Hwnd) -> Bool {
        self.progman_window = hwnd;
        if hwnd != 0 {
            self.shell_window = hwnd;
        } else if self.shell_window == self.progman_window {
            self.shell_window = 0;
        }
        TRUE
    }

    /// Win32 `SetShellWindow(HWND hwnd) -> BOOL`.
    pub fn set_shell_window(&mut self, hwnd: Hwnd) -> Bool {
        self.shell_window = hwnd;
        TRUE
    }

    /// Win32 `GetShellWindow() -> HWND`.
    pub const fn get_shell_window(&self) -> Hwnd {
        self.shell_window
    }

    /// Win32 `GetProgmanWindow() -> HWND`.
    pub const fn get_progman_window(&self) -> Hwnd {
        self.progman_window
    }

    /// Win32 `GetTaskmanWindow() -> HWND`.
    pub const fn get_taskman_window(&self) -> Hwnd {
        self.taskman_window
    }

    pub fn registered_hooks(&self) -> &[Hwnd] {
        &self.hook_windows
    }

    /// Broadcasts an `HSHELL_*` event to all windows registered via `RegisterShellHookWindow`.
    pub fn broadcast_shell_hook(&mut self, code: u32, subject_hwnd: Hwnd) -> usize {
        for &target_hwnd in &self.hook_windows {
            self.delivered_events.push(ShellHookEvent {
                target_hwnd,
                code,
                subject_hwnd,
            });
        }
        self.hook_windows.len()
    }
}

// ============================================================================
// 4. ITaskbarList, ITaskbarList2, ITaskbarList3, ITaskbarList4
// ============================================================================

/// Win32 `THUMBBUTTON` descriptor for `ITaskbarList3::ThumbBarAddButtons` / `UpdateButtons`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ThumbButton {
    pub mask: u32,
    pub id: u32,
    pub bitmap: u32,
    pub icon: Hicon,
    pub tip: String,
    pub flags: u32,
}

/// Per-window taskbar state maintained by `TaskbarListService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarWindowEntry {
    pub hwnd: Hwnd,
    pub fullscreen: bool,
    pub progress_state: u32,
    pub progress_completed: u64,
    pub progress_total: u64,
    pub overlay_icon: Hicon,
    pub overlay_description: Option<String>,
    pub thumbnail_tooltip: Option<String>,
    pub thumbnail_clip: Option<Rect>,
    pub thumb_buttons: Vec<ThumbButton>,
    pub tab_parent_mdi: Option<Hwnd>,
    pub tab_properties: u32,
}

impl TaskbarWindowEntry {
    fn new(hwnd: Hwnd) -> Self {
        Self {
            hwnd,
            fullscreen: false,
            progress_state: TBPF_NOPROGRESS,
            progress_completed: 0,
            progress_total: 0,
            overlay_icon: 0,
            overlay_description: None,
            thumbnail_tooltip: None,
            thumbnail_clip: None,
            thumb_buttons: Vec::new(),
            tab_parent_mdi: None,
            tab_properties: STPF_NONE,
        }
    }
}

/// COM `ITaskbarList` interface (introduced in Windows 95/2000).
pub trait ITaskbarList {
    fn hr_init(&mut self) -> Hresult;
    fn add_tab(&mut self, hwnd: Hwnd) -> Hresult;
    fn delete_tab(&mut self, hwnd: Hwnd) -> Hresult;
    fn activate_tab(&mut self, hwnd: Hwnd) -> Hresult;
    fn set_active_alt(&mut self, hwnd: Hwnd) -> Hresult;
}

/// COM `ITaskbarList2` interface (introduced in Windows XP).
pub trait ITaskbarList2: ITaskbarList {
    fn mark_fullscreen_window(&mut self, hwnd: Hwnd, fullscreen: bool) -> Hresult;
}

/// COM `ITaskbarList3` interface (progress, MDI tabs, thumbbar buttons, overlay, clip).
pub trait ITaskbarList3: ITaskbarList2 {
    fn set_progress_value(&mut self, hwnd: Hwnd, completed: u64, total: u64) -> Hresult;
    fn set_progress_state(&mut self, hwnd: Hwnd, flags: u32) -> Hresult;
    fn register_tab(&mut self, hwnd_tab: Hwnd, hwnd_mdi: Hwnd) -> Hresult;
    fn unregister_tab(&mut self, hwnd_tab: Hwnd) -> Hresult;
    fn set_tab_order(&mut self, hwnd_tab: Hwnd, hwnd_insert_before: Hwnd) -> Hresult;
    fn set_tab_active(&mut self, hwnd_tab: Hwnd, hwnd_mdi: Hwnd, reserved: u32) -> Hresult;
    fn thumb_bar_add_buttons(&mut self, hwnd: Hwnd, buttons: &[ThumbButton]) -> Hresult;
    fn thumb_bar_update_buttons(&mut self, hwnd: Hwnd, buttons: &[ThumbButton]) -> Hresult;
    fn set_overlay_icon(
        &mut self,
        hwnd: Hwnd,
        icon: Hicon,
        description: Option<&str>,
    ) -> Hresult;
    fn set_thumbnail_tooltip(&mut self, hwnd: Hwnd, tip: Option<&str>) -> Hresult;
    fn set_thumbnail_clip(&mut self, hwnd: Hwnd, clip: Option<Rect>) -> Hresult;
}

/// COM `ITaskbarList4` interface (`SetTabProperties`).
pub trait ITaskbarList4: ITaskbarList3 {
    fn set_tab_properties(&mut self, hwnd_tab: Hwnd, flags: u32) -> Hresult;
}

/// Concrete implementation of `ITaskbarList` through `ITaskbarList4`.
#[derive(Debug, Clone, Default)]
pub struct TaskbarListService {
    pub initialized: bool,
    pub tabs: Vec<TaskbarWindowEntry>,
    pub active_hwnd: Option<Hwnd>,
    pub active_alt_hwnd: Option<Hwnd>,
    pub active_mdi_tabs: HashMap<Hwnd, Hwnd>,
}

impl TaskbarListService {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn entry(&self, hwnd: Hwnd) -> Option<&TaskbarWindowEntry> {
        self.tabs.iter().find(|t| t.hwnd == hwnd)
    }

    fn ensure_entry_mut(&mut self, hwnd: Hwnd) -> &mut TaskbarWindowEntry {
        if let Some(idx) = self.tabs.iter().position(|t| t.hwnd == hwnd) {
            return &mut self.tabs[idx];
        }
        self.tabs.push(TaskbarWindowEntry::new(hwnd));
        let last = self.tabs.len() - 1;
        &mut self.tabs[last]
    }
}

impl ITaskbarList for TaskbarListService {
    fn hr_init(&mut self) -> Hresult {
        self.initialized = true;
        S_OK
    }

    fn add_tab(&mut self, hwnd: Hwnd) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        if !self.tabs.iter().any(|t| t.hwnd == hwnd) {
            self.tabs.push(TaskbarWindowEntry::new(hwnd));
        }
        S_OK
    }

    fn delete_tab(&mut self, hwnd: Hwnd) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        self.tabs.retain(|t| t.hwnd != hwnd);
        if self.active_hwnd == Some(hwnd) {
            self.active_hwnd = None;
        }
        if self.active_alt_hwnd == Some(hwnd) {
            self.active_alt_hwnd = None;
        }
        self.active_mdi_tabs
            .retain(|&mdi, &mut tab| mdi != hwnd && tab != hwnd);
        S_OK
    }

    fn activate_tab(&mut self, hwnd: Hwnd) -> Hresult {
        if hwnd == 0 {
            self.active_hwnd = None;
            return S_OK;
        }
        if !self.tabs.iter().any(|t| t.hwnd == hwnd) {
            return E_INVALIDARG;
        }
        self.active_hwnd = Some(hwnd);
        S_OK
    }

    fn set_active_alt(&mut self, hwnd: Hwnd) -> Hresult {
        if hwnd == 0 {
            self.active_alt_hwnd = None;
            return S_OK;
        }
        self.active_alt_hwnd = Some(hwnd);
        S_OK
    }
}

impl ITaskbarList2 for TaskbarListService {
    fn mark_fullscreen_window(&mut self, hwnd: Hwnd, fullscreen: bool) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        entry.fullscreen = fullscreen;
        S_OK
    }
}

impl ITaskbarList3 for TaskbarListService {
    fn set_progress_value(&mut self, hwnd: Hwnd, completed: u64, total: u64) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        entry.progress_completed = completed;
        entry.progress_total = total;
        if entry.progress_state == TBPF_NOPROGRESS || entry.progress_state == TBPF_INDETERMINATE {
            entry.progress_state = TBPF_NORMAL;
        }
        S_OK
    }

    fn set_progress_state(&mut self, hwnd: Hwnd, flags: u32) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        if !matches!(
            flags,
            TBPF_NOPROGRESS | TBPF_INDETERMINATE | TBPF_NORMAL | TBPF_ERROR | TBPF_PAUSED
        ) {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        entry.progress_state = flags;
        S_OK
    }

    fn register_tab(&mut self, hwnd_tab: Hwnd, hwnd_mdi: Hwnd) -> Hresult {
        if hwnd_tab == 0 || hwnd_mdi == 0 {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd_tab);
        entry.tab_parent_mdi = Some(hwnd_mdi);
        S_OK
    }

    fn unregister_tab(&mut self, hwnd_tab: Hwnd) -> Hresult {
        if hwnd_tab == 0 {
            return E_INVALIDARG;
        }
        self.delete_tab(hwnd_tab)
    }

    fn set_tab_order(&mut self, hwnd_tab: Hwnd, hwnd_insert_before: Hwnd) -> Hresult {
        if hwnd_tab == 0 {
            return E_INVALIDARG;
        }
        let Some(from_idx) = self.tabs.iter().position(|t| t.hwnd == hwnd_tab) else {
            return E_INVALIDARG;
        };
        let tab = self.tabs.remove(from_idx);
        if hwnd_insert_before == 0 {
            self.tabs.push(tab);
        } else if let Some(target_idx) = self.tabs.iter().position(|t| t.hwnd == hwnd_insert_before)
        {
            self.tabs.insert(target_idx, tab);
        } else {
            self.tabs.push(tab);
        }
        S_OK
    }

    fn set_tab_active(&mut self, hwnd_tab: Hwnd, hwnd_mdi: Hwnd, _reserved: u32) -> Hresult {
        if hwnd_mdi == 0 {
            return E_INVALIDARG;
        }
        if hwnd_tab == 0 {
            self.active_mdi_tabs.remove(&hwnd_mdi);
            return S_OK;
        }
        if !self.tabs.iter().any(|t| t.hwnd == hwnd_tab) {
            return E_INVALIDARG;
        }
        self.active_mdi_tabs.insert(hwnd_mdi, hwnd_tab);
        S_OK
    }

    fn thumb_bar_add_buttons(&mut self, hwnd: Hwnd, buttons: &[ThumbButton]) -> Hresult {
        if hwnd == 0 || buttons.is_empty() || buttons.len() > MAX_THUMBBUTTONS {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        if !entry.thumb_buttons.is_empty() {
            // Win32 only permits one ThumbBarAddButtons call per window.
            return E_FAIL;
        }
        entry.thumb_buttons = buttons.to_vec();
        S_OK
    }

    fn thumb_bar_update_buttons(&mut self, hwnd: Hwnd, buttons: &[ThumbButton]) -> Hresult {
        if hwnd == 0 || buttons.is_empty() || buttons.len() > MAX_THUMBBUTTONS {
            return E_INVALIDARG;
        }
        let Some(entry) = self.tabs.iter_mut().find(|t| t.hwnd == hwnd) else {
            return E_INVALIDARG;
        };
        if entry.thumb_buttons.is_empty() {
            return E_FAIL;
        }
        for update in buttons {
            if let Some(existing) = entry.thumb_buttons.iter_mut().find(|b| b.id == update.id) {
                if (update.mask & THB_BITMAP) != 0 {
                    existing.bitmap = update.bitmap;
                }
                if (update.mask & THB_ICON) != 0 {
                    existing.icon = update.icon;
                }
                if (update.mask & THB_TOOLTIP) != 0 {
                    existing.tip = update.tip.clone();
                }
                if (update.mask & THB_FLAGS) != 0 {
                    existing.flags = update.flags;
                }
            }
        }
        S_OK
    }

    fn set_overlay_icon(
        &mut self,
        hwnd: Hwnd,
        icon: Hicon,
        description: Option<&str>,
    ) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        entry.overlay_icon = icon;
        entry.overlay_description = if icon == 0 {
            None
        } else {
            description.map(String::from)
        };
        S_OK
    }

    fn set_thumbnail_tooltip(&mut self, hwnd: Hwnd, tip: Option<&str>) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        entry.thumbnail_tooltip = tip.map(String::from);
        S_OK
    }

    fn set_thumbnail_clip(&mut self, hwnd: Hwnd, clip: Option<Rect>) -> Hresult {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        let entry = self.ensure_entry_mut(hwnd);
        entry.thumbnail_clip = clip;
        S_OK
    }
}

impl ITaskbarList4 for TaskbarListService {
    fn set_tab_properties(&mut self, hwnd_tab: Hwnd, flags: u32) -> Hresult {
        if hwnd_tab == 0 {
            return E_INVALIDARG;
        }
        let valid_mask = STPF_USEAPPTHUMBNAILALWAYS
            | STPF_USEAPPTHUMBNAILWHENACTIVE
            | STPF_USEAPPPEEKALWAYS
            | STPF_USEAPPPEEKWHENACTIVE;
        if (flags & !valid_mask) != 0 {
            return E_INVALIDARG;
        }
        let Some(entry) = self.tabs.iter_mut().find(|t| t.hwnd == hwnd_tab) else {
            return E_INVALIDARG;
        };
        entry.tab_properties = flags;
        S_OK
    }
}

// ============================================================================
// 5. IShellBrowser / IShellView / IFolderView
// ============================================================================

/// Folder item exposed through `IShellView` and `IFolderView`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellFolderItem {
    pub id: u32,
    pub display_name: String,
    pub is_folder: bool,
    pub size_bytes: u64,
    pub position: (i32, i32),
    pub selected: bool,
}

/// COM `IFolderView` bridge for folder item enumeration and icon positioning.
pub trait IFolderView {
    fn get_current_view_mode(&self) -> u32;
    fn set_current_view_mode(&mut self, view_mode: u32) -> Hresult;
    fn item_count(&self) -> usize;
    fn item(&self, index: usize) -> Option<&ShellFolderItem>;
    fn get_focused_item(&self) -> Option<usize>;
    fn select_item(&mut self, index: usize, selected: bool) -> Hresult;
    fn get_item_position(&self, index: usize) -> Option<(i32, i32)>;
    fn select_and_position_item(&mut self, index: usize, x: i32, y: i32, selected: bool)
        -> Hresult;
}

/// COM `IShellView` bridge for view activation and refresh.
pub trait IShellView: IFolderView {
    fn hwnd_view(&self) -> Hwnd;
    fn folder_path(&self) -> &str;
    fn ui_activate(&mut self, active: bool) -> Hresult;
    fn refresh(&mut self) -> Hresult;
}

/// Concrete `IShellView` + `IFolderView` state.
#[derive(Debug, Clone)]
pub struct ShellViewState {
    pub hwnd_view: Hwnd,
    pub folder_path: String,
    pub view_mode: u32,
    pub active: bool,
    pub items: Vec<ShellFolderItem>,
    pub focused_index: Option<usize>,
    pub refresh_count: u32,
}

impl ShellViewState {
    pub fn new(hwnd_view: Hwnd, folder_path: impl Into<String>, items: Vec<ShellFolderItem>) -> Self {
        Self {
            hwnd_view,
            folder_path: folder_path.into(),
            view_mode: FVM_ICON,
            active: false,
            items,
            focused_index: None,
            refresh_count: 0,
        }
    }
}

impl IFolderView for ShellViewState {
    fn get_current_view_mode(&self) -> u32 {
        self.view_mode
    }

    fn set_current_view_mode(&mut self, view_mode: u32) -> Hresult {
        if !(FVM_ICON..=FVM_TILE).contains(&view_mode) {
            return E_INVALIDARG;
        }
        self.view_mode = view_mode;
        S_OK
    }

    fn item_count(&self) -> usize {
        self.items.len()
    }

    fn item(&self, index: usize) -> Option<&ShellFolderItem> {
        self.items.get(index)
    }

    fn get_focused_item(&self) -> Option<usize> {
        self.focused_index
    }

    fn select_item(&mut self, index: usize, selected: bool) -> Hresult {
        let Some(item) = self.items.get_mut(index) else {
            return E_INVALIDARG;
        };
        item.selected = selected;
        if selected {
            self.focused_index = Some(index);
        }
        S_OK
    }

    fn get_item_position(&self, index: usize) -> Option<(i32, i32)> {
        self.items.get(index).map(|i| i.position)
    }

    fn select_and_position_item(
        &mut self,
        index: usize,
        x: i32,
        y: i32,
        selected: bool,
    ) -> Hresult {
        let Some(item) = self.items.get_mut(index) else {
            return E_INVALIDARG;
        };
        item.position = (x, y);
        item.selected = selected;
        if selected {
            self.focused_index = Some(index);
        }
        S_OK
    }
}

impl IShellView for ShellViewState {
    fn hwnd_view(&self) -> Hwnd {
        self.hwnd_view
    }

    fn folder_path(&self) -> &str {
        &self.folder_path
    }

    fn ui_activate(&mut self, active: bool) -> Hresult {
        self.active = active;
        S_OK
    }

    fn refresh(&mut self) -> Hresult {
        self.refresh_count += 1;
        S_OK
    }
}

/// COM `IShellBrowser` navigation and view-state bridge.
pub trait IShellBrowser {
    fn browse_object(&mut self, target_path: &str, flags: u32) -> Hresult;
    fn get_view_state_stream(&mut self, grf_mode: u32) -> Result<&mut Vec<u8>, Hresult>;
    fn on_view_window_active(&mut self, view_hwnd: Hwnd) -> Hresult;
}

/// Concrete `IShellBrowser` host managing folder navigation history, view state
/// streams, and active `IShellView` / `IFolderView` instances.
#[derive(Debug, Clone)]
pub struct ShellBrowserHost {
    pub hwnd: Hwnd,
    pub active_view_hwnd: Option<Hwnd>,
    pub history: Vec<String>,
    pub history_index: usize,
    pub views: HashMap<Hwnd, ShellViewState>,
    pub view_state_streams: HashMap<String, Vec<u8>>,
    pub folder_catalog: HashMap<String, Vec<ShellFolderItem>>,
    next_view_hwnd: Hwnd,
}

impl ShellBrowserHost {
    pub fn new(hwnd: Hwnd, initial_folder: impl Into<String>, initial_items: Vec<ShellFolderItem>) -> Self {
        let folder = initial_folder.into();
        let view_hwnd = hwnd + 0x100;
        let mut views = HashMap::new();
        let mut view = ShellViewState::new(view_hwnd, folder.clone(), initial_items.clone());
        view.active = true;
        views.insert(view_hwnd, view);

        let mut folder_catalog = HashMap::new();
        folder_catalog.insert(folder.clone(), initial_items);

        Self {
            hwnd,
            active_view_hwnd: Some(view_hwnd),
            history: vec![folder],
            history_index: 0,
            views,
            view_state_streams: HashMap::new(),
            folder_catalog,
            next_view_hwnd: view_hwnd + 1,
        }
    }

    /// Registers folder contents in the virtual namespace catalog for `BrowseObject`.
    pub fn register_folder(&mut self, path: impl Into<String>, items: Vec<ShellFolderItem>) {
        self.folder_catalog.insert(path.into(), items);
    }

    pub fn current_folder(&self) -> &str {
        self.history
            .get(self.history_index)
            .map(String::as_str)
            .unwrap_or("")
    }

    pub fn query_active_shell_view(&self) -> Option<&ShellViewState> {
        self.active_view_hwnd.and_then(|h| self.views.get(&h))
    }

    pub fn query_active_shell_view_mut(&mut self) -> Option<&mut ShellViewState> {
        self.active_view_hwnd.and_then(|h| self.views.get_mut(&h))
    }

    fn parent_of(path: &str) -> Option<String> {
        let trimmed = path.trim_end_matches('\\');
        let idx = trimmed.rfind('\\')?;
        if idx == 0 {
            Some(String::from("\\"))
        } else {
            Some(trimmed[..idx].to_string())
        }
    }

    fn switch_active_view_to(&mut self, folder: String, new_view: bool) {
        let items = self
            .folder_catalog
            .get(&folder)
            .cloned()
            .unwrap_or_default();
        if new_view || self.active_view_hwnd.is_none() {
            if let Some(old_h) = self.active_view_hwnd {
                if let Some(old_v) = self.views.get_mut(&old_h) {
                    old_v.active = false;
                }
            }
            let view_hwnd = self.next_view_hwnd;
            self.next_view_hwnd += 1;
            let mut view = ShellViewState::new(view_hwnd, folder, items);
            view.active = true;
            self.views.insert(view_hwnd, view);
            self.active_view_hwnd = Some(view_hwnd);
        } else if let Some(view) = self.query_active_shell_view_mut() {
            view.folder_path = folder;
            view.items = items;
            view.focused_index = None;
        }
    }
}

impl IShellBrowser for ShellBrowserHost {
    fn browse_object(&mut self, target_path: &str, flags: u32) -> Hresult {
        let new_browser = (flags & SBSP_NEWBROWSER) != 0;

        if (flags & SBSP_NAVIGATEBACK) != 0 {
            if self.history_index == 0 {
                return E_FAIL;
            }
            self.history_index -= 1;
            let dest = self.history[self.history_index].clone();
            self.switch_active_view_to(dest, new_browser);
            return S_OK;
        }

        if (flags & SBSP_NAVIGATEFORWARD) != 0 {
            if self.history_index + 1 >= self.history.len() {
                return E_FAIL;
            }
            self.history_index += 1;
            let dest = self.history[self.history_index].clone();
            self.switch_active_view_to(dest, new_browser);
            return S_OK;
        }

        let resolved = if (flags & SBSP_PARENT) != 0 {
            let Some(parent) = Self::parent_of(self.current_folder()) else {
                return E_FAIL;
            };
            parent
        } else if (flags & SBSP_RELATIVE) != 0 {
            if target_path.is_empty() {
                return E_INVALIDARG;
            }
            let base = self.current_folder().trim_end_matches('\\');
            format!("{base}\\{}", target_path.trim_start_matches('\\'))
        } else {
            if target_path.is_empty() {
                return E_INVALIDARG;
            }
            target_path.to_string()
        };

        self.history.truncate(self.history_index + 1);
        self.history.push(resolved.clone());
        self.history_index = self.history.len() - 1;
        self.switch_active_view_to(resolved, new_browser);
        S_OK
    }

    fn get_view_state_stream(&mut self, _grf_mode: u32) -> Result<&mut Vec<u8>, Hresult> {
        let key = self.current_folder().to_string();
        if key.is_empty() {
            return Err(E_FAIL);
        }
        Ok(self.view_state_streams.entry(key).or_default())
    }

    fn on_view_window_active(&mut self, view_hwnd: Hwnd) -> Hresult {
        if !self.views.contains_key(&view_hwnd) {
            return E_INVALIDARG;
        }
        for (&hwnd, view) in &mut self.views {
            view.active = hwnd == view_hwnd;
        }
        self.active_view_hwnd = Some(view_hwnd);
        S_OK
    }
}

// ============================================================================
// 6. IStartMenuPinnedList and ITrayDeskBand
// ============================================================================

/// COM `IStartMenuPinnedList` interface.
pub trait IStartMenuPinnedList {
    fn remove_from_list(&mut self, item_path: &str) -> Hresult;
}

/// Concrete Start Menu pinned item list.
#[derive(Debug, Clone, Default)]
pub struct StartMenuPinnedList {
    items: Vec<String>,
}

impl StartMenuPinnedList {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pin_item(&mut self, item_path: impl Into<String>) -> Hresult {
        let path = item_path.into();
        if path.is_empty() {
            return E_INVALIDARG;
        }
        if !self.items.iter().any(|p| p.eq_ignore_ascii_case(&path)) {
            self.items.push(path);
        }
        S_OK
    }

    pub fn pinned_items(&self) -> &[String] {
        &self.items
    }
}

impl IStartMenuPinnedList for StartMenuPinnedList {
    fn remove_from_list(&mut self, item_path: &str) -> Hresult {
        if item_path.is_empty() {
            return E_INVALIDARG;
        }
        self.items.retain(|p| !p.eq_ignore_ascii_case(item_path));
        S_OK
    }
}

/// COM `ITrayDeskBand` interface (`ShowDeskBand`, `HideDeskBand`, `IsDeskBandShown`).
pub trait ITrayDeskBand {
    fn show_desk_band(&mut self, clsid: Guid) -> Hresult;
    fn hide_desk_band(&mut self, clsid: Guid) -> Hresult;
    fn is_desk_band_shown(&self, clsid: Guid) -> Hresult;
    fn desk_band_registration_changed(&mut self) -> Hresult;
}

/// Concrete taskbar DeskBand visibility manager.
#[derive(Debug, Clone, Default)]
pub struct TrayDeskBandManager {
    bands: HashMap<Guid, bool>,
    pub registration_epoch: u32,
}

impl TrayDeskBandManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn shown_bands(&self) -> Vec<Guid> {
        self.bands
            .iter()
            .filter_map(|(&clsid, &shown)| shown.then_some(clsid))
            .collect()
    }
}

impl ITrayDeskBand for TrayDeskBandManager {
    fn show_desk_band(&mut self, clsid: Guid) -> Hresult {
        if clsid.is_zero() {
            return E_INVALIDARG;
        }
        self.bands.insert(clsid, true);
        S_OK
    }

    fn hide_desk_band(&mut self, clsid: Guid) -> Hresult {
        if clsid.is_zero() {
            return E_INVALIDARG;
        }
        self.bands.insert(clsid, false);
        S_OK
    }

    fn is_desk_band_shown(&self, clsid: Guid) -> Hresult {
        if clsid.is_zero() {
            return E_INVALIDARG;
        }
        if self.bands.get(&clsid).copied().unwrap_or(false) {
            S_OK
        } else {
            S_FALSE
        }
    }

    fn desk_band_registration_changed(&mut self) -> Hresult {
        self.registration_epoch += 1;
        S_OK
    }
}
