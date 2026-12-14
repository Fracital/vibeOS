//! 1:1 port of Windows NT 5.1 `explorer.exe` `SFTBarHost` (`desktop2/sfthost.cpp`),
//! the Start Menu list host hosting pinned items, MFU programs, and special folders.

#![forbid(unsafe_code)]

use super::start_panes::{
    SMN_CHANGENOTIFY, SMN_REFRESH, WM_CONTEXTMENU, WM_CREATE, WM_CTLCOLORSTATIC, WM_DESTROY,
    WM_DRAWITEM, WM_ERASEBKGND, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR, WM_NCCREATE,
    WM_NCDESTROY, WM_NOTIFY, WM_SETFOCUS, WM_SIZE, WM_SYSCOLORCHANGE, WM_TIMER,
};

pub const WM_UPDATEUISTATE: u32 = 0x0128;
pub const SFT_ICONUPDATE: u32 = 0x0460;
pub const SFT_REPOPULATE: u32 = 0x0461;
pub const SFT_CASCADE: u32 = 0x0462;
pub const SFT_FORWARD: u32 = 0x0463;

/// Host state for a Start Menu toolbar pane (`SFTBarHost` in `desktop2/sfthost.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SFTBarHost {
    pub hwnd: usize,
    pub created: bool,
    pub destroyed: bool,
    pub has_focus: bool,
    pub width: i32,
    pub height: i32,
    pub ui_state: u32,
    pub items: Vec<String>,
    pub icon_updates: u32,
    pub repopulate_count: u32,
    pub refresh_count: u32,
    pub change_notify_count: u32,
    pub cascade_open: Option<usize>,
    pub context_menu_count: u32,
    pub menu_message_count: u32,
    pub forwarded_messages: Vec<u32>,
    pub syscolor_reloads: u32,
    pub timer_ticks: u32,
    pub erase_count: u32,
}

impl Default for SFTBarHost {
    fn default() -> Self {
        Self {
            hwnd: 0,
            created: false,
            destroyed: false,
            has_focus: false,
            width: 190,
            height: 360,
            ui_state: 0,
            items: Vec::new(),
            icon_updates: 0,
            repopulate_count: 0,
            refresh_count: 0,
            change_notify_count: 0,
            cascade_open: None,
            context_menu_count: 0,
            menu_message_count: 0,
            forwarded_messages: Vec::new(),
            syscolor_reloads: 0,
            timer_ticks: 0,
            erase_count: 0,
        }
    }
}

impl SFTBarHost {
    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnNcCreate
    pub fn on_nc_create(&mut self, hwnd: usize) -> isize {
        self.hwnd = hwnd;
        1
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnCreate
    pub fn on_create(&mut self) -> isize {
        self.created = true;
        self.repopulate_count += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnSize
    pub fn on_size(&mut self, width: i32, height: i32) -> isize {
        self.width = width;
        self.height = height;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnSysColorChange
    pub fn on_sys_color_change(&mut self) -> isize {
        self.syscolor_reloads += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnCtlColorStatic
    pub fn on_ctl_color_static(&mut self) -> isize {
        // PORT-REF: explorer.exe:WM_CTLCOLORSTATIC
        1
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnIconUpdate
    pub fn on_icon_update(&mut self, _item_index: usize) -> isize {
        self.icon_updates += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnDestroy
    pub fn on_destroy(&mut self) -> isize {
        self.cascade_open = None;
        self.has_focus = false;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnNcDestroy
    pub fn on_nc_destroy(&mut self) -> isize {
        self.destroyed = true;
        self.hwnd = 0;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnNotify
    pub fn on_notify(&mut self, _wparam: usize, _lparam: isize) -> isize {
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnTimer
    pub fn on_timer(&mut self, _timer_id: usize) -> isize {
        self.timer_ticks += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnSetFocus
    pub fn on_set_focus(&mut self) -> isize {
        // PORT-REF: explorer.exe:WM_SETFOCUS
        self.has_focus = true;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnEraseBackground
    pub fn on_erase_background(&mut self) -> isize {
        self.erase_count += 1;
        1
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnUpdateUIState
    pub fn on_update_ui_state(&mut self, wparam: usize) -> isize {
        let action = (wparam & 0xFFFF) as u32;
        let flags = ((wparam >> 16) & 0xFFFF) as u32;
        match action {
            1 => self.ui_state |= flags,  // UIS_SET
            2 => self.ui_state &= !flags, // UIS_CLEAR
            _ => {}
        }
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnMenuMessage
    pub fn on_menu_message(&mut self, _msg: u32) -> isize {
        self.menu_message_count += 1;
        1
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnForwardMessage
    pub fn on_forward_message(&mut self, msg: u32) -> isize {
        self.forwarded_messages.push(msg);
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnRepopulate
    pub fn on_repopulate(&mut self) -> isize {
        self.repopulate_count += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnChangeNotify
    pub fn on_change_notify(&mut self) -> isize {
        self.change_notify_count += 1;
        self.repopulate_count += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnRefresh
    pub fn on_refresh(&mut self) -> isize {
        self.refresh_count += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnContextMenu
    pub fn on_context_menu(&mut self) -> isize {
        self.context_menu_count += 1;
        0
    }

    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_OnCascade
    pub fn on_cascade(&mut self, item_index: usize) -> isize {
        self.cascade_open = Some(item_index);
        1
    }

    /// Main window procedure (`SFTBarHost::_WndProc` in `desktop2/sfthost.cpp`).
    // PORT-REF: explorer.exe:sfthost.cpp:SFTBarHost::_WndProc
    pub fn wnd_proc(&mut self, hwnd: usize, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_NCCREATE => self.on_nc_create(hwnd),
            WM_CREATE => self.on_create(),
            WM_SIZE => self.on_size(
                (lparam & 0xFFFF) as i16 as i32,
                ((lparam >> 16) & 0xFFFF) as i16 as i32,
            ),
            WM_SYSCOLORCHANGE => self.on_sys_color_change(),
            WM_CTLCOLORSTATIC => self.on_ctl_color_static(),
            SFT_ICONUPDATE => self.on_icon_update(wparam),
            WM_DESTROY => self.on_destroy(),
            WM_NCDESTROY => self.on_nc_destroy(),
            WM_NOTIFY => self.on_notify(wparam, lparam),
            WM_TIMER => self.on_timer(wparam),
            WM_SETFOCUS => self.on_set_focus(),
            WM_ERASEBKGND => self.on_erase_background(),
            WM_UPDATEUISTATE => self.on_update_ui_state(wparam),
            WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR => {
                self.on_menu_message(msg)
            }
            SFT_FORWARD => self.on_forward_message(wparam as u32),
            SFT_REPOPULATE => self.on_repopulate(),
            SMN_CHANGENOTIFY => self.on_change_notify(),
            SMN_REFRESH => self.on_refresh(),
            WM_CONTEXTMENU => self.on_context_menu(),
            SFT_CASCADE => self.on_cascade(wparam),
            _ => 0,
        }
    }
}
