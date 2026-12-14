#![forbid(unsafe_code)]

//! Side-by-side Real-NT-Kernel vs vibeDOS Lockstep Parity Validator.
//!
//! Grounded in:
//! - NT 5.1 source (`/home/dev/src/NT5.1/Source/XPSP1/NT/shell/` and `windows/`)
//! - Real booted NT measurements (`/tmp/real-boot/measured-metrics.json`)
//! - Golden draw-call traces (`tooling/golden-draws/*.json`)
//!
//! Verifies 1:1 HWND hierarchy parity, draw-call API parity, menu/submenu/
//! context-menu/flyout parity, WCAG contrast and anti-white-on-white /
//! anti-black-on-black visibility, region-level pixel MAE/SSIM parity, and
//! pointer non-stuck invariants across all 26 native Windows executables and
//! 6 NT editions (`Win2000`, `WinXp`, `Win7`, `Win81`, `Win10`, `Win11`).

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write as _;

// Win32 window style constants (winuser.h).
pub const WS_OVERLAPPED: u32 = 0x0000_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_OVERLAPPEDWINDOW: u32 =
    WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;

// Win32 extended window style constants (winuser.h).
pub const WS_EX_DLGMODALFRAME: u32 = 0x0000_0001;
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
pub const WS_EX_NOREDIRECTIONBITMAP: u32 = 0x0020_0000;

/// Supported Windows NT editions for lockstep validation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NtEdition {
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl NtEdition {
    pub const ALL: [NtEdition; 6] = [
        NtEdition::Win2000,
        NtEdition::WinXp,
        NtEdition::Win7,
        NtEdition::Win81,
        NtEdition::Win10,
        NtEdition::Win11,
    ];

    pub const fn slug(self) -> &'static str {
        match self {
            NtEdition::Win2000 => "win2k",
            NtEdition::WinXp => "winxp",
            NtEdition::Win7 => "win7",
            NtEdition::Win81 => "win81",
            NtEdition::Win10 => "win10",
            NtEdition::Win11 => "win11",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            NtEdition::Win2000 => "Windows 2000",
            NtEdition::WinXp => "Windows XP",
            NtEdition::Win7 => "Windows 7",
            NtEdition::Win81 => "Windows 8.1",
            NtEdition::Win10 => "Windows 10",
            NtEdition::Win11 => "Windows 11",
        }
    }

    pub const fn ui_font(self) -> &'static str {
        match self {
            NtEdition::Win2000 | NtEdition::WinXp => "Tahoma",
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => "Segoe UI",
            NtEdition::Win11 => "Segoe UI Variable",
        }
    }

    pub const fn uses_uxtheme(self) -> bool {
        !matches!(self, NtEdition::Win2000)
    }

    pub const fn uses_dwm(self) -> bool {
        matches!(
            self,
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11
        )
    }

    /// Reference taskbar height in pixels at 96 DPI from measured metrics and golden traces.
    pub const fn taskbar_height_px(self) -> u32 {
        match self {
            NtEdition::Win2000 => 28,
            NtEdition::WinXp => 30,
            NtEdition::Win7 => 40,
            NtEdition::Win81 => 40,
            NtEdition::Win10 => 40,
            NtEdition::Win11 => 48,
        }
    }

    /// Reference caption height in pixels at 96 DPI.
    pub const fn caption_height_px(self) -> u32 {
        match self {
            NtEdition::Win2000 => 19,
            NtEdition::WinXp => 26,
            NtEdition::Win7 => 29,
            NtEdition::Win81 => 30,
            NtEdition::Win10 => 30,
            NtEdition::Win11 => 32,
        }
    }

    /// Default taskbar background RGB (Win11 defaults to Light Mica #EEF4F9).
    pub const fn taskbar_default_bg_rgb(self) -> [u8; 3] {
        match self {
            NtEdition::Win2000 => [195, 199, 203],
            NtEdition::WinXp => [36, 93, 219],
            NtEdition::Win7 => [67, 108, 152],
            NtEdition::Win81 => [24, 24, 24],
            NtEdition::Win10 => [16, 16, 16],
            NtEdition::Win11 => [238, 244, 249],
        }
    }

    /// True when the default taskbar surface is light (foreground icons/text must be dark).
    pub const fn taskbar_is_light_surface(self) -> bool {
        matches!(self, NtEdition::Win2000 | NtEdition::Win11)
    }
}

/// All 26 native Windows executables and shell dialogs verified across all 6 NT editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExeKind {
    Explorer,
    TaskManager,
    CmdPrompt,
    PowerShell,
    Notepad,
    WordPad,
    Calculator,
    Paint,
    ControlPanel,
    InternetExplorer,
    WinVer,
    RegEdit,
    HelpAndSupport,
    CharMap,
    DxDiag,
    EventVwr,
    PerfMon,
    MsInfo32,
    ProgramManager,
    MsDosExecutive,
    RunDialog,
    DisplaySettings,
    FolderOptions,
    TaskbarProperties,
    FileProperties,
    TurnOffComputer,
}

/// Compatibility alias for callers referencing the earlier type name.
pub type CoreWindowsExe = ExeKind;

impl ExeKind {
    pub const ALL: [ExeKind; 26] = [
        ExeKind::Explorer,
        ExeKind::TaskManager,
        ExeKind::CmdPrompt,
        ExeKind::PowerShell,
        ExeKind::Notepad,
        ExeKind::WordPad,
        ExeKind::Calculator,
        ExeKind::Paint,
        ExeKind::ControlPanel,
        ExeKind::InternetExplorer,
        ExeKind::WinVer,
        ExeKind::RegEdit,
        ExeKind::HelpAndSupport,
        ExeKind::CharMap,
        ExeKind::DxDiag,
        ExeKind::EventVwr,
        ExeKind::PerfMon,
        ExeKind::MsInfo32,
        ExeKind::ProgramManager,
        ExeKind::MsDosExecutive,
        ExeKind::RunDialog,
        ExeKind::DisplaySettings,
        ExeKind::FolderOptions,
        ExeKind::TaskbarProperties,
        ExeKind::FileProperties,
        ExeKind::TurnOffComputer,
    ];

    pub const fn exe_name(self) -> &'static str {
        match self {
            ExeKind::Explorer => "explorer.exe",
            ExeKind::TaskManager => "taskmgr.exe",
            ExeKind::CmdPrompt => "cmd.exe",
            ExeKind::PowerShell => "powershell.exe",
            ExeKind::Notepad => "notepad.exe",
            ExeKind::WordPad => "wordpad.exe",
            ExeKind::Calculator => "calc.exe",
            ExeKind::Paint => "mspaint.exe",
            ExeKind::ControlPanel => "control.exe",
            ExeKind::InternetExplorer => "iexplore.exe",
            ExeKind::WinVer => "winver.exe",
            ExeKind::RegEdit => "regedit.exe",
            ExeKind::HelpAndSupport => "HelpPane.exe",
            ExeKind::CharMap => "charmap.exe",
            ExeKind::DxDiag => "dxdiag.exe",
            ExeKind::EventVwr => "eventvwr.exe",
            ExeKind::PerfMon => "perfmon.exe",
            ExeKind::MsInfo32 => "msinfo32.exe",
            ExeKind::ProgramManager => "progman.exe",
            ExeKind::MsDosExecutive => "msdos.exe",
            ExeKind::RunDialog => "rundll32.exe#RunFileDlg",
            ExeKind::DisplaySettings => "desk.cpl",
            ExeKind::FolderOptions => "rundll32.exe#FolderOptions",
            ExeKind::TaskbarProperties => "rundll32.exe#TaskbarProperties",
            ExeKind::FileProperties => "rundll32.exe#FileProperties",
            ExeKind::TurnOffComputer => "shutdown.exe#TurnOffDialog",
        }
    }
}

/// Ground-truth shell HWND hierarchy required for a Windows desktop session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellHwndSpec {
    pub edition: NtEdition,
    pub tray_class: &'static str,
    pub start_button_class: &'static str,
    pub task_band_classes: &'static [&'static str],
    pub tray_notify_class: &'static str,
    pub tray_clock_class: &'static str,
    pub desktop_root_class: &'static str,
    pub desktop_view_class: &'static str,
    pub desktop_list_class: &'static str,
    pub required_draw_apis: &'static [&'static str],
}

/// Ground-truth HWND + style + draw-call specification for one EXE on one edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExeEditionSpec {
    pub exe: CoreWindowsExe,
    pub edition: NtEdition,
    pub top_level_class: &'static str,
    pub required_child_classes: &'static [&'static str],
    pub forbidden_child_classes: &'static [&'static str],
    pub required_style_mask: u32,
    pub required_ex_style_mask: u32,
    pub required_draw_apis: &'static [&'static str],
    pub expected_font_face: &'static str,
}

/// Returns the ground-truth shell HWND specification for the given edition.
pub fn shell_hwnd_spec(edition: NtEdition) -> ShellHwndSpec {
    let start_button_class = match edition {
        NtEdition::Win2000 | NtEdition::WinXp | NtEdition::Win7 => "Button",
        NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11 => "Start",
    };

    let task_band_classes: &'static [&'static str] = match edition {
        NtEdition::Win2000 | NtEdition::WinXp => {
            &["ReBarWindow32", "MSTaskSwWClass", "ToolbarWindow32"]
        }
        NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => {
            &["ReBarWindow32", "MSTaskSwWClass", "MSTaskListWClass"]
        }
        NtEdition::Win11 => &[
            "Windows.UI.Composition.DesktopWindowContentBridge",
            "ReBarWindow32",
            "MSTaskSwWClass",
            "MSTaskListWClass",
        ],
    };

    let required_draw_apis: &'static [&'static str] = match edition {
        NtEdition::Win2000 => &["FillRect", "DrawEdge", "DrawIconEx", "DrawTextW"],
        NtEdition::WinXp => &[
            "OpenThemeData",
            "DrawThemeBackground",
            "DrawIconEx",
            "DrawTextW",
        ],
        NtEdition::Win7 => &[
            "DwmEnableBlurBehindWindow",
            "OpenThemeData",
            "DrawThemeBackground",
            "DrawIconEx",
            "DrawTextW",
        ],
        NtEdition::Win81 | NtEdition::Win10 => &[
            "DwmSetWindowAttribute",
            "OpenThemeData",
            "DrawThemeBackground",
            "DrawIconEx",
            "DrawTextW",
        ],
        NtEdition::Win11 => &[
            "DwmSetWindowAttribute",
            "DwmEnableBlurBehindWindow",
            "OpenThemeData",
            "DrawThemeBackground",
            "DrawIconEx",
            "DrawTextW",
        ],
    };

    ShellHwndSpec {
        edition,
        tray_class: "Shell_TrayWnd",
        start_button_class,
        task_band_classes,
        tray_notify_class: "TrayNotifyWnd",
        tray_clock_class: "TrayClockWClass",
        desktop_root_class: "Progman",
        desktop_view_class: "SHELLDLL_DefView",
        desktop_list_class: "SysListView32",
        required_draw_apis,
    }
}

/// Returns the ground-truth EXE+Edition HWND and draw-call spec.
pub fn exe_edition_spec(exe: ExeKind, edition: NtEdition) -> ExeEditionSpec {
    let font = edition.ui_font();
    match exe {
        ExeKind::Explorer => match edition {
            NtEdition::Win2000 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "WorkerW",
                    "ReBarWindow32",
                    "ToolbarWindow32",
                    "ComboBoxEx32",
                    "SHELLDLL_DefView",
                    "SysListView32",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "Microsoft.UI.Content.DesktopChildSiteBridge",
                ],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawEdge", "FillRect", "DrawIconEx", "ListViewDrawItem"],
                expected_font_face: font,
            },
            NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "WorkerW",
                    "ReBarWindow32",
                    "ToolbarWindow32",
                    "ComboBoxEx32",
                    "SHELLDLL_DefView",
                    "SysListView32",
                    "DirectUIHWND",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "Microsoft.UI.Content.DesktopChildSiteBridge",
                ],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "OpenThemeData",
                    "DrawThemeBackground",
                    "DrawIconEx",
                    "ListViewDrawItem",
                ],
                expected_font_face: font,
            },
            NtEdition::Win7 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "WorkerW",
                    "ReBarWindow32",
                    "Address Band Root",
                    "UniversalSearchBand",
                    "ShellTabWindowClass",
                    "DUIViewWndClassName",
                    "DirectUIHWND",
                    "SysTreeView32",
                ],
                forbidden_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "Microsoft.UI.Content.DesktopChildSiteBridge",
                ],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DwmExtendFrameIntoClientArea",
                    "DrawThemeBackground",
                    "DrawThemeTextEx",
                    "TreeViewDrawItem",
                ],
                expected_font_face: font,
            },
            NtEdition::Win81 | NtEdition::Win10 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "UIRibbonWorkPane",
                    "WorkerW",
                    "ReBarWindow32",
                    "Address Band Root",
                    "ShellTabWindowClass",
                    "DUIViewWndClassName",
                    "DirectUIHWND",
                    "SysTreeView32",
                ],
                forbidden_child_classes: &["Microsoft.UI.Content.DesktopChildSiteBridge"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DwmSetWindowAttribute",
                    "DrawThemeBackground",
                    "DrawTextW",
                    "TreeViewDrawItem",
                ],
                expected_font_face: font,
            },
            NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "ShellTabWindowClass",
                    "DUIViewWndClassName",
                    "DirectUIHWND",
                    "Microsoft.UI.Content.DesktopChildSiteBridge",
                    "SysTreeView32",
                ],
                forbidden_child_classes: &["UIRibbonCommandBarDock"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DwmSetWindowAttribute",
                    "DwmExtendFrameIntoClientArea",
                    "DrawThemeBackground",
                    "DrawThemeTextEx",
                ],
                expected_font_face: font,
            },
        },
        ExeKind::TaskManager => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "#32770",
                required_child_classes: &[
                    "SysTabControl32",
                    "SysListView32",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &[
                    "WinUIDesktopWin32WindowClass",
                    "NavigationView",
                    "DirectUIHWND",
                ],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: if matches!(edition, NtEdition::Win2000) {
                    &["FillRect", "DrawEdge", "ListViewDrawItem", "StatusBarDrawPart"]
                } else {
                    &[
                        "DrawThemeBackground",
                        "ListViewDrawItem",
                        "StatusBarDrawPart",
                        "DrawTextW",
                    ]
                },
                expected_font_face: font,
            },
            NtEdition::Win7 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "TaskManagerWindow",
                required_child_classes: &[
                    "SysTabControl32",
                    "SysListView32",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &["WinUIDesktopWin32WindowClass", "NavigationView"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DwmExtendFrameIntoClientArea",
                    "DrawThemeBackground",
                    "ListViewDrawItem",
                    "StatusBarDrawPart",
                ],
                expected_font_face: font,
            },
            NtEdition::Win81 | NtEdition::Win10 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "TaskManagerWindow",
                required_child_classes: &[
                    "NativeHWNDHost",
                    "DirectUIHWND",
                    "SysTabControl32",
                ],
                forbidden_child_classes: &["WinUIDesktopWin32WindowClass", "NavigationView"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DwmSetWindowAttribute",
                    "DrawThemeBackground",
                    "FillRect",
                    "DrawTextW",
                ],
                expected_font_face: font,
            },
            NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "TaskManagerWindow",
                required_child_classes: &[
                    "WinUIDesktopWin32WindowClass",
                    "NavigationView",
                    "CommandBar",
                    "DataGrid",
                ],
                forbidden_child_classes: &["SysTabControl32", "msctls_statusbar32"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_NOREDIRECTIONBITMAP,
                required_draw_apis: &[
                    "DwmSetWindowAttribute",
                    "DwmExtendFrameIntoClientArea",
                    "DrawThemeBackground",
                    "DrawThemeTextEx",
                ],
                expected_font_face: font,
            },
        },
        ExeKind::CmdPrompt => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "ConsoleWindowClass",
            required_child_classes: &[],
            forbidden_child_classes: &["SysTabControl32", "Internet Explorer_Server"],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "ExtTextOutW", "CreateFontIndirectW"],
            expected_font_face: match edition {
                NtEdition::Win2000 | NtEdition::WinXp => "Terminal",
                NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => "Consolas",
                NtEdition::Win11 => "Cascadia Mono",
            },
        },
        ExeKind::Notepad => match edition {
            NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "Notepad",
                required_child_classes: &[
                    "NotepadTextBox",
                    "RichEditD2DPT",
                    "Windows.UI.Composition.DesktopWindowContentBridge",
                ],
                forbidden_child_classes: &["Edit"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DwmSetWindowAttribute",
                    "DwmExtendFrameIntoClientArea",
                    "ExtTextOutW",
                ],
                expected_font_face: "Consolas",
            },
            _ => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "Notepad",
                required_child_classes: &["Edit", "msctls_statusbar32"],
                forbidden_child_classes: &["RichEditD2DPT", "NotepadTextBox"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawMenuBar", "FillRect", "ExtTextOutW"],
                expected_font_face: "Lucida Console",
            },
        },
        ExeKind::Calculator => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "SciCalc",
                required_child_classes: &["Edit", "Button"],
                forbidden_child_classes: &["Windows.UI.Core.CoreWindow", "CalcFrame"],
                required_style_mask: WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawMenuBar", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
            NtEdition::Win7 | NtEdition::Win81 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CalcFrame",
                required_child_classes: &["#32770", "Static", "Button"],
                forbidden_child_classes: &["SciCalc", "Windows.UI.Core.CoreWindow"],
                required_style_mask: WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawThemeBackground", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
            NtEdition::Win10 | NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "ApplicationFrameWindow",
                required_child_classes: &[
                    "ApplicationFrameInputSinkWindow",
                    "Windows.UI.Core.CoreWindow",
                ],
                forbidden_child_classes: &["SciCalc", "CalcFrame"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_NOREDIRECTIONBITMAP,
                required_draw_apis: &["DwmSetWindowAttribute", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
        },
        ExeKind::Paint => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "MSPaintApp",
                required_child_classes: &["AfxFrameOrView42u", "msctls_statusbar32"],
                forbidden_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "Microsoft.UI.Content.DesktopChildSiteBridge",
                ],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawMenuBar", "FillRect", "BitBlt"],
                expected_font_face: font,
            },
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "MSPaintApp",
                required_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "UIRibbonWorkPane",
                    "MSPaintView",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &["Microsoft.UI.Content.DesktopChildSiteBridge"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawThemeBackground", "FillRect", "BitBlt"],
                expected_font_face: font,
            },
            NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "MSPaintApp",
                required_child_classes: &[
                    "MSPaintView",
                    "Microsoft.UI.Content.DesktopChildSiteBridge",
                ],
                forbidden_child_classes: &["UIRibbonCommandBarDock"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DwmSetWindowAttribute", "FillRect", "BitBlt"],
                expected_font_face: font,
            },
        },
        ExeKind::ControlPanel => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "WorkerW",
                    "ReBarWindow32",
                    "SHELLDLL_DefView",
                    "SysListView32",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &["DUIViewWndClassName"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["FillRect", "DrawIconEx", "ListViewDrawItem"],
                expected_font_face: font,
            },
            _ => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &[
                    "ShellTabWindowClass",
                    "DUIViewWndClassName",
                    "DirectUIHWND",
                ],
                forbidden_child_classes: &["Progman"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawThemeBackground", "DrawIconEx", "DrawTextW"],
                expected_font_face: font,
            },
        },
        ExeKind::InternetExplorer => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "IEFrame",
                required_child_classes: &[
                    "WorkerW",
                    "ReBarWindow32",
                    "ToolbarWindow32",
                    "ComboBoxEx32",
                    "Shell DocObject View",
                    "Internet Explorer_Server",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &["TabWindowClass"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["FillRect", "DrawIconEx", "DrawTextW"],
                expected_font_face: font,
            },
            _ => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "IEFrame",
                required_child_classes: &[
                    "WorkerW",
                    "ReBarWindow32",
                    "Address Band Root",
                    "TabWindowClass",
                    "Shell DocObject View",
                    "Internet Explorer_Server",
                ],
                forbidden_child_classes: &["Progman"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &[
                    "DrawThemeBackground",
                    "DrawIconEx",
                    "DrawTextW",
                    "FillRect",
                ],
                expected_font_face: font,
            },
        },
        ExeKind::WinVer => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: match edition {
                NtEdition::Win2000 | NtEdition::WinXp => &["Static", "Button"],
                _ => &["Static", "Button", "SysLink"],
            },
            forbidden_child_classes: &["CabinetWClass", "SysListView32"],
            required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
            required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "BitBlt", "DrawTextW"],
            expected_font_face: font,
        },
        ExeKind::RegEdit => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "RegEdit_RegEdit",
            required_child_classes: match edition {
                NtEdition::Win10 | NtEdition::Win11 => {
                    &["Edit", "SysTreeView32", "SysListView32", "msctls_statusbar32"]
                }
                _ => &["SysTreeView32", "SysListView32", "msctls_statusbar32"],
            },
            forbidden_child_classes: &["Internet Explorer_Server"],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &[
                "DrawMenuBar",
                "TreeViewDrawItem",
                "ListViewDrawItem",
                "StatusBarDrawPart",
            ],
            expected_font_face: font,
        },
        ExeKind::PowerShell => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "ConsoleWindowClass",
            required_child_classes: &[],
            forbidden_child_classes: &["SysTabControl32", "CabinetWClass"],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "ExtTextOutW", "CreateFontIndirectW"],
            expected_font_face: match edition {
                NtEdition::Win2000 | NtEdition::WinXp => "Lucida Console",
                NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => "Consolas",
                NtEdition::Win11 => "Cascadia Mono",
            },
        },
        ExeKind::HelpAndSupport => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "HH Parent",
                required_child_classes: &[
                    "HH Child",
                    "Shell Embedding",
                    "Internet Explorer_Server",
                ],
                forbidden_child_classes: &["WinUIDesktopWin32WindowClass"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["FillRect", "DrawTextW", "DrawIconEx"],
                expected_font_face: font,
            },
            _ => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "HelpPane",
                required_child_classes: &[
                    "NativeHWNDHost",
                    "DirectUIHWND",
                    "Internet Explorer_Server",
                ],
                forbidden_child_classes: &["HH Parent"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawThemeBackground", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
        },
        ExeKind::WordPad => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "WordPadClass",
                required_child_classes: &[
                    "RICHEDIT50W",
                    "ToolbarWindow32",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &["UIRibbonCommandBarDock"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawMenuBar", "FillRect", "ExtTextOutW"],
                expected_font_face: font,
            },
            _ => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "WordPadClass",
                required_child_classes: &[
                    "UIRibbonCommandBarDock",
                    "RICHEDIT50W",
                    "msctls_statusbar32",
                ],
                forbidden_child_classes: &["Internet Explorer_Server"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawThemeBackground", "FillRect", "ExtTextOutW"],
                expected_font_face: font,
            },
        },
        ExeKind::CharMap => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: &[
                "ComboBox",
                "CharGridW",
                "Edit",
                "Button",
                "msctls_statusbar32",
            ],
            forbidden_child_classes: &["CabinetWClass", "UIRibbonCommandBarDock"],
            required_style_mask: WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "DrawTextW", "ExtTextOutW"],
            expected_font_face: font,
        },
        ExeKind::DxDiag => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: &[
                "SysTabControl32",
                "Static",
                "Button",
                "SysListView32",
            ],
            forbidden_child_classes: &["CabinetWClass", "Internet Explorer_Server"],
            required_style_mask: WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "DrawTextW", "ListViewDrawItem"],
            expected_font_face: font,
        },
        ExeKind::EventVwr => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "MMCMainFrame",
            required_child_classes: &[
                "MDIClient",
                "MMCChildFrm",
                "SysTreeView32",
                "SysListView32",
                "msctls_statusbar32",
            ],
            forbidden_child_classes: &["Internet Explorer_Server"],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &[
                "DrawMenuBar",
                "TreeViewDrawItem",
                "ListViewDrawItem",
                "StatusBarDrawPart",
            ],
            expected_font_face: font,
        },
        ExeKind::PerfMon => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "MMCMainFrame",
            required_child_classes: &[
                "MDIClient",
                "MMCChildFrm",
                "SysTreeView32",
                "SysmonCtrl",
                "msctls_statusbar32",
            ],
            forbidden_child_classes: &["CabinetWClass"],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["DrawMenuBar", "FillRect", "MoveToEx", "LineTo"],
            expected_font_face: font,
        },
        ExeKind::MsInfo32 => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "MSInfo32",
            required_child_classes: &[
                "SysTreeView32",
                "SysListView32",
                "Edit",
                "Button",
            ],
            forbidden_child_classes: &["CabinetWClass", "UIRibbonCommandBarDock"],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["DrawMenuBar", "TreeViewDrawItem", "ListViewDrawItem"],
            expected_font_face: font,
        },
        ExeKind::ProgramManager => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "Progman",
            required_child_classes: &["MDIClient"],
            forbidden_child_classes: &[
                "UIRibbonCommandBarDock",
                "WinUIDesktopWin32WindowClass",
            ],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["DrawMenuBar", "FillRect", "DrawIconEx", "DrawTextW"],
            expected_font_face: font,
        },
        ExeKind::MsDosExecutive => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "MSDOSExec",
            required_child_classes: &["ListBox", "Static"],
            forbidden_child_classes: &[
                "UIRibbonCommandBarDock",
                "WinUIDesktopWin32WindowClass",
            ],
            required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            required_ex_style_mask: WS_EX_WINDOWEDGE,
            required_draw_apis: &["DrawMenuBar", "FillRect", "DrawTextW"],
            expected_font_face: font,
        },
        ExeKind::RunDialog => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: &["ComboBox", "Edit", "Button", "Static"],
            forbidden_child_classes: &["CabinetWClass", "SysTabControl32"],
            required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
            required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "DrawIconEx", "DrawTextW"],
            expected_font_face: font,
        },
        ExeKind::DisplaySettings => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "#32770",
                required_child_classes: &["SysTabControl32", "Static", "ComboBox", "Button"],
                forbidden_child_classes: &["ApplicationFrameWindow"],
                required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
                required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
                required_draw_apis: &["FillRect", "DrawEdge", "DrawTextW"],
                expected_font_face: font,
            },
            NtEdition::Win7 | NtEdition::Win81 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "CabinetWClass",
                required_child_classes: &["DUIViewWndClassName", "DirectUIHWND"],
                forbidden_child_classes: &["ApplicationFrameWindow"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_WINDOWEDGE,
                required_draw_apis: &["DrawThemeBackground", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
            NtEdition::Win10 | NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "ApplicationFrameWindow",
                required_child_classes: &[
                    "ApplicationFrameInputSinkWindow",
                    "Windows.UI.Core.CoreWindow",
                ],
                forbidden_child_classes: &["SysTabControl32"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_NOREDIRECTIONBITMAP,
                required_draw_apis: &["DwmSetWindowAttribute", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
        },
        ExeKind::FolderOptions => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: &["SysTabControl32", "SysTreeView32", "Button"],
            forbidden_child_classes: &["CabinetWClass", "WinUIDesktopWin32WindowClass"],
            required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
            required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "TreeViewDrawItem", "DrawTextW"],
            expected_font_face: font,
        },
        ExeKind::TaskbarProperties => match edition {
            NtEdition::Win10 | NtEdition::Win11 => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "ApplicationFrameWindow",
                required_child_classes: &[
                    "ApplicationFrameInputSinkWindow",
                    "Windows.UI.Core.CoreWindow",
                ],
                forbidden_child_classes: &["SysTabControl32"],
                required_style_mask: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                required_ex_style_mask: WS_EX_NOREDIRECTIONBITMAP,
                required_draw_apis: &["DwmSetWindowAttribute", "FillRect", "DrawTextW"],
                expected_font_face: font,
            },
            _ => ExeEditionSpec {
                exe,
                edition,
                top_level_class: "#32770",
                required_child_classes: &["SysTabControl32", "Button", "Static"],
                forbidden_child_classes: &["ApplicationFrameWindow"],
                required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
                required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
                required_draw_apis: &["FillRect", "DrawTextW"],
                expected_font_face: font,
            },
        },
        ExeKind::FileProperties => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: &["SysTabControl32", "Static", "Edit", "Button"],
            forbidden_child_classes: &["CabinetWClass", "WinUIDesktopWin32WindowClass"],
            required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
            required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "DrawIconEx", "DrawTextW"],
            expected_font_face: font,
        },
        ExeKind::TurnOffComputer => ExeEditionSpec {
            exe,
            edition,
            top_level_class: "#32770",
            required_child_classes: match edition {
                NtEdition::Win2000 | NtEdition::WinXp => &["Static", "Button"],
                _ => &["ComboBox", "Static", "Button"],
            },
            forbidden_child_classes: &["CabinetWClass", "SysListView32"],
            required_style_mask: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
            required_ex_style_mask: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE,
            required_draw_apis: &["FillRect", "DrawIconEx", "DrawTextW"],
            expected_font_face: font,
        },
    }
}

/// Returns all 156 EXE+Edition ground-truth specs (26 EXEs x 6 editions).
pub fn all_exe_edition_specs() -> Vec<ExeEditionSpec> {
    let mut specs = Vec::with_capacity(ExeKind::ALL.len() * NtEdition::ALL.len());
    for &edition in &NtEdition::ALL {
        for &exe in &ExeKind::ALL {
            specs.push(exe_edition_spec(exe, edition));
        }
    }
    specs
}

// ---------------------------------------------------------------------------
// Live / Captured HWND & Draw-Call Snapshot Types
// ---------------------------------------------------------------------------

/// A captured HWND node in a window tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedHwnd {
    pub hwnd: u64,
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub rect: [i32; 4],
    pub children: Vec<CapturedHwnd>,
}

impl CapturedHwnd {
    /// Collects all descendant class names (excluding self).
    pub fn descendant_classes(&self) -> Vec<&str> {
        let mut out = Vec::new();
        for child in &self.children {
            out.push(child.class_name.as_str());
            out.extend(child.descendant_classes());
        }
        out
    }

    /// Collects self and all descendant class names.
    pub fn all_classes(&self) -> Vec<&str> {
        let mut out = vec![self.class_name.as_str()];
        out.extend(self.descendant_classes());
        out
    }

    /// Collects `(hwnd, class_name)` pairs in pre-order (root before descendants).
    pub fn preorder_hwnds(&self) -> Vec<(u64, &str)> {
        let mut out = vec![(self.hwnd, self.class_name.as_str())];
        for child in &self.children {
            out.extend(child.preorder_hwnds());
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Strict Monotonic HWND & Replay Index Ground-Truth Assertions
// ---------------------------------------------------------------------------

/// First Win32 USER handle allocated during NT boot in `replays/index.json`
/// and `public/replays/<edition>.snapshot.json`.
pub const REPLAY_HWND_BASE: u64 = 0x0001_0002;
/// Even step between consecutive allocated Win32 USER handles.
pub const REPLAY_HWND_STEP: u64 = 2;
/// Maximum valid even 32-bit HWND value.
pub const REPLAY_HWND_MAX_32BIT: u64 = 0xFFFF_FFFE;
/// Canonical shell HWND assignments from `public/replays/<edition>.snapshot.json`.
pub const REPLAY_TRAY_HWND: u64 = 0x0001_0006;
pub const REPLAY_START_BTN_HWND: u64 = 0x0001_0008;
pub const REPLAY_TASK_BAND_HWND: u64 = 0x0001_000A;
pub const REPLAY_TRAY_NOTIFY_HWND: u64 = 0x0001_000C;
pub const REPLAY_TRAY_CLOCK_HWND: u64 = 0x0001_000E;
pub const REPLAY_PROGMAN_HWND: u64 = 0x0001_0010;
pub const REPLAY_DEFVIEW_HWND: u64 = 0x0001_0012;
pub const REPLAY_LISTVIEW_HWND: u64 = 0x0001_0014;
/// Next free HWND after the 10-window boot sequence in `public/replays/index.json`.
pub const REPLAY_BOOT_NEXT_HWND: u64 = 0x0001_0016;
/// Base HWND for synthesized interactive app captures (strictly above shell HWNDs).
pub const REPLAY_APP_HWND_BASE: u64 = 0x0001_0100;
/// Disjoint per-EXE HWND stride (32 even handles per EXE across all 26 EXEs).
pub const REPLAY_APP_HWND_STRIDE: u64 = 0x40;
/// Boot and interactive counts recorded in `replays/index.json`.
pub const REPLAY_BOOT_WINDOW_COUNT: usize = 10;
pub const REPLAY_BOOT_API_CALL_COUNT: usize = 54;
pub const REPLAY_INTERACTIVE_WINDOW_COUNT: usize = 26;
pub const REPLAY_INTERACTIVE_API_CALL_COUNT: usize = 203;

/// Per-edition ground-truth expectations matching `replays/index.json` and
/// `public/replays/index.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReplayEditionExpectation {
    pub edition: NtEdition,
    pub slug: &'static str,
    pub name: &'static str,
    pub family: &'static str,
    pub version: &'static str,
    pub build: u32,
    pub theme_name: &'static str,
    pub dwm_enabled: bool,
    pub font_smoothing_mode: &'static str,
    pub boot_window_count: usize,
    pub boot_api_call_count: usize,
    pub interactive_window_count: usize,
    pub interactive_api_call_count: usize,
    pub next_hwnd: u64,
    pub shell_tray_hwnd: u64,
    pub start_btn_hwnd: u64,
    pub task_band_hwnd: u64,
    pub tray_notify_hwnd: u64,
    pub tray_clock_hwnd: u64,
    pub progman_hwnd: u64,
    pub def_view_hwnd: u64,
    pub list_view_hwnd: u64,
}

/// Returns the `replays/index.json` ground-truth expectation for an NT edition.
pub const fn replay_edition_expectation(edition: NtEdition) -> ReplayEditionExpectation {
    let (family, version, build, theme_name, font_smoothing_mode) = match edition {
        NtEdition::Win2000 => ("nt5", "5.0.2195", 2195, "win2k-classic", "Aliased1Bit"),
        NtEdition::WinXp => ("nt51", "5.1.2600", 2600, "luna-blue", "ClearTypeGdiRgb"),
        NtEdition::Win7 => ("nt61", "6.1.7601", 7601, "aero-glass", "ClearTypeGdiRgb"),
        NtEdition::Win81 => (
            "nt63",
            "6.3.9600",
            9600,
            "aero-lite-flat",
            "DirectWriteClearType",
        ),
        NtEdition::Win10 => (
            "nt10",
            "10.0.19045",
            19045,
            "fluent-light",
            "DirectWriteClearType",
        ),
        NtEdition::Win11 => (
            "nt10",
            "10.0.22631",
            22631,
            "mica-fluent",
            "DirectWriteClearType",
        ),
    };
    ReplayEditionExpectation {
        edition,
        slug: edition.slug(),
        name: edition.display_name(),
        family,
        version,
        build,
        theme_name,
        dwm_enabled: edition.uses_dwm(),
        font_smoothing_mode,
        boot_window_count: REPLAY_BOOT_WINDOW_COUNT,
        boot_api_call_count: REPLAY_BOOT_API_CALL_COUNT,
        interactive_window_count: REPLAY_INTERACTIVE_WINDOW_COUNT,
        interactive_api_call_count: REPLAY_INTERACTIVE_API_CALL_COUNT,
        next_hwnd: REPLAY_BOOT_NEXT_HWND,
        shell_tray_hwnd: REPLAY_TRAY_HWND,
        start_btn_hwnd: REPLAY_START_BTN_HWND,
        task_band_hwnd: REPLAY_TASK_BAND_HWND,
        tray_notify_hwnd: REPLAY_TRAY_NOTIFY_HWND,
        tray_clock_hwnd: REPLAY_TRAY_CLOCK_HWND,
        progman_hwnd: REPLAY_PROGMAN_HWND,
        def_view_hwnd: REPLAY_DEFVIEW_HWND,
        list_view_hwnd: REPLAY_LISTVIEW_HWND,
    }
}

/// Classification of a monotonic HWND invariant violation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HwndViolationKind {
    NullHwnd,
    BelowReplayBase,
    UnalignedHwnd,
    OutOfRange32Bit,
    NonMonotonicOrder,
    DuplicateHwnd,
    ParentChildOrderViolation,
    BelowBootNextHwnd,
    NextHwndMismatch,
}

/// A single detected monotonic HWND violation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonotonicHwndViolation {
    pub kind: HwndViolationKind,
    pub hwnd: u64,
    pub previous_hwnd: u64,
    pub class_name: String,
    pub detail: String,
}

/// Summary report returned by strict monotonic HWND validators.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonotonicHwndReport {
    pub passed: bool,
    pub hwnd_count: usize,
    pub min_hwnd: Option<u64>,
    pub max_hwnd: Option<u64>,
    pub next_hwnd: u64,
    pub violations: Vec<MonotonicHwndViolation>,
}

fn check_single_hwnd_value(
    hwnd: u64,
    class_name: &str,
    prev_hwnd: u64,
    seen: &mut Vec<u64>,
    violations: &mut Vec<MonotonicHwndViolation>,
) {
    if hwnd == 0 {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::NullHwnd,
            hwnd,
            previous_hwnd: prev_hwnd,
            class_name: class_name.to_string(),
            detail: format!("HWND 0x{hwnd:08X} ({class_name}) is null"),
        });
        return;
    }
    if hwnd < REPLAY_HWND_BASE {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::BelowReplayBase,
            hwnd,
            previous_hwnd: prev_hwnd,
            class_name: class_name.to_string(),
            detail: format!(
                "HWND 0x{hwnd:08X} ({class_name}) is below replay base 0x{REPLAY_HWND_BASE:08X}"
            ),
        });
    }
    if hwnd > REPLAY_HWND_MAX_32BIT {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::OutOfRange32Bit,
            hwnd,
            previous_hwnd: prev_hwnd,
            class_name: class_name.to_string(),
            detail: format!(
                "HWND 0x{hwnd:08X} ({class_name}) exceeds 32-bit Win32 handle limit"
            ),
        });
    }
    if (hwnd & 1) != 0 {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::UnalignedHwnd,
            hwnd,
            previous_hwnd: prev_hwnd,
            class_name: class_name.to_string(),
            detail: format!(
                "HWND 0x{hwnd:08X} ({class_name}) is not 2-byte aligned (step={REPLAY_HWND_STEP})"
            ),
        });
    }
    if seen.contains(&hwnd) {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::DuplicateHwnd,
            hwnd,
            previous_hwnd: prev_hwnd,
            class_name: class_name.to_string(),
            detail: format!("duplicate HWND 0x{hwnd:08X} ({class_name})"),
        });
    } else {
        seen.push(hwnd);
    }
    if prev_hwnd != 0 && hwnd <= prev_hwnd {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::NonMonotonicOrder,
            hwnd,
            previous_hwnd: prev_hwnd,
            class_name: class_name.to_string(),
            detail: format!(
                "non-monotonic HWND 0x{hwnd:08X} ({class_name}) after 0x{prev_hwnd:08X}"
            ),
        });
    }
}

fn walk_monotonic_node(
    node: &CapturedHwnd,
    parent_hwnd: Option<u64>,
    prev_hwnd: &mut u64,
    min_hwnd: &mut Option<u64>,
    max_hwnd: &mut Option<u64>,
    count: &mut usize,
    seen: &mut Vec<u64>,
    violations: &mut Vec<MonotonicHwndViolation>,
) {
    *count += 1;
    check_single_hwnd_value(node.hwnd, &node.class_name, *prev_hwnd, seen, violations);
    if let Some(parent) = parent_hwnd {
        if node.hwnd <= parent {
            violations.push(MonotonicHwndViolation {
                kind: HwndViolationKind::ParentChildOrderViolation,
                hwnd: node.hwnd,
                previous_hwnd: parent,
                class_name: node.class_name.clone(),
                detail: format!(
                    "child HWND 0x{:08X} ({}) is not greater than parent HWND 0x{:08X}",
                    node.hwnd, node.class_name, parent
                ),
            });
        }
    }
    if node.hwnd != 0 {
        *min_hwnd = Some(min_hwnd.map_or(node.hwnd, |m| m.min(node.hwnd)));
        *max_hwnd = Some(max_hwnd.map_or(node.hwnd, |m| m.max(node.hwnd)));
        *prev_hwnd = node.hwnd;
    }
    for child in &node.children {
        walk_monotonic_node(
            child,
            Some(node.hwnd),
            prev_hwnd,
            min_hwnd,
            max_hwnd,
            count,
            seen,
            violations,
        );
    }
}

/// Validates strict pre-order HWND monotonicity, 2-byte USER handle alignment,
/// replay base floor (`>= 0x00010002`), uniqueness, and parent < child order.
pub fn validate_monotonic_hwnd_tree(roots: &[CapturedHwnd]) -> MonotonicHwndReport {
    let mut prev_hwnd: u64 = 0;
    let mut min_hwnd: Option<u64> = None;
    let mut max_hwnd: Option<u64> = None;
    let mut count: usize = 0;
    let mut seen: Vec<u64> = Vec::new();
    let mut violations: Vec<MonotonicHwndViolation> = Vec::new();

    for root in roots {
        walk_monotonic_node(
            root,
            None,
            &mut prev_hwnd,
            &mut min_hwnd,
            &mut max_hwnd,
            &mut count,
            &mut seen,
            &mut violations,
        );
    }

    let next_hwnd = max_hwnd.map_or(REPLAY_HWND_BASE, |m| m.saturating_add(REPLAY_HWND_STEP));
    MonotonicHwndReport {
        passed: violations.is_empty(),
        hwnd_count: count,
        min_hwnd,
        max_hwnd,
        next_hwnd,
        violations,
    }
}

/// Validates strict monotonic HWND allocation across an entire session (shell
/// HWNDs followed by interactive EXE captures), rejecting handle collisions
/// and any interactive EXE HWND below `REPLAY_BOOT_NEXT_HWND`.
pub fn validate_session_monotonic_hwnds(
    shell_hwnds: &[CapturedHwnd],
    exe_captures: &[ExeWindowCapture],
) -> MonotonicHwndReport {
    let mut prev_hwnd: u64 = 0;
    let mut min_hwnd: Option<u64> = None;
    let mut max_hwnd: Option<u64> = None;
    let mut count: usize = 0;
    let mut seen: Vec<u64> = Vec::new();
    let mut violations: Vec<MonotonicHwndViolation> = Vec::new();

    for root in shell_hwnds {
        walk_monotonic_node(
            root,
            None,
            &mut prev_hwnd,
            &mut min_hwnd,
            &mut max_hwnd,
            &mut count,
            &mut seen,
            &mut violations,
        );
    }

    for cap in exe_captures {
        if cap.root_hwnd.hwnd < REPLAY_BOOT_NEXT_HWND {
            violations.push(MonotonicHwndViolation {
                kind: HwndViolationKind::BelowBootNextHwnd,
                hwnd: cap.root_hwnd.hwnd,
                previous_hwnd: prev_hwnd,
                class_name: cap.root_hwnd.class_name.clone(),
                detail: format!(
                    "EXE {} root HWND 0x{:08X} is below boot nextHwnd 0x{:08X}",
                    cap.exe.exe_name(),
                    cap.root_hwnd.hwnd,
                    REPLAY_BOOT_NEXT_HWND
                ),
            });
        }
        walk_monotonic_node(
            &cap.root_hwnd,
            None,
            &mut prev_hwnd,
            &mut min_hwnd,
            &mut max_hwnd,
            &mut count,
            &mut seen,
            &mut violations,
        );
    }

    let next_hwnd = max_hwnd.map_or(REPLAY_HWND_BASE, |m| m.saturating_add(REPLAY_HWND_STEP));
    MonotonicHwndReport {
        passed: violations.is_empty(),
        hwnd_count: count,
        min_hwnd,
        max_hwnd,
        next_hwnd,
        violations,
    }
}

/// Validates a flat replay HWND sequence (such as `windows[].hwnd` from
/// `public/replays/<edition>.snapshot.json`) against strict monotonicity,
/// alignment, uniqueness, and the recorded `nextHwnd`.
pub fn validate_replay_hwnd_sequence(
    hwnds: &[u64],
    expected_next_hwnd: u64,
) -> MonotonicHwndReport {
    let mut prev_hwnd: u64 = 0;
    let mut min_hwnd: Option<u64> = None;
    let mut max_hwnd: Option<u64> = None;
    let mut seen: Vec<u64> = Vec::with_capacity(hwnds.len());
    let mut violations: Vec<MonotonicHwndViolation> = Vec::new();

    for (idx, &hwnd) in hwnds.iter().enumerate() {
        let label = format!("replay_window[{idx}]");
        check_single_hwnd_value(hwnd, &label, prev_hwnd, &mut seen, &mut violations);
        if hwnd != 0 {
            min_hwnd = Some(min_hwnd.map_or(hwnd, |m| m.min(hwnd)));
            max_hwnd = Some(max_hwnd.map_or(hwnd, |m| m.max(hwnd)));
            prev_hwnd = hwnd;
        }
    }

    let computed_next = max_hwnd.map_or(REPLAY_HWND_BASE, |m| m.saturating_add(REPLAY_HWND_STEP));
    if expected_next_hwnd != computed_next {
        violations.push(MonotonicHwndViolation {
            kind: HwndViolationKind::NextHwndMismatch,
            hwnd: expected_next_hwnd,
            previous_hwnd: max_hwnd.unwrap_or(0),
            class_name: "nextHwnd".to_string(),
            detail: format!(
                "expected nextHwnd 0x{expected_next_hwnd:08X} does not match computed nextHwnd 0x{computed_next:08X}"
            ),
        });
    }

    MonotonicHwndReport {
        passed: violations.is_empty(),
        hwnd_count: hwnds.len(),
        min_hwnd,
        max_hwnd,
        next_hwnd: computed_next,
        violations,
    }
}

/// A single captured draw call for lockstep comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedDrawCall {
    pub layer: String,
    pub api: String,
    pub font_face: Option<String>,
    pub rect: Option<[i32; 4]>,
}

/// Captured state for one running EXE inside a session snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExeWindowCapture {
    pub exe: CoreWindowsExe,
    pub root_hwnd: CapturedHwnd,
    pub draw_calls: Vec<CapturedDrawCall>,
}

/// Pixel region rectangle `[x, y, width, height]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelRect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// UI element region to validate for contrast and visibility.
#[derive(Debug, Clone, PartialEq)]
pub struct UiContrastRegion {
    pub name: String,
    pub rect: PixelRect,
    pub min_contrast_ratio: f64,
    pub forbid_white_on_white: bool,
    pub forbid_black_on_black: bool,
}

/// Named region for side-by-side pixel MAE / SSIM comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComparisonRegion {
    pub name: String,
    pub rect: PixelRect,
}

// ---------------------------------------------------------------------------
// Contrast & Visibility Gate (Anti-White-on-White / Anti-Black-on-Black)
// ---------------------------------------------------------------------------

/// Classification of a contrast/visibility failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContrastFailureKind {
    None,
    WhiteOnWhite,
    BlackOnBlack,
    LowContrast,
    FlatInvisible,
    OutOfBounds,
}

impl ContrastFailureKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            ContrastFailureKind::None => "none",
            ContrastFailureKind::WhiteOnWhite => "white_on_white",
            ContrastFailureKind::BlackOnBlack => "black_on_black",
            ContrastFailureKind::LowContrast => "low_contrast",
            ContrastFailureKind::FlatInvisible => "flat_invisible",
            ContrastFailureKind::OutOfBounds => "out_of_bounds",
        }
    }
}

/// Contrast check result for a single UI element region.
#[derive(Debug, Clone, PartialEq)]
pub struct ContrastCheckResult {
    pub name: String,
    pub rect: PixelRect,
    pub passed: bool,
    pub failure_kind: ContrastFailureKind,
    pub bg_rgb: [u8; 3],
    pub fg_rgb: [u8; 3],
    pub bg_luminance: f64,
    pub fg_luminance: f64,
    pub contrast_ratio: f64,
    pub min_contrast_ratio: f64,
}

/// Computes WCAG 2.1 relative luminance in `[0.0, 1.0]` for an sRGB triple.
pub fn srgb_relative_luminance(rgb: [u8; 3]) -> f64 {
    fn linearize(channel: u8) -> f64 {
        let c = (channel as f64) / 255.0;
        if c <= 0.03928 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * linearize(rgb[0]) + 0.7152 * linearize(rgb[1]) + 0.0722 * linearize(rgb[2])
}

/// Computes WCAG 2.1 contrast ratio in `[1.0, 21.0]`.
pub fn wcag_contrast_ratio(lum_a: f64, lum_b: f64) -> f64 {
    let (hi, lo) = if lum_a >= lum_b {
        (lum_a, lum_b)
    } else {
        (lum_b, lum_a)
    };
    (hi + 0.05) / (lo + 0.05)
}

/// Validates contrast and visibility for every specified UI element region in
/// an RGBA8 framebuffer. Explicitly fails on white-on-white (for example light
/// tray icons on `#F3F3F3` / `#EEF4F9` Win11 Light Mica taskbar) and
/// black-on-black.
pub fn check_region_contrast(
    rgba: &[u8],
    fb_width: u32,
    fb_height: u32,
    regions: &[UiContrastRegion],
) -> Vec<ContrastCheckResult> {
    let expected_len = (fb_width as usize)
        .saturating_mul(fb_height as usize)
        .saturating_mul(4);
    let mut results = Vec::with_capacity(regions.len());

    for region in regions {
        let r = region.rect;
        if r.w == 0
            || r.h == 0
            || r.x.saturating_add(r.w) > fb_width
            || r.y.saturating_add(r.h) > fb_height
            || rgba.len() < expected_len
        {
            results.push(ContrastCheckResult {
                name: region.name.clone(),
                rect: r,
                passed: false,
                failure_kind: ContrastFailureKind::OutOfBounds,
                bg_rgb: [0, 0, 0],
                fg_rgb: [0, 0, 0],
                bg_luminance: 0.0,
                fg_luminance: 0.0,
                contrast_ratio: 1.0,
                min_contrast_ratio: region.min_contrast_ratio,
            });
            continue;
        }

        // Sample border pixels as background estimate, and all pixels to locate
        // the foreground strokes farthest from the background luminance.
        let mut border_pixels: Vec<([u8; 3], f64)> = Vec::new();
        let mut all_pixels: Vec<([u8; 3], f64)> = Vec::with_capacity((r.w * r.h) as usize);

        for dy in 0..r.h {
            let py = r.y + dy;
            for dx in 0..r.w {
                let px = r.x + dx;
                let off = ((py as usize) * (fb_width as usize) + (px as usize)) * 4;
                let rgb = [rgba[off], rgba[off + 1], rgba[off + 2]];
                let lum = srgb_relative_luminance(rgb);
                all_pixels.push((rgb, lum));
                if dx == 0 || dy == 0 || dx + 1 == r.w || dy + 1 == r.h {
                    border_pixels.push((rgb, lum));
                }
            }
        }

        border_pixels.sort_by(|a, b| a.1.total_cmp(&b.1));
        let (bg_rgb, bg_lum) = border_pixels[border_pixels.len() / 2];

        // Pick foreground pixels as the top 8% (at least 1 pixel) farthest in
        // luminance from the background median so thin 1px icon strokes or text
        // glyphs are measured accurately without being washed out by padding.
        all_pixels.sort_by(|a, b| {
            let da = (a.1 - bg_lum).abs();
            let db = (b.1 - bg_lum).abs();
            db.total_cmp(&da)
        });
        let fg_count = ((all_pixels.len() as f64) * 0.08).ceil() as usize;
        let fg_count = fg_count.max(1).min(all_pixels.len());

        let mut fg_r_sum: u64 = 0;
        let mut fg_g_sum: u64 = 0;
        let mut fg_b_sum: u64 = 0;
        let mut fg_lum_sum: f64 = 0.0;
        for &(rgb, lum) in &all_pixels[..fg_count] {
            fg_r_sum += rgb[0] as u64;
            fg_g_sum += rgb[1] as u64;
            fg_b_sum += rgb[2] as u64;
            fg_lum_sum += lum;
        }
        let fg_rgb = [
            (fg_r_sum / fg_count as u64) as u8,
            (fg_g_sum / fg_count as u64) as u8,
            (fg_b_sum / fg_count as u64) as u8,
        ];
        let fg_lum = fg_lum_sum / (fg_count as f64);
        let ratio = wcag_contrast_ratio(bg_lum, fg_lum);

        let max_lum_delta = (all_pixels[0].1 - bg_lum).abs();
        let failure_kind = if max_lum_delta < 0.002 {
            // Completely flat region: check whether it is white-on-white or
            // black-on-black first so diagnostics name the exact bug class.
            if region.forbid_white_on_white && bg_lum > 0.72 {
                ContrastFailureKind::WhiteOnWhite
            } else if region.forbid_black_on_black && bg_lum < 0.08 {
                ContrastFailureKind::BlackOnBlack
            } else {
                ContrastFailureKind::FlatInvisible
            }
        } else if ratio < region.min_contrast_ratio {
            if region.forbid_white_on_white && bg_lum > 0.72 && fg_lum > 0.72 {
                ContrastFailureKind::WhiteOnWhite
            } else if region.forbid_black_on_black && bg_lum < 0.08 && fg_lum < 0.08 {
                ContrastFailureKind::BlackOnBlack
            } else {
                ContrastFailureKind::LowContrast
            }
        } else {
            ContrastFailureKind::None
        };

        results.push(ContrastCheckResult {
            name: region.name.clone(),
            rect: r,
            passed: failure_kind == ContrastFailureKind::None,
            failure_kind,
            bg_rgb,
            fg_rgb,
            bg_luminance: bg_lum,
            fg_luminance: fg_lum,
            contrast_ratio: ratio,
            min_contrast_ratio: region.min_contrast_ratio,
        });
    }

    results
}

// ---------------------------------------------------------------------------
// Pointer Non-Stuck Invariant Validator
// ---------------------------------------------------------------------------

/// Semantic UI hit-test region under the pointer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerRegionKind {
    Neutral,
    Clickable,
    TextInput,
    ResizeEdge,
    TitleBar,
    Taskbar,
    Outside,
}

/// Kind of pointer lifecycle transition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerTransitionKind {
    Hover,
    Press,
    Drag,
    Release,
    Leave,
    FocusLoss,
}

/// One observed pointer state snapshot after a transition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PointerTransition {
    pub step_index: usize,
    pub kind: PointerTransitionKind,
    pub x: i32,
    pub y: i32,
    pub region: PointerRegionKind,
    pub cursor_name: String,
    pub buttons: u8,
    pub drag: Option<String>,
    pub capture: Option<u64>,
}

/// A detected stuck-pointer or invariant violation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PointerViolation {
    pub step_index: usize,
    pub kind: PointerTransitionKind,
    pub reason: String,
}

/// Summary report produced by [`PointerStateValidator`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PointerValidationReport {
    pub passed: bool,
    pub transitions_checked: usize,
    pub violations: Vec<PointerViolation>,
}

/// Validates pointer state machines across hover -> press -> drag -> release ->
/// leave -> focus-loss sequences so cursors, buttons, drags, and mouse
/// capture never get stuck.
pub struct PointerStateValidator;

impl PointerStateValidator {
    pub fn validate(transitions: &[PointerTransition]) -> PointerValidationReport {
        let mut violations = Vec::new();

        for t in transitions {
            match t.kind {
                PointerTransitionKind::Hover => {
                    if t.region == PointerRegionKind::Neutral && t.cursor_name != "default" {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "cursor stuck as '{}' on neutral region (expected 'default')",
                                t.cursor_name
                            ),
                        });
                    }
                    if t.buttons == 0 && t.drag.is_some() {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "drag state {:?} remained active during hover with buttons == 0",
                                t.drag
                            ),
                        });
                    }
                }
                PointerTransitionKind::Press => {
                    if t.buttons == 0 {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: "press transition recorded buttons == 0".to_string(),
                        });
                    }
                }
                PointerTransitionKind::Drag => {
                    if t.buttons == 0 {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: "drag transition active while buttons == 0".to_string(),
                        });
                    }
                }
                PointerTransitionKind::Release => {
                    if t.buttons != 0 {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "buttons remained 0x{:02X} after release (expected 0)",
                                t.buttons
                            ),
                        });
                    }
                    if t.drag.is_some() {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!("drag {:?} remained active after release", t.drag),
                        });
                    }
                    if t.capture.is_some() {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "capture HWND {:?} remained held after release",
                                t.capture
                            ),
                        });
                    }
                    if t.region == PointerRegionKind::Neutral && t.cursor_name != "default" {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "cursor stuck as '{}' after release on neutral region",
                                t.cursor_name
                            ),
                        });
                    }
                }
                PointerTransitionKind::Leave | PointerTransitionKind::FocusLoss => {
                    if t.cursor_name != "default" {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "cursor stuck as '{}' after {:?} (expected 'default')",
                                t.cursor_name, t.kind
                            ),
                        });
                    }
                    if t.buttons != 0 {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "buttons remained 0x{:02X} after {:?}",
                                t.buttons, t.kind
                            ),
                        });
                    }
                    if t.drag.is_some() {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!("drag {:?} remained active after {:?}", t.drag, t.kind),
                        });
                    }
                    if t.capture.is_some() {
                        violations.push(PointerViolation {
                            step_index: t.step_index,
                            kind: t.kind,
                            reason: format!(
                                "capture HWND {:?} remained held after {:?}",
                                t.capture, t.kind
                            ),
                        });
                    }
                }
            }
        }

        PointerValidationReport {
            passed: violations.is_empty(),
            transitions_checked: transitions.len(),
            violations,
        }
    }
}

// ---------------------------------------------------------------------------
// Lockstep Session Snapshots & Diff Engine (compare_nt_vs_vibedos)
// ---------------------------------------------------------------------------

/// Captured Real-NT ground-truth session snapshot.
#[derive(Debug, Clone)]
pub struct NtSessionSnapshot {
    pub edition: NtEdition,
    pub width: u32,
    pub height: u32,
    pub framebuffer_rgba: Vec<u8>,
    pub shell_hwnds: Vec<CapturedHwnd>,
    pub shell_draw_calls: Vec<CapturedDrawCall>,
    pub exe_captures: Vec<ExeWindowCapture>,
    pub pointer_trace: Vec<PointerTransition>,
}

/// Captured live vibeDOS session snapshot to validate against Real-NT.
#[derive(Debug, Clone)]
pub struct VibeDosSessionSnapshot {
    pub edition: NtEdition,
    pub width: u32,
    pub height: u32,
    pub framebuffer_rgba: Vec<u8>,
    pub shell_hwnds: Vec<CapturedHwnd>,
    pub shell_draw_calls: Vec<CapturedDrawCall>,
    pub exe_captures: Vec<ExeWindowCapture>,
    pub pointer_trace: Vec<PointerTransition>,
}

/// HWND hierarchy validation result for the shell or a single EXE.
#[derive(Debug, Clone, PartialEq)]
pub struct HwndTreeCheckResult {
    pub passed: bool,
    pub score_pct: f64,
    pub missing_classes: Vec<String>,
    pub extra_classes: Vec<String>,
    pub wrong_top_level_class: Option<(String, String)>,
    pub forbidden_classes_present: Vec<String>,
    pub style_mismatches: Vec<String>,
}

/// Per-EXE parity report entry.
#[derive(Debug, Clone, PartialEq)]
pub struct ExeParityReport {
    pub exe_name: String,
    pub score_pct: f64,
    pub passed: bool,
    pub hwnd_result: HwndTreeCheckResult,
    pub draw_call_match_pct: f64,
    pub missing_draw_apis: Vec<String>,
}

/// Per-region pixel comparison metrics between Real-NT and vibeDOS.
#[derive(Debug, Clone, PartialEq)]
pub struct RegionPixelDiff {
    pub name: String,
    pub rect: PixelRect,
    pub mae_0_255: f64,
    pub ssim: f64,
    pub exact_match_pct: f64,
}

/// Full side-by-side parity report returned by [`compare_nt_vs_vibedos`].
#[derive(Debug, Clone, PartialEq)]
pub struct ParityReport {
    pub edition: NtEdition,
    pub overall_score_pct: f64,
    pub passed: bool,
    pub shell_hwnd_result: HwndTreeCheckResult,
    pub exe_reports: Vec<ExeParityReport>,
    pub contrast_results: Vec<ContrastCheckResult>,
    pub region_pixel_diffs: Vec<RegionPixelDiff>,
    pub pointer_report: PointerValidationReport,
}

fn collect_all_classes(roots: &[CapturedHwnd]) -> Vec<String> {
    let mut out = Vec::new();
    for root in roots {
        for cls in root.all_classes() {
            if !out.iter().any(|c| c == cls) {
                out.push(cls.to_string());
            }
        }
    }
    out
}

/// Checks shell HWND presence against both the edition spec and the NT capture.
fn check_shell_hwnds(
    edition: NtEdition,
    nt_roots: &[CapturedHwnd],
    vibe_roots: &[CapturedHwnd],
) -> HwndTreeCheckResult {
    let spec = shell_hwnd_spec(edition);
    let vibe_classes = collect_all_classes(vibe_roots);
    let nt_classes = collect_all_classes(nt_roots);

    let mut required: Vec<&str> = vec![
        spec.tray_class,
        spec.start_button_class,
        spec.tray_notify_class,
        spec.tray_clock_class,
        spec.desktop_root_class,
        spec.desktop_view_class,
        spec.desktop_list_class,
    ];
    for &c in spec.task_band_classes {
        if !required.contains(&c) {
            required.push(c);
        }
    }

    let mut missing = Vec::new();
    for &req in &required {
        if !vibe_classes.iter().any(|c| c == req) {
            missing.push(req.to_string());
        }
    }

    let mut extra = Vec::new();
    if !nt_classes.is_empty() {
        for vc in &vibe_classes {
            if !nt_classes.iter().any(|nc| nc == vc) && !required.iter().any(|r| r == vc) {
                extra.push(vc.clone());
            }
        }
    }

    let monotonic = validate_monotonic_hwnd_tree(vibe_roots);
    let style_mismatches: Vec<String> = monotonic
        .violations
        .iter()
        .map(|v| v.detail.clone())
        .collect();

    let total_checks = required.len() + 1;
    let matched =
        required.len().saturating_sub(missing.len()) + usize::from(style_mismatches.is_empty());
    let score_pct = (matched as f64 / total_checks as f64) * 100.0;

    HwndTreeCheckResult {
        passed: missing.is_empty() && style_mismatches.is_empty(),
        score_pct,
        missing_classes: missing,
        extra_classes: extra,
        wrong_top_level_class: None,
        forbidden_classes_present: Vec::new(),
        style_mismatches,
    }
}

/// Checks one EXE capture against its edition ground-truth spec and NT capture.
fn check_exe_parity(
    edition: NtEdition,
    nt_cap: Option<&ExeWindowCapture>,
    vibe_cap: Option<&ExeWindowCapture>,
    exe: CoreWindowsExe,
) -> ExeParityReport {
    let spec = exe_edition_spec(exe, edition);
    let Some(vibe) = vibe_cap else {
        return ExeParityReport {
            exe_name: exe.exe_name().to_string(),
            score_pct: 0.0,
            passed: false,
            hwnd_result: HwndTreeCheckResult {
                passed: false,
                score_pct: 0.0,
                missing_classes: vec![spec.top_level_class.to_string()],
                extra_classes: Vec::new(),
                wrong_top_level_class: Some((
                    spec.top_level_class.to_string(),
                    "<missing>".to_string(),
                )),
                forbidden_classes_present: Vec::new(),
                style_mismatches: Vec::new(),
            },
            draw_call_match_pct: 0.0,
            missing_draw_apis: spec
                .required_draw_apis
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
        };
    };

    let mut wrong_top_level_class = None;
    let top_ok = vibe.root_hwnd.class_name == spec.top_level_class;
    if !top_ok {
        wrong_top_level_class = Some((
            spec.top_level_class.to_string(),
            vibe.root_hwnd.class_name.clone(),
        ));
    }

    let vibe_desc = vibe.root_hwnd.descendant_classes();
    let mut missing_classes = Vec::new();
    for &req in spec.required_child_classes {
        if !vibe_desc.contains(&req) {
            missing_classes.push(req.to_string());
        }
    }

    let mut forbidden_classes_present = Vec::new();
    for &forb in spec.forbidden_child_classes {
        if vibe_desc.contains(&forb) || vibe.root_hwnd.class_name == forb {
            forbidden_classes_present.push(forb.to_string());
        }
    }

    let mut extra_classes = Vec::new();
    if let Some(nt) = nt_cap {
        let nt_desc = nt.root_hwnd.descendant_classes();
        for &vc in &vibe_desc {
            if !nt_desc.contains(&vc)
                && !spec.required_child_classes.contains(&vc)
                && !extra_classes.iter().any(|e| e == vc)
            {
                extra_classes.push(vc.to_string());
            }
        }
    }

    let mut style_mismatches = Vec::new();
    if (vibe.root_hwnd.style & spec.required_style_mask) != spec.required_style_mask {
        style_mismatches.push(format!(
            "style 0x{:08X} missing required bits 0x{:08X}",
            vibe.root_hwnd.style,
            spec.required_style_mask & !vibe.root_hwnd.style
        ));
    }
    if (vibe.root_hwnd.ex_style & spec.required_ex_style_mask) != spec.required_ex_style_mask {
        style_mismatches.push(format!(
            "ex_style 0x{:08X} missing required bits 0x{:08X}",
            vibe.root_hwnd.ex_style,
            spec.required_ex_style_mask & !vibe.root_hwnd.ex_style
        ));
    }
    if vibe.root_hwnd.hwnd < REPLAY_BOOT_NEXT_HWND {
        style_mismatches.push(format!(
            "root HWND 0x{:08X} is below boot nextHwnd 0x{:08X}",
            vibe.root_hwnd.hwnd, REPLAY_BOOT_NEXT_HWND
        ));
    }
    let monotonic = validate_monotonic_hwnd_tree(core::slice::from_ref(&vibe.root_hwnd));
    for violation in monotonic.violations {
        style_mismatches.push(violation.detail);
    }

    let total_hwnd_checks = 1 + spec.required_child_classes.len() + 2;
    let mut passed_hwnd_checks = usize::from(top_ok)
        + spec
            .required_child_classes
            .len()
            .saturating_sub(missing_classes.len())
        + usize::from(forbidden_classes_present.is_empty())
        + usize::from(style_mismatches.is_empty());
    if !forbidden_classes_present.is_empty() {
        passed_hwnd_checks = passed_hwnd_checks.saturating_sub(1);
    }
    let hwnd_score = (passed_hwnd_checks as f64 / total_hwnd_checks as f64) * 100.0;

    let mut missing_draw_apis = Vec::new();
    for &api in spec.required_draw_apis {
        if !vibe.draw_calls.iter().any(|dc| dc.api == api) {
            missing_draw_apis.push(api.to_string());
        }
    }
    let draw_call_match_pct = if spec.required_draw_apis.is_empty() {
        100.0
    } else {
        let hit = spec
            .required_draw_apis
            .len()
            .saturating_sub(missing_draw_apis.len());
        (hit as f64 / spec.required_draw_apis.len() as f64) * 100.0
    };

    let hwnd_passed = top_ok
        && missing_classes.is_empty()
        && forbidden_classes_present.is_empty()
        && style_mismatches.is_empty();
    let score_pct = hwnd_score * 0.7 + draw_call_match_pct * 0.3;

    ExeParityReport {
        exe_name: exe.exe_name().to_string(),
        score_pct,
        passed: hwnd_passed && missing_draw_apis.is_empty(),
        hwnd_result: HwndTreeCheckResult {
            passed: hwnd_passed,
            score_pct: hwnd_score,
            missing_classes,
            extra_classes,
            wrong_top_level_class,
            forbidden_classes_present,
            style_mismatches,
        },
        draw_call_match_pct,
        missing_draw_apis,
    }
}

/// Computes MAE (0..255), luminance SSIM (0..1), and exact-pixel match % for a region.
pub fn compute_region_pixel_diff(
    nt_rgba: &[u8],
    nt_w: u32,
    nt_h: u32,
    vibe_rgba: &[u8],
    vibe_w: u32,
    vibe_h: u32,
    region: &ComparisonRegion,
) -> RegionPixelDiff {
    let r = region.rect;
    if r.w == 0
        || r.h == 0
        || r.x + r.w > nt_w
        || r.y + r.h > nt_h
        || r.x + r.w > vibe_w
        || r.y + r.h > vibe_h
        || nt_rgba.len() < (nt_w as usize * nt_h as usize * 4)
        || vibe_rgba.len() < (vibe_w as usize * vibe_h as usize * 4)
    {
        return RegionPixelDiff {
            name: region.name.clone(),
            rect: r,
            mae_0_255: 255.0,
            ssim: 0.0,
            exact_match_pct: 0.0,
        };
    }

    let n = (r.w as usize) * (r.h as usize);
    let mut abs_err_sum: f64 = 0.0;
    let mut exact_count: usize = 0;

    let mut mean_x: f64 = 0.0;
    let mut mean_y: f64 = 0.0;
    let mut lums_x = Vec::with_capacity(n);
    let mut lums_y = Vec::with_capacity(n);

    for dy in 0..r.h {
        let py = (r.y + dy) as usize;
        for dx in 0..r.w {
            let px = (r.x + dx) as usize;
            let off_nt = (py * nt_w as usize + px) * 4;
            let off_vb = (py * vibe_w as usize + px) * 4;

            let dr = (nt_rgba[off_nt] as i32 - vibe_rgba[off_vb] as i32).abs();
            let dg = (nt_rgba[off_nt + 1] as i32 - vibe_rgba[off_vb + 1] as i32).abs();
            let db = (nt_rgba[off_nt + 2] as i32 - vibe_rgba[off_vb + 2] as i32).abs();
            abs_err_sum += (dr + dg + db) as f64 / 3.0;
            if dr == 0 && dg == 0 && db == 0 {
                exact_count += 1;
            }

            let lx = 0.299 * nt_rgba[off_nt] as f64
                + 0.587 * nt_rgba[off_nt + 1] as f64
                + 0.114 * nt_rgba[off_nt + 2] as f64;
            let ly = 0.299 * vibe_rgba[off_vb] as f64
                + 0.587 * vibe_rgba[off_vb + 1] as f64
                + 0.114 * vibe_rgba[off_vb + 2] as f64;
            lums_x.push(lx);
            lums_y.push(ly);
            mean_x += lx;
            mean_y += ly;
        }
    }

    mean_x /= n as f64;
    mean_y /= n as f64;

    let mut var_x: f64 = 0.0;
    let mut var_y: f64 = 0.0;
    let mut cov_xy: f64 = 0.0;
    for i in 0..n {
        let dx = lums_x[i] - mean_x;
        let dy = lums_y[i] - mean_y;
        var_x += dx * dx;
        var_y += dy * dy;
        cov_xy += dx * dy;
    }
    var_x /= n as f64;
    var_y /= n as f64;
    cov_xy /= n as f64;

    // Standard SSIM constants for 8-bit luminance dynamic range L = 255.
    let c1 = (0.01_f64 * 255.0).powi(2);
    let c2 = (0.03_f64 * 255.0).powi(2);
    let numer = (2.0 * mean_x * mean_y + c1) * (2.0 * cov_xy + c2);
    let denom = (mean_x * mean_x + mean_y * mean_y + c1) * (var_x + var_y + c2);
    let ssim = (numer / denom).clamp(0.0, 1.0);

    RegionPixelDiff {
        name: region.name.clone(),
        rect: r,
        mae_0_255: abs_err_sum / (n as f64),
        ssim,
        exact_match_pct: (exact_count as f64 / n as f64) * 100.0,
    }
}

/// Compares a Real-NT session snapshot against a live vibeDOS session snapshot
/// across shell HWNDs, per-EXE HWND + draw-call parity, region contrast, pixel
/// MAE/SSIM, and pointer non-stuck invariants.
pub fn compare_nt_vs_vibedos(
    nt: &NtSessionSnapshot,
    vibedos: &VibeDosSessionSnapshot,
    contrast_regions: &[UiContrastRegion],
    pixel_regions: &[ComparisonRegion],
) -> ParityReport {
    let edition = nt.edition;
    let mut shell_hwnd_result = check_shell_hwnds(edition, &nt.shell_hwnds, &vibedos.shell_hwnds);
    let session_monotonic =
        validate_session_monotonic_hwnds(&vibedos.shell_hwnds, &vibedos.exe_captures);
    if !session_monotonic.passed {
        for v in session_monotonic.violations {
            if !shell_hwnd_result.style_mismatches.contains(&v.detail) {
                shell_hwnd_result.style_mismatches.push(v.detail);
            }
        }
        shell_hwnd_result.passed = false;
        shell_hwnd_result.score_pct = (shell_hwnd_result.score_pct * 0.5).min(99.0);
    }

    // Evaluate every EXE present in either snapshot.
    let mut exes_to_check: Vec<CoreWindowsExe> = Vec::new();
    for cap in &nt.exe_captures {
        if !exes_to_check.contains(&cap.exe) {
            exes_to_check.push(cap.exe);
        }
    }
    for cap in &vibedos.exe_captures {
        if !exes_to_check.contains(&cap.exe) {
            exes_to_check.push(cap.exe);
        }
    }

    let mut exe_reports = Vec::with_capacity(exes_to_check.len());
    for exe in exes_to_check {
        let nt_cap = nt.exe_captures.iter().find(|c| c.exe == exe);
        let vb_cap = vibedos.exe_captures.iter().find(|c| c.exe == exe);
        exe_reports.push(check_exe_parity(edition, nt_cap, vb_cap, exe));
    }

    let contrast_results = check_region_contrast(
        &vibedos.framebuffer_rgba,
        vibedos.width,
        vibedos.height,
        contrast_regions,
    );

    let mut region_pixel_diffs = Vec::with_capacity(pixel_regions.len());
    for reg in pixel_regions {
        region_pixel_diffs.push(compute_region_pixel_diff(
            &nt.framebuffer_rgba,
            nt.width,
            nt.height,
            &vibedos.framebuffer_rgba,
            vibedos.width,
            vibedos.height,
            reg,
        ));
    }

    let pointer_report = PointerStateValidator::validate(&vibedos.pointer_trace);

    // Weighted aggregate score:
    // - 25% shell HWND parity
    // - 35% average per-EXE HWND + draw-call parity
    // - 15% contrast gate pass rate
    // - 15% pixel SSIM average
    // - 10% pointer non-stuck gate
    let exe_avg = if exe_reports.is_empty() {
        100.0
    } else {
        exe_reports.iter().map(|r| r.score_pct).sum::<f64>() / (exe_reports.len() as f64)
    };
    let contrast_score = if contrast_results.is_empty() {
        100.0
    } else {
        let passed = contrast_results.iter().filter(|c| c.passed).count();
        (passed as f64 / contrast_results.len() as f64) * 100.0
    };
    let pixel_score = if region_pixel_diffs.is_empty() {
        100.0
    } else {
        (region_pixel_diffs.iter().map(|d| d.ssim).sum::<f64>()
            / (region_pixel_diffs.len() as f64))
            * 100.0
    };
    let pointer_score = if pointer_report.passed { 100.0 } else { 0.0 };

    let overall_score_pct = shell_hwnd_result.score_pct * 0.25
        + exe_avg * 0.35
        + contrast_score * 0.15
        + pixel_score * 0.15
        + pointer_score * 0.10;

    let passed = shell_hwnd_result.passed
        && exe_reports.iter().all(|r| r.passed)
        && contrast_results.iter().all(|c| c.passed)
        && pointer_report.passed;

    ParityReport {
        edition,
        overall_score_pct,
        passed,
        shell_hwnd_result,
        exe_reports,
        contrast_results,
        region_pixel_diffs,
        pointer_report,
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

impl ParityReport {
    /// Serializes the report to deterministic JSON without external crates.
    pub fn to_json(&self) -> String {
        let mut s = String::new();
        let _ = write!(
            s,
            "{{\"edition\":{},\"overall_score_pct\":{:.2},\"passed\":{},\"shell_hwnd_score_pct\":{:.2},\"exe_reports\":[",
            json_escape(self.edition.slug()),
            self.overall_score_pct,
            self.passed,
            self.shell_hwnd_result.score_pct
        );
        for (i, er) in self.exe_reports.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            let _ = write!(
                s,
                "{{\"exe\":{},\"score_pct\":{:.2},\"passed\":{},\"draw_call_match_pct\":{:.2},\"missing_hwnds\":{},\"forbidden_hwnds\":{}}}",
                json_escape(&er.exe_name),
                er.score_pct,
                er.passed,
                er.draw_call_match_pct,
                er.hwnd_result.missing_classes.len(),
                er.hwnd_result.forbidden_classes_present.len()
            );
        }
        s.push_str("],\"contrast_failures\":");
        let contrast_fail_count = self.contrast_results.iter().filter(|c| !c.passed).count();
        let _ = write!(s, "{},\"pointer_passed\":{},\"pointer_violations\":{}}}",
            contrast_fail_count,
            self.pointer_report.passed,
            self.pointer_report.violations.len()
        );
        s
    }
}

// ---------------------------------------------------------------------------
// 1. Text / Label / Font Parity (TextParityCheck)
// ---------------------------------------------------------------------------

/// Font anti-aliasing profile per Windows era.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontAaMode {
    /// 1-bit aliased raster/bitmap rendering (Win1.x through WinXP classic).
    Aliased1Bit,
    /// ClearType / subpixel or grayscale AA (Vista through Win11).
    ClearType,
}

impl NtEdition {
    /// Expected default font anti-aliasing mode for the edition.
    pub const fn expected_aa_mode(self) -> FontAaMode {
        match self {
            NtEdition::Win2000 | NtEdition::WinXp => FontAaMode::Aliased1Bit,
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11 => {
                FontAaMode::ClearType
            }
        }
    }

    /// Expected default UI font size in pixels at 96 DPI.
    pub const fn ui_font_px(self) -> u32 {
        match self {
            NtEdition::Win2000 | NtEdition::WinXp => 11,
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11 => 12,
        }
    }
}

/// Ground-truth text, label, and font expectations for an EXE on an edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextParitySpec {
    pub exe: CoreWindowsExe,
    pub edition: NtEdition,
    pub expected_title: &'static str,
    pub expected_menu_items: &'static [&'static str],
    pub expected_columns: &'static [&'static str],
    pub expected_tabs_or_nav: &'static [&'static str],
    pub expected_status_tokens: &'static [&'static str],
    pub expected_font_family: &'static str,
    pub expected_font_size_px: u32,
    pub expected_aa_mode: FontAaMode,
}

/// Observed text, labels, and font metadata captured from a rendered window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedTextState {
    pub title: String,
    pub menu_items: Vec<String>,
    pub columns: Vec<String>,
    pub tabs_or_nav: Vec<String>,
    pub status_tokens: Vec<String>,
    pub font_family: String,
    pub font_size_px: u32,
    pub aa_mode: FontAaMode,
}

/// Result of verifying text, labels, and font parity.
#[derive(Debug, Clone, PartialEq)]
pub struct TextParityResult {
    pub exe_name: String,
    pub edition: NtEdition,
    pub passed: bool,
    pub score_pct: f64,
    pub title_mismatch: Option<(String, String)>,
    pub missing_labels: Vec<String>,
    pub invented_labels: Vec<String>,
    pub font_family_mismatch: Option<(String, String)>,
    pub font_size_mismatch: Option<(u32, u32)>,
    pub aa_mode_mismatch: Option<(FontAaMode, FontAaMode)>,
}

/// Returns ground-truth text/label/font spec for an EXE on an edition.
pub fn text_parity_spec(exe: ExeKind, edition: NtEdition) -> TextParitySpec {
    let font_family = match exe {
        ExeKind::CmdPrompt => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => "Terminal",
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => "Consolas",
            NtEdition::Win11 => "Cascadia Mono",
        },
        ExeKind::PowerShell => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => "Lucida Console",
            NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => "Consolas",
            NtEdition::Win11 => "Cascadia Mono",
        },
        ExeKind::Notepad => match edition {
            NtEdition::Win11 => "Consolas",
            _ => "Lucida Console",
        },
        _ => edition.ui_font(),
    };

    let (title, menus, columns, tabs, status): (
        &'static str,
        &'static [&'static str],
        &'static [&'static str],
        &'static [&'static str],
        &'static [&'static str],
    ) = match exe {
        ExeKind::TaskManager => match edition {
            NtEdition::Win2000 | NtEdition::WinXp | NtEdition::Win7 => (
                "Windows Task Manager",
                &["File", "Options", "View", "Help"],
                &["Image Name", "User Name", "CPU", "Mem Usage"],
                &["Applications", "Processes", "Performance", "Networking"],
                &["Processes:", "CPU Usage:", "Commit Charge:"],
            ),
            NtEdition::Win81 | NtEdition::Win10 => (
                "Task Manager",
                &["File", "Options", "View"],
                &["Name", "Status", "CPU", "Memory", "Disk", "Network"],
                &[
                    "Processes",
                    "Performance",
                    "App history",
                    "Startup",
                    "Users",
                    "Details",
                    "Services",
                ],
                &[],
            ),
            NtEdition::Win11 => (
                "Task Manager",
                &[],
                &["Name", "Status", "CPU", "Memory", "Disk", "Network"],
                &[
                    "Processes",
                    "Performance",
                    "App history",
                    "Startup apps",
                    "Users",
                    "Details",
                    "Services",
                ],
                &[],
            ),
        },
        ExeKind::Notepad => match edition {
            NtEdition::Win11 => (
                "Untitled - Notepad",
                &["File", "Edit", "View"],
                &[],
                &[],
                &["Ln 1, Col 1", "UTF-8"],
            ),
            _ => (
                "Untitled - Notepad",
                &["File", "Edit", "Format", "View", "Help"],
                &[],
                &[],
                &["Ln 1, Col 1"],
            ),
        },
        ExeKind::Explorer => match edition {
            NtEdition::Win2000 | NtEdition::WinXp => (
                "My Computer",
                &["File", "Edit", "View", "Favorites", "Tools", "Help"],
                &["Name", "Type", "Total Size", "Free Space"],
                &[],
                &["My Computer"],
            ),
            NtEdition::Win7 => (
                "Computer",
                &["Organize", "System properties", "Uninstall or change a program"],
                &["Name", "Type", "Total Size", "Free Space"],
                &["Favorites", "Libraries", "Computer", "Network"],
                &["items"],
            ),
            NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11 => (
                "This PC",
                &["File", "Home", "Share", "View"],
                &["Name", "Date modified", "Type", "Size"],
                &["Quick access", "Desktop", "Downloads", "Documents", "This PC"],
                &["items"],
            ),
        },
        ExeKind::CmdPrompt => ("Command Prompt", &[], &[], &[], &[]),
        ExeKind::Calculator => (
            "Calculator",
            match edition {
                NtEdition::Win10 | NtEdition::Win11 => &[],
                _ => &["Edit", "View", "Help"],
            },
            &[],
            &[],
            &[],
        ),
        ExeKind::Paint => (
            "untitled - Paint",
            match edition {
                NtEdition::Win2000 | NtEdition::WinXp => {
                    &["File", "Edit", "View", "Image", "Colors", "Help"]
                }
                _ => &["File", "Home", "View"],
            },
            &[],
            &[],
            &["px"],
        ),
        ExeKind::ControlPanel => ("Control Panel", &[], &[], &[], &[]),
        ExeKind::InternetExplorer => (
            "Internet Explorer",
            &["File", "Edit", "View", "Favorites", "Tools", "Help"],
            &[],
            &[],
            &["Done"],
        ),
        ExeKind::WinVer => ("About Windows", &[], &[], &[], &[]),
        ExeKind::RegEdit => (
            "Registry Editor",
            &["File", "Edit", "View", "Favorites", "Help"],
            &["Name", "Type", "Data"],
            &[
                "HKEY_CLASSES_ROOT",
                "HKEY_CURRENT_USER",
                "HKEY_LOCAL_MACHINE",
                "HKEY_USERS",
                "HKEY_CURRENT_CONFIG",
            ],
            &["Computer"],
        ),
        ExeKind::PowerShell => ("Windows PowerShell", &[], &[], &[], &[]),
        ExeKind::HelpAndSupport => ("Windows Help and Support", &[], &[], &[], &[]),
        ExeKind::WordPad => (
            "Document - WordPad",
            match edition {
                NtEdition::Win2000 | NtEdition::WinXp => {
                    &["File", "Edit", "View", "Insert", "Format", "Help"]
                }
                _ => &["File", "Home", "View"],
            },
            &[],
            &[],
            &[],
        ),
        ExeKind::CharMap => ("Character Map", &[], &[], &[], &["U+0021"]),
        ExeKind::DxDiag => (
            "DirectX Diagnostic Tool",
            &[],
            &[],
            &["System", "Display", "Sound", "Input"],
            &[],
        ),
        ExeKind::EventVwr => (
            "Event Viewer",
            &["File", "Action", "View", "Help"],
            &["Level", "Date and Time", "Source", "Event ID"],
            &["Windows Logs", "Application", "Security", "System"],
            &[],
        ),
        ExeKind::PerfMon => (
            "Performance Monitor",
            &["File", "Action", "View", "Help"],
            &["Counter", "Instance", "Parent", "Object"],
            &["Monitoring Tools", "Performance Monitor"],
            &[],
        ),
        ExeKind::MsInfo32 => (
            "System Information",
            &["File", "Edit", "View", "Help"],
            &["Item", "Value"],
            &[
                "System Summary",
                "Hardware Resources",
                "Components",
                "Software Environment",
            ],
            &[],
        ),
        ExeKind::ProgramManager => (
            "Program Manager",
            &["File", "Options", "Window", "Help"],
            &[],
            &[],
            &[],
        ),
        ExeKind::MsDosExecutive => (
            "MS-DOS Executive",
            &["File", "View", "Special"],
            &[],
            &[],
            &[],
        ),
        ExeKind::RunDialog => ("Run", &[], &[], &[], &[]),
        ExeKind::DisplaySettings => (
            match edition {
                NtEdition::Win2000 | NtEdition::WinXp => "Display Properties",
                NtEdition::Win7 | NtEdition::Win81 => "Screen Resolution",
                NtEdition::Win10 | NtEdition::Win11 => "Settings",
            },
            &[],
            &[],
            match edition {
                NtEdition::Win2000 | NtEdition::WinXp => {
                    &["Themes", "Desktop", "Screen Saver", "Appearance", "Settings"]
                }
                _ => &[],
            },
            &[],
        ),
        ExeKind::FolderOptions => (
            "Folder Options",
            &[],
            &[],
            &["General", "View", "Search"],
            &[],
        ),
        ExeKind::TaskbarProperties => (
            match edition {
                NtEdition::Win2000 | NtEdition::WinXp => "Taskbar and Start Menu Properties",
                NtEdition::Win7 | NtEdition::Win81 => "Taskbar and Navigation properties",
                NtEdition::Win10 | NtEdition::Win11 => "Settings",
            },
            &[],
            &[],
            match edition {
                NtEdition::Win2000 | NtEdition::WinXp | NtEdition::Win7 | NtEdition::Win81 => {
                    &["Taskbar", "Start Menu", "Toolbars"]
                }
                _ => &[],
            },
            &[],
        ),
        ExeKind::FileProperties => (
            "Properties",
            &[],
            &[],
            &["General", "Security", "Details"],
            &[],
        ),
        ExeKind::TurnOffComputer => (
            match edition {
                NtEdition::Win2000 => "Shut Down Windows",
                NtEdition::WinXp => "Turn off computer",
                _ => "Shut Down Windows",
            },
            &[],
            &[],
            &[],
            &[],
        ),
    };

    TextParitySpec {
        exe,
        edition,
        expected_title: title,
        expected_menu_items: menus,
        expected_columns: columns,
        expected_tabs_or_nav: tabs,
        expected_status_tokens: status,
        expected_font_family: font_family,
        expected_font_size_px: edition.ui_font_px(),
        expected_aa_mode: edition.expected_aa_mode(),
    }
}

/// Text, label, and font parity validator.
pub struct TextParityCheck;

impl TextParityCheck {
    pub fn verify(spec: &TextParitySpec, observed: &ObservedTextState) -> TextParityResult {
        let mut missing_labels = Vec::new();
        let mut invented_labels = Vec::new();

        let title_mismatch = if observed.title == spec.expected_title {
            None
        } else {
            Some((spec.expected_title.to_string(), observed.title.clone()))
        };

        let check_list = |kind: &str,
                          expected: &[&str],
                          actual: &[String],
                          missing: &mut Vec<String>,
                          invented: &mut Vec<String>| {
            for &exp in expected {
                if !actual.iter().any(|a| a == exp) {
                    missing.push(format!("{kind}:{exp}"));
                }
            }
            for act in actual {
                if !expected.iter().any(|e| *e == act.as_str()) {
                    invented.push(format!("{kind}:{act}"));
                }
            }
        };

        check_list(
            "menu",
            spec.expected_menu_items,
            &observed.menu_items,
            &mut missing_labels,
            &mut invented_labels,
        );
        check_list(
            "column",
            spec.expected_columns,
            &observed.columns,
            &mut missing_labels,
            &mut invented_labels,
        );
        check_list(
            "nav",
            spec.expected_tabs_or_nav,
            &observed.tabs_or_nav,
            &mut missing_labels,
            &mut invented_labels,
        );
        check_list(
            "status",
            spec.expected_status_tokens,
            &observed.status_tokens,
            &mut missing_labels,
            &mut invented_labels,
        );

        let font_family_mismatch = if observed.font_family == spec.expected_font_family {
            None
        } else {
            Some((
                spec.expected_font_family.to_string(),
                observed.font_family.clone(),
            ))
        };
        let font_size_mismatch = if observed.font_size_px == spec.expected_font_size_px {
            None
        } else {
            Some((spec.expected_font_size_px, observed.font_size_px))
        };
        let aa_mode_mismatch = if observed.aa_mode == spec.expected_aa_mode {
            None
        } else {
            Some((spec.expected_aa_mode, observed.aa_mode))
        };

        let total_checks = 4
            + spec.expected_menu_items.len()
            + spec.expected_columns.len()
            + spec.expected_tabs_or_nav.len()
            + spec.expected_status_tokens.len();
        let failed_checks = usize::from(title_mismatch.is_some())
            + usize::from(font_family_mismatch.is_some())
            + usize::from(font_size_mismatch.is_some())
            + usize::from(aa_mode_mismatch.is_some())
            + missing_labels.len()
            + invented_labels.len();

        let passed = failed_checks == 0;
        let score_pct = if total_checks == 0 {
            100.0
        } else {
            let ok = total_checks.saturating_sub(failed_checks);
            (ok as f64 / total_checks as f64) * 100.0
        };

        TextParityResult {
            exe_name: spec.exe.exe_name().to_string(),
            edition: spec.edition,
            passed,
            score_pct,
            title_mismatch,
            missing_labels,
            invented_labels,
            font_family_mismatch,
            font_size_mismatch,
            aa_mode_mismatch,
        }
    }
}

// ---------------------------------------------------------------------------
// 2. Bitmap & Sprite Parity (SpriteParityCheck)
// ---------------------------------------------------------------------------

/// Category of real Windows bitmap/sprite asset verified for parity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpriteKind {
    StartButtonOrb,
    CaptionButton,
    TrayIcon,
    AppIcon,
    ExplorerIcon,
    CplIcon,
    WinverBanner,
}

/// Expected sprite dimensions, variance, and contrast constraints.
#[derive(Debug, Clone, PartialEq)]
pub struct SpriteParitySpec {
    pub name: String,
    pub kind: SpriteKind,
    pub expected_w: u32,
    pub expected_h: u32,
    pub min_luma_stddev: f64,
    pub min_contrast_ratio: f64,
    pub bg_rgb: [u8; 3],
}

/// Captured RGBA8 sprite buffer to validate.
#[derive(Debug, Clone)]
pub struct ObservedSprite {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub is_fallback_placeholder: bool,
}

/// Result of verifying a single bitmap/sprite asset.
#[derive(Debug, Clone, PartialEq)]
pub struct SpriteParityResult {
    pub name: String,
    pub kind: SpriteKind,
    pub passed: bool,
    pub dimension_match: bool,
    pub non_blank: bool,
    pub luma_stddev: f64,
    pub contrast_passed: bool,
    pub contrast_failure: ContrastFailureKind,
    pub contrast_ratio: f64,
    pub missing_fallback_detected: bool,
    pub score_pct: f64,
}

/// Bitmap and sprite parity validator.
pub struct SpriteParityCheck;

impl SpriteParityCheck {
    pub fn verify(spec: &SpriteParitySpec, observed: &ObservedSprite) -> SpriteParityResult {
        let dimension_match =
            observed.width == spec.expected_w && observed.height == spec.expected_h;
        let expected_bytes = (observed.width as usize)
            .saturating_mul(observed.height as usize)
            .saturating_mul(4);

        if observed.width == 0
            || observed.height == 0
            || observed.rgba.len() < expected_bytes
        {
            return SpriteParityResult {
                name: spec.name.clone(),
                kind: spec.kind,
                passed: false,
                dimension_match,
                non_blank: false,
                luma_stddev: 0.0,
                contrast_passed: false,
                contrast_failure: ContrastFailureKind::OutOfBounds,
                contrast_ratio: 1.0,
                missing_fallback_detected: observed.is_fallback_placeholder,
                score_pct: 0.0,
            };
        }

        // Composite sprite over its expected surface background and measure both
        // pixel variance (non-blank) and WCAG contrast against bg_rgb.
        let n = (observed.width as usize) * (observed.height as usize);
        let bg_lum = srgb_relative_luminance(spec.bg_rgb);
        let mut lums = Vec::with_capacity(n);
        let mut max_ratio = 1.0_f64;
        let mut best_fg_lum = bg_lum;
        let mut opaque_count = 0usize;

        for px in observed.rgba[..expected_bytes].chunks_exact(4) {
            let a = (px[3] as f64) / 255.0;
            if px[3] > 16 {
                opaque_count += 1;
            }
            let r = (px[0] as f64 * a + spec.bg_rgb[0] as f64 * (1.0 - a)).round() as u8;
            let g = (px[1] as f64 * a + spec.bg_rgb[1] as f64 * (1.0 - a)).round() as u8;
            let b = (px[2] as f64 * a + spec.bg_rgb[2] as f64 * (1.0 - a)).round() as u8;
            let lum = srgb_relative_luminance([r, g, b]);
            lums.push(lum);
            let ratio = wcag_contrast_ratio(bg_lum, lum);
            if ratio > max_ratio {
                max_ratio = ratio;
                best_fg_lum = lum;
            }
        }

        let mean = lums.iter().sum::<f64>() / (n as f64);
        let variance = lums.iter().map(|&l| (l - mean) * (l - mean)).sum::<f64>() / (n as f64);
        let luma_stddev = variance.sqrt();
        let non_blank = opaque_count > 0 && luma_stddev >= spec.min_luma_stddev;

        let contrast_failure = if opaque_count == 0 {
            ContrastFailureKind::FlatInvisible
        } else if max_ratio < spec.min_contrast_ratio {
            if bg_lum > 0.72 && best_fg_lum > 0.72 {
                ContrastFailureKind::WhiteOnWhite
            } else if bg_lum < 0.08 && best_fg_lum < 0.08 {
                ContrastFailureKind::BlackOnBlack
            } else {
                ContrastFailureKind::LowContrast
            }
        } else {
            ContrastFailureKind::None
        };
        let contrast_passed = contrast_failure == ContrastFailureKind::None;

        let checks = [
            dimension_match,
            non_blank,
            contrast_passed,
            !observed.is_fallback_placeholder,
        ];
        let ok_count = checks.iter().filter(|&&c| c).count();
        let score_pct = (ok_count as f64 / checks.len() as f64) * 100.0;
        let passed = ok_count == checks.len();

        SpriteParityResult {
            name: spec.name.clone(),
            kind: spec.kind,
            passed,
            dimension_match,
            non_blank,
            luma_stddev,
            contrast_passed,
            contrast_failure,
            contrast_ratio: max_ratio,
            missing_fallback_detected: observed.is_fallback_placeholder,
            score_pct,
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Scrollbar Logic & Geometry Parity (ScrollbarParityCheck)
// ---------------------------------------------------------------------------

/// Edition-exact Windows `SCROLLINFO` + `SM_CXVSCROLL` geometry specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScrollbarParitySpec {
    pub edition: NtEdition,
    pub min_width_px: u32,
    pub max_width_px: u32,
    pub min_thumb_px: u32,
    pub arrow_button_px: u32,
    pub required_draw_calls: &'static [&'static str],
}

/// Observed scrollbar state and rendered geometry for a scrollable container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedScrollbar {
    pub edition: NtEdition,
    pub width_px: u32,
    pub content_size: u32,
    pub viewport_size: u32,
    pub track_px: u32,
    pub visible: bool,
    pub thumb_px: u32,
    pub draw_calls: Vec<String>,
}

/// Result of verifying Windows `SCROLLINFO` geometry and era draw calls.
#[derive(Debug, Clone, PartialEq)]
pub struct ScrollbarParityResult {
    pub edition: NtEdition,
    pub passed: bool,
    pub width_ok: bool,
    pub visibility_ok: bool,
    pub thumb_size_ok: bool,
    pub expected_thumb_px: u32,
    pub observed_thumb_px: u32,
    pub missing_draw_calls: Vec<String>,
    pub score_pct: f64,
}

/// Returns the ground-truth scrollbar geometry and draw-call spec for an edition.
pub fn scrollbar_parity_spec(edition: NtEdition) -> ScrollbarParitySpec {
    match edition {
        NtEdition::Win2000 => ScrollbarParitySpec {
            edition,
            min_width_px: 16,
            max_width_px: 16,
            min_thumb_px: 16,
            arrow_button_px: 16,
            required_draw_calls: &["DrawFrameControl", "FillRect", "DrawEdge"],
        },
        NtEdition::WinXp | NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => {
            ScrollbarParitySpec {
                edition,
                min_width_px: 17,
                max_width_px: 17,
                min_thumb_px: 17,
                arrow_button_px: 17,
                required_draw_calls: &["OpenThemeData", "DrawThemeBackground"],
            }
        }
        NtEdition::Win11 => ScrollbarParitySpec {
            edition,
            min_width_px: 12,
            max_width_px: 16,
            min_thumb_px: 16,
            arrow_button_px: 12,
            required_draw_calls: &["RoundRect", "DrawThemeBackground"],
        },
    }
}

/// Scrollbar logic, geometry, and draw-call parity validator.
pub struct ScrollbarParityCheck;

impl ScrollbarParityCheck {
    /// Computes exact Windows `SCROLLINFO` thumb length:
    /// `max(min_thumb, track * page / range)`.
    pub fn expected_thumb_px(
        min_thumb_px: u32,
        track_px: u32,
        content_size: u32,
        viewport_size: u32,
    ) -> u32 {
        if content_size == 0 || content_size <= viewport_size {
            return 0;
        }
        let proportional = ((track_px as u64) * (viewport_size as u64) / (content_size as u64)) as u32;
        proportional.max(min_thumb_px).min(track_px)
    }

    pub fn verify(observed: &ObservedScrollbar) -> ScrollbarParityResult {
        let spec = scrollbar_parity_spec(observed.edition);
        let width_ok =
            observed.width_px >= spec.min_width_px && observed.width_px <= spec.max_width_px;
        let should_be_visible = observed.content_size > observed.viewport_size;
        let visibility_ok = observed.visible == should_be_visible;

        let expected_thumb = Self::expected_thumb_px(
            spec.min_thumb_px,
            observed.track_px,
            observed.content_size,
            observed.viewport_size,
        );
        let thumb_size_ok = if !should_be_visible {
            observed.thumb_px == 0
        } else {
            observed.thumb_px.abs_diff(expected_thumb) <= 1
        };

        let mut missing_draw_calls = Vec::new();
        if should_be_visible {
            for &req in spec.required_draw_calls {
                if !observed.draw_calls.iter().any(|c| c == req) {
                    missing_draw_calls.push(req.to_string());
                }
            }
        }
        let draws_ok = missing_draw_calls.is_empty();

        let checks = [width_ok, visibility_ok, thumb_size_ok, draws_ok];
        let ok_count = checks.iter().filter(|&&c| c).count();
        let score_pct = (ok_count as f64 / checks.len() as f64) * 100.0;

        ScrollbarParityResult {
            edition: observed.edition,
            passed: ok_count == checks.len(),
            width_ok,
            visibility_ok,
            thumb_size_ok,
            expected_thumb_px: expected_thumb,
            observed_thumb_px: observed.thumb_px,
            missing_draw_calls,
            score_pct,
        }
    }
}

// ---------------------------------------------------------------------------
// 4. Menu, Submenu, Context Menu, and Flyout Parity
// ---------------------------------------------------------------------------

/// Shell or application menu surface validated by [`validate_menu_and_submenus`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MenuSurfaceKind {
    StartMenuLeftPane,
    StartMenuRightPane,
    StartMenuAllPrograms,
    StartMenuAccessoriesSubmenu,
    StartMenuGamesSubmenu,
    StartMenuAdminToolsSubmenu,
    StartMenuStartupSubmenu,
    StartMenuShutdownSubmenu,
    DesktopContextMenu,
    DesktopViewSubmenu,
    DesktopSortBySubmenu,
    DesktopNewSubmenu,
    TaskbarContextMenu,
    TaskbarToolbarsSubmenu,
    TrayVolumeFlyout,
    TrayNetworkFlyout,
    TrayClockCalendarFlyout,
    TrayHiddenIconsOverflow,
    TaskbarHoverThumbnailPreview,
    AppMenuBar(ExeKind),
    AppMenuDropdown(ExeKind, &'static str),
    AppCascadingSubmenu(ExeKind, &'static str),
    AppContextMenu(ExeKind, &'static str),
}

/// Ground-truth specification for one item or separator inside a menu or flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItemSpec {
    pub label: &'static str,
    pub is_separator: bool,
    pub mnemonic: Option<char>,
    pub accelerator: Option<&'static str>,
    pub submenu_target: Option<&'static str>,
}

/// Ground-truth specification for a menu bar, dropdown, cascading submenu,
/// context menu, or shell flyout on a specific NT edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuSubmenuParitySpec {
    pub id: &'static str,
    pub edition: NtEdition,
    pub surface: MenuSurfaceKind,
    pub expected_items: Vec<MenuItemSpec>,
    pub expected_separator_indices: Vec<usize>,
    pub require_mnemonics: bool,
}

/// Observed menu item captured from a rendered or runtime menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedMenuItem {
    pub label: String,
    pub is_separator: bool,
    pub mnemonic: Option<char>,
    pub accelerator: Option<String>,
    pub submenu_target: Option<String>,
}

/// Observed menu state for one menu surface on an NT edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedMenuState {
    pub id: String,
    pub edition: NtEdition,
    pub items: Vec<ObservedMenuItem>,
}

/// Result of validating one menu, submenu, context menu, or flyout against its
/// ground-truth [`MenuSubmenuParitySpec`].
#[derive(Debug, Clone, PartialEq)]
pub struct MenuParityResult {
    pub id: String,
    pub edition: NtEdition,
    pub passed: bool,
    pub score_pct: f64,
    pub missing_items: Vec<String>,
    pub invented_items: Vec<String>,
    pub mnemonic_mismatches: Vec<String>,
    pub accelerator_mismatches: Vec<String>,
    pub separator_mismatches: Vec<String>,
    pub submenu_target_mismatches: Vec<String>,
}

fn mi(label: &'static str) -> MenuItemSpec {
    MenuItemSpec {
        label,
        is_separator: false,
        mnemonic: None,
        accelerator: None,
        submenu_target: None,
    }
}

fn mi_m(label: &'static str, mnemonic: char) -> MenuItemSpec {
    MenuItemSpec {
        label,
        is_separator: false,
        mnemonic: Some(mnemonic),
        accelerator: None,
        submenu_target: None,
    }
}

fn mi_ma(label: &'static str, mnemonic: char, accelerator: &'static str) -> MenuItemSpec {
    MenuItemSpec {
        label,
        is_separator: false,
        mnemonic: Some(mnemonic),
        accelerator: Some(accelerator),
        submenu_target: None,
    }
}

fn mi_sub(label: &'static str, mnemonic: Option<char>, target: &'static str) -> MenuItemSpec {
    MenuItemSpec {
        label,
        is_separator: false,
        mnemonic,
        accelerator: None,
        submenu_target: Some(target),
    }
}

fn mi_sep() -> MenuItemSpec {
    MenuItemSpec {
        label: "",
        is_separator: true,
        mnemonic: None,
        accelerator: None,
        submenu_target: None,
    }
}

fn build_menu_spec(
    id: &'static str,
    edition: NtEdition,
    surface: MenuSurfaceKind,
    items: Vec<MenuItemSpec>,
    require_mnemonics: bool,
) -> MenuSubmenuParitySpec {
    let expected_separator_indices = items
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| if item.is_separator { Some(idx) } else { None })
        .collect();
    MenuSubmenuParitySpec {
        id,
        edition,
        surface,
        expected_items: items,
        expected_separator_indices,
        require_mnemonics,
    }
}

/// Validates exact item labels, mnemonic/accelerator presence, separator
/// positions, and cascading submenu targets for a menu or flyout.
pub fn validate_menu_and_submenus(
    spec: &MenuSubmenuParitySpec,
    observed: &ObservedMenuState,
) -> MenuParityResult {
    let mut missing_items = Vec::new();
    let mut invented_items = Vec::new();
    let mut mnemonic_mismatches = Vec::new();
    let mut accelerator_mismatches = Vec::new();
    let mut separator_mismatches = Vec::new();
    let mut submenu_target_mismatches = Vec::new();

    let expected_non_sep: Vec<&MenuItemSpec> = spec
        .expected_items
        .iter()
        .filter(|i| !i.is_separator)
        .collect();
    let observed_non_sep: Vec<&ObservedMenuItem> = observed
        .items
        .iter()
        .filter(|i| !i.is_separator)
        .collect();

    for exp in &expected_non_sep {
        match observed_non_sep.iter().find(|obs| obs.label == exp.label) {
            None => missing_items.push(exp.label.to_string()),
            Some(obs) => {
                if spec.require_mnemonics && exp.mnemonic.is_some() && obs.mnemonic != exp.mnemonic
                {
                    mnemonic_mismatches.push(format!(
                        "{}: expected {:?}, got {:?}",
                        exp.label, exp.mnemonic, obs.mnemonic
                    ));
                }
                let obs_accel = obs.accelerator.as_deref();
                if exp.accelerator != obs_accel {
                    accelerator_mismatches.push(format!(
                        "{}: expected {:?}, got {:?}",
                        exp.label, exp.accelerator, obs_accel
                    ));
                }
                let obs_sub = obs.submenu_target.as_deref();
                if exp.submenu_target != obs_sub {
                    submenu_target_mismatches.push(format!(
                        "{}: expected submenu {:?}, got {:?}",
                        exp.label, exp.submenu_target, obs_sub
                    ));
                }
            }
        }
    }

    for obs in &observed_non_sep {
        if !expected_non_sep.iter().any(|exp| exp.label == obs.label) {
            invented_items.push(obs.label.clone());
        }
    }

    let observed_sep_indices: Vec<usize> = observed
        .items
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| if item.is_separator { Some(idx) } else { None })
        .collect();
    if observed_sep_indices != spec.expected_separator_indices {
        separator_mismatches.push(format!(
            "expected separators at {:?}, got {:?}",
            spec.expected_separator_indices, observed_sep_indices
        ));
    }

    let total_checks = expected_non_sep.len().max(1) + 1;
    let total_failures = missing_items.len()
        + invented_items.len()
        + mnemonic_mismatches.len()
        + accelerator_mismatches.len()
        + separator_mismatches.len()
        + submenu_target_mismatches.len();
    let passed = total_failures == 0;
    let ok_checks = total_checks.saturating_sub(total_failures);
    let score_pct = (ok_checks as f64 / total_checks as f64) * 100.0;

    MenuParityResult {
        id: spec.id.to_string(),
        edition: spec.edition,
        passed,
        score_pct,
        missing_items,
        invented_items,
        mnemonic_mismatches,
        accelerator_mismatches,
        separator_mismatches,
        submenu_target_mismatches,
    }
}

/// Synthesizes a conforming [`ObservedMenuState`] from a ground-truth spec.
pub fn synthesize_conforming_menu_state(spec: &MenuSubmenuParitySpec) -> ObservedMenuState {
    ObservedMenuState {
        id: spec.id.to_string(),
        edition: spec.edition,
        items: spec
            .expected_items
            .iter()
            .map(|item| ObservedMenuItem {
                label: item.label.to_string(),
                is_separator: item.is_separator,
                mnemonic: item.mnemonic,
                accelerator: item.accelerator.map(|s| s.to_string()),
                submenu_target: item.submenu_target.map(|s| s.to_string()),
            })
            .collect(),
    }
}

/// Returns all 19 shell menu, submenu, context menu, and flyout ground-truth
/// specs for the given NT edition.
pub fn shell_menu_specs(edition: NtEdition) -> Vec<MenuSubmenuParitySpec> {
    let classic_mnemonic = !matches!(edition, NtEdition::Win11);
    let mut specs = Vec::with_capacity(19);

    // 1. Start Menu Left Pane
    let start_left = match edition {
        NtEdition::Win2000 => vec![
            mi_sub("Programs", Some('P'), "Programs"),
            mi_sub("Documents", Some('D'), "Documents"),
            mi_sub("Settings", Some('S'), "Settings"),
            mi_sub("Search", Some('C'), "Search"),
            mi_m("Help", 'H'),
            mi_m("Run...", 'R'),
            mi_sep(),
            mi_m("Shut Down...", 'U'),
        ],
        NtEdition::WinXp => vec![
            mi("Internet"),
            mi("E-mail"),
            mi_sep(),
            mi("Notepad"),
            mi("Paint"),
            mi("Command Prompt"),
            mi("Windows Media Player"),
            mi_sep(),
            mi_sub("All Programs", Some('P'), "All Programs"),
        ],
        NtEdition::Win7 => vec![
            mi("Internet Explorer"),
            mi("Getting Started"),
            mi("Calculator"),
            mi("Notepad"),
            mi("Paint"),
            mi_sep(),
            mi_sub("All Programs", Some('P'), "All Programs"),
        ],
        NtEdition::Win81 => vec![
            mi("Desktop"),
            mi("Internet Explorer"),
            mi("File Explorer"),
            mi("PC settings"),
            mi_sub("All apps", None, "All Programs"),
        ],
        NtEdition::Win10 => vec![
            mi("File Explorer"),
            mi("Settings"),
            mi_sub("Power", None, "Shutdown"),
            mi_sep(),
            mi("Calculator"),
            mi("Notepad"),
            mi("Paint"),
            mi_sub("Windows Accessories", None, "Accessories"),
        ],
        NtEdition::Win11 => vec![
            mi("Edge"),
            mi("File Explorer"),
            mi("Settings"),
            mi("Notepad"),
            mi("Paint"),
            mi("Calculator"),
            mi("Terminal"),
            mi_sub("All apps", None, "All Programs"),
        ],
    };
    specs.push(build_menu_spec(
        "start_menu_left_pane",
        edition,
        MenuSurfaceKind::StartMenuLeftPane,
        start_left,
        matches!(edition, NtEdition::Win2000),
    ));

    // 2. Start Menu Right Pane
    let start_right = match edition {
        NtEdition::Win2000 => vec![
            mi("Windows 2000 Professional"),
            mi("My Documents"),
            mi("My Computer"),
            mi("Control Panel"),
        ],
        NtEdition::WinXp => vec![
            mi("My Documents"),
            mi("My Recent Documents"),
            mi("My Pictures"),
            mi("My Music"),
            mi("My Computer"),
            mi_sep(),
            mi("Control Panel"),
            mi("Set Program Access and Defaults"),
            mi("Printers and Faxes"),
            mi_sep(),
            mi("Help and Support"),
            mi("Search"),
            mi("Run..."),
        ],
        NtEdition::Win7 => vec![
            mi("Documents"),
            mi("Pictures"),
            mi("Music"),
            mi("Games"),
            mi_sep(),
            mi("Computer"),
            mi_sep(),
            mi("Control Panel"),
            mi("Devices and Printers"),
            mi("Default Programs"),
            mi("Help and Support"),
        ],
        NtEdition::Win81 => vec![
            mi("Mail"),
            mi("Calendar"),
            mi("Photos"),
            mi("Weather"),
            mi("Store"),
        ],
        NtEdition::Win10 => vec![
            mi("Microsoft Edge"),
            mi("Mail"),
            mi("Photos"),
            mi("Microsoft Store"),
            mi("Weather"),
        ],
        NtEdition::Win11 => vec![
            mi("Recommended"),
            mi("User Profile"),
            mi_sub("Power", None, "Shutdown"),
        ],
    };
    specs.push(build_menu_spec(
        "start_menu_right_pane",
        edition,
        MenuSurfaceKind::StartMenuRightPane,
        start_right,
        false,
    ));

    // 3. Start Menu All Programs / Programs
    let all_programs = vec![
        mi_sub("Accessories", None, "Accessories"),
        mi_sub("Games", None, "Games"),
        mi_sub("Administrative Tools", None, "Administrative Tools"),
        mi_sub("Startup", None, "Startup"),
        mi_sep(),
        mi("Internet Explorer"),
        mi("Windows PowerShell"),
    ];
    specs.push(build_menu_spec(
        "start_menu_all_programs",
        edition,
        MenuSurfaceKind::StartMenuAllPrograms,
        all_programs,
        false,
    ));

    // 4. Accessories submenu
    specs.push(build_menu_spec(
        "start_menu_accessories_submenu",
        edition,
        MenuSurfaceKind::StartMenuAccessoriesSubmenu,
        vec![
            mi_sub("System Tools", None, "System Tools"),
            mi("Calculator"),
            mi("Character Map"),
            mi("Command Prompt"),
            mi("Notepad"),
            mi("Paint"),
            mi("WordPad"),
        ],
        false,
    ));

    // 5. Games submenu
    specs.push(build_menu_spec(
        "start_menu_games_submenu",
        edition,
        MenuSurfaceKind::StartMenuGamesSubmenu,
        vec![
            mi("FreeCell"),
            mi("Hearts"),
            mi("Minesweeper"),
            mi("Solitaire"),
            mi("Spider Solitaire"),
        ],
        false,
    ));

    // 6. Administrative Tools submenu
    specs.push(build_menu_spec(
        "start_menu_admin_tools_submenu",
        edition,
        MenuSurfaceKind::StartMenuAdminToolsSubmenu,
        vec![
            mi("Computer Management"),
            mi("Event Viewer"),
            mi("Performance Monitor"),
            mi("Services"),
            mi("System Information"),
        ],
        false,
    ));

    // 7. Startup submenu
    specs.push(build_menu_spec(
        "start_menu_startup_submenu",
        edition,
        MenuSurfaceKind::StartMenuStartupSubmenu,
        vec![mi("(Empty)")],
        false,
    ));

    // 8. Shutdown / Log Off submenu
    let shutdown_items = match edition {
        NtEdition::Win2000 | NtEdition::WinXp => vec![
            mi_m("Log Off...", 'L'),
            mi_m("Stand By", 'S'),
            mi_m("Turn Off", 'U'),
            mi_m("Restart", 'R'),
        ],
        NtEdition::Win7 => vec![
            mi_m("Switch user", 'W'),
            mi_m("Log off", 'L'),
            mi_m("Lock", 'K'),
            mi_m("Restart", 'R'),
            mi_m("Sleep", 'S'),
            mi_m("Shut down", 'U'),
        ],
        NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11 => vec![
            mi("Sleep"),
            mi("Shut down"),
            mi("Restart"),
        ],
    };
    specs.push(build_menu_spec(
        "start_menu_shutdown_submenu",
        edition,
        MenuSurfaceKind::StartMenuShutdownSubmenu,
        shutdown_items,
        matches!(edition, NtEdition::Win2000 | NtEdition::WinXp | NtEdition::Win7),
    ));

    // 9. Desktop right-click context menu
    let desktop_ctx = match edition {
        NtEdition::Win2000 | NtEdition::WinXp => vec![
            mi_sub("Arrange Icons By", Some('I'), "Sort by"),
            mi_m("Refresh", 'E'),
            mi_sep(),
            mi_m("Paste", 'P'),
            mi_m("Paste Shortcut", 'S'),
            mi_sep(),
            mi_sub("New", Some('W'), "New"),
            mi_sep(),
            mi_m("Properties", 'R'),
        ],
        NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => vec![
            mi_sub("View", Some('V'), "View"),
            mi_sub("Sort by", Some('O'), "Sort by"),
            mi_m("Refresh", 'E'),
            mi_sep(),
            mi_m("Paste", 'P'),
            mi_m("Paste shortcut", 'S'),
            mi_sep(),
            mi_sub("New", Some('W'), "New"),
            mi_sep(),
            mi(if matches!(edition, NtEdition::Win10) {
                "Display settings"
            } else {
                "Screen resolution"
            }),
            mi_m("Personalize", 'R'),
        ],
        NtEdition::Win11 => vec![
            mi_sub("View", None, "View"),
            mi_sub("Sort by", None, "Sort by"),
            mi("Refresh"),
            mi_sep(),
            mi_sub("New", None, "New"),
            mi_sep(),
            mi("Display settings"),
            mi("Personalize"),
            mi_sep(),
            mi("Open in Terminal"),
            mi("Show more options"),
        ],
    };
    specs.push(build_menu_spec(
        "desktop_context_menu",
        edition,
        MenuSurfaceKind::DesktopContextMenu,
        desktop_ctx,
        classic_mnemonic,
    ));

    // 10. Desktop View submenu
    specs.push(build_menu_spec(
        "desktop_view_submenu",
        edition,
        MenuSurfaceKind::DesktopViewSubmenu,
        vec![
            mi_m("Large icons", 'R'),
            mi_m("Medium icons", 'M'),
            mi_m("Small icons", 'N'),
            mi_sep(),
            mi_m("Auto arrange icons", 'A'),
            mi_m("Align icons to grid", 'I'),
            mi_sep(),
            mi_m("Show desktop icons", 'D'),
        ],
        classic_mnemonic,
    ));

    // 11. Desktop Sort by submenu
    specs.push(build_menu_spec(
        "desktop_sort_by_submenu",
        edition,
        MenuSurfaceKind::DesktopSortBySubmenu,
        vec![
            mi_m("Name", 'N'),
            mi_m("Size", 'S'),
            mi_m("Item type", 'I'),
            mi_m("Date modified", 'D'),
        ],
        classic_mnemonic,
    ));

    // 12. Desktop New submenu
    specs.push(build_menu_spec(
        "desktop_new_submenu",
        edition,
        MenuSurfaceKind::DesktopNewSubmenu,
        vec![
            mi_m("Folder", 'F'),
            mi_m("Shortcut", 'S'),
            mi_sep(),
            mi("Bitmap image"),
            mi("Rich Text Document"),
            mi("Text Document"),
            mi("Compressed (zipped) Folder"),
        ],
        classic_mnemonic,
    ));

    // 13. Taskbar right-click context menu
    let taskbar_ctx = match edition {
        NtEdition::Win2000 | NtEdition::WinXp => vec![
            mi_sub("Toolbars", Some('T'), "Toolbars"),
            mi_sep(),
            mi_m("Cascade Windows", 'S'),
            mi_m("Tile Windows Horizontally", 'H'),
            mi_m("Tile Windows Vertically", 'E'),
            mi_m("Show the Desktop", 'D'),
            mi_sep(),
            mi_m("Task Manager", 'K'),
            mi_sep(),
            mi_m("Lock the Taskbar", 'L'),
            mi_m("Properties", 'R'),
        ],
        NtEdition::Win7 | NtEdition::Win81 | NtEdition::Win10 => vec![
            mi_sub("Toolbars", Some('T'), "Toolbars"),
            mi_sep(),
            mi_m("Cascade windows", 'S'),
            mi_m("Show windows stacked", 'E'),
            mi_m("Show windows side by side", 'I'),
            mi_m("Show the desktop", 'D'),
            mi_sep(),
            mi_m("Task Manager", 'K'),
            mi_sep(),
            mi_m("Lock the taskbar", 'L'),
            mi(if matches!(edition, NtEdition::Win10) {
                "Taskbar settings"
            } else {
                "Properties"
            }),
        ],
        NtEdition::Win11 => vec![
            mi("Task Manager"),
            mi("Taskbar settings"),
        ],
    };
    specs.push(build_menu_spec(
        "taskbar_context_menu",
        edition,
        MenuSurfaceKind::TaskbarContextMenu,
        taskbar_ctx,
        classic_mnemonic,
    ));

    // 14. Taskbar Toolbars submenu
    specs.push(build_menu_spec(
        "taskbar_toolbars_submenu",
        edition,
        MenuSurfaceKind::TaskbarToolbarsSubmenu,
        vec![
            mi_m("Address", 'A'),
            mi_m("Links", 'L'),
            mi_m("Desktop", 'D'),
            mi_sep(),
            mi_m("New toolbar...", 'N'),
        ],
        classic_mnemonic,
    ));

    // 15. Tray Volume flyout
    specs.push(build_menu_spec(
        "tray_volume_flyout",
        edition,
        MenuSurfaceKind::TrayVolumeFlyout,
        vec![
            mi("Speakers"),
            mi("Volume Slider"),
            mi("Mute"),
            mi(if matches!(edition, NtEdition::Win10 | NtEdition::Win11) {
                "Sound settings"
            } else {
                "Mixer"
            }),
        ],
        false,
    ));

    // 16. Tray Network flyout
    specs.push(build_menu_spec(
        "tray_network_flyout",
        edition,
        MenuSurfaceKind::TrayNetworkFlyout,
        vec![
            mi("Network Status"),
            mi("Available Networks"),
            mi(if matches!(edition, NtEdition::Win10 | NtEdition::Win11) {
                "Network & Internet settings"
            } else {
                "Open Network and Sharing Center"
            }),
        ],
        false,
    ));

    // 17. Tray Clock/Calendar flyout
    specs.push(build_menu_spec(
        "tray_clock_calendar_flyout",
        edition,
        MenuSurfaceKind::TrayClockCalendarFlyout,
        vec![
            mi("Current Time"),
            mi("Month Calendar"),
            mi(if matches!(edition, NtEdition::Win10 | NtEdition::Win11) {
                "Date and time settings"
            } else {
                "Change date and time settings..."
            }),
        ],
        false,
    ));

    // 18. Tray Hidden Icons Overflow
    specs.push(build_menu_spec(
        "tray_hidden_icons_overflow",
        edition,
        MenuSurfaceKind::TrayHiddenIconsOverflow,
        vec![
            mi("Overflow Icon Grid"),
            mi(if matches!(edition, NtEdition::Win10 | NtEdition::Win11) {
                "Taskbar settings"
            } else {
                "Customize..."
            }),
        ],
        false,
    ));

    // 19. Taskbar Hover Thumbnail Preview
    specs.push(build_menu_spec(
        "taskbar_hover_thumbnail_preview",
        edition,
        MenuSurfaceKind::TaskbarHoverThumbnailPreview,
        vec![
            mi("Window Title"),
            mi("Live Thumbnail"),
            mi("Close Window"),
        ],
        false,
    ));

    specs
}

/// Returns all menu bar, dropdown, cascading submenu, and app context menu
/// specs for one native Windows EXE on a specific NT edition.
pub fn app_menu_specs(exe: ExeKind, edition: NtEdition) -> Vec<MenuSubmenuParitySpec> {
    let classic_mnemonic = !matches!(edition, NtEdition::Win11);
    let mut specs = Vec::new();

    match exe {
        ExeKind::Explorer => {
            let bar = match edition {
                NtEdition::Win2000 | NtEdition::WinXp => vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                    mi_m("Favorites", 'A'),
                    mi_m("Tools", 'T'),
                    mi_m("Help", 'H'),
                ],
                NtEdition::Win7 => vec![
                    mi("Organize"),
                    mi("System properties"),
                    mi("Uninstall or change a program"),
                ],
                NtEdition::Win81 | NtEdition::Win10 | NtEdition::Win11 => vec![
                    mi("File"),
                    mi("Home"),
                    mi("Share"),
                    mi("View"),
                ],
            };
            specs.push(build_menu_spec(
                "explorer_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                bar,
                matches!(edition, NtEdition::Win2000 | NtEdition::WinXp),
            ));
            specs.push(build_menu_spec(
                "explorer_menu_file",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "File"),
                vec![
                    mi_sub("New", Some('W'), "New"),
                    mi_sep(),
                    mi_m("Create Shortcut", 'S'),
                    mi_ma("Delete", 'D', "Del"),
                    mi_ma("Rename", 'M', "F2"),
                    mi_ma("Properties", 'R', "Alt+Enter"),
                    mi_sep(),
                    mi_m("Close", 'C'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "explorer_menu_edit",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Edit"),
                vec![
                    mi_ma("Undo", 'U', "Ctrl+Z"),
                    mi_sep(),
                    mi_ma("Cut", 'T', "Ctrl+X"),
                    mi_ma("Copy", 'C', "Ctrl+C"),
                    mi_ma("Paste", 'P', "Ctrl+V"),
                    mi_sep(),
                    mi_ma("Select All", 'A', "Ctrl+A"),
                    mi_m("Invert Selection", 'I'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "explorer_menu_view",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "View"),
                vec![
                    mi_sub("Toolbars", Some('T'), "Toolbars"),
                    mi_m("Status Bar", 'B'),
                    mi_sep(),
                    mi_m("Thumbnails", 'H'),
                    mi_m("Tiles", 'S'),
                    mi_m("Icons", 'N'),
                    mi_m("List", 'L'),
                    mi_m("Details", 'D'),
                    mi_sep(),
                    mi_ma("Refresh", 'R', "F5"),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "explorer_submenu_toolbars",
                edition,
                MenuSurfaceKind::AppCascadingSubmenu(exe, "View > Toolbars"),
                vec![
                    mi_m("Standard Buttons", 'S'),
                    mi_m("Address Bar", 'A'),
                    mi_m("Links", 'L'),
                    mi_sep(),
                    mi_m("Lock the Toolbars", 'B'),
                    mi_m("Customize...", 'C'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "explorer_context_file",
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "File Item"),
                vec![
                    mi_m("Open", 'O'),
                    mi_sep(),
                    mi_ma("Cut", 'T', "Ctrl+X"),
                    mi_ma("Copy", 'C', "Ctrl+C"),
                    mi_sep(),
                    mi_m("Create shortcut", 'S'),
                    mi_ma("Delete", 'D', "Del"),
                    mi_ma("Rename", 'M', "F2"),
                    mi_sep(),
                    mi_ma("Properties", 'R', "Alt+Enter"),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "explorer_context_background",
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "Folder Background"),
                vec![
                    mi_sub("View", Some('V'), "View"),
                    mi_sub("Sort by", Some('O'), "Sort by"),
                    mi_m("Refresh", 'E'),
                    mi_sep(),
                    mi_m("Paste", 'P'),
                    mi_sep(),
                    mi_sub("New", Some('W'), "New"),
                    mi_sep(),
                    mi_m("Properties", 'R'),
                ],
                classic_mnemonic,
            ));
        }
        ExeKind::TaskManager => {
            let bar = match edition {
                NtEdition::Win2000 | NtEdition::WinXp | NtEdition::Win7 => vec![
                    mi_m("File", 'F'),
                    mi_m("Options", 'O'),
                    mi_m("View", 'V'),
                    mi_m("Help", 'H'),
                ],
                NtEdition::Win81 | NtEdition::Win10 => vec![
                    mi_m("File", 'F'),
                    mi_m("Options", 'O'),
                    mi_m("View", 'V'),
                ],
                NtEdition::Win11 => vec![
                    mi("Run new task"),
                    mi("End task"),
                    mi("Efficiency mode"),
                ],
            };
            specs.push(build_menu_spec(
                "taskmgr_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                bar,
                !matches!(edition, NtEdition::Win11),
            ));
            specs.push(build_menu_spec(
                "taskmgr_menu_file",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "File"),
                vec![
                    mi_m("Run new task", 'N'),
                    mi_sep(),
                    mi_m("Exit", 'X'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "taskmgr_menu_options",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Options"),
                vec![
                    mi_m("Always on top", 'A'),
                    mi_m("Minimize on use", 'M'),
                    mi_m("Hide when minimized", 'H'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "taskmgr_menu_view",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "View"),
                vec![
                    mi_ma("Refresh now", 'R', "F5"),
                    mi_sub("Update speed", Some('U'), "Update speed"),
                    mi_sep(),
                    mi_m("Group by type", 'G'),
                    mi_m("Expand all", 'E'),
                    mi_m("Collapse all", 'C'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "taskmgr_submenu_update_speed",
                edition,
                MenuSurfaceKind::AppCascadingSubmenu(exe, "View > Update speed"),
                vec![
                    mi_m("High", 'H'),
                    mi_m("Normal", 'N'),
                    mi_m("Low", 'L'),
                    mi_m("Paused", 'P'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "taskmgr_context_process_row",
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "Process Row"),
                vec![
                    mi_m("End task", 'E'),
                    mi_m("End process tree", 'T'),
                    mi_sep(),
                    mi_sub("Set priority", Some('P'), "Set priority"),
                    mi_m("Set affinity...", 'A'),
                    mi_sep(),
                    mi_m("Open file location", 'O'),
                    mi_m("Properties", 'R'),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "taskmgr_context_empty_space",
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "Empty Space"),
                vec![
                    mi_ma("Refresh now", 'R', "F5"),
                    mi_sub("Update speed", Some('U'), "Update speed"),
                ],
                classic_mnemonic,
            ));
        }
        ExeKind::CmdPrompt | ExeKind::PowerShell => {
            let id_prefix = if matches!(exe, ExeKind::CmdPrompt) {
                "cmd"
            } else {
                "powershell"
            };
            specs.push(build_menu_spec(
                if id_prefix == "cmd" {
                    "cmd_system_menu"
                } else {
                    "powershell_system_menu"
                },
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("Restore", 'R'),
                    mi_m("Move", 'M'),
                    mi_m("Size", 'S'),
                    mi_m("Minimize", 'N'),
                    mi_m("Maximize", 'X'),
                    mi_sep(),
                    mi_sub("Edit", Some('E'), "Edit"),
                    mi_m("Defaults", 'D'),
                    mi_m("Properties", 'P'),
                    mi_sep(),
                    mi_ma("Close", 'C', "Alt+F4"),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                if id_prefix == "cmd" {
                    "cmd_submenu_edit"
                } else {
                    "powershell_submenu_edit"
                },
                edition,
                MenuSurfaceKind::AppCascadingSubmenu(exe, "System > Edit"),
                vec![
                    mi_m("Mark", 'K'),
                    mi_ma("Copy", 'Y', "Enter"),
                    mi_m("Paste", 'P'),
                    mi_m("Select All", 'A'),
                    mi_m("Scroll", 'L'),
                    mi_m("Find...", 'F'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                if id_prefix == "cmd" {
                    "cmd_context_quickedit"
                } else {
                    "powershell_context_quickedit"
                },
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "QuickEdit"),
                vec![
                    mi_m("Copy", 'Y'),
                    mi_m("Paste", 'P'),
                    mi_m("Find...", 'F'),
                    mi_m("Select All", 'A'),
                    mi_sep(),
                    mi_m("Properties", 'R'),
                ],
                true,
            ));
        }
        ExeKind::Notepad => {
            let bar = match edition {
                NtEdition::Win11 => vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                ],
                _ => vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("Format", 'O'),
                    mi_m("View", 'V'),
                    mi_m("Help", 'H'),
                ],
            };
            specs.push(build_menu_spec(
                "notepad_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                bar,
                true,
            ));
            specs.push(build_menu_spec(
                "notepad_menu_file",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "File"),
                vec![
                    mi_ma("New", 'N', "Ctrl+N"),
                    mi_ma("Open...", 'O', "Ctrl+O"),
                    mi_ma("Save", 'S', "Ctrl+S"),
                    mi_m("Save As...", 'A'),
                    mi_sep(),
                    mi_m("Page Setup...", 'U'),
                    mi_ma("Print...", 'P', "Ctrl+P"),
                    mi_sep(),
                    mi_m("Exit", 'X'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "notepad_menu_edit",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Edit"),
                vec![
                    mi_ma("Undo", 'U', "Ctrl+Z"),
                    mi_sep(),
                    mi_ma("Cut", 'T', "Ctrl+X"),
                    mi_ma("Copy", 'C', "Ctrl+C"),
                    mi_ma("Paste", 'P', "Ctrl+V"),
                    mi_ma("Delete", 'L', "Del"),
                    mi_sep(),
                    mi_ma("Find...", 'F', "Ctrl+F"),
                    mi_ma("Find Next", 'N', "F3"),
                    mi_ma("Replace...", 'R', "Ctrl+H"),
                    mi_ma("Go To...", 'G', "Ctrl+G"),
                    mi_sep(),
                    mi_ma("Select All", 'A', "Ctrl+A"),
                    mi_ma("Time/Date", 'D', "F5"),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "notepad_menu_format",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Format"),
                vec![mi_m("Word Wrap", 'W'), mi_m("Font...", 'F')],
                true,
            ));
            specs.push(build_menu_spec(
                "notepad_menu_view",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "View"),
                vec![
                    mi_sub("Zoom", Some('Z'), "Zoom"),
                    mi_m("Status Bar", 'S'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "notepad_menu_help",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Help"),
                vec![mi_m("View Help", 'H'), mi_sep(), mi_m("About Notepad", 'A')],
                true,
            ));
            specs.push(build_menu_spec(
                "notepad_context_editor",
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "Editor"),
                vec![
                    mi_m("Undo", 'U'),
                    mi_sep(),
                    mi_m("Cut", 'T'),
                    mi_m("Copy", 'C'),
                    mi_m("Paste", 'P'),
                    mi_m("Delete", 'D'),
                    mi_sep(),
                    mi_m("Select All", 'A'),
                ],
                classic_mnemonic,
            ));
        }
        ExeKind::WordPad => {
            let bar = match edition {
                NtEdition::Win2000 | NtEdition::WinXp => vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                    mi_m("Insert", 'I'),
                    mi_m("Format", 'O'),
                    mi_m("Help", 'H'),
                ],
                _ => vec![mi("File"), mi("Home"), mi("View")],
            };
            specs.push(build_menu_spec(
                "wordpad_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                bar,
                matches!(edition, NtEdition::Win2000 | NtEdition::WinXp),
            ));
            specs.push(build_menu_spec(
                "wordpad_menu_file",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "File"),
                vec![
                    mi_ma("New", 'N', "Ctrl+N"),
                    mi_ma("Open...", 'O', "Ctrl+O"),
                    mi_ma("Save", 'S', "Ctrl+S"),
                    mi_m("Save As...", 'A'),
                    mi_sep(),
                    mi_ma("Print...", 'P', "Ctrl+P"),
                    mi_sep(),
                    mi_m("Exit", 'X'),
                ],
                classic_mnemonic,
            ));
        }
        ExeKind::Calculator => {
            let bar = match edition {
                NtEdition::Win10 | NtEdition::Win11 => vec![
                    mi("Standard"),
                    mi("Scientific"),
                    mi("Programmer"),
                ],
                _ => vec![mi_m("Edit", 'E'), mi_m("View", 'V'), mi_m("Help", 'H')],
            };
            specs.push(build_menu_spec(
                "calc_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                bar,
                !matches!(edition, NtEdition::Win10 | NtEdition::Win11),
            ));
            specs.push(build_menu_spec(
                "calc_menu_view",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "View"),
                vec![
                    mi_m("Standard", 'T'),
                    mi_m("Scientific", 'S'),
                    mi_sep(),
                    mi_m("Digit grouping", 'I'),
                ],
                classic_mnemonic,
            ));
        }
        ExeKind::Paint => {
            let bar = match edition {
                NtEdition::Win2000 | NtEdition::WinXp => vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                    mi_m("Image", 'I'),
                    mi_m("Colors", 'C'),
                    mi_m("Help", 'H'),
                ],
                _ => vec![mi("File"), mi("Home"), mi("View")],
            };
            specs.push(build_menu_spec(
                "paint_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                bar,
                matches!(edition, NtEdition::Win2000 | NtEdition::WinXp),
            ));
            specs.push(build_menu_spec(
                "paint_menu_image",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Image"),
                vec![
                    mi_ma("Flip/Rotate...", 'F', "Ctrl+R"),
                    mi_ma("Stretch/Skew...", 'S', "Ctrl+W"),
                    mi_ma("Invert Colors", 'I', "Ctrl+I"),
                    mi_ma("Attributes...", 'A', "Ctrl+E"),
                    mi_ma("Clear Image", 'C', "Ctrl+Shift+N"),
                ],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "paint_menu_colors",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Colors"),
                vec![mi_m("Edit Colors...", 'E')],
                classic_mnemonic,
            ));
            specs.push(build_menu_spec(
                "paint_submenu_zoom",
                edition,
                MenuSurfaceKind::AppCascadingSubmenu(exe, "View > Zoom"),
                vec![
                    mi_ma("Normal Size", 'N', "Ctrl+PgUp"),
                    mi_ma("Large Size", 'L', "Ctrl+PgDn"),
                    mi_m("Custom...", 'U'),
                    mi_sep(),
                    mi_ma("Show Grid", 'G', "Ctrl+G"),
                    mi_m("Show Thumbnail", 'H'),
                ],
                classic_mnemonic,
            ));
        }
        ExeKind::ControlPanel => {
            specs.push(build_menu_spec(
                "control_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                match edition {
                    NtEdition::Win2000 | NtEdition::WinXp => vec![
                        mi_m("File", 'F'),
                        mi_m("Edit", 'E'),
                        mi_m("View", 'V'),
                        mi_m("Favorites", 'A'),
                        mi_m("Tools", 'T'),
                        mi_m("Help", 'H'),
                    ],
                    _ => vec![mi_sub("View by", None, "View by")],
                },
                matches!(edition, NtEdition::Win2000 | NtEdition::WinXp),
            ));
            specs.push(build_menu_spec(
                "control_menu_view_by",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "View by"),
                vec![mi("Category"), mi("Large icons"), mi("Small icons")],
                false,
            ));
        }
        ExeKind::InternetExplorer => {
            specs.push(build_menu_spec(
                "iexplore_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                    mi_m("Favorites", 'A'),
                    mi_m("Tools", 'T'),
                    mi_m("Help", 'H'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "iexplore_menu_favorites",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Favorites"),
                vec![
                    mi_m("Add to Favorites...", 'A'),
                    mi_m("Organize Favorites...", 'O'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "iexplore_menu_tools",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Tools"),
                vec![
                    mi_m("Delete Browsing History...", 'D'),
                    mi_sep(),
                    mi_m("Internet Options", 'O'),
                ],
                true,
            ));
        }
        ExeKind::RegEdit => {
            specs.push(build_menu_spec(
                "regedit_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                    mi_m("Favorites", 'A'),
                    mi_m("Help", 'H'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "regedit_menu_file",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "File"),
                vec![
                    mi_m("Import...", 'I'),
                    mi_m("Export...", 'E'),
                    mi_sep(),
                    mi_ma("Print...", 'P', "Ctrl+P"),
                    mi_sep(),
                    mi_m("Exit", 'X'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "regedit_submenu_new",
                edition,
                MenuSurfaceKind::AppCascadingSubmenu(exe, "Edit > New"),
                vec![
                    mi_m("Key", 'K'),
                    mi_sep(),
                    mi_m("String Value", 'S'),
                    mi_m("Binary Value", 'B'),
                    mi_m("DWORD (32-bit) Value", 'D'),
                    mi_m("QWORD (64-bit) Value", 'Q'),
                    mi_m("Multi-String Value", 'M'),
                    mi_m("Expandable String Value", 'E'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "regedit_context_key",
                edition,
                MenuSurfaceKind::AppContextMenu(exe, "Registry Key"),
                vec![
                    mi_sub("New", Some('N'), "New"),
                    mi_m("Find...", 'F'),
                    mi_sep(),
                    mi_ma("Delete", 'D', "Del"),
                    mi_m("Rename", 'R'),
                    mi_sep(),
                    mi_m("Export", 'E'),
                    mi_m("Copy Key Name", 'C'),
                ],
                true,
            ));
        }
        ExeKind::HelpAndSupport => {
            specs.push(build_menu_spec(
                "help_toolbar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi("Back"),
                    mi("Forward"),
                    mi("Home"),
                    mi("Print"),
                    mi("Options"),
                ],
                false,
            ));
        }
        ExeKind::EventVwr => {
            specs.push(build_menu_spec(
                "eventvwr_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("Action", 'A'),
                    mi_m("View", 'V'),
                    mi_m("Help", 'H'),
                ],
                true,
            ));
            specs.push(build_menu_spec(
                "eventvwr_menu_action",
                edition,
                MenuSurfaceKind::AppMenuDropdown(exe, "Action"),
                vec![
                    mi_m("Open Saved Log...", 'O'),
                    mi_m("Clear Log...", 'C'),
                    mi_m("Filter Current Log...", 'F'),
                    mi_sep(),
                    mi_ma("Refresh", 'R', "F5"),
                    mi_m("Properties", 'P'),
                ],
                true,
            ));
        }
        ExeKind::PerfMon => {
            specs.push(build_menu_spec(
                "perfmon_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("Action", 'A'),
                    mi_m("View", 'V'),
                    mi_m("Help", 'H'),
                ],
                true,
            ));
        }
        ExeKind::MsInfo32 => {
            specs.push(build_menu_spec(
                "msinfo32_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("Edit", 'E'),
                    mi_m("View", 'V'),
                    mi_m("Help", 'H'),
                ],
                true,
            ));
        }
        ExeKind::ProgramManager => {
            specs.push(build_menu_spec(
                "progman_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("Options", 'O'),
                    mi_m("Window", 'W'),
                    mi_m("Help", 'H'),
                ],
                true,
            ));
        }
        ExeKind::MsDosExecutive => {
            specs.push(build_menu_spec(
                "msdos_exec_menubar",
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("File", 'F'),
                    mi_m("View", 'V'),
                    mi_m("Special", 'S'),
                ],
                true,
            ));
        }
        ExeKind::CharMap
        | ExeKind::DxDiag
        | ExeKind::WinVer
        | ExeKind::RunDialog
        | ExeKind::DisplaySettings
        | ExeKind::FolderOptions
        | ExeKind::TaskbarProperties
        | ExeKind::FileProperties
        | ExeKind::TurnOffComputer => {
            let sys_id = match exe {
                ExeKind::CharMap => "charmap_system_menu",
                ExeKind::DxDiag => "dxdiag_system_menu",
                ExeKind::WinVer => "winver_system_menu",
                ExeKind::RunDialog => "run_dialog_system_menu",
                ExeKind::DisplaySettings => "display_settings_system_menu",
                ExeKind::FolderOptions => "folder_options_system_menu",
                ExeKind::TaskbarProperties => "taskbar_properties_system_menu",
                ExeKind::FileProperties => "file_properties_system_menu",
                ExeKind::TurnOffComputer => "turn_off_computer_system_menu",
                _ => "dialog_system_menu",
            };
            specs.push(build_menu_spec(
                sys_id,
                edition,
                MenuSurfaceKind::AppMenuBar(exe),
                vec![
                    mi_m("Move", 'M'),
                    mi_sep(),
                    mi_ma("Close", 'C', "Alt+F4"),
                ],
                true,
            ));
        }
    }

    specs
}

/// Returns all shell and application menu/submenu/context-menu/flyout specs for
/// a single NT edition.
pub fn all_menu_specs_for_edition(edition: NtEdition) -> Vec<MenuSubmenuParitySpec> {
    let mut specs = shell_menu_specs(edition);
    for &exe in &ExeKind::ALL {
        specs.extend(app_menu_specs(exe, edition));
    }
    specs
}

/// Returns all menu/submenu/context-menu/flyout specs across all 6 NT editions.
pub fn all_menu_specs() -> Vec<MenuSubmenuParitySpec> {
    let mut specs = Vec::new();
    for &edition in &NtEdition::ALL {
        specs.extend(all_menu_specs_for_edition(edition));
    }
    specs
}

fn exe_kind_ordinal(exe: ExeKind) -> usize {
    ExeKind::ALL
        .iter()
        .position(|&candidate| candidate == exe)
        .unwrap_or(0)
}

/// Builds a conforming `ExeWindowCapture` from the ground-truth spec using
/// strictly monotonic, disjoint, 2-byte-aligned Win32 USER handles above
/// `REPLAY_BOOT_NEXT_HWND` for lockstep self-checks and differential baselines.
pub fn synthesize_conforming_exe_capture(
    exe: ExeKind,
    edition: NtEdition,
) -> ExeWindowCapture {
    let spec = exe_edition_spec(exe, edition);
    let root_hwnd_val =
        REPLAY_APP_HWND_BASE + (exe_kind_ordinal(exe) as u64) * REPLAY_APP_HWND_STRIDE;
    let mut next_child_hwnd = root_hwnd_val + REPLAY_HWND_STEP;
    let children = spec
        .required_child_classes
        .iter()
        .map(|cls| {
            let hwnd = next_child_hwnd;
            next_child_hwnd += REPLAY_HWND_STEP;
            CapturedHwnd {
                hwnd,
                class_name: (*cls).to_string(),
                title: String::new(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: [0, 0, 640, 480],
                children: Vec::new(),
            }
        })
        .collect();
    let draw_calls = spec
        .required_draw_apis
        .iter()
        .map(|api| CapturedDrawCall {
            layer: "Win32".to_string(),
            api: (*api).to_string(),
            font_face: Some(spec.expected_font_face.to_string()),
            rect: Some([0, 0, 640, 480]),
        })
        .collect();
    ExeWindowCapture {
        exe,
        root_hwnd: CapturedHwnd {
            hwnd: root_hwnd_val,
            class_name: spec.top_level_class.to_string(),
            title: exe.exe_name().to_string(),
            style: spec.required_style_mask,
            ex_style: spec.required_ex_style_mask,
            rect: [100, 80, 900, 640],
            children,
        },
        draw_calls,
    }
}

/// Builds a conforming shell HWND tree for an edition with strictly monotonic
/// Win32 USER handles matching the boot creation order in `replays/index.json`
/// (`Shell_TrayWnd` -> Start -> task bands -> `TrayNotifyWnd` -> `TrayClockWClass`
/// -> `Progman` -> `SHELLDLL_DefView` -> `SysListView32`).
pub fn synthesize_conforming_shell_hwnds(edition: NtEdition) -> Vec<CapturedHwnd> {
    let spec = shell_hwnd_spec(edition);
    let mut alloc_hwnd = REPLAY_TRAY_HWND;
    let mut next_hwnd = || {
        let h = alloc_hwnd;
        alloc_hwnd += REPLAY_HWND_STEP;
        h
    };

    let tray_hwnd = next_hwnd();
    let start_hwnd = next_hwnd();

    let mut tray_children = Vec::with_capacity(2 + spec.task_band_classes.len());
    tray_children.push(CapturedHwnd {
        hwnd: start_hwnd,
        class_name: spec.start_button_class.to_string(),
        title: "Start".to_string(),
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        rect: [0, 720, 48, 768],
        children: Vec::new(),
    });
    for &band in spec.task_band_classes {
        tray_children.push(CapturedHwnd {
            hwnd: next_hwnd(),
            class_name: band.to_string(),
            title: String::new(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: [60, 720, 880, 768],
            children: Vec::new(),
        });
    }
    let notify_hwnd = next_hwnd();
    let clock_hwnd = next_hwnd();
    tray_children.push(CapturedHwnd {
        hwnd: notify_hwnd,
        class_name: spec.tray_notify_class.to_string(),
        title: String::new(),
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        rect: [900, 720, 1024, 768],
        children: vec![CapturedHwnd {
            hwnd: clock_hwnd,
            class_name: spec.tray_clock_class.to_string(),
            title: "12:00 PM".to_string(),
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            rect: [954, 722, 1002, 766],
            children: Vec::new(),
        }],
    });

    let progman_hwnd = next_hwnd();
    let defview_hwnd = next_hwnd();
    let listview_hwnd = next_hwnd();

    vec![
        CapturedHwnd {
            hwnd: tray_hwnd,
            class_name: spec.tray_class.to_string(),
            title: String::new(),
            style: WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
            ex_style: WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            rect: [0, 768 - edition.taskbar_height_px() as i32, 1024, 768],
            children: tray_children,
        },
        CapturedHwnd {
            hwnd: progman_hwnd,
            class_name: spec.desktop_root_class.to_string(),
            title: "Program Manager".to_string(),
            style: WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
            ex_style: 0,
            rect: [0, 0, 1024, 768],
            children: vec![CapturedHwnd {
                hwnd: defview_hwnd,
                class_name: spec.desktop_view_class.to_string(),
                title: String::new(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: [0, 0, 1024, 768],
                children: vec![CapturedHwnd {
                    hwnd: listview_hwnd,
                    class_name: spec.desktop_list_class.to_string(),
                    title: "FolderView".to_string(),
                    style: WS_CHILD | WS_VISIBLE,
                    ex_style: 0,
                    rect: [0, 0, 1024, 768],
                    children: Vec::new(),
                }],
            }],
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_solid_fb(w: u32, h: u32, rgb: [u8; 3]) -> Vec<u8> {
        let mut buf = vec![0u8; (w * h * 4) as usize];
        for px in buf.chunks_exact_mut(4) {
            px[0] = rgb[0];
            px[1] = rgb[1];
            px[2] = rgb[2];
            px[3] = 255;
        }
        buf
    }

    fn draw_rect_fb(fb: &mut [u8], fb_w: u32, rect: PixelRect, rgb: [u8; 3]) {
        for dy in 0..rect.h {
            for dx in 0..rect.w {
                let off = (((rect.y + dy) * fb_w + (rect.x + dx)) * 4) as usize;
                fb[off] = rgb[0];
                fb[off + 1] = rgb[1];
                fb[off + 2] = rgb[2];
                fb[off + 3] = 255;
            }
        }
    }

    #[test]
    fn all_156_exe_edition_specs_are_defined_and_valid() {
        let specs = all_exe_edition_specs();
        assert_eq!(ExeKind::ALL.len(), 26);
        assert_eq!(specs.len(), 156);
        for spec in &specs {
            assert!(!spec.top_level_class.is_empty());
            assert!(!spec.required_draw_apis.is_empty());
            assert!(!spec.expected_font_face.is_empty());
            for &req in spec.required_child_classes {
                assert!(
                    !spec.forbidden_child_classes.contains(&req),
                    "class {} both required and forbidden for {} on {:?}",
                    req,
                    spec.exe.exe_name(),
                    spec.edition
                );
            }
            let txt = text_parity_spec(spec.exe, spec.edition);
            assert!(!txt.expected_title.is_empty());
            assert!(!txt.expected_font_family.is_empty());
        }
    }

    #[test]
    fn win11_vs_winxp_taskmgr_hwnd_class_enforcement() {
        let win11_spec = exe_edition_spec(ExeKind::TaskManager, NtEdition::Win11);
        assert_eq!(win11_spec.top_level_class, "TaskManagerWindow");
        assert!(win11_spec
            .required_child_classes
            .contains(&"WinUIDesktopWin32WindowClass"));
        assert!(win11_spec.required_child_classes.contains(&"NavigationView"));
        assert!(win11_spec.required_child_classes.contains(&"CommandBar"));
        assert!(win11_spec.required_child_classes.contains(&"DataGrid"));
        assert!(win11_spec
            .forbidden_child_classes
            .contains(&"SysTabControl32"));

        let winxp_spec = exe_edition_spec(ExeKind::TaskManager, NtEdition::WinXp);
        assert_eq!(winxp_spec.top_level_class, "#32770");
        assert!(winxp_spec
            .required_child_classes
            .contains(&"SysTabControl32"));
        assert!(winxp_spec
            .required_child_classes
            .contains(&"SysListView32"));
        assert!(winxp_spec
            .required_child_classes
            .contains(&"msctls_statusbar32"));
        assert!(winxp_spec
            .forbidden_child_classes
            .contains(&"WinUIDesktopWin32WindowClass"));

        let xp_taskmgr = synthesize_conforming_exe_capture(ExeKind::TaskManager, NtEdition::WinXp);
        let win11_taskmgr =
            synthesize_conforming_exe_capture(ExeKind::TaskManager, NtEdition::Win11);
        let report = check_exe_parity(
            NtEdition::Win11,
            Some(&win11_taskmgr),
            Some(&xp_taskmgr),
            ExeKind::TaskManager,
        );
        assert!(!report.passed);
        assert!(report
            .hwnd_result
            .forbidden_classes_present
            .iter()
            .any(|c| c == "SysTabControl32"));
        assert!(report.hwnd_result.wrong_top_level_class.is_some());
    }

    #[test]
    fn contrast_gate_catches_white_on_white_and_black_on_black() {
        let w = 128;
        let h = 64;
        // Win11 Light Mica taskbar surface (#F3F3F3)
        let mut fb = make_solid_fb(w, h, [0xF3, 0xF3, 0xF3]);

        // Region 1: Dark icon (#1A1A1A) on #F3F3F3 -> MUST PASS
        draw_rect_fb(
            &mut fb,
            w,
            PixelRect {
                x: 12,
                y: 12,
                w: 8,
                h: 8,
            },
            [0x1A, 0x1A, 0x1A],
        );

        // Region 2: White/light icon (#FAFAFA) on #F3F3F3 -> MUST FAIL WhiteOnWhite
        draw_rect_fb(
            &mut fb,
            w,
            PixelRect {
                x: 44,
                y: 12,
                w: 8,
                h: 8,
            },
            [0xFA, 0xFA, 0xFA],
        );

        // Region 3: Dark background (#101010) with dark icon (#1B1B1B) -> MUST FAIL BlackOnBlack
        draw_rect_fb(
            &mut fb,
            w,
            PixelRect {
                x: 72,
                y: 8,
                w: 24,
                h: 24,
            },
            [0x10, 0x10, 0x10],
        );
        draw_rect_fb(
            &mut fb,
            w,
            PixelRect {
                x: 80,
                y: 16,
                w: 8,
                h: 8,
            },
            [0x1B, 0x1B, 0x1B],
        );

        let regions = vec![
            UiContrastRegion {
                name: "win11_tray_dark_icon".to_string(),
                rect: PixelRect {
                    x: 8,
                    y: 8,
                    w: 16,
                    h: 16,
                },
                min_contrast_ratio: 3.0,
                forbid_white_on_white: true,
                forbid_black_on_black: true,
            },
            UiContrastRegion {
                name: "win11_tray_white_on_white_bug".to_string(),
                rect: PixelRect {
                    x: 40,
                    y: 8,
                    w: 16,
                    h: 16,
                },
                min_contrast_ratio: 3.0,
                forbid_white_on_white: true,
                forbid_black_on_black: true,
            },
            UiContrastRegion {
                name: "dark_taskbar_black_on_black_bug".to_string(),
                rect: PixelRect {
                    x: 72,
                    y: 8,
                    w: 24,
                    h: 24,
                },
                min_contrast_ratio: 3.0,
                forbid_white_on_white: true,
                forbid_black_on_black: true,
            },
        ];

        let results = check_region_contrast(&fb, w, h, &regions);
        assert_eq!(results.len(), 3);
        assert!(results[0].passed, "dark icon on light mica should pass");
        assert!(results[0].contrast_ratio > 10.0);

        assert!(!results[1].passed);
        assert_eq!(results[1].failure_kind, ContrastFailureKind::WhiteOnWhite);

        assert!(!results[2].passed);
        assert_eq!(results[2].failure_kind, ContrastFailureKind::BlackOnBlack);
    }

    #[test]
    fn pointer_validator_passes_clean_lifecycle_and_catches_stuck_states() {
        let clean = vec![
            PointerTransition {
                step_index: 0,
                kind: PointerTransitionKind::Hover,
                x: 100,
                y: 100,
                region: PointerRegionKind::ResizeEdge,
                cursor_name: "ew-resize".to_string(),
                buttons: 0,
                drag: None,
                capture: None,
            },
            PointerTransition {
                step_index: 1,
                kind: PointerTransitionKind::Press,
                x: 100,
                y: 100,
                region: PointerRegionKind::ResizeEdge,
                cursor_name: "ew-resize".to_string(),
                buttons: 1,
                drag: Some("resize_right".to_string()),
                capture: Some(REPLAY_APP_HWND_BASE),
            },
            PointerTransition {
                step_index: 2,
                kind: PointerTransitionKind::Drag,
                x: 140,
                y: 100,
                region: PointerRegionKind::ResizeEdge,
                cursor_name: "ew-resize".to_string(),
                buttons: 1,
                drag: Some("resize_right".to_string()),
                capture: Some(REPLAY_APP_HWND_BASE),
            },
            PointerTransition {
                step_index: 3,
                kind: PointerTransitionKind::Release,
                x: 140,
                y: 100,
                region: PointerRegionKind::Neutral,
                cursor_name: "default".to_string(),
                buttons: 0,
                drag: None,
                capture: None,
            },
            PointerTransition {
                step_index: 4,
                kind: PointerTransitionKind::Leave,
                x: -1,
                y: -1,
                region: PointerRegionKind::Outside,
                cursor_name: "default".to_string(),
                buttons: 0,
                drag: None,
                capture: None,
            },
            PointerTransition {
                step_index: 5,
                kind: PointerTransitionKind::FocusLoss,
                x: -1,
                y: -1,
                region: PointerRegionKind::Outside,
                cursor_name: "default".to_string(),
                buttons: 0,
                drag: None,
                capture: None,
            },
        ];
        let ok = PointerStateValidator::validate(&clean);
        assert!(ok.passed, "violations: {:?}", ok.violations);
        assert_eq!(ok.transitions_checked, 6);

        // Stuck resize cursor + stuck capture after leave/release MUST fail.
        let stuck = vec![
            PointerTransition {
                step_index: 0,
                kind: PointerTransitionKind::Release,
                x: 140,
                y: 100,
                region: PointerRegionKind::Neutral,
                cursor_name: "ew-resize".to_string(),
                buttons: 0,
                drag: Some("resize_right".to_string()),
                capture: Some(REPLAY_APP_HWND_BASE),
            },
            PointerTransition {
                step_index: 1,
                kind: PointerTransitionKind::Leave,
                x: -1,
                y: -1,
                region: PointerRegionKind::Outside,
                cursor_name: "grabbing".to_string(),
                buttons: 1,
                drag: None,
                capture: None,
            },
        ];
        let bad = PointerStateValidator::validate(&stuck);
        assert!(!bad.passed);
        assert!(bad.violations.len() >= 4);
    }

    #[test]
    fn compare_nt_vs_vibedos_full_lockstep_parity_all_editions() {
        for &edition in &NtEdition::ALL {
            let w = 64;
            let h = 64;
            let bg = edition.taskbar_default_bg_rgb();
            let mut fb = make_solid_fb(w, h, bg);
            let fg = if edition.taskbar_is_light_surface() {
                [0x14, 0x14, 0x14]
            } else {
                [0xF5, 0xF5, 0xF5]
            };
            draw_rect_fb(
                &mut fb,
                w,
                PixelRect {
                    x: 16,
                    y: 16,
                    w: 12,
                    h: 12,
                },
                fg,
            );

            let shell = synthesize_conforming_shell_hwnds(edition);
            let exes: Vec<ExeWindowCapture> = CoreWindowsExe::ALL
                .iter()
                .map(|&exe| synthesize_conforming_exe_capture(exe, edition))
                .collect();

            let pointer_trace = vec![
                PointerTransition {
                    step_index: 0,
                    kind: PointerTransitionKind::Hover,
                    x: 10,
                    y: 10,
                    region: PointerRegionKind::Neutral,
                    cursor_name: "default".to_string(),
                    buttons: 0,
                    drag: None,
                    capture: None,
                },
                PointerTransition {
                    step_index: 1,
                    kind: PointerTransitionKind::Leave,
                    x: -1,
                    y: -1,
                    region: PointerRegionKind::Outside,
                    cursor_name: "default".to_string(),
                    buttons: 0,
                    drag: None,
                    capture: None,
                },
            ];

            let nt = NtSessionSnapshot {
                edition,
                width: w,
                height: h,
                framebuffer_rgba: fb.clone(),
                shell_hwnds: shell.clone(),
                shell_draw_calls: Vec::new(),
                exe_captures: exes.clone(),
                pointer_trace: pointer_trace.clone(),
            };
            let vibedos = VibeDosSessionSnapshot {
                edition,
                width: w,
                height: h,
                framebuffer_rgba: fb,
                shell_hwnds: shell,
                shell_draw_calls: Vec::new(),
                exe_captures: exes,
                pointer_trace,
            };

            let contrast_regions = vec![UiContrastRegion {
                name: "taskbar_icon".to_string(),
                rect: PixelRect {
                    x: 12,
                    y: 12,
                    w: 20,
                    h: 20,
                },
                min_contrast_ratio: 3.0,
                forbid_white_on_white: true,
                forbid_black_on_black: true,
            }];
            let pixel_regions = vec![ComparisonRegion {
                name: "taskbar_strip".to_string(),
                rect: PixelRect {
                    x: 0,
                    y: 0,
                    w: 64,
                    h: 64,
                },
            }];

            let report = compare_nt_vs_vibedos(&nt, &vibedos, &contrast_regions, &pixel_regions);
            assert!(
                report.passed,
                "edition {:?} failed: {:?}",
                edition, report
            );
            assert!((report.overall_score_pct - 100.0).abs() < 0.01);
            assert_eq!(report.exe_reports.len(), 26);
            assert_eq!(report.region_pixel_diffs[0].mae_0_255, 0.0);
            assert!((report.region_pixel_diffs[0].ssim - 1.0).abs() < 0.001);

            let json = report.to_json();
            assert!(json.contains(edition.slug()));
            assert!(json.contains("\"passed\":true"));
        }
    }

    #[test]
    fn text_parity_check_verifies_labels_fonts_aa_and_catches_invented_text() {
        let xp_spec = text_parity_spec(ExeKind::TaskManager, NtEdition::WinXp);
        let good_xp = ObservedTextState {
            title: "Windows Task Manager".to_string(),
            menu_items: vec![
                "File".to_string(),
                "Options".to_string(),
                "View".to_string(),
                "Help".to_string(),
            ],
            columns: vec![
                "Image Name".to_string(),
                "User Name".to_string(),
                "CPU".to_string(),
                "Mem Usage".to_string(),
            ],
            tabs_or_nav: vec![
                "Applications".to_string(),
                "Processes".to_string(),
                "Performance".to_string(),
                "Networking".to_string(),
            ],
            status_tokens: vec![
                "Processes:".to_string(),
                "CPU Usage:".to_string(),
                "Commit Charge:".to_string(),
            ],
            font_family: "Tahoma".to_string(),
            font_size_px: 11,
            aa_mode: FontAaMode::Aliased1Bit,
        };
        let res_ok = TextParityCheck::verify(&xp_spec, &good_xp);
        assert!(res_ok.passed, "expected XP taskmgr text parity pass: {:?}", res_ok);
        assert!((res_ok.score_pct - 100.0).abs() < 0.01);

        // Invented tab + wrong AA mode + wrong font MUST fail.
        let mut bad_xp = good_xp.clone();
        bad_xp.tabs_or_nav.push("Invented AI Tab".to_string());
        bad_xp.font_family = "Inter".to_string();
        bad_xp.aa_mode = FontAaMode::ClearType;
        let res_bad = TextParityCheck::verify(&xp_spec, &bad_xp);
        assert!(!res_bad.passed);
        assert!(res_bad
            .invented_labels
            .iter()
            .any(|l| l == "nav:Invented AI Tab"));
        assert!(res_bad.font_family_mismatch.is_some());
        assert!(res_bad.aa_mode_mismatch.is_some());

        // Win11 Task Manager uses Segoe UI Variable 12px ClearType.
        let w11_spec = text_parity_spec(ExeKind::TaskManager, NtEdition::Win11);
        assert_eq!(w11_spec.expected_font_family, "Segoe UI Variable");
        assert_eq!(w11_spec.expected_font_size_px, 12);
        assert_eq!(w11_spec.expected_aa_mode, FontAaMode::ClearType);
    }

    #[test]
    fn sprite_parity_check_verifies_dimensions_variance_contrast_and_fallback() {
        let spec = SpriteParitySpec {
            name: "win11_tray_volume".to_string(),
            kind: SpriteKind::TrayIcon,
            expected_w: 16,
            expected_h: 16,
            min_luma_stddev: 0.05,
            min_contrast_ratio: 3.0,
            bg_rgb: [0xEE, 0xF4, 0xF9],
        };

        // Valid dark glyph on transparent canvas composited over Light Mica.
        let mut good_rgba = vec![0u8; 16 * 16 * 4];
        for y in 4..12 {
            for x in 4..12 {
                let off = (y * 16 + x) * 4;
                good_rgba[off] = 0x1A;
                good_rgba[off + 1] = 0x1A;
                good_rgba[off + 2] = 0x1A;
                good_rgba[off + 3] = 255;
            }
        }
        let ok = SpriteParityCheck::verify(
            &spec,
            &ObservedSprite {
                width: 16,
                height: 16,
                rgba: good_rgba.clone(),
                is_fallback_placeholder: false,
            },
        );
        assert!(ok.passed, "valid tray icon should pass: {:?}", ok);
        assert!(ok.contrast_ratio > 10.0);

        // White-on-white tray icon on Light Mica MUST fail.
        let mut wow_rgba = vec![0u8; 16 * 16 * 4];
        for y in 4..12 {
            for x in 4..12 {
                let off = (y * 16 + x) * 4;
                wow_rgba[off] = 0xFC;
                wow_rgba[off + 1] = 0xFC;
                wow_rgba[off + 2] = 0xFC;
                wow_rgba[off + 3] = 255;
            }
        }
        let wow = SpriteParityCheck::verify(
            &spec,
            &ObservedSprite {
                width: 16,
                height: 16,
                rgba: wow_rgba,
                is_fallback_placeholder: false,
            },
        );
        assert!(!wow.passed);
        assert_eq!(wow.contrast_failure, ContrastFailureKind::WhiteOnWhite);

        // Fallback placeholder MUST fail even with good pixels.
        let fallback = SpriteParityCheck::verify(
            &spec,
            &ObservedSprite {
                width: 16,
                height: 16,
                rgba: good_rgba,
                is_fallback_placeholder: true,
            },
        );
        assert!(!fallback.passed);
        assert!(fallback.missing_fallback_detected);
    }

    #[test]
    fn scrollbar_parity_check_enforces_scrollinfo_geometry_and_era_draws() {
        // Win2000 classic: 16px width, DrawFrameControl + FillRect + DrawEdge.
        let w2k_obs = ObservedScrollbar {
            edition: NtEdition::Win2000,
            width_px: 16,
            content_size: 1000,
            viewport_size: 250,
            track_px: 200,
            visible: true,
            thumb_px: 50, // 200 * 250 / 1000 = 50
            draw_calls: vec![
                "DrawFrameControl".to_string(),
                "FillRect".to_string(),
                "DrawEdge".to_string(),
            ],
        };
        let w2k_res = ScrollbarParityCheck::verify(&w2k_obs);
        assert!(w2k_res.passed, "Win2000 scrollbar should pass: {:?}", w2k_res);

        // WinXP/7/8.1/10: 17px width, hidden when content <= viewport.
        let w7_hidden = ObservedScrollbar {
            edition: NtEdition::Win7,
            width_px: 17,
            content_size: 300,
            viewport_size: 400,
            track_px: 360,
            visible: false,
            thumb_px: 0,
            draw_calls: Vec::new(),
        };
        assert!(ScrollbarParityCheck::verify(&w7_hidden).passed);

        // Showing scrollbar when content <= viewport MUST fail.
        let mut w7_bad_vis = w7_hidden;
        w7_bad_vis.visible = true;
        let bad_vis = ScrollbarParityCheck::verify(&w7_bad_vis);
        assert!(!bad_vis.passed);
        assert!(!bad_vis.visibility_ok);

        // Win11 Fluent: 12..=16px width, min_thumb clamp when content >> viewport.
        let w11_clamped = ObservedScrollbar {
            edition: NtEdition::Win11,
            width_px: 12,
            content_size: 50_000,
            viewport_size: 200,
            track_px: 300,
            visible: true,
            thumb_px: 16, // max(16, 300 * 200 / 50000 = 1) = 16
            draw_calls: vec![
                "RoundRect".to_string(),
                "DrawThemeBackground".to_string(),
            ],
        };
        assert!(ScrollbarParityCheck::verify(&w11_clamped).passed);
    }

    #[test]
    fn all_shell_and_app_menu_submenu_specs_validate_and_catch_regressions() {
        let all_specs = all_menu_specs();
        assert!(!all_specs.is_empty());

        for &edition in &NtEdition::ALL {
            let shell_specs = shell_menu_specs(edition);
            assert_eq!(shell_specs.len(), 19);

            for spec in &shell_specs {
                assert!(!spec.expected_items.is_empty());
                let conforming = synthesize_conforming_menu_state(spec);
                let res = validate_menu_and_submenus(spec, &conforming);
                assert!(
                    res.passed,
                    "shell menu {} on {:?} failed: {:?}",
                    spec.id, edition, res
                );
                assert!((res.score_pct - 100.0).abs() < 0.01);
            }

            for &exe in &ExeKind::ALL {
                let app_specs = app_menu_specs(exe, edition);
                assert!(
                    !app_specs.is_empty(),
                    "exe {} on {:?} must define at least one menu spec",
                    exe.exe_name(),
                    edition
                );
                for spec in &app_specs {
                    let conforming = synthesize_conforming_menu_state(spec);
                    let res = validate_menu_and_submenus(spec, &conforming);
                    assert!(
                        res.passed,
                        "app menu {} ({}) on {:?} failed: {:?}",
                        spec.id,
                        exe.exe_name(),
                        edition,
                        res
                    );
                }
            }
        }

        // Edition-specific shell menu divergence checks.
        let xp_desktop = shell_menu_specs(NtEdition::WinXp)
            .into_iter()
            .find(|s| s.surface == MenuSurfaceKind::DesktopContextMenu)
            .unwrap();
        let w11_desktop = shell_menu_specs(NtEdition::Win11)
            .into_iter()
            .find(|s| s.surface == MenuSurfaceKind::DesktopContextMenu)
            .unwrap();
        assert!(xp_desktop
            .expected_items
            .iter()
            .any(|i| i.label == "Arrange Icons By" && i.submenu_target == Some("Sort by")));
        assert!(w11_desktop
            .expected_items
            .iter()
            .any(|i| i.label == "Show more options"));
        assert!(w11_desktop
            .expected_items
            .iter()
            .any(|i| i.label == "Open in Terminal"));

        // Feeding WinXP desktop context menu into Win11 spec MUST fail.
        let xp_desktop_obs = synthesize_conforming_menu_state(&xp_desktop);
        let cross_res = validate_menu_and_submenus(&w11_desktop, &xp_desktop_obs);
        assert!(!cross_res.passed);
        assert!(!cross_res.missing_items.is_empty());
        assert!(!cross_res.invented_items.is_empty());

        // Regression detection on Notepad File dropdown: invented item, missing item,
        // wrong mnemonic, wrong accelerator, wrong separator position.
        let notepad_file = app_menu_specs(ExeKind::Notepad, NtEdition::WinXp)
            .into_iter()
            .find(|s| s.id == "notepad_menu_file")
            .unwrap();
        let mut bad = synthesize_conforming_menu_state(&notepad_file);
        bad.items.remove(0); // remove "New"
        bad.items.push(ObservedMenuItem {
            label: "Invented Cloud Sync".to_string(),
            is_separator: false,
            mnemonic: None,
            accelerator: None,
            submenu_target: None,
        });
        // Corrupt mnemonic & accelerator on "Save"
        if let Some(save) = bad.items.iter_mut().find(|i| i.label == "Save") {
            save.mnemonic = Some('Z');
            save.accelerator = Some("Ctrl+Alt+S".to_string());
        }
        let bad_res = validate_menu_and_submenus(&notepad_file, &bad);
        assert!(!bad_res.passed);
        assert!(bad_res.missing_items.iter().any(|m| m == "New"));
        assert!(bad_res
            .invented_items
            .iter()
            .any(|m| m == "Invented Cloud Sync"));
        assert!(!bad_res.mnemonic_mismatches.is_empty());
        assert!(!bad_res.accelerator_mismatches.is_empty());
        assert!(!bad_res.separator_mismatches.is_empty());

        // Regression detection on cascading submenu target (Task Manager View menu).
        let tm_view = app_menu_specs(ExeKind::TaskManager, NtEdition::Win7)
            .into_iter()
            .find(|s| s.id == "taskmgr_menu_view")
            .unwrap();
        let mut bad_sub = synthesize_conforming_menu_state(&tm_view);
        if let Some(upd) = bad_sub.items.iter_mut().find(|i| i.label == "Update speed") {
            upd.submenu_target = None;
        }
        let bad_sub_res = validate_menu_and_submenus(&tm_view, &bad_sub);
        assert!(!bad_sub_res.passed);
        assert!(!bad_sub_res.submenu_target_mismatches.is_empty());
    }

    #[test]
    fn monotonic_hwnd_validator_enforces_strict_order_alignment_uniqueness_and_bounds() {
        for &edition in &NtEdition::ALL {
            let shell = synthesize_conforming_shell_hwnds(edition);
            let shell_rep = validate_monotonic_hwnd_tree(&shell);
            assert!(
                shell_rep.passed,
                "shell HWNDs for {:?} must be strictly monotonic: {:?}",
                edition, shell_rep.violations
            );
            assert_eq!(shell_rep.min_hwnd, Some(REPLAY_TRAY_HWND));
            assert!(shell_rep.max_hwnd.unwrap() < REPLAY_APP_HWND_BASE);

            let exes: Vec<ExeWindowCapture> = ExeKind::ALL
                .iter()
                .map(|&exe| synthesize_conforming_exe_capture(exe, edition))
                .collect();
            let session_rep = validate_session_monotonic_hwnds(&shell, &exes);
            assert!(
                session_rep.passed,
                "full session HWNDs for {:?} must be strictly monotonic and unique: {:?}",
                edition, session_rep.violations
            );
            assert!(session_rep.hwnd_count > 100);
        }

        // Null HWND must fail.
        let null_node = CapturedHwnd {
            hwnd: 0,
            class_name: "Shell_TrayWnd".to_string(),
            title: String::new(),
            style: WS_POPUP | WS_VISIBLE,
            ex_style: 0,
            rect: [0, 0, 100, 30],
            children: Vec::new(),
        };
        let null_rep = validate_monotonic_hwnd_tree(&[null_node]);
        assert!(!null_rep.passed);
        assert!(null_rep
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::NullHwnd));

        // Legacy placeholder HWND (0x101, below REPLAY_HWND_BASE and odd) must fail.
        let low_odd = CapturedHwnd {
            hwnd: 0x101,
            class_name: "Shell_TrayWnd".to_string(),
            title: String::new(),
            style: WS_POPUP | WS_VISIBLE,
            ex_style: 0,
            rect: [0, 0, 100, 30],
            children: Vec::new(),
        };
        let low_rep = validate_monotonic_hwnd_tree(&[low_odd]);
        assert!(!low_rep.passed);
        assert!(low_rep
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::BelowReplayBase));
        assert!(low_rep
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::UnalignedHwnd));

        // Non-monotonic child (child HWND < parent HWND) must fail.
        let inverted = CapturedHwnd {
            hwnd: 0x0001_0020,
            class_name: "CabinetWClass".to_string(),
            title: String::new(),
            style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            ex_style: 0,
            rect: [0, 0, 640, 480],
            children: vec![CapturedHwnd {
                hwnd: 0x0001_0018,
                class_name: "WorkerW".to_string(),
                title: String::new(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: [0, 0, 640, 480],
                children: Vec::new(),
            }],
        };
        let inv_rep = validate_monotonic_hwnd_tree(&[inverted]);
        assert!(!inv_rep.passed);
        assert!(inv_rep
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::NonMonotonicOrder));
        assert!(inv_rep
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::ParentChildOrderViolation));

        // Duplicate HWND across siblings must fail.
        let dup_a = CapturedHwnd {
            hwnd: 0x0001_0020,
            class_name: "Shell_TrayWnd".to_string(),
            title: String::new(),
            style: WS_POPUP | WS_VISIBLE,
            ex_style: 0,
            rect: [0, 0, 1024, 30],
            children: Vec::new(),
        };
        let dup_b = CapturedHwnd {
            hwnd: 0x0001_0020,
            class_name: "Progman".to_string(),
            title: String::new(),
            style: WS_POPUP | WS_VISIBLE,
            ex_style: 0,
            rect: [0, 0, 1024, 768],
            children: Vec::new(),
        };
        let dup_rep = validate_monotonic_hwnd_tree(&[dup_a, dup_b]);
        assert!(!dup_rep.passed);
        assert!(dup_rep
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::DuplicateHwnd));
    }

    #[test]
    fn session_monotonic_hwnd_parity_rejects_duplicate_or_low_exe_handles() {
        let edition = NtEdition::WinXp;
        let w = 64;
        let h = 64;
        let fb = make_solid_fb(w, h, edition.taskbar_default_bg_rgb());
        let shell = synthesize_conforming_shell_hwnds(edition);
        let notepad = synthesize_conforming_exe_capture(ExeKind::Notepad, edition);
        let mut calc_colliding = synthesize_conforming_exe_capture(ExeKind::Calculator, edition);
        // Force a duplicate root HWND collision between Notepad and Calculator.
        calc_colliding.root_hwnd.hwnd = notepad.root_hwnd.hwnd;

        let nt = NtSessionSnapshot {
            edition,
            width: w,
            height: h,
            framebuffer_rgba: fb.clone(),
            shell_hwnds: shell.clone(),
            shell_draw_calls: Vec::new(),
            exe_captures: vec![
                notepad.clone(),
                synthesize_conforming_exe_capture(ExeKind::Calculator, edition),
            ],
            pointer_trace: Vec::new(),
        };
        let vibedos = VibeDosSessionSnapshot {
            edition,
            width: w,
            height: h,
            framebuffer_rgba: fb,
            shell_hwnds: shell,
            shell_draw_calls: Vec::new(),
            exe_captures: vec![notepad, calc_colliding],
            pointer_trace: Vec::new(),
        };

        let report = compare_nt_vs_vibedos(&nt, &vibedos, &[], &[]);
        assert!(!report.passed);
        assert!(!report.shell_hwnd_result.passed);
        assert!(report
            .shell_hwnd_result
            .style_mismatches
            .iter()
            .any(|m| m.contains("duplicate HWND")));

        // An EXE using a low placeholder HWND below REPLAY_BOOT_NEXT_HWND must fail.
        let mut low_notepad = synthesize_conforming_exe_capture(ExeKind::Notepad, edition);
        low_notepad.root_hwnd.hwnd = 0x1000;
        let exe_rep = check_exe_parity(edition, None, Some(&low_notepad), ExeKind::Notepad);
        assert!(!exe_rep.passed);
        assert!(exe_rep
            .hwnd_result
            .style_mismatches
            .iter()
            .any(|m| m.contains("below boot nextHwnd")));
    }

    #[test]
    fn replay_index_expectations_match_replays_index_json_and_boot_hwnds() {
        // Canonical 10-window boot sequence from public/replays/<edition>.snapshot.json.
        let boot_hwnds: [u64; REPLAY_BOOT_WINDOW_COUNT] = [
            0x0001_0002,
            0x0001_0004,
            REPLAY_TRAY_HWND,
            REPLAY_START_BTN_HWND,
            REPLAY_TASK_BAND_HWND,
            REPLAY_TRAY_NOTIFY_HWND,
            REPLAY_TRAY_CLOCK_HWND,
            REPLAY_PROGMAN_HWND,
            REPLAY_DEFVIEW_HWND,
            REPLAY_LISTVIEW_HWND,
        ];
        let seq_ok = validate_replay_hwnd_sequence(&boot_hwnds, REPLAY_BOOT_NEXT_HWND);
        assert!(seq_ok.passed, "boot sequence failed: {:?}", seq_ok.violations);
        assert_eq!(seq_ok.hwnd_count, REPLAY_BOOT_WINDOW_COUNT);
        assert_eq!(seq_ok.next_hwnd, REPLAY_BOOT_NEXT_HWND);

        // Wrong nextHwnd must fail.
        let seq_bad = validate_replay_hwnd_sequence(&boot_hwnds, REPLAY_BOOT_NEXT_HWND + 2);
        assert!(!seq_bad.passed);
        assert!(seq_bad
            .violations
            .iter()
            .any(|v| v.kind == HwndViolationKind::NextHwndMismatch));

        // Cross-check every NtEdition expectation against replays/index.json and
        // public/replays/index.json when running from the repository tree.
        let candidates = [
            option_env!("CARGO_MANIFEST_DIR")
                .map(|m| format!("{m}/../../.."))
                .unwrap_or_else(|| ".".to_string()),
            ".".to_string(),
        ];
        let mut checked_replays_index = false;
        let mut checked_public_index = false;

        for root in &candidates {
            let replays_path = format!("{root}/replays/index.json");
            if let Ok(text) = std::fs::read_to_string(&replays_path) {
                checked_replays_index = true;
                for &edition in &NtEdition::ALL {
                    let exp = replay_edition_expectation(edition);
                    assert!(
                        text.contains(&format!("\"edition\": \"{}\"", exp.slug)),
                        "missing edition {} in replays/index.json",
                        exp.slug
                    );
                    assert!(
                        text.contains(&format!("\"version\": \"{}\"", exp.version)),
                        "missing version {} for {} in replays/index.json",
                        exp.version,
                        exp.slug
                    );
                    assert!(
                        text.contains(&format!("\"build\": {}", exp.build)),
                        "missing build {} for {} in replays/index.json",
                        exp.build,
                        exp.slug
                    );
                    assert!(
                        text.contains(&format!("\"themeName\": \"{}\"", exp.theme_name)),
                        "missing themeName {} for {} in replays/index.json",
                        exp.theme_name,
                        exp.slug
                    );
                    assert!(
                        text.contains(&format!(
                            "\"fontSmoothingMode\": \"{}\"",
                            exp.font_smoothing_mode
                        )),
                        "missing fontSmoothingMode {} for {} in replays/index.json",
                        exp.font_smoothing_mode,
                        exp.slug
                    );
                    assert!(text.contains(&format!("\"windowCount\": {}", exp.boot_window_count)));
                    assert!(text.contains(&format!(
                        "\"apiCallCount\": {}",
                        exp.boot_api_call_count
                    )));
                    assert!(text.contains(&format!(
                        "\"windowCount\": {}",
                        exp.interactive_window_count
                    )));
                    assert!(text.contains(&format!(
                        "\"apiCallCount\": {}",
                        exp.interactive_api_call_count
                    )));
                }
            }
            let public_path = format!("{root}/public/replays/index.json");
            if let Ok(text) = std::fs::read_to_string(&public_path) {
                checked_public_index = true;
                for &edition in &NtEdition::ALL {
                    let exp = replay_edition_expectation(edition);
                    assert!(
                        text.contains(&format!("\"id\": \"{}\"", exp.slug)),
                        "missing id {} in public/replays/index.json",
                        exp.slug
                    );
                    assert!(
                        text.contains(&format!("\"nextHwnd\": \"0x{:08x}\"", exp.next_hwnd)),
                        "missing nextHwnd 0x{:08x} for {} in public/replays/index.json",
                        exp.next_hwnd,
                        exp.slug
                    );
                }
            }
            if checked_replays_index && checked_public_index {
                break;
            }
        }
        assert!(
            checked_replays_index,
            "expected to locate and verify replays/index.json"
        );
        assert!(
            checked_public_index,
            "expected to locate and verify public/replays/index.json"
        );
    }
}
