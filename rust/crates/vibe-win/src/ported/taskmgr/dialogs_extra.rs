//! 1:1 port of the remaining NT 5.1 `taskmgr.exe` window procedures and helpers:
//! - `userdlgs.cpp`: `CUsrDialog::DlgProc` and shadow hotkey lookup
//! - `main.cpp`: `DavesFrameWndProc`, `ListViewWndProc`, `LV_GetViewRgn`,
//!   `SubclassListView`, `CheckParentDeferrals`, `ShowRunningInstance`,
//!   `OnSettingsChange`
//! - `userpage.cpp`: `ShadowWarn_WndProc`, `CenterDlg`

#![forbid(unsafe_code)]

use super::rc::{IDCANCEL, IDOK};
use super::state::{CTaskMgr, TaskMgrAction};
use super::wndproc::{
    main_window_proc, WM_CREATE, WM_ERASEBKGND, WM_INITDIALOG, WM_LBUTTONDBLCLK,
    WM_NCLBUTTONDBLCLK, WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WM_RBUTTONDOWN, WM_RBUTTONUP,
    WM_SYSCOLORCHANGE, WM_COMMAND,
};

/// Window style bit `WS_CLIPSIBLINGS` (0x0400_0000).
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;

/// Modifier bitmasks from `userdlgs.cpp` (`CShadowStartDlg`).
pub const KBDSHIFT: u32 = 0x01;
pub const KBDCTRL: u32 = 0x02;
pub const KBDALT: u32 = 0x04;

/// 2D rectangle matching Win32 `RECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WinRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl WinRect {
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
}

/// Base dialog state matching `CUsrDialog` in `userdlgs.cpp`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CUsrDialog {
    pub dlg_id: u16,
    pub initialized: bool,
    pub ended_with: Option<u16>,
    pub ok_count: u32,
    pub last_command: Option<(u16, u16)>,
    pub hotkey_vk: u32,
    pub hotkey_modifiers: u32,
    pub message_title: String,
    pub message_body: String,
}

impl CUsrDialog {
    pub fn new(dlg_id: u16) -> Self {
        Self {
            dlg_id,
            initialized: false,
            ended_with: None,
            ok_count: 0,
            last_command: None,
            hotkey_vk: b'*' as u32,
            hotkey_modifiers: KBDCTRL,
            message_title: String::new(),
            message_body: String::new(),
        }
    }

    /// `CUsrDialog::OnInitDialog` default hook (`userdlgs.cpp`).
    // PORT-REF: taskmgr.exe:userdlgs.cpp:CUsrDialog::OnInitDialog
    pub fn on_init_dialog(&mut self) {
        self.initialized = true;
    }

    /// `CUsrDialog::OnOk` default hook (`userdlgs.cpp`).
    // PORT-REF: taskmgr.exe:userdlgs.cpp:CUsrDialog::OnOk
    pub fn on_ok(&mut self) {
        self.ok_count += 1;
    }

    /// `CUsrDialog::OnCommand` default hook (`userdlgs.cpp`).
    // PORT-REF: taskmgr.exe:userdlgs.cpp:CUsrDialog::OnCommand
    pub fn on_command(&mut self, notify_code: u16, control_id: u16) {
        self.last_command = Some((notify_code, control_id));
    }
}

/// Dialog procedure for `CUsrDialog` (`CUsrDialog::DlgProc` in `userdlgs.cpp`).
// PORT-REF: taskmgr.exe:userdlgs.cpp:CUsrDialog::DlgProc
pub fn usr_dialog_proc(
    dlg: &mut CUsrDialog,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: taskmgr.exe:WM_INITDIALOG
        WM_INITDIALOG => {
            dlg.on_init_dialog();
            0
        }
        // PORT-REF: taskmgr.exe:WM_COMMAND
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
            if cmd_id == IDOK {
                // PORT-REF: taskmgr.exe:IDOK
                dlg.on_ok();
                dlg.ended_with = Some(IDOK);
                1
            } else if cmd_id == IDCANCEL {
                // PORT-REF: taskmgr.exe:IDCANCEL
                dlg.ended_with = Some(IDCANCEL);
                1
            } else {
                dlg.on_command(notify_code, cmd_id);
                0
            }
        }
        _ => 0,
    }
}

/// Frame subclass state for `DavesFrameWndProc` (`main.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DavesFrameState {
    pub style: u32,
    pub def_erase_called: u32,
    pub forwarded_to_button: Vec<(u32, usize, isize)>,
}

/// Subclassed frame window procedure (`DavesFrameWndProc` in `main.cpp`).
/// Turns on `WS_CLIPSIBLINGS` on `WM_CREATE`, routes `WM_ERASEBKGND` to `DefWindowProc`,
/// and forwards all other messages to the standard button WndProc.
// PORT-REF: taskmgr.exe:main.cpp:DavesFrameWndProc
pub fn daves_frame_wnd_proc(
    state: &mut DavesFrameState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    if msg == WM_CREATE {
        // PORT-REF: taskmgr.exe:WM_CREATE
        state.style |= WS_CLIPSIBLINGS;
    } else if msg == WM_ERASEBKGND {
        // PORT-REF: taskmgr.exe:WM_ERASEBKGND
        state.def_erase_called += 1;
        return 1;
    }

    state.forwarded_to_button.push((msg, wparam, lparam));
    0
}

/// Subclassed flicker-free ListView state for `ListViewWndProc` (`main.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListViewSubclassState {
    pub subclassed: bool,
    pub window_bg_color: u32,
    pub cx_edge: i32,
    pub client_rect: WinRect,
    pub item_rects: Vec<WinRect>,
    pub last_view_rects: Vec<WinRect>,
    pub last_erased_uncovered_area: i64,
    pub invalidated: bool,
    pub forwarded_messages: Vec<(u32, usize, isize)>,
}

impl Default for ListViewSubclassState {
    fn default() -> Self {
        Self {
            subclassed: false,
            window_bg_color: 0x00FF_FFFF,
            cx_edge: 2,
            client_rect: WinRect::new(0, 0, 400, 300),
            item_rects: Vec::new(),
            last_view_rects: Vec::new(),
            last_erased_uncovered_area: 0,
            invalidated: false,
            forwarded_messages: Vec::new(),
        }
    }
}

/// Computes the union of visible item rectangles inset by `SM_CXEDGE` on the left
/// (`LV_GetViewRgn` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:LV_GetViewRgn
pub fn lv_get_view_rgn(state: &mut ListViewSubclassState) -> Vec<WinRect> {
    let mut view = Vec::with_capacity(state.item_rects.len());
    for rect in &state.item_rects {
        let mut adjusted = *rect;
        // ListView leaves off SM_CXEDGE when painting the first column.
        adjusted.left += state.cx_edge;
        if adjusted.right > adjusted.left && adjusted.bottom > adjusted.top {
            view.push(adjusted);
        }
    }
    state.last_view_rects = view.clone();
    view
}

/// Marks a ListView handle as subclassed by `ListViewWndProc` (`SubclassListView` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:SubclassListView
pub fn subclass_list_view(state: &mut ListViewSubclassState) {
    state.subclassed = true;
}

/// Subclassed ListView window procedure (`ListViewWndProc` in `main.cpp`).
/// Handles `WM_SYSCOLORCHANGE` (refreshes window background brush and invalidates)
/// and `WM_ERASEBKGND` (erases only the region outside visible items to eliminate flicker).
// PORT-REF: taskmgr.exe:main.cpp:ListViewWndProc
pub fn list_view_wnd_proc(
    state: &mut ListViewSubclassState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: taskmgr.exe:WM_SYSCOLORCHANGE
        WM_SYSCOLORCHANGE => {
            if wparam != 0 {
                state.window_bg_color = wparam as u32;
            }
            state.invalidated = true;
            state.forwarded_messages.push((msg, wparam, lparam));
            0
        }
        // PORT-REF: taskmgr.exe:WM_ERASEBKGND
        WM_ERASEBKGND => {
            let view_rects = lv_get_view_rgn(state);
            let total_area =
                (state.client_rect.width().max(0) as i64) * (state.client_rect.height().max(0) as i64);
            let mut covered_area: i64 = 0;
            for r in &view_rects {
                let left = r.left.max(state.client_rect.left);
                let top = r.top.max(state.client_rect.top);
                let right = r.right.min(state.client_rect.right);
                let bottom = r.bottom.min(state.client_rect.bottom);
                if right > left && bottom > top {
                    covered_area += (right - left) as i64 * (bottom - top) as i64;
                }
            }
            state.last_erased_uncovered_area = (total_area - covered_area).max(0);
            1
        }
        _ => {
            state.forwarded_messages.push((msg, wparam, lparam));
            0
        }
    }
}

/// State for the remote-control shadow warning dialog (`ShadowWarn_WndProc` in `userpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShadowWarnState {
    pub desktop_rect: WinRect,
    pub work_area: WinRect,
    pub dialog_rect: WinRect,
    pub centered: bool,
}

impl Default for ShadowWarnState {
    fn default() -> Self {
        Self {
            desktop_rect: WinRect::new(0, 0, 1024, 768),
            work_area: WinRect::new(0, 0, 1024, 738),
            dialog_rect: WinRect::new(0, 0, 320, 140),
            centered: false,
        }
    }
}

/// Centers a dialog over `center_on` and clamps it inside `work_area`
/// (`CenterDlg` in `userpage.cpp`).
// PORT-REF: taskmgr.exe:userpage.cpp:CenterDlg
pub fn center_dlg(center_on: WinRect, work_area: WinRect, dlg_rect: WinRect) -> WinRect {
    let width = dlg_rect.width();
    let height = dlg_rect.height();

    let mut left = (center_on.left + center_on.right) / 2 - width / 2;
    let mut top = (center_on.top + center_on.bottom) / 2 - height / 2;

    let wk_width = work_area.width();
    let wk_height = work_area.height();

    if left + width > wk_width {
        left = wk_width - width;
    }
    if top + height > wk_height {
        top = wk_height - height;
    }
    if left < work_area.left {
        left = work_area.left;
    }
    if top < work_area.top {
        top = work_area.top;
    }

    WinRect::new(left, top, left + width, top + height)
}

/// Dialog procedure for `IDD_DIALOG_SHADOWWARN` (`ShadowWarn_WndProc` in `userpage.cpp`).
// PORT-REF: taskmgr.exe:userpage.cpp:ShadowWarn_WndProc
pub fn shadow_warn_wnd_proc(
    state: &mut ShadowWarnState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    if msg == WM_INITDIALOG {
        state.dialog_rect = center_dlg(state.desktop_rect, state.work_area, state.dialog_rect);
        state.centered = true;
    }
    0
}

/// Forwards mouse right-click and double-click messages from child pages to `MainWindowProc`
/// (`CheckParentDeferrals` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:CheckParentDeferrals
pub fn check_parent_deferrals(
    state: &mut CTaskMgr,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> bool {
    match msg {
        // PORT-REF: taskmgr.exe:WM_RBUTTONDOWN
        // PORT-REF: taskmgr.exe:WM_NCRBUTTONDOWN
        // PORT-REF: taskmgr.exe:WM_RBUTTONUP
        // PORT-REF: taskmgr.exe:WM_NCRBUTTONUP
        // PORT-REF: taskmgr.exe:WM_NCLBUTTONDBLCLK
        // PORT-REF: taskmgr.exe:WM_LBUTTONDBLCLK
        WM_RBUTTONDOWN
        | WM_NCRBUTTONDOWN
        | WM_RBUTTONUP
        | WM_NCRBUTTONUP
        | WM_NCLBUTTONDBLCLK
        | WM_LBUTTONDBLCLK => {
            main_window_proc(state, msg, wparam, lparam);
            true
        }
        _ => false,
    }
}

/// Brings an existing running Task Manager instance out of iconic state and to the foreground
/// (`ShowRunningInstance` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:ShowRunningInstance
pub fn show_running_instance(state: &mut CTaskMgr) {
    state.is_minimized = false;
    state.is_hidden = false;
    state.pending_actions.push(TaskMgrAction::RestoreWindow);
    state
        .pending_actions
        .push(TaskMgrAction::SetTopmost(state.options.always_on_top));
}

/// Locale formatting settings refreshed on `WM_SETTINGCHANGE` (`OnSettingsChange` in `main.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocaleFormatSettings {
    pub time_sep: String,
    pub thousand_sep: String,
    pub decimal_sep: String,
    pub group_size: u32,
}

impl Default for LocaleFormatSettings {
    fn default() -> Self {
        Self {
            time_sep: ":".to_string(),
            thousand_sep: ",".to_string(),
            decimal_sep: ".".to_string(),
            group_size: 3,
        }
    }
}

/// Updates cached locale separators (`OnSettingsChange` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:OnSettingsChange
pub fn on_settings_change(
    settings: &mut LocaleFormatSettings,
    time_sep: &str,
    thousand_sep: &str,
    decimal_sep: &str,
    grouping: &str,
) {
    settings.time_sep = time_sep.to_string();
    settings.thousand_sep = thousand_sep.to_string();
    settings.decimal_sep = decimal_sep.to_string();
    let first_part = grouping.split(';').next().unwrap_or("3");
    settings.group_size = first_part.parse::<u32>().unwrap_or(3);
}
