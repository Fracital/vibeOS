//! Ground-truth NT 5.1 through Windows 11 `CreateWindowEx` handle allocation traces.
//!
//! PORT-REF: explorer.exe:shell/explorer/tray.cpp:CTray::_CreateStartButton
//! PORT-REF: explorer.exe:shell/explorer/traynot.cpp:CTrayNotify::_CreateNotifyWindow
//! PORT-REF: explorer.exe:shell/explorer/trayclok.cpp:ClockCtl_Create
//! PORT-REF: explorer.exe:shell/explorer/taskband.cpp:CTaskBand::SetSite
//! PORT-REF: notepad.exe:shell/osshell/accesory/notepad/npinit.c:NPInit

use std::fmt;

/// Win32 window style (`WS_*`) and extended style (`WS_EX_*`) bit masks.
pub mod win32_styles {
    pub const WS_OVERLAPPED: u32 = 0x0000_0000;
    pub const WS_POPUP: u32 = 0x8000_0000;
    pub const WS_CHILD: u32 = 0x4000_0000;
    pub const WS_VISIBLE: u32 = 0x1000_0000;
    pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
    pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
    pub const WS_CAPTION: u32 = 0x00C0_0000;
    pub const WS_BORDER: u32 = 0x0080_0000;
    pub const WS_VSCROLL: u32 = 0x0020_0000;
    pub const WS_HSCROLL: u32 = 0x0010_0000;
    pub const WS_SYSMENU: u32 = 0x0008_0000;
    pub const WS_THICKFRAME: u32 = 0x0004_0000;
    pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
    pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
    pub const WS_TABSTOP: u32 = 0x0001_0000;

    pub const WS_OVERLAPPEDWINDOW: u32 =
        WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;

    pub const WS_EX_NONE: u32 = 0x0000_0000;
    pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
    pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    pub const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
    pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
    pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
    pub const WS_EX_NOREDIRECTIONBITMAP: u32 = 0x0020_0000;
}

use win32_styles::*;

/// Supported Windows NT shell and application editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const ALL: [WindowsEdition; 6] = [
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::Win7,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            WindowsEdition::Win2000 => "Win2000",
            WindowsEdition::WinXp => "WinXp",
            WindowsEdition::Win7 => "Win7",
            WindowsEdition::Win81 => "Win81",
            WindowsEdition::Win10 => "Win10",
            WindowsEdition::Win11 => "Win11",
        }
    }
}

impl fmt::Display for WindowsEdition {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Core Windows executables with strict HWND allocation traces.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CoreApp {
    Notepad,
    Explorer,
    Taskmgr,
    Calc,
    Mspaint,
    Cmd,
    Regedit,
}

impl CoreApp {
    pub const ALL: [CoreApp; 7] = [
        CoreApp::Notepad,
        CoreApp::Explorer,
        CoreApp::Taskmgr,
        CoreApp::Calc,
        CoreApp::Mspaint,
        CoreApp::Cmd,
        CoreApp::Regedit,
    ];

    pub const fn exe_name(self) -> &'static str {
        match self {
            CoreApp::Notepad => "notepad.exe",
            CoreApp::Explorer => "explorer.exe",
            CoreApp::Taskmgr => "taskmgr.exe",
            CoreApp::Calc => "calc.exe",
            CoreApp::Mspaint => "mspaint.exe",
            CoreApp::Cmd => "cmd.exe",
            CoreApp::Regedit => "regedit.exe",
        }
    }

    pub fn from_exe_name(exe_name: &str) -> Option<Self> {
        let lower = exe_name.trim().to_ascii_lowercase();
        match lower.as_str() {
            "notepad.exe" | "notepad" => Some(CoreApp::Notepad),
            "explorer.exe" | "explorer" => Some(CoreApp::Explorer),
            "taskmgr.exe" | "taskmgr" => Some(CoreApp::Taskmgr),
            "calc.exe" | "calc" => Some(CoreApp::Calc),
            "mspaint.exe" | "mspaint" => Some(CoreApp::Mspaint),
            "cmd.exe" | "cmd" => Some(CoreApp::Cmd),
            "regedit.exe" | "regedit" => Some(CoreApp::Regedit),
            _ => None,
        }
    }
}

impl fmt::Display for CoreApp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.exe_name())
    }
}

/// Title matching rule for an expected `CreateWindowEx` call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TitlePattern {
    Any,
    Exact(&'static str),
    Prefix(&'static str),
    Contains(&'static str),
}

impl TitlePattern {
    pub fn matches(self, actual: &str) -> bool {
        match self {
            TitlePattern::Any => true,
            TitlePattern::Exact(expected) => actual == expected,
            TitlePattern::Prefix(prefix) => actual.starts_with(prefix),
            TitlePattern::Contains(needle) => actual.contains(needle),
        }
    }

    /// Returns a concrete conforming title string suitable for replay and tests.
    pub const fn sample_title(self) -> &'static str {
        match self {
            TitlePattern::Any => "",
            TitlePattern::Exact(s) | TitlePattern::Prefix(s) | TitlePattern::Contains(s) => s,
        }
    }
}

impl fmt::Display for TitlePattern {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TitlePattern::Any => f.write_str("*"),
            TitlePattern::Exact(s) => write!(f, "exact(\"{s}\")"),
            TitlePattern::Prefix(s) => write!(f, "prefix(\"{s}\")"),
            TitlePattern::Contains(s) => write!(f, "contains(\"{s}\")"),
        }
    }
}

/// Expected `CreateWindowEx` allocation entry in strict sequence order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HwndAllocSpec {
    pub seq_index: usize,
    pub class_name: &'static str,
    pub parent_seq: Option<usize>,
    pub title_pattern: TitlePattern,
    pub required_style_bits: u32,
    pub required_ex_style_bits: u32,
    pub owner_exe: &'static str,
}

const fn spec(
    seq_index: usize,
    class_name: &'static str,
    parent_seq: Option<usize>,
    title_pattern: TitlePattern,
    required_style_bits: u32,
    required_ex_style_bits: u32,
    owner_exe: &'static str,
) -> HwndAllocSpec {
    HwndAllocSpec {
        seq_index,
        class_name,
        parent_seq,
        title_pattern,
        required_style_bits,
        required_ex_style_bits,
        owner_exe,
    }
}

/// Returns the exact Explorer shell boot `CreateWindowEx` sequence for `edition`.
///
/// Indices 0..=12 are shared across NT 5.0 through Windows 11:
/// Progman -> SHELLDLL_DefView -> SysListView32 -> SysHeader32, then
/// Shell_TrayWnd -> Button("Start") -> TrayNotifyWnd -> SysPager ->
/// ToolbarWindow32 -> TrayClockWClass -> ReBarWindow32 -> MSTaskSwWClass ->
/// ToolbarWindow32. Later editions append their taskbar extension handles.
pub fn shell_boot_trace(edition: WindowsEdition) -> Vec<HwndAllocSpec> {
    let mut trace = vec![
        spec(
            0,
            "Progman",
            None,
            TitlePattern::Exact("Program Manager"),
            WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            1,
            "SHELLDLL_DefView",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            2,
            "SysListView32",
            Some(1),
            TitlePattern::Exact("FolderView"),
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            3,
            "SysHeader32",
            Some(2),
            TitlePattern::Any,
            WS_CHILD | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            4,
            "Shell_TrayWnd",
            None,
            TitlePattern::Any,
            WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_TOOLWINDOW,
            "explorer.exe",
        ),
        spec(
            5,
            "Button",
            Some(4),
            TitlePattern::Exact("Start"),
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            6,
            "TrayNotifyWnd",
            Some(4),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            7,
            "SysPager",
            Some(6),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_TABSTOP,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            8,
            "ToolbarWindow32",
            Some(7),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_TOOLWINDOW,
            "explorer.exe",
        ),
        spec(
            9,
            "TrayClockWClass",
            Some(6),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            10,
            "ReBarWindow32",
            Some(4),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            11,
            "MSTaskSwWClass",
            Some(10),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            12,
            "ToolbarWindow32",
            Some(11),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
    ];

    match edition {
        WindowsEdition::Win2000 | WindowsEdition::WinXp => {}
        WindowsEdition::Win7 | WindowsEdition::Win81 => {
            trace.push(spec(
                13,
                "TrayShowDesktopButtonWClass",
                Some(6),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "explorer.exe",
            ));
        }
        WindowsEdition::Win10 => {
            trace.push(spec(
                13,
                "TrayShowDesktopButtonWClass",
                Some(6),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "explorer.exe",
            ));
            trace.push(spec(
                14,
                "TrayDummySearchControl",
                Some(4),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "explorer.exe",
            ));
        }
        WindowsEdition::Win11 => {
            trace.push(spec(
                13,
                "TrayShowDesktopButtonWClass",
                Some(6),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "explorer.exe",
            ));
            trace.push(spec(
                14,
                "Windows.UI.Composition.DesktopWindowContentBridge",
                Some(4),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NOREDIRECTIONBITMAP,
                "explorer.exe",
            ));
        }
    }

    trace
}

/// Returns the exact launch `CreateWindowEx` sequence for `app` on `edition`.
pub fn app_launch_trace(app: CoreApp, edition: WindowsEdition) -> Vec<HwndAllocSpec> {
    match app {
        CoreApp::Notepad => notepad_trace(),
        CoreApp::Explorer => explorer_window_trace(),
        CoreApp::Taskmgr => taskmgr_trace(edition),
        CoreApp::Calc => calc_trace(edition),
        CoreApp::Mspaint => mspaint_trace(),
        CoreApp::Cmd => cmd_trace(),
        CoreApp::Regedit => regedit_trace(),
    }
}

/// Looks up a launch trace by executable filename (case-insensitive).
pub fn trace_for_exe(exe_name: &str, edition: WindowsEdition) -> Option<Vec<HwndAllocSpec>> {
    CoreApp::from_exe_name(exe_name).map(|app| app_launch_trace(app, edition))
}

fn notepad_trace() -> Vec<HwndAllocSpec> {
    vec![
        spec(
            0,
            "Notepad",
            None,
            TitlePattern::Any,
            WS_OVERLAPPEDWINDOW,
            WS_EX_NONE,
            "notepad.exe",
        ),
        spec(
            1,
            "Edit",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_VSCROLL,
            WS_EX_CLIENTEDGE,
            "notepad.exe",
        ),
        spec(
            2,
            "msctls_statusbar32",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_CLIPSIBLINGS | WS_BORDER,
            WS_EX_NONE,
            "notepad.exe",
        ),
    ]
}

fn explorer_window_trace() -> Vec<HwndAllocSpec> {
    vec![
        spec(
            0,
            "CabinetWClass",
            None,
            TitlePattern::Any,
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            WS_EX_WINDOWEDGE,
            "explorer.exe",
        ),
        spec(
            1,
            "WorkerW",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            2,
            "ReBarWindow32",
            Some(1),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            3,
            "ToolbarWindow32",
            Some(2),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            4,
            "SHELLDLL_DefView",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            5,
            "SysListView32",
            Some(4),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            6,
            "SysHeader32",
            Some(5),
            TitlePattern::Any,
            WS_CHILD | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
        spec(
            7,
            "msctls_statusbar32",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "explorer.exe",
        ),
    ]
}

fn taskmgr_trace(edition: WindowsEdition) -> Vec<HwndAllocSpec> {
    match edition {
        WindowsEdition::Win2000 | WindowsEdition::WinXp | WindowsEdition::Win7 => vec![
            spec(
                0,
                "#32770",
                None,
                TitlePattern::Contains("Task Manager"),
                WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                1,
                "SysTabControl32",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                2,
                "SysListView32",
                Some(1),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                3,
                "msctls_statusbar32",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
        ],
        WindowsEdition::Win81 | WindowsEdition::Win10 => vec![
            spec(
                0,
                "TaskManagerWindow",
                None,
                TitlePattern::Contains("Task Manager"),
                WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                1,
                "NativeHWNDHost",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                2,
                "DirectUIHWND",
                Some(1),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                3,
                "SysTabControl32",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
        ],
        WindowsEdition::Win11 => vec![
            spec(
                0,
                "TaskManagerWindow",
                None,
                TitlePattern::Contains("Task Manager"),
                WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                1,
                "WinUIDesktopWin32WindowClass",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                2,
                "NavigationView",
                Some(1),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                3,
                "CommandBar",
                Some(2),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
            spec(
                4,
                "DataGrid",
                Some(2),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NONE,
                "taskmgr.exe",
            ),
        ],
    }
}

fn calc_trace(edition: WindowsEdition) -> Vec<HwndAllocSpec> {
    match edition {
        WindowsEdition::Win2000 | WindowsEdition::WinXp => vec![
            spec(
                0,
                "SciCalc",
                None,
                TitlePattern::Exact("Calculator"),
                WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
                WS_EX_NONE,
                "calc.exe",
            ),
            spec(
                1,
                "Edit",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NONE,
                "calc.exe",
            ),
        ],
        WindowsEdition::Win7 | WindowsEdition::Win81 => vec![
            spec(
                0,
                "CalcFrame",
                None,
                TitlePattern::Exact("Calculator"),
                WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
                WS_EX_NONE,
                "calc.exe",
            ),
            spec(
                1,
                "#32770",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                WS_EX_NONE,
                "calc.exe",
            ),
            spec(
                2,
                "Static",
                Some(1),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NONE,
                "calc.exe",
            ),
        ],
        WindowsEdition::Win10 | WindowsEdition::Win11 => vec![
            spec(
                0,
                "ApplicationFrameWindow",
                None,
                TitlePattern::Exact("Calculator"),
                WS_OVERLAPPEDWINDOW,
                WS_EX_APPWINDOW,
                "calc.exe",
            ),
            spec(
                1,
                "Windows.UI.Core.CoreWindow",
                Some(0),
                TitlePattern::Any,
                WS_CHILD | WS_VISIBLE,
                WS_EX_NOREDIRECTIONBITMAP,
                "calc.exe",
            ),
        ],
    }
}

fn mspaint_trace() -> Vec<HwndAllocSpec> {
    vec![
        spec(
            0,
            "MSPaintApp",
            None,
            TitlePattern::Contains("Paint"),
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            WS_EX_NONE,
            "mspaint.exe",
        ),
        spec(
            1,
            "AfxFrameOrView42u",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN,
            WS_EX_CLIENTEDGE,
            "mspaint.exe",
        ),
        spec(
            2,
            "AfxControlBar42u",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "mspaint.exe",
        ),
        spec(
            3,
            "msctls_statusbar32",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "mspaint.exe",
        ),
    ]
}

fn cmd_trace() -> Vec<HwndAllocSpec> {
    vec![spec(
        0,
        "ConsoleWindowClass",
        None,
        TitlePattern::Any,
        WS_OVERLAPPEDWINDOW | WS_VSCROLL,
        WS_EX_NONE,
        "cmd.exe",
    )]
}

fn regedit_trace() -> Vec<HwndAllocSpec> {
    vec![
        spec(
            0,
            "RegEdit_RegEdit",
            None,
            TitlePattern::Exact("Registry Editor"),
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            WS_EX_NONE,
            "regedit.exe",
        ),
        spec(
            1,
            "SysTreeView32",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP,
            WS_EX_CLIENTEDGE,
            "regedit.exe",
        ),
        spec(
            2,
            "SysListView32",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP,
            WS_EX_CLIENTEDGE,
            "regedit.exe",
        ),
        spec(
            3,
            "SysHeader32",
            Some(2),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "regedit.exe",
        ),
        spec(
            4,
            "msctls_statusbar32",
            Some(0),
            TitlePattern::Any,
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            WS_EX_NONE,
            "regedit.exe",
        ),
    ]
}
