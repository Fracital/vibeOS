//! Authentic Windows Classic Explorer and Program Manager edition profiles.
//!
//! Covers Windows 3.x/NT 3.x Program Manager (`progman.exe`) and Windows 95, 98, ME,
//! NT 4.0, 2000, and XP Luna (`explorer.exe`), with authentic Win32 window class
//! hierarchies, pixel metrics, and standard shell items.

/// Classic Windows shell editions predating Windows Vista/7.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClassicExplorerEdition {
    /// Windows 3.1 / Windows NT 3.x Program Manager (`progman.exe`, no taskbar).
    Win31Progman,
    /// Windows 95 (`explorer.exe`, Shell32 4.00, 28px taskbar, `SysTabControl32`).
    Win95,
    /// Windows 98 (`explorer.exe`, Shell32 4.72, 28px taskbar, `ReBarWindow32` + Quick Launch).
    Win98,
    /// Windows Millennium Edition (`explorer.exe`, Shell32 5.50, 28px taskbar, `ReBarWindow32`).
    WinMe,
    /// Windows NT 4.0 (`explorer.exe`, Shell32 4.00 NT, 28px taskbar, `SysTabControl32`).
    WinNt4,
    /// Windows 2000 (`explorer.exe`, Shell32 5.00, 28px taskbar, `ReBarWindow32` + `NIF_INFO`).
    Win2000,
    /// Windows XP Luna (`explorer.exe`, Shell32 6.00, 30px taskbar, `ToolbarWindow32` + `DV2ControlHost`).
    WinXpLuna,
}

impl ClassicExplorerEdition {
    pub const ALL: [Self; 7] = [
        Self::Win31Progman,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXpLuna,
    ];

    pub const fn profile(self) -> &'static ClassicEditionProfile {
        match self {
            Self::Win31Progman => &PROFILE_WIN31_PROGMAN,
            Self::Win95 => &PROFILE_WIN95,
            Self::Win98 => &PROFILE_WIN98,
            Self::WinMe => &PROFILE_WINME,
            Self::WinNt4 => &PROFILE_WINNT4,
            Self::Win2000 => &PROFILE_WIN2000,
            Self::WinXpLuna => &PROFILE_WINXP_LUNA,
        }
    }

    /// Returns all Win32 window class names in this edition's shell hierarchy.
    pub fn window_classes(self) -> Vec<&'static str> {
        self.profile()
            .window_hierarchy
            .iter()
            .map(|node| node.class_name)
            .collect()
    }

    /// Checks whether a given Win32 window class belongs to this edition's hierarchy.
    pub fn has_window_class(self, class_name: &str) -> bool {
        self.profile()
            .window_hierarchy
            .iter()
            .any(|node| node.class_name == class_name)
    }

    /// Instantiates a live parent-child window tree with deterministic HWNDs.
    pub fn instantiate_window_tree(self, base_hwnd: u64) -> Vec<LiveWindowNode> {
        let specs = self.profile().window_hierarchy;
        let mut nodes: Vec<LiveWindowNode> = Vec::with_capacity(specs.len());

        for (idx, spec) in specs.iter().enumerate() {
            let hwnd = base_hwnd + (idx as u64) + 1;
            let parent_hwnd = spec.parent_role.and_then(|parent_role| {
                nodes
                    .iter()
                    .rev()
                    .find(|n| n.role == parent_role)
                    .map(|n| n.hwnd)
            });
            nodes.push(LiveWindowNode {
                hwnd,
                parent_hwnd,
                role: spec.role,
                class_name: spec.class_name,
                window_title: spec.window_title,
                visible: !spec.initially_hidden,
            });
        }

        nodes
    }
}

/// Logical role of each window in the Classic Explorer / Program Manager hierarchy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClassicWindowRole {
    Progman,
    MdiClient,
    PmGroup,
    ShellDllDefView,
    DesktopListView,
    ShellTrayWnd,
    StartButton,
    ReBarWindow32,
    QuickLaunchToolbar,
    MsTaskSwWClass,
    TaskListControl,
    TrayNotifyWnd,
    SysPager,
    TrayIconsToolbar,
    TrayClockWClass,
    StartMenuHost,
    StartMenuSite,
}

/// Underlying Win32 common control class used inside `MSTaskSwWClass` for task buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskListControlKind {
    /// Windows 3.x / NT 3.x Program Manager has no taskbar.
    None,
    /// Windows 95, 98, ME, NT 4.0, and 2000 use `SysTabControl32`.
    SysTabControl32,
    /// Windows XP switches task buttons to `ToolbarWindow32` with grouping support.
    ToolbarWindow32,
}

/// Top-level Start Menu or launcher host class.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartMenuHostKind {
    /// Windows 3.x / NT 3.x Program Manager MDI workspace.
    ProgmanMdi,
    /// Windows 95 through Windows 2000 (`BaseBar` -> `MenuSite`).
    BaseBarMenuSite,
    /// Windows XP two-column Start Menu (`DV2ControlHost`).
    Dv2ControlHost,
}

/// Static template for a window in an edition's authentic Win32 hierarchy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowHierarchyNode {
    pub role: ClassicWindowRole,
    pub parent_role: Option<ClassicWindowRole>,
    pub class_name: &'static str,
    pub window_title: &'static str,
    pub initially_hidden: bool,
}

/// Instantiated runtime window node with assigned HWND and parent HWND.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveWindowNode {
    pub hwnd: u64,
    pub parent_hwnd: Option<u64>,
    pub role: ClassicWindowRole,
    pub class_name: &'static str,
    pub window_title: &'static str,
    pub visible: bool,
}

/// Authentic pixel metrics at 96 DPI for each Classic Windows shell edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClassicTaskbarMetrics {
    pub taskbar_height_px: i32,
    pub start_button_width_px: i32,
    pub start_button_height_px: i32,
    pub tray_icon_size_px: i32,
    pub tray_icon_padding_px: i32,
    pub clock_min_width_px: i32,
    pub bevel_border_px: i32,
    pub task_button_min_width_px: i32,
    pub task_button_max_width_px: i32,
    pub quick_launch_button_width_px: i32,
    pub desktop_icon_cell_w: i32,
    pub desktop_icon_cell_h: i32,
}

/// Complete profile for a Classic Windows Explorer or Program Manager edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClassicEditionProfile {
    pub edition: ClassicExplorerEdition,
    pub display_name: &'static str,
    pub shell_executable: &'static str,
    pub shell32_version: &'static str,
    pub has_taskbar: bool,
    pub has_rebar: bool,
    pub has_quick_launch_band: bool,
    pub quick_launch_visible_by_default: bool,
    pub has_sys_pager: bool,
    pub supports_taskbar_grouping: bool,
    pub supports_balloon_tips: bool,
    pub supports_active_desktop: bool,
    pub supports_visual_styles: bool,
    pub task_list_control: TaskListControlKind,
    pub start_menu_host: StartMenuHostKind,
    pub metrics: ClassicTaskbarMetrics,
    pub window_hierarchy: &'static [WindowHierarchyNode],
    pub authentic_desktop_items: &'static [&'static str],
}

pub const CLASSIC_METRICS_NONE: ClassicTaskbarMetrics = ClassicTaskbarMetrics {
    taskbar_height_px: 0,
    start_button_width_px: 0,
    start_button_height_px: 0,
    tray_icon_size_px: 0,
    tray_icon_padding_px: 0,
    clock_min_width_px: 0,
    bevel_border_px: 0,
    task_button_min_width_px: 0,
    task_button_max_width_px: 0,
    quick_launch_button_width_px: 0,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
};

pub const CLASSIC_METRICS_28PX: ClassicTaskbarMetrics = ClassicTaskbarMetrics {
    taskbar_height_px: 28,
    start_button_width_px: 54,
    start_button_height_px: 22,
    tray_icon_size_px: 16,
    tray_icon_padding_px: 2,
    clock_min_width_px: 48,
    bevel_border_px: 2,
    task_button_min_width_px: 24,
    task_button_max_width_px: 160,
    quick_launch_button_width_px: 24,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
};

pub const XP_LUNA_METRICS_30PX: ClassicTaskbarMetrics = ClassicTaskbarMetrics {
    taskbar_height_px: 30,
    start_button_width_px: 98,
    start_button_height_px: 30,
    tray_icon_size_px: 16,
    tray_icon_padding_px: 3,
    clock_min_width_px: 56,
    bevel_border_px: 0,
    task_button_min_width_px: 36,
    task_button_max_width_px: 160,
    quick_launch_button_width_px: 24,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
};

const HIERARCHY_WIN31_PROGMAN: &[WindowHierarchyNode] = &[
    WindowHierarchyNode {
        role: ClassicWindowRole::Progman,
        parent_role: None,
        class_name: "Progman",
        window_title: "Program Manager",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::MdiClient,
        parent_role: Some(ClassicWindowRole::Progman),
        class_name: "MDIClient",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::PmGroup,
        parent_role: Some(ClassicWindowRole::MdiClient),
        class_name: "PMGroup",
        window_title: "Main",
        initially_hidden: false,
    },
];

// Windows 95 and Windows NT 4.0 (pre-IE4 shell): no ReBarWindow32, no Quick Launch,
// MSTaskSwWClass directly hosts SysTabControl32, TrayNotifyWnd directly hosts TrayClockWClass.
const HIERARCHY_WIN95_NT4: &[WindowHierarchyNode] = &[
    WindowHierarchyNode {
        role: ClassicWindowRole::Progman,
        parent_role: None,
        class_name: "Progman",
        window_title: "Program Manager",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ShellDllDefView,
        parent_role: Some(ClassicWindowRole::Progman),
        class_name: "SHELLDLL_DefView",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::DesktopListView,
        parent_role: Some(ClassicWindowRole::ShellDllDefView),
        class_name: "SysListView32",
        window_title: "FolderView",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ShellTrayWnd,
        parent_role: None,
        class_name: "Shell_TrayWnd",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartButton,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "Button",
        window_title: "Start",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::MsTaskSwWClass,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "MSTaskSwWClass",
        window_title: "Running Applications",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TaskListControl,
        parent_role: Some(ClassicWindowRole::MsTaskSwWClass),
        class_name: "SysTabControl32",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayNotifyWnd,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "TrayNotifyWnd",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayClockWClass,
        parent_role: Some(ClassicWindowRole::TrayNotifyWnd),
        class_name: "TrayClockWClass",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartMenuHost,
        parent_role: None,
        class_name: "BaseBar",
        window_title: "Start Menu",
        initially_hidden: true,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartMenuSite,
        parent_role: Some(ClassicWindowRole::StartMenuHost),
        class_name: "MenuSite",
        window_title: "",
        initially_hidden: true,
    },
];

// Windows 98, ME, and 2000: ReBarWindow32 hosts Quick Launch (ToolbarWindow32) and
// MSTaskSwWClass -> SysTabControl32; Start menu uses BaseBar -> MenuSite.
const HIERARCHY_WIN98_ME_2000: &[WindowHierarchyNode] = &[
    WindowHierarchyNode {
        role: ClassicWindowRole::Progman,
        parent_role: None,
        class_name: "Progman",
        window_title: "Program Manager",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ShellDllDefView,
        parent_role: Some(ClassicWindowRole::Progman),
        class_name: "SHELLDLL_DefView",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::DesktopListView,
        parent_role: Some(ClassicWindowRole::ShellDllDefView),
        class_name: "SysListView32",
        window_title: "FolderView",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ShellTrayWnd,
        parent_role: None,
        class_name: "Shell_TrayWnd",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartButton,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "Button",
        window_title: "Start",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ReBarWindow32,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "ReBarWindow32",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::QuickLaunchToolbar,
        parent_role: Some(ClassicWindowRole::ReBarWindow32),
        class_name: "ToolbarWindow32",
        window_title: "Quick Launch",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::MsTaskSwWClass,
        parent_role: Some(ClassicWindowRole::ReBarWindow32),
        class_name: "MSTaskSwWClass",
        window_title: "Running Applications",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TaskListControl,
        parent_role: Some(ClassicWindowRole::MsTaskSwWClass),
        class_name: "SysTabControl32",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayNotifyWnd,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "TrayNotifyWnd",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayClockWClass,
        parent_role: Some(ClassicWindowRole::TrayNotifyWnd),
        class_name: "TrayClockWClass",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartMenuHost,
        parent_role: None,
        class_name: "BaseBar",
        window_title: "Start Menu",
        initially_hidden: true,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartMenuSite,
        parent_role: Some(ClassicWindowRole::StartMenuHost),
        class_name: "MenuSite",
        window_title: "",
        initially_hidden: true,
    },
];

// Windows XP Luna: MSTaskSwWClass switches to ToolbarWindow32, TrayNotifyWnd adds
// SysPager -> ToolbarWindow32 for notification icons, Start menu uses DV2ControlHost.
const HIERARCHY_WINXP_LUNA: &[WindowHierarchyNode] = &[
    WindowHierarchyNode {
        role: ClassicWindowRole::Progman,
        parent_role: None,
        class_name: "Progman",
        window_title: "Program Manager",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ShellDllDefView,
        parent_role: Some(ClassicWindowRole::Progman),
        class_name: "SHELLDLL_DefView",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::DesktopListView,
        parent_role: Some(ClassicWindowRole::ShellDllDefView),
        class_name: "SysListView32",
        window_title: "FolderView",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ShellTrayWnd,
        parent_role: None,
        class_name: "Shell_TrayWnd",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartButton,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "Button",
        window_title: "start",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::ReBarWindow32,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "ReBarWindow32",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::QuickLaunchToolbar,
        parent_role: Some(ClassicWindowRole::ReBarWindow32),
        class_name: "ToolbarWindow32",
        window_title: "Quick Launch",
        initially_hidden: true,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::MsTaskSwWClass,
        parent_role: Some(ClassicWindowRole::ReBarWindow32),
        class_name: "MSTaskSwWClass",
        window_title: "Running Applications",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TaskListControl,
        parent_role: Some(ClassicWindowRole::MsTaskSwWClass),
        class_name: "ToolbarWindow32",
        window_title: "Running Applications",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayNotifyWnd,
        parent_role: Some(ClassicWindowRole::ShellTrayWnd),
        class_name: "TrayNotifyWnd",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::SysPager,
        parent_role: Some(ClassicWindowRole::TrayNotifyWnd),
        class_name: "SysPager",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayIconsToolbar,
        parent_role: Some(ClassicWindowRole::SysPager),
        class_name: "ToolbarWindow32",
        window_title: "Notification Area",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::TrayClockWClass,
        parent_role: Some(ClassicWindowRole::TrayNotifyWnd),
        class_name: "TrayClockWClass",
        window_title: "",
        initially_hidden: false,
    },
    WindowHierarchyNode {
        role: ClassicWindowRole::StartMenuHost,
        parent_role: None,
        class_name: "DV2ControlHost",
        window_title: "Start Menu",
        initially_hidden: true,
    },
];

pub const PROFILE_WIN31_PROGMAN: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::Win31Progman,
    display_name: "Windows 3.1 / NT 3.x Program Manager",
    shell_executable: "progman.exe",
    shell32_version: "3.10",
    has_taskbar: false,
    has_rebar: false,
    has_quick_launch_band: false,
    quick_launch_visible_by_default: false,
    has_sys_pager: false,
    supports_taskbar_grouping: false,
    supports_balloon_tips: false,
    supports_active_desktop: false,
    supports_visual_styles: false,
    task_list_control: TaskListControlKind::None,
    start_menu_host: StartMenuHostKind::ProgmanMdi,
    metrics: CLASSIC_METRICS_NONE,
    window_hierarchy: HIERARCHY_WIN31_PROGMAN,
    authentic_desktop_items: &["Main", "Accessories", "Games", "StartUp"],
};

pub const PROFILE_WIN95: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::Win95,
    display_name: "Windows 95",
    shell_executable: "explorer.exe",
    shell32_version: "4.00",
    has_taskbar: true,
    has_rebar: false,
    has_quick_launch_band: false,
    quick_launch_visible_by_default: false,
    has_sys_pager: false,
    supports_taskbar_grouping: false,
    supports_balloon_tips: false,
    supports_active_desktop: false,
    supports_visual_styles: false,
    task_list_control: TaskListControlKind::SysTabControl32,
    start_menu_host: StartMenuHostKind::BaseBarMenuSite,
    metrics: CLASSIC_METRICS_28PX,
    window_hierarchy: HIERARCHY_WIN95_NT4,
    authentic_desktop_items: &["My Computer", "Network Neighborhood", "Recycle Bin"],
};

pub const PROFILE_WIN98: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::Win98,
    display_name: "Windows 98",
    shell_executable: "explorer.exe",
    shell32_version: "4.72",
    has_taskbar: true,
    has_rebar: true,
    has_quick_launch_band: true,
    quick_launch_visible_by_default: true,
    has_sys_pager: false,
    supports_taskbar_grouping: false,
    supports_balloon_tips: false,
    supports_active_desktop: true,
    supports_visual_styles: false,
    task_list_control: TaskListControlKind::SysTabControl32,
    start_menu_host: StartMenuHostKind::BaseBarMenuSite,
    metrics: CLASSIC_METRICS_28PX,
    window_hierarchy: HIERARCHY_WIN98_ME_2000,
    authentic_desktop_items: &[
        "My Computer",
        "My Documents",
        "Network Neighborhood",
        "Recycle Bin",
    ],
};

pub const PROFILE_WINME: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::WinMe,
    display_name: "Windows ME",
    shell_executable: "explorer.exe",
    shell32_version: "5.50",
    has_taskbar: true,
    has_rebar: true,
    has_quick_launch_band: true,
    quick_launch_visible_by_default: true,
    has_sys_pager: false,
    supports_taskbar_grouping: false,
    supports_balloon_tips: true,
    supports_active_desktop: true,
    supports_visual_styles: false,
    task_list_control: TaskListControlKind::SysTabControl32,
    start_menu_host: StartMenuHostKind::BaseBarMenuSite,
    metrics: CLASSIC_METRICS_28PX,
    window_hierarchy: HIERARCHY_WIN98_ME_2000,
    authentic_desktop_items: &[
        "My Documents",
        "My Computer",
        "My Network Places",
        "Recycle Bin",
    ],
};

pub const PROFILE_WINNT4: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::WinNt4,
    display_name: "Windows NT 4.0",
    shell_executable: "explorer.exe",
    shell32_version: "4.00 NT",
    has_taskbar: true,
    has_rebar: false,
    has_quick_launch_band: false,
    quick_launch_visible_by_default: false,
    has_sys_pager: false,
    supports_taskbar_grouping: false,
    supports_balloon_tips: false,
    supports_active_desktop: false,
    supports_visual_styles: false,
    task_list_control: TaskListControlKind::SysTabControl32,
    start_menu_host: StartMenuHostKind::BaseBarMenuSite,
    metrics: CLASSIC_METRICS_28PX,
    window_hierarchy: HIERARCHY_WIN95_NT4,
    authentic_desktop_items: &["My Computer", "Network Neighborhood", "Recycle Bin"],
};

pub const PROFILE_WIN2000: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::Win2000,
    display_name: "Windows 2000",
    shell_executable: "explorer.exe",
    shell32_version: "5.00",
    has_taskbar: true,
    has_rebar: true,
    has_quick_launch_band: true,
    quick_launch_visible_by_default: true,
    has_sys_pager: false,
    supports_taskbar_grouping: false,
    supports_balloon_tips: true,
    supports_active_desktop: true,
    supports_visual_styles: false,
    task_list_control: TaskListControlKind::SysTabControl32,
    start_menu_host: StartMenuHostKind::BaseBarMenuSite,
    metrics: CLASSIC_METRICS_28PX,
    window_hierarchy: HIERARCHY_WIN98_ME_2000,
    authentic_desktop_items: &[
        "My Documents",
        "My Computer",
        "My Network Places",
        "Recycle Bin",
    ],
};

pub const PROFILE_WINXP_LUNA: ClassicEditionProfile = ClassicEditionProfile {
    edition: ClassicExplorerEdition::WinXpLuna,
    display_name: "Windows XP (Luna)",
    shell_executable: "explorer.exe",
    shell32_version: "6.00",
    has_taskbar: true,
    has_rebar: true,
    has_quick_launch_band: true,
    quick_launch_visible_by_default: false,
    has_sys_pager: true,
    supports_taskbar_grouping: true,
    supports_balloon_tips: true,
    supports_active_desktop: true,
    supports_visual_styles: true,
    task_list_control: TaskListControlKind::ToolbarWindow32,
    start_menu_host: StartMenuHostKind::Dv2ControlHost,
    metrics: XP_LUNA_METRICS_30PX,
    window_hierarchy: HIERARCHY_WINXP_LUNA,
    authentic_desktop_items: &["Recycle Bin"],
};
