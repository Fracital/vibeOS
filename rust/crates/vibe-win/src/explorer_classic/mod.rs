#![forbid(unsafe_code)]

//! Clean-room 1:1 Classic Windows Explorer (`explorer.exe`) and Program Manager (`progman.exe`)
//! implementation for Windows 3.x/NT 3.x, 95, 98, ME, NT 4.0, 2000, and XP Luna.
//!
//! Aligns cleanly with `explorer_hot` (Windows 7/8.1/10/11) while providing the full
//! Win32 Shell and Explorer API surface (`SHAppBarMessage`, `Shell_NotifyIconW/A/GetRect`,
//! `RegisterShellHookWindow`, `SetTaskmanWindow`, `SetProgmanWindow`, `ITaskbarList1..4`,
//! `IShellBrowser`/`IShellView`/`IFolderView`, `IStartMenuPinnedList`, `ITrayDeskBand`).

pub mod editions;
pub mod shell_apis;

pub use editions::{
    ClassicEditionProfile, ClassicExplorerEdition, ClassicTaskbarMetrics, ClassicWindowRole,
    LiveWindowNode, StartMenuHostKind, TaskListControlKind, WindowHierarchyNode,
    CLASSIC_METRICS_28PX, CLASSIC_METRICS_NONE, PROFILE_WIN2000, PROFILE_WIN31_PROGMAN,
    PROFILE_WIN95, PROFILE_WIN98, PROFILE_WINME, PROFILE_WINNT4, PROFILE_WINXP_LUNA,
    XP_LUNA_METRICS_30PX,
};
pub use shell_apis::{
    AppBarData, AppBarManager, AppBarNotification, BalloonNotification, Bool, Guid, Hicon, Hresult,
    Hwnd, IFolderView, IShellBrowser, IShellView, IStartMenuPinnedList, ITaskbarList,
    ITaskbarList2, ITaskbarList3, ITaskbarList4, ITrayDeskBand, NotifyIconDataA, NotifyIconDataW,
    NotifyIconIdentifier, NotifyIconManager, Rect, RegisteredAppBar, ShellBrowserHost,
    ShellFolderItem, ShellHookEvent, ShellHookRegistry, ShellViewState, StartMenuPinnedList,
    TaskbarListService, TaskbarWindowEntry, ThumbButton, TrayDeskBandManager, TrayNotifyIcon,
    UintPtr, ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_ACTIVATE, ABM_GETAUTOHIDEBAR,
    ABM_GETAUTOHIDEBAREX, ABM_GETSTATE, ABM_GETTASKBARPOS, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE,
    ABM_SETAUTOHIDEBAR, ABM_SETAUTOHIDEBAREX, ABM_SETPOS, ABM_SETSTATE, ABM_WINDOWPOSCHANGED,
    ABN_FULLSCREENAPP, ABN_POSCHANGED, ABN_STATECHANGE, ABN_WINDOWARRANGE, ABS_ALWAYSONTOP,
    ABS_AUTOHIDE, CLSID_ADDRESS_BAND, CLSID_DESKTOP_BAND, CLSID_QUICK_LAUNCH_BAND, E_FAIL,
    E_HANDLE, E_INVALIDARG, E_NOINTERFACE, E_NOTIMPL, E_POINTER, FALSE, FVM_DETAILS, FVM_ICON,
    FVM_LIST, FVM_SMALLICON, FVM_THUMBNAIL, FVM_TILE, HSHELL_ACCESSIBILITYSTATE,
    HSHELL_ACTIVATESHELLWINDOW, HSHELL_APPCOMMAND, HSHELL_FLASH, HSHELL_GETMINRECT,
    HSHELL_LANGUAGE, HSHELL_REDRAW, HSHELL_RUDEAPPACTIVATED, HSHELL_TASKMAN,
    HSHELL_WINDOWACTIVATED, HSHELL_WINDOWCREATED, HSHELL_WINDOWDESTROYED, HSHELL_WINDOWREPLACED,
    MAX_THUMBBUTTONS, NIF_GUID, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_REALTIME, NIF_SHOWTIP,
    NIF_STATE, NIF_TIP, NIIF_ERROR, NIIF_INFO, NIIF_NONE, NIIF_NOSOUND, NIIF_USER, NIIF_WARNING,
    NIM_ADD, NIM_DELETE, NIM_MODIFY, NIM_SETFOCUS, NIM_SETVERSION, NIS_HIDDEN, NIS_SHAREDICON,
    NOTIFYICON_VERSION, NOTIFYICON_VERSION_4, NOTIFYICON_VERSION_LEGACY, SBSP_ABSOLUTE,
    SBSP_DEFBROWSER, SBSP_NAVIGATEBACK, SBSP_NAVIGATEFORWARD, SBSP_NEWBROWSER, SBSP_PARENT,
    SBSP_RELATIVE, SBSP_SAMEBROWSER, SPI_GETWORKAREA, SPI_SETWORKAREA, STPF_NONE,
    STPF_USEAPPPEEKALWAYS, STPF_USEAPPPEEKWHENACTIVE, STPF_USEAPPTHUMBNAILALWAYS,
    STPF_USEAPPTHUMBNAILWHENACTIVE, S_FALSE, S_OK, TBPF_ERROR, TBPF_INDETERMINATE,
    TBPF_NOPROGRESS, TBPF_NORMAL, TBPF_PAUSED, THBF_DISABLED, THBF_DISMISSONCLICK, THBF_ENABLED,
    THBF_HIDDEN, THBF_NOBACKGROUND, THBF_NONINTERACTIVE, THBN_CLICKED, THB_BITMAP, THB_FLAGS,
    THB_ICON, THB_TOOLTIP, TRUE,
};

/// Unified Classic Explorer / Program Manager host combining the edition's authentic
/// Win32 window hierarchy with `SHAppBarMessage`, `Shell_NotifyIcon`, `ShellHookRegistry`,
/// `ITaskbarList1..4`, `IShellBrowser`/`IShellView`/`IFolderView`, `IStartMenuPinnedList`,
/// and `ITrayDeskBand`.
#[derive(Debug, Clone)]
pub struct ClassicExplorerHost {
    pub edition: ClassicExplorerEdition,
    pub profile: &'static ClassicEditionProfile,
    pub screen_rect: Rect,
    pub window_tree: Vec<LiveWindowNode>,
    pub appbars: AppBarManager,
    pub notify_icons: NotifyIconManager,
    pub shell_hooks: ShellHookRegistry,
    pub taskbar_list: TaskbarListService,
    pub shell_browser: ShellBrowserHost,
    pub start_pinned: StartMenuPinnedList,
    pub tray_desk_bands: TrayDeskBandManager,
    pub start_menu_open: bool,
    pub clock_text: String,
}

impl ClassicExplorerHost {
    const BASE_HWND: Hwnd = 0x0001_0000;

    /// Initializes a Classic Explorer (or Program Manager) desktop session for `edition`.
    pub fn new(edition: ClassicExplorerEdition, screen_width: i32, screen_height: i32) -> Self {
        let profile = edition.profile();
        let screen_w = screen_width.max(320);
        let screen_h = screen_height.max(240);
        let screen_rect = Rect::new(0, 0, screen_w, screen_h);

        let window_tree = edition.instantiate_window_tree(Self::BASE_HWND);
        let progman_hwnd = window_tree
            .iter()
            .find(|n| n.role == ClassicWindowRole::Progman)
            .map(|n| n.hwnd)
            .unwrap_or(0);
        let tray_hwnd = window_tree
            .iter()
            .find(|n| n.role == ClassicWindowRole::ShellTrayWnd)
            .map(|n| n.hwnd)
            .unwrap_or(0);

        let mut shell_hooks = ShellHookRegistry::new();
        if progman_hwnd != 0 {
            shell_hooks.set_progman_window(progman_hwnd);
        }
        if tray_hwnd != 0 {
            shell_hooks.set_taskman_window(tray_hwnd);
            shell_hooks.register_shell_hook_window(tray_hwnd);
        } else if progman_hwnd != 0 {
            shell_hooks.set_taskman_window(progman_hwnd);
        }

        let taskbar_h = profile.metrics.taskbar_height_px;
        let appbars = AppBarManager::new(screen_w, screen_h, tray_hwnd, ABE_BOTTOM, taskbar_h);

        let tray_origin_x = (screen_w - profile.metrics.clock_min_width_px - 80).max(0);
        let tray_origin_y = if taskbar_h > 0 {
            screen_h - taskbar_h + ((taskbar_h - profile.metrics.tray_icon_size_px).max(0) / 2)
        } else {
            0
        };
        let notify_icons = NotifyIconManager::new(
            tray_origin_x,
            tray_origin_y,
            profile.metrics.tray_icon_size_px.max(16),
            profile.metrics.tray_icon_padding_px,
        );

        let mut taskbar_list = TaskbarListService::new();
        let _ = taskbar_list.hr_init();

        let desktop_items: Vec<ShellFolderItem> = profile
            .authentic_desktop_items
            .iter()
            .enumerate()
            .map(|(idx, &name)| ShellFolderItem {
                id: (idx as u32) + 1,
                display_name: String::from(name),
                is_folder: true,
                size_bytes: 0,
                position: (
                    16,
                    16 + (idx as i32) * profile.metrics.desktop_icon_cell_h,
                ),
                selected: false,
            })
            .collect();
        let shell_browser = ShellBrowserHost::new(progman_hwnd, "Desktop", desktop_items);

        let mut tray_desk_bands = TrayDeskBandManager::new();
        if profile.has_quick_launch_band {
            if profile.quick_launch_visible_by_default {
                let _ = tray_desk_bands.show_desk_band(CLSID_QUICK_LAUNCH_BAND);
            } else {
                let _ = tray_desk_bands.hide_desk_band(CLSID_QUICK_LAUNCH_BAND);
            }
        }

        Self {
            edition,
            profile,
            screen_rect,
            window_tree,
            appbars,
            notify_icons,
            shell_hooks,
            taskbar_list,
            shell_browser,
            start_pinned: StartMenuPinnedList::new(),
            tray_desk_bands,
            start_menu_open: false,
            clock_text: String::from("12:00 PM"),
        }
    }

    /// Finds the first live window in this edition's hierarchy matching `class_name`.
    pub fn find_window_by_class(&self, class_name: &str) -> Option<&LiveWindowNode> {
        self.window_tree.iter().find(|n| n.class_name == class_name)
    }

    /// Finds the first live window matching `role`.
    pub fn find_window_by_role(&self, role: ClassicWindowRole) -> Option<&LiveWindowNode> {
        self.window_tree.iter().find(|n| n.role == role)
    }

    /// Current desktop workarea after subtracting the taskbar and docked AppBars.
    pub const fn work_area(&self) -> Rect {
        self.appbars.work_area
    }

    /// Toggles visibility of the edition's Start Menu host (`BaseBar`/`MenuSite` or `DV2ControlHost`).
    pub fn toggle_start_menu(&mut self) -> bool {
        if !self.profile.has_taskbar {
            return false;
        }
        self.start_menu_open = !self.start_menu_open;
        for node in &mut self.window_tree {
            if matches!(
                node.role,
                ClassicWindowRole::StartMenuHost | ClassicWindowRole::StartMenuSite
            ) {
                node.visible = self.start_menu_open;
            }
        }
        self.start_menu_open
    }

    /// Handles a display resolution change across AppBars and tray icon anchor geometry.
    pub fn handle_display_change(&mut self, screen_width: i32, screen_height: i32) {
        let w = screen_width.max(320);
        let h = screen_height.max(240);
        self.screen_rect = Rect::new(0, 0, w, h);
        self.appbars.set_screen_size(w, h);
        let taskbar_h = self.profile.metrics.taskbar_height_px;
        self.notify_icons.tray_origin_x = (w - self.profile.metrics.clock_min_width_px - 80).max(0);
        self.notify_icons.tray_origin_y = if taskbar_h > 0 {
            h - taskbar_h + ((taskbar_h - self.profile.metrics.tray_icon_size_px).max(0) / 2)
        } else {
            0
        };
    }

    /// Win32 `SHAppBarMessage`.
    pub fn sh_app_bar_message(&mut self, message: u32, data: &mut AppBarData) -> UintPtr {
        self.appbars.sh_app_bar_message(message, data)
    }

    /// Win32 `Shell_NotifyIconW`.
    pub fn shell_notify_icon_w(&mut self, message: u32, data: &NotifyIconDataW) -> Bool {
        self.notify_icons.shell_notify_icon_w(message, data)
    }

    /// Win32 `Shell_NotifyIconA`.
    pub fn shell_notify_icon_a(&mut self, message: u32, data: &NotifyIconDataA) -> Bool {
        self.notify_icons.shell_notify_icon_a(message, data)
    }

    /// Win32 `Shell_NotifyIconGetRect`.
    pub fn shell_notify_icon_get_rect(
        &self,
        identifier: &NotifyIconIdentifier,
        out_rect: &mut Rect,
    ) -> Hresult {
        self.notify_icons
            .shell_notify_icon_get_rect(identifier, out_rect)
    }

    /// Win32 `RegisterShellHookWindow`.
    pub fn register_shell_hook_window(&mut self, hwnd: Hwnd) -> Bool {
        self.shell_hooks.register_shell_hook_window(hwnd)
    }

    /// Win32 `DeregisterShellHookWindow`.
    pub fn deregister_shell_hook_window(&mut self, hwnd: Hwnd) -> Bool {
        self.shell_hooks.deregister_shell_hook_window(hwnd)
    }

    /// Win32 `SetTaskmanWindow`.
    pub fn set_taskman_window(&mut self, hwnd: Hwnd) -> Bool {
        self.shell_hooks.set_taskman_window(hwnd)
    }

    /// Win32 `SetProgmanWindow`.
    pub fn set_progman_window(&mut self, hwnd: Hwnd) -> Bool {
        self.shell_hooks.set_progman_window(hwnd)
    }

    /// Win32 `GetShellWindow`.
    pub const fn get_shell_window(&self) -> Hwnd {
        self.shell_hooks.get_shell_window()
    }

    /// Win32 `GetTaskmanWindow`.
    pub const fn get_taskman_window(&self) -> Hwnd {
        self.shell_hooks.get_taskman_window()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_seven_classic_editions_have_authentic_hierarchies_and_metrics() {
        for edition in ClassicExplorerEdition::ALL {
            let host = ClassicExplorerHost::new(edition, 1024, 768);
            let p = host.profile;
            assert_eq!(p.edition, edition);
            assert!(host.find_window_by_class("Progman").is_some());
            assert_eq!(
                host.get_shell_window(),
                host.find_window_by_class("Progman").unwrap().hwnd
            );

            match edition {
                ClassicExplorerEdition::Win31Progman => {
                    assert_eq!(p.shell_executable, "progman.exe");
                    assert!(!p.has_taskbar);
                    assert_eq!(p.metrics.taskbar_height_px, 0);
                    assert_eq!(p.task_list_control, TaskListControlKind::None);
                    assert_eq!(p.start_menu_host, StartMenuHostKind::ProgmanMdi);
                    assert!(host.find_window_by_class("MDIClient").is_some());
                    assert!(host.find_window_by_class("PMGroup").is_some());
                    assert!(host.find_window_by_class("Shell_TrayWnd").is_none());
                    assert_eq!(host.work_area(), Rect::new(0, 0, 1024, 768));
                }
                ClassicExplorerEdition::Win95 | ClassicExplorerEdition::WinNt4 => {
                    assert_eq!(p.shell_executable, "explorer.exe");
                    assert!(p.has_taskbar);
                    assert!(!p.has_rebar);
                    assert!(!p.has_quick_launch_band);
                    assert_eq!(p.metrics.taskbar_height_px, 28);
                    assert_eq!(p.task_list_control, TaskListControlKind::SysTabControl32);
                    assert_eq!(p.start_menu_host, StartMenuHostKind::BaseBarMenuSite);
                    assert!(host.find_window_by_class("Shell_TrayWnd").is_some());
                    assert!(host.find_window_by_class("Button").is_some());
                    assert!(host.find_window_by_class("ReBarWindow32").is_none());
                    assert!(host.find_window_by_class("MSTaskSwWClass").is_some());
                    assert!(host.find_window_by_class("SysTabControl32").is_some());
                    assert!(host.find_window_by_class("TrayNotifyWnd").is_some());
                    assert!(host.find_window_by_class("TrayClockWClass").is_some());
                    assert!(host.find_window_by_class("BaseBar").is_some());
                    assert!(host.find_window_by_class("MenuSite").is_some());
                    assert!(host.find_window_by_class("SHELLDLL_DefView").is_some());
                    assert!(host.find_window_by_class("SysListView32").is_some());
                    assert_eq!(host.work_area(), Rect::new(0, 0, 1024, 740));
                }
                ClassicExplorerEdition::Win98
                | ClassicExplorerEdition::WinMe
                | ClassicExplorerEdition::Win2000 => {
                    assert_eq!(p.shell_executable, "explorer.exe");
                    assert!(p.has_taskbar);
                    assert!(p.has_rebar);
                    assert!(p.has_quick_launch_band);
                    assert!(p.quick_launch_visible_by_default);
                    assert_eq!(p.metrics.taskbar_height_px, 28);
                    assert_eq!(p.task_list_control, TaskListControlKind::SysTabControl32);
                    assert_eq!(p.start_menu_host, StartMenuHostKind::BaseBarMenuSite);
                    assert!(host.find_window_by_class("ReBarWindow32").is_some());
                    assert_eq!(
                        host.find_window_by_role(ClassicWindowRole::QuickLaunchToolbar)
                            .unwrap()
                            .class_name,
                        "ToolbarWindow32"
                    );
                    assert!(host.find_window_by_class("SysTabControl32").is_some());
                    assert!(host.find_window_by_class("BaseBar").is_some());
                    assert!(host.find_window_by_class("MenuSite").is_some());
                    assert_eq!(
                        host.tray_desk_bands.is_desk_band_shown(CLSID_QUICK_LAUNCH_BAND),
                        S_OK
                    );
                    assert_eq!(host.work_area(), Rect::new(0, 0, 1024, 740));
                }
                ClassicExplorerEdition::WinXpLuna => {
                    assert_eq!(p.shell_executable, "explorer.exe");
                    assert!(p.has_taskbar);
                    assert!(p.has_rebar);
                    assert!(p.has_quick_launch_band);
                    assert!(!p.quick_launch_visible_by_default);
                    assert!(p.has_sys_pager);
                    assert!(p.supports_taskbar_grouping);
                    assert_eq!(p.metrics.taskbar_height_px, 30);
                    assert_eq!(p.task_list_control, TaskListControlKind::ToolbarWindow32);
                    assert_eq!(p.start_menu_host, StartMenuHostKind::Dv2ControlHost);
                    assert!(host.find_window_by_class("SysTabControl32").is_none());
                    assert_eq!(
                        host.find_window_by_role(ClassicWindowRole::TaskListControl)
                            .unwrap()
                            .class_name,
                        "ToolbarWindow32"
                    );
                    assert!(host.find_window_by_class("SysPager").is_some());
                    assert!(host.find_window_by_class("DV2ControlHost").is_some());
                    assert!(host.find_window_by_class("BaseBar").is_none());
                    assert_eq!(
                        host.tray_desk_bands.is_desk_band_shown(CLSID_QUICK_LAUNCH_BAND),
                        S_FALSE
                    );
                    assert_eq!(host.work_area(), Rect::new(0, 0, 1024, 738));
                }
            }
        }
    }

    #[test]
    fn sh_app_bar_message_all_commands_and_workarea_subtraction() {
        let mut host = ClassicExplorerHost::new(ClassicExplorerEdition::WinXpLuna, 1280, 1024);
        assert_eq!(host.work_area(), Rect::new(0, 0, 1280, 994));

        // ABM_GETTASKBARPOS & ABM_GETSTATE.
        let mut tb = AppBarData::new(0);
        assert_eq!(host.sh_app_bar_message(ABM_GETTASKBARPOS, &mut tb), 1);
        assert_eq!(tb.edge, ABE_BOTTOM);
        assert_eq!(tb.rc, Rect::new(0, 994, 1280, 1024));
        assert_eq!(
            host.sh_app_bar_message(ABM_GETSTATE, &mut tb),
            ABS_ALWAYSONTOP as UintPtr
        );

        // Register a right-docked AppBar (64px wide) and verify workarea subtraction.
        let mut bar = AppBarData {
            cb_size: AppBarData::STRUCT_SIZE,
            hwnd: 0x5001,
            callback_message: 0x0401,
            edge: ABE_RIGHT,
            rc: Rect::new(1216, 0, 1280, 1024),
            lparam: 0,
        };
        assert_eq!(host.sh_app_bar_message(ABM_NEW, &mut bar), 1);
        // Duplicate ABM_NEW must fail.
        assert_eq!(host.sh_app_bar_message(ABM_NEW, &mut bar), 0);

        assert_eq!(host.sh_app_bar_message(ABM_QUERYPOS, &mut bar), 1);
        assert_eq!(bar.rc, Rect::new(1216, 0, 1280, 994));

        assert_eq!(host.sh_app_bar_message(ABM_SETPOS, &mut bar), 1);
        assert_eq!(host.work_area(), Rect::new(0, 0, 1216, 994));
        assert_eq!(
            *host.appbars.spi_setworkarea_history.last().unwrap(),
            Rect::new(0, 0, 1216, 994)
        );

        // Dock a second top AppBar (40px tall) and verify stacked subtraction.
        let mut top_bar = AppBarData {
            cb_size: AppBarData::STRUCT_SIZE,
            hwnd: 0x5002,
            callback_message: 0x0402,
            edge: ABE_TOP,
            rc: Rect::new(0, 0, 1280, 40),
            lparam: 0,
        };
        assert_eq!(host.sh_app_bar_message(ABM_NEW, &mut top_bar), 1);
        assert_eq!(host.sh_app_bar_message(ABM_SETPOS, &mut top_bar), 1);
        assert_eq!(top_bar.rc, Rect::new(0, 0, 1216, 40));
        assert_eq!(host.work_area(), Rect::new(0, 40, 1216, 994));

        // ABM_ACTIVATE & ABM_WINDOWPOSCHANGED.
        assert_eq!(host.sh_app_bar_message(ABM_ACTIVATE, &mut bar), 1);
        assert_eq!(host.appbars.last_activated_hwnd, Some(0x5001));
        assert_eq!(host.sh_app_bar_message(ABM_WINDOWPOSCHANGED, &mut bar), 1);

        // ABM_SETAUTOHIDEBAR / ABM_GETAUTOHIDEBAR & *EX variants.
        let mut ah = AppBarData {
            cb_size: AppBarData::STRUCT_SIZE,
            hwnd: 0x5001,
            callback_message: 0,
            edge: ABE_LEFT,
            rc: Rect::new(0, 0, 1280, 1024),
            lparam: 1,
        };
        assert_eq!(host.sh_app_bar_message(ABM_SETAUTOHIDEBAR, &mut ah), 1);
        assert_eq!(
            host.sh_app_bar_message(ABM_GETAUTOHIDEBAR, &mut ah),
            0x5001 as UintPtr
        );
        // Competing hwnd on same edge must fail.
        let mut ah_conflict = ah;
        ah_conflict.hwnd = 0x5002;
        assert_eq!(
            host.sh_app_bar_message(ABM_SETAUTOHIDEBAR, &mut ah_conflict),
            0
        );
        assert_eq!(host.sh_app_bar_message(ABM_SETAUTOHIDEBAREX, &mut ah), 1);
        assert_eq!(
            host.sh_app_bar_message(ABM_GETAUTOHIDEBAREX, &mut ah),
            0x5001 as UintPtr
        );

        // ABM_SETSTATE to ABS_AUTOHIDE restores taskbar 30px height to workarea.
        let mut st = AppBarData {
            lparam: (ABS_AUTOHIDE | ABS_ALWAYSONTOP) as isize,
            ..AppBarData::new(0)
        };
        assert_eq!(host.sh_app_bar_message(ABM_SETSTATE, &mut st), 1);
        assert_eq!(host.work_area(), Rect::new(0, 40, 1216, 1024));

        // ABM_REMOVE restores full workarea.
        assert_eq!(host.sh_app_bar_message(ABM_REMOVE, &mut bar), 1);
        assert_eq!(host.sh_app_bar_message(ABM_REMOVE, &mut top_bar), 1);
        assert_eq!(host.work_area(), Rect::new(0, 0, 1280, 1024));
    }

    #[test]
    fn shell_notify_icon_w_a_get_rect_and_balloon_suppression() {
        let mut host = ClassicExplorerHost::new(ClassicExplorerEdition::WinXpLuna, 1024, 768);
        assert!(host.notify_icons.suppress_balloons);

        // Add icon via Shell_NotifyIconW.
        let mut nid = NotifyIconDataW {
            hwnd: 0x6001,
            id: 1,
            flags: NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP | NIF_REALTIME,
            callback_message: 0x0500,
            icon: 0x1111,
            tip: String::from("Volume"),
            ..NotifyIconDataW::default()
        };
        assert_eq!(host.shell_notify_icon_w(NIM_ADD, &nid), TRUE);

        // Set version to v3 and v4.
        nid.timeout_or_version = NOTIFYICON_VERSION;
        assert_eq!(host.shell_notify_icon_w(NIM_SETVERSION, &nid), TRUE);
        assert_eq!(host.notify_icons.icons[0].version, NOTIFYICON_VERSION);
        nid.timeout_or_version = NOTIFYICON_VERSION_4;
        assert_eq!(host.shell_notify_icon_w(NIM_SETVERSION, &nid), TRUE);
        assert_eq!(host.notify_icons.icons[0].version, NOTIFYICON_VERSION_4);

        // XP NIF_INFO balloon is suppressed by default.
        let balloon = NotifyIconDataW {
            hwnd: 0x6001,
            id: 1,
            flags: NIF_INFO,
            info_title: String::from("Unused Desktop Icons"),
            info: String::from("There are unused icons on your desktop."),
            info_flags: NIIF_INFO,
            ..NotifyIconDataW::default()
        };
        assert_eq!(host.shell_notify_icon_w(NIM_MODIFY, &balloon), TRUE);
        assert_eq!(host.notify_icons.suppressed_balloon_count, 1);
        assert!(host.notify_icons.delivered_balloons.is_empty());

        // Opting out of suppression delivers subsequent balloons.
        host.notify_icons.set_suppress_balloons(false);
        assert_eq!(host.shell_notify_icon_w(NIM_MODIFY, &balloon), TRUE);
        assert_eq!(host.notify_icons.delivered_balloons.len(), 1);

        // Add second icon via Shell_NotifyIconA (ANSI C string) with GUID.
        let guid = Guid::new(0xABCD_1234, 0x1111, 0x2222, [1, 2, 3, 4, 5, 6, 7, 8]);
        let nid_a = NotifyIconDataA {
            hwnd: 0x6002,
            id: 2,
            flags: NIF_ICON | NIF_TIP | NIF_GUID,
            icon: 0x2222,
            tip: b"Safely Remove Hardware\0ignored".to_vec(),
            guid_item: guid,
            ..NotifyIconDataA::default()
        };
        assert_eq!(host.shell_notify_icon_a(NIM_ADD, &nid_a), TRUE);
        assert_eq!(host.notify_icons.icons[1].tip, "Safely Remove Hardware");

        // NIM_SETFOCUS and Shell_NotifyIconGetRect.
        assert_eq!(host.shell_notify_icon_a(NIM_SETFOCUS, &nid_a), TRUE);
        assert_eq!(host.notify_icons.focused_icon, Some((0x6002, 2)));

        let mut rc0 = Rect::default();
        let mut rc1 = Rect::default();
        assert_eq!(
            host.shell_notify_icon_get_rect(
                &NotifyIconIdentifier {
                    cb_size: 32,
                    hwnd: 0x6001,
                    id: 1,
                    guid_item: Guid::ZERO,
                },
                &mut rc0,
            ),
            S_OK
        );
        assert_eq!(
            host.shell_notify_icon_get_rect(
                &NotifyIconIdentifier {
                    cb_size: 32,
                    hwnd: 0,
                    id: 0,
                    guid_item: guid,
                },
                &mut rc1,
            ),
            S_OK
        );
        assert!(rc1.left > rc0.left);

        // Hide first icon via NIF_STATE / NIS_HIDDEN -> GetRect returns E_FAIL.
        let hide = NotifyIconDataW {
            hwnd: 0x6001,
            id: 1,
            flags: NIF_STATE,
            state: NIS_HIDDEN,
            state_mask: NIS_HIDDEN,
            ..NotifyIconDataW::default()
        };
        assert_eq!(host.shell_notify_icon_w(NIM_MODIFY, &hide), TRUE);
        assert_eq!(
            host.shell_notify_icon_get_rect(
                &NotifyIconIdentifier {
                    cb_size: 32,
                    hwnd: 0x6001,
                    id: 1,
                    guid_item: Guid::ZERO,
                },
                &mut rc0,
            ),
            E_FAIL
        );

        // Delete removes icon cleanly.
        assert_eq!(host.shell_notify_icon_a(NIM_DELETE, &nid_a), TRUE);
        assert_eq!(host.notify_icons.focused_icon, None);
        assert_eq!(host.notify_icons.icons.len(), 1);
    }

    #[test]
    fn shell_hook_and_shell_window_registration() {
        let mut host = ClassicExplorerHost::new(ClassicExplorerEdition::Win98, 800, 600);
        let progman = host.find_window_by_class("Progman").unwrap().hwnd;
        let tray = host.find_window_by_class("Shell_TrayWnd").unwrap().hwnd;
        assert_eq!(host.get_shell_window(), progman);
        assert_eq!(host.get_taskman_window(), tray);

        assert_eq!(host.register_shell_hook_window(0x7001), TRUE);
        assert_eq!(host.register_shell_hook_window(0), FALSE);
        let delivered = host
            .shell_hooks
            .broadcast_shell_hook(HSHELL_WINDOWCREATED, 0x9999);
        assert_eq!(delivered, 2); // tray + 0x7001

        assert_eq!(host.deregister_shell_hook_window(0x7001), TRUE);
        assert_eq!(host.deregister_shell_hook_window(0x7001), FALSE);

        assert_eq!(host.set_progman_window(0x8888), TRUE);
        assert_eq!(host.get_shell_window(), 0x8888);
        assert_eq!(host.set_taskman_window(0x8889), TRUE);
        assert_eq!(host.get_taskman_window(), 0x8889);
    }

    #[test]
    fn taskbar_list_1_through_4_complete_lifecycle() {
        let mut tb = TaskbarListService::new();
        assert_eq!(tb.hr_init(), S_OK);
        assert!(tb.initialized);

        // ITaskbarList
        assert_eq!(tb.add_tab(0x100), S_OK);
        assert_eq!(tb.add_tab(0x200), S_OK);
        assert_eq!(tb.activate_tab(0x200), S_OK);
        assert_eq!(tb.set_active_alt(0x100), S_OK);
        assert_eq!(tb.active_hwnd, Some(0x200));
        assert_eq!(tb.active_alt_hwnd, Some(0x100));

        // ITaskbarList2
        assert_eq!(tb.mark_fullscreen_window(0x200, true), S_OK);
        assert!(tb.entry(0x200).unwrap().fullscreen);

        // ITaskbarList3: progress, overlay, tooltip, clip, thumbbar buttons, MDI tabs.
        assert_eq!(tb.set_progress_value(0x100, 40, 100), S_OK);
        assert_eq!(tb.entry(0x100).unwrap().progress_state, TBPF_NORMAL);
        assert_eq!(tb.set_progress_state(0x100, TBPF_PAUSED), S_OK);
        assert_eq!(tb.entry(0x100).unwrap().progress_state, TBPF_PAUSED);

        assert_eq!(tb.set_overlay_icon(0x100, 0xAB, Some("Playing")), S_OK);
        assert_eq!(tb.set_thumbnail_tooltip(0x100, Some("Media Player")), S_OK);
        assert_eq!(
            tb.set_thumbnail_clip(0x100, Some(Rect::new(10, 10, 310, 210))),
            S_OK
        );

        let buttons = vec![
            ThumbButton {
                mask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
                id: 1,
                bitmap: 0,
                icon: 0x301,
                tip: String::from("Prev"),
                flags: THBF_ENABLED,
            },
            ThumbButton {
                mask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
                id: 2,
                bitmap: 0,
                icon: 0x302,
                tip: String::from("Play"),
                flags: THBF_ENABLED,
            },
        ];
        assert_eq!(tb.thumb_bar_add_buttons(0x100, &buttons), S_OK);
        // Second add fails per Win32 spec.
        assert_eq!(tb.thumb_bar_add_buttons(0x100, &buttons), E_FAIL);
        assert_eq!(
            tb.thumb_bar_update_buttons(
                0x100,
                &[ThumbButton {
                    mask: THB_TOOLTIP | THB_FLAGS,
                    id: 2,
                    bitmap: 0,
                    icon: 0,
                    tip: String::from("Pause"),
                    flags: THBF_DISMISSONCLICK,
                }]
            ),
            S_OK
        );
        assert_eq!(tb.entry(0x100).unwrap().thumb_buttons[1].tip, "Pause");

        // MDI tabs + ITaskbarList4::SetTabProperties.
        assert_eq!(tb.register_tab(0x301, 0x300), S_OK);
        assert_eq!(tb.register_tab(0x302, 0x300), S_OK);
        assert_eq!(tb.set_tab_order(0x302, 0x301), S_OK);
        let idx_302 = tb.tabs.iter().position(|t| t.hwnd == 0x302).unwrap();
        let idx_301 = tb.tabs.iter().position(|t| t.hwnd == 0x301).unwrap();
        assert!(idx_302 < idx_301);
        assert_eq!(tb.set_tab_active(0x302, 0x300, 0), S_OK);
        assert_eq!(tb.active_mdi_tabs.get(&0x300), Some(&0x302));
        assert_eq!(
            tb.set_tab_properties(
                0x302,
                STPF_USEAPPTHUMBNAILALWAYS | STPF_USEAPPPEEKWHENACTIVE
            ),
            S_OK
        );
        assert_eq!(
            tb.entry(0x302).unwrap().tab_properties,
            STPF_USEAPPTHUMBNAILALWAYS | STPF_USEAPPPEEKWHENACTIVE
        );
        assert_eq!(tb.unregister_tab(0x302), S_OK);
        assert!(tb.entry(0x302).is_none());
        assert_eq!(tb.delete_tab(0x100), S_OK);
    }

    #[test]
    fn shell_browser_view_folder_view_pinned_list_and_desk_band() {
        let mut host = ClassicExplorerHost::new(ClassicExplorerEdition::Win2000, 1024, 768);

        // Register virtual folders for BrowseObject.
        host.shell_browser.register_folder(
            "C:\\Windows",
            vec![ShellFolderItem {
                id: 1,
                display_name: String::from("System32"),
                is_folder: true,
                size_bytes: 0,
                position: (0, 0),
                selected: false,
            }],
        );
        host.shell_browser.register_folder(
            "C:\\Windows\\System32",
            vec![ShellFolderItem {
                id: 1,
                display_name: String::from("shell32.dll"),
                is_folder: false,
                size_bytes: 2_350_080,
                position: (0, 0),
                selected: false,
            }],
        );

        assert_eq!(
            host.shell_browser.browse_object("C:\\Windows", SBSP_ABSOLUTE),
            S_OK
        );
        host.shell_browser
            .get_view_state_stream(0)
            .unwrap()
            .extend_from_slice(&[0x01, 0x02, 0x03]);

        assert_eq!(
            host.shell_browser
                .browse_object("System32", SBSP_RELATIVE | SBSP_NEWBROWSER),
            S_OK
        );
        assert_eq!(host.shell_browser.current_folder(), "C:\\Windows\\System32");
        let sys32_view = host.shell_browser.query_active_shell_view_mut().unwrap();
        assert_eq!(sys32_view.item_count(), 1);
        assert_eq!(sys32_view.set_current_view_mode(FVM_DETAILS), S_OK);
        assert_eq!(sys32_view.select_and_position_item(0, 10, 20, true), S_OK);
        assert_eq!(sys32_view.get_focused_item(), Some(0));
        assert_eq!(sys32_view.get_item_position(0), Some((10, 20)));
        assert_eq!(sys32_view.refresh(), S_OK);
        let sys32_hwnd = sys32_view.hwnd_view();
        assert_eq!(host.shell_browser.on_view_window_active(sys32_hwnd), S_OK);

        // Navigate parent, back, forward and verify view state stream persists.
        assert_eq!(host.shell_browser.browse_object("", SBSP_PARENT), S_OK);
        assert_eq!(host.shell_browser.current_folder(), "C:\\Windows");
        assert_eq!(
            host.shell_browser.get_view_state_stream(0).unwrap().as_slice(),
            &[0x01, 0x02, 0x03]
        );
        assert_eq!(
            host.shell_browser.browse_object("", SBSP_NAVIGATEBACK),
            S_OK
        );
        assert_eq!(host.shell_browser.current_folder(), "C:\\Windows\\System32");
        assert_eq!(
            host.shell_browser.browse_object("", SBSP_NAVIGATEFORWARD),
            S_OK
        );
        assert_eq!(host.shell_browser.current_folder(), "C:\\Windows");

        // IStartMenuPinnedList::RemoveFromList.
        assert_eq!(host.start_pinned.pin_item("C:\\Windows\\notepad.exe"), S_OK);
        assert_eq!(host.start_pinned.pin_item("C:\\Windows\\calc.exe"), S_OK);
        assert_eq!(
            host.start_pinned.remove_from_list("C:\\Windows\\NOTEPAD.EXE"),
            S_OK
        );
        assert_eq!(host.start_pinned.pinned_items(), &["C:\\Windows\\calc.exe"]);

        // ITrayDeskBand::ShowDeskBand / HideDeskBand / IsDeskBandShown.
        assert_eq!(
            host.tray_desk_bands.is_desk_band_shown(CLSID_ADDRESS_BAND),
            S_FALSE
        );
        assert_eq!(
            host.tray_desk_bands.show_desk_band(CLSID_ADDRESS_BAND),
            S_OK
        );
        assert_eq!(
            host.tray_desk_bands.is_desk_band_shown(CLSID_ADDRESS_BAND),
            S_OK
        );
        assert_eq!(
            host.tray_desk_bands.hide_desk_band(CLSID_ADDRESS_BAND),
            S_OK
        );
        assert_eq!(
            host.tray_desk_bands.is_desk_band_shown(CLSID_ADDRESS_BAND),
            S_FALSE
        );
        assert_eq!(
            host.tray_desk_bands.desk_band_registration_changed(),
            S_OK
        );

        // Start menu toggle updates BaseBar/MenuSite visibility.
        assert!(host.toggle_start_menu());
        assert!(host.find_window_by_class("BaseBar").unwrap().visible);
        assert!(host.find_window_by_class("MenuSite").unwrap().visible);
        assert!(!host.toggle_start_menu());
        assert!(!host.find_window_by_class("BaseBar").unwrap().visible);
    }
}
