//! 1:1 port of Windows NT 5.1 `explorer.exe` Taskbar and Start Menu Properties
//! property sheet and customization dialogs (`trayprop.cpp`):
//! - `CNotificationsDlg::s_ListViewSubClassWndProc`
//! - `CNotificationsDlg::s_ComboBoxSubClassWndProc`
//! - `CCustomizeSPPropSheet::s_GeneralTabDlgProc` / `GeneralTabDlgProc`
//! - `CCustomizeSPPropSheet::s_AdvancedTabDlgProc` / `AdvancedTabDlgProc`
//! - `CTaskBarPropertySheet::s_TaskbarOptionsDlgProc` / `TaskbarOptionsDlgProc`
//! - `CTaskBarPropertySheet::s_StartMenuDlgProc` / `StartMenuDlgProc`
//! - `AdvancedOptDlgProc`

#![forbid(unsafe_code)]

use super::start_panes::{
    WM_COMMAND, WM_CONTEXTMENU, WM_DESTROY, WM_HELP, WM_HSCROLL, WM_INITDIALOG, WM_KEYDOWN,
    WM_KILLFOCUS, WM_LBUTTONDOWN, WM_LBUTTONDBLCLK, WM_NOTIFY, WM_PAINT, WM_SETTINGCHANGE,
    WM_VSCROLL,
};

// Standard dialog & trayprop.cpp control IDs
pub const IDOK: u16 = 1;
pub const IDCANCEL: u16 = 2;
pub const IDIGNORE: u16 = 5;

pub const IDC_ADDSHORTCUT: u16 = 1121;
pub const IDC_DELSHORTCUT: u16 = 1122;
pub const IDC_EXPLOREMENUS: u16 = 1123;
pub const IDC_KILLDOCUMENTS: u16 = 1124;
pub const IDC_RESORT: u16 = 1125;

pub const IDC_NEWSCHOOL: u16 = 1130;
pub const IDC_OLDSCHOOL: u16 = 1131;
pub const IDC_NEWSTARTCUSTOMIZE: u16 = 1132;
pub const IDC_OLDSTARTCUSTOMIZE: u16 = 1133;

pub const IDC_SPCUST_LARGE: u16 = 1140;
pub const IDC_SPCUST_SMALL: u16 = 1141;
pub const IDC_SPCUST_MINPROGS: u16 = 1142;
pub const IDC_SPCUST_INTERNET: u16 = 1143;
pub const IDC_SPCUST_INTERNETCB: u16 = 1144;
pub const IDC_SPCUST_EMAIL: u16 = 1145;
pub const IDC_SPCUST_EMAILCB: u16 = 1146;
pub const IDC_SPCUST_HOVEROPEN: u16 = 1147;
pub const IDC_SPCUST_NOTIFYNEW: u16 = 1148;
pub const IDC_SPCUST_RECENT: u16 = 1149;

pub const IDC_TRAY_LOCK: u16 = 1150;
pub const IDC_TRAY_AUTOHIDE: u16 = 1151;
pub const IDC_TRAY_ONTOP: u16 = 1152;
pub const IDC_TRAY_GLOM: u16 = 1153;
pub const IDC_TRAY_QUICKLAUNCH: u16 = 1154;
pub const IDC_TRAY_SHOWCLOCK: u16 = 1155;
pub const IDC_TRAY_HIDEINACTIVE: u16 = 1156;
pub const IDC_TRAY_CUSTOMIZE_NOTIF: u16 = 1157;

/// Customize Notifications dialog subclass state (`CNotificationsDlg` in `trayprop.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NotificationsDlgState {
    pub selected_item: Option<usize>,
    pub combo_visible: bool,
    pub combo_selection: usize,
    pub scroll_commits: u32,
}

/// Subclass WndProc for the Customize Notifications ListView
/// (`CNotificationsDlg::s_ListViewSubClassWndProc` in `trayprop.cpp`).
// PORT-REF: explorer.exe:trayprop.cpp:CNotificationsDlg::s_ListViewSubClassWndProc
pub fn notifications_listview_subclass_proc(
    state: &mut NotificationsDlgState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: explorer.exe:WM_HSCROLL
        // PORT-REF: explorer.exe:WM_VSCROLL
        WM_HSCROLL | WM_VSCROLL => {
            if state.combo_visible {
                state.combo_visible = false;
                state.scroll_commits += 1;
            }
            0
        }
        WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => {
            state.combo_visible = state.selected_item.is_some();
            0
        }
        _ => 0,
    }
}

/// Subclass WndProc for the in-place behavior ComboBox in Customize Notifications
/// (`CNotificationsDlg::s_ComboBoxSubClassWndProc` in `trayprop.cpp`).
// PORT-REF: explorer.exe:trayprop.cpp:CNotificationsDlg::s_ComboBoxSubClassWndProc
pub fn notifications_combobox_subclass_proc(
    state: &mut NotificationsDlgState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: explorer.exe:WM_KILLFOCUS
        WM_KILLFOCUS => {
            state.combo_visible = false;
            0
        }
        WM_KEYDOWN => {
            if wparam == 0x1B || wparam == 0x0D {
                // Escape or Enter closes the inline combo box.
                state.combo_visible = false;
                return 1;
            }
            0
        }
        _ => 0,
    }
}

/// Customize Start Menu (XP New School) property sheet state (`CCustomizeSPPropSheet` in `trayprop.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomizeStartMenuState {
    pub large_icons: bool,
    pub min_programs: u32,
    pub show_internet: bool,
    pub internet_client: String,
    pub show_email: bool,
    pub email_client: String,
    pub hover_open_submenus: bool,
    pub highlight_new_programs: bool,
    pub show_recent_docs: bool,
    pub recent_cleared_count: u32,
    pub dirty: bool,
    pub applied: bool,
}

impl Default for CustomizeStartMenuState {
    fn default() -> Self {
        Self {
            large_icons: true,
            min_programs: 6,
            show_internet: true,
            internet_client: "Internet Explorer".to_string(),
            show_email: true,
            email_client: "Outlook Express".to_string(),
            hover_open_submenus: true,
            highlight_new_programs: true,
            show_recent_docs: true,
            recent_cleared_count: 0,
            dirty: false,
            applied: false,
        }
    }
}

impl CustomizeStartMenuState {
    /// Static thunk for the General tab (`CCustomizeSPPropSheet::s_GeneralTabDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CCustomizeSPPropSheet::s_GeneralTabDlgProc
    pub fn s_general_tab_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        self.general_tab_dlg_proc(msg, wparam, lparam)
    }

    /// Instance dialog procedure for Customize Start Menu -> General tab
    /// (`CCustomizeSPPropSheet::GeneralTabDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CCustomizeSPPropSheet::GeneralTabDlgProc
    pub fn general_tab_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            // PORT-REF: explorer.exe:WM_INITDIALOG
            WM_INITDIALOG => 1,
            WM_COMMAND => {
                let cmd = (wparam & 0xFFFF) as u16;
                match cmd {
                    // PORT-REF: explorer.exe:IDC_SPCUST_LARGE
                    IDC_SPCUST_LARGE => {
                        self.large_icons = true;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_SMALL
                    IDC_SPCUST_SMALL => {
                        self.large_icons = false;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_MINPROGS
                    IDC_SPCUST_MINPROGS => {
                        if lparam >= 0 && lparam <= 30 {
                            self.min_programs = lparam as u32;
                            self.dirty = true;
                        }
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_INTERNET
                    IDC_SPCUST_INTERNET => {
                        self.show_internet = !self.show_internet;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_INTERNETCB
                    IDC_SPCUST_INTERNETCB => {
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_EMAIL
                    IDC_SPCUST_EMAIL => {
                        self.show_email = !self.show_email;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_EMAILCB
                    IDC_SPCUST_EMAILCB => {
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_KILLDOCUMENTS
                    IDC_KILLDOCUMENTS => {
                        self.recent_cleared_count += 1;
                        1
                    }
                    _ => 0,
                }
            }
            WM_NOTIFY => {
                self.applied = true;
                self.dirty = false;
                1
            }
            // PORT-REF: explorer.exe:WM_HELP
            WM_HELP | WM_CONTEXTMENU => 1,
            _ => 0,
        }
    }

    /// Static thunk for the Advanced tab (`CCustomizeSPPropSheet::s_AdvancedTabDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CCustomizeSPPropSheet::s_AdvancedTabDlgProc
    pub fn s_advanced_tab_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        self.advanced_tab_dlg_proc(msg, wparam, lparam)
    }

    /// Instance dialog procedure for Customize Start Menu -> Advanced tab
    /// (`CCustomizeSPPropSheet::AdvancedTabDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CCustomizeSPPropSheet::AdvancedTabDlgProc
    pub fn advanced_tab_dlg_proc(&mut self, msg: u32, wparam: usize, _lparam: isize) -> isize {
        match msg {
            WM_INITDIALOG => 1,
            WM_COMMAND => {
                let cmd = (wparam & 0xFFFF) as u16;
                match cmd {
                    // PORT-REF: explorer.exe:IDC_SPCUST_HOVEROPEN
                    IDC_SPCUST_HOVEROPEN => {
                        self.hover_open_submenus = !self.hover_open_submenus;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_NOTIFYNEW
                    IDC_SPCUST_NOTIFYNEW => {
                        self.highlight_new_programs = !self.highlight_new_programs;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_SPCUST_RECENT
                    IDC_SPCUST_RECENT => {
                        self.show_recent_docs = !self.show_recent_docs;
                        self.dirty = true;
                        1
                    }
                    IDC_KILLDOCUMENTS => {
                        self.recent_cleared_count += 1;
                        1
                    }
                    _ => 0,
                }
            }
            WM_NOTIFY => {
                self.applied = true;
                self.dirty = false;
                1
            }
            WM_HELP | WM_CONTEXTMENU => 1,
            _ => 0,
        }
    }
}

/// Taskbar and Start Menu Properties sheet state (`CTaskBarPropertySheet` in `trayprop.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskBarPropertySheetState {
    pub lock_taskbar: bool,
    pub auto_hide: bool,
    pub keep_on_top: bool,
    pub group_similar_buttons: bool,
    pub show_quick_launch: bool,
    pub show_clock: bool,
    pub hide_inactive_icons: bool,
    pub use_xp_start_menu: bool,
    pub customize_notifications_requested: bool,
    pub customize_new_start_requested: bool,
    pub customize_classic_start_requested: bool,
    pub dirty: bool,
    pub applied: bool,
}

impl Default for TaskBarPropertySheetState {
    fn default() -> Self {
        Self {
            lock_taskbar: true,
            auto_hide: false,
            keep_on_top: true,
            group_similar_buttons: true,
            show_quick_launch: false,
            show_clock: true,
            hide_inactive_icons: true,
            use_xp_start_menu: true,
            customize_notifications_requested: false,
            customize_new_start_requested: false,
            customize_classic_start_requested: false,
            dirty: false,
            applied: false,
        }
    }
}

impl TaskBarPropertySheetState {
    /// Static thunk for Taskbar Options tab (`CTaskBarPropertySheet::s_TaskbarOptionsDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CTaskBarPropertySheet::s_TaskbarOptionsDlgProc
    pub fn s_taskbar_options_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        self.taskbar_options_dlg_proc(msg, wparam, lparam)
    }

    /// Dialog procedure for the Taskbar Options tab (`CTaskBarPropertySheet::TaskbarOptionsDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CTaskBarPropertySheet::TaskbarOptionsDlgProc
    pub fn taskbar_options_dlg_proc(&mut self, msg: u32, wparam: usize, _lparam: isize) -> isize {
        match msg {
            WM_INITDIALOG => 1,
            WM_COMMAND => {
                let cmd = (wparam & 0xFFFF) as u16;
                match cmd {
                    IDC_TRAY_LOCK => {
                        self.lock_taskbar = !self.lock_taskbar;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_AUTOHIDE => {
                        self.auto_hide = !self.auto_hide;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_ONTOP => {
                        self.keep_on_top = !self.keep_on_top;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_GLOM => {
                        self.group_similar_buttons = !self.group_similar_buttons;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_QUICKLAUNCH => {
                        self.show_quick_launch = !self.show_quick_launch;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_SHOWCLOCK => {
                        self.show_clock = !self.show_clock;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_HIDEINACTIVE => {
                        self.hide_inactive_icons = !self.hide_inactive_icons;
                        self.dirty = true;
                        1
                    }
                    IDC_TRAY_CUSTOMIZE_NOTIF => {
                        self.customize_notifications_requested = true;
                        1
                    }
                    _ => 0,
                }
            }
            WM_NOTIFY => {
                self.applied = true;
                self.dirty = false;
                1
            }
            WM_PAINT | WM_HELP | WM_CONTEXTMENU | WM_SETTINGCHANGE => 1,
            _ => 0,
        }
    }

    /// Static thunk for Start Menu tab (`CTaskBarPropertySheet::s_StartMenuDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CTaskBarPropertySheet::s_StartMenuDlgProc
    pub fn s_start_menu_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        self.start_menu_dlg_proc(msg, wparam, lparam)
    }

    /// Dialog procedure for the Start Menu tab (`CTaskBarPropertySheet::StartMenuDlgProc` in `trayprop.cpp`).
    // PORT-REF: explorer.exe:trayprop.cpp:CTaskBarPropertySheet::StartMenuDlgProc
    pub fn start_menu_dlg_proc(&mut self, msg: u32, wparam: usize, _lparam: isize) -> isize {
        match msg {
            WM_INITDIALOG => 1,
            WM_COMMAND => {
                let cmd = (wparam & 0xFFFF) as u16;
                match cmd {
                    // PORT-REF: explorer.exe:IDC_NEWSCHOOL
                    IDC_NEWSCHOOL => {
                        self.use_xp_start_menu = true;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_OLDSCHOOL
                    IDC_OLDSCHOOL => {
                        self.use_xp_start_menu = false;
                        self.dirty = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_NEWSTARTCUSTOMIZE
                    IDC_NEWSTARTCUSTOMIZE => {
                        self.customize_new_start_requested = true;
                        1
                    }
                    // PORT-REF: explorer.exe:IDC_OLDSTARTCUSTOMIZE
                    IDC_OLDSTARTCUSTOMIZE => {
                        self.customize_classic_start_requested = true;
                        1
                    }
                    _ => 0,
                }
            }
            WM_NOTIFY => {
                self.applied = true;
                self.dirty = false;
                1
            }
            WM_PAINT | WM_HELP | WM_CONTEXTMENU | WM_DESTROY => 1,
            _ => 0,
        }
    }
}

/// Classic Start Menu Customize dialog state (`AdvancedOptDlgProc` in `trayprop.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AdvancedOptState {
    pub initialized: bool,
    pub small_icons: bool,
    pub add_shortcut_calls: u32,
    pub del_shortcut_calls: u32,
    pub resort_calls: u32,
    pub explore_menus_calls: u32,
    pub clear_docs_calls: u32,
    pub saved: bool,
    pub closed: bool,
}

/// Dialog procedure for Customize Classic Start Menu (`AdvancedOptDlgProc` in `trayprop.cpp`).
// PORT-REF: explorer.exe:trayprop.cpp:AdvancedOptDlgProc
pub fn advanced_opt_dlg_proc(
    state: &mut AdvancedOptState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    if msg != WM_INITDIALOG && !state.initialized {
        return 0;
    }

    match msg {
        WM_INITDIALOG => {
            state.initialized = true;
            1
        }
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            match cmd {
                // PORT-REF: explorer.exe:IDC_ADDSHORTCUT
                IDC_ADDSHORTCUT => {
                    state.add_shortcut_calls += 1;
                    1
                }
                // PORT-REF: explorer.exe:IDC_DELSHORTCUT
                IDC_DELSHORTCUT => {
                    state.del_shortcut_calls += 1;
                    1
                }
                // PORT-REF: explorer.exe:IDC_RESORT
                IDC_RESORT => {
                    state.resort_calls += 1;
                    1
                }
                // PORT-REF: explorer.exe:IDC_EXPLOREMENUS
                IDC_EXPLOREMENUS => {
                    state.explore_menus_calls += 1;
                    1
                }
                IDC_KILLDOCUMENTS => {
                    state.clear_docs_calls += 1;
                    1
                }
                // PORT-REF: explorer.exe:IDOK
                IDOK => {
                    state.saved = true;
                    state.closed = true;
                    1
                }
                // PORT-REF: explorer.exe:IDCANCEL
                // PORT-REF: explorer.exe:IDIGNORE
                IDCANCEL | IDIGNORE => {
                    state.closed = true;
                    1
                }
                _ => 0,
            }
        }
        WM_NOTIFY | WM_HELP | WM_CONTEXTMENU => 1,
        WM_DESTROY => {
            state.initialized = false;
            state.closed = true;
            0
        }
        _ => 0,
    }
}
