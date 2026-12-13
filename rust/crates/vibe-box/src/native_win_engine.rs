//! Native Rust Windows desktop engine (`--engine=native`).
//!
//! Runs directly on `vibe-win` (`native_win_host`, `explorer_hot`, `explorer_classic`,
//! `dwm_exact`, `cmd_conhost_exact`) and `vibe-kernel` (`NtRegistry`, `NtObjectManager`,
//! `ServiceControlManager`, `NtFastKernel`), rendering with FreeType TrueType/OpenType fonts
//! and real Windows sprites, icons, Aero chrome, and wallpapers via `pe_rsrc_loader`.

use std::collections::{BTreeSet, HashMap};
use std::ffi::{CString, c_char, c_int};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use vibe_kernel::nt::boot_fast::NtFastKernel;
use vibe_kernel::nt::object_manager::NtObjectManager;
use vibe_kernel::nt::registry::{NtRegistry, RegValue};
use vibe_kernel::nt::scm::ServiceControlManager;
use vibe_win::cmd_conhost_exact::CmdRuntime;
use vibe_win::dwm_exact::win7_udwm_exact::{
    CGlassColorizationParameters, GaussianBlurScratch, WIN7_SHOW_DESKTOP_W,
    WIN7_START_ORB_H, WIN7_START_ORB_W, Win7AeroSpriteAtlas, Win7FrameMetrics, Win7HitTest,
    Win7TaskbarButton, Win7TaskbarSpec, Win7WindowSpec, compute_win7_taskbar_metrics,
    draw_tray_chevron, draw_win7_title_glow_clipped, gaussian_blur_2pass_dirty,
    render_win7_taskbar_with_sprites, render_win7_udwm_window_with_sprites,
    shade_win7_glass_pixel,
};
use vibe_win::dwm_exact::{
    ButtonState, CaptionButtonStates, DwmStyle, FrameMetrics, Rect as DwmRect, Rgba8, Surface,
};
use vibe_win::luna_exact::{LunaColorScheme, StartButtonMetrics};
use vibe_win::explorer_classic::{ClassicExplorerEdition, ClassicExplorerHost};
use vibe_win::explorer_hot::{
    DesktopHostState, ExplorerEdition, ShellTrayHost, StartHotController, StartVisibility,
    TrayHitTarget,
};
use vibe_win::multi_user::{MultiUserSessionManager, ProfileLayout};
use vibe_win::native_win_host::{NativeWindowsSession, WindowsEdition};
use vibe_win::win_admin_cli_suite::AdminEnv;
use vibe_win::win_admin_cli_suite::powershell::run_powershell;
use vibe_win::win_inbox_apps_extra::charmap::{BMP_BLOCKS, CharMapApp};
use vibe_win::win_inbox_apps_extra::dxdiag::{DxDiagApp, DxDiagTab};
use vibe_win::win_inbox_apps_extra::eventvwr::{
    EventChannel, EventFilter, EventLevel, EventViewerApp,
};
use vibe_win::win_inbox_apps_extra::msinfo32::{MsInfo32App, MsInfoCategory, MsInfoEntry};
use vibe_win::win_inbox_apps_extra::perfmon::PerfMonApp;
use vibe_win::win_inbox_apps_extra::regedit::{RegeditApp, RegistryHive};
use vibe_win::win_inbox_apps_extra::resmon::ResMonApp;
use vibe_win::win_inbox_apps_extra::wordpad::{CharFormat, ParagraphAlign, WordPadApp};

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};
use crate::native_win_fx::{
    AltTabItem, WIN7_AERO_BLUE, WIN10_ACCENT_BLUE, WIN11_ACCENT_BLUE,
    render_alt_tab_overlay, render_snap_layouts_flyout,
    render_snap_preview_overlay,
};
use crate::tray_flyouts_render::{
    ClockCalendarState, FlyoutEra, FlyoutFontStyle, NetworkFlyoutState, TrayOverflowState,
    VolumeFlyoutState, render_clock_calendar_flyout, render_network_flyout,
    render_tray_overflow_flyout, render_volume_flyout,
};
use crate::pe_rsrc_loader::{
    RgbaSprite, Win7AeroSprites, WindowsAssetPack, find_public_dir, load_win7_aero_sprites,
};
use crate::ui_capture::{CapturedDrawCall, CapturedUiAtlas, LoadedSprite};
use crate::win_exact_metrics::{
    DesktopIconMetrics, DrawShadowTextParams, ExplorerChromeMetrics,
    ShadowKernelSize, TaskbarMetrics, UiGlyph, draw_ui_glyph_centered,
};
use vibe_win::explorer_parity_all_editions::{
    ExplorerLayoutToggles, ExplorerNavTree as ParityNavTree, ExplorerSelectionState,
    FolderContext as ParityFolderContext, NavIconKind as ParityNavIconKind,
    WindowsEdition as ParityEdition, build_win7_command_bar,
};
use vibe_win::shell_draw_calls::draw_op::{
    Rect as ShellRect, ShellDrawOp, ShellDrawStream, ThemeClass as ShellThemeClass,
    ThemePart as ShellThemePart, WindowsEdition as ShellDrawEdition,
};
use vibe_win::shell_draw_calls::explorer_draws::{ExplorerWindowState, emit_explorer_window_draws};
use vibe_win::window_snap_aero_fx::{Rect as FxRect, SnapLayoutKind, layout_slot_rects};

const DEFAULT_WIDTH: u32 = 1024;
const DEFAULT_HEIGHT: u32 = 768;

unsafe extern "C" {
    fn vhc_font_open(path: *const c_char) -> c_int;
    fn vhc_font_metrics(face: c_int, px: f32, ascent: *mut f32, descent: *mut f32);
    fn vhc_glyph(
        face: c_int,
        px: f32,
        cp: u32,
        w: *mut c_int,
        h: *mut c_int,
        pitch: *mut c_int,
        left: *mut c_int,
        top: *mut c_int,
        advance: *mut f32,
    ) -> *const u8;
}

/// Distinguishes early Windows 1.x/2.x/3.0 releases that share the base `WindowsEdition::Win31`
/// kernel host while booting authentic MS-DOS Executive (1.01/2.03) or Win 3.0 Program Manager.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClassicSubEdition {
    None,
    Win101,
    Win203,
    Win30,
}

fn classic_sub_edition_from_preset(title: &str, snapshot: &str) -> ClassicSubEdition {
    let combined = format!("{} {}", title, snapshot).to_ascii_lowercase();
    if combined.contains("win101") || combined.contains("windows 1.0") {
        ClassicSubEdition::Win101
    } else if combined.contains("win203") || combined.contains("windows 2.0") || combined.contains("win2.") {
        ClassicSubEdition::Win203
    } else if combined.contains("win30") || combined.contains("windows 3.0") {
        ClassicSubEdition::Win30
    } else {
        ClassicSubEdition::None
    }
}

/// Resolves a preset name, window title, or snapshot path to a `WindowsEdition`.
pub fn edition_from_preset(title: &str, snapshot: &str) -> WindowsEdition {
    let combined = format!("{} {}", title, snapshot).to_ascii_lowercase();
    if combined.contains("win101")
        || combined.contains("windows 1.")
        || combined.contains("win203")
        || combined.contains("windows 2.")
        || combined.contains("win31")
        || combined.contains("windows 3.")
        || combined.contains("win30")
    {
        WindowsEdition::Win31
    } else if combined.contains("win95") || combined.contains("windows 95") {
        WindowsEdition::Win95
    } else if combined.contains("win98") || combined.contains("windows 98") {
        WindowsEdition::Win98
    } else if combined.contains("winme") || combined.contains("windows me") {
        WindowsEdition::WinMe
    } else if combined.contains("winnt4")
        || combined.contains("windows nt 4")
        || combined.contains("winnt3")
    {
        WindowsEdition::WinNt4
    } else if combined.contains("win2k") || combined.contains("windows 2000") {
        WindowsEdition::Win2000
    } else if combined.contains("winxp") || combined.contains("windows xp") {
        WindowsEdition::WinXp
    } else if combined.contains("vista") {
        WindowsEdition::WinVista
    } else if combined.contains("tiny7") || combined.contains("win7") || combined.contains("windows 7") {
        WindowsEdition::Win7
    } else if combined.contains("tiny81")
        || combined.contains("win81")
        || combined.contains("windows 8.1")
    {
        WindowsEdition::Win81
    } else if combined.contains("win8") || combined.contains("windows 8") {
        WindowsEdition::Win8
    } else if combined.contains("tiny11")
        || combined.contains("win11")
        || combined.contains("windows 11")
    {
        WindowsEdition::Win11
    } else {
        WindowsEdition::Win10
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeAppKind {
    CmdPrompt,
    PowerShell,
    Notepad,
    WordPad,
    Explorer,
    TaskManager,
    ProgramManager,
    Paint,
    Calculator,
    RunDialog,
    AboutWindows,
    MsDosExecutive,
    Regedit,
    CharMap,
    MsInfo32,
    DxDiag,
    EventVwr,
    PerfMon,
}

impl NativeAppKind {
    fn title(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::CmdPrompt => "Command Prompt",
            Self::PowerShell => "Windows PowerShell",
            Self::Notepad => "Untitled - Notepad",
            Self::WordPad => "Document - WordPad",
            Self::Explorer => match edition {
                WindowsEdition::Win31 => "File Manager",
                WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp => "My Computer",
                _ => "File Explorer",
            },
            Self::TaskManager => match edition {
                WindowsEdition::Win10 | WindowsEdition::Win11 => "Task Manager",
                _ => "Windows Task Manager",
            },
            Self::ProgramManager => "Program Manager",
            Self::Paint => match edition {
                WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp => "untitled - Paint",
                _ => "Untitled - Paint",
            },
            Self::Calculator => "Calculator",
            Self::RunDialog => "Run",
            Self::AboutWindows => "About Windows",
            Self::MsDosExecutive => "MS-DOS Executive",
            Self::Regedit => "Registry Editor",
            Self::CharMap => "Character Map",
            Self::MsInfo32 => "System Information",
            Self::DxDiag => "DirectX Diagnostic Tool",
            Self::EventVwr => "Event Viewer",
            Self::PerfMon => "Performance Monitor",
        }
    }

    fn exe_name(self) -> &'static str {
        match self {
            Self::CmdPrompt => "cmd.exe",
            Self::PowerShell => "powershell.exe",
            Self::Notepad => "notepad.exe",
            Self::WordPad => "wordpad.exe",
            Self::Explorer => "explorer.exe",
            Self::TaskManager => "taskmgr.exe",
            Self::ProgramManager => "progman.exe",
            Self::Paint => "mspaint.exe",
            Self::Calculator => "calc.exe",
            Self::RunDialog => "explorer.exe",
            Self::AboutWindows => "explorer.exe",
            Self::MsDosExecutive => "progman.exe",
            Self::Regedit => "regedit.exe",
            Self::CharMap => "charmap.exe",
            Self::MsInfo32 => "msinfo32.exe",
            Self::DxDiag => "dxdiag.exe",
            Self::EventVwr => "eventvwr.exe",
            Self::PerfMon => "perfmon.exe",
        }
    }
}

#[derive(Clone, Debug)]
struct DesktopShortcut {
    id: u32,
    label: &'static str,
    app: NativeAppKind,
    x: i32,
    y: i32,
    selected: bool,
}

#[derive(Clone, Debug)]
struct StartMenuItem {
    label: &'static str,
    subtitle: &'static str,
    app: NativeAppKind,
}

#[derive(Clone, Copy, Debug)]
struct PinnedTaskItem {
    app: NativeAppKind,
    icon_kind: PinnedIconKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PinnedIconKind {
    Explorer,
    Browser,
    Cmd,
    Notepad,
    TaskMgr,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExplorerLocation {
    Computer,
    DriveC,
    DvdDrive,
    WindowsDir,
    System32Dir,
    UsersDir,
    UserHome,
    Documents,
    Desktop,
    Downloads,
    RecentPlaces,
    Music,
    Pictures,
    Videos,
    Homegroup,
    OneDrive,
    ControlPanel,
    RecycleBin,
    Network,
}

impl ExplorerLocation {
    fn display_title(self, edition: WindowsEdition, user: &str) -> String {
        match self {
            Self::Computer => match edition {
                WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC".into(),
                WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 => "Computer".into(),
                _ => "My Computer".into(),
            },
            Self::DriveC => "Local Disk (C:)".into(),
            Self::DvdDrive => "DVD RW Drive (D:)".into(),
            Self::WindowsDir => "Windows".into(),
            Self::System32Dir => "System32".into(),
            Self::UsersDir => match edition {
                WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => "Documents and Settings".into(),
                _ => "Users".into(),
            },
            Self::UserHome => user.to_string(),
            Self::Documents => match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => "My Documents".into(),
                _ => "Documents".into(),
            },
            Self::Desktop => "Desktop".into(),
            Self::Downloads => "Downloads".into(),
            Self::RecentPlaces => "Recent Places".into(),
            Self::Music => match edition {
                WindowsEdition::WinXp => "My Music".into(),
                _ => "Music".into(),
            },
            Self::Pictures => match edition {
                WindowsEdition::WinXp => "My Pictures".into(),
                _ => "Pictures".into(),
            },
            Self::Videos => "Videos".into(),
            Self::Homegroup => "Homegroup".into(),
            Self::OneDrive => "OneDrive".into(),
            Self::ControlPanel => "Control Panel".into(),
            Self::RecycleBin => "Recycle Bin".into(),
            Self::Network => match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => "My Network Places".into(),
                _ => "Network".into(),
            },
        }
    }

    fn address_path(self, edition: WindowsEdition, user: &str) -> String {
        let nt5 = matches!(
            edition,
            WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp
        );
        match self {
            Self::Computer => self.display_title(edition, user),
            Self::DriveC => "C:\\".into(),
            Self::DvdDrive => "D:\\".into(),
            Self::WindowsDir => "C:\\Windows".into(),
            Self::System32Dir => "C:\\Windows\\System32".into(),
            Self::UsersDir => {
                if nt5 {
                    "C:\\Documents and Settings".into()
                } else {
                    "C:\\Users".into()
                }
            }
            Self::UserHome => {
                if nt5 {
                    format!("C:\\Documents and Settings\\{user}")
                } else {
                    format!("C:\\Users\\{user}")
                }
            }
            Self::Documents => {
                if nt5 {
                    format!("C:\\Documents and Settings\\{user}\\My Documents")
                } else {
                    format!("C:\\Users\\{user}\\Documents")
                }
            }
            Self::Desktop => {
                if nt5 {
                    format!("C:\\Documents and Settings\\{user}\\Desktop")
                } else {
                    format!("C:\\Users\\{user}\\Desktop")
                }
            }
            Self::Downloads => format!("C:\\Users\\{user}\\Downloads"),
            Self::RecentPlaces => format!("C:\\Users\\{user}\\Links"),
            Self::Music => format!("C:\\Users\\{user}\\Music"),
            Self::Pictures => {
                if nt5 {
                    format!("C:\\Documents and Settings\\{user}\\My Documents\\My Pictures")
                } else {
                    format!("C:\\Users\\{user}\\Pictures")
                }
            }
            Self::Videos => format!("C:\\Users\\{user}\\Videos"),
            Self::Homegroup => "Homegroup".into(),
            Self::OneDrive => format!("C:\\Users\\{user}\\OneDrive"),
            Self::ControlPanel => "Control Panel".into(),
            Self::RecycleBin => "Recycle Bin".into(),
            Self::Network => self.display_title(edition, user),
        }
    }

    fn breadcrumbs(self, edition: WindowsEdition, user: &str) -> Vec<(String, ExplorerLocation)> {
        let comp = Self::Computer.display_title(edition, user);
        match self {
            Self::Computer => vec![(comp, Self::Computer)],
            Self::DriveC => vec![(comp, Self::Computer), ("Local Disk (C:)".into(), Self::DriveC)],
            Self::DvdDrive => vec![(comp, Self::Computer), ("DVD RW Drive (D:)".into(), Self::DvdDrive)],
            Self::WindowsDir => vec![
                (comp, Self::Computer),
                ("Local Disk (C:)".into(), Self::DriveC),
                ("Windows".into(), Self::WindowsDir),
            ],
            Self::System32Dir => vec![
                (comp, Self::Computer),
                ("Local Disk (C:)".into(), Self::DriveC),
                ("Windows".into(), Self::WindowsDir),
                ("System32".into(), Self::System32Dir),
            ],
            Self::UsersDir => vec![
                (comp, Self::Computer),
                ("Local Disk (C:)".into(), Self::DriveC),
                (Self::UsersDir.display_title(edition, user), Self::UsersDir),
            ],
            Self::UserHome => vec![
                (comp, Self::Computer),
                ("Local Disk (C:)".into(), Self::DriveC),
                (Self::UsersDir.display_title(edition, user), Self::UsersDir),
                (user.to_string(), Self::UserHome),
            ],
            Self::Documents => vec![("Libraries".into(), Self::Documents), (self.display_title(edition, user), Self::Documents)],
            Self::Desktop => vec![(comp, Self::Computer), ("Desktop".into(), Self::Desktop)],
            Self::Downloads => vec![(comp, Self::Computer), ("Downloads".into(), Self::Downloads)],
            Self::RecentPlaces => vec![("Favorites".into(), Self::RecentPlaces), ("Recent Places".into(), Self::RecentPlaces)],
            Self::Music => vec![("Libraries".into(), Self::Music), (self.display_title(edition, user), Self::Music)],
            Self::Pictures => vec![("Libraries".into(), Self::Pictures), (self.display_title(edition, user), Self::Pictures)],
            Self::Videos => vec![("Libraries".into(), Self::Videos), ("Videos".into(), Self::Videos)],
            Self::Homegroup => vec![("Homegroup".into(), Self::Homegroup)],
            Self::OneDrive => vec![("OneDrive".into(), Self::OneDrive)],
            Self::ControlPanel => vec![("Control Panel".into(), Self::ControlPanel), ("All Control Panel Items".into(), Self::ControlPanel)],
            Self::RecycleBin => vec![("Recycle Bin".into(), Self::RecycleBin)],
            Self::Network => vec![(self.display_title(edition, user), Self::Network)],
        }
    }

    fn parent(self) -> Option<ExplorerLocation> {
        match self {
            Self::Computer => None,
            Self::DriveC
            | Self::DvdDrive
            | Self::Documents
            | Self::Desktop
            | Self::Downloads
            | Self::RecentPlaces
            | Self::Music
            | Self::Pictures
            | Self::Videos
            | Self::Homegroup
            | Self::OneDrive
            | Self::ControlPanel
            | Self::RecycleBin
            | Self::Network => Some(Self::Computer),
            Self::WindowsDir | Self::UsersDir => Some(Self::DriveC),
            Self::System32Dir => Some(Self::WindowsDir),
            Self::UserHome => Some(Self::UsersDir),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExplorerViewMode {
    Tiles,
    Icons,
    Details,
}

#[derive(Clone, Debug)]
struct ExplorerState {
    location: ExplorerLocation,
    history: Vec<ExplorerLocation>,
    history_idx: usize,
    selected_item: Option<usize>,
    show_folders_pane: bool,
    show_menu_bar: bool,
    nav_collapsed: BTreeSet<&'static str>,
    active_ribbon_tab: usize,
    ribbon_expanded: bool,
    view_mode: ExplorerViewMode,
    sort_by: &'static str,
    tab_count: usize,
}

impl ExplorerState {
    fn new(initial: ExplorerLocation, show_folders_pane: bool) -> Self {
        Self {
            location: initial,
            history: vec![initial],
            history_idx: 0,
            selected_item: None,
            show_folders_pane,
            show_menu_bar: false,
            nav_collapsed: BTreeSet::new(),
            active_ribbon_tab: 1, // Home
            ribbon_expanded: false,
            view_mode: ExplorerViewMode::Tiles,
            sort_by: "Name",
            tab_count: 1,
        }
    }

    fn navigate(&mut self, loc: ExplorerLocation) {
        if self.location == loc {
            return;
        }
        self.history.truncate(self.history_idx + 1);
        self.history.push(loc);
        self.history_idx = self.history.len() - 1;
        self.location = loc;
        self.selected_item = None;
    }

    fn can_go_back(&self) -> bool {
        self.history_idx > 0
    }

    fn can_go_forward(&self) -> bool {
        self.history_idx + 1 < self.history.len()
    }

    fn go_back(&mut self) -> bool {
        if self.can_go_back() {
            self.history_idx -= 1;
            self.location = self.history[self.history_idx];
            self.selected_item = None;
            true
        } else {
            false
        }
    }

    fn go_forward(&mut self) -> bool {
        if self.can_go_forward() {
            self.history_idx += 1;
            self.location = self.history[self.history_idx];
            self.selected_item = None;
            true
        } else {
            false
        }
    }

    fn go_up(&mut self) -> bool {
        if let Some(p) = self.location.parent() {
            self.navigate(p);
            true
        } else {
            false
        }
    }
}

#[derive(Clone, Debug)]
struct ProgmanState {
    active_group: usize, // 0=Main, 1=Accessories, 2=Games, 3=StartUp
    selected_icon: Option<usize>,
}

impl Default for ProgmanState {
    fn default() -> Self {
        Self { active_group: 0, selected_icon: None }
    }
}

/// Exact 2-row, 28-color Windows MS Paint palette (matching XP `mspaint.exe`).
const PAINT_PALETTE_28: [(u8, u8, u8); 28] = [
    // Top row (14 colors)
    (0, 0, 0),
    (128, 128, 128),
    (128, 0, 0),
    (128, 128, 0),
    (0, 128, 0),
    (0, 128, 128),
    (0, 0, 128),
    (128, 0, 128),
    (128, 128, 64),
    (0, 64, 64),
    (0, 128, 255),
    (0, 64, 128),
    (128, 0, 255),
    (128, 64, 0),
    // Bottom row (14 colors)
    (255, 255, 255),
    (192, 192, 192),
    (255, 0, 0),
    (255, 255, 0),
    (0, 255, 0),
    (0, 255, 255),
    (0, 0, 255),
    (255, 0, 255),
    (255, 255, 128),
    (0, 255, 128),
    (128, 255, 255),
    (128, 128, 255),
    (255, 0, 128),
    (255, 128, 64),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaintTool {
    FreeSelect = 0,
    Select = 1,
    Eraser = 2,
    Fill = 3,
    PickColor = 4,
    Magnifier = 5,
    Pencil = 6,
    Brush = 7,
    Airbrush = 8,
    Text = 9,
    Line = 10,
    Curve = 11,
    Rect = 12,
    Polygon = 13,
    Ellipse = 14,
    RoundedRect = 15,
}

impl PaintTool {
    fn from_index(i: usize) -> Self {
        match i {
            0 => Self::FreeSelect,
            1 => Self::Select,
            2 => Self::Eraser,
            3 => Self::Fill,
            4 => Self::PickColor,
            5 => Self::Magnifier,
            6 => Self::Pencil,
            7 => Self::Brush,
            8 => Self::Airbrush,
            9 => Self::Text,
            10 => Self::Line,
            11 => Self::Curve,
            12 => Self::Rect,
            13 => Self::Polygon,
            14 => Self::Ellipse,
            _ => Self::RoundedRect,
        }
    }
}

#[derive(Clone, Debug)]
struct PaintState {
    canvas_w: u32,
    canvas_h: u32,
    /// Packed RGBA little-endian pixels (`u32::from_le_bytes([r, g, b, 255])`).
    canvas: Vec<u32>,
    tool: PaintTool,
    fg_color: Rgba8,
    bg_color: Rgba8,
    brush_size: i32,
    last_pt: Option<(i32, i32)>,
    shape_start: Option<(i32, i32)>,
    shape_cur: Option<(i32, i32)>,
    cursor_pos: Option<(i32, i32)>,
}

impl PaintState {
    fn new(w: u32, h: u32) -> Self {
        let white = u32::from_le_bytes([255, 255, 255, 255]);
        Self {
            canvas_w: w,
            canvas_h: h,
            canvas: vec![white; (w as usize) * (h as usize)],
            tool: PaintTool::Pencil,
            fg_color: Rgba8::new(0, 0, 0, 255),
            bg_color: Rgba8::new(255, 255, 255, 255),
            brush_size: 3,
            last_pt: None,
            shape_start: None,
            shape_cur: None,
            cursor_pos: None,
        }
    }

    #[inline]
    fn pack(c: Rgba8) -> u32 {
        u32::from_le_bytes([c.r, c.g, c.b, 255])
    }

    #[inline]
    fn set_px(&mut self, x: i32, y: i32, c: Rgba8) {
        if x >= 0 && y >= 0 && (x as u32) < self.canvas_w && (y as u32) < self.canvas_h {
            let idx = (y as u32 * self.canvas_w + x as u32) as usize;
            self.canvas[idx] = Self::pack(c);
        }
    }

    #[inline]
    fn get_px(&self, x: i32, y: i32) -> Option<Rgba8> {
        if x >= 0 && y >= 0 && (x as u32) < self.canvas_w && (y as u32) < self.canvas_h {
            let b = self.canvas[(y as u32 * self.canvas_w + x as u32) as usize].to_le_bytes();
            Some(Rgba8::new(b[0], b[1], b[2], 255))
        } else {
            None
        }
    }

    fn draw_disc(&mut self, cx: i32, cy: i32, radius: i32, c: Rgba8) {
        let r = radius.max(0);
        let r2 = r * r;
        for dy in -r..=r {
            for dx in -r..=r {
                if dx * dx + dy * dy <= r2 {
                    self.set_px(cx + dx, cy + dy, c);
                }
            }
        }
    }

    fn draw_square(&mut self, cx: i32, cy: i32, half: i32, c: Rgba8) {
        for dy in -half..=half {
            for dx in -half..=half {
                self.set_px(cx + dx, cy + dy, c);
            }
        }
    }

    fn draw_line(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, radius: i32, square: bool, c: Rgba8) {
        let mut x = x0;
        let mut y = y0;
        let dx = (x1 - x0).abs();
        let dy = -(y1 - y0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;
        loop {
            if square {
                self.draw_square(x, y, radius, c);
            } else if radius <= 0 {
                self.set_px(x, y, c);
            } else {
                self.draw_disc(x, y, radius, c);
            }
            if x == x1 && y == y1 {
                break;
            }
            let e2 = 2 * err;
            if e2 >= dy {
                err += dy;
                x += sx;
            }
            if e2 <= dx {
                err += dx;
                y += sy;
            }
        }
    }

    fn draw_rect_outline(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, c: Rgba8) {
        let (lx, rx) = (x0.min(x1), x0.max(x1));
        let (ty, by) = (y0.min(y1), y0.max(y1));
        for x in lx..=rx {
            self.set_px(x, ty, c);
            self.set_px(x, by, c);
        }
        for y in ty..=by {
            self.set_px(lx, y, c);
            self.set_px(rx, y, c);
        }
    }

    fn draw_ellipse_outline(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, c: Rgba8) {
        let cx = (x0 + x1) as f32 * 0.5;
        let cy = (y0 + y1) as f32 * 0.5;
        let rx = ((x1 - x0).abs() as f32 * 0.5).max(1.0);
        let ry = ((y1 - y0).abs() as f32 * 0.5).max(1.0);
        let steps = ((rx + ry) * 4.0).clamp(24.0, 720.0) as i32;
        for i in 0..steps {
            let a = (i as f32 / steps as f32) * std::f32::consts::TAU;
            let px = (cx + rx * a.cos()).round() as i32;
            let py = (cy + ry * a.sin()).round() as i32;
            self.set_px(px, py, c);
        }
    }

    fn flood_fill(&mut self, sx: i32, sy: i32, fill: Rgba8) {
        if sx < 0 || sy < 0 || (sx as u32) >= self.canvas_w || (sy as u32) >= self.canvas_h {
            return;
        }
        let target = self.canvas[(sy as u32 * self.canvas_w + sx as u32) as usize];
        let replacement = Self::pack(fill);
        if target == replacement {
            return;
        }
        let w = self.canvas_w as i32;
        let h = self.canvas_h as i32;
        let mut stack = Vec::with_capacity(1024);
        stack.push((sx, sy));
        while let Some((x, y)) = stack.pop() {
            let idx = (y as u32 * self.canvas_w + x as u32) as usize;
            if self.canvas[idx] != target {
                continue;
            }
            self.canvas[idx] = replacement;
            if x > 0 { stack.push((x - 1, y)); }
            if x + 1 < w { stack.push((x + 1, y)); }
            if y > 0 { stack.push((x, y - 1)); }
            if y + 1 < h { stack.push((x, y + 1)); }
        }
    }

    fn begin_stroke(&mut self, cx: i32, cy: i32, right_btn: bool) {
        self.cursor_pos = Some((cx, cy));
        let col = if right_btn { self.bg_color } else { self.fg_color };
        match self.tool {
            PaintTool::Pencil => {
                self.set_px(cx, cy, col);
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Brush => {
                self.draw_disc(cx, cy, self.brush_size, col);
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Airbrush => {
                for i in 0..14 {
                    let h = ((cx.wrapping_mul(73856093) ^ cy.wrapping_mul(19349663) ^ (i * 83492791)) as u32) % 169;
                    let dx = (h % 13) as i32 - 6;
                    let dy = (h / 13) as i32 - 6;
                    if dx * dx + dy * dy <= 36 {
                        self.set_px(cx + dx, cy + dy, col);
                    }
                }
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Eraser => {
                self.draw_square(cx, cy, 4, self.bg_color);
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Fill => {
                self.flood_fill(cx, cy, col);
            }
            PaintTool::PickColor => {
                if let Some(picked) = self.get_px(cx, cy) {
                    if right_btn {
                        self.bg_color = picked;
                    } else {
                        self.fg_color = picked;
                    }
                }
            }
            PaintTool::Line | PaintTool::Curve | PaintTool::Rect | PaintTool::RoundedRect | PaintTool::Ellipse | PaintTool::Polygon => {
                self.shape_start = Some((cx, cy));
                self.shape_cur = Some((cx, cy));
            }
            _ => {
                self.last_pt = Some((cx, cy));
            }
        }
    }

    fn move_stroke(&mut self, cx: i32, cy: i32, right_btn: bool) {
        self.cursor_pos = Some((cx, cy));
        let col = if right_btn { self.bg_color } else { self.fg_color };
        match self.tool {
            PaintTool::Pencil => {
                if let Some((lx, ly)) = self.last_pt {
                    self.draw_line(lx, ly, cx, cy, 0, false, col);
                } else {
                    self.set_px(cx, cy, col);
                }
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Brush => {
                let rad = self.brush_size;
                if let Some((lx, ly)) = self.last_pt {
                    self.draw_line(lx, ly, cx, cy, rad, false, col);
                } else {
                    self.draw_disc(cx, cy, rad, col);
                }
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Airbrush => {
                self.begin_stroke(cx, cy, right_btn);
            }
            PaintTool::Eraser => {
                let bg = self.bg_color;
                if let Some((lx, ly)) = self.last_pt {
                    self.draw_line(lx, ly, cx, cy, 4, true, bg);
                } else {
                    self.draw_square(cx, cy, 4, bg);
                }
                self.last_pt = Some((cx, cy));
            }
            PaintTool::Line | PaintTool::Curve | PaintTool::Rect | PaintTool::RoundedRect | PaintTool::Ellipse | PaintTool::Polygon => {
                self.shape_cur = Some((cx, cy));
            }
            _ => {}
        }
    }

    fn end_stroke(&mut self, right_btn: bool) {
        let col = if right_btn { self.bg_color } else { self.fg_color };
        if let (Some((x0, y0)), Some((x1, y1))) = (self.shape_start.take(), self.shape_cur.take()) {
            match self.tool {
                PaintTool::Line | PaintTool::Curve => self.draw_line(x0, y0, x1, y1, 0, false, col),
                PaintTool::Rect | PaintTool::RoundedRect | PaintTool::Polygon => {
                    self.draw_rect_outline(x0, y0, x1, y1, col);
                }
                PaintTool::Ellipse => self.draw_ellipse_outline(x0, y0, x1, y1, col),
                _ => {}
            }
        }
        self.last_pt = None;
    }

    #[cfg(test)]
    fn non_white_pixel_count(&self) -> usize {
        let white = u32::from_le_bytes([255, 255, 255, 255]);
        self.canvas.iter().filter(|&&p| p != white).count()
    }
}

#[derive(Clone, Debug)]
struct CalcState {
    display: String,
    accumulator: f64,
    pending_op: Option<char>,
    entering_new: bool,
    memory: f64,
    error: bool,
}

impl CalcState {
    fn new() -> Self {
        Self {
            display: "0.".to_string(),
            accumulator: 0.0,
            pending_op: None,
            entering_new: true,
            memory: 0.0,
            error: false,
        }
    }

    fn current_value(&self) -> f64 {
        self.display.trim_end_matches('.').parse::<f64>().unwrap_or(0.0)
    }

    fn format_value(v: f64) -> String {
        if !v.is_finite() {
            return "Cannot divide by zero.".to_string();
        }
        let v = if v == 0.0 { 0.0 } else { v };
        if v.fract() == 0.0 && v.abs() < 1e15 {
            format!("{}.", v as i64)
        } else {
            let s = format!("{:.10}", v);
            let trimmed = s.trim_end_matches('0');
            if trimmed.ends_with('.') {
                trimmed.to_string()
            } else {
                trimmed.to_string()
            }
        }
    }

    fn apply_op(a: f64, b: f64, op: char) -> Result<f64, &'static str> {
        match op {
            '+' => Ok(a + b),
            '-' => Ok(a - b),
            '*' => Ok(a * b),
            '/' => {
                if b == 0.0 {
                    Err("Cannot divide by zero.")
                } else {
                    Ok(a / b)
                }
            }
            _ => Ok(b),
        }
    }

    fn press(&mut self, key: &str) {
        if key == "C" {
            self.display = "0.".to_string();
            self.accumulator = 0.0;
            self.pending_op = None;
            self.entering_new = true;
            self.error = false;
            return;
        }
        if key == "CE" {
            self.display = "0.".to_string();
            self.entering_new = true;
            self.error = false;
            return;
        }
        if self.error {
            return;
        }
        match key {
            "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" => {
                if self.entering_new {
                    self.display = format!("{key}.");
                    self.entering_new = false;
                } else if self.display.ends_with('.') && !self.display[..self.display.len() - 1].contains('.') {
                    let mut base = self.display.trim_end_matches('.').to_string();
                    if base == "0" {
                        base.clear();
                    }
                    if base.len() < 16 {
                        base.push_str(key);
                    }
                    self.display = format!("{base}.");
                } else if self.display.len() < 17 {
                    self.display.push_str(key);
                }
            }
            "." => {
                if self.entering_new {
                    self.display = "0.".to_string();
                    self.entering_new = false;
                } else if !self.display.contains('.') {
                    self.display.push('.');
                } else if self.display.ends_with('.') {
                    // Ready for fractional digits: mark by keeping trailing '.' and inserting next digit after it
                    // Strip nothing; next digit branch checks if there's an explicit decimal.
                    // Represent explicit decimal entry by appending nothing; handle via helper:
                }
            }
            "Backspace" => {
                if !self.entering_new {
                    let mut s = self.display.trim_end_matches('.').to_string();
                    s.pop();
                    if s.is_empty() || s == "-" {
                        self.display = "0.".to_string();
                        self.entering_new = true;
                    } else if s.contains('.') {
                        self.display = s;
                    } else {
                        self.display = format!("{s}.");
                    }
                }
            }
            "+/-" => {
                let v = -self.current_value();
                self.display = Self::format_value(v);
            }
            "sqrt" => {
                let v = self.current_value();
                if v < 0.0 {
                    self.display = "Invalid input for function.".to_string();
                    self.error = true;
                } else {
                    self.display = Self::format_value(v.sqrt());
                    self.entering_new = true;
                }
            }
            "1/x" => {
                let v = self.current_value();
                if v == 0.0 {
                    self.display = "Cannot divide by zero.".to_string();
                    self.error = true;
                } else {
                    self.display = Self::format_value(1.0 / v);
                    self.entering_new = true;
                }
            }
            "%" => {
                let cur = self.current_value();
                let res = self.accumulator * (cur / 100.0);
                self.display = Self::format_value(res);
                self.entering_new = true;
            }
            "+" | "-" | "*" | "/" => {
                let op = key.chars().next().unwrap();
                let cur = self.current_value();
                if let Some(prev) = self.pending_op {
                    if !self.entering_new {
                        match Self::apply_op(self.accumulator, cur, prev) {
                            Ok(v) => {
                                self.accumulator = v;
                                self.display = Self::format_value(v);
                            }
                            Err(msg) => {
                                self.display = msg.to_string();
                                self.error = true;
                                return;
                            }
                        }
                    }
                } else {
                    self.accumulator = cur;
                }
                self.pending_op = Some(op);
                self.entering_new = true;
            }
            "=" => {
                if let Some(op) = self.pending_op.take() {
                    let cur = self.current_value();
                    match Self::apply_op(self.accumulator, cur, op) {
                        Ok(v) => {
                            self.accumulator = v;
                            self.display = Self::format_value(v);
                        }
                        Err(msg) => {
                            self.display = msg.to_string();
                            self.error = true;
                        }
                    }
                }
                self.entering_new = true;
            }
            "MC" => self.memory = 0.0,
            "MR" => {
                self.display = Self::format_value(self.memory);
                self.entering_new = true;
            }
            "MS" => {
                self.memory = self.current_value();
                self.entering_new = true;
            }
            "M+" => {
                self.memory += self.current_value();
                self.entering_new = true;
            }
            _ => {}
        }
    }
}

#[derive(Clone, Debug)]
struct TaskMgrState {
    active_tab: usize, // 0=Applications, 1=Processes, 2=Performance, 3=Networking
    selected_proc: usize,
    show_all_users: bool,
    cpu_history: Vec<u8>,
    pf_history: Vec<u8>,
    net_history: Vec<u8>,
}

impl Default for TaskMgrState {
    fn default() -> Self {
        let cpu_history: Vec<u8> = (0..64)
            .map(|i| {
                let base = 14 + ((i * 7 + (i % 5) * 3) % 18);
                let spike = if i % 17 == 5 { 24 } else if i % 11 == 2 { 12 } else { 0 };
                (base + spike).min(95) as u8
            })
            .collect();
        let pf_history: Vec<u8> = (0..64)
            .map(|i| (26 + ((i / 10) % 4)) as u8)
            .collect();
        let net_history: Vec<u8> = (0..64)
            .map(|i| if i % 13 == 3 { 8 } else if i % 7 == 1 { 3 } else { 1 })
            .collect();
        Self {
            active_tab: 1,
            selected_proc: 0,
            show_all_users: true,
            cpu_history,
            pf_history,
            net_history,
        }
    }
}

struct PowerShellState {
    env: AdminEnv,
    lines: Vec<String>,
    input: String,
}

impl PowerShellState {
    fn new(profile_dir: &str) -> Self {
        let mut env = AdminEnv::new();
        env.cwd = profile_dir.to_string();
        env.vfs.ensure_dir(profile_dir);
        env.vfs.ensure_dir(&format!("{profile_dir}\\Desktop"));
        env.vfs.ensure_dir(&format!("{profile_dir}\\Documents"));
        env.vfs.ensure_dir(&format!("{profile_dir}\\Downloads"));
        env.vfs.write_file(
            &format!("{profile_dir}\\Documents\\notes.txt"),
            b"vibeOS PowerShell Notes\r\n",
        );
        Self {
            env,
            lines: vec![
                "Windows PowerShell".to_string(),
                "Copyright (C) Microsoft Corporation. All rights reserved.".to_string(),
                String::new(),
            ],
            input: String::new(),
        }
    }
}

struct RegeditState {
    app: RegeditApp,
    expanded: BTreeSet<String>,
    selected_value_idx: Option<usize>,
}

impl RegeditState {
    fn new() -> Self {
        let app = RegeditApp::new();
        let mut expanded = BTreeSet::new();
        for p in [
            "HKEY_CURRENT_USER",
            "HKEY_CURRENT_USER\\Software",
            "HKEY_LOCAL_MACHINE",
            "HKEY_LOCAL_MACHINE\\SOFTWARE",
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft",
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT",
        ] {
            expanded.insert(p.to_string());
        }
        Self {
            app,
            expanded,
            selected_value_idx: None,
        }
    }

    fn visible_tree_rows(&self) -> Vec<(String, String, usize, bool, bool)> {
        let mut rows = Vec::new();
        for hive in RegistryHive::ALL {
            let full = hive.full_name().to_string();
            let has_children = self
                .app
                .list_subkeys(&full)
                .map(|v| !v.is_empty())
                .unwrap_or(false);
            let is_exp = self.expanded.contains(&full);
            rows.push((full.clone(), full.clone(), 0, has_children, is_exp));
            if is_exp {
                self.collect_subkeys(&full, 1, &mut rows);
            }
        }
        rows
    }

    fn collect_subkeys(
        &self,
        parent: &str,
        depth: usize,
        rows: &mut Vec<(String, String, usize, bool, bool)>,
    ) {
        if let Ok(subs) = self.app.list_subkeys(parent) {
            for name in subs {
                let full = format!("{parent}\\{name}");
                let has_children = self
                    .app
                    .list_subkeys(&full)
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
                let is_exp = self.expanded.contains(&full);
                rows.push((full.clone(), name, depth, has_children, is_exp));
                if is_exp {
                    self.collect_subkeys(&full, depth + 1, rows);
                }
            }
        }
    }
}

struct WordPadState {
    app: WordPadApp,
    active_format: CharFormat,
    active_align: ParagraphAlign,
}

impl WordPadState {
    fn new() -> Self {
        let mut app = WordPadApp::new();
        app.append_run(
            0,
            "Welcome to WordPad on vibeOS.",
            CharFormat {
                bold: true,
                font_size_pt: 12,
                ..CharFormat::default()
            },
        );
        app.append_run(1, "Type here to edit this rich text document.", CharFormat::default());
        app.dirty = false;
        Self {
            app,
            active_format: CharFormat::default(),
            active_align: ParagraphAlign::Left,
        }
    }
}

struct CharMapState {
    app: CharMapApp,
}

impl CharMapState {
    fn new() -> Self {
        Self {
            app: CharMapApp::new(),
        }
    }
}

struct MsInfo32State {
    app: MsInfo32App,
}

impl MsInfo32State {
    fn new(edition: WindowsEdition, sub: ClassicSubEdition) -> Self {
        let mut app = MsInfo32App::new();
        let (os_name, build_line, _copy) = winver_details(edition, sub);
        app.root.entries = vec![
            MsInfoEntry { item: "OS Name".into(), value: os_name.to_string() },
            MsInfoEntry { item: "Version".into(), value: build_line.to_string() },
            MsInfoEntry { item: "OS Manufacturer".into(), value: "Microsoft Corporation".into() },
            MsInfoEntry { item: "System Name".into(), value: "VIBEOS-PC".into() },
            MsInfoEntry { item: "System Manufacturer".into(), value: "vibeOS Virtual Machine".into() },
            MsInfoEntry { item: "System Type".into(), value: "x64-based PC".into() },
            MsInfoEntry { item: "Processor".into(), value: "vibeCPU x86_64, 3200 Mhz, 4 Core(s)".into() },
            MsInfoEntry { item: "BIOS Version/Date".into(), value: "vibeOS UEFI 2.7, 2026-12-13".into() },
            MsInfoEntry { item: "Windows Directory".into(), value: "C:\\Windows".into() },
            MsInfoEntry { item: "System Directory".into(), value: "C:\\Windows\\System32".into() },
            MsInfoEntry { item: "Installed Physical Memory (RAM)".into(), value: "8.00 GB".into() },
            MsInfoEntry { item: "Available Physical Memory".into(), value: "6.42 GB".into() },
        ];
        Self { app }
    }

    fn flat_categories(&self) -> Vec<(String, usize)> {
        fn walk(cat: &MsInfoCategory, depth: usize, out: &mut Vec<(String, usize)>) {
            out.push((cat.name.clone(), depth));
            for child in &cat.children {
                walk(child, depth + 1, out);
            }
        }
        let mut out = Vec::new();
        walk(&self.app.root, 0, &mut out);
        out
    }
}

struct DxDiagState {
    app: DxDiagApp,
}

impl DxDiagState {
    fn new(edition: WindowsEdition, sub: ClassicSubEdition) -> Self {
        let mut app = DxDiagApp::new();
        let (os_name, build_line, _) = winver_details(edition, sub);
        app.system.operating_system = format!("{os_name} ({build_line})");
        Self { app }
    }
}

struct EventVwrState {
    app: EventViewerApp,
    selected_idx: usize,
}

impl EventVwrState {
    fn new() -> Self {
        Self {
            app: EventViewerApp::new(),
            selected_idx: 0,
        }
    }
}

struct PerfMonState {
    app: PerfMonApp,
    resmon: ResMonApp,
    view_resmon: bool,
    sample_step: u64,
}

impl PerfMonState {
    fn new(view_resmon: bool) -> Self {
        let mut app = PerfMonApp::new(60);
        let _ = app.add_counter(r"\Network Interface(Ethernet)\Bytes Total/sec");
        let mut st = Self {
            app,
            resmon: ResMonApp::new(),
            view_resmon,
            sample_step: 0,
        };
        for _ in 0..32 {
            st.push_live_sample();
        }
        st
    }

    fn push_live_sample(&mut self) {
        let s = self.sample_step;
        self.sample_step = self.sample_step.wrapping_add(1);
        let cpu = (18.0 + ((s * 11 + (s % 7) * 5) % 42) as f64).min(96.0);
        let mem_avail = 6200.0 - ((s * 17) % 480) as f64;
        let disk = (6.0 + ((s * 13 + (s % 5) * 9) % 34) as f64).min(90.0);
        let net = (4.0 + ((s * 7 + (s % 9) * 6) % 28) as f64).min(85.0);
        let _ = self.app.record_sample(r"\Processor(_Total)\% Processor Time", cpu);
        let _ = self.app.record_sample(r"\Memory\Available MBytes", mem_avail);
        let _ = self.app.record_sample(r"\PhysicalDisk(_Total)\% Disk Time", disk);
        let _ = self.app.record_sample(r"\Network Interface(Ethernet)\Bytes Total/sec", net);
    }
}

#[derive(Clone, Debug)]
enum PopupMenuAction {
    NoOp,
    CloseWindow(u32),
    OpenApp(NativeAppKind),
    OpenAllProgramsMenu(i32, i32),
    OpenExplorerAt(ExplorerLocation),
    ExplorerNavigate(u32, ExplorerLocation),
    ExplorerSetView(u32, ExplorerViewMode),
    ExplorerSetSort(u32, &'static str),
    ExplorerToggleFolders(u32),
    ExplorerGoUp(u32),
    ProgmanSelectGroup(u32, usize),
    DesktopRefresh,
}

#[derive(Clone, Debug)]
struct PopupMenuItem {
    label: String,
    shortcut: &'static str,
    separator: bool,
    enabled: bool,
    action: PopupMenuAction,
}

impl PopupMenuItem {
    fn item(label: impl Into<String>, shortcut: &'static str, action: PopupMenuAction) -> Self {
        Self { label: label.into(), shortcut, separator: false, enabled: true, action }
    }
    fn disabled(label: impl Into<String>, shortcut: &'static str) -> Self {
        Self { label: label.into(), shortcut, separator: false, enabled: false, action: PopupMenuAction::NoOp }
    }
    fn sep() -> Self {
        Self { label: String::new(), shortcut: "", separator: true, enabled: false, action: PopupMenuAction::NoOp }
    }
}

#[derive(Clone, Debug)]
struct PopupMenu {
    x: i32,
    y: i32,
    w: i32,
    items: Vec<PopupMenuItem>,
    dark: bool,
    rounded: bool,
    source_win: Option<u32>,
    source_menu_idx: Option<usize>,
}

impl PopupMenu {
    fn height(&self) -> i32 {
        let mut h = 8;
        for it in &self.items {
            h += if it.separator { 9 } else { 24 };
        }
        h
    }

    fn rect(&self) -> DwmRect {
        DwmRect::new(self.x, self.y, self.w, self.height())
    }

    fn item_rect(&self, idx: usize) -> DwmRect {
        let mut y = self.y + 4;
        for (i, it) in self.items.iter().enumerate() {
            let h = if it.separator { 9 } else { 24 };
            if i == idx {
                return DwmRect::new(self.x + 3, y, (self.w - 6).max(1), h);
            }
            y += h;
        }
        DwmRect::new(self.x, self.y, 0, 0)
    }
}

struct NativeWindow {
    id: u32,
    app: NativeAppKind,
    title: String,
    bounds: DwmRect,
    pre_snap_bounds: Option<DwmRect>,
    minimized: bool,
    cmd_lines: Vec<String>,
    cmd_input: String,
    notepad_lines: Vec<String>,
    explorer: ExplorerState,
    progman: ProgmanState,
    paint: PaintState,
    calc: CalcState,
    taskmgr: TaskMgrState,
    run_input: String,
    run_error: Option<String>,
    msdos_selected: Option<usize>,
    msdos_drive: char,
    ps: Option<Box<PowerShellState>>,
    regedit: Option<Box<RegeditState>>,
    wordpad: Option<Box<WordPadState>>,
    charmap: Option<Box<CharMapState>>,
    msinfo32: Option<Box<MsInfo32State>>,
    dxdiag: Option<Box<DxDiagState>>,
    eventvwr: Option<Box<EventVwrState>>,
    perfmon: Option<Box<PerfMonState>>,
}

enum ShellHost {
    Modern {
        tray: ShellTrayHost,
        start: StartHotController,
        desktop: DesktopHostState,
    },
    Classic {
        host: ClassicExplorerHost,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum FontStyle {
    UiRegular,
    UiBold,
    UiBoldItalic,
    Mono,
    ClassicRegular,
    ClassicBold,
    ClassicBoldItalic,
    ClassicMono,
    TahomaRegular,
    TahomaBold,
    TahomaBoldItalic,
    MonoClassic,
    SegoeMdl2,
    SegoeFluentIcons,
    Marlett,
}

impl FontStyle {
    fn is_aliased(self) -> bool {
        matches!(
            self,
            Self::ClassicRegular
                | Self::ClassicBold
                | Self::ClassicBoldItalic
                | Self::ClassicMono
        )
    }
}

fn is_classic_edition(edition: WindowsEdition) -> bool {
    matches!(
        edition,
        WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
    )
}

fn edition_ui_regular(edition: WindowsEdition) -> FontStyle {
    if is_classic_edition(edition) {
        FontStyle::ClassicRegular
    } else if edition == WindowsEdition::WinXp {
        FontStyle::TahomaRegular
    } else {
        FontStyle::UiRegular
    }
}

fn edition_ui_bold(edition: WindowsEdition) -> FontStyle {
    if is_classic_edition(edition) {
        FontStyle::ClassicBold
    } else if edition == WindowsEdition::WinXp {
        FontStyle::TahomaBold
    } else {
        FontStyle::UiBold
    }
}

fn edition_ui_bold_italic(edition: WindowsEdition) -> FontStyle {
    if is_classic_edition(edition) {
        FontStyle::ClassicBoldItalic
    } else if edition == WindowsEdition::WinXp {
        FontStyle::TahomaBoldItalic
    } else {
        FontStyle::UiBoldItalic
    }
}

fn edition_mono(edition: WindowsEdition) -> FontStyle {
    if is_classic_edition(edition) {
        FontStyle::ClassicMono
    } else if edition == WindowsEdition::WinXp {
        FontStyle::MonoClassic
    } else {
        FontStyle::Mono
    }
}

fn edition_ui_px(edition: WindowsEdition) -> f32 {
    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => 11.0,
        _ => 12.0,
    }
}

struct CachedGlyph {
    w: i32,
    h: i32,
    left: i32,
    top: i32,
    advance: f32,
    cov: Vec<u8>,
}

#[derive(Default)]
struct FtFontCache {
    faces: HashMap<FontStyle, i32>,
    metrics: HashMap<(i32, u32), (f32, f32)>,
    glyphs: HashMap<(i32, u32, u32), Option<Arc<CachedGlyph>>>,
}

static FT_CACHE: OnceLock<Mutex<FtFontCache>> = OnceLock::new();

fn resolve_font_path(style: FontStyle) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let win_fonts = home.as_ref().map(|h| h.join(".cache/vibebox/fonts"));
    let pub_fonts = find_public_dir().map(|p| p.join("fonts"));

    let mut candidates: Vec<PathBuf> = Vec::new();
    match style {
        FontStyle::UiRegular => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("segoeui.ttf"));
                candidates.push(wf.join("tahoma.ttf"));
            }
            if let Some(ref pf) = pub_fonts {
                candidates.push(pf.join("open-sans/open-sans-latin-400-normal.woff2"));
                candidates.push(pf.join("noto-sans/noto-sans-latin-400-normal.woff2"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"));
        }
        FontStyle::UiBold => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("segoeuib.ttf"));
                candidates.push(wf.join("tahomabd.ttf"));
            }
            if let Some(ref pf) = pub_fonts {
                candidates.push(pf.join("open-sans/open-sans-latin-700-normal.woff2"));
                candidates.push(pf.join("noto-sans/noto-sans-latin-700-normal.woff2"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::UiBoldItalic => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("segoeuiz.ttf"));
                candidates.push(wf.join("segoeuib.ttf"));
                candidates.push(wf.join("tahomabd.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::ClassicRegular => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahoma.ttf"));
                candidates.push(wf.join("micross.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"));
        }
        FontStyle::ClassicBold => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahomabd.ttf"));
                candidates.push(wf.join("tahoma.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::ClassicBoldItalic => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahomabd.ttf"));
                candidates.push(wf.join("tahoma.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::ClassicMono => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("lucon.ttf"));
                candidates.push(wf.join("consola.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"));
        }
        FontStyle::TahomaRegular => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahoma.ttf"));
                candidates.push(wf.join("micross.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"));
        }
        FontStyle::TahomaBold => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahomabd.ttf"));
                candidates.push(wf.join("tahoma.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::TahomaBoldItalic => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("framdit.ttf"));
                candidates.push(wf.join("trebucbi.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-BoldOblique.ttf"));
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahomabd.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::Mono => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("consola.ttf"));
                candidates.push(wf.join("lucon.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"));
            if let Some(ref pf) = pub_fonts {
                candidates.push(pf.join("noto-sans-mono/noto-sans-mono-latin-400-normal.woff2"));
                candidates.push(pf.join("inconsolata/inconsolata-latin-400-normal.woff2"));
            }
        }
        FontStyle::MonoClassic => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("lucon.ttf"));
                candidates.push(wf.join("consola.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"));
        }
        FontStyle::SegoeMdl2 => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("segmdl2.ttf"));
                candidates.push(wf.join("SegoeIcons.ttf"));
            }
        }
        FontStyle::SegoeFluentIcons => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("SegoeIcons.ttf"));
                candidates.push(wf.join("segmdl2.ttf"));
            }
        }
        FontStyle::Marlett => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("marlett.ttf"));
            }
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn ft_face(style: FontStyle) -> i32 {
    let cache = FT_CACHE.get_or_init(|| Mutex::new(FtFontCache::default()));
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(&f) = guard.faces.get(&style) {
        return f;
    }
    let face = resolve_font_path(style)
        .and_then(|p| CString::new(p.to_string_lossy().as_bytes()).ok())
        .map(|cs| crate::native::with_engine_lock(|| unsafe { vhc_font_open(cs.as_ptr()) }))
        .unwrap_or(-1);
    guard.faces.insert(style, face);
    face
}

fn ft_metrics(face: i32, px: f32) -> (f32, f32) {
    if face < 0 {
        return (px * 0.8, px * 0.2);
    }
    let key = (face, (px * 4.0).round() as u32);
    let cache = FT_CACHE.get_or_init(|| Mutex::new(FtFontCache::default()));
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(&m) = guard.metrics.get(&key) {
        return m;
    }
    let (mut asc, mut desc) = (px * 0.8, px * 0.2);
    crate::native::with_engine_lock(|| unsafe {
        vhc_font_metrics(face, px, &mut asc, &mut desc);
    });
    guard.metrics.insert(key, (asc, desc));
    (asc, desc)
}

fn ft_glyph(face: i32, px: f32, cp: u32) -> Option<Arc<CachedGlyph>> {
    if face < 0 {
        return None;
    }
    let key = (face, (px * 4.0).round() as u32, cp);
    let cache = FT_CACHE.get_or_init(|| Mutex::new(FtFontCache::default()));
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(g) = guard.glyphs.get(&key) {
        return g.clone();
    }
    let g = crate::native::with_engine_lock(|| {
        let (mut w, mut h, mut pitch, mut left, mut top, mut adv) = (0, 0, 0, 0, 0, 0f32);
        let p = unsafe {
            vhc_glyph(face, px, cp, &mut w, &mut h, &mut pitch, &mut left, &mut top, &mut adv)
        };
        if p.is_null() {
            None
        } else {
            let mut cov = vec![0u8; (w.max(0) as usize) * (h.max(0) as usize)];
            for y in 0..h {
                let row = unsafe { std::slice::from_raw_parts(p.offset((y * pitch) as isize), w as usize) };
                cov[(y * w) as usize..((y + 1) * w) as usize].copy_from_slice(row);
            }
            Some(Arc::new(CachedGlyph { w, h, left, top, advance: adv, cov }))
        }
    });
    guard.glyphs.insert(key, g.clone());
    g
}

fn measure_text_ft(style: FontStyle, px: f32, text: &str) -> (f32, f32, f32) {
    let face = ft_face(style);
    let (asc, desc) = ft_metrics(face, px);
    let mut w = 0.0f32;
    for ch in text.chars() {
        if let Some(g) = ft_glyph(face, px, ch as u32) {
            w += g.advance;
        } else {
            w += px * 0.45;
        }
    }
    (w, asc, desc)
}

/// Draws FreeType text where `y` is the top of the text box.
/// Classic styles use crisp 1-bit aliased thresholding (`cov >= 128 ? 255 : 0`) to match GDI bitmap/aliased text.
fn draw_text_ft_rgba_slice(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    style: FontStyle,
    px: f32,
    text: &str,
    col: Rgba8,
    max_x: i32,
) {
    let face = ft_face(style);
    if face < 0 || width == 0 || height == 0 {
        return;
    }
    let aliased = style.is_aliased();
    let (asc, _) = ft_metrics(face, px);
    let baseline = y as f32 + asc;
    let mut pen = x as f32;
    let w_i32 = width as i32;
    let h_i32 = height as i32;
    for ch in text.chars() {
        let Some(g) = ft_glyph(face, px, ch as u32) else {
            pen += px * 0.45;
            continue;
        };
        if pen.round() as i32 + g.left + g.w > max_x && pen > x as f32 {
            break;
        }
        let gx = pen.round() as i32 + g.left;
        let gy = baseline.round() as i32 - g.top;
        for yy in 0..g.h {
            let py = gy + yy;
            if py < 0 || py >= h_i32 {
                continue;
            }
            let row_off = (py as usize) * (width as usize) * 4;
            for xx in 0..g.w {
                let px_x = gx + xx;
                if px_x < 0 || px_x >= max_x || px_x >= w_i32 {
                    continue;
                }
                let raw_cov = g.cov[(yy * g.w + xx) as usize];
                let cov = if aliased {
                    if raw_cov >= 128 { 255 } else { 0 }
                } else {
                    raw_cov
                };
                if cov != 0 {
                    let a = ((cov as u32 * col.a as u32 + 127) / 255) as u32;
                    if a > 0 {
                        let o = row_off + (px_x as usize) * 4;
                        if o + 3 < pixels.len() {
                            let inv = 255 - a;
                            pixels[o] = ((col.r as u32 * a + pixels[o] as u32 * inv + 127) / 255) as u8;
                            pixels[o + 1] = ((col.g as u32 * a + pixels[o + 1] as u32 * inv + 127) / 255) as u8;
                            pixels[o + 2] = ((col.b as u32 * a + pixels[o + 2] as u32 * inv + 127) / 255) as u8;
                            pixels[o + 3] = 255;
                        }
                    }
                }
            }
        }
        pen += g.advance;
    }
}

fn draw_text_ft(
    surf: &mut Surface,
    x: i32,
    y: i32,
    style: FontStyle,
    px: f32,
    text: &str,
    col: Rgba8,
    max_x: i32,
) {
    draw_text_ft_rgba_slice(&mut surf.pixels, surf.width, surf.height, x, y, style, px, text, col, max_x);
}

/// Draws text with genuine `comctl32.dll` v6 `DrawShadowText` Gaussian soft shadow halo.
#[allow(clippy::too_many_arguments)]
fn draw_text_shadow_gaussian_ft(
    surf: &mut Surface,
    x: i32,
    y: i32,
    style: FontStyle,
    px: f32,
    text: &str,
    col: Rgba8,
    shadow_params: &DrawShadowTextParams,
    max_x: i32,
) {
    let face = ft_face(style);
    if face < 0 {
        return;
    }
    let (asc, _) = ft_metrics(face, px);
    let baseline = y as f32 + asc;
    let mut pen = x as f32;
    for ch in text.chars() {
        let Some(g) = ft_glyph(face, px, ch as u32) else {
            pen += px * 0.45;
            continue;
        };
        if pen.round() as i32 + g.left + g.w > max_x && pen > x as f32 {
            break;
        }
        let gx = pen.round() as i32 + g.left;
        let gy = baseline.round() as i32 - g.top;
        if g.w > 0 && g.h > 0 {
            shadow_params.blit_glyph_with_shadow(
                surf,
                gx,
                gy,
                &g.cov,
                g.w as usize,
                g.h as usize,
                col,
                max_x,
            );
        }
        pen += g.advance;
    }
}

/// Draws text with a soft 3x3 Gaussian drop shadow (never a harsh opaque offset duplicate).
#[allow(clippy::too_many_arguments)]
fn draw_text_shadow_ft(
    surf: &mut Surface,
    x: i32,
    y: i32,
    style: FontStyle,
    px: f32,
    text: &str,
    col: Rgba8,
    shadow: Rgba8,
    max_x: i32,
) {
    let params = DrawShadowTextParams {
        enabled: shadow.a > 0,
        kernel: ShadowKernelSize::Gaussian3x3,
        primary_offset_x: 0,
        primary_offset_y: 1,
        secondary_offset_x: 1,
        secondary_offset_y: 1,
        secondary_weight: 90,
        shadow_color: Rgba8::new(shadow.r, shadow.g, shadow.b, shadow.a.min(175)),
        intensity_fp8: 272,
    };
    draw_text_shadow_gaussian_ft(surf, x, y, style, px, text, col, &params, max_x);
}

/// Renders a Windows icon-font glyph (Segoe MDL2 Assets / Segoe Fluent Icons / Marlett) centered
/// in `container`, falling back seamlessly to our anti-aliased SDF `UiGlyph` renderer.
#[allow(clippy::too_many_arguments)]
fn draw_icon_glyph_ft_or_sdf(
    surf: &mut Surface,
    style: FontStyle,
    cp: u32,
    fallback: UiGlyph,
    container: DwmRect,
    px: f32,
    stroke: f32,
    col: Rgba8,
) {
    let face = ft_face(style);
    if face >= 0 {
        if let Some(g) = ft_glyph(face, px, cp) {
            if g.w > 0 && g.h > 0 && g.cov.iter().any(|&v| v > 16) {
                let gx = container.x + (container.w - g.w) / 2;
                let gy = container.y + (container.h - g.h) / 2;
                for yy in 0..g.h {
                    let py = gy + yy;
                    if py < 0 || py >= surf.height as i32 {
                        continue;
                    }
                    for xx in 0..g.w {
                        let px_x = gx + xx;
                        if px_x < 0 || px_x >= surf.width as i32 {
                            continue;
                        }
                        let cov = g.cov[(yy * g.w + xx) as usize];
                        if cov != 0 {
                            let a = ((cov as u32 * col.a as u32 + 127) / 255) as u8;
                            if a > 0 {
                                surf.blend_pixel(px_x, py, Rgba8::new(col.r, col.g, col.b, a));
                            }
                        }
                    }
                }
                return;
            }
        }
    }
    draw_ui_glyph_centered(surf, fallback, container, px.round() as i32, stroke, col);
}

#[allow(dead_code)]
fn user_profile_dir(edition: WindowsEdition) -> &'static str {
    match edition {
        WindowsEdition::Win31 | WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => "C:\\WINDOWS",
        WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => "C:\\Documents and Settings\\User",
        _ => "C:\\Users\\User",
    }
}

fn cmd_banner_lines(edition: WindowsEdition) -> Vec<String> {
    match edition {
        WindowsEdition::WinXp => vec![
            "Microsoft Windows XP [Version 5.1.2600]".into(),
            "(C) Copyright 1985-2001 Microsoft Corp.".into(),
            String::new(),
        ],
        WindowsEdition::Win2000 => vec![
            "Microsoft Windows 2000 [Version 5.00.2195]".into(),
            "(C) Copyright 1985-2000 Microsoft Corp.".into(),
            String::new(),
        ],
        WindowsEdition::WinNt4 => vec![
            "Microsoft(R) Windows NT(TM) [Version 4.00.1381]".into(),
            "(C) Copyright 1985-1996 Microsoft Corp.".into(),
            String::new(),
        ],
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => vec![
            format!("Microsoft(R) {}", edition.display_name()),
            "   (C)Copyright Microsoft Corp 1981-1999.".into(),
            String::new(),
        ],
        WindowsEdition::WinVista => vec![
            "Microsoft Windows [Version 6.0.6002]".into(),
            "Copyright (c) 2006 Microsoft Corporation.  All rights reserved.".into(),
            String::new(),
        ],
        WindowsEdition::Win7 => vec![
            "Microsoft Windows [Version 6.1.7601]".into(),
            "Copyright (c) 2009 Microsoft Corporation.  All rights reserved.".into(),
            String::new(),
        ],
        WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
            "Microsoft Windows [Version 6.3.9600]".into(),
            "(c) 2013 Microsoft Corporation. All rights reserved.".into(),
            String::new(),
        ],
        WindowsEdition::Win11 => vec![
            "Microsoft Windows [Version 10.0.22631.4460]".into(),
            "(c) Microsoft Corporation. All rights reserved.".into(),
            String::new(),
        ],
        _ => vec![
            "Microsoft Windows [Version 10.0.19045.5011]".into(),
            "(c) Microsoft Corporation. All rights reserved.".into(),
            String::new(),
        ],
    }
}

fn cmd_ver_line(edition: WindowsEdition) -> String {
    match edition {
        WindowsEdition::WinXp => "Microsoft Windows XP [Version 5.1.2600]".into(),
        WindowsEdition::Win2000 => "Microsoft Windows 2000 [Version 5.00.2195]".into(),
        WindowsEdition::WinNt4 => "Windows NT Version 4.0".into(),
        WindowsEdition::WinVista => "Microsoft Windows [Version 6.0.6002]".into(),
        WindowsEdition::Win7 => "Microsoft Windows [Version 6.1.7601]".into(),
        WindowsEdition::Win8 | WindowsEdition::Win81 => "Microsoft Windows [Version 6.3.9600]".into(),
        WindowsEdition::Win11 => "Microsoft Windows [Version 10.0.22631.4460]".into(),
        _ => "Microsoft Windows [Version 10.0.19045.5011]".into(),
    }
}

/// Native Rust Windows desktop engine powered by `vibe-win` and `vibe-kernel`.
/// Pre-composited 1:1 Windows 7 `aero.msstyles` (`STREAM 971`) caption button sprites
/// (button frame resized cleanly to 26x18 / 44x18 with crisp 96-DPI glyph centered on top).
struct Win7CompositedCaptionButtons {
    min_normal: Option<RgbaSprite>,
    min_hover: Option<RgbaSprite>,
    min_pressed: Option<RgbaSprite>,
    min_inactive: Option<RgbaSprite>,
    max_normal: Option<RgbaSprite>,
    max_hover: Option<RgbaSprite>,
    max_pressed: Option<RgbaSprite>,
    max_inactive: Option<RgbaSprite>,
    restore_normal: Option<RgbaSprite>,
    restore_hover: Option<RgbaSprite>,
    restore_pressed: Option<RgbaSprite>,
    restore_inactive: Option<RgbaSprite>,
    close_normal: Option<RgbaSprite>,
    close_hover: Option<RgbaSprite>,
    close_pressed: Option<RgbaSprite>,
    close_inactive: Option<RgbaSprite>,
}

impl Win7CompositedCaptionButtons {
    /// Crops `STREAM 971`'s transparent outer shadow and redundant top highlight row so the
    /// caption capsule sits flush under the window's top outer border (`y = bounds.y + 1`)
    /// with clean unclipped outer/inner glass borders and zero doubled outline artifacts.
    fn compose_one(
        frame: Option<&RgbaSprite>,
        glyph: Option<&RgbaSprite>,
        dst_w: u32,
        dst_h: u32,
        round_bl: bool,
        round_br: bool,
    ) -> Option<RgbaSprite> {
        let f = frame?;
        let visible = if f.width >= 10 && f.height >= 10 {
            // Skip 2px left/right shadow, 1px top over-bright rim (already drawn by
            // draw_win7_caption_capsule's inner glass specular line at y = bounds.y + 1),
            // and 3px bottom shadow so the button glass aligns flush without white-bar doubling.
            let crop_x = 2u32;
            let crop_y = 1u32;
            let crop_w = (f.width - 4).max(8);
            let crop_h = (f.height - 4).max(8);
            f.crop(crop_x, crop_y, crop_w, crop_h).unwrap_or_else(|| f.clone())
        } else {
            f.clone()
        };

        // Crisp 9-slice preserving 4px left/right, 2px top, and 3px bottom edges pixel-exact 1:1
        // so the glass specular rim and rounded bottom corners never blur.
        let mut out_pixels = vec![0u8; (dst_w * dst_h * 4) as usize];
        let sw = visible.width;
        let sh = visible.height;
        let left_m = 4u32.min(sw / 3).min(dst_w / 3);
        let right_m = 4u32.min(sw / 3).min(dst_w / 3);
        let top_m = 2u32.min(sh / 3).min(dst_h / 3);
        let bot_m = 3u32.min(sh / 3).min(dst_h / 3);

        let src_mid_w = sw.saturating_sub(left_m + right_m).max(1);
        let dst_mid_w = dst_w.saturating_sub(left_m + right_m).max(1);
        let src_mid_h = sh.saturating_sub(top_m + bot_m).max(1);
        let dst_mid_h = dst_h.saturating_sub(top_m + bot_m).max(1);

        for dy in 0..dst_h {
            let sy = if dy < top_m {
                dy
            } else if dy >= dst_h - bot_m {
                sh - (dst_h - dy)
            } else {
                top_m + ((dy - top_m) * src_mid_h) / dst_mid_h
            }
            .min(sh - 1);
            for dx in 0..dst_w {
                // Clip outer corner pixels outside the 3px rounded bottom corners of the capsule
                // so no stray dark pixels poke past the anti-aliased capsule rim.
                if round_bl
                    && ((dx == 0 && dy + 2 >= dst_h) || (dx == 1 && dy + 1 == dst_h))
                {
                    continue;
                }
                if round_br
                    && ((dx + 1 == dst_w && dy + 2 >= dst_h) || (dx + 2 == dst_w && dy + 1 == dst_h))
                {
                    continue;
                }
                let sx = if dx < left_m {
                    dx
                } else if dx >= dst_w - right_m {
                    sw - (dst_w - dx)
                } else {
                    left_m + ((dx - left_m) * src_mid_w) / dst_mid_w
                }
                .min(sw - 1);
                let si = ((sy * sw + sx) * 4) as usize;
                let di = ((dy * dst_w + dx) * 4) as usize;
                let r = visible.pixels[si];
                let g = visible.pixels[si + 1];
                let b = visible.pixels[si + 2];
                let mut a = visible.pixels[si + 3] as u32;
                // Soften the sprite's 1px outer perimeter so it blends smoothly with
                // draw_win7_caption_capsule's single outer hairline and inter-button dividers.
                if dy == 0 {
                    a = (a * 145) / 255;
                } else if dx == 0 || dx + 1 == dst_w || dy + 1 == dst_h {
                    a = (a * 120) / 255;
                }
                out_pixels[di] = r;
                out_pixels[di + 1] = g;
                out_pixels[di + 2] = b;
                out_pixels[di + 3] = a.min(255) as u8;
            }
        }
        let mut out = RgbaSprite {
            width: dst_w,
            height: dst_h,
            pixels: out_pixels,
        };
        if let Some(g) = glyph {
            let gx = (dst_w as i32 - g.width as i32) / 2;
            let gy = (dst_h as i32 - g.height as i32) / 2;
            for sy in 0..g.height {
                let dy = gy + sy as i32;
                if dy < 0 || dy >= dst_h as i32 {
                    continue;
                }
                for sx in 0..g.width {
                    let dx = gx + sx as i32;
                    if dx < 0 || dx >= dst_w as i32 {
                        continue;
                    }
                    let si = ((sy * g.width + sx) * 4) as usize;
                    let sa = g.pixels[si + 3] as u32;
                    if sa == 0 {
                        continue;
                    }
                    let di = ((dy as u32 * dst_w + dx as u32) * 4) as usize;
                    let da = out.pixels[di + 3] as u32;
                    let inv = 255 - sa;
                    let out_a = sa + (da * inv + 127) / 255;
                    if out_a > 0 {
                        let sr = g.pixels[si] as u32;
                        let sg = g.pixels[si + 1] as u32;
                        let sb = g.pixels[si + 2] as u32;
                        let dr = out.pixels[di] as u32;
                        let dg = out.pixels[di + 1] as u32;
                        let db = out.pixels[di + 2] as u32;
                        let premul_r = sr * sa + dr * da * inv / 255;
                        let premul_g = sg * sa + dg * da * inv / 255;
                        let premul_b = sb * sa + db * da * inv / 255;
                        out.pixels[di] = (premul_r / out_a).min(255) as u8;
                        out.pixels[di + 1] = (premul_g / out_a).min(255) as u8;
                        out.pixels[di + 2] = (premul_b / out_a).min(255) as u8;
                        out.pixels[di + 3] = out_a.min(255) as u8;
                    }
                }
            }
        }
        Some(out)
    }

    fn from_sprites(s: &Win7AeroSprites) -> Self {
        let min_f = |idx: usize| s.cap_btn_left_active[idx].as_ref().or(s.cap_btn_active[idx].as_ref());
        let min_in = s.cap_btn_left_inactive[0].as_ref().or(s.cap_btn_inactive[0].as_ref());
        Self {
            min_normal: Self::compose_one(min_f(0), s.glyph_min[0].as_ref(), 26, 18, true, false),
            min_hover: Self::compose_one(min_f(1), s.glyph_min[1].as_ref(), 26, 18, true, false),
            min_pressed: Self::compose_one(min_f(2), s.glyph_min[2].as_ref(), 26, 18, true, false),
            min_inactive: Self::compose_one(min_in, s.glyph_min[3].as_ref(), 26, 18, true, false),
            max_normal: Self::compose_one(s.cap_btn_active[0].as_ref(), s.glyph_max[0].as_ref(), 26, 18, false, false),
            max_hover: Self::compose_one(s.cap_btn_active[1].as_ref(), s.glyph_max[1].as_ref(), 26, 18, false, false),
            max_pressed: Self::compose_one(s.cap_btn_active[2].as_ref(), s.glyph_max[2].as_ref(), 26, 18, false, false),
            max_inactive: Self::compose_one(s.cap_btn_inactive[0].as_ref(), s.glyph_max[3].as_ref(), 26, 18, false, false),
            restore_normal: Self::compose_one(s.cap_btn_active[0].as_ref(), s.glyph_restore[0].as_ref(), 26, 18, false, false),
            restore_hover: Self::compose_one(s.cap_btn_active[1].as_ref(), s.glyph_restore[1].as_ref(), 26, 18, false, false),
            restore_pressed: Self::compose_one(s.cap_btn_active[2].as_ref(), s.glyph_restore[2].as_ref(), 26, 18, false, false),
            restore_inactive: Self::compose_one(s.cap_btn_inactive[0].as_ref(), s.glyph_restore[3].as_ref(), 26, 18, false, false),
            close_normal: Self::compose_one(s.cap_close_active[0].as_ref(), s.glyph_close[0].as_ref(), 44, 18, false, true),
            close_hover: Self::compose_one(s.cap_close_active[1].as_ref(), s.glyph_close[1].as_ref(), 44, 18, false, true),
            close_pressed: Self::compose_one(s.cap_close_active[2].as_ref(), s.glyph_close[2].as_ref(), 44, 18, false, true),
            close_inactive: Self::compose_one(s.cap_close_inactive[0].as_ref(), s.glyph_close[3].as_ref(), 44, 18, false, true),
        }
    }

    fn as_atlas<'a>(&'a self, raw: &'a Win7AeroSprites) -> Win7AeroSpriteAtlas<'a> {
        let sp = |opt: &'a Option<RgbaSprite>| opt.as_ref().map(|r| (r.pixels.as_slice(), r.width, r.height));
        Win7AeroSpriteAtlas {
            min_normal: sp(&self.min_normal),
            min_hover: sp(&self.min_hover),
            min_pressed: sp(&self.min_pressed),
            min_inactive: sp(&self.min_inactive),
            max_normal: sp(&self.max_normal),
            max_hover: sp(&self.max_hover),
            max_pressed: sp(&self.max_pressed),
            max_inactive: sp(&self.max_inactive),
            restore_normal: sp(&self.restore_normal),
            restore_hover: sp(&self.restore_hover),
            restore_pressed: sp(&self.restore_pressed),
            restore_inactive: sp(&self.restore_inactive),
            close_normal: sp(&self.close_normal),
            close_hover: sp(&self.close_hover),
            close_pressed: sp(&self.close_pressed),
            close_inactive: sp(&self.close_inactive),
            start_orb_normal: sp(&raw.start_orb[0]),
            start_orb_hover: sp(&raw.start_orb[1]),
            start_orb_pressed: sp(&raw.start_orb[2]),
        }
    }
}

pub struct NativeWinEngine {
    edition: WindowsEdition,
    sub_edition: ClassicSubEdition,
    width: u32,
    height: u32,
    boot_elapsed: Duration,
    session: NativeWindowsSession,
    multi_user: MultiUserSessionManager,
    registry: NtRegistry,
    objects: NtObjectManager,
    scm: ServiceControlManager,
    kernel: NtFastKernel,
    shell: ShellHost,
    cmd_runtime: CmdRuntime,
    assets: Arc<WindowsAssetPack>,
    win7_sprites: Option<Arc<Win7AeroSprites>>,
    win7_cap_buttons: Option<Win7CompositedCaptionButtons>,
    captured_atlas: Option<CapturedUiAtlas>,
    wallpaper: Surface,
    wallpaper_dirty: bool,
    shortcuts: Vec<DesktopShortcut>,
    start_items: Vec<StartMenuItem>,
    pinned_items: Vec<PinnedTaskItem>,
    windows: Vec<NativeWindow>,
    next_win_id: u32,
    focused_win: Option<u32>,
    popup_menu: Option<PopupMenu>,
    mouse_x: i32,
    mouse_y: i32,
    prev_buttons: u8,
    drag_win: Option<(u32, i32, i32)>,
    paint_drag: Option<(u32, bool)>,
    last_clicked_icon: Option<u32>,
    shift_down: bool,
    alt_down: bool,
    alt_used_combo: bool,
    win_down: bool,
    alt_tab_active: bool,
    alt_tab_idx: usize,
    start_all_programs: bool,
    start_search_query: String,
    start_shutdown_flyout: bool,
    snap_preview_rect: Option<DwmRect>,
    snap_layouts_win: Option<u32>,
    snap_layouts_hover: Option<(SnapLayoutKind, usize)>,
    clock_flyout_open: bool,
    volume_flyout_open: bool,
    network_flyout_open: bool,
    tray_overflow_open: bool,
    volume_pct: u8,
    volume_muted: bool,
    win7_blur_scratch: GaussianBlurScratch,
    host_cursor_active: bool,
    ticks: u64,
}

impl NativeWinEngine {
    pub fn from_preset(title: &str, snapshot: &str) -> Self {
        let edition = edition_from_preset(title, snapshot);
        let sub_edition = classic_sub_edition_from_preset(title, snapshot);
        Self::new_with_sub_edition(edition, sub_edition)
    }

    #[allow(dead_code)]
    pub fn new(edition: WindowsEdition) -> Self {
        Self::new_with_sub_edition(edition, ClassicSubEdition::None)
    }

    pub fn new_with_sub_edition(edition: WindowsEdition, sub_edition: ClassicSubEdition) -> Self {
        let t0 = Instant::now();
        let width = DEFAULT_WIDTH;
        let height = DEFAULT_HEIGHT;

        // 1. Boot the `#![no_std]` NT Kernel Executive (`vibe-kernel`).
        let mut registry = NtRegistry::new();
        let (maj, min, build) = edition.version_tuple();
        let cv_key = r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        registry.create_key(cv_key);
        registry.set_value(cv_key, "ProductName", RegValue::Sz(edition.display_name().into()));
        registry.set_value(cv_key, "CurrentVersion", RegValue::Sz(format!("{maj}.{min}")));
        registry.set_value(cv_key, "CurrentBuildNumber", RegValue::Sz(build.to_string()));
        let objects = NtObjectManager::new();
        let scm = ServiceControlManager::new();
        let kernel = NtFastKernel::new(3_000_000_000, 0, 133_800_000_000_000_000);

        // 2. Boot `vibe-win` native session, multi-user session manager & shell.
        let session = NativeWindowsSession::boot(edition);
        let profile_layout = match edition {
            WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
                ProfileLayout::DocumentsAndSettings
            }
            _ => ProfileLayout::Users,
        };
        let mut multi_user = MultiUserSessionManager::new(profile_layout);
        let _ = multi_user.sam.create_user("User", "", "User", true);
        let _ = multi_user.logon_user_w("User", "", "");
        let active_user = multi_user
            .active_session()
            .map(|s| s.token.username.clone())
            .unwrap_or_else(|| "User".to_string());
        let shell = Self::init_shell(edition, width as i32, height as i32);

        // 3. Configure `cmd.exe` runtime via `CmdRuntime::for_user` with authentic user profile.
        let profile_dir = match edition {
            WindowsEdition::Win31 | WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => {
                "C:\\WINDOWS".to_string()
            }
            WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
                format!("C:\\Documents and Settings\\{active_user}")
            }
            _ => format!("C:\\Users\\{active_user}"),
        };
        let mut cmd_runtime = CmdRuntime::for_user(&active_user, &profile_dir);
        let _ = cmd_runtime.host.fs.write_file(
            &format!("{profile_dir}\\Desktop\\notes.txt"),
            b"Welcome to Windows.\r\n",
        );

        // 4. Load real Windows assets (wallpapers, icons, Aero sprites) & captured UI atlas.
        let assets = WindowsAssetPack::load(edition);
        let (win7_sprites, win7_cap_buttons) = if matches!(edition, WindowsEdition::Win7 | WindowsEdition::WinVista) {
            let sp = load_win7_aero_sprites();
            let caps = Win7CompositedCaptionButtons::from_sprites(&sp);
            (Some(sp), Some(caps))
        } else {
            (None, None)
        };
        let capture_preset = match edition {
            WindowsEdition::WinXp => Some("winxp"),
            WindowsEdition::WinVista | WindowsEdition::Win7 => Some("tiny7"),
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => Some("tiny10"),
            WindowsEdition::Win11 => Some("tiny11"),
            _ => None,
        };
        let captured_atlas = capture_preset.and_then(CapturedUiAtlas::load);
        let wallpaper = build_wallpaper(edition, width, height, &assets);

        let computer_label = match edition {
            WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC",
            WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::WinVista => "Computer",
            _ => "My Computer",
        };
        let (grid_ox, grid_oy, cell_h) = Self::desktop_icon_grid_origin_and_step(edition);
        let shortcuts = if matches!(
            edition,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp
        ) {
            vec![
                DesktopShortcut { id: 1, label: computer_label, app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy, selected: false },
                DesktopShortcut { id: 6, label: "My Documents", app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy + cell_h, selected: false },
                DesktopShortcut { id: 2, label: "Recycle Bin", app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy + cell_h * 2, selected: false },
                DesktopShortcut { id: 7, label: "Internet Explorer", app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy + cell_h * 3, selected: false },
            ]
        } else {
            vec![
                DesktopShortcut { id: 1, label: computer_label, app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy, selected: false },
                DesktopShortcut { id: 2, label: "Recycle Bin", app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy + cell_h, selected: false },
                DesktopShortcut { id: 3, label: "Command Prompt", app: NativeAppKind::CmdPrompt, x: grid_ox, y: grid_oy + cell_h * 2, selected: false },
                DesktopShortcut { id: 4, label: "Notepad", app: NativeAppKind::Notepad, x: grid_ox, y: grid_oy + cell_h * 3, selected: false },
                DesktopShortcut { id: 5, label: "Task Manager", app: NativeAppKind::TaskManager, x: grid_ox, y: grid_oy + cell_h * 4, selected: false },
            ]
        };

        let start_items = vec![
            StartMenuItem {
                label: "Command Prompt",
                subtitle: "Command Processor",
                app: NativeAppKind::CmdPrompt,
            },
            StartMenuItem {
                label: "Notepad",
                subtitle: "Text Editor",
                app: NativeAppKind::Notepad,
            },
            StartMenuItem {
                label: "Paint",
                subtitle: "Create and edit drawings",
                app: NativeAppKind::Paint,
            },
            StartMenuItem {
                label: "Calculator",
                subtitle: "Perform calculations",
                app: NativeAppKind::Calculator,
            },
            StartMenuItem {
                label: if matches!(edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
                    "File Explorer"
                } else {
                    "My Computer"
                },
                subtitle: "Browse files and folders",
                app: NativeAppKind::Explorer,
            },
            StartMenuItem {
                label: "Task Manager",
                subtitle: "View running processes",
                app: NativeAppKind::TaskManager,
            },
        ];

        // Era-exact pinned taskbar / Quick Launch apps:
        // - WinXP: Quick Launch (Show Desktop / Explorer, real IE6, Command Prompt)
        // - Win7: real IE8/9, File Explorer, Notepad (no green Tango ECG!)
        // - Win10: File Explorer, Notepad, Command Prompt, real Win10 Task Manager (no XP IE6!)
        // - Win11: File Explorer, Notepad, Command Prompt, real Win11 Fluent Task Manager (no IE!)
        let pinned_items = match edition {
            WindowsEdition::WinXp => vec![
                PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Explorer },
                PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Browser },
                PinnedTaskItem { app: NativeAppKind::CmdPrompt, icon_kind: PinnedIconKind::Cmd },
            ],
            WindowsEdition::WinVista | WindowsEdition::Win7 => vec![
                PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Browser },
                PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Explorer },
                PinnedTaskItem { app: NativeAppKind::Notepad, icon_kind: PinnedIconKind::Notepad },
            ],
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win11 => vec![
                PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Explorer },
                PinnedTaskItem { app: NativeAppKind::Notepad, icon_kind: PinnedIconKind::Notepad },
                PinnedTaskItem { app: NativeAppKind::CmdPrompt, icon_kind: PinnedIconKind::Cmd },
                PinnedTaskItem { app: NativeAppKind::TaskManager, icon_kind: PinnedIconKind::TaskMgr },
            ],
            _ => Vec::new(),
        };

        let mut engine = Self {
            edition,
            sub_edition,
            width,
            height,
            boot_elapsed: Duration::ZERO,
            session,
            multi_user,
            registry,
            objects,
            scm,
            kernel,
            shell,
            cmd_runtime,
            assets,
            win7_sprites,
            win7_cap_buttons,
            captured_atlas,
            wallpaper,
            wallpaper_dirty: false,
            shortcuts,
            start_items,
            pinned_items,
            windows: Vec::new(),
            next_win_id: 1,
            focused_win: None,
            popup_menu: None,
            mouse_x: (width as i32) / 2,
            mouse_y: (height as i32) / 2,
            prev_buttons: 0,
            drag_win: None,
            paint_drag: None,
            last_clicked_icon: None,
            shift_down: false,
            alt_down: false,
            alt_used_combo: false,
            win_down: false,
            alt_tab_active: false,
            alt_tab_idx: 0,
            start_all_programs: false,
            start_search_query: String::new(),
            start_shutdown_flyout: false,
            snap_preview_rect: None,
            snap_layouts_win: None,
            snap_layouts_hover: None,
            clock_flyout_open: false,
            volume_flyout_open: false,
            network_flyout_open: false,
            tray_overflow_open: false,
            volume_pct: 72,
            volume_muted: false,
            win7_blur_scratch: GaussianBlurScratch::new(),
            host_cursor_active: false,
            ticks: 0,
        };

        if matches!(sub_edition, ClassicSubEdition::Win101 | ClassicSubEdition::Win203) {
            engine.open_app(NativeAppKind::MsDosExecutive);
        } else if edition == WindowsEdition::Win31 {
            engine.open_app(NativeAppKind::ProgramManager);
        }

        engine.boot_elapsed = t0.elapsed();
        engine
    }

    /// Exact desktop icon grid origin `(12, 10)` and `SM_CYICONSPACING = 75` across editions.
    fn desktop_icon_grid_origin_and_step(_edition: WindowsEdition) -> (i32, i32, i32) {
        (12, 10, 75)
    }

    fn desktop_icon_cell_size(_edition: WindowsEdition) -> (i32, i32) {
        (75, 75)
    }

    fn init_shell(edition: WindowsEdition, w: i32, h: i32) -> ShellHost {
        match edition {
            WindowsEdition::WinVista | WindowsEdition::Win7 => {
                let tray = ShellTrayHost::new(ExplorerEdition::Win7, w, h, 96);
                let mut start = StartHotController::new(
                    ExplorerEdition::Win7, w, h, tray.taskbar_height(), tray.start_rect(), 96,
                );
                start.add_pinned_item(1, "Command Prompt", "cmd.exe");
                start.add_pinned_item(2, "Notepad", "notepad.exe");
                start.add_pinned_item(3, "File Explorer", "explorer.exe");
                start.add_pinned_item(4, "Task Manager", "taskmgr.exe");
                let mut desktop = DesktopHostState::new(ExplorerEdition::Win7, w, h, tray.taskbar_height(), 96);
                desktop.add_icon(1, "Computer", 0, 0, 1);
                desktop.add_icon(2, "Recycle Bin", 0, 1, 2);
                ShellHost::Modern { tray, start, desktop }
            }
            WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let tray = ShellTrayHost::new(ExplorerEdition::Win81, w, h, 96);
                let mut start = StartHotController::new(
                    ExplorerEdition::Win81, w, h, tray.taskbar_height(), tray.start_rect(), 96,
                );
                start.add_pinned_item(1, "Command Prompt", "cmd.exe");
                start.add_pinned_item(2, "Notepad", "notepad.exe");
                start.add_pinned_item(3, "File Explorer", "explorer.exe");
                start.add_pinned_item(4, "Task Manager", "taskmgr.exe");
                let desktop = DesktopHostState::new(ExplorerEdition::Win81, w, h, tray.taskbar_height(), 96);
                ShellHost::Modern { tray, start, desktop }
            }
            WindowsEdition::Win10 => {
                let tray = ShellTrayHost::new(ExplorerEdition::Win10, w, h, 96);
                let mut start = StartHotController::new(
                    ExplorerEdition::Win10, w, h, tray.taskbar_height(), tray.start_rect(), 96,
                );
                start.add_pinned_item(1, "Command Prompt", "cmd.exe");
                start.add_pinned_item(2, "Notepad", "notepad.exe");
                start.add_pinned_item(3, "File Explorer", "explorer.exe");
                start.add_pinned_item(4, "Task Manager", "taskmgr.exe");
                let desktop = DesktopHostState::new(ExplorerEdition::Win10, w, h, tray.taskbar_height(), 96);
                ShellHost::Modern { tray, start, desktop }
            }
            WindowsEdition::Win11 => {
                let tray = ShellTrayHost::new(ExplorerEdition::Win11, w, h, 96);
                let mut start = StartHotController::new(
                    ExplorerEdition::Win11, w, h, tray.taskbar_height(), tray.start_rect(), 96,
                );
                start.add_pinned_item(1, "Command Prompt", "cmd.exe");
                start.add_pinned_item(2, "Notepad", "notepad.exe");
                start.add_pinned_item(3, "File Explorer", "explorer.exe");
                start.add_pinned_item(4, "Task Manager", "taskmgr.exe");
                let desktop = DesktopHostState::new(ExplorerEdition::Win11, w, h, tray.taskbar_height(), 96);
                ShellHost::Modern { tray, start, desktop }
            }
            WindowsEdition::Win31 => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::Win31Progman, w, h) },
            WindowsEdition::Win95 => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::Win95, w, h) },
            WindowsEdition::Win98 => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::Win98, w, h) },
            WindowsEdition::WinMe => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::WinMe, w, h) },
            WindowsEdition::WinNt4 => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::WinNt4, w, h) },
            WindowsEdition::Win2000 => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::Win2000, w, h) },
            WindowsEdition::WinXp => ShellHost::Classic { host: ClassicExplorerHost::new(ClassicExplorerEdition::WinXpLuna, w, h) },
        }
    }

    pub fn edition(&self) -> WindowsEdition {
        self.edition
    }

    #[allow(dead_code)]
    pub fn set_host_cursor_active(&mut self, active: bool) {
        self.host_cursor_active = active;
    }

    #[allow(dead_code)]
    pub fn sub_edition(&self) -> ClassicSubEdition {
        self.sub_edition
    }

    #[allow(dead_code)]
    pub fn effective_edition_name(&self) -> &'static str {
        match self.sub_edition {
            ClassicSubEdition::Win101 => "Windows 1.01",
            ClassicSubEdition::Win203 => "Windows 2.03",
            ClassicSubEdition::Win30 => "Windows 3.0",
            ClassicSubEdition::None => self.edition.display_name(),
        }
    }

    #[allow(dead_code)]
    pub fn is_clock_flyout_open(&self) -> bool {
        self.clock_flyout_open
    }

    #[allow(dead_code)]
    pub fn is_volume_flyout_open(&self) -> bool {
        self.volume_flyout_open
    }

    #[allow(dead_code)]
    pub fn is_network_flyout_open(&self) -> bool {
        self.network_flyout_open
    }

    #[allow(dead_code)]
    pub fn is_tray_overflow_open(&self) -> bool {
        self.tray_overflow_open
    }

    #[allow(dead_code)]
    pub fn is_alt_tab_active(&self) -> bool {
        self.alt_tab_active
    }

    fn close_all_tray_flyouts(&mut self) {
        self.clock_flyout_open = false;
        self.volume_flyout_open = false;
        self.network_flyout_open = false;
        self.tray_overflow_open = false;
    }

    #[allow(dead_code)]
    pub fn toggle_clock_flyout(&mut self) -> bool {
        let next = !self.clock_flyout_open;
        self.close_all_tray_flyouts();
        self.clock_flyout_open = next;
        if next {
            self.set_start_menu_open(false);
            self.popup_menu = None;
        }
        self.clock_flyout_open
    }

    #[allow(dead_code)]
    pub fn toggle_volume_flyout(&mut self) -> bool {
        let next = !self.volume_flyout_open;
        self.close_all_tray_flyouts();
        self.volume_flyout_open = next;
        if next {
            self.set_start_menu_open(false);
            self.popup_menu = None;
        }
        self.volume_flyout_open
    }

    #[allow(dead_code)]
    pub fn toggle_network_flyout(&mut self) -> bool {
        let next = !self.network_flyout_open;
        self.close_all_tray_flyouts();
        self.network_flyout_open = next;
        if next {
            self.set_start_menu_open(false);
            self.popup_menu = None;
        }
        self.network_flyout_open
    }

    #[allow(dead_code)]
    pub fn toggle_tray_overflow_flyout(&mut self) -> bool {
        let next = !self.tray_overflow_open;
        self.close_all_tray_flyouts();
        self.tray_overflow_open = next;
        if next {
            self.set_start_menu_open(false);
            self.popup_menu = None;
        }
        self.tray_overflow_open
    }

    pub fn taskbar_clock_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        if th <= 0 {
            return DwmRect::new(0, 0, 0, 0);
        }
        let ty = self.height as i32 - th;
        let right = self.width as i32;
        match self.edition {
            WindowsEdition::Win11 => DwmRect::new(right - 90, ty + 4, 84, th - 8),
            WindowsEdition::Win10 => DwmRect::new(right - 132, ty, 88, th),
            WindowsEdition::Win8 | WindowsEdition::Win81 => DwmRect::new(right - 96, ty, 90, th),
            WindowsEdition::Win7 | WindowsEdition::WinVista => DwmRect::new(right - 98, ty, 84, th),
            WindowsEdition::WinXp => DwmRect::new(right - 64, ty, 62, th),
            _ => DwmRect::new(right - 72, ty + 3, 68, th - 6),
        }
    }

    pub fn taskbar_volume_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        if th <= 0 {
            return DwmRect::new(0, 0, 0, 0);
        }
        let ty = self.height as i32 - th;
        let right = self.width as i32;
        match self.edition {
            WindowsEdition::Win11 => DwmRect::new(right - 160, ty + 8, 66, 32),
            WindowsEdition::Win10 => DwmRect::new(right - 190, ty, 58, th),
            WindowsEdition::Win8 | WindowsEdition::Win81 => DwmRect::new(right - 156, ty, 58, th),
            WindowsEdition::Win7 | WindowsEdition::WinVista => DwmRect::new(right - 154, ty, 54, th),
            WindowsEdition::WinXp => DwmRect::new(right - 112, ty, 48, th),
            _ => DwmRect::new(right - 96, ty + 3, 24, th - 6),
        }
    }

    pub fn taskbar_network_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        if th <= 0 {
            return DwmRect::new(0, 0, 0, 0);
        }
        let ty = self.height as i32 - th;
        let right = self.width as i32;
        match self.edition {
            WindowsEdition::Win11 => DwmRect::new(right - 160, ty + 8, 28, 32),
            WindowsEdition::Win10 => DwmRect::new(right - 190, ty, 24, th),
            WindowsEdition::Win8 | WindowsEdition::Win81 => DwmRect::new(right - 190, ty, 24, th),
            WindowsEdition::Win7 | WindowsEdition::WinVista => DwmRect::new(right - 150, ty, 22, th),
            WindowsEdition::WinXp => DwmRect::new(right - 106, ty, 18, th),
            _ => DwmRect::new(0, 0, 0, 0),
        }
    }

    pub fn taskbar_chevron_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        if th <= 0 {
            return DwmRect::new(0, 0, 0, 0);
        }
        let ty = self.height as i32 - th;
        let right = self.width as i32;
        match self.edition {
            WindowsEdition::Win11 => DwmRect::new(right - 186, ty + 8, 20, 32),
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                DwmRect::new(right - 214, ty, 22, th)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => DwmRect::new(right - 172, ty, 20, th),
            _ => DwmRect::new(0, 0, 0, 0),
        }
    }

    fn supports_aero_snap(&self) -> bool {
        matches!(
            self.edition,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }

    fn snap_target_for_cursor(&self, x: i32, y: i32) -> Option<DwmRect> {
        if !self.supports_aero_snap() {
            return None;
        }
        let w = self.width as i32;
        let work_h = (self.height as i32 - self.taskbar_height()).max(120);
        if x <= 12 {
            Some(DwmRect::new(0, 0, w / 2, work_h))
        } else if x >= w - 12 {
            Some(DwmRect::new(w / 2, 0, w - w / 2, work_h))
        } else if y <= 8 {
            Some(DwmRect::new(0, 0, w, work_h))
        } else {
            None
        }
    }

    fn toggle_maximize_window(&mut self, id: u32) {
        let work_h = (self.height as i32 - self.taskbar_height()).max(120);
        let w_full = self.width as i32;
        if let Some(win) = self.windows.iter_mut().find(|w| w.id == id) {
            if let Some(orig) = win.pre_snap_bounds.take() {
                win.bounds = orig;
            } else {
                win.pre_snap_bounds = Some(win.bounds);
                win.bounds = DwmRect::new(0, 0, w_full, work_h);
            }
        }
    }

    pub fn boot_elapsed(&self) -> Duration {
        self.boot_elapsed
    }

    pub fn native_launches(&self) -> u64 {
        self.session.native_launches()
    }

    #[allow(dead_code)]
    pub fn real_exe_fallbacks(&self) -> u64 {
        self.session.real_exe_fallbacks()
    }

    pub fn dll_count(&self) -> usize {
        self.session.dll_registry().dll_count()
    }

    pub fn is_start_menu_open(&self) -> bool {
        match &self.shell {
            ShellHost::Modern { start, .. } => start.visibility == StartVisibility::Open,
            ShellHost::Classic { host } => host.start_menu_open,
        }
    }

    #[allow(dead_code)]
    pub fn open_window_count(&self) -> usize {
        self.windows.len()
    }

    pub fn toggle_start_menu(&mut self) -> bool {
        match &mut self.shell {
            ShellHost::Modern { start, .. } => start.toggle() == StartVisibility::Open,
            ShellHost::Classic { host } => {
                if self.edition == WindowsEdition::Win31 {
                    false
                } else {
                    host.toggle_start_menu()
                }
            }
        }
    }

    fn set_start_menu_open(&mut self, open: bool) {
        if !open {
            self.start_all_programs = false;
            self.start_search_query.clear();
            self.start_shutdown_flyout = false;
        }
        match &mut self.shell {
            ShellHost::Modern { start, .. } => {
                start.set_visibility(if open { StartVisibility::Open } else { StartVisibility::Closed });
            }
            ShellHost::Classic { host } => {
                host.start_menu_open = open && self.edition != WindowsEdition::Win31;
            }
        }
    }

    fn taskbar_height(&self) -> i32 {
        match self.edition {
            WindowsEdition::Win31 => 0,
            WindowsEdition::Win11 => 48,
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win7 | WindowsEdition::WinVista => 40,
            WindowsEdition::WinXp => 30,
            _ => 28,
        }
    }

    pub fn start_button_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        if th <= 0 {
            return DwmRect::new(0, 0, 0, 0);
        }
        let ty = self.height as i32 - th;
        match self.edition {
            WindowsEdition::Win11 => {
                let group_w = self.win11_center_group_width();
                let x = ((self.width as i32 - group_w) / 2).max(12);
                DwmRect::new(x, ty + 4, 40, 40)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => DwmRect::new(0, ty, 48, th),
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                DwmRect::new(0, ty, WIN7_START_ORB_W, WIN7_START_ORB_H)
            }
            WindowsEdition::WinXp => DwmRect::new(0, ty, 98, th),
            _ => DwmRect::new(2, ty + 4, 54, 22),
        }
    }

    fn win11_center_group_width(&self) -> i32 {
        // Start (40) + gap(6) + Search pill (136) + gap(6) + TaskView(40) + gap(4) + pinned icons * 44
        40 + 6 + 136 + 6 + 40 + 4 + (self.pinned_items.len() as i32) * 44
    }

    fn pinned_taskbar_rects(&self) -> Vec<(PinnedTaskItem, DwmRect)> {
        let th = self.taskbar_height();
        if th <= 0 {
            return Vec::new();
        }
        let ty = self.height as i32 - th;
        let start = self.start_button_rect();
        match self.edition {
            WindowsEdition::Win11 => {
                let mut x = start.x + start.w + 6 + 136 + 6 + 40 + 4;
                self.pinned_items
                    .iter()
                    .map(|&item| {
                        let r = DwmRect::new(x, ty + 4, 40, 40);
                        x += 44;
                        (item, r)
                    })
                    .collect()
            }
            WindowsEdition::Win10 => {
                // Start(48) + SearchBox(232) + TaskView(44)
                let mut x = 48 + 232 + 44 + 4;
                self.pinned_items
                    .iter()
                    .map(|&item| {
                        let r = DwmRect::new(x, ty, 44, th);
                        x += 44;
                        (item, r)
                    })
                    .collect()
            }
            WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let mut x = 52;
                self.pinned_items
                    .iter()
                    .map(|&item| {
                        let r = DwmRect::new(x, ty, 44, th);
                        x += 44;
                        (item, r)
                    })
                    .collect()
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let bar = DwmRect::new(0, ty, self.width as i32, th);
                let tm = compute_win7_taskbar_metrics(bar, self.pinned_items.len());
                self.pinned_items
                    .iter()
                    .copied()
                    .zip(tm.button_rects)
                    .collect()
            }
            WindowsEdition::WinXp => {
                // Quick Launch icons (3 compact 24x24 slots right after Start button)
                let mut x = start.x + start.w + 10;
                self.pinned_items
                    .iter()
                    .take(3)
                    .map(|&item| {
                        let r = DwmRect::new(x, ty + 3, 24, 24);
                        x += 26;
                        (item, r)
                    })
                    .collect()
            }
            _ => Vec::new(),
        }
    }

    pub fn active_username(&self) -> &str {
        self.multi_user
            .active_session()
            .map(|s| s.token.username.as_str())
            .unwrap_or("User")
    }

    pub fn active_profile_dir(&self) -> String {
        let user = self.active_username();
        match self.edition {
            WindowsEdition::Win31 | WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => {
                "C:\\WINDOWS".to_string()
            }
            WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
                format!("C:\\Documents and Settings\\{user}")
            }
            _ => format!("C:\\Users\\{user}"),
        }
    }

    #[allow(dead_code)]
    pub fn has_popup_menu(&self) -> bool {
        self.popup_menu.is_some()
    }

    #[allow(dead_code)]
    pub fn explorer_location(&self, win_id: u32) -> Option<ExplorerLocation> {
        self.windows.iter().find(|w| w.id == win_id && w.app == NativeAppKind::Explorer).map(|w| w.explorer.location)
    }

    fn start_menu_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        let work_h = (self.height as i32 - th).max(160);
        match self.edition {
            WindowsEdition::Win11 => {
                let w = 528.min(self.width as i32 - 24);
                let h = 446.min(work_h - 16);
                DwmRect::new((self.width as i32 - w) / 2, work_h - h - 10, w, h)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let w = 516.min(self.width as i32 - 16);
                let h = 420.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let w = 406.min(self.width as i32 - 16);
                let h = 444.min(work_h - 32);
                DwmRect::new(0, work_h - h, w, h)
            }
            WindowsEdition::WinXp => {
                let w = 380.min(self.width as i32 - 16);
                let h = 436.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            _ => {
                let w = 236.min(self.width as i32 - 16);
                let h = 336.min(work_h - 8);
                DwmRect::new(2, work_h - h, w, h)
            }
        }
    }

    fn start_item_rect(&self, index: usize) -> DwmRect {
        let menu = self.start_menu_rect();
        match self.edition {
            WindowsEdition::Win11 => {
                let col = (index % 4) as i32;
                let row = (index / 4) as i32;
                let cell_w = (menu.w - 48) / 4;
                DwmRect::new(menu.x + 24 + col * cell_w, menu.y + 92 + row * 78, cell_w - 6, 70)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                // Left rail is 48px wide; app list starts at x+54
                DwmRect::new(menu.x + 54, menu.y + 44 + (index as i32) * 40, 198, 36)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                DwmRect::new(menu.x + 12, menu.y + 14 + (index as i32) * 42, 224, 38)
            }
            WindowsEdition::WinXp => {
                // First 2 items are Pinned above the separator; remaining items are MFU below it.
                let extra_gap = if index >= 2 { 10 } else { 0 };
                DwmRect::new(menu.x + 6, menu.y + 62 + (index as i32) * 38 + extra_gap, 178, 36)
            }
            _ => DwmRect::new(menu.x + 28, menu.y + 8 + (index as i32) * 34, menu.w - 34, 32),
        }
    }

    /// Clickable secondary items in the Start Menu (right column places, Live Tiles, Recommended).
    fn start_menu_extra_targets(&self) -> Vec<(DwmRect, PopupMenuAction)> {
        let menu = self.start_menu_rect();
        let mut out = Vec::new();
        match self.edition {
            WindowsEdition::WinXp => {
                let rx = menu.x + 194;
                let rw = menu.w - 198;
                let places = [
                    (62, ExplorerLocation::Documents),
                    (86, ExplorerLocation::Documents),
                    (110, ExplorerLocation::Pictures),
                    (134, ExplorerLocation::Documents),
                    (158, ExplorerLocation::Computer),
                    (192, ExplorerLocation::ControlPanel),
                    (216, ExplorerLocation::ControlPanel),
                    (240, ExplorerLocation::ControlPanel),
                ];
                for (dy, loc) in places {
                    out.push((DwmRect::new(rx, menu.y + dy, rw, 23), PopupMenuAction::OpenExplorerAt(loc)));
                }
                out.push((DwmRect::new(rx, menu.y + 322, rw, 23), PopupMenuAction::OpenApp(NativeAppKind::RunDialog)));
                out.push((
                    DwmRect::new(menu.x + 6, menu.bottom() - 74, 178, 28),
                    PopupMenuAction::OpenAllProgramsMenu(menu.x + 190, menu.y + 40),
                ));
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let rx = menu.x + 248;
                let rw = menu.w - 256;
                let places = [
                    (40, ExplorerLocation::UserHome),
                    (66, ExplorerLocation::Documents),
                    (92, ExplorerLocation::Pictures),
                    (118, ExplorerLocation::Music),
                    (144, ExplorerLocation::Documents), // Games
                    (178, ExplorerLocation::Computer),
                    (212, ExplorerLocation::ControlPanel),
                    (238, ExplorerLocation::ControlPanel),
                    (264, ExplorerLocation::ControlPanel),
                ];
                for (dy, loc) in places {
                    out.push((DwmRect::new(rx, menu.y + dy, rw, 24), PopupMenuAction::OpenExplorerAt(loc)));
                }
                out.push((DwmRect::new(rx, menu.y + 290, rw, 24), PopupMenuAction::OpenApp(NativeAppKind::RunDialog)));
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let tx = menu.x + 266;
                out.push((DwmRect::new(tx, menu.y + 44, 114, 92), PopupMenuAction::OpenExplorerAt(ExplorerLocation::Computer)));
                out.push((DwmRect::new(tx + 120, menu.y + 44, 114, 92), PopupMenuAction::OpenApp(NativeAppKind::CmdPrompt)));
                out.push((DwmRect::new(tx, menu.y + 142, 114, 92), PopupMenuAction::OpenApp(NativeAppKind::Notepad)));
                out.push((DwmRect::new(tx + 120, menu.y + 142, 114, 92), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(tx, menu.y + 240, 234, 82), PopupMenuAction::OpenApp(NativeAppKind::TaskManager)));
                out.push((
                    DwmRect::new(menu.x + 54, menu.bottom() - 40, 198, 32),
                    PopupMenuAction::OpenAllProgramsMenu(menu.x + 256, menu.y + 40),
                ));
            }
            WindowsEdition::Win11 => {
                let cell_w = (menu.w - 48) / 4;
                // Row 2 of Pinned (slots 2 & 3: Control Panel, Recycle Bin)
                out.push((DwmRect::new(menu.x + 24 + cell_w * 2, menu.y + 170, cell_w - 6, 70), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(menu.x + 24 + cell_w * 3, menu.y + 170, cell_w - 6, 70), PopupMenuAction::OpenExplorerAt(ExplorerLocation::RecycleBin)));
                // All apps button (top right of Pinned section)
                out.push((
                    DwmRect::new(menu.right() - 104, menu.y + 58, 80, 24),
                    PopupMenuAction::OpenAllProgramsMenu(menu.right() - 230, menu.y + 84),
                ));
                // Recommended items
                let rec_y = menu.y + 286;
                let hw = (menu.w - 56) / 2;
                out.push((DwmRect::new(menu.x + 24, rec_y, hw, 42), PopupMenuAction::OpenApp(NativeAppKind::Notepad)));
                out.push((DwmRect::new(menu.x + 32 + hw, rec_y, hw, 42), PopupMenuAction::OpenExplorerAt(ExplorerLocation::DriveC)));
                out.push((DwmRect::new(menu.x + 24, rec_y + 46, hw, 42), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(menu.x + 32 + hw, rec_y + 46, hw, 42), PopupMenuAction::OpenExplorerAt(ExplorerLocation::System32Dir)));
            }
            _ => {
                // Classic Start Menu: Control Panel + Run... items below start_items
                out.push((DwmRect::new(menu.x + 28, menu.y + 216, menu.w - 34, 30), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(menu.x + 28, menu.y + 248, menu.w - 34, 30), PopupMenuAction::OpenApp(NativeAppKind::RunDialog)));
            }
        }
        out
    }

    pub fn open_app(&mut self, app: NativeAppKind) -> u32 {
        self.open_app_with_location(app, ExplorerLocation::Computer)
    }

    pub fn open_explorer_at(&mut self, location: ExplorerLocation) -> u32 {
        self.open_app_with_location(NativeAppKind::Explorer, location)
    }

    fn open_app_with_location(&mut self, app: NativeAppKind, initial_loc: ExplorerLocation) -> u32 {
        let _ = self.session.launch(app.exe_name());
        let id = self.next_win_id;
        self.next_win_id += 1;

        let offset = ((self.windows.len() as i32) % 6) * 24;
        let work_h = (self.height as i32 - self.taskbar_height()).max(200);
        let (dw, dh) = match app {
            NativeAppKind::CmdPrompt => (620, 390),
            NativeAppKind::PowerShell => (680, 420),
            NativeAppKind::Notepad => (560, 380),
            NativeAppKind::WordPad => (680, 480),
            NativeAppKind::Explorer => (760, 510),
            NativeAppKind::TaskManager => (468, 456),
            NativeAppKind::ProgramManager => (740, 520),
            NativeAppKind::Paint => (596, 444),
            NativeAppKind::Calculator => (264, 276),
            NativeAppKind::RunDialog => (372, 174),
            NativeAppKind::AboutWindows => (424, 326),
            NativeAppKind::MsDosExecutive => {
                if self.sub_edition == ClassicSubEdition::Win101 {
                    (self.width as i32 - 8, work_h - 40)
                } else {
                    (820, 540)
                }
            }
            NativeAppKind::Regedit => (740, 480),
            NativeAppKind::CharMap => (520, 410),
            NativeAppKind::MsInfo32 => (700, 470),
            NativeAppKind::DxDiag => (620, 450),
            NativeAppKind::EventVwr => (760, 490),
            NativeAppKind::PerfMon => (720, 470),
        };
        let w = dw.min(self.width as i32 - 8).max(240);
        let h = dh.min(work_h - 8).max(156);
        let (base_x, base_y) = match app {
            NativeAppKind::ProgramManager | NativeAppKind::AboutWindows => {
                (((self.width as i32 - w) / 2).max(16), ((work_h - h) / 2).max(16))
            }
            NativeAppKind::MsDosExecutive => {
                if self.sub_edition == ClassicSubEdition::Win101 {
                    (4, 4)
                } else {
                    (((self.width as i32 - w) / 2).max(16), 28)
                }
            }
            NativeAppKind::RunDialog => (24, (work_h - h - 24).max(24)),
            _ => (120, 38),
        };
        let x = if matches!(app, NativeAppKind::MsDosExecutive | NativeAppKind::RunDialog | NativeAppKind::AboutWindows) {
            base_x.min((self.width as i32 - w - 4).max(4))
        } else {
            (base_x + offset).min((self.width as i32 - w - 8).max(8))
        };
        let y = if matches!(app, NativeAppKind::MsDosExecutive | NativeAppKind::RunDialog | NativeAppKind::AboutWindows) {
            base_y.min((work_h - h - 4).max(4))
        } else {
            (base_y + offset).min((work_h - h - 8).max(8))
        };

        let cmd_lines = cmd_banner_lines(self.edition);
        let notepad_lines = vec![String::new()];
        let show_folders = matches!(
            self.edition,
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 | WindowsEdition::Win2000
        );
        let explorer = ExplorerState::new(initial_loc, show_folders);
        let user = self.active_username().to_string();
        let title = if app == NativeAppKind::Explorer {
            initial_loc.display_title(self.edition, &user)
        } else {
            app.title(self.edition).to_string()
        };

        let profile_dir = self.active_profile_dir();
        let ps = (app == NativeAppKind::PowerShell).then(|| Box::new(PowerShellState::new(&profile_dir)));
        let regedit = (app == NativeAppKind::Regedit).then(|| Box::new(RegeditState::new()));
        let wordpad = (app == NativeAppKind::WordPad).then(|| Box::new(WordPadState::new()));
        let charmap = (app == NativeAppKind::CharMap).then(|| Box::new(CharMapState::new()));
        let msinfo32 = (app == NativeAppKind::MsInfo32).then(|| Box::new(MsInfo32State::new(self.edition, self.sub_edition)));
        let dxdiag = (app == NativeAppKind::DxDiag).then(|| Box::new(DxDiagState::new(self.edition, self.sub_edition)));
        let eventvwr = (app == NativeAppKind::EventVwr).then(|| Box::new(EventVwrState::new()));
        let perfmon = (app == NativeAppKind::PerfMon).then(|| Box::new(PerfMonState::new(false)));

        self.windows.push(NativeWindow {
            id,
            app,
            title,
            bounds: DwmRect::new(x, y, w, h),
            pre_snap_bounds: None,
            minimized: false,
            cmd_lines,
            cmd_input: String::new(),
            notepad_lines,
            explorer,
            progman: ProgmanState::default(),
            paint: PaintState::new(420, 280),
            calc: CalcState::new(),
            taskmgr: TaskMgrState::default(),
            run_input: String::new(),
            run_error: None,
            msdos_selected: None,
            msdos_drive: 'C',
            ps,
            regedit,
            wordpad,
            charmap,
            msinfo32,
            dxdiag,
            eventvwr,
            perfmon,
        });
        self.focused_win = Some(id);
        self.set_start_menu_open(false);
        self.close_all_tray_flyouts();
        self.popup_menu = None;
        id
    }

    fn focus_window(&mut self, id: u32) {
        if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
            let mut win = self.windows.remove(pos);
            win.minimized = false;
            self.windows.push(win);
            self.focused_win = Some(id);
        }
    }

    fn close_window(&mut self, id: u32) {
        self.windows.retain(|w| w.id != id);
        if self.focused_win == Some(id) {
            self.focused_win = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
        }
    }

    fn dwm_style(&self) -> DwmStyle {
        match self.edition {
            WindowsEdition::WinVista | WindowsEdition::Win7 => DwmStyle::AeroGlass7,
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => DwmStyle::Acrylic10,
            WindowsEdition::Win11 => DwmStyle::Mica11,
            _ => DwmStyle::Classic,
        }
    }

    /// Computes authentic caption button rects and client rect per Windows edition.
    fn window_layout(&self, b: DwmRect) -> (DwmRect, DwmRect, DwmRect, DwmRect, i32) {
        match self.edition {
            WindowsEdition::WinXp => {
                let tb_h = 30;
                let border = 4;
                let bw = 21;
                let bh = 21;
                let by = b.y + 5;
                let close = DwmRect::new(b.x + b.w - 5 - bw, by, bw, bh);
                let max = DwmRect::new(close.x - 2 - bw, by, bw, bh);
                let min = DwmRect::new(max.x - 2 - bw, by, bw, bh);
                let client = DwmRect::new(b.x + border, b.y + tb_h, (b.w - border * 2).max(1), (b.h - tb_h - border).max(1));
                (min, max, close, client, tb_h)
            }
            WindowsEdition::WinVista | WindowsEdition::Win7 => {
                let work_h = (self.height as i32 - self.taskbar_height()).max(120);
                let maximized = b.x == 0 && b.y == 0 && b.w == self.width as i32 && b.h == work_h;
                let m = Win7FrameMetrics::compute(b, maximized);
                (m.min_btn, m.max_btn, m.close_btn, m.client_rect, m.caption_height)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let tb_h = 32;
                let bw = 46;
                let bh = 31;
                let by = b.y + 1;
                let close = DwmRect::new(b.x + b.w - 1 - bw, by, bw, bh);
                let max = DwmRect::new(close.x - bw, by, bw, bh);
                let min = DwmRect::new(max.x - bw, by, bw, bh);
                let client = DwmRect::new(b.x + 1, b.y + tb_h, (b.w - 2).max(1), (b.h - tb_h - 1).max(1));
                (min, max, close, client, tb_h)
            }
            WindowsEdition::Win11 => {
                let tb_h = 32;
                let bw = 46;
                let bh = 31;
                let by = b.y + 1;
                let close = DwmRect::new(b.x + b.w - 1 - bw, by, bw, bh);
                let max = DwmRect::new(close.x - bw, by, bw, bh);
                let min = DwmRect::new(max.x - bw, by, bw, bh);
                let client = DwmRect::new(b.x + 1, b.y + tb_h, (b.w - 2).max(1), (b.h - tb_h - 1).max(1));
                (min, max, close, client, tb_h)
            }
            WindowsEdition::Win31 => {
                // Win 3.1 outer window: left [-] system box + right [▼][▲] ONLY (no Win95 close X).
                let tb_h = 22;
                let bw = 18;
                let bh = 18;
                let by = b.y + 4;
                let max = DwmRect::new(b.x + b.w - 4 - bw, by, bw, bh);
                let min = DwmRect::new(max.x - bw, by, bw, bh);
                let sys_box = DwmRect::new(b.x + 4, by, bh, bh);
                let client = DwmRect::new(b.x + 4, b.y + tb_h, (b.w - 8).max(1), (b.h - tb_h - 4).max(1));
                (min, max, sys_box, client, tb_h)
            }
            _ => {
                let m = FrameMetrics::for_style(self.dwm_style(), b, false);
                (m.min_btn, m.max_btn, m.close_btn, m.client_rect, m.titlebar_height as i32)
            }
        }
    }

    fn open_popup_clamped(&mut self, mut menu: PopupMenu) {
        let mh = menu.height();
        let max_x = (self.width as i32 - menu.w - 4).max(4);
        let max_y = (self.height as i32 - self.taskbar_height() - mh - 4).max(4);
        menu.x = menu.x.clamp(4, max_x);
        menu.y = menu.y.clamp(4, max_y);
        self.popup_menu = Some(menu);
    }

    fn explorer_navigate(&mut self, win_id: u32, loc: ExplorerLocation) {
        let user = self.active_username().to_string();
        let ed = self.edition;
        if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
            w.explorer.navigate(loc);
            w.title = loc.display_title(ed, &user);
        }
    }

    fn execute_popup_action(&mut self, action: PopupMenuAction) {
        self.popup_menu = None;
        match action {
            PopupMenuAction::NoOp | PopupMenuAction::DesktopRefresh => {}
            PopupMenuAction::CloseWindow(id) => self.close_window(id),
            PopupMenuAction::OpenApp(app) => {
                self.open_app(app);
            }
            PopupMenuAction::OpenAllProgramsMenu(mx, my) => {
                let dark = matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81);
                let rounded = matches!(self.edition, WindowsEdition::Win11);
                self.open_popup_clamped(PopupMenu {
                    x: mx,
                    y: my,
                    w: 224,
                    items: vec![
                        PopupMenuItem::disabled("Windows Accessories", ""),
                        PopupMenuItem::item("WordPad", "", PopupMenuAction::OpenApp(NativeAppKind::WordPad)),
                        PopupMenuItem::item("Character Map", "", PopupMenuAction::OpenApp(NativeAppKind::CharMap)),
                        PopupMenuItem::item("Paint", "", PopupMenuAction::OpenApp(NativeAppKind::Paint)),
                        PopupMenuItem::item("Calculator", "", PopupMenuAction::OpenApp(NativeAppKind::Calculator)),
                        PopupMenuItem::sep(),
                        PopupMenuItem::disabled("Windows Administrative Tools", ""),
                        PopupMenuItem::item("Windows PowerShell", "", PopupMenuAction::OpenApp(NativeAppKind::PowerShell)),
                        PopupMenuItem::item("Registry Editor", "", PopupMenuAction::OpenApp(NativeAppKind::Regedit)),
                        PopupMenuItem::item("System Information", "", PopupMenuAction::OpenApp(NativeAppKind::MsInfo32)),
                        PopupMenuItem::item("DirectX Diagnostic Tool", "", PopupMenuAction::OpenApp(NativeAppKind::DxDiag)),
                        PopupMenuItem::item("Event Viewer", "", PopupMenuAction::OpenApp(NativeAppKind::EventVwr)),
                        PopupMenuItem::item("Performance Monitor", "", PopupMenuAction::OpenApp(NativeAppKind::PerfMon)),
                    ],
                    dark,
                    rounded,
                    source_win: None,
                    source_menu_idx: None,
                });
            }
            PopupMenuAction::OpenExplorerAt(loc) => {
                self.open_explorer_at(loc);
            }
            PopupMenuAction::ExplorerNavigate(win_id, loc) => {
                self.explorer_navigate(win_id, loc);
            }
            PopupMenuAction::ExplorerSetView(win_id, mode) => {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.explorer.view_mode = mode;
                }
            }
            PopupMenuAction::ExplorerSetSort(win_id, sort_by) => {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.explorer.sort_by = sort_by;
                }
            }
            PopupMenuAction::ExplorerToggleFolders(win_id) => {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.explorer.show_folders_pane = !w.explorer.show_folders_pane;
                }
            }
            PopupMenuAction::ExplorerGoUp(win_id) => {
                let user = self.active_username().to_string();
                let ed = self.edition;
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    if w.explorer.go_up() {
                        w.title = w.explorer.location.display_title(ed, &user);
                    }
                }
            }
            PopupMenuAction::ProgmanSelectGroup(win_id, group_idx) => {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.progman.active_group = group_idx;
                    w.progman.selected_icon = None;
                }
            }
        }
    }

    fn open_explorer_dropdown(&mut self, win_id: u32, menu_idx: usize, x: i32, y: i32) {
        let dark = self.edition == WindowsEdition::Win11;
        let rounded = matches!(self.edition, WindowsEdition::Win11 | WindowsEdition::Win7 | WindowsEdition::WinVista);
        let items = match menu_idx {
            0 => vec![
                // File
                PopupMenuItem::item("Open", "Enter", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::DriveC)),
                PopupMenuItem::item("Explore", "", PopupMenuAction::ExplorerToggleFolders(win_id)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("New Folder", "Ctrl+Shift+N", PopupMenuAction::NoOp),
                PopupMenuItem::disabled("Create Shortcut", ""),
                PopupMenuItem::disabled("Delete", "Del"),
                PopupMenuItem::disabled("Rename", "F2"),
                PopupMenuItem::item("Properties", "Alt+Enter", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::ControlPanel)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Close", "Alt+F4", PopupMenuAction::CloseWindow(win_id)),
            ],
            1 => vec![
                // Edit
                PopupMenuItem::disabled("Undo", "Ctrl+Z"),
                PopupMenuItem::sep(),
                PopupMenuItem::disabled("Cut", "Ctrl+X"),
                PopupMenuItem::disabled("Copy", "Ctrl+C"),
                PopupMenuItem::disabled("Paste", "Ctrl+V"),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Select All", "Ctrl+A", PopupMenuAction::NoOp),
                PopupMenuItem::item("Invert Selection", "", PopupMenuAction::NoOp),
            ],
            2 => vec![
                // View
                PopupMenuItem::item("Folders Pane", "", PopupMenuAction::ExplorerToggleFolders(win_id)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Tiles", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Tiles)),
                PopupMenuItem::item("Icons", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Icons)),
                PopupMenuItem::item("Details", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Details)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Refresh", "F5", PopupMenuAction::DesktopRefresh),
            ],
            3 => vec![
                // Favorites
                PopupMenuItem::item("Desktop", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::Desktop)),
                PopupMenuItem::item("My Documents", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::Documents)),
                PopupMenuItem::item("Downloads", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::Downloads)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Control Panel", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::ControlPanel)),
            ],
            4 => vec![
                // Tools
                PopupMenuItem::item("Map Network Drive...", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::Network)),
                PopupMenuItem::disabled("Disconnect Network Drive...", ""),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Folder Options...", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::ControlPanel)),
            ],
            5 => vec![
                // Help
                PopupMenuItem::item("Help and Support Center", "F1", PopupMenuAction::NoOp),
                PopupMenuItem::sep(),
                PopupMenuItem::item("About Windows", "", PopupMenuAction::OpenApp(NativeAppKind::AboutWindows)),
            ],
            6 => vec![
                // Win7 Organize menu
                PopupMenuItem::disabled("Cut", "Ctrl+X"),
                PopupMenuItem::disabled("Copy", "Ctrl+C"),
                PopupMenuItem::disabled("Paste", "Ctrl+V"),
                PopupMenuItem::disabled("Undo", "Ctrl+Z"),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Select all", "Ctrl+A", PopupMenuAction::NoOp),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Layout: Tiles", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Tiles)),
                PopupMenuItem::item("Layout: Details", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Details)),
                PopupMenuItem::item("Folder and search options", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::ControlPanel)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Close", "Alt+F4", PopupMenuAction::CloseWindow(win_id)),
            ],
            7 => vec![
                // Win11 + New menu
                PopupMenuItem::item("Folder", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("Shortcut", "", PopupMenuAction::NoOp),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Text Document", "", PopupMenuAction::OpenApp(NativeAppKind::Notepad)),
                PopupMenuItem::item("Compressed (zipped) Folder", "", PopupMenuAction::NoOp),
            ],
            8 => vec![
                // Win11 Sort menu
                PopupMenuItem::item("Name", "", PopupMenuAction::ExplorerSetSort(win_id, "Name")),
                PopupMenuItem::item("Date modified", "", PopupMenuAction::ExplorerSetSort(win_id, "Date modified")),
                PopupMenuItem::item("Type", "", PopupMenuAction::ExplorerSetSort(win_id, "Type")),
                PopupMenuItem::item("Size", "", PopupMenuAction::ExplorerSetSort(win_id, "Size")),
            ],
            _ => vec![
                // Win11 View menu
                PopupMenuItem::item("Large icons", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Icons)),
                PopupMenuItem::item("Tiles", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Tiles)),
                PopupMenuItem::item("Details", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Details)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Show Navigation pane", "", PopupMenuAction::ExplorerToggleFolders(win_id)),
            ],
        };
        self.open_popup_clamped(PopupMenu {
            x,
            y,
            w: 204,
            items,
            dark,
            rounded,
            source_win: Some(win_id),
            source_menu_idx: Some(menu_idx),
        });
    }

    fn open_progman_dropdown(&mut self, win_id: u32, menu_idx: usize, x: i32, y: i32) {
        let items = match menu_idx {
            0 => vec![
                PopupMenuItem::item("New...", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("Open", "Enter", PopupMenuAction::OpenApp(NativeAppKind::Explorer)),
                PopupMenuItem::item("Move...", "F7", PopupMenuAction::NoOp),
                PopupMenuItem::item("Copy...", "F8", PopupMenuAction::NoOp),
                PopupMenuItem::disabled("Delete", "Del"),
                PopupMenuItem::item("Properties...", "Alt+Enter", PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Run...", "", PopupMenuAction::OpenApp(NativeAppKind::RunDialog)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Exit Windows...", "", PopupMenuAction::CloseWindow(win_id)),
            ],
            1 => vec![
                PopupMenuItem::item("Auto Arrange", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("Minimize on Use", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("Save Settings on Exit", "", PopupMenuAction::NoOp),
            ],
            2 => vec![
                PopupMenuItem::item("Cascade", "Shift+F5", PopupMenuAction::NoOp),
                PopupMenuItem::item("Tile", "Shift+F4", PopupMenuAction::NoOp),
                PopupMenuItem::item("Arrange Icons", "", PopupMenuAction::NoOp),
                PopupMenuItem::sep(),
                PopupMenuItem::item("1 Main", "", PopupMenuAction::ProgmanSelectGroup(win_id, 0)),
                PopupMenuItem::item("2 Accessories", "", PopupMenuAction::ProgmanSelectGroup(win_id, 1)),
                PopupMenuItem::item("3 Games", "", PopupMenuAction::ProgmanSelectGroup(win_id, 2)),
                PopupMenuItem::item("4 StartUp", "", PopupMenuAction::ProgmanSelectGroup(win_id, 3)),
            ],
            _ => vec![
                PopupMenuItem::item("Contents", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("Search for Help on...", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("How to Use Help", "", PopupMenuAction::NoOp),
                PopupMenuItem::sep(),
                PopupMenuItem::item("About Program Manager...", "", PopupMenuAction::OpenApp(NativeAppKind::AboutWindows)),
            ],
        };
        self.open_popup_clamped(PopupMenu {
            x,
            y,
            w: 196,
            items,
            dark: false,
            rounded: false,
            source_win: Some(win_id),
            source_menu_idx: Some(menu_idx),
        });
    }

    fn handle_right_down(&mut self, x: i32, y: i32) {
        self.set_start_menu_open(false);
        let dark = false;
        let rounded = matches!(self.edition, WindowsEdition::Win11 | WindowsEdition::Win7 | WindowsEdition::WinVista);

        // Check if right-clicked inside an Explorer window
        let hit_explorer = self
            .windows
            .iter()
            .rev()
            .find(|w| !w.minimized && w.bounds.contains(x, y))
            .map(|w| (w.id, w.app));

        if let Some((win_id, NativeAppKind::Explorer)) = hit_explorer {
            self.focus_window(win_id);
            let items = vec![
                PopupMenuItem::item("View: Tiles", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Tiles)),
                PopupMenuItem::item("View: Details", "", PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Details)),
                PopupMenuItem::item("Sort by Name", "", PopupMenuAction::ExplorerSetSort(win_id, "Name")),
                PopupMenuItem::item("Refresh", "F5", PopupMenuAction::DesktopRefresh),
                PopupMenuItem::sep(),
                PopupMenuItem::item("Go Up", "Alt+Up", PopupMenuAction::ExplorerGoUp(win_id)),
                PopupMenuItem::item("Open Control Panel", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::ControlPanel)),
                PopupMenuItem::sep(),
                PopupMenuItem::item("New Folder", "", PopupMenuAction::NoOp),
                PopupMenuItem::item("Properties", "", PopupMenuAction::ExplorerNavigate(win_id, ExplorerLocation::ControlPanel)),
            ];
            self.open_popup_clamped(PopupMenu {
                x,
                y,
                w: 196,
                items,
                dark,
                rounded,
                source_win: Some(win_id),
                source_menu_idx: None,
            });
            return;
        }

        // Desktop right-click context menu
        let props_label = match self.edition {
            WindowsEdition::Win10 | WindowsEdition::Win11 => "Display settings",
            WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 => "Screen resolution",
            _ => "Properties",
        };
        let items = vec![
            PopupMenuItem::item("View", ">", PopupMenuAction::NoOp),
            PopupMenuItem::item("Sort by", ">", PopupMenuAction::NoOp),
            PopupMenuItem::item("Refresh", "", PopupMenuAction::DesktopRefresh),
            PopupMenuItem::sep(),
            PopupMenuItem::item("New Text Document", "", PopupMenuAction::OpenApp(NativeAppKind::Notepad)),
            PopupMenuItem::item("Open Terminal / CMD", "", PopupMenuAction::OpenApp(NativeAppKind::CmdPrompt)),
            PopupMenuItem::item("Open Windows PowerShell", "", PopupMenuAction::OpenApp(NativeAppKind::PowerShell)),
            PopupMenuItem::sep(),
            PopupMenuItem::item(props_label, "", PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)),
        ];
        self.open_popup_clamped(PopupMenu {
            x,
            y,
            w: 196,
            items,
            dark,
            rounded,
            source_win: None,
            source_menu_idx: None,
        });
    }

    fn handle_left_down(&mut self, x: i32, y: i32) {
        // 0. Check Win 11 Snap Layouts flyout click-to-snap first
        if self.edition == WindowsEdition::Win11 {
            if let Some(wid) = self.snap_layouts_win {
                if let Some(bounds) = self.windows.iter().find(|w| w.id == wid && !w.minimized).map(|w| w.bounds) {
                    let (_, max_btn, _, _, _) = self.window_layout(bounds);
                    let (popup, slots) = snap_layouts_geometry(self.width, self.height, max_btn.right(), max_btn.bottom());
                    if popup.contains(x, y) {
                        for (kind, slot_idx, sr) in slots {
                            if sr.contains(x, y) {
                                let work_h = (self.height as i32 - self.taskbar_height()).max(120);
                                let work_slots = layout_slot_rects(kind, FxRect::new(0, 0, self.width as i32, work_h));
                                if let Some(ws) = work_slots.get(slot_idx) {
                                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == wid) {
                                        w.pre_snap_bounds.get_or_insert(w.bounds);
                                        w.bounds = DwmRect::new(ws.x, ws.y, ws.width, ws.height);
                                    }
                                    self.focus_window(wid);
                                }
                                self.snap_layouts_win = None;
                                self.snap_layouts_hover = None;
                                return;
                            }
                        }
                        return;
                    }
                }
                self.snap_layouts_win = None;
                self.snap_layouts_hover = None;
            }
        }

        // 1. Check active popup / dropdown / context menu first
        if let Some(menu) = self.popup_menu.clone() {
            if menu.rect().contains(x, y) {
                for (idx, it) in menu.items.iter().enumerate() {
                    if !it.separator && it.enabled && menu.item_rect(idx).contains(x, y) {
                        self.execute_popup_action(it.action.clone());
                        return;
                    }
                }
                return;
            } else {
                self.popup_menu = None;
            }
        }

        let start_rect = self.start_button_rect();
        if start_rect.w > 0 && start_rect.contains(x, y) {
            self.close_all_tray_flyouts();
            self.toggle_start_menu();
            return;
        }

        if self.is_start_menu_open() {
            let menu_rect = self.start_menu_rect();
            let is_win7 = matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista);
            if is_win7 && self.start_shutdown_flyout {
                let flyout = DwmRect::new(menu_rect.right() - 12, menu_rect.bottom() - 156, 134, 148);
                if flyout.contains(x, y) {
                    self.start_shutdown_flyout = false;
                    self.set_start_menu_open(false);
                    return;
                }
            }
            if menu_rect.contains(x, y) {
                if is_win7 {
                    let rx = menu_rect.x + 248;
                    let rw = menu_rect.w - 256;
                    let sd_btn = DwmRect::new(rx + 6, menu_rect.bottom() - 32, rw - 12, 24);
                    let sd_arrow = DwmRect::new(sd_btn.right() - 20, sd_btn.y, 20, sd_btn.h);
                    if sd_arrow.contains(x, y) {
                        self.start_shutdown_flyout = !self.start_shutdown_flyout;
                        return;
                    }
                    if sd_btn.contains(x, y) {
                        self.set_start_menu_open(false);
                        return;
                    }
                    let left_col = DwmRect::new(menu_rect.x + 8, menu_rect.y + 8, 232, menu_rect.h - 48);
                    let ap_bar = DwmRect::new(left_col.x + 4, left_col.bottom() - 30, left_col.w - 8, 26);
                    if ap_bar.contains(x, y) && self.start_search_query.is_empty() {
                        self.start_all_programs = !self.start_all_programs;
                        return;
                    }
                    if !self.start_search_query.is_empty() {
                        let matches = self.win7_start_search_matches();
                        for (idx, (_, app)) in matches.iter().enumerate() {
                            let r = DwmRect::new(left_col.x + 4, left_col.y + 26 + (idx as i32) * 32, left_col.w - 8, 28);
                            if r.contains(x, y) {
                                self.open_app(*app);
                                return;
                            }
                        }
                        return;
                    }
                    if self.start_all_programs {
                        let all_progs = Self::win7_all_programs_entries();
                        for (idx, (_, app_opt)) in all_progs.iter().enumerate() {
                            let r = DwmRect::new(left_col.x + 4, left_col.y + 8 + (idx as i32) * 26, left_col.w - 8, 24);
                            if r.contains(x, y) {
                                if let Some(app) = app_opt {
                                    self.open_app(*app);
                                }
                                return;
                            }
                        }
                        return;
                    }
                }
                for i in 0..self.start_items.len() {
                    if self.start_item_rect(i).contains(x, y) {
                        let app = self.start_items[i].app;
                        self.open_app(app);
                        return;
                    }
                }
                for (rect, action) in self.start_menu_extra_targets() {
                    if rect.contains(x, y) {
                        self.set_start_menu_open(false);
                        self.execute_popup_action(action);
                        return;
                    }
                }
                return;
            } else {
                self.set_start_menu_open(false);
            }
        }

        let th = self.taskbar_height();
        if th > 0 && y >= self.height as i32 - th {
            if let ShellHost::Modern { tray, .. } = &mut self.shell {
                let _ = tray.pointer_click(x, y);
            }
            // Check clickable Taskbar Clock -> live Clock & Calendar flyout
            let clock_r = self.taskbar_clock_rect();
            if clock_r.w > 0 && clock_r.contains(x, y) {
                self.toggle_clock_flyout();
                return;
            }
            // Check clickable Taskbar Chevron `^` -> live Tray Overflow flyout
            let chev_r = self.taskbar_chevron_rect();
            if chev_r.w > 0 && chev_r.contains(x, y) {
                self.toggle_tray_overflow_flyout();
                return;
            }
            // Check clickable Taskbar Network icon -> live Network flyout
            let net_r = self.taskbar_network_rect();
            if net_r.w > 0 && net_r.contains(x, y) {
                self.toggle_network_flyout();
                return;
            }
            // Check clickable Taskbar Volume / Quick Settings tray -> live Volume flyout
            let vol_r = self.taskbar_volume_rect();
            if vol_r.w > 0 && vol_r.contains(x, y) {
                self.toggle_volume_flyout();
                return;
            }
            self.close_all_tray_flyouts();
            // Win7/Vista: Show Desktop 15px glass sliver on far right toggles minimize/restore all windows.
            if matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista)
                && x >= self.width as i32 - WIN7_SHOW_DESKTOP_W
            {
                let any_visible = self.windows.iter().any(|w| !w.minimized);
                for w in &mut self.windows {
                    w.minimized = any_visible;
                }
                self.focused_win = if any_visible {
                    None
                } else {
                    self.windows.last().map(|w| w.id)
                };
                return;
            }
            // Win7/Vista: Check 60x38 Superbar tiles (pinned + unpinned running apps).
            if matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista) {
                for (app, rect) in self.win7_taskbar_click_targets() {
                    if rect.contains(x, y) {
                        if let Some(existing_id) = self.windows.iter().rev().find(|w| w.app == app).map(|w| w.id) {
                            self.focus_window(existing_id);
                        } else {
                            self.open_app(app);
                        }
                        return;
                    }
                }
                return;
            }
            // Check pinned taskbar icons
            for (item, rect) in self.pinned_taskbar_rects() {
                if rect.contains(x, y) {
                    if let Some(existing_id) = self.windows.iter().rev().find(|w| w.app == item.app).map(|w| w.id) {
                        self.focus_window(existing_id);
                    } else {
                        self.open_app(item.app);
                    }
                    return;
                }
            }
            // Check open window buttons (XP / Classic)
            for (win_id, rect) in self.taskbar_window_rects() {
                if rect.contains(x, y) {
                    self.focus_window(win_id);
                    return;
                }
            }
            return;
        }

        // Dismiss open tray flyouts when clicking outside the bottom-right flyout zone.
        if self.clock_flyout_open
            || self.volume_flyout_open
            || self.network_flyout_open
            || self.tray_overflow_open
        {
            let work_h = (self.height as i32 - th).max(120);
            let flyout_zone = DwmRect::new((self.width as i32 - 380).max(0), (work_h - 440).max(0), 380, 440);
            if flyout_zone.contains(x, y) {
                if self.volume_flyout_open {
                    // Clicking inside volume flyout toggles mute/adjusts volume live
                    if y >= work_h - 72 {
                        self.volume_muted = !self.volume_muted;
                    } else {
                        let rel = ((x - (self.width as i32 - 320)).clamp(0, 260) * 100 / 260) as u8;
                        self.volume_pct = rel.max(5);
                        self.volume_muted = false;
                    }
                }
                return;
            } else {
                self.close_all_tray_flyouts();
            }
        }

        // Check open windows top-to-bottom.
        let hit_win = self
            .windows
            .iter()
            .enumerate()
            .rev()
            .find(|(_, w)| !w.minimized && w.bounds.contains(x, y))
            .map(|(idx, w)| (idx, w.id, w.bounds, w.app));

        if let Some((_, id, bounds, app)) = hit_win {
            let (min_btn, max_btn, close_btn, client, tb_h) = self.window_layout(bounds);
            if matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
                let work_h = (self.height as i32 - self.taskbar_height()).max(120);
                let maximized = bounds.x == 0 && bounds.y == 0 && bounds.w == self.width as i32 && bounds.h == work_h;
                let m = Win7FrameMetrics::compute(bounds, maximized);
                match m.hit_test(x, y, true, true) {
                    Win7HitTest::CloseButton => {
                        self.close_window(id);
                        return;
                    }
                    Win7HitTest::MaxButton => {
                        self.focus_window(id);
                        self.toggle_maximize_window(id);
                        return;
                    }
                    Win7HitTest::MinButton => {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
                            w.minimized = true;
                        }
                        self.focused_win = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
                        return;
                    }
                    Win7HitTest::Caption => {
                        self.focus_window(id);
                        self.drag_win = Some((id, x - bounds.x, y - bounds.y));
                        return;
                    }
                    _ => {}
                }
            }
            if close_btn.contains(x, y) {
                self.close_window(id);
                return;
            }
            if max_btn.contains(x, y) {
                self.focus_window(id);
                self.toggle_maximize_window(id);
                return;
            }
            if min_btn.contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
                    w.minimized = true;
                }
                self.focused_win = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
                return;
            }
            self.focus_window(id);

            // Win11 Explorer tab bar '+' button in titlebar
            if app == NativeAppKind::Explorer && self.edition == WindowsEdition::Win11 {
                let plus_rect = DwmRect::new(bounds.x + 218, bounds.y + 6, 26, 22);
                if plus_rect.contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
                        w.explorer.tab_count = (w.explorer.tab_count + 1).min(4);
                    }
                    return;
                }
            }

            let titlebar = DwmRect::new(bounds.x, bounds.y, bounds.w, tb_h);
            if titlebar.contains(x, y) {
                self.drag_win = Some((id, x - bounds.x, y - bounds.y));
                return;
            }

            match app {
                NativeAppKind::ProgramManager => {
                    self.handle_progman_click(id, client, x, y);
                }
                NativeAppKind::MsDosExecutive => {
                    self.handle_msdos_exec_click(id, client, x, y);
                }
                NativeAppKind::Explorer => {
                    self.handle_explorer_click(id, client, x, y);
                }
                NativeAppKind::Paint => {
                    self.handle_paint_down(id, client, x, y, false);
                }
                NativeAppKind::Calculator => {
                    self.handle_calc_click(id, client, x, y);
                }
                NativeAppKind::TaskManager => {
                    self.handle_taskmgr_click(id, client, x, y);
                }
                NativeAppKind::RunDialog => {
                    self.handle_run_dialog_click(id, client, x, y);
                }
                NativeAppKind::AboutWindows => {
                    self.handle_about_windows_click(id, client, x, y);
                }
                NativeAppKind::Regedit => {
                    self.handle_regedit_click(id, client, x, y);
                }
                NativeAppKind::WordPad => {
                    self.handle_wordpad_click(id, client, x, y);
                }
                NativeAppKind::CharMap => {
                    self.handle_charmap_click(id, client, x, y);
                }
                NativeAppKind::MsInfo32 => {
                    self.handle_msinfo32_click(id, client, x, y);
                }
                NativeAppKind::DxDiag => {
                    self.handle_dxdiag_click(id, client, x, y);
                }
                NativeAppKind::EventVwr => {
                    self.handle_eventvwr_click(id, client, x, y);
                }
                NativeAppKind::PerfMon => {
                    self.handle_perfmon_click(id, client, x, y);
                }
                _ => {}
            }
            return;
        }

        // Check desktop icons.
        let (cell_w, cell_h) = Self::desktop_icon_cell_size(self.edition);
        let mut hit_icon = None;
        for icon in &mut self.shortcuts {
            let r = DwmRect::new(icon.x, icon.y, cell_w, cell_h);
            if r.contains(x, y) {
                icon.selected = true;
                hit_icon = Some((icon.id, icon.app));
            } else {
                icon.selected = false;
            }
        }
        if let Some((icon_id, app)) = hit_icon {
            if self.last_clicked_icon == Some(icon_id) {
                self.last_clicked_icon = None;
                if icon_id == 2 && app == NativeAppKind::Explorer {
                    self.open_explorer_at(ExplorerLocation::RecycleBin);
                } else if icon_id == 6 && app == NativeAppKind::Explorer {
                    self.open_explorer_at(ExplorerLocation::Documents);
                } else if icon_id == 7 && app == NativeAppKind::Explorer {
                    self.open_explorer_at(ExplorerLocation::Network);
                } else {
                    self.open_app(app);
                }
            } else {
                self.last_clicked_icon = Some(icon_id);
            }
        } else {
            self.last_clicked_icon = None;
            self.focused_win = None;
        }
    }

    fn handle_paint_down(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32, right_btn: bool) {
        let modern = matches!(
            self.edition,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        );
        let (tool_rects, canvas_rect, swatch_rects, size_rects) = paint_layout(client, modern);
        if !right_btn {
            for (idx, r) in tool_rects.iter().enumerate() {
                if r.contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.paint.tool = PaintTool::from_index(idx);
                    }
                    return;
                }
            }
            for (idx, r) in size_rects.iter().enumerate() {
                if r.contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.paint.brush_size = match idx {
                            0 => 1,
                            1 => 3,
                            _ => 5,
                        };
                    }
                    return;
                }
            }
        }
        for (idx, r) in swatch_rects.iter().enumerate() {
            if r.contains(x, y) {
                let (cr, cg, cb) = PAINT_PALETTE_28[idx];
                let col = Rgba8::new(cr, cg, cb, 255);
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    if right_btn {
                        w.paint.bg_color = col;
                    } else {
                        w.paint.fg_color = col;
                    }
                }
                return;
            }
        }
        if canvas_rect.contains(x, y) {
            let cx = x - canvas_rect.x;
            let cy = y - canvas_rect.y;
            if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                w.paint.begin_stroke(cx, cy, right_btn);
            }
            self.paint_drag = Some((win_id, right_btn));
        }
    }

    fn handle_calc_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        for (label, r, _) in calc_button_rects(client) {
            if r.contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.calc.press(label);
                }
                return;
            }
        }
    }

    fn handle_taskmgr_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let tabs = taskmgr_tab_rects(client);
        for (idx, (_, r)) in tabs.iter().enumerate() {
            if r.contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.taskmgr.active_tab = idx;
                }
                return;
            }
        }
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        if self.windows[pos].taskmgr.active_tab == 1 {
            // Checkbox: Show processes from all users
            let chk = DwmRect::new(client.x + 14, client.bottom() - 52, 210, 20);
            if chk.contains(x, y) {
                self.windows[pos].taskmgr.show_all_users = !self.windows[pos].taskmgr.show_all_users;
                return;
            }
            // Process list rows
            let list_top = client.y + 72;
            let list_bottom = client.bottom() - 60;
            if x >= client.x + 14 && x < client.right() - 14 && y >= list_top && y < list_bottom {
                let row = ((y - list_top) / 18) as usize;
                let max_rows = self.session.processes().len().saturating_sub(1);
                self.windows[pos].taskmgr.selected_proc = row.min(max_rows);
            }
        }
    }

    fn handle_progman_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        // 1. Menubar: File  Options  Window  Help
        let menus = progman_menubar_rects(client);
        for (idx, (_, r)) in menus.iter().enumerate() {
            if r.contains(x, y) {
                self.open_progman_dropdown(win_id, idx, r.x, r.bottom());
                return;
            }
        }

        // 2. Minimized group icons along bottom of MDI workspace
        let groups_y = client.bottom() - 62;
        for g_idx in 0..3 {
            let gx = client.x + 18 + (g_idx as i32) * 96;
            let gr = DwmRect::new(gx, groups_y, 84, 54);
            if gr.contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.progman.active_group = g_idx + 1;
                    w.progman.selected_icon = None;
                }
                return;
            }
        }

        // 3. Active MDI child window icons
        let active_group = self
            .windows
            .iter()
            .find(|w| w.id == win_id)
            .map(|w| w.progman.active_group)
            .unwrap_or(0);
        let mdi = DwmRect::new(client.x + 10, client.y + 30, (client.w - 20).max(200), (client.h - 102).max(120));
        let group_items = progman_group_items(active_group);
        for (idx, item) in group_items.iter().enumerate() {
            let col = (idx % 6) as i32;
            let row = (idx / 6) as i32;
            let ix = mdi.x + 14 + col * 92;
            let iy = mdi.y + 30 + row * 68;
            if DwmRect::new(ix, iy, 86, 62).contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.progman.selected_icon = Some(idx);
                }
                match item.action {
                    ProgmanItemAction::App(app) => {
                        self.open_app(app);
                    }
                    ProgmanItemAction::Explorer(loc) => {
                        self.open_explorer_at(loc);
                    }
                    ProgmanItemAction::None => {}
                }
                return;
            }
        }
    }

    fn handle_explorer_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(exp) = self.windows.iter().find(|w| w.id == win_id).map(|w| w.explorer.clone()) else {
            return;
        };
        let user = self.active_username().to_string();
        let ed = self.edition;

        match ed {
            WindowsEdition::Win11 => {
                // Address / Nav bar: y..y+38
                let nav_y = client.y + 6;
                if DwmRect::new(client.x + 8, nav_y, 28, 26).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_back() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 38, nav_y, 28, 26).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_forward() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 68, nav_y, 28, 26).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_up() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                // Command bar: y+40..y+78
                let cmd_y = client.y + 44;
                if DwmRect::new(client.x + 10, cmd_y, 76, 28).contains(x, y) {
                    self.open_explorer_dropdown(win_id, 7, client.x + 10, cmd_y + 30);
                    return;
                }
                if DwmRect::new(client.x + 286, cmd_y, 64, 28).contains(x, y) {
                    self.open_explorer_dropdown(win_id, 8, client.x + 286, cmd_y + 30);
                    return;
                }
                if DwmRect::new(client.x + 356, cmd_y, 64, 28).contains(x, y) {
                    self.open_explorer_dropdown(win_id, 9, client.x + 356, cmd_y + 30);
                    return;
                }
                if DwmRect::new(client.x + 426, cmd_y, 34, 28).contains(x, y) {
                    self.open_explorer_dropdown(win_id, 0, client.x + 426, cmd_y + 30);
                    return;
                }
                // Navigation pane & content
                let body_top = client.y + 82;
                let body_h = (client.bottom() - 24 - body_top).max(40);
                let nav_w = 176;
                if self.handle_nav_tree_click(win_id, DwmRect::new(client.x, body_top, nav_w, body_h), x, y) {
                    return;
                }
                let content_rect = DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h);
                self.handle_explorer_content_click(win_id, content_rect, &exp, x, y);
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                // Ribbon tabs: File | Home | Share | View (24px), plus right-side collapse chevron
                let tabs = [("File", 56), ("Home", 58), ("Share", 58), ("View", 54)];
                let mut tx = client.x;
                for (idx, (_, tw)) in tabs.iter().enumerate() {
                    let tr = DwmRect::new(tx, client.y, *tw, 24);
                    if tr.contains(x, y) {
                        if idx == 0 {
                            self.open_explorer_dropdown(win_id, 0, tr.x, tr.bottom());
                        } else if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                            if w.explorer.ribbon_expanded && w.explorer.active_ribbon_tab == idx {
                                w.explorer.ribbon_expanded = false;
                            } else {
                                w.explorer.active_ribbon_tab = idx;
                                w.explorer.ribbon_expanded = true;
                            }
                        }
                        return;
                    }
                    tx += *tw;
                }
                // Collapse/expand chevron on far right of tab strip
                let chev_r = DwmRect::new(client.right() - 28, client.y, 24, 24);
                if chev_r.contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.explorer.ribbon_expanded = !w.explorer.ribbon_expanded;
                    }
                    return;
                }
                let ribbon_h = if exp.ribbon_expanded { 92 } else { 0 };
                // Ribbon command buttons on View tab (index 3) when expanded
                if exp.ribbon_expanded && exp.active_ribbon_tab == 3 {
                    let ry = client.y + 24;
                    if DwmRect::new(client.x + 210, ry + 6, 68, 56).contains(x, y) {
                        self.execute_popup_action(PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Tiles));
                        return;
                    }
                    if DwmRect::new(client.x + 282, ry + 6, 68, 56).contains(x, y) {
                        self.execute_popup_action(PopupMenuAction::ExplorerSetView(win_id, ExplorerViewMode::Details));
                        return;
                    }
                }
                // Address / Nav bar (36px directly below tab strip + optional ribbon)
                let nav_bar_y = client.y + 24 + ribbon_h;
                let nav_y = nav_bar_y + 6;
                if DwmRect::new(client.x + 8, nav_y, 24, 24).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_back() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 34, nav_y, 24, 24).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_forward() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 60, nav_y, 24, 24).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_up() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                let body_top = nav_bar_y + 36;
                let body_h = (client.bottom() - 24 - body_top).max(40);
                let nav_w = 188;
                if self.handle_nav_tree_click(win_id, DwmRect::new(client.x, body_top, nav_w, body_h), x, y) {
                    return;
                }
                let content_rect = DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h);
                self.handle_explorer_content_click(win_id, content_rect, &exp, x, y);
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                // Aero nav bar: Back/Forward round buttons
                if DwmRect::new(client.x + 8, client.y + 4, 26, 26).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_back() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 36, client.y + 4, 26, 26).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_forward() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                // Optional Alt-toggled Menu Bar clicks (File | Edit | View | Tools | Help)
                let menu_bar_h = if exp.show_menu_bar { 22 } else { 0 };
                if exp.show_menu_bar && y >= client.y + 36 && y < client.y + 58 {
                    let mut mx = client.x + 6;
                    for (idx, label) in ["File", "Edit", "View", "Tools", "Help"].iter().enumerate() {
                        let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, label);
                        let mr = DwmRect::new(mx, client.y + 38, lw.ceil() as i32 + 12, 18);
                        if mr.contains(x, y) {
                            let drop_id = match idx {
                                0 => 0,
                                1 => 1,
                                2 => 2,
                                3 => 4,
                                _ => 5,
                            };
                            self.open_explorer_dropdown(win_id, drop_id, mr.x, mr.bottom());
                            return;
                        }
                        mx += mr.w + 2;
                    }
                    return;
                }
                // Aero Command Bar (30px): driven by vibe_win::explorer_parity_all_editions::build_win7_command_bar
                let cb = DwmRect::new(client.x, client.y + 36 + menu_bar_h, client.w, 30);
                let placed = Self::layout_win7_command_bar(cb, exp.location);
                for btn in &placed {
                    if btn.rect.contains(x, y) {
                        if btn.index == 0 {
                            self.open_explorer_dropdown(win_id, 6, btn.rect.x, btn.rect.bottom());
                        } else if btn.label == "Open Control Panel" {
                            self.explorer_navigate(win_id, ExplorerLocation::ControlPanel);
                        }
                        return;
                    }
                }
                let body_top = client.y + 36 + menu_bar_h + 30;
                let body_h = (client.bottom() - 52 - body_top).max(40);
                let nav_w = 190;
                if self.handle_nav_tree_click(win_id, DwmRect::new(client.x, body_top, nav_w, body_h), x, y) {
                    return;
                }
                let content_rect = DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h);
                self.handle_explorer_content_click(win_id, content_rect, &exp, x, y);
            }
            _ => {
                // Win 95 / 98 / ME / NT4 / 2000 / XP
                // 1. Menubar: File Edit View Favorites Tools Help
                for (idx, (_, r)) in xp_explorer_menubar_rects(client).iter().enumerate() {
                    if r.contains(x, y) {
                        self.open_explorer_dropdown(win_id, idx, r.x, r.bottom());
                        return;
                    }
                }
                // 2. Standard Buttons toolbar: y+24..y+58
                let tb_y = client.y + 26;
                if DwmRect::new(client.x + 6, tb_y, 64, 28).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_back() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 74, tb_y, 28, 28).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_forward() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 106, tb_y, 28, 28).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        if w.explorer.go_up() {
                            w.title = w.explorer.location.display_title(ed, &user);
                        }
                    }
                    return;
                }
                if DwmRect::new(client.x + 216, tb_y, 72, 28).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.explorer.show_folders_pane = !w.explorer.show_folders_pane;
                    }
                    return;
                }
                if DwmRect::new(client.x + 296, tb_y, 56, 28).contains(x, y) {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.explorer.view_mode = match w.explorer.view_mode {
                            ExplorerViewMode::Tiles => ExplorerViewMode::Details,
                            ExplorerViewMode::Details => ExplorerViewMode::Icons,
                            ExplorerViewMode::Icons => ExplorerViewMode::Tiles,
                        };
                    }
                    return;
                }
                // 3. Body: XP Common Tasks pane OR Classic All Folders tree + Content
                let body_top = client.y + 86;
                let body_h = (client.bottom() - 22 - body_top).max(40);
                let is_xp = ed == WindowsEdition::WinXp;
                let left_w = if is_xp || exp.show_folders_pane { 185 } else { 0 };
                if exp.show_folders_pane {
                    let left_pane = DwmRect::new(client.x, body_top, left_w, body_h);
                    // Classic Folders header [x] close button
                    let close_r = DwmRect::new(left_pane.right() - 17, left_pane.y + 3, 14, 14);
                    if close_r.contains(x, y) {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                            w.explorer.show_folders_pane = false;
                        }
                        return;
                    }
                    if self.handle_nav_tree_click(win_id, left_pane, x, y) {
                        return;
                    }
                } else if is_xp {
                    // XP Common Tasks clickable links
                    let links = xp_task_pane_links(DwmRect::new(client.x, body_top, left_w, body_h));
                    for (r, loc) in links {
                        if r.contains(x, y) {
                            self.explorer_navigate(win_id, loc);
                            return;
                        }
                    }
                }
                let content_x = if !is_xp && left_w > 0 { client.x + left_w + 3 } else { client.x + left_w };
                let content_rect = DwmRect::new(content_x, body_top, (client.right() - content_x).max(80), body_h);
                self.handle_explorer_content_click(win_id, content_rect, &exp, x, y);
            }
        }
    }

    fn handle_nav_tree_click(&mut self, win_id: u32, pane: DwmRect, x: i32, y: i32) -> bool {
        if !pane.contains(x, y) {
            return false;
        }
        let classic_tree = is_classic_edition(self.edition) || self.edition == WindowsEdition::WinXp;
        let row_h = if classic_tree { 18 } else { 21 };
        let row_step = row_h;
        let collapsed = self
            .windows
            .iter()
            .find(|w| w.id == win_id)
            .map(|w| w.explorer.nav_collapsed.clone())
            .unwrap_or_default();
        let items = nav_tree_entries(self.edition);
        let mut cy = if classic_tree { pane.y + 24 } else { pane.y + 4 };
        for entry in items {
            if !entry.is_header {
                if let Some(sec) = entry.section {
                    if collapsed.contains(sec) {
                        continue;
                    }
                }
            }
            let row = DwmRect::new(pane.x + 2, cy, pane.w - 4, row_h);
            if row.contains(x, y) {
                let icon_x = if classic_tree {
                    pane.x + 8 + (entry.depth as i32) * 19
                } else {
                    row.x + 14 + (entry.depth as i32) * 18
                };
                // Clicking the disclosure triangle or [+]/[-] box left of icon toggles section collapse/expand.
                if (entry.is_header || (classic_tree && entry.has_children)) && x < icon_x {
                    if let Some(sec) = entry.section {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                            if !w.explorer.nav_collapsed.remove(sec) {
                                w.explorer.nav_collapsed.insert(sec);
                            }
                        }
                    }
                    return true;
                }
                if let Some(loc) = entry.target {
                    self.explorer_navigate(win_id, loc);
                }
                return true;
            }
            cy += row_step;
        }
        true
    }

    fn handle_explorer_content_click(
        &mut self,
        win_id: u32,
        content: DwmRect,
        exp: &ExplorerState,
        x: i32,
        y: i32,
    ) {
        if !content.contains(x, y) {
            return;
        }
        let user = self.active_username().to_string();
        let entries = explorer_content_entries(exp.location, self.edition, &user);
        let rects = layout_explorer_entries(content, exp, &entries, self.edition);
        for (idx, r) in rects.into_iter().enumerate() {
            if r.contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.explorer.selected_item = Some(idx);
                }
                if let Some(target_loc) = entries[idx].target_loc {
                    self.explorer_navigate(win_id, target_loc);
                } else if let Some(target_app) = entries[idx].target_app {
                    self.open_app(target_app);
                }
                return;
            }
        }
    }

    fn execute_cmd_line(&mut self, win_id: u32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let cmdline = std::mem::take(&mut self.windows[pos].cmd_input);
        let trimmed = cmdline.trim().to_string();
        let prompt_dir = self.active_profile_dir();
        self.windows[pos].cmd_lines.push(format!("{prompt_dir}>{trimmed}"));
        if trimmed.eq_ignore_ascii_case("cls") {
            self.windows[pos].cmd_lines.clear();
            return;
        }
        if trimmed.eq_ignore_ascii_case("exit") {
            self.close_window(win_id);
            return;
        }
        if trimmed.eq_ignore_ascii_case("ver") {
            self.windows[pos].cmd_lines.push(String::new());
            self.windows[pos].cmd_lines.push(cmd_ver_line(self.edition));
            self.windows[pos].cmd_lines.push(String::new());
            return;
        }
        if let Some(launched) = self.try_launch_named_app(&trimmed) {
            self.windows[pos].cmd_lines.push(format!("Launched {launched}."));
            return;
        }
        if !trimmed.is_empty() {
            let res = self.cmd_runtime.run_batch(&trimmed, &format!("{prompt_dir}\\interactive.cmd"), &[]);
            for line in res.stdout.lines() {
                self.windows[pos].cmd_lines.push(line.to_string());
            }
            for line in res.stderr.lines() {
                self.windows[pos].cmd_lines.push(line.to_string());
            }
        }
        let lines = &mut self.windows[pos].cmd_lines;
        if lines.len() > 200 {
            lines.drain(0..(lines.len() - 200));
        }
    }

    fn execute_powershell_line(&mut self, win_id: u32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let (trimmed, cwd) = {
            let Some(ps) = self.windows[pos].ps.as_mut() else {
                return;
            };
            let cmdline = std::mem::take(&mut ps.input);
            let trimmed = cmdline.trim().to_string();
            let cwd = ps.env.cwd.clone();
            ps.lines.push(format!("PS {cwd}> {trimmed}"));
            (trimmed, cwd)
        };
        if trimmed.is_empty() {
            return;
        }
        if trimmed.eq_ignore_ascii_case("cls")
            || trimmed.eq_ignore_ascii_case("clear")
            || trimmed.eq_ignore_ascii_case("clear-host")
        {
            if let Some(ps) = self.windows[pos].ps.as_mut() {
                ps.lines.clear();
            }
            return;
        }
        if trimmed.eq_ignore_ascii_case("exit") {
            self.close_window(win_id);
            return;
        }
        // Handle interactive directory changes (cd / Set-Location / sl)
        let lower = trimmed.to_ascii_lowercase();
        if let Some(rest) = lower
            .strip_prefix("cd ")
            .or_else(|| lower.strip_prefix("set-location "))
            .or_else(|| lower.strip_prefix("sl "))
        {
            let target = trimmed[trimmed.len() - rest.len()..].trim().trim_matches('"');
            if let Some(ps) = self.windows[pos].ps.as_mut() {
                let resolved = ps.env.resolve_path(target);
                if ps.env.vfs.is_dir(&resolved) {
                    ps.env.cwd = resolved;
                } else {
                    ps.lines.push(format!(
                        "Set-Location : Cannot find path '{target}' because it does not exist."
                    ));
                }
            }
            return;
        }
        let _ = cwd;
        let Some(ps) = self.windows[pos].ps.as_mut() else {
            return;
        };
        let out = run_powershell(&mut ps.env, &[&trimmed]);
        for line in out.stdout.lines() {
            ps.lines.push(line.to_string());
        }
        for line in out.stderr.lines() {
            ps.lines.push(line.to_string());
        }
        if ps.lines.len() > 300 {
            let excess = ps.lines.len() - 300;
            ps.lines.drain(0..excess);
        }
    }

    fn win7_all_programs_entries() -> &'static [(&'static str, Option<NativeAppKind>)] {
        &[
            ("Default Programs", Some(NativeAppKind::Explorer)),
            ("Internet Explorer", Some(NativeAppKind::Explorer)),
            ("Windows Explorer", Some(NativeAppKind::Explorer)),
            ("Notepad", Some(NativeAppKind::Notepad)),
            ("Calculator", Some(NativeAppKind::Calculator)),
            ("Paint", Some(NativeAppKind::Paint)),
            ("WordPad", Some(NativeAppKind::WordPad)),
            ("Command Prompt", Some(NativeAppKind::CmdPrompt)),
            ("Task Manager", Some(NativeAppKind::TaskManager)),
            ("Accessories", None),
            ("Games", None),
            ("Maintenance", None),
        ]
    }

    fn win7_start_search_matches(&self) -> Vec<(&'static str, NativeAppKind)> {
        let q = self.start_search_query.to_ascii_lowercase();
        let catalog: &[(&'static str, NativeAppKind)] = &[
            ("Windows Explorer", NativeAppKind::Explorer),
            ("Command Prompt", NativeAppKind::CmdPrompt),
            ("Notepad", NativeAppKind::Notepad),
            ("Paint", NativeAppKind::Paint),
            ("Calculator", NativeAppKind::Calculator),
            ("WordPad", NativeAppKind::WordPad),
            ("Task Manager", NativeAppKind::TaskManager),
            ("Registry Editor", NativeAppKind::Regedit),
            ("Run", NativeAppKind::RunDialog),
        ];
        catalog
            .iter()
            .copied()
            .filter(|(label, _)| label.to_ascii_lowercase().contains(&q))
            .collect()
    }

    fn handle_char_input(&mut self, ch: char) {
        if self.is_start_menu_open() && matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista) {
            match ch {
                '\r' | '\n' => {
                    if let Some((_, app)) = self.win7_start_search_matches().first().copied() {
                        self.open_app(app);
                    }
                }
                '\x08' => {
                    self.start_search_query.pop();
                }
                c if !c.is_control() => {
                    if self.start_search_query.len() < 48 {
                        self.start_search_query.push(c);
                    }
                }
                _ => {}
            }
            return;
        }
        let Some(win_id) = self.focused_win else {
            return;
        };
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        match self.windows[pos].app {
            NativeAppKind::CmdPrompt => match ch {
                '\r' | '\n' => self.execute_cmd_line(win_id),
                '\x08' => {
                    self.windows[pos].cmd_input.pop();
                }
                c if !c.is_control() => {
                    if self.windows[pos].cmd_input.len() < 120 {
                        self.windows[pos].cmd_input.push(c);
                    }
                }
                _ => {}
            },
            NativeAppKind::PowerShell => match ch {
                '\r' | '\n' => self.execute_powershell_line(win_id),
                '\x08' => {
                    if let Some(ps) = self.windows[pos].ps.as_mut() {
                        ps.input.pop();
                    }
                }
                c if !c.is_control() => {
                    if let Some(ps) = self.windows[pos].ps.as_mut() {
                        if ps.input.len() < 160 {
                            ps.input.push(c);
                        }
                    }
                }
                _ => {}
            },
            NativeAppKind::WordPad => {
                if let Some(wp) = self.windows[pos].wordpad.as_mut() {
                    match ch {
                        '\r' | '\n' => {
                            let next_idx = wp.app.paragraphs.len();
                            wp.app.set_paragraph_style(next_idx, wp.active_align, false);
                        }
                        '\x08' => {
                            if let Some(para) = wp.app.paragraphs.last_mut() {
                                while let Some(run) = para.runs.last_mut() {
                                    if run.text.pop().is_some() {
                                        wp.app.dirty = true;
                                        if run.text.is_empty() {
                                            para.runs.pop();
                                        }
                                        break;
                                    } else {
                                        para.runs.pop();
                                    }
                                }
                                if para.runs.is_empty() && wp.app.paragraphs.len() > 1 {
                                    wp.app.paragraphs.pop();
                                }
                            }
                        }
                        c if !c.is_control() => {
                            let para_idx = wp.app.paragraphs.len().saturating_sub(1);
                            let fmt = wp.active_format.clone();
                            let s = c.to_string();
                            if let Some(para) = wp.app.paragraphs.get_mut(para_idx) {
                                if let Some(last_run) = para.runs.last_mut() {
                                    if last_run.format == fmt {
                                        last_run.text.push(c);
                                        wp.app.dirty = true;
                                        return;
                                    }
                                }
                            }
                            wp.app.append_run(para_idx, &s, fmt);
                        }
                        _ => {}
                    }
                }
            }
            NativeAppKind::CharMap => {
                if let Some(cm) = self.windows[pos].charmap.as_mut() {
                    match ch {
                        '\r' | '\n' => {
                            if let Some(z) = cm.app.zoomed_char {
                                cm.app.copy_buffer.push(z);
                            }
                        }
                        '\x08' => {
                            cm.app.copy_buffer.pop();
                        }
                        c if !c.is_control() => {
                            cm.app.zoom_char(c);
                        }
                        _ => {}
                    }
                }
            }
            NativeAppKind::Notepad => match ch {
                '\r' | '\n' => {
                    self.windows[pos].notepad_lines.push(String::new());
                }
                '\x08' => {
                    let lines = &mut self.windows[pos].notepad_lines;
                    if let Some(last) = lines.last_mut() {
                        if last.pop().is_none() && lines.len() > 1 {
                            lines.pop();
                        }
                    }
                }
                c if !c.is_control() => {
                    let lines = &mut self.windows[pos].notepad_lines;
                    if lines.is_empty() {
                        lines.push(String::new());
                    }
                    if let Some(last) = lines.last_mut() {
                        last.push(c);
                    }
                }
                _ => {}
            },
            NativeAppKind::Calculator => match ch {
                '0'..='9' => {
                    let s = ch.to_string();
                    self.windows[pos].calc.press(&s);
                }
                '.' => self.windows[pos].calc.press("."),
                '+' => self.windows[pos].calc.press("+"),
                '-' => self.windows[pos].calc.press("-"),
                '*' => self.windows[pos].calc.press("*"),
                '/' => self.windows[pos].calc.press("/"),
                '%' => self.windows[pos].calc.press("%"),
                '=' | '\r' | '\n' => self.windows[pos].calc.press("="),
                '\x08' => self.windows[pos].calc.press("Backspace"),
                'c' | 'C' => self.windows[pos].calc.press("C"),
                _ => {}
            },
            NativeAppKind::RunDialog => match ch {
                '\r' | '\n' => self.execute_run_dialog(win_id),
                '\x08' => {
                    self.windows[pos].run_input.pop();
                    self.windows[pos].run_error = None;
                }
                c if !c.is_control() => {
                    if self.windows[pos].run_input.len() < 80 {
                        self.windows[pos].run_input.push(c);
                        self.windows[pos].run_error = None;
                    }
                }
                _ => {}
            },
            NativeAppKind::AboutWindows => {
                if matches!(ch, '\r' | '\n') {
                    self.close_window(win_id);
                }
            }
            _ => {}
        }
    }

    fn try_launch_named_app(&mut self, raw: &str) -> Option<&'static str> {
        let lower = raw.trim().to_ascii_lowercase();
        let cmd = lower
            .strip_suffix(".exe")
            .or_else(|| lower.strip_suffix(".msc"))
            .unwrap_or(&lower);
        match cmd {
            "notepad" => {
                self.open_app(NativeAppKind::Notepad);
                Some("Notepad")
            }
            "wordpad" | "write" => {
                self.open_app(NativeAppKind::WordPad);
                Some("WordPad")
            }
            "calc" => {
                self.open_app(NativeAppKind::Calculator);
                Some("Calculator")
            }
            "mspaint" | "paint" => {
                self.open_app(NativeAppKind::Paint);
                Some("Paint")
            }
            "cmd" | "command" => {
                self.open_app(NativeAppKind::CmdPrompt);
                Some("Command Prompt")
            }
            "powershell" | "pwsh" => {
                self.open_app(NativeAppKind::PowerShell);
                Some("Windows PowerShell")
            }
            "regedit" | "regedt32" => {
                self.open_app(NativeAppKind::Regedit);
                Some("Registry Editor")
            }
            "charmap" => {
                self.open_app(NativeAppKind::CharMap);
                Some("Character Map")
            }
            "msinfo32" => {
                self.open_app(NativeAppKind::MsInfo32);
                Some("System Information")
            }
            "dxdiag" => {
                self.open_app(NativeAppKind::DxDiag);
                Some("DirectX Diagnostic Tool")
            }
            "eventvwr" => {
                self.open_app(NativeAppKind::EventVwr);
                Some("Event Viewer")
            }
            "perfmon" => {
                self.open_app(NativeAppKind::PerfMon);
                Some("Performance Monitor")
            }
            "resmon" => {
                let wid = self.open_app(NativeAppKind::PerfMon);
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == wid) {
                    w.title = "Resource Monitor".to_string();
                    if let Some(pm) = w.perfmon.as_mut() {
                        pm.view_resmon = true;
                    }
                }
                Some("Resource Monitor")
            }
            "control" => {
                self.open_explorer_at(ExplorerLocation::ControlPanel);
                Some("Control Panel")
            }
            "taskmgr" => {
                self.open_app(NativeAppKind::TaskManager);
                Some("Task Manager")
            }
            "explorer" => {
                self.open_app(NativeAppKind::Explorer);
                Some("Explorer")
            }
            "winver" => {
                self.open_app(NativeAppKind::AboutWindows);
                Some("About Windows")
            }
            "progman" => {
                self.open_app(NativeAppKind::ProgramManager);
                Some("Program Manager")
            }
            "msdos" => {
                self.open_app(NativeAppKind::MsDosExecutive);
                Some("MS-DOS Executive")
            }
            _ => None,
        }
    }

    fn execute_run_dialog(&mut self, win_id: u32) {
        let raw = self
            .windows
            .iter()
            .find(|w| w.id == win_id)
            .map(|w| w.run_input.trim().to_string())
            .unwrap_or_default();
        if raw.is_empty() {
            return;
        }
        if self.try_launch_named_app(&raw).is_some() {
            self.close_window(win_id);
        } else if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
            w.run_error = Some(format!("Windows cannot find '{raw}'."));
        }
    }

    fn handle_run_dialog_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let (ok_r, cancel_r, browse_r) = run_dialog_button_rects(client);
        if ok_r.contains(x, y) {
            self.execute_run_dialog(win_id);
        } else if cancel_r.contains(x, y) {
            self.close_window(win_id);
        } else if browse_r.contains(x, y) {
            self.open_explorer_at(ExplorerLocation::DriveC);
        }
    }

    fn handle_about_windows_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let ok_r = about_windows_ok_rect(client);
        if ok_r.contains(x, y) {
            self.close_window(win_id);
        }
    }

    fn handle_regedit_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let Some(reg) = self.windows[pos].regedit.as_mut() else {
            return;
        };
        let top_y = client.y + 48; // menubar (22) + address bar (26)
        let body_h = (client.h - 48 - 22).max(40);
        let split_x = client.x + (client.w * 36 / 100).clamp(160, 280);
        let left_pane = DwmRect::new(client.x + 2, top_y, (split_x - client.x - 4).max(40), body_h);
        let right_pane = DwmRect::new(split_x + 2, top_y, (client.right() - split_x - 4).max(40), body_h);
        if left_pane.contains(x, y) {
            let row_h = 20;
            let row_idx = ((y - left_pane.y - 4) / row_h) as usize;
            let rows = reg.visible_tree_rows();
            if let Some((full_path, _name, _depth, has_children, is_exp)) = rows.get(row_idx) {
                reg.app.selected_path = full_path.clone();
                reg.selected_value_idx = None;
                if *has_children {
                    if *is_exp {
                        reg.expanded.remove(full_path);
                    } else {
                        reg.expanded.insert(full_path.clone());
                    }
                }
            }
        } else if right_pane.contains(x, y) {
            let list_y = right_pane.y + 22;
            if y >= list_y {
                let row_idx = ((y - list_y) / 20) as usize;
                reg.selected_value_idx = Some(row_idx);
            }
        }
    }

    fn handle_wordpad_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let Some(wp) = self.windows[pos].wordpad.as_mut() else {
            return;
        };
        let tb_y = client.y + 24;
        let btn_specs = [
            (DwmRect::new(client.x + 150, tb_y + 4, 24, 22), "B"),
            (DwmRect::new(client.x + 178, tb_y + 4, 24, 22), "I"),
            (DwmRect::new(client.x + 206, tb_y + 4, 24, 22), "U"),
            (DwmRect::new(client.x + 242, tb_y + 4, 34, 22), "L"),
            (DwmRect::new(client.x + 280, tb_y + 4, 34, 22), "C"),
            (DwmRect::new(client.x + 318, tb_y + 4, 34, 22), "R"),
            (DwmRect::new(client.x + 364, tb_y + 4, 44, 22), "Undo"),
            (DwmRect::new(client.x + 412, tb_y + 4, 44, 22), "Redo"),
        ];
        for (r, tag) in btn_specs {
            if r.contains(x, y) {
                match tag {
                    "B" => wp.active_format.bold = !wp.active_format.bold,
                    "I" => wp.active_format.italic = !wp.active_format.italic,
                    "U" => wp.active_format.underline = !wp.active_format.underline,
                    "L" => {
                        wp.active_align = ParagraphAlign::Left;
                        let idx = wp.app.paragraphs.len().saturating_sub(1);
                        wp.app.set_paragraph_style(idx, ParagraphAlign::Left, false);
                    }
                    "C" => {
                        wp.active_align = ParagraphAlign::Center;
                        let idx = wp.app.paragraphs.len().saturating_sub(1);
                        wp.app.set_paragraph_style(idx, ParagraphAlign::Center, false);
                    }
                    "R" => {
                        wp.active_align = ParagraphAlign::Right;
                        let idx = wp.app.paragraphs.len().saturating_sub(1);
                        wp.app.set_paragraph_style(idx, ParagraphAlign::Right, false);
                    }
                    "Undo" => {
                        wp.app.undo();
                    }
                    "Redo" => {
                        wp.app.redo();
                    }
                    _ => {}
                }
                return;
            }
        }
    }

    fn handle_charmap_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let Some(cm) = self.windows[pos].charmap.as_mut() else {
            return;
        };
        // Prev / Next Unicode block buttons
        let prev_btn = DwmRect::new(client.right() - 220, client.y + 8, 22, 22);
        let next_btn = DwmRect::new(client.right() - 32, client.y + 8, 22, 22);
        if prev_btn.contains(x, y) {
            if cm.app.selected_block_index == 0 {
                cm.app.selected_block_index = BMP_BLOCKS.len() - 1;
            } else {
                cm.app.selected_block_index -= 1;
            }
            return;
        }
        if next_btn.contains(x, y) {
            cm.app.selected_block_index = (cm.app.selected_block_index + 1) % BMP_BLOCKS.len();
            return;
        }
        // Select / Copy buttons at bottom
        let bot_y = client.bottom() - 52;
        let sel_btn = DwmRect::new(client.right() - 144, bot_y, 64, 24);
        let copy_btn = DwmRect::new(client.right() - 74, bot_y, 64, 24);
        if sel_btn.contains(x, y) {
            if let Some(ch) = cm.app.zoomed_char {
                cm.app.copy_buffer.push(ch);
            }
            return;
        }
        if copy_btn.contains(x, y) {
            cm.app.clipboard = cm.app.copy_buffer.clone();
            return;
        }
        // Glyph grid (16 cols)
        let grid_x = client.x + 12;
        let grid_y = client.y + 40;
        let grid_w = (client.w - 24).max(160);
        let grid_h = (client.h - 104).max(120);
        let cols = 16i32;
        let cell_w = (grid_w / cols).max(20);
        let cell_h = 26i32;
        let rows_vis = (grid_h / cell_h).max(1);
        let grid_rect = DwmRect::new(grid_x, grid_y, cell_w * cols, cell_h * rows_vis);
        if grid_rect.contains(x, y) {
            let c = (x - grid_x) / cell_w;
            let r = (y - grid_y) / cell_h;
            let idx = (r * cols + c) as usize;
            let chars = cm.app.current_block_chars();
            if let Some(&ch) = chars.get(idx) {
                if cm.app.zoomed_char == Some(ch) {
                    cm.app.copy_buffer.push(ch);
                } else {
                    cm.app.zoom_char(ch);
                }
            }
        }
    }

    fn handle_msinfo32_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let Some(mi) = self.windows[pos].msinfo32.as_mut() else {
            return;
        };
        let top_y = client.y + 24;
        let body_h = (client.h - 24 - 22).max(40);
        let split_x = client.x + (client.w * 32 / 100).clamp(160, 240);
        let left_pane = DwmRect::new(client.x + 2, top_y, (split_x - client.x - 4).max(40), body_h);
        if left_pane.contains(x, y) {
            let row_idx = ((y - left_pane.y - 4) / 20) as usize;
            let cats = mi.flat_categories();
            if let Some((name, _)) = cats.get(row_idx) {
                mi.app.selected_category = name.clone();
            }
        }
    }

    fn handle_dxdiag_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let tabs = [
            (DxDiagTab::System, DwmRect::new(client.x + 12, client.y + 10, 84, 24)),
            (DxDiagTab::Display, DwmRect::new(client.x + 98, client.y + 10, 84, 24)),
            (DxDiagTab::Sound, DwmRect::new(client.x + 184, client.y + 10, 84, 24)),
            (DxDiagTab::Input, DwmRect::new(client.x + 270, client.y + 10, 84, 24)),
        ];
        for (tab, r) in tabs {
            if r.contains(x, y) {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    if let Some(dx) = w.dxdiag.as_mut() {
                        dx.app.active_tab = tab;
                    }
                }
                return;
            }
        }
        let bot_y = client.bottom() - 34;
        let next_btn = DwmRect::new(client.right() - 252, bot_y, 82, 24);
        let exit_btn = DwmRect::new(client.right() - 80, bot_y, 68, 24);
        if next_btn.contains(x, y) {
            if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                if let Some(dx) = w.dxdiag.as_mut() {
                    dx.app.active_tab = match dx.app.active_tab {
                        DxDiagTab::System => DxDiagTab::Display,
                        DxDiagTab::Display => DxDiagTab::Sound,
                        DxDiagTab::Sound => DxDiagTab::Input,
                        DxDiagTab::Input => DxDiagTab::System,
                    };
                }
            }
        } else if exit_btn.contains(x, y) {
            self.close_window(win_id);
        }
    }

    fn handle_eventvwr_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let Some(ev) = self.windows[pos].eventvwr.as_mut() else {
            return;
        };
        let top_y = client.y + 24;
        let body_h = (client.h - 24 - 22).max(60);
        let split_x = client.x + (client.w * 28 / 100).clamp(150, 220);
        let left_pane = DwmRect::new(client.x + 2, top_y, (split_x - client.x - 4).max(40), body_h);
        let right_w = (client.right() - split_x - 4).max(80);
        let list_h = (body_h * 55 / 100).max(80);
        let list_pane = DwmRect::new(split_x + 2, top_y, right_w, list_h);

        let channels = [
            EventChannel::Application,
            EventChannel::Security,
            EventChannel::Setup,
            EventChannel::System,
        ];
        if left_pane.contains(x, y) {
            let row_idx = ((y - left_pane.y - 44) / 22) as isize;
            if row_idx >= 0 && (row_idx as usize) < channels.len() {
                ev.app.selected_channel = channels[row_idx as usize];
                ev.selected_idx = 0;
            }
        } else if list_pane.contains(x, y) {
            let data_y = list_pane.y + 22;
            if y >= data_y {
                let row = ((y - data_y) / 20) as usize;
                let count = ev.app.count(ev.app.selected_channel);
                if row < count {
                    ev.selected_idx = row;
                }
            }
        }
    }

    fn handle_perfmon_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let Some(pm) = self.windows[pos].perfmon.as_mut() else {
            return;
        };
        let tab_pm = DwmRect::new(client.x + 10, client.y + 8, 148, 24);
        let tab_rm = DwmRect::new(client.x + 162, client.y + 8, 132, 24);
        let sample_btn = DwmRect::new(client.right() - 104, client.y + 8, 92, 24);
        if tab_pm.contains(x, y) {
            pm.view_resmon = false;
            self.windows[pos].title = "Performance Monitor".to_string();
        } else if tab_rm.contains(x, y) {
            pm.view_resmon = true;
            self.windows[pos].title = "Resource Monitor".to_string();
        } else if sample_btn.contains(x, y) {
            pm.push_live_sample();
        }
    }

    fn handle_msdos_exec_click(&mut self, win_id: u32, client: DwmRect, x: i32, y: i32) {
        // Drive buttons: [A:] and [C:]
        let drive_a = DwmRect::new(client.x + 8, client.y + 26, 36, 20);
        let drive_c = DwmRect::new(client.x + 48, client.y + 26, 36, 20);
        if drive_a.contains(x, y) {
            if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                w.msdos_drive = 'A';
                w.msdos_selected = None;
            }
            return;
        }
        if drive_c.contains(x, y) {
            if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                w.msdos_drive = 'C';
                w.msdos_selected = None;
            }
            return;
        }
        // Menubar: File View Special
        let mb = DwmRect::new(client.x, client.y, client.w, 22);
        if mb.contains(x, y) {
            if x < client.x + 46 {
                self.open_popup_clamped(PopupMenu {
                    x: client.x + 2,
                    y: client.y + 22,
                    w: 150,
                    items: vec![
                        PopupMenuItem::item("Run...", "", PopupMenuAction::OpenApp(NativeAppKind::RunDialog)),
                        PopupMenuItem::item("About Windows...", "", PopupMenuAction::OpenApp(NativeAppKind::AboutWindows)),
                        PopupMenuItem::sep(),
                        PopupMenuItem::item("Close", "", PopupMenuAction::CloseWindow(win_id)),
                    ],
                    dark: false,
                    rounded: false,
                    source_win: Some(win_id),
                    source_menu_idx: Some(0),
                });
            }
            return;
        }
        // Clickable file list entries
        let list_y = client.y + 56;
        let col_w = ((client.w - 24) / 3).max(120);
        let entries = msdos_exec_entries();
        for (idx, entry) in entries.iter().enumerate() {
            let col = (idx / 8) as i32;
            let row = (idx % 8) as i32;
            let r = DwmRect::new(client.x + 12 + col * col_w, list_y + row * 22, col_w - 8, 20);
            if r.contains(x, y) {
                let already_selected = self
                    .windows
                    .iter()
                    .find(|w| w.id == win_id)
                    .is_some_and(|w| w.msdos_selected == Some(idx));
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.msdos_selected = Some(idx);
                }
                if already_selected || entry.name.ends_with(".EXE") {
                    if let Some(loc) = entry.explorer_loc {
                        self.open_explorer_at(loc);
                    } else {
                        self.open_app(entry.app);
                    }
                }
                return;
            }
        }
    }

    fn taskbar_window_rects(&self) -> Vec<(u32, DwmRect)> {
        let th = self.taskbar_height();
        if th <= 0 {
            return Vec::new();
        }
        // Win7/10/11 combine running windows with pinned taskbar icons.
        if matches!(
            self.edition,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        ) {
            return Vec::new();
        }
        let ty = self.height as i32 - th;
        let start = self.start_button_rect();
        let mut x = if self.edition == WindowsEdition::WinXp {
            start.x + start.w + 96
        } else {
            // Classic: Start (54px) + 3px gap + 2px etched separator + 2px gap + 3px gripper + 4px gap
            start.right() + 14
        };
        let btn_w = 152;
        let btn_y = if self.edition == WindowsEdition::WinXp { ty + 3 } else { ty + 4 };
        let btn_h = if self.edition == WindowsEdition::WinXp { th - 6 } else { 22 };
        let mut out = Vec::with_capacity(self.windows.len());
        for w in &self.windows {
            if x + btn_w > self.width as i32 - 124 {
                break;
            }
            out.push((w.id, DwmRect::new(x, btn_y, btn_w, btn_h)));
            x += btn_w + 3;
        }
        out
    }

    #[allow(dead_code)]
    pub fn cmd_output_snapshot(&self) -> Option<String> {
        self.windows
            .iter()
            .find(|w| w.app == NativeAppKind::CmdPrompt)
            .map(|w| w.cmd_lines.join("\n"))
    }

    #[allow(dead_code)]
    pub fn powershell_output_snapshot(&self) -> Option<String> {
        self.windows
            .iter()
            .find(|w| w.app == NativeAppKind::PowerShell)
            .and_then(|w| w.ps.as_ref())
            .map(|ps| ps.lines.join("\n"))
    }

    fn sprite_for_app(&self, app: NativeAppKind) -> Option<&RgbaSprite> {
        match app {
            NativeAppKind::CmdPrompt | NativeAppKind::PowerShell => self.assets.icon_cmd.as_ref(),
            NativeAppKind::Notepad | NativeAppKind::WordPad => self.assets.icon_notepad.as_ref(),
            NativeAppKind::Explorer => self.assets.icon_explorer.as_ref().or(self.assets.icon_computer.as_ref()),
            NativeAppKind::TaskManager | NativeAppKind::PerfMon => self.assets.icon_taskmgr.as_ref(),
            NativeAppKind::ProgramManager | NativeAppKind::MsDosExecutive | NativeAppKind::MsInfo32 => {
                self.assets.icon_computer.as_ref()
            }
            NativeAppKind::Paint => self.assets.icon_mspaint.as_ref(),
            NativeAppKind::Calculator | NativeAppKind::CharMap => self.assets.icon_calc.as_ref(),
            NativeAppKind::RunDialog | NativeAppKind::Regedit | NativeAppKind::EventVwr => {
                self.assets.icon_settings.as_ref().or(self.assets.icon_control_panel.as_ref()).or(self.assets.icon_cmd.as_ref())
            }
            NativeAppKind::AboutWindows | NativeAppKind::DxDiag => {
                self.assets.icon_computer.as_ref().or(self.assets.icon_start_flag.as_ref())
            }
        }
    }

    fn sprite_for_pinned(&self, kind: PinnedIconKind) -> Option<&RgbaSprite> {
        match kind {
            PinnedIconKind::Explorer => self.assets.icon_explorer.as_ref().or(self.assets.icon_folder.as_ref()),
            PinnedIconKind::Browser => self.assets.icon_browser.as_ref().or(self.assets.icon_network.as_ref()),
            PinnedIconKind::Cmd => self.assets.icon_cmd.as_ref(),
            PinnedIconKind::Notepad => self.assets.icon_notepad.as_ref(),
            PinnedIconKind::TaskMgr => self.assets.icon_taskmgr.as_ref(),
        }
    }

    fn draw_desktop_icons(&self, surf: &mut Surface) {
        if self.edition == WindowsEdition::Win31 {
            return;
        }
        let dm = DesktopIconMetrics::for_edition(self.edition);
        let (cell_w, cell_h) = Self::desktop_icon_cell_size(self.edition);
        let icon_sz: u32 = 32;
        let font_style = edition_ui_regular(self.edition);
        let font_px = dm.font_size_px;
        let wrap_w = (cell_w - 4) as f32;
        let sel_r = dm.selection_radius as f32;

        for icon in &self.shortcuts {
            let cell = DwmRect::new(icon.x, icon.y, cell_w, cell_h);
            let hover = cell.contains(self.mouse_x, self.mouse_y);
            if icon.selected {
                fill_rounded_rect_aa(surf, cell, sel_r, sel_r, sel_r, sel_r, dm.selection_fill);
                stroke_rounded_rect_aa(surf, cell, sel_r, sel_r, sel_r, sel_r, dm.selection_border);
            } else if hover && dm.hover_fill.a > 0 {
                fill_rounded_rect_aa(surf, cell, sel_r, sel_r, sel_r, sel_r, dm.hover_fill);
                stroke_rounded_rect_aa(surf, cell, sel_r, sel_r, sel_r, sel_r, dm.hover_border);
            }
            let sprite = match icon.app {
                NativeAppKind::Explorer if icon.id == 2 => self.assets.icon_recycle_bin.as_ref(),
                NativeAppKind::Explorer if icon.id == 6 => self.assets.icon_user_folder.as_ref().or(self.assets.icon_folder.as_ref()),
                NativeAppKind::Explorer if icon.id == 7 => self.assets.icon_browser.as_ref().or(self.assets.icon_network.as_ref()),
                NativeAppKind::Explorer => self.assets.icon_computer.as_ref(),
                other => self.sprite_for_app(other),
            };
            let ix = icon.x + (cell_w - icon_sz as i32) / 2;
            let iy = icon.y + 2;
            if let Some(sp) = sprite {
                blit_sprite_scaled(surf, sp, ix, iy, icon_sz, icon_sz);
            } else {
                fill_rounded_rect_aa(surf, DwmRect::new(ix, iy, icon_sz as i32, icon_sz as i32), 5.0, 5.0, 5.0, 5.0, Rgba8::new(72, 132, 214, 255));
            }

            // Edition-exact desktop icon label centered at y + 36:
            // solid #3A6EA5 / transparent on Win2k, crisp 1px drop shadow on XP/7/10/11.
            let label_y = icon.y + 36;
            let (lw, _, _) = measure_text_ft(font_style, font_px, icon.label);
            let lines: Vec<&str> = if lw <= wrap_w || !icon.label.contains(' ') {
                vec![icon.label]
            } else if let Some((l1, l2)) = icon.label.split_once(' ') {
                vec![l1, l2]
            } else {
                vec![icon.label]
            };

            let line_h = 13;
            for (line_idx, line) in lines.iter().enumerate() {
                let (w_line, _, _) = measure_text_ft(font_style, font_px, line);
                let tx = (icon.x + ((cell_w as f32 - w_line) * 0.5).round() as i32).max(2);
                let ty = label_y + (line_idx as i32) * line_h;
                if let Some(bg) = dm.opaque_label_bg {
                    if icon.selected {
                        let pill = DwmRect::new(tx - 2, ty - 1, w_line.ceil() as i32 + 4, line_h);
                        surf.fill_rect(pill, dm.selection_fill);
                    } else if self.edition != WindowsEdition::Win2000 {
                        let pill = DwmRect::new(tx - 2, ty - 1, w_line.ceil() as i32 + 4, line_h);
                        surf.fill_rect(pill, bg);
                    }
                    draw_text_ft(surf, tx, ty, font_style, font_px, line, dm.label_color, surf.width as i32 - 2);
                } else {
                    draw_text_shadow_ft(
                        surf,
                        tx,
                        ty,
                        font_style,
                        font_px,
                        line,
                        dm.label_color,
                        Rgba8::new(0, 0, 0, 185),
                        surf.width as i32 - 2,
                    );
                }
            }
        }
    }

    fn draw_windows(&mut self, surf: &mut Surface) {
        let focused = self.focused_win;
        let mut blur_scratch = std::mem::take(&mut self.win7_blur_scratch);

        for win in &self.windows {
            if win.minimized {
                continue;
            }
            let active = Some(win.id) == focused;
            let b = win.bounds;
            let (min_btn, max_btn, close_btn, client, tb_h) = self.window_layout(b);
            let close_hover = close_btn.contains(self.mouse_x, self.mouse_y);
            let min_hover = min_btn.contains(self.mouse_x, self.mouse_y);
            let max_hover = max_btn.contains(self.mouse_x, self.mouse_y);

            match self.edition {
                WindowsEdition::WinXp => {
                    draw_drop_shadow(surf, b, 6.0, 12, if active { 78 } else { 42 });
                    let luna_real = real_xp_luna_sprites();
                    let tb = DwmRect::new(b.x, b.y, b.w, tb_h);
                    let frame_idx = if active { 0 } else { 1 };
                    let drew_real_frame = if let Some(lr) = luna_real {
                        if let (Some(cap), Some(fl), Some(fr), Some(fb)) = (
                            lr.frame_caption.as_ref(),
                            lr.frame_left.as_ref(),
                            lr.frame_right.as_ref(),
                            lr.frame_bottom.as_ref(),
                        ) {
                            // Authentic NT 5.1 Luna Blue 9-sliced frame bitmaps (blue.ini SizingMargins)
                            let side_h = (b.h - tb_h - 4).max(0);
                            blit_sprite_strip_9slice(surf, cap, frame_idx, 2, (28, 35, 9, 17), tb);
                            blit_sprite_strip_9slice(
                                surf,
                                fl,
                                frame_idx,
                                2,
                                (2, 2, 0, 0),
                                DwmRect::new(b.x, b.y + tb_h, 4, side_h),
                            );
                            blit_sprite_strip_9slice(
                                surf,
                                fr,
                                frame_idx,
                                2,
                                (2, 2, 0, 0),
                                DwmRect::new(b.right() - 4, b.y + tb_h, 4, side_h),
                            );
                            blit_sprite_strip_9slice(
                                surf,
                                fb,
                                frame_idx,
                                2,
                                (5, 5, 2, 2),
                                DwmRect::new(b.x, b.bottom() - 4, b.w, 4),
                            );
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    };

                    if !drew_real_frame {
                        // Fallback: procedural Luna blue rounded-top frame (4px glossy #0054E3 side/bottom borders)
                        let border_c = if active { Rgba8::new(0, 84, 227, 255) } else { Rgba8::new(122, 150, 223, 255) };
                        let inner_sheen = if active { Rgba8::new(22, 106, 238, 255) } else { Rgba8::new(155, 181, 236, 255) };
                        let outer_edge = if active { Rgba8::new(0, 60, 158, 255) } else { Rgba8::new(104, 130, 198, 255) };
                        fill_rounded_rect_aa(surf, b, 6.0, 6.0, 0.0, 0.0, border_c);
                        surf.fill_rect(DwmRect::new(b.x + 1, b.y + tb_h, 1, (b.h - tb_h - 1).max(0)), inner_sheen);
                        surf.fill_rect(DwmRect::new(b.right() - 2, b.y + tb_h, 1, (b.h - tb_h - 1).max(0)), inner_sheen);
                        surf.fill_rect(DwmRect::new(b.x + 1, b.bottom() - 2, (b.w - 2).max(0), 1), inner_sheen);
                        surf.fill_rect(DwmRect::new(b.x + 3, b.y + tb_h, 1, (b.h - tb_h - 3).max(0)), outer_edge);
                        surf.fill_rect(DwmRect::new(b.right() - 4, b.y + tb_h, 1, (b.h - tb_h - 3).max(0)), outer_edge);
                        surf.fill_rect(DwmRect::new(b.x + 3, b.bottom() - 4, (b.w - 6).max(0), 1), outer_edge);

                        if let Some(sp) = self.assets.luna_caption_bar.as_ref() {
                            blit_sprite_strip_frame(surf, sp, frame_idx, 2, tb);
                        } else if active {
                            let active_stops = [
                                (0.00, Rgba8::new(0, 88, 238, 255)),
                                (0.08, Rgba8::new(53, 147, 255, 255)),
                                (0.15, Rgba8::new(40, 142, 255, 255)),
                                (0.24, Rgba8::new(18, 125, 255, 255)),
                                (0.35, Rgba8::new(3, 111, 252, 255)),
                                (0.48, Rgba8::new(2, 98, 238, 255)),
                                (0.62, Rgba8::new(0, 87, 229, 255)),
                                (0.74, Rgba8::new(0, 84, 227, 255)),
                                (0.82, Rgba8::new(0, 85, 235, 255)),
                                (0.90, Rgba8::new(0, 91, 245, 255)),
                                (0.96, Rgba8::new(2, 106, 254, 255)),
                                (1.00, Rgba8::new(0, 98, 239, 255)),
                            ];
                            fill_rounded_multistop_vgrad_aa(surf, tb, 6.0, 6.0, 0.0, 0.0, &active_stops);
                        } else {
                            let inactive_stops = [
                                (0.00, Rgba8::new(122, 150, 223, 255)),
                                (0.14, Rgba8::new(155, 181, 236, 255)),
                                (0.38, Rgba8::new(136, 162, 226, 255)),
                                (0.80, Rgba8::new(122, 150, 223, 255)),
                                (1.00, Rgba8::new(117, 144, 213, 255)),
                            ];
                            fill_rounded_multistop_vgrad_aa(surf, tb, 6.0, 6.0, 0.0, 0.0, &inactive_stops);
                        }
                        stroke_rounded_rect_aa(surf, b, 6.0, 6.0, 0.0, 0.0, outer_edge);
                    }

                    // Crisp 16x16 app icon vertically centered in 30px titlebar + Bold Tahoma white title with (1, 1) #0A1883 drop shadow
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, b.x + 8, b.y + (tb_h - 16) / 2, 16, 16);
                    }
                    let title_fg = if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(216, 228, 248, 255) };
                    let title_sh = if active { Rgba8::new(10, 24, 131, 255) } else { Rgba8::new(90, 118, 184, 220) };
                    draw_text_shadow_ft(
                        surf,
                        b.x + 28,
                        b.y + 8,
                        edition_ui_bold(self.edition),
                        11.5,
                        &win.title,
                        title_fg,
                        title_sh,
                        min_btn.x - 6,
                    );

                    // Real 21x21 Luna captionbutton.bmp / closebutton.bmp + real 13x13 glyphs (with fallback)
                    let mouse_down = (self.prev_buttons & 1) != 0;
                    let is_maximized = win.pre_snap_bounds.is_some();
                    let max_kind = if is_maximized { 3 } else { 1 };
                    let drew_real_btns = if let Some(lr) = luna_real {
                        if let (Some(cap_bg), Some(cls_bg)) = (lr.caption_button.as_ref(), lr.close_button.as_ref()) {
                            let base = if active { 0u32 } else { 4u32 };
                            let state_frame = |hover: bool, pressed: bool| -> u32 {
                                base + if pressed { 2 } else if hover { 1 } else { 0 }
                            };
                            let blit_real_btn = |surf: &mut Surface, r: DwmRect, bg: &RgbaSprite, glyph: Option<&RgbaSprite>, f: u32| {
                                blit_sprite_strip_9slice(surf, bg, f, 8, (5, 5, 5, 5), r);
                                if let Some(g) = glyph {
                                    let gw = g.width.min(r.w as u32) as i32;
                                    let gh = (g.height / 8).min(r.h as u32) as i32;
                                    let gr = DwmRect::new(r.x + (r.w - gw) / 2, r.y + (r.h - gh) / 2, gw, gh);
                                    blit_sprite_strip_frame(surf, g, f, 8, gr);
                                }
                            };
                            let min_f = state_frame(min_hover, min_hover && mouse_down);
                            let max_f = state_frame(max_hover, max_hover && mouse_down);
                            let cls_f = state_frame(close_hover, close_hover && mouse_down);
                            blit_real_btn(surf, min_btn, cap_bg, lr.minimize_glyph.as_ref(), min_f);
                            let max_g = if is_maximized {
                                lr.restore_glyph.as_ref().or(lr.maximize_glyph.as_ref())
                            } else {
                                lr.maximize_glyph.as_ref()
                            };
                            blit_real_btn(surf, max_btn, cap_bg, max_g, max_f);
                            blit_real_btn(surf, close_btn, cls_bg, lr.close_glyph.as_ref(), cls_f);
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    };

                    if !drew_real_btns {
                        let min_sp = self.assets.luna_cap_min.as_ref();
                        let max_sp = if is_maximized {
                            self.assets.luna_cap_restore.as_ref().or(self.assets.luna_cap_max.as_ref())
                        } else {
                            self.assets.luna_cap_max.as_ref()
                        };
                        let cls_sp = self.assets.luna_cap_close.as_ref();
                        draw_xp_caption_btn(surf, min_btn, false, active, min_hover, min_hover && mouse_down, 0, min_sp);
                        draw_xp_caption_btn(surf, max_btn, false, active, max_hover, max_hover && mouse_down, max_kind, max_sp);
                        draw_xp_caption_btn(surf, close_btn, true, active, close_hover, close_hover && mouse_down, 2, cls_sp);
                    }
                }
                WindowsEdition::WinVista | WindowsEdition::Win7 => {
                    let mouse_down = (self.prev_buttons & 1) != 0;
                    let work_h = (self.height as i32 - self.taskbar_height()).max(120);
                    let maximized = b.x == 0 && b.y == 0 && b.w == self.width as i32 && b.h == work_h;
                    let buttons = CaptionButtonStates {
                        minimize: if min_hover {
                            if mouse_down { ButtonState::Pressed } else { ButtonState::Hover }
                        } else {
                            ButtonState::Normal
                        },
                        maximize: if max_hover {
                            if mouse_down { ButtonState::Pressed } else { ButtonState::Hover }
                        } else {
                            ButtonState::Normal
                        },
                        close: if close_hover {
                            if mouse_down { ButtonState::Pressed } else { ButtonState::Hover }
                        } else {
                            ButtonState::Normal
                        },
                    };
                    let colorization = CGlassColorizationParameters::win7_sky_default();
                    let mut spec = Win7WindowSpec::new(b, active, "");
                    spec.maximized = maximized;
                    spec.buttons = buttons;
                    spec.colorization = colorization;
                    spec.draw_shadow = !maximized;

                    // Blur the live composited backdrop behind this window (wallpaper + icons + lower windows)
                    // and composite real `aero.msstyles` STREAM 971 caption buttons & glyphs.
                    let live_bg = surf.clone();
                    let sprite_atlas = match (&self.win7_cap_buttons, &self.win7_sprites) {
                        (Some(caps), Some(raw)) => Some(caps.as_atlas(raw)),
                        _ => None,
                    };
                    let metrics = render_win7_udwm_window_with_sprites(
                        &live_bg,
                        surf,
                        &spec,
                        None,
                        &mut blur_scratch,
                        sprite_atlas.as_ref(),
                    );

                    // Subtle real `aero.msstyles` glass reflection overlay + caption button hover glow sprites.
                    if let Some(raw) = self.win7_sprites.as_ref() {
                        if active {
                            if let Some(refl) = raw.glass_reflection.as_ref() {
                                let cap_band = DwmRect::new(
                                    b.x + metrics.frame_border,
                                    b.y + 2,
                                    (b.w - metrics.frame_border * 2).max(0),
                                    (metrics.caption_height - 2).max(0),
                                )
                                .clamp_to_bounds(surf.width, surf.height);
                                for py in cap_band.y..cap_band.bottom() {
                                    let sy = ((py as u32) % refl.height) as usize;
                                    let row_off = sy * (refl.width as usize) * 4;
                                    for px in cap_band.x..cap_band.right() {
                                        if metrics.caption_capsule.contains(px, py) {
                                            continue;
                                        }
                                        let sx = ((px as u32) % refl.width) as usize;
                                        let idx = row_off + sx * 4;
                                        let a = (refl.pixels[idx + 3] as u32 * 45) / 255;
                                        if a > 0 {
                                            surf.blend_pixel(
                                                px,
                                                py,
                                                Rgba8::new(refl.pixels[idx], refl.pixels[idx + 1], refl.pixels[idx + 2], a as u8),
                                            );
                                        }
                                    }
                                }
                            }
                        }
                        if close_hover {
                            if let Some(glow) = raw.cap_close_glow.as_ref() {
                                let gx = metrics.close_btn.x + (metrics.close_btn.w - glow.width as i32) / 2;
                                let gy = metrics.close_btn.y + (metrics.close_btn.h - glow.height as i32) / 2;
                                blit_sprite_scaled(surf, glow, gx, gy, glow.width, glow.height);
                            }
                        } else if min_hover || max_hover {
                            if let Some(glow) = raw.cap_btn_glow.as_ref() {
                                let target = if min_hover { metrics.min_btn } else { metrics.max_btn };
                                let gx = target.x + (target.w - glow.width as i32) / 2;
                                let gy = target.y + (target.h - glow.height as i32) / 2;
                                blit_sprite_scaled(surf, glow, gx, gy, glow.width, glow.height);
                            }
                        }
                    }

                    // DwmExtendFrameIntoClientArea: extend live Aero Glass into
                    // Windows 7 Explorer's 36px top navigation & breadcrumb bar.
                    if win.app == NativeAppKind::Explorer && client.w > 0 && client.h >= 36 {
                        let glass_ext = DwmRect::new(
                            client.x,
                            (client.y - 2).max(b.y + 2),
                            client.w,
                            38,
                        )
                        .clamp_to_bounds(surf.width, surf.height);
                        if !glass_ext.is_empty() {
                            let mut blurred_nav = Surface::new(live_bg.width, live_bg.height, Rgba8::default());
                            gaussian_blur_2pass_dirty(&live_bg, &mut blurred_nav, glass_ext, &mut blur_scratch);
                            for py in glass_ext.y..glass_ext.bottom() {
                                for px in glass_ext.x..glass_ext.right() {
                                    let bg_px = blurred_nav.get_pixel(px, py);
                                    let glass = shade_win7_glass_pixel(bg_px, &colorization, active, px, py);
                                    surf.set_pixel(px, py, glass);
                                }
                            }
                        }
                    }

                    // 16x16 app icon aligned with exact Win7FrameMetrics::icon_rect() ((10, 6) restored).
                    let icon_r = metrics.icon_rect();
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, icon_r.x, icon_r.y, icon_r.w as u32, icon_r.h as u32);
                    }

                    // Real STREAM 971 Part 55 title text glow (or C1-continuous elliptical Gaussian
                    // fallback) behind crisp Segoe UI #000000 text at Win7FrameMetrics::title_x().
                    let title_x = metrics.title_x();
                    let title_max_x = metrics.caption_capsule.x - 10;
                    let title_y = b.y + (metrics.caption_height - 14) / 2;
                    let glow_sprite = self.win7_sprites.as_ref().and_then(|s| s.title_text_glow.as_ref());
                    draw_win7_caption_halo_and_text(
                        surf,
                        title_x,
                        title_y,
                        metrics.bounds,
                        metrics.caption_height,
                        title_max_x,
                        &win.title,
                        active,
                        glow_sprite,
                    );
                }
                WindowsEdition::Win8 | WindowsEdition::Win81 => {
                    // Authentic Windows 8.1 flat colored frame (#9BC4E2 / #4694D8) with centered title and flat #C75050 close button
                    draw_drop_shadow(surf, b, 0.0, 14, if active { 86 } else { 46 });
                    let frame_col = if active { Rgba8::new(142, 186, 224, 255) } else { Rgba8::new(232, 232, 232, 255) };
                    let border_col = if active { Rgba8::new(72, 124, 172, 255) } else { Rgba8::new(150, 150, 150, 255) };
                    surf.fill_rect(b, frame_col);
                    stroke_rect(surf, b, border_col);

                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, b.x + 8, b.y + 7, 16, 16);
                    }
                    let title_col = if active { Rgba8::new(16, 16, 16, 255) } else { Rgba8::new(112, 112, 112, 255) };
                    let (tw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.5, &win.title);
                    let tx = (b.x + ((b.w as f32 - tw) * 0.5).round() as i32).max(b.x + 30);
                    draw_text_ft(surf, tx, b.y + 7, FontStyle::UiRegular, 12.5, &win.title, title_col, min_btn.x - 8);

                    draw_modern_caption_btn(surf, min_btn, 0, min_hover, false);
                    draw_modern_caption_btn(surf, max_btn, 1, max_hover, false);
                    // Win 8.1 signature always-red close button (#C75050 normal, #E04343 hover)
                    let close_bg = if close_hover {
                        Rgba8::new(224, 67, 67, 255)
                    } else if active {
                        Rgba8::new(199, 80, 80, 255)
                    } else {
                        Rgba8::new(186, 186, 186, 255)
                    };
                    let close_r = DwmRect::new(close_btn.x, close_btn.y, close_btn.w, 22);
                    surf.fill_rect(close_r, close_bg);
                    draw_caption_glyph(surf, close_r, 2, Rgba8::new(255, 255, 255, 255));
                }
                WindowsEdition::Win10 => {
                    draw_drop_shadow(surf, b, 0.0, 16, if active { 96 } else { 50 });
                    let tb_bg = if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(242, 242, 242, 255) };
                    surf.fill_rect(b, tb_bg);
                    let border_col = if active { Rgba8::new(0, 120, 215, 255) } else { Rgba8::new(112, 112, 112, 255) };
                    stroke_rect(surf, b, border_col);

                    let icon_r = FrameMetrics::icon_rect(DwmStyle::Acrylic10, b, false);
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, icon_r.x, icon_r.y, icon_r.w as u32, icon_r.h as u32);
                    }
                    let title_col = if active { Rgba8::new(16, 16, 16, 255) } else { Rgba8::new(112, 112, 112, 255) };
                    draw_text_ft(surf, b.x + 30, b.y + 9, FontStyle::UiRegular, 12.0, &win.title, title_col, min_btn.x - 8);

                    let max_kind = if win.pre_snap_bounds.is_some() { 3 } else { 1 };
                    draw_modern_caption_btn_for(surf, min_btn, 0, min_hover, false, FontStyle::SegoeMdl2);
                    draw_modern_caption_btn_for(surf, max_btn, max_kind, max_hover, false, FontStyle::SegoeMdl2);
                    draw_modern_caption_btn_for(surf, close_btn, 2, close_hover, false, FontStyle::SegoeMdl2);
                }
                WindowsEdition::Win11 => {
                    // Light Mica window matching Windows 11 Light Bloom desktop
                    draw_drop_shadow(surf, b, 8.0, 20, if active { 104 } else { 54 });
                    let mica_bg = if active { Rgba8::new(238, 243, 249, 255) } else { Rgba8::new(243, 243, 243, 255) };
                    fill_rounded_rect_aa(surf, b, 8.0, 8.0, 8.0, 8.0, mica_bg);
                    stroke_rounded_rect_aa(surf, b, 8.0, 8.0, 8.0, 8.0, Rgba8::new(0, 0, 0, if active { 34 } else { 20 }));

                    if win.app == NativeAppKind::Explorer {
                        // Win11 Light Mica Explorer Tabs bar in titlebar
                        let tab_r = DwmRect::new(b.x + 8, b.y + 4, 204, 28);
                        fill_rounded_rect_aa(surf, tab_r, 6.0, 6.0, 0.0, 0.0, Rgba8::new(255, 255, 255, 255));
                        stroke_rounded_rect_aa(surf, tab_r, 6.0, 6.0, 0.0, 0.0, Rgba8::new(0, 0, 0, 22));
                        if let Some(sp) = self.explorer_location_icon(win.explorer.location) {
                            blit_sprite_scaled(surf, sp, tab_r.x + 10, tab_r.y + 6, 15, 15);
                        }
                        draw_text_ft(surf, tab_r.x + 30, tab_r.y + 7, FontStyle::UiRegular, 12.0, &win.title, Rgba8::new(26, 26, 26, 255), tab_r.right() - 26);
                        let tab_close_r = DwmRect::new(tab_r.right() - 22, tab_r.y + 6, 16, 16);
                        draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE8BB, UiGlyph::Close, tab_close_r, 10.0, 1.3, Rgba8::new(92, 92, 92, 255));
                        // '+' new tab button (SDF / Segoe Fluent glyph, zero ASCII)
                        let plus_r = DwmRect::new(b.x + 218, b.y + 6, 26, 22);
                        if plus_r.contains(self.mouse_x, self.mouse_y) {
                            fill_rounded_rect_aa(surf, plus_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 16));
                        }
                        draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE710, UiGlyph::Plus, plus_r, 12.0, 1.4, Rgba8::new(48, 48, 48, 255));
                    } else {
                        let icon_r = FrameMetrics::icon_rect(DwmStyle::Mica11, b, false);
                        if let Some(sp) = self.sprite_for_app(win.app) {
                            blit_sprite_scaled(surf, sp, icon_r.x, icon_r.y, icon_r.w as u32, icon_r.h as u32);
                        }
                        let title_col = if active { Rgba8::new(24, 24, 24, 255) } else { Rgba8::new(112, 112, 112, 255) };
                        draw_text_ft(surf, b.x + 30, b.y + 9, FontStyle::UiRegular, 12.0, &win.title, title_col, min_btn.x - 8);
                    }

                    let max_kind = if win.pre_snap_bounds.is_some() { 3 } else { 1 };
                    draw_modern_caption_btn_for(surf, min_btn, 0, min_hover, false, FontStyle::SegoeFluentIcons);
                    draw_modern_caption_btn_for(surf, max_btn, max_kind, max_hover, false, FontStyle::SegoeFluentIcons);
                    draw_modern_caption_btn_for(surf, close_btn, 2, close_hover, false, FontStyle::SegoeFluentIcons);
                }
                WindowsEdition::Win31 => {
                    // Authentic Windows 1.01/2.03/3.0/3.1 bordered window: left [-] system box + right [▼][▲]
                    let is_win1x2x = matches!(self.sub_edition, ClassicSubEdition::Win101 | ClassicSubEdition::Win203);
                    let border_fill = if is_win1x2x { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(192, 192, 192, 255) };
                    surf.fill_rect(b, border_fill);
                    stroke_rect(surf, b, Rgba8::new(0, 0, 0, 255));
                    stroke_rect(surf, DwmRect::new(b.x + 1, b.y + 1, b.w - 2, b.h - 2), border_fill);
                    stroke_rect(surf, DwmRect::new(b.x + 3, b.y + 3, b.w - 6, b.h - 6), Rgba8::new(0, 0, 0, 255));
                    let tb = DwmRect::new(b.x + 4, b.y + 4, b.w - 8, tb_h - 4);
                    let tb_col = if active {
                        if self.sub_edition == ClassicSubEdition::Win101 {
                            Rgba8::new(0, 128, 128, 255)
                        } else if self.sub_edition == ClassicSubEdition::Win203 {
                            Rgba8::new(0, 0, 168, 255)
                        } else {
                            Rgba8::new(0, 0, 128, 255)
                        }
                    } else {
                        Rgba8::new(255, 255, 255, 255)
                    };
                    let title_fg = if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) };
                    surf.fill_rect(tb, tb_col);
                    // Left [-] system menu box
                    let sys_box = DwmRect::new(tb.x, tb.y, tb.h, tb.h);
                    surf.fill_rect(sys_box, Rgba8::new(192, 192, 192, 255));
                    stroke_rect(surf, sys_box, Rgba8::new(0, 0, 0, 255));
                    surf.fill_rect(DwmRect::new(sys_box.x + 4, sys_box.y + sys_box.h / 2 - 1, sys_box.w - 8, 3), Rgba8::new(255, 255, 255, 255));
                    stroke_rect(surf, DwmRect::new(sys_box.x + 4, sys_box.y + sys_box.h / 2 - 1, sys_box.w - 8, 3), Rgba8::new(0, 0, 0, 255));
                    // Centered bold title
                    let bold_f = edition_ui_bold(self.edition);
                    let (tw, _, _) = measure_text_ft(bold_f, 11.5, &win.title);
                    let tx = (tb.x + ((tb.w as f32 - tw) * 0.5).round() as i32).max(sys_box.right() + 6);
                    draw_text_ft(surf, tx, tb.y + 2, bold_f, 11.5, &win.title, title_fg, min_btn.x - 4);
                    // Win 3.1 right-side [▼] minimize and [▲] maximize buttons ONLY (no Win95 close X)
                    for (btn, down) in [(min_btn, true), (max_btn, false)] {
                        surf.fill_rect(btn, Rgba8::new(192, 192, 192, 255));
                        draw_bevel_3d(surf, btn, true);
                        draw_win31_triangle(surf, btn, down, Rgba8::new(0, 0, 0, 255));
                    }
                }
                _ => {
                    // Classic 95/98/Me/NT4/2000 beveled frame: exact SM_CXSIZEFRAME=4px, SM_CYCAPTION=19px,
                    // 16x14 DrawFrameControl Marlett caption buttons, 16x16 icon at (6, 5).
                    let face = if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
                        Rgba8::new(212, 208, 200, 255)
                    } else {
                        Rgba8::new(192, 192, 192, 255)
                    };
                    let border = 4;
                    surf.fill_rect(b, face);
                    draw_classic_edge_raised(surf, b, face, true);
                    let tb = DwmRect::new(b.x + border, b.y + border, (b.w - border * 2).max(1), (tb_h - 1).max(1));
                    let use_grad = matches!(
                        self.edition,
                        WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000
                    );
                    let (c1, c2) = if active {
                        if use_grad {
                            (Rgba8::new(10, 36, 106, 255), Rgba8::new(166, 202, 240, 255))
                        } else {
                            (Rgba8::new(0, 0, 128, 255), Rgba8::new(0, 0, 128, 255))
                        }
                    } else if use_grad {
                        (Rgba8::new(128, 128, 128, 255), Rgba8::new(192, 192, 192, 255))
                    } else {
                        (Rgba8::new(128, 128, 128, 255), Rgba8::new(128, 128, 128, 255))
                    };
                    let (c1, c2) = if active && self.edition == WindowsEdition::Win98 {
                        (Rgba8::new(0, 0, 128, 255), Rgba8::new(16, 132, 208, 255))
                    } else {
                        (c1, c2)
                    };
                    fill_hgradient(surf, tb, c1, c2);
                    let icon_r = FrameMetrics::icon_rect(DwmStyle::Classic, b, false);
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, icon_r.x, icon_r.y, icon_r.w as u32, icon_r.h as u32);
                    }
                    let title_fg = if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(212, 208, 200, 255) };
                    draw_text_ft(surf, b.x + border + 20, b.y + border + 3, edition_ui_bold(self.edition), 11.0, &win.title, title_fg, min_btn.x - 4);
                    let mouse_down = (self.prev_buttons & 1) != 0;
                    let max_kind = if win.pre_snap_bounds.is_some() { 3 } else { 1 };
                    for (btn, kind, hovered) in [
                        (min_btn, 0u8, min_hover),
                        (max_btn, max_kind, max_hover),
                        (close_btn, 2u8, close_hover),
                    ] {
                        let pressed = hovered && mouse_down;
                        surf.fill_rect(btn, face);
                        if pressed {
                            draw_classic_edge_sunken(surf, btn, face);
                        } else {
                            draw_classic_edge_raised(surf, btn, face, false);
                        }
                        draw_classic_marlett_glyph(surf, btn, kind, pressed, Rgba8::new(0, 0, 0, 255));
                    }
                }
            }

            // Render client area
            self.draw_window_client(surf, win, client, active);
        }
        self.win7_blur_scratch = blur_scratch;
    }

    fn draw_window_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, active: bool) {
        match win.app {
            NativeAppKind::CmdPrompt => {
                let mono = edition_mono(self.edition);
                surf.fill_rect(client, Rgba8::new(12, 12, 12, 255));
                let line_h = 16;
                let max_rows = ((client.h - 14) / line_h).max(1) as usize;
                let total = win.cmd_lines.len();
                let start_row = total.saturating_sub(max_rows.saturating_sub(1));
                let mut y = client.y + 8;
                for line in &win.cmd_lines[start_row..] {
                    draw_text_ft(surf, client.x + 8, y, mono, 13.0, line, Rgba8::new(204, 204, 204, 255), client.right() - 8);
                    y += line_h;
                }
                let prompt = format!("{}>{}_", self.active_profile_dir(), win.cmd_input);
                draw_text_ft(surf, client.x + 8, y, mono, 13.0, &prompt, Rgba8::new(235, 235, 235, 255), client.right() - 8);
            }
            NativeAppKind::PowerShell => {
                self.draw_powershell_client(surf, win, client, active);
            }
            NativeAppKind::Notepad => {
                let is_xp = self.edition == WindowsEdition::WinXp;
                let mb_bg = if is_xp { Rgba8::new(236, 233, 216, 255) } else { Rgba8::new(245, 246, 247, 255) };
                let mb_div = if is_xp { Rgba8::new(172, 168, 153, 255) } else { Rgba8::new(218, 220, 224, 255) };
                let ui_f = edition_ui_regular(self.edition);
                let ui_px = if is_xp { 11.0 } else { 12.0 };
                let mono_f = edition_mono(self.edition);
                surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 22), mb_bg);
                draw_text_ft(surf, client.x + 8, client.y + 5, ui_f, ui_px, "File    Edit    Format    View    Help", Rgba8::new(16, 16, 16, 255), client.right() - 8);
                surf.fill_rect(DwmRect::new(client.x, client.y + 22, client.w, 1), mb_div);
                let text_right = if is_xp && client.w > 40 {
                    let sb = DwmRect::new(client.right() - 17, client.y + 23, 17, (client.h - 23).max(34));
                    draw_xp_luna_scrollbar_v(surf, sb, 0.0, 0.45);
                    sb.x - 4
                } else {
                    client.right() - 8
                };
                let mut y = client.y + 30;
                for (idx, line) in win.notepad_lines.iter().enumerate() {
                    if y + 16 > client.bottom() - 4 {
                        break;
                    }
                    let shown = if idx + 1 == win.notepad_lines.len() && active {
                        format!("{line}|")
                    } else {
                        line.clone()
                    };
                    draw_text_ft(surf, client.x + 10, y, mono_f, 13.0, &shown, Rgba8::new(20, 20, 20, 255), text_right);
                    y += 17;
                }
            }
            NativeAppKind::WordPad => {
                self.draw_wordpad_client(surf, win, client, active);
            }
            NativeAppKind::Explorer => {
                self.draw_explorer_client(surf, win, client);
            }
            NativeAppKind::TaskManager => {
                self.draw_taskmgr_client(surf, win, client);
            }
            NativeAppKind::ProgramManager => {
                self.draw_progman_client(surf, win, client);
            }
            NativeAppKind::MsDosExecutive => {
                self.draw_msdos_exec_client(surf, win, client);
            }
            NativeAppKind::Paint => {
                self.draw_paint_client(surf, win, client);
            }
            NativeAppKind::Calculator => {
                self.draw_calc_client(surf, win, client);
            }
            NativeAppKind::RunDialog => {
                self.draw_run_dialog_client(surf, win, client);
            }
            NativeAppKind::AboutWindows => {
                self.draw_about_windows_client(surf, win, client);
            }
            NativeAppKind::Regedit => {
                self.draw_regedit_client(surf, win, client);
            }
            NativeAppKind::CharMap => {
                self.draw_charmap_client(surf, win, client);
            }
            NativeAppKind::MsInfo32 => {
                self.draw_msinfo32_client(surf, win, client);
            }
            NativeAppKind::DxDiag => {
                self.draw_dxdiag_client(surf, win, client);
            }
            NativeAppKind::EventVwr => {
                self.draw_eventvwr_client(surf, win, client);
            }
            NativeAppKind::PerfMon => {
                self.draw_perfmon_client(surf, win, client);
            }
        }
    }

    fn draw_powershell_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, active: bool) {
        // Authentic Windows PowerShell dark-blue console (#012456)
        surf.fill_rect(client, Rgba8::new(1, 36, 86, 255));
        let mono = edition_mono(self.edition);
        let Some(ps) = win.ps.as_ref() else {
            return;
        };
        let line_h = 16;
        let max_rows = ((client.h - 16) / line_h).max(1) as usize;
        let total = ps.lines.len();
        let start_row = total.saturating_sub(max_rows.saturating_sub(1));
        let mut y = client.y + 8;
        for line in &ps.lines[start_row..] {
            let color = if line.starts_with("PS ") {
                Rgba8::new(249, 241, 165, 255)
            } else if line.contains("Cannot find") || line.contains("is not recognized") || line.contains("error") {
                Rgba8::new(255, 110, 110, 255)
            } else {
                Rgba8::new(238, 237, 240, 255)
            };
            draw_text_ft(surf, client.x + 8, y, mono, 13.0, line, color, client.right() - 8);
            y += line_h;
        }
        let cursor = if active { "_" } else { "" };
        let prompt = format!("PS {}> {}{cursor}", ps.env.cwd, ps.input);
        draw_text_ft(surf, client.x + 8, y, mono, 13.0, &prompt, Rgba8::new(255, 255, 255, 255), client.right() - 8);
    }

    fn draw_regedit_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let Some(reg) = win.regedit.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(240, 240, 240, 255));

        // Menu bar
        surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 22), Rgba8::new(245, 246, 247, 255));
        draw_text_ft(surf, client.x + 8, client.y + 4, font, px, "File    Edit    View    Favorites    Help", Rgba8::new(20, 20, 20, 255), client.right() - 8);
        surf.fill_rect(DwmRect::new(client.x, client.y + 22, client.w, 1), Rgba8::new(210, 214, 220, 255));

        // Address bar
        let addr_r = DwmRect::new(client.x + 4, client.y + 25, (client.w - 8).max(40), 20);
        surf.fill_rect(addr_r, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, addr_r, Rgba8::new(172, 178, 188, 255));
        let full_addr = format!("Computer\\{}", reg.app.selected_path);
        draw_text_ft(surf, addr_r.x + 6, addr_r.y + 3, font, px, &full_addr, Rgba8::new(24, 24, 24, 255), addr_r.right() - 6);

        let top_y = client.y + 48;
        let body_h = (client.h - 48 - 22).max(40);
        let split_x = client.x + (client.w * 36 / 100).clamp(160, 280);
        let left_pane = DwmRect::new(client.x + 2, top_y, (split_x - client.x - 4).max(40), body_h);
        let right_pane = DwmRect::new(split_x + 2, top_y, (client.right() - split_x - 4).max(40), body_h);

        // Left pane: HKEY tree
        surf.fill_rect(left_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, left_pane, Rgba8::new(160, 166, 174, 255));
        let rows = reg.visible_tree_rows();
        let row_h = 20;
        let max_rows = ((left_pane.h - 6) / row_h).max(1) as usize;
        for (idx, (full_path, name, depth, has_children, is_exp)) in rows.iter().take(max_rows).enumerate() {
            let ry = left_pane.y + 4 + (idx as i32) * row_h;
            let selected = reg.app.selected_path.eq_ignore_ascii_case(full_path);
            if selected {
                surf.fill_rect(DwmRect::new(left_pane.x + 2, ry, left_pane.w - 4, row_h), Rgba8::new(0, 120, 215, 255));
            }
            let indent = left_pane.x + 6 + (*depth as i32) * 14;
            let marker = if !has_children { "  " } else if *is_exp { "- " } else { "+ " };
            let txt_col = if selected { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(24, 24, 24, 255) };
            let folder_col = if selected { Rgba8::new(255, 232, 130, 255) } else { Rgba8::new(224, 176, 48, 255) };
            draw_text_ft(surf, indent, ry + 3, font, 11.0, marker, txt_col, left_pane.right() - 4);
            surf.fill_rect(DwmRect::new(indent + 12, ry + 5, 11, 9), folder_col);
            draw_text_ft(surf, indent + 27, ry + 3, if *depth == 0 { bold } else { font }, 11.5, name, txt_col, left_pane.right() - 4);
        }

        // Right pane: Name / Type / Data
        surf.fill_rect(right_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, right_pane, Rgba8::new(160, 166, 174, 255));
        let hdr = DwmRect::new(right_pane.x + 1, right_pane.y + 1, right_pane.w - 2, 20);
        surf.fill_rect(hdr, Rgba8::new(242, 244, 248, 255));
        surf.fill_rect(DwmRect::new(hdr.x, hdr.bottom() - 1, hdr.w, 1), Rgba8::new(200, 206, 214, 255));
        let c1 = right_pane.x + 6;
        let c2 = right_pane.x + (right_pane.w * 34 / 100).max(90);
        let c3 = right_pane.x + (right_pane.w * 56 / 100).max(165);
        draw_text_ft(surf, c1, hdr.y + 3, bold, 11.0, "Name", Rgba8::new(32, 32, 32, 255), c2 - 4);
        draw_text_ft(surf, c2, hdr.y + 3, bold, 11.0, "Type", Rgba8::new(32, 32, 32, 255), c3 - 4);
        draw_text_ft(surf, c3, hdr.y + 3, bold, 11.0, "Data", Rgba8::new(32, 32, 32, 255), right_pane.right() - 6);

        let mut entries: Vec<(String, String, String)> = Vec::new();
        if let Ok(node) = reg.app.get_key(&reg.app.selected_path) {
            if let Some(def_val) = node.values.get("") {
                entries.push(("(Default)".into(), def_val.type_name().into(), def_val.display_data()));
            } else {
                entries.push(("(Default)".into(), "REG_SZ".into(), "(value not set)".into()));
            }
            for (k, v) in &node.values {
                if !k.is_empty() {
                    entries.push((k.clone(), v.type_name().into(), v.display_data()));
                }
            }
        }
        let max_vals = ((right_pane.h - 24) / 20).max(1) as usize;
        for (idx, (vname, vtype, vdata)) in entries.iter().take(max_vals).enumerate() {
            let ry = right_pane.y + 22 + (idx as i32) * 20;
            let sel = reg.selected_value_idx == Some(idx);
            if sel {
                surf.fill_rect(DwmRect::new(right_pane.x + 2, ry, right_pane.w - 4, 20), Rgba8::new(0, 120, 215, 255));
            }
            let tc = if sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(24, 24, 24, 255) };
            draw_text_ft(surf, c1, ry + 3, font, 11.5, vname, tc, c2 - 4);
            draw_text_ft(surf, c2, ry + 3, font, 11.5, vtype, tc, c3 - 4);
            draw_text_ft(surf, c3, ry + 3, font, 11.5, vdata, tc, right_pane.right() - 6);
        }

        // Status bar
        let sb = DwmRect::new(client.x, client.bottom() - 22, client.w, 22);
        surf.fill_rect(sb, Rgba8::new(240, 240, 240, 255));
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(208, 210, 214, 255));
        draw_text_ft(surf, sb.x + 8, sb.y + 4, font, 11.0, &full_addr, Rgba8::new(48, 48, 48, 255), sb.right() - 8);
    }

    fn draw_wordpad_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, active: bool) {
        let Some(wp) = win.wordpad.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(214, 219, 228, 255));

        // Top ribbon/menu tabs
        surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 24), Rgba8::new(245, 246, 247, 255));
        surf.fill_rect(DwmRect::new(client.x + 4, client.y + 2, 46, 20), Rgba8::new(0, 102, 204, 255));
        draw_text_ft(surf, client.x + 14, client.y + 5, bold, px, "File", Rgba8::new(255, 255, 255, 255), client.x + 48);
        draw_text_ft(surf, client.x + 62, client.y + 5, bold, px, "Home", Rgba8::new(24, 24, 24, 255), client.x + 120);
        draw_text_ft(surf, client.x + 114, client.y + 5, font, px, "View", Rgba8::new(64, 64, 64, 255), client.x + 168);

        // Formatting toolbar
        let tb = DwmRect::new(client.x, client.y + 24, client.w, 30);
        surf.fill_rect(tb, Rgba8::new(240, 242, 246, 255));
        surf.fill_rect(DwmRect::new(tb.x, tb.bottom() - 1, tb.w, 1), Rgba8::new(204, 208, 216, 255));
        let font_box = DwmRect::new(client.x + 8, tb.y + 4, 100, 22);
        surf.fill_rect(font_box, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, font_box, Rgba8::new(172, 178, 188, 255));
        draw_text_ft(surf, font_box.x + 5, font_box.y + 4, font, 11.0, &wp.active_format.font_family, Rgba8::new(20, 20, 20, 255), font_box.right() - 4);
        let sz_box = DwmRect::new(client.x + 112, tb.y + 4, 32, 22);
        surf.fill_rect(sz_box, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, sz_box, Rgba8::new(172, 178, 188, 255));
        draw_text_ft(surf, sz_box.x + 6, sz_box.y + 4, font, 11.0, &wp.active_format.font_size_pt.to_string(), Rgba8::new(20, 20, 20, 255), sz_box.right() - 2);

        let buttons = [
            (DwmRect::new(client.x + 150, tb.y + 4, 24, 22), "B", wp.active_format.bold),
            (DwmRect::new(client.x + 178, tb.y + 4, 24, 22), "I", wp.active_format.italic),
            (DwmRect::new(client.x + 206, tb.y + 4, 24, 22), "U", wp.active_format.underline),
            (DwmRect::new(client.x + 242, tb.y + 4, 34, 22), "Left", wp.active_align == ParagraphAlign::Left),
            (DwmRect::new(client.x + 280, tb.y + 4, 34, 22), "Ctr", wp.active_align == ParagraphAlign::Center),
            (DwmRect::new(client.x + 318, tb.y + 4, 34, 22), "Rgt", wp.active_align == ParagraphAlign::Right),
            (DwmRect::new(client.x + 364, tb.y + 4, 44, 22), "Undo", false),
            (DwmRect::new(client.x + 412, tb.y + 4, 44, 22), "Redo", false),
        ];
        for (r, lbl, on) in buttons {
            let bg = if on { Rgba8::new(196, 222, 248, 255) } else { Rgba8::new(248, 249, 251, 255) };
            let border = if on { Rgba8::new(0, 102, 204, 255) } else { Rgba8::new(186, 192, 200, 255) };
            surf.fill_rect(r, bg);
            stroke_rect(surf, r, border);
            draw_text_ft(surf, r.x + 5, r.y + 4, bold, 11.0, lbl, Rgba8::new(24, 24, 24, 255), r.right() - 2);
        }

        // Ruler
        let ruler = DwmRect::new(client.x, tb.bottom(), client.w, 18);
        surf.fill_rect(ruler, Rgba8::new(248, 248, 250, 255));
        surf.fill_rect(DwmRect::new(ruler.x, ruler.bottom() - 1, ruler.w, 1), Rgba8::new(196, 200, 208, 255));
        let mut rx = client.x + 36;
        let mut inch = 1;
        while rx < client.right() - 24 {
            surf.fill_rect(DwmRect::new(rx, ruler.y + 10, 1, 7), Rgba8::new(120, 126, 136, 255));
            draw_text_ft(surf, rx + 3, ruler.y + 2, font, 9.5, &inch.to_string(), Rgba8::new(96, 100, 110, 255), rx + 20);
            rx += 64;
            inch += 1;
        }

        // White document page sheet
        let page = DwmRect::new(
            client.x + 20,
            ruler.bottom() + 10,
            (client.w - 40).max(120),
            (client.h - 94).max(80),
        );
        surf.fill_rect(DwmRect::new(page.x + 3, page.y + 3, page.w, page.h), Rgba8::new(172, 178, 190, 255));
        surf.fill_rect(page, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, page, Rgba8::new(164, 170, 180, 255));

        let mut y = page.y + 16;
        let para_count = wp.app.paragraphs.len();
        for (p_idx, para) in wp.app.paragraphs.iter().enumerate() {
            if y + 18 > page.bottom() - 8 {
                break;
            }
            let mut line_text = String::new();
            let mut is_bold = false;
            for run in &para.runs {
                if run.format.bold {
                    is_bold = true;
                }
                line_text.push_str(&run.text);
            }
            if p_idx + 1 == para_count && active {
                line_text.push('|');
            }
            let style = if is_bold { FontStyle::UiBold } else { FontStyle::UiRegular };
            let (tw, _, _) = measure_text_ft(style, 13.0, &line_text);
            let tx = match para.alignment {
                ParagraphAlign::Left | ParagraphAlign::Justify => page.x + 18,
                ParagraphAlign::Center => page.x + ((page.w - tw as i32) / 2).max(18),
                ParagraphAlign::Right => (page.right() - 18 - tw as i32).max(page.x + 18),
            };
            draw_text_ft(surf, tx, y, style, 13.0, &line_text, Rgba8::new(20, 20, 20, 255), page.right() - 12);
            y += 20;
        }
    }

    fn draw_charmap_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let Some(cm) = win.charmap.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(240, 240, 240, 255));

        // Top bar: Font + Unicode Subrange switcher
        draw_text_ft(surf, client.x + 12, client.y + 12, font, px, "Font:", Rgba8::new(24, 24, 24, 255), client.x + 52);
        let font_box = DwmRect::new(client.x + 50, client.y + 8, 128, 22);
        surf.fill_rect(font_box, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, font_box, Rgba8::new(166, 172, 180, 255));
        draw_text_ft(surf, font_box.x + 6, font_box.y + 4, font, 11.5, &cm.app.selected_font, Rgba8::new(20, 20, 20, 255), font_box.right() - 4);

        let block = BMP_BLOCKS.get(cm.app.selected_block_index).unwrap_or(&BMP_BLOCKS[0]);
        let prev_btn = DwmRect::new(client.right() - 220, client.y + 8, 22, 22);
        let blk_box = DwmRect::new(client.right() - 196, client.y + 8, 162, 22);
        let next_btn = DwmRect::new(client.right() - 32, client.y + 8, 22, 22);
        for (r, lbl) in [(prev_btn, "<"), (next_btn, ">")] {
            surf.fill_rect(r, Rgba8::new(248, 248, 248, 255));
            stroke_rect(surf, r, Rgba8::new(160, 166, 174, 255));
            draw_text_ft(surf, r.x + 7, r.y + 4, bold, 11.5, lbl, Rgba8::new(24, 24, 24, 255), r.right() - 2);
        }
        surf.fill_rect(blk_box, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, blk_box, Rgba8::new(166, 172, 180, 255));
        draw_text_ft(surf, blk_box.x + 6, blk_box.y + 4, font, 11.0, block.name, Rgba8::new(20, 20, 20, 255), blk_box.right() - 4);

        // Glyph grid (16 columns)
        let grid_x = client.x + 12;
        let grid_y = client.y + 40;
        let grid_w = (client.w - 24).max(160);
        let grid_h = (client.h - 104).max(120);
        let cols = 16i32;
        let cell_w = (grid_w / cols).max(20);
        let cell_h = 26i32;
        let rows_vis = (grid_h / cell_h).max(1);
        let grid_rect = DwmRect::new(grid_x, grid_y, cell_w * cols, cell_h * rows_vis);
        surf.fill_rect(grid_rect, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, grid_rect, Rgba8::new(150, 156, 164, 255));

        let chars = cm.app.current_block_chars();
        let max_cells = (cols * rows_vis) as usize;
        for (idx, &ch) in chars.iter().take(max_cells).enumerate() {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            let cr = DwmRect::new(grid_x + col * cell_w, grid_y + row * cell_h, cell_w, cell_h);
            let is_sel = cm.app.zoomed_char == Some(ch);
            if is_sel {
                surf.fill_rect(cr, Rgba8::new(0, 120, 215, 255));
            }
            stroke_rect(surf, cr, Rgba8::new(226, 230, 236, 255));
            let s = ch.to_string();
            let fg = if is_sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(20, 20, 20, 255) };
            draw_text_ft(surf, cr.x + (cell_w - 9) / 2, cr.y + 5, font, 14.0, &s, fg, cr.right() - 1);
        }

        // Bottom: Characters to copy + Select / Copy buttons + Status bar
        let bot_y = client.bottom() - 52;
        draw_text_ft(surf, client.x + 12, bot_y + 5, font, 11.0, "Characters to copy:", Rgba8::new(24, 24, 24, 255), client.x + 128);
        let inp_r = DwmRect::new(client.x + 130, bot_y, (client.w - 282).max(80), 24);
        surf.fill_rect(inp_r, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, inp_r, Rgba8::new(156, 162, 170, 255));
        draw_text_ft(surf, inp_r.x + 6, inp_r.y + 5, font, 12.0, &cm.app.copy_buffer, Rgba8::new(20, 20, 20, 255), inp_r.right() - 4);

        let sel_btn = DwmRect::new(client.right() - 144, bot_y, 64, 24);
        let copy_btn = DwmRect::new(client.right() - 74, bot_y, 64, 24);
        for (r, lbl) in [(sel_btn, "Select"), (copy_btn, "Copy")] {
            surf.fill_rect(r, Rgba8::new(246, 246, 246, 255));
            stroke_rect(surf, r, Rgba8::new(150, 156, 164, 255));
            draw_text_ft(surf, r.x + 14, r.y + 5, font, 11.5, lbl, Rgba8::new(20, 20, 20, 255), r.right() - 4);
        }

        let sb = DwmRect::new(client.x, client.bottom() - 22, client.w, 22);
        surf.fill_rect(sb, Rgba8::new(236, 238, 242, 255));
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(204, 208, 214, 255));
        let info = if let Some(ch) = cm.app.zoomed_char {
            let p = cm.app.inspect_char(ch);
            match p.alt_keystroke {
                Some(ks) => format!("{}: '{}'   Keystroke: {}", p.unicode_notation, p.ch, ks),
                None => format!("{}: '{}'   Block: {}", p.unicode_notation, p.ch, p.block_name),
            }
        } else {
            "Click a character to inspect".to_string()
        };
        draw_text_ft(surf, sb.x + 10, sb.y + 4, font, 11.0, &info, Rgba8::new(40, 40, 40, 255), sb.right() - 8);
    }

    fn draw_msinfo32_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let Some(mi) = win.msinfo32.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(240, 240, 240, 255));

        surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 22), Rgba8::new(245, 246, 247, 255));
        draw_text_ft(surf, client.x + 8, client.y + 4, font, px, "File    Edit    View    Tools    Help", Rgba8::new(20, 20, 20, 255), client.right() - 8);
        surf.fill_rect(DwmRect::new(client.x, client.y + 22, client.w, 1), Rgba8::new(210, 214, 220, 255));

        let top_y = client.y + 24;
        let body_h = (client.h - 24 - 22).max(40);
        let split_x = client.x + (client.w * 32 / 100).clamp(160, 240);
        let left_pane = DwmRect::new(client.x + 2, top_y, (split_x - client.x - 4).max(40), body_h);
        let right_pane = DwmRect::new(split_x + 2, top_y, (client.right() - split_x - 4).max(40), body_h);

        // Left category tree
        surf.fill_rect(left_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, left_pane, Rgba8::new(160, 166, 174, 255));
        let cats = mi.flat_categories();
        let max_cats = ((left_pane.h - 6) / 20).max(1) as usize;
        for (idx, (name, depth)) in cats.iter().take(max_cats).enumerate() {
            let ry = left_pane.y + 4 + (idx as i32) * 20;
            let sel = mi.app.selected_category.eq_ignore_ascii_case(name);
            if sel {
                surf.fill_rect(DwmRect::new(left_pane.x + 2, ry, left_pane.w - 4, 20), Rgba8::new(0, 120, 215, 255));
            }
            let tc = if sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(24, 24, 24, 255) };
            let ix = left_pane.x + 8 + (*depth as i32) * 14;
            draw_text_ft(surf, ix, ry + 3, if *depth == 0 { bold } else { font }, 11.5, name, tc, left_pane.right() - 4);
        }

        // Right Item / Value list
        surf.fill_rect(right_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, right_pane, Rgba8::new(160, 166, 174, 255));
        let hdr = DwmRect::new(right_pane.x + 1, right_pane.y + 1, right_pane.w - 2, 20);
        surf.fill_rect(hdr, Rgba8::new(242, 244, 248, 255));
        surf.fill_rect(DwmRect::new(hdr.x, hdr.bottom() - 1, hdr.w, 1), Rgba8::new(200, 206, 214, 255));
        let c1 = right_pane.x + 8;
        let c2 = right_pane.x + (right_pane.w * 42 / 100).max(140);
        draw_text_ft(surf, c1, hdr.y + 3, bold, 11.0, "Item", Rgba8::new(32, 32, 32, 255), c2 - 4);
        draw_text_ft(surf, c2, hdr.y + 3, bold, 11.0, "Value", Rgba8::new(32, 32, 32, 255), right_pane.right() - 6);

        if let Some(cat) = mi.app.root.find_category(&mi.app.selected_category) {
            let max_rows = ((right_pane.h - 24) / 20).max(1) as usize;
            for (idx, entry) in cat.entries.iter().take(max_rows).enumerate() {
                let ry = right_pane.y + 22 + (idx as i32) * 20;
                if idx % 2 == 1 {
                    surf.fill_rect(DwmRect::new(right_pane.x + 2, ry, right_pane.w - 4, 20), Rgba8::new(248, 250, 253, 255));
                }
                draw_text_ft(surf, c1, ry + 3, font, 11.5, &entry.item, Rgba8::new(24, 24, 24, 255), c2 - 6);
                draw_text_ft(surf, c2, ry + 3, font, 11.5, &entry.value, Rgba8::new(24, 24, 24, 255), right_pane.right() - 6);
            }
        }

        let sb = DwmRect::new(client.x, client.bottom() - 22, client.w, 22);
        surf.fill_rect(sb, Rgba8::new(240, 240, 240, 255));
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(208, 210, 214, 255));
        draw_text_ft(surf, sb.x + 8, sb.y + 4, font, 11.0, &format!("Category: {}", mi.app.selected_category), Rgba8::new(48, 48, 48, 255), sb.right() - 8);
    }

    fn draw_dxdiag_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let Some(dx) = win.dxdiag.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(240, 240, 240, 255));

        // Tab bar: System | Display | Sound | Input
        let tabs = [
            (DxDiagTab::System, "System", DwmRect::new(client.x + 12, client.y + 10, 84, 24)),
            (DxDiagTab::Display, "Display", DwmRect::new(client.x + 98, client.y + 10, 84, 24)),
            (DxDiagTab::Sound, "Sound", DwmRect::new(client.x + 184, client.y + 10, 84, 24)),
            (DxDiagTab::Input, "Input", DwmRect::new(client.x + 270, client.y + 10, 84, 24)),
        ];
        let page = DwmRect::new(client.x + 12, client.y + 34, (client.w - 24).max(120), (client.h - 78).max(120));
        surf.fill_rect(page, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, page, Rgba8::new(164, 170, 178, 255));

        for (tab, lbl, r) in tabs {
            let active = dx.app.active_tab == tab;
            let bg = if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(228, 232, 238, 255) };
            surf.fill_rect(r, bg);
            stroke_rect(surf, r, Rgba8::new(164, 170, 178, 255));
            if active {
                surf.fill_rect(DwmRect::new(r.x + 1, r.bottom() - 1, r.w - 2, 2), Rgba8::new(255, 255, 255, 255));
            }
            draw_text_ft(surf, r.x + 18, r.y + 5, if active { bold } else { font }, px, lbl, Rgba8::new(20, 20, 20, 255), r.right() - 4);
        }

        let mut y = page.y + 16;
        let lx = page.x + 16;
        let vx = page.x + 188;
        match dx.app.active_tab {
            DxDiagTab::System => {
                draw_text_ft(surf, lx, y, bold, 12.5, "System Information", Rgba8::new(0, 84, 166, 255), page.right() - 12);
                y += 24;
                let s = &dx.app.system;
                let rows = [
                    ("Machine Name:", s.machine_name.clone()),
                    ("Operating System:", s.operating_system.clone()),
                    ("Language:", s.language.clone()),
                    ("Processor:", s.processor.clone()),
                    ("Memory:", format!("{}MB RAM", s.memory_mb)),
                    ("Page file:", format!("{}MB used, {}MB available", s.page_file_used_mb, s.page_file_available_mb)),
                    ("DirectX Version:", s.directx_version.clone()),
                ];
                for (k, v) in rows {
                    draw_text_ft(surf, lx, y, bold, 11.5, k, Rgba8::new(40, 40, 40, 255), vx - 6);
                    draw_text_ft(surf, vx, y, font, 11.5, &v, Rgba8::new(20, 20, 20, 255), page.right() - 12);
                    y += 22;
                }
            }
            DxDiagTab::Display => {
                draw_text_ft(surf, lx, y, bold, 12.5, "Display Device & DirectX Features", Rgba8::new(0, 84, 166, 255), page.right() - 12);
                y += 24;
                if let Some(d) = dx.app.displays.first() {
                    let rows = [
                        ("Name:", d.card_name.clone()),
                        ("Manufacturer:", d.manufacturer.clone()),
                        ("Chip Type:", d.chip_type.clone()),
                        ("DAC Type:", d.dac_type.clone()),
                        ("Approx. Total Memory:", format!("{} MB", d.dedicated_memory_mb)),
                        ("Current Display Mode:", d.current_mode.clone()),
                        ("Driver:", format!("{} ({})", d.driver_name, d.driver_version)),
                        ("DirectDraw Acceleration:", d.ddraw_status.as_str().to_string()),
                        ("Direct3D Acceleration:", d.d3d_status.as_str().to_string()),
                        ("AGP Texture Acceleration:", d.agp_status.as_str().to_string()),
                    ];
                    for (k, v) in rows {
                        draw_text_ft(surf, lx, y, bold, 11.5, k, Rgba8::new(40, 40, 40, 255), vx - 6);
                        draw_text_ft(surf, vx, y, font, 11.5, &v, Rgba8::new(20, 20, 20, 255), page.right() - 12);
                        y += 21;
                    }
                }
            }
            DxDiagTab::Sound => {
                draw_text_ft(surf, lx, y, bold, 12.5, "Sound Device", Rgba8::new(0, 84, 166, 255), page.right() - 12);
                y += 24;
                if let Some(snd) = dx.app.sounds.first() {
                    let rows = [
                        ("Name:", snd.description.clone()),
                        ("Hardware ID:", snd.hardware_id.clone()),
                        ("Driver Name:", snd.driver_name.clone()),
                        ("Driver Version:", snd.driver_version.clone()),
                        ("Default Sound Playback:", if snd.default_sound_playback { "Yes".into() } else { "No".into() }),
                        ("Notes:", snd.notes.join(" ")),
                    ];
                    for (k, v) in rows {
                        draw_text_ft(surf, lx, y, bold, 11.5, k, Rgba8::new(40, 40, 40, 255), vx - 6);
                        draw_text_ft(surf, vx, y, font, 11.5, &v, Rgba8::new(20, 20, 20, 255), page.right() - 12);
                        y += 22;
                    }
                }
            }
            DxDiagTab::Input => {
                draw_text_ft(surf, lx, y, bold, 12.5, "DirectInput Devices", Rgba8::new(0, 84, 166, 255), page.right() - 12);
                y += 24;
                for dev in &dx.app.input_devices {
                    let line = format!(
                        "{}  |  Attached: {}  |  VID: 0x{:04X}  PID: 0x{:04X}",
                        dev.name,
                        if dev.attached { "Yes" } else { "No" },
                        dev.vendor_id,
                        dev.product_id
                    );
                    draw_text_ft(surf, lx, y, font, 11.5, &line, Rgba8::new(20, 20, 20, 255), page.right() - 12);
                    y += 22;
                }
            }
        }

        // Bottom buttons
        let bot_y = client.bottom() - 34;
        let next_btn = DwmRect::new(client.right() - 252, bot_y, 82, 24);
        let save_btn = DwmRect::new(client.right() - 164, bot_y, 78, 24);
        let exit_btn = DwmRect::new(client.right() - 80, bot_y, 68, 24);
        for (r, lbl) in [(next_btn, "Next Page"), (save_btn, "Save Info"), (exit_btn, "Exit")] {
            surf.fill_rect(r, Rgba8::new(246, 246, 246, 255));
            stroke_rect(surf, r, Rgba8::new(150, 156, 164, 255));
            draw_text_ft(surf, r.x + 12, r.y + 5, font, 11.5, lbl, Rgba8::new(20, 20, 20, 255), r.right() - 4);
        }
    }

    fn draw_eventvwr_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let Some(ev) = win.eventvwr.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(240, 240, 240, 255));

        surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 22), Rgba8::new(245, 246, 247, 255));
        draw_text_ft(surf, client.x + 8, client.y + 4, font, px, "File    Action    View    Help", Rgba8::new(20, 20, 20, 255), client.right() - 8);
        surf.fill_rect(DwmRect::new(client.x, client.y + 22, client.w, 1), Rgba8::new(210, 214, 220, 255));

        let top_y = client.y + 24;
        let body_h = (client.h - 24 - 22).max(60);
        let split_x = client.x + (client.w * 28 / 100).clamp(150, 220);
        let left_pane = DwmRect::new(client.x + 2, top_y, (split_x - client.x - 4).max(40), body_h);
        let right_w = (client.right() - split_x - 4).max(80);
        let list_h = (body_h * 55 / 100).max(80);
        let list_pane = DwmRect::new(split_x + 2, top_y, right_w, list_h);
        let detail_pane = DwmRect::new(split_x + 2, top_y + list_h + 4, right_w, (body_h - list_h - 4).max(50));

        // Left channel tree
        surf.fill_rect(left_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, left_pane, Rgba8::new(160, 166, 174, 255));
        draw_text_ft(surf, left_pane.x + 8, left_pane.y + 6, bold, 11.5, "Event Viewer (Local)", Rgba8::new(24, 24, 24, 255), left_pane.right() - 4);
        draw_text_ft(surf, left_pane.x + 16, left_pane.y + 24, bold, 11.5, "- Windows Logs", Rgba8::new(40, 40, 40, 255), left_pane.right() - 4);
        let channels = [
            EventChannel::Application,
            EventChannel::Security,
            EventChannel::Setup,
            EventChannel::System,
        ];
        for (i, ch) in channels.iter().enumerate() {
            let ry = left_pane.y + 44 + (i as i32) * 22;
            let sel = ev.app.selected_channel == *ch;
            if sel {
                surf.fill_rect(DwmRect::new(left_pane.x + 2, ry, left_pane.w - 4, 20), Rgba8::new(0, 120, 215, 255));
            }
            let tc = if sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(24, 24, 24, 255) };
            let lbl = format!("{} ({})", ch.as_str(), ev.app.count(*ch));
            draw_text_ft(surf, left_pane.x + 28, ry + 3, font, 11.5, &lbl, tc, left_pane.right() - 4);
        }

        // Right top: event list
        surf.fill_rect(list_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, list_pane, Rgba8::new(160, 166, 174, 255));
        let hdr = DwmRect::new(list_pane.x + 1, list_pane.y + 1, list_pane.w - 2, 20);
        surf.fill_rect(hdr, Rgba8::new(242, 244, 248, 255));
        surf.fill_rect(DwmRect::new(hdr.x, hdr.bottom() - 1, hdr.w, 1), Rgba8::new(200, 206, 214, 255));
        let c1 = list_pane.x + 8;
        let c2 = list_pane.x + 92;
        let c3 = list_pane.x + 236;
        let c4 = list_pane.right() - 74;
        draw_text_ft(surf, c1, hdr.y + 3, bold, 11.0, "Level", Rgba8::new(32, 32, 32, 255), c2 - 4);
        draw_text_ft(surf, c2, hdr.y + 3, bold, 11.0, "Date and Time", Rgba8::new(32, 32, 32, 255), c3 - 4);
        draw_text_ft(surf, c3, hdr.y + 3, bold, 11.0, "Source", Rgba8::new(32, 32, 32, 255), c4 - 4);
        draw_text_ft(surf, c4, hdr.y + 3, bold, 11.0, "Event ID", Rgba8::new(32, 32, 32, 255), list_pane.right() - 4);

        let records = ev.app.query(ev.app.selected_channel, &EventFilter::default());
        let max_rows = ((list_pane.h - 24) / 20).max(1) as usize;
        for (idx, rec) in records.iter().take(max_rows).enumerate() {
            let ry = list_pane.y + 22 + (idx as i32) * 20;
            let sel = ev.selected_idx == idx;
            if sel {
                surf.fill_rect(DwmRect::new(list_pane.x + 2, ry, list_pane.w - 4, 20), Rgba8::new(0, 120, 215, 255));
            }
            let badge_col = match rec.level {
                EventLevel::Critical | EventLevel::Error => Rgba8::new(204, 36, 36, 255),
                EventLevel::Warning => Rgba8::new(212, 144, 0, 255),
                EventLevel::Information => Rgba8::new(0, 114, 198, 255),
            };
            surf.fill_rect(DwmRect::new(c1, ry + 5, 8, 10), badge_col);
            let tc = if sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(24, 24, 24, 255) };
            draw_text_ft(surf, c1 + 12, ry + 3, font, 11.0, rec.level.as_str(), tc, c2 - 4);
            draw_text_ft(surf, c2, ry + 3, font, 11.0, &rec.timestamp_utc, tc, c3 - 4);
            draw_text_ft(surf, c3, ry + 3, font, 11.0, &rec.source, tc, c4 - 4);
            draw_text_ft(surf, c4, ry + 3, font, 11.0, &rec.event_id.to_string(), tc, list_pane.right() - 4);
        }

        // Right bottom: General event detail pane
        surf.fill_rect(detail_pane, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, detail_pane, Rgba8::new(160, 166, 174, 255));
        if let Some(rec) = records.get(ev.selected_idx).or_else(|| records.first()) {
            let mut dy = detail_pane.y + 6;
            for line in rec.to_general_pane().lines() {
                if dy + 15 > detail_pane.bottom() - 4 {
                    break;
                }
                draw_text_ft(surf, detail_pane.x + 8, dy, font, 11.0, line, Rgba8::new(28, 28, 28, 255), detail_pane.right() - 8);
                dy += 15;
            }
        }

        let sb = DwmRect::new(client.x, client.bottom() - 22, client.w, 22);
        surf.fill_rect(sb, Rgba8::new(240, 240, 240, 255));
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(208, 210, 214, 255));
        draw_text_ft(
            surf,
            sb.x + 8,
            sb.y + 4,
            font,
            11.0,
            &format!("{} - {} event(s)", ev.app.selected_channel.as_str(), records.len()),
            Rgba8::new(48, 48, 48, 255),
            sb.right() - 8,
        );
    }

    fn draw_perfmon_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let Some(pm) = win.perfmon.as_ref() else {
            return;
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);
        surf.fill_rect(client, Rgba8::new(240, 240, 240, 255));

        // Top switcher tabs + Sample Now button
        let tab_pm = DwmRect::new(client.x + 10, client.y + 8, 148, 24);
        let tab_rm = DwmRect::new(client.x + 162, client.y + 8, 132, 24);
        let sample_btn = DwmRect::new(client.right() - 104, client.y + 8, 92, 24);
        for (r, lbl, active) in [
            (tab_pm, "Performance Monitor", !pm.view_resmon),
            (tab_rm, "Resource Monitor", pm.view_resmon),
        ] {
            surf.fill_rect(r, if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(226, 230, 236, 255) });
            stroke_rect(surf, r, Rgba8::new(158, 164, 174, 255));
            draw_text_ft(surf, r.x + 10, r.y + 5, if active { bold } else { font }, px, lbl, Rgba8::new(20, 20, 20, 255), r.right() - 4);
        }
        surf.fill_rect(sample_btn, Rgba8::new(246, 248, 252, 255));
        stroke_rect(surf, sample_btn, Rgba8::new(150, 156, 164, 255));
        draw_text_ft(surf, sample_btn.x + 10, sample_btn.y + 5, font, 11.0, "Sample Now", Rgba8::new(20, 20, 20, 255), sample_btn.right() - 4);

        if !pm.view_resmon {
            // Live multi-series Performance Monitor graph
            let graph = DwmRect::new(client.x + 10, client.y + 38, (client.w - 20).max(160), (client.h - 166).max(120));
            surf.fill_rect(graph, Rgba8::new(255, 255, 255, 255));
            stroke_rect(surf, graph, Rgba8::new(150, 156, 164, 255));

            // Horizontal & vertical gridlines
            for i in 1..10 {
                let gy = graph.y + (graph.h * i) / 10;
                surf.fill_rect(DwmRect::new(graph.x + 1, gy, graph.w - 2, 1), Rgba8::new(232, 236, 242, 255));
            }
            for i in 1..12 {
                let gx = graph.x + (graph.w * i) / 12;
                surf.fill_rect(DwmRect::new(gx, graph.y + 1, 1, graph.h - 2), Rgba8::new(232, 236, 242, 255));
            }
            draw_text_ft(surf, graph.x + 4, graph.y + 3, font, 10.0, "100", Rgba8::new(96, 100, 108, 255), graph.x + 36);
            draw_text_ft(surf, graph.x + 4, graph.bottom() - 14, font, 10.0, "0", Rgba8::new(96, 100, 108, 255), graph.x + 28);

            let series: [(&str, &str, Rgba8, f64); 4] = [
                (r"\Processor(_Total)\% Processor Time", "% Processor Time", Rgba8::new(0, 140, 54, 255), 100.0),
                (r"\Memory\Available MBytes", "Memory Available MB", Rgba8::new(0, 112, 204, 255), 8192.0),
                (r"\PhysicalDisk(_Total)\% Disk Time", "% Disk Time", Rgba8::new(204, 96, 0, 255), 100.0),
                (r"\Network Interface(Ethernet)\Bytes Total/sec", "Network Bytes/sec", Rgba8::new(156, 48, 176, 255), 100.0),
            ];

            for (path, _label, col, max_val) in series {
                if let Some(counter) = pm.app.counters.get(path) {
                    let samples = counter.samples();
                    if samples.len() >= 2 {
                        let n = samples.len();
                        let step_x = (graph.w - 16).max(1) as f64 / (n.saturating_sub(1).max(1)) as f64;
                        for idx in 1..n {
                            let v0 = (samples[idx - 1].1 / max_val).clamp(0.0, 1.0);
                            let v1 = (samples[idx].1 / max_val).clamp(0.0, 1.0);
                            let x0 = graph.x + 8 + ((idx - 1) as f64 * step_x) as i32;
                            let x1 = graph.x + 8 + (idx as f64 * step_x) as i32;
                            let y0 = graph.bottom() - 6 - (v0 * (graph.h - 12) as f64) as i32;
                            let y1 = graph.bottom() - 6 - (v1 * (graph.h - 12) as f64) as i32;
                            draw_surface_line(surf, x0, y0, x1, y1, col);
                        }
                    }
                }
            }

            // Counter legend & stats table at bottom
            let leg = DwmRect::new(client.x + 10, graph.bottom() + 8, (client.w - 20).max(160), (client.bottom() - graph.bottom() - 16).max(80));
            surf.fill_rect(leg, Rgba8::new(255, 255, 255, 255));
            stroke_rect(surf, leg, Rgba8::new(156, 162, 170, 255));
            surf.fill_rect(DwmRect::new(leg.x + 1, leg.y + 1, leg.w - 2, 20), Rgba8::new(242, 244, 248, 255));
            let c_name = leg.x + 24;
            let c_last = leg.x + (leg.w * 54 / 100);
            let c_avg = leg.x + (leg.w * 70 / 100);
            let c_max = leg.x + (leg.w * 85 / 100);
            draw_text_ft(surf, c_name, leg.y + 3, bold, 11.0, "Counter", Rgba8::new(32, 32, 32, 255), c_last - 4);
            draw_text_ft(surf, c_last, leg.y + 3, bold, 11.0, "Last", Rgba8::new(32, 32, 32, 255), c_avg - 4);
            draw_text_ft(surf, c_avg, leg.y + 3, bold, 11.0, "Average", Rgba8::new(32, 32, 32, 255), c_max - 4);
            draw_text_ft(surf, c_max, leg.y + 3, bold, 11.0, "Maximum", Rgba8::new(32, 32, 32, 255), leg.right() - 4);

            for (i, (path, label, col, _)) in series.iter().enumerate() {
                let ry = leg.y + 22 + (i as i32) * 20;
                if ry + 18 > leg.bottom() {
                    break;
                }
                surf.fill_rect(DwmRect::new(leg.x + 8, ry + 7, 10, 4), *col);
                draw_text_ft(surf, c_name, ry + 3, font, 11.0, label, Rgba8::new(24, 24, 24, 255), c_last - 4);
                if let Some(st) = pm.app.counter_stats(path) {
                    draw_text_ft(surf, c_last, ry + 3, font, 11.0, &format!("{:.1}", st.last), Rgba8::new(24, 24, 24, 255), c_avg - 4);
                    draw_text_ft(surf, c_avg, ry + 3, font, 11.0, &format!("{:.1}", st.average), Rgba8::new(24, 24, 24, 255), c_max - 4);
                    draw_text_ft(surf, c_max, ry + 3, font, 11.0, &format!("{:.1}", st.max), Rgba8::new(24, 24, 24, 255), leg.right() - 4);
                }
            }
        } else {
            // Resource Monitor overview (CPU / Memory / Disk / Network totals + processes)
            let box_r = DwmRect::new(client.x + 10, client.y + 38, (client.w - 20).max(160), (client.h - 48).max(120));
            surf.fill_rect(box_r, Rgba8::new(255, 255, 255, 255));
            stroke_rect(surf, box_r, Rgba8::new(156, 162, 170, 255));
            let (tot_cpu, tot_mem_kb, tot_disk_bps, tot_net_bps) = pm.resmon.totals();
            let summary = format!(
                "CPU: {:.1}%   |   Working Set: {} MB   |   Disk I/O: {} KB/s   |   Network: {} KB/s",
                tot_cpu,
                tot_mem_kb / 1024,
                tot_disk_bps / 1024,
                tot_net_bps / 1024,
            );
            surf.fill_rect(DwmRect::new(box_r.x + 1, box_r.y + 1, box_r.w - 2, 26), Rgba8::new(236, 242, 250, 255));
            draw_text_ft(surf, box_r.x + 10, box_r.y + 6, bold, 11.5, &summary, Rgba8::new(16, 64, 128, 255), box_r.right() - 8);

            let mut y = box_r.y + 34;
            draw_text_ft(surf, box_r.x + 10, y, bold, 11.5, "Image", Rgba8::new(32, 32, 32, 255), box_r.x + 170);
            draw_text_ft(surf, box_r.x + 176, y, bold, 11.5, "PID", Rgba8::new(32, 32, 32, 255), box_r.x + 240);
            draw_text_ft(surf, box_r.x + 246, y, bold, 11.5, "CPU %", Rgba8::new(32, 32, 32, 255), box_r.x + 320);
            draw_text_ft(surf, box_r.x + 326, y, bold, 11.5, "Working Set", Rgba8::new(32, 32, 32, 255), box_r.right() - 10);
            y += 22;
            for proc in pm.resmon.processes.values() {
                if y + 20 > box_r.bottom() - 6 {
                    break;
                }
                draw_text_ft(surf, box_r.x + 10, y, font, 11.5, &proc.image_name, Rgba8::new(24, 24, 24, 255), box_r.x + 170);
                draw_text_ft(surf, box_r.x + 176, y, font, 11.5, &proc.pid.to_string(), Rgba8::new(24, 24, 24, 255), box_r.x + 240);
                draw_text_ft(surf, box_r.x + 246, y, font, 11.5, &format!("{:.1}%", proc.cpu_pct), Rgba8::new(24, 24, 24, 255), box_r.x + 320);
                draw_text_ft(surf, box_r.x + 326, y, font, 11.5, &format!("{} KB", proc.working_set_kb), Rgba8::new(24, 24, 24, 255), box_r.right() - 10);
                y += 20;
            }
        }
    }

    fn draw_run_dialog_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let is_classic = matches!(
            self.edition,
            WindowsEdition::Win31
                | WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        );
        let bg = match self.edition {
            WindowsEdition::WinXp => Rgba8::new(236, 233, 216, 255),
            WindowsEdition::Win2000 | WindowsEdition::WinMe => Rgba8::new(212, 208, 200, 255),
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 | WindowsEdition::Win31 => {
                Rgba8::new(192, 192, 192, 255)
            }
            WindowsEdition::Win11 => Rgba8::new(243, 243, 243, 255),
            _ => Rgba8::new(240, 240, 240, 255),
        };
        surf.fill_rect(client, bg);

        let reg_f = edition_ui_regular(self.edition);
        let bold_f = edition_ui_bold(self.edition);
        let fg = Rgba8::new(16, 16, 16, 255);

        // Run icon (32x32) on top-left
        let icon_r = DwmRect::new(client.x + 14, client.y + 14, 32, 32);
        if let Some(sp) = self.assets.icon_cmd.as_ref().or(self.assets.icon_explorer.as_ref()) {
            blit_sprite_scaled(surf, sp, icon_r.x, icon_r.y, 32, 32);
        } else {
            surf.fill_rect(icon_r, Rgba8::new(0, 120, 215, 255));
            draw_bevel_3d(surf, icon_r, true);
        }

        // Authentic Run prompt text
        draw_text_ft(
            surf,
            client.x + 56,
            client.y + 14,
            reg_f,
            11.5,
            "Type the name of a program, folder, document, or",
            fg,
            client.right() - 12,
        );
        draw_text_ft(
            surf,
            client.x + 56,
            client.y + 30,
            reg_f,
            11.5,
            "Internet resource, and Windows will open it for you.",
            fg,
            client.right() - 12,
        );

        // "Open:" label + white text input box
        draw_text_ft(surf, client.x + 14, client.y + 66, reg_f, 11.5, "Open:", fg, client.x + 56);
        let input_r = DwmRect::new(client.x + 56, client.y + 61, (client.w - 72).max(120), 23);
        surf.fill_rect(input_r, Rgba8::new(255, 255, 255, 255));
        if is_classic {
            draw_bevel_3d(surf, input_r, false);
        } else if self.edition == WindowsEdition::Win11 {
            stroke_rounded_rect_aa(surf, input_r, 4.0, 4.0, 4.0, 4.0, WIN11_ACCENT_BLUE);
        } else {
            stroke_rect(surf, input_r, Rgba8::new(122, 152, 198, 255));
        }
        let shown = format!("{}|", win.run_input);
        draw_text_ft(surf, input_r.x + 6, input_r.y + 5, reg_f, 12.0, &shown, fg, input_r.right() - 6);

        if let Some(ref err) = win.run_error {
            draw_text_ft(
                surf,
                client.x + 14,
                client.y + 89,
                reg_f,
                10.5,
                err,
                Rgba8::new(196, 24, 24, 255),
                client.right() - 12,
            );
        }

        // Bottom-right OK / Cancel / Browse... buttons
        let (ok_r, cancel_r, browse_r) = run_dialog_button_rects(client);
        for (btn_r, label, is_default) in [(ok_r, "OK", true), (cancel_r, "Cancel", false), (browse_r, "Browse...", false)] {
            let hover = btn_r.contains(self.mouse_x, self.mouse_y);
            if is_classic {
                surf.fill_rect(btn_r, bg);
                draw_bevel_3d(surf, btn_r, true);
                if is_default {
                    stroke_rect(surf, btn_r, Rgba8::new(0, 0, 0, 255));
                }
            } else if self.edition == WindowsEdition::WinXp {
                draw_xp_luna_button(surf, btn_r, label, is_default, hover, reg_f, 11.0);
                continue;
            } else if self.edition == WindowsEdition::Win11 {
                let fill = if is_default {
                    if hover { Rgba8::new(0, 92, 174, 255) } else { WIN11_ACCENT_BLUE }
                } else if hover {
                    Rgba8::new(248, 248, 248, 255)
                } else {
                    Rgba8::new(255, 255, 255, 255)
                };
                fill_rounded_rect_aa(surf, btn_r, 4.0, 4.0, 4.0, 4.0, fill);
                stroke_rounded_rect_aa(surf, btn_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 32));
            } else {
                let fill = if hover {
                    Rgba8::new(229, 241, 251, 255)
                } else {
                    Rgba8::new(244, 244, 244, 255)
                };
                fill_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, fill);
                let border = if is_default { WIN10_ACCENT_BLUE } else { Rgba8::new(140, 140, 140, 255) };
                stroke_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, border);
            }
            let txt_col = if self.edition == WindowsEdition::Win11 && is_default {
                Rgba8::new(255, 255, 255, 255)
            } else {
                fg
            };
            let (tw, _, _) = measure_text_ft(if is_default { bold_f } else { reg_f }, 11.5, label);
            let tx = btn_r.x + ((btn_r.w as f32 - tw) * 0.5).round() as i32;
            draw_text_ft(surf, tx, btn_r.y + 5, if is_default { bold_f } else { reg_f }, 11.5, label, txt_col, btn_r.right() - 2);
        }
    }

    fn draw_about_windows_client(&self, surf: &mut Surface, _win: &NativeWindow, client: DwmRect) {
        let is_classic = matches!(
            self.edition,
            WindowsEdition::Win31
                | WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        );
        let bg = match self.edition {
            WindowsEdition::WinXp => Rgba8::new(236, 233, 216, 255),
            WindowsEdition::Win2000 | WindowsEdition::WinMe => Rgba8::new(212, 208, 200, 255),
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 | WindowsEdition::Win31 => {
                Rgba8::new(192, 192, 192, 255)
            }
            _ => Rgba8::new(240, 240, 240, 255),
        };
        surf.fill_rect(client, bg);

        let reg_f = edition_ui_regular(self.edition);
        let bold_f = edition_ui_bold(self.edition);
        let fg = Rgba8::new(16, 16, 16, 255);
        let (banner_title, ver_line, copyright) = winver_details(self.edition, self.sub_edition);

        // Top Windows banner (72px)
        let banner = DwmRect::new(client.x, client.y, client.w, 72);
        match self.edition {
            WindowsEdition::Win11 => {
                surf.fill_rect(banner, Rgba8::new(255, 255, 255, 255));
                draw_win11_logo_aa(surf, banner.x + 28, banner.y + 20, 32);
                draw_text_ft(surf, banner.x + 72, banner.y + 22, FontStyle::UiBold, 24.0, banner_title, WIN11_ACCENT_BLUE, banner.right() - 16);
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                surf.fill_rect(banner, Rgba8::new(255, 255, 255, 255));
                draw_win10_flag_aa(surf, banner.x + 28, banner.y + 20, 30, WIN10_ACCENT_BLUE);
                draw_text_ft(surf, banner.x + 70, banner.y + 22, FontStyle::UiBold, 23.0, banner_title, WIN10_ACCENT_BLUE, banner.right() - 16);
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                fill_hgradient(surf, banner, Rgba8::new(20, 74, 146, 255), WIN7_AERO_BLUE);
                draw_xp_waving_flag_aa(surf, banner.x + 24, banner.y + 18, 32);
                draw_text_shadow_ft(surf, banner.x + 68, banner.y + 22, FontStyle::UiBold, 22.0, banner_title, Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 24, 64, 180), banner.right() - 16);
            }
            WindowsEdition::WinXp => {
                fill_hgradient(surf, banner, Rgba8::new(10, 56, 168, 255), Rgba8::new(72, 148, 246, 255));
                draw_xp_waving_flag_aa(surf, banner.x + 24, banner.y + 18, 32);
                draw_text_shadow_ft(surf, banner.x + 68, banner.y + 22, bold_f, 20.0, banner_title, Rgba8::new(255, 255, 255, 255), Rgba8::new(8, 26, 92, 180), banner.right() - 16);
                surf.fill_rect(DwmRect::new(banner.x, banner.bottom() - 3, banner.w, 3), Rgba8::new(236, 148, 42, 255));
            }
            _ => {
                fill_hgradient(surf, banner, Rgba8::new(0, 0, 128, 255), Rgba8::new(16, 132, 208, 255));
                draw_xp_waving_flag_aa(surf, banner.x + 20, banner.y + 20, 28);
                draw_text_ft(surf, banner.x + 60, banner.y + 24, bold_f, 18.0, banner_title, Rgba8::new(255, 255, 255, 255), banner.right() - 12);
            }
        }
        surf.fill_rect(DwmRect::new(client.x + 12, banner.bottom() + 2, client.w - 24, 1), Rgba8::new(160, 160, 160, 255));

        // Version, copyright, and license info
        let tx = client.x + 22;
        let max_x = client.right() - 16;
        draw_text_ft(surf, tx, client.y + 88, bold_f, 12.0, banner_title, fg, max_x);
        draw_text_ft(surf, tx, client.y + 106, reg_f, 11.5, ver_line, fg, max_x);
        draw_text_ft(surf, tx, client.y + 124, reg_f, 11.5, copyright, fg, max_x);

        draw_text_ft(
            surf,
            tx,
            client.y + 150,
            reg_f,
            11.0,
            "The Windows operating system and its user interface are",
            fg,
            max_x,
        );
        draw_text_ft(
            surf,
            tx,
            client.y + 166,
            reg_f,
            11.0,
            "protected by trademark and intellectual property rights.",
            fg,
            max_x,
        );

        draw_text_ft(
            surf,
            tx,
            client.y + 196,
            reg_f,
            11.5,
            "This product is licensed to:",
            fg,
            max_x,
        );
        draw_text_ft(surf, tx + 18, client.y + 216, bold_f, 12.0, self.active_username(), fg, max_x);
        draw_text_ft(surf, tx + 18, client.y + 234, reg_f, 11.0, "vibeOS Native Workstation", Rgba8::new(72, 72, 72, 255), max_x);

        // Bottom-right OK button
        let ok_r = about_windows_ok_rect(client);
        let hover = ok_r.contains(self.mouse_x, self.mouse_y);
        if is_classic {
            surf.fill_rect(ok_r, bg);
            draw_bevel_3d(surf, ok_r, true);
            stroke_rect(surf, ok_r, Rgba8::new(0, 0, 0, 255));
        } else if self.edition == WindowsEdition::Win11 {
            fill_rounded_rect_aa(surf, ok_r, 4.0, 4.0, 4.0, 4.0, if hover { Rgba8::new(0, 92, 174, 255) } else { WIN11_ACCENT_BLUE });
        } else {
            fill_rounded_rect_aa(surf, ok_r, 3.0, 3.0, 3.0, 3.0, if hover { Rgba8::new(229, 241, 251, 255) } else { Rgba8::new(244, 244, 244, 255) });
            stroke_rounded_rect_aa(surf, ok_r, 3.0, 3.0, 3.0, 3.0, WIN10_ACCENT_BLUE);
        }
        let ok_fg = if self.edition == WindowsEdition::Win11 { Rgba8::new(255, 255, 255, 255) } else { fg };
        let (tw, _, _) = measure_text_ft(bold_f, 11.5, "OK");
        draw_text_ft(surf, ok_r.x + ((ok_r.w as f32 - tw) * 0.5).round() as i32, ok_r.y + 5, bold_f, 11.5, "OK", ok_fg, ok_r.right());
    }

    fn draw_msdos_exec_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        // Authentic Windows 1.01 / 2.03 MS-DOS Executive:
        // White background, crisp black "File  View  Special" menubar, A: C: drive icons, clickable EXE list
        surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));
        let bold_f = edition_ui_bold(self.edition);
        let reg_f = edition_ui_regular(self.edition);
        let mono_f = edition_mono(self.edition);

        // 1. Menubar: File  View  Special
        let mb = DwmRect::new(client.x, client.y, client.w, 22);
        surf.fill_rect(mb, Rgba8::new(255, 255, 255, 255));
        draw_text_ft(surf, client.x + 10, client.y + 4, bold_f, 12.0, "File    View    Special", Rgba8::new(0, 0, 0, 255), client.right() - 8);
        surf.fill_rect(DwmRect::new(client.x, client.y + 21, client.w, 1), Rgba8::new(0, 0, 0, 255));

        // 2. Drive icons strip: [A:] [C:] + current directory
        let drive_a = DwmRect::new(client.x + 8, client.y + 26, 36, 20);
        let drive_c = DwmRect::new(client.x + 48, client.y + 26, 36, 20);
        for (dr, ch) in [(drive_a, 'A'), (drive_c, 'C')] {
            let active = win.msdos_drive == ch;
            surf.fill_rect(dr, if active { Rgba8::new(0, 0, 0, 255) } else { Rgba8::new(255, 255, 255, 255) });
            stroke_rect(surf, dr, Rgba8::new(0, 0, 0, 255));
            let label = format!("{ch}:");
            draw_text_ft(
                surf,
                dr.x + 10,
                dr.y + 4,
                bold_f,
                11.5,
                &label,
                if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) },
                dr.right() - 2,
            );
        }
        let path_str = if win.msdos_drive == 'A' { "A:\\" } else { "C:\\WINDOWS" };
        draw_text_ft(surf, client.x + 98, client.y + 30, bold_f, 12.0, path_str, Rgba8::new(0, 0, 0, 255), client.right() - 8);
        surf.fill_rect(DwmRect::new(client.x, client.y + 50, client.w, 1), Rgba8::new(0, 0, 0, 255));

        // 3. Multi-column clickable file list (CALC.EXE, NOTEPAD.EXE, PAINT.EXE, CMD.EXE, ...)
        let list_y = client.y + 56;
        let col_w = ((client.w - 24) / 3).max(120);
        let entries = msdos_exec_entries();
        for (idx, entry) in entries.iter().enumerate() {
            let col = (idx / 8) as i32;
            let row = (idx % 8) as i32;
            let r = DwmRect::new(client.x + 12 + col * col_w, list_y + row * 22, col_w - 8, 20);
            if r.bottom() > client.bottom() - 8 {
                continue;
            }
            let selected = win.msdos_selected == Some(idx);
            let hover = r.contains(self.mouse_x, self.mouse_y);
            if selected {
                surf.fill_rect(r, Rgba8::new(0, 0, 0, 255));
            } else if hover {
                surf.fill_rect(r, Rgba8::new(224, 240, 240, 255));
            }
            let fg = if selected { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) };
            let f = if entry.name.ends_with(".EXE") { bold_f } else { mono_f };
            draw_text_ft(surf, r.x + 6, r.y + 4, f, 12.0, entry.name, fg, r.right() - 4);
        }

        // Bottom edition status hint
        let edition_note = if self.sub_edition == ClassicSubEdition::Win101 {
            "Microsoft Windows 1.01 - MS-DOS Executive (Click any .EXE to launch)"
        } else {
            "Microsoft Windows 2.03 - MS-DOS Executive (Click any .EXE to launch)"
        };
        surf.fill_rect(DwmRect::new(client.x, client.bottom() - 22, client.w, 1), Rgba8::new(0, 0, 0, 255));
        draw_text_ft(surf, client.x + 10, client.bottom() - 17, reg_f, 11.0, edition_note, Rgba8::new(40, 40, 40, 255), client.right() - 8);
    }

    fn draw_paint_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let modern = matches!(
            self.edition,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        );
        let is_xp = self.edition == WindowsEdition::WinXp;
        let chrome_bg = if modern {
            Rgba8::new(245, 246, 247, 255)
        } else if is_xp {
            Rgba8::new(236, 233, 216, 255)
        } else if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
            Rgba8::new(212, 208, 200, 255)
        } else {
            Rgba8::new(192, 192, 192, 255)
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);

        surf.fill_rect(client, chrome_bg);

        let (tool_rects, canvas_rect, swatch_rects, size_rects) = paint_layout(client, modern);

        if modern {
            // Win7-11 Paint Ribbon top chrome
            let tab_bar = DwmRect::new(client.x, client.y, client.w, 24);
            surf.fill_rect(tab_bar, Rgba8::new(255, 255, 255, 255));
            let file_tab = DwmRect::new(client.x, client.y + 1, 48, 22);
            surf.fill_rect(file_tab, Rgba8::new(25, 121, 202, 255));
            draw_text_ft(surf, file_tab.x + 12, file_tab.y + 4, font, 11.5, "File", Rgba8::new(255, 255, 255, 255), file_tab.right());
            let home_tab = DwmRect::new(client.x + 50, client.y + 1, 52, 22);
            surf.fill_rect(home_tab, Rgba8::new(245, 246, 247, 255));
            stroke_rect(surf, home_tab, Rgba8::new(218, 220, 224, 255));
            draw_text_ft(surf, home_tab.x + 10, home_tab.y + 4, bold, 11.5, "Home", Rgba8::new(24, 24, 24, 255), home_tab.right());
            draw_text_ft(surf, client.x + 112, client.y + 5, font, 11.5, "View", Rgba8::new(72, 72, 72, 255), client.x + 156);
            surf.fill_rect(DwmRect::new(client.x, client.y + 23, client.w, 1), Rgba8::new(214, 218, 224, 255));
            let ribbon = DwmRect::new(client.x, client.y + 24, client.w, 56);
            surf.fill_rect(ribbon, Rgba8::new(245, 246, 247, 255));
            surf.fill_rect(DwmRect::new(client.x, ribbon.bottom() - 1, client.w, 1), Rgba8::new(214, 218, 224, 255));
            draw_text_ft(surf, client.x + 16, ribbon.bottom() - 15, font, 10.0, "Tools", Rgba8::new(108, 114, 124, 255), client.x + 160);
            draw_text_ft(surf, client.x + 258, ribbon.bottom() - 15, font, 10.0, "Colors", Rgba8::new(108, 114, 124, 255), client.right() - 8);
        } else {
            // Classic 95-XP Menubar: File  Edit  View  Image  Colors  Help
            let mb = DwmRect::new(client.x, client.y, client.w, 22);
            surf.fill_rect(mb, chrome_bg);
            let mut mx = client.x + 8;
            for label in ["File", "Edit", "View", "Image", "Colors", "Help"] {
                draw_text_ft(surf, mx, client.y + 4, font, px, label, Rgba8::new(0, 0, 0, 255), client.right() - 4);
                let (tw, _, _) = measure_text_ft(font, px, label);
                mx += tw.round() as i32 + 14;
            }
            // Etched horizontal divider below menubar
            surf.fill_rect(DwmRect::new(client.x, client.y + 21, client.w, 1), Rgba8::new(128, 128, 128, 255));
            surf.fill_rect(DwmRect::new(client.x, client.y + 22, client.w, 1), Rgba8::new(255, 255, 255, 255));
        }

        // 16-tool toolbox
        for (idx, r) in tool_rects.iter().enumerate() {
            let active = win.paint.tool as usize == idx;
            let hover = r.contains(self.mouse_x, self.mouse_y);
            if modern {
                if active {
                    fill_rounded_rect_aa(surf, *r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(201, 224, 247, 255));
                    stroke_rounded_rect_aa(surf, *r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(98, 162, 228, 255));
                } else if hover {
                    fill_rounded_rect_aa(surf, *r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(229, 241, 251, 255));
                }
            } else {
                surf.fill_rect(*r, if active { Rgba8::new(244, 244, 244, 255) } else { chrome_bg });
                draw_bevel_3d(surf, *r, !active);
            }
            draw_paint_tool_icon(surf, *r, idx);
        }

        // Tool options / brush size box (classic left sidebar below tools)
        if !modern {
            let opt_box = DwmRect::new(client.x + 7, client.y + 232, 42, 62);
            surf.fill_rect(opt_box, chrome_bg);
            draw_bevel_3d(surf, opt_box, false);
            for (idx, r) in size_rects.iter().enumerate() {
                let sz = match idx { 0 => 1, 1 => 3, _ => 5 };
                let sel = win.paint.brush_size == sz;
                if sel {
                    surf.fill_rect(*r, Rgba8::new(10, 36, 106, 255));
                }
                let col = if sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) };
                let bar_h = sz.min(5);
                surf.fill_rect(DwmRect::new(r.x + 6, r.y + (r.h - bar_h) / 2, r.w - 12, bar_h), col);
            }
        }

        // Sunken gray workspace frame around white canvas + scrollbars
        let ws = if modern {
            DwmRect::new(client.x + 6, client.y + 84, client.w - 12, (client.h - 110).max(60))
        } else {
            DwmRect::new(client.x + 56, client.y + 24, (client.w - 60).max(80), (client.h - 92).max(60))
        };
        surf.fill_rect(ws, if modern { Rgba8::new(210, 220, 234, 255) } else { Rgba8::new(128, 128, 128, 255) });
        draw_bevel_3d(surf, ws, false);

        // Right vertical scrollbar & bottom horizontal scrollbar (classic/XP)
        let sb_sz = 16;
        if !modern && ws.w > 40 && ws.h > 40 {
            let vsb = DwmRect::new(ws.right() - sb_sz - 1, ws.y + 1, sb_sz, ws.h - sb_sz - 2);
            surf.fill_rect(vsb, Rgba8::new(230, 227, 214, 255));
            let v_up = DwmRect::new(vsb.x, vsb.y, sb_sz, sb_sz);
            let v_dn = DwmRect::new(vsb.x, vsb.bottom() - sb_sz, sb_sz, sb_sz);
            surf.fill_rect(v_up, chrome_bg);
            draw_bevel_3d(surf, v_up, true);
            draw_win31_triangle(surf, v_up, false, Rgba8::new(0, 0, 0, 255));
            surf.fill_rect(v_dn, chrome_bg);
            draw_bevel_3d(surf, v_dn, true);
            draw_win31_triangle(surf, v_dn, true, Rgba8::new(0, 0, 0, 255));
            let v_thumb = DwmRect::new(vsb.x, vsb.y + sb_sz, sb_sz, ((vsb.h - sb_sz * 2) * 3 / 4).max(16));
            surf.fill_rect(v_thumb, chrome_bg);
            draw_bevel_3d(surf, v_thumb, true);

            let hsb = DwmRect::new(ws.x + 1, ws.bottom() - sb_sz - 1, ws.w - sb_sz - 2, sb_sz);
            surf.fill_rect(hsb, Rgba8::new(230, 227, 214, 255));
            let h_lt = DwmRect::new(hsb.x, hsb.y, sb_sz, sb_sz);
            let h_rt = DwmRect::new(hsb.right() - sb_sz, hsb.y, sb_sz, sb_sz);
            surf.fill_rect(h_lt, chrome_bg);
            draw_bevel_3d(surf, h_lt, true);
            surf.fill_rect(h_rt, chrome_bg);
            draw_bevel_3d(surf, h_rt, true);
            let h_thumb = DwmRect::new(hsb.x + sb_sz, hsb.y, ((hsb.w - sb_sz * 2) / 2).max(20), sb_sz);
            surf.fill_rect(h_thumb, chrome_bg);
            draw_bevel_3d(surf, h_thumb, true);
        }

        // Blit live drawable white canvas buffer
        let cw = (canvas_rect.w.max(0) as u32).min(win.paint.canvas_w);
        let ch = (canvas_rect.h.max(0) as u32).min(win.paint.canvas_h);
        for py in 0..ch {
            let dy = canvas_rect.y + py as i32;
            if dy < 0 || dy >= surf.height as i32 {
                continue;
            }
            let row_off = (py * win.paint.canvas_w) as usize;
            for px in 0..cw {
                let dx = canvas_rect.x + px as i32;
                if dx < 0 || dx >= surf.width as i32 {
                    continue;
                }
                let b = win.paint.canvas[row_off + px as usize].to_le_bytes();
                surf.set_pixel(dx, dy, Rgba8::new(b[0], b[1], b[2], 255));
            }
        }
        // Resize handles on canvas right/bottom/corner (exact blue 3x3 handles from XP Paint)
        for (hx, hy) in [
            (canvas_rect.x + cw as i32, canvas_rect.y + (ch as i32) / 2),
            (canvas_rect.x + (cw as i32) / 2, canvas_rect.y + ch as i32),
            (canvas_rect.x + cw as i32, canvas_rect.y + ch as i32),
        ] {
            surf.fill_rect(DwmRect::new(hx, hy, 3, 3), Rgba8::new(0, 0, 128, 255));
        }

        // Live shape preview while dragging Line/Rect/Ellipse
        if let (Some((x0, y0)), Some((x1, y1))) = (win.paint.shape_start, win.paint.shape_cur) {
            let col = win.paint.fg_color;
            let p0x = canvas_rect.x + x0;
            let p0y = canvas_rect.y + y0;
            let p1x = canvas_rect.x + x1;
            let p1y = canvas_rect.y + y1;
            match win.paint.tool {
                PaintTool::Rect | PaintTool::RoundedRect | PaintTool::Polygon => {
                    let r = DwmRect::new(p0x.min(p1x), p0y.min(p1y), (p1x - p0x).abs() + 1, (p1y - p0y).abs() + 1);
                    stroke_rect(surf, r, col);
                }
                _ => {
                    draw_surface_line(surf, p0x, p0y, p1x, p1y, col);
                }
            }
        }

        // Active Foreground / Background swatch box + 2-row 28-color palette
        if !modern {
            let pal_bar = DwmRect::new(client.x, client.bottom() - 66, client.w, 44);
            surf.fill_rect(pal_bar, chrome_bg);
            surf.fill_rect(DwmRect::new(pal_bar.x, pal_bar.y, pal_bar.w, 1), Rgba8::new(128, 128, 128, 255));
            let box_r = DwmRect::new(client.x + 6, pal_bar.y + 6, 30, 32);
            surf.fill_rect(box_r, Rgba8::new(240, 240, 240, 255));
            draw_bevel_3d(surf, box_r, false);
            // Background color square (bottom-right)
            let bg_sq = DwmRect::new(box_r.x + 12, box_r.y + 13, 14, 14);
            surf.fill_rect(bg_sq, win.paint.bg_color);
            stroke_rect(surf, bg_sq, Rgba8::new(128, 128, 128, 255));
            // Foreground color square (top-left)
            let fg_sq = DwmRect::new(box_r.x + 5, box_r.y + 5, 14, 14);
            surf.fill_rect(fg_sq, win.paint.fg_color);
            stroke_rect(surf, fg_sq, Rgba8::new(255, 255, 255, 255));
        } else {
            // Color 1 / Color 2 swatches in Ribbon
            let fg_sq = DwmRect::new(client.x + 216, client.y + 30, 22, 22);
            surf.fill_rect(fg_sq, win.paint.fg_color);
            stroke_rect(surf, fg_sq, Rgba8::new(140, 150, 164, 255));
            let bg_sq = DwmRect::new(client.x + 242, client.y + 30, 18, 18);
            surf.fill_rect(bg_sq, win.paint.bg_color);
            stroke_rect(surf, bg_sq, Rgba8::new(140, 150, 164, 255));
        }

        for (idx, r) in swatch_rects.iter().enumerate() {
            let (cr, cg, cb) = PAINT_PALETTE_28[idx];
            surf.fill_rect(*r, Rgba8::new(cr, cg, cb, 255));
            if modern {
                stroke_rect(surf, *r, Rgba8::new(172, 178, 188, 255));
            } else {
                draw_bevel_3d(surf, *r, false);
            }
        }

        // Bottom Status Bar (20px)
        let sb = DwmRect::new(client.x, client.bottom() - 20, client.w, 20);
        surf.fill_rect(sb, chrome_bg);
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(128, 128, 128, 255));
        let left_pane = DwmRect::new(sb.x + 2, sb.y + 2, (sb.w - 110).max(80), 16);
        let right_pane = DwmRect::new(left_pane.right() + 4, sb.y + 2, (sb.right() - left_pane.right() - 6).max(40), 16);
        draw_bevel_3d(surf, left_pane, false);
        draw_bevel_3d(surf, right_pane, false);
        draw_text_ft(
            surf,
            left_pane.x + 4,
            left_pane.y + 2,
            font,
            10.5,
            "For Help, click Help Topics on the Help Menu.",
            Rgba8::new(0, 0, 0, 255),
            left_pane.right() - 4,
        );
        if let Some((cx, cy)) = win.paint.cursor_pos {
            let coord = format!("{cx}, {cy}");
            draw_text_ft(surf, right_pane.x + 6, right_pane.y + 2, font, 10.5, &coord, Rgba8::new(0, 0, 0, 255), right_pane.right() - 4);
        }
    }

    fn draw_calc_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let modern = matches!(
            self.edition,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        );
        let is_xp = self.edition == WindowsEdition::WinXp;
        let bg = if modern {
            Rgba8::new(217, 228, 241, 255)
        } else if is_xp {
            Rgba8::new(236, 233, 216, 255)
        } else if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
            Rgba8::new(212, 208, 200, 255)
        } else {
            Rgba8::new(192, 192, 192, 255)
        };
        let font = edition_ui_regular(self.edition);
        let px = edition_ui_px(self.edition);

        surf.fill_rect(client, bg);

        // Menubar: Edit  View  Help (20px)
        let mb = DwmRect::new(client.x, client.y, client.w, 20);
        surf.fill_rect(mb, if modern { Rgba8::new(242, 246, 252, 255) } else { bg });
        let mut mx = client.x + 8;
        for label in ["Edit", "View", "Help"] {
            draw_text_ft(surf, mx, client.y + 3, font, px, label, Rgba8::new(0, 0, 0, 255), client.right() - 4);
            let (tw, _, _) = measure_text_ft(font, px, label);
            mx += tw.round() as i32 + 14;
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 19, client.w, 1), Rgba8::new(168, 168, 168, 255));

        // Recessed white numeric display
        let disp = DwmRect::new(client.x + 11, client.y + 26, (client.w - 22).max(80), 25);
        surf.fill_rect(disp, Rgba8::new(255, 255, 255, 255));
        if modern {
            stroke_rect(surf, disp, Rgba8::new(142, 156, 173, 255));
        } else {
            draw_bevel_3d(surf, disp, false);
        }
        let disp_txt = win.calc.display.as_str();
        let (dw, _, _) = measure_text_ft(font, 12.5, disp_txt);
        let dx = (disp.right() - 6 - dw.round() as i32).max(disp.x + 4);
        draw_text_ft(surf, dx, disp.y + 6, font, 12.5, disp_txt, Rgba8::new(0, 0, 0, 255), disp.right() - 4);

        // Sunken memory indicator box (left of Backspace)
        let mem_box = DwmRect::new(client.x + 12, client.y + 60, 27, 25);
        surf.fill_rect(mem_box, bg);
        draw_bevel_3d(surf, mem_box, false);
        if win.calc.memory != 0.0 {
            draw_text_ft(surf, mem_box.x + 9, mem_box.y + 6, font, 11.5, "M", Rgba8::new(0, 0, 0, 255), mem_box.right() - 2);
        }

        // All interactive buttons
        for (label, r, is_red) in calc_button_rects(client) {
            let hover = r.contains(self.mouse_x, self.mouse_y);
            if modern {
                let fill = if hover { Rgba8::new(255, 240, 198, 255) } else { Rgba8::new(238, 244, 251, 255) };
                fill_rounded_rect_aa(surf, r, 2.0, 2.0, 2.0, 2.0, fill);
                stroke_rounded_rect_aa(surf, r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(135, 151, 170, 255));
            } else if is_xp {
                let fill = if hover { Rgba8::new(252, 250, 242, 255) } else { Rgba8::new(244, 242, 234, 255) };
                fill_rounded_rect_aa(surf, r, 2.5, 2.5, 2.5, 2.5, fill);
                stroke_rounded_rect_aa(surf, r, 2.5, 2.5, 2.5, 2.5, Rgba8::new(0, 60, 116, 255));
                if hover {
                    stroke_rounded_rect_aa(surf, DwmRect::new(r.x + 1, r.y + 1, r.w - 2, r.h - 2), 2.0, 2.0, 2.0, 2.0, Rgba8::new(236, 176, 62, 255));
                }
            } else {
                surf.fill_rect(r, bg);
                draw_bevel_3d(surf, r, true);
            }
            let fg = if is_red {
                Rgba8::new(220, 0, 0, 255)
            } else {
                Rgba8::new(0, 0, 220, 255)
            };
            let (tw, _, _) = measure_text_ft(font, 11.5, label);
            let tx = (r.x + ((r.w as f32 - tw) * 0.5).round() as i32).max(r.x + 2);
            draw_text_ft(surf, tx, r.y + (r.h - 12) / 2, font, 11.5, label, fg, r.right() - 1);
        }
    }

    fn draw_taskmgr_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let is_xp = self.edition == WindowsEdition::WinXp;
        let is_modern = matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11);
        let chrome_bg = if is_modern {
            Rgba8::new(244, 246, 249, 255)
        } else if is_xp {
            Rgba8::new(236, 233, 216, 255)
        } else if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
            Rgba8::new(212, 208, 200, 255)
        } else {
            Rgba8::new(192, 192, 192, 255)
        };
        let font = edition_ui_regular(self.edition);
        let bold = edition_ui_bold(self.edition);
        let px = edition_ui_px(self.edition);

        surf.fill_rect(client, chrome_bg);

        // 1. Menubar: File  Options  View  Help (20px)
        let mb = DwmRect::new(client.x, client.y, client.w, 20);
        surf.fill_rect(mb, chrome_bg);
        let mut mx = client.x + 8;
        for label in ["File", "Options", "View", "Help"] {
            draw_text_ft(surf, mx, client.y + 3, font, px, label, Rgba8::new(0, 0, 0, 255), client.right() - 4);
            let (tw, _, _) = measure_text_ft(font, px, label);
            mx += tw.round() as i32 + 14;
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 19, client.w, 1), Rgba8::new(168, 168, 168, 255));
        surf.fill_rect(DwmRect::new(client.x, client.y + 20, client.w, 1), Rgba8::new(255, 255, 255, 255));

        // 2. Tab Control Strip: Applications | Processes | Performance | Networking
        let page = DwmRect::new(client.x + 8, client.y + 46, (client.w - 16).max(80), (client.h - 74).max(80));
        let page_bg = if is_xp || is_modern { Rgba8::new(252, 252, 250, 255) } else { chrome_bg };
        surf.fill_rect(page, page_bg);
        if is_xp || is_modern {
            stroke_rect(surf, page, Rgba8::new(145, 155, 156, 255));
        } else {
            draw_bevel_3d(surf, page, true);
        }

        let tabs = taskmgr_tab_rects(client);
        for (idx, (label, r)) in tabs.iter().enumerate() {
            let active = win.taskmgr.active_tab == idx;
            let tr = if active {
                DwmRect::new(r.x, r.y - 2, r.w, r.h + 3)
            } else {
                *r
            };
            let tab_fill = if active { page_bg } else { chrome_bg };
            if is_xp {
                fill_rounded_rect_aa(surf, tr, 3.0, 3.0, 0.0, 0.0, tab_fill);
                stroke_rounded_rect_aa(surf, tr, 3.0, 3.0, 0.0, 0.0, Rgba8::new(145, 155, 156, 255));
                if active {
                    // Orange Luna active tab highlight at top
                    surf.fill_rect(DwmRect::new(tr.x + 1, tr.y, tr.w - 2, 2), Rgba8::new(230, 139, 44, 255));
                    // Erase bottom seam into tab page
                    surf.fill_rect(DwmRect::new(tr.x + 1, page.y, tr.w - 2, 2), page_bg);
                }
            } else {
                surf.fill_rect(tr, tab_fill);
                draw_bevel_3d(surf, tr, true);
                if active {
                    surf.fill_rect(DwmRect::new(tr.x + 1, page.y, tr.w - 2, 2), page_bg);
                }
            }
            draw_text_ft(surf, tr.x + 8, tr.y + 5, font, px, label, Rgba8::new(0, 0, 0, 255), tr.right() - 2);
        }

        let procs = self.session.processes();
        let cpu_pct: u8 = win.taskmgr.cpu_history.last().copied().unwrap_or(14);
        let user = self.active_username();

        match win.taskmgr.active_tab {
            0 => {
                // Applications tab: list open windows
                let list = DwmRect::new(page.x + 8, page.y + 8, page.w - 16, (page.h - 46).max(60));
                surf.fill_rect(list, Rgba8::new(255, 255, 255, 255));
                draw_bevel_3d(surf, list, false);
                let hdr = DwmRect::new(list.x + 2, list.y + 2, list.w - 4, 18);
                surf.fill_rect(hdr, chrome_bg);
                draw_bevel_3d(surf, DwmRect::new(hdr.x, hdr.y, hdr.w * 2 / 3, hdr.h), true);
                draw_bevel_3d(surf, DwmRect::new(hdr.x + hdr.w * 2 / 3, hdr.y, hdr.w - hdr.w * 2 / 3, hdr.h), true);
                draw_text_ft(surf, hdr.x + 6, hdr.y + 3, font, px, "Task", Rgba8::new(0, 0, 0, 255), hdr.x + hdr.w * 2 / 3 - 4);
                draw_text_ft(surf, hdr.x + hdr.w * 2 / 3 + 6, hdr.y + 3, font, px, "Status", Rgba8::new(0, 0, 0, 255), hdr.right() - 4);

                let mut ry = hdr.bottom() + 2;
                for (i, w) in self.windows.iter().enumerate() {
                    if ry + 18 > list.bottom() - 2 {
                        break;
                    }
                    if i == 0 {
                        surf.fill_rect(DwmRect::new(list.x + 2, ry, list.w - 4, 18), Rgba8::new(10, 36, 106, 255));
                    }
                    let fg = if i == 0 { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) };
                    if let Some(sp) = self.sprite_for_app(w.app) {
                        blit_sprite_scaled(surf, sp, list.x + 6, ry + 1, 16, 16);
                    }
                    draw_text_ft(surf, list.x + 26, ry + 3, font, px, &w.title, fg, hdr.x + hdr.w * 2 / 3 - 4);
                    draw_text_ft(surf, hdr.x + hdr.w * 2 / 3 + 6, ry + 3, font, px, "Running", fg, list.right() - 6);
                    ry += 18;
                }
                for (i, lbl) in ["End Task", "Switch To", "New Task..."].iter().enumerate() {
                    let bx = page.right() - 282 + (i as i32) * 92;
                    let br = DwmRect::new(bx, page.bottom() - 30, 86, 22);
                    surf.fill_rect(br, chrome_bg);
                    draw_bevel_3d(surf, br, true);
                    draw_text_ft(surf, br.x + 12, br.y + 5, font, px, lbl, Rgba8::new(0, 0, 0, 255), br.right() - 4);
                }
            }
            1 => {
                // Processes tab: exact captured XP columns (Image Name | User Name | CPU | Mem Usage)
                let list = DwmRect::new(page.x + 8, page.y + 8, page.w - 16, (page.h - 46).max(60));
                surf.fill_rect(list, Rgba8::new(255, 255, 255, 255));
                draw_bevel_3d(surf, list, false);

                let c0 = 136;
                let c1 = 104;
                let c2 = 44;
                let c3 = (list.w - 4 - c0 - c1 - c2).max(60);
                let hy = list.y + 2;
                let cols = [
                    (list.x + 2, c0, "Image Name"),
                    (list.x + 2 + c0, c1, "User Name"),
                    (list.x + 2 + c0 + c1, c2, "CPU"),
                    (list.x + 2 + c0 + c1 + c2, c3, "Mem Usage"),
                ];
                for (cx, cw, lbl) in cols {
                    let hr = DwmRect::new(cx, hy, cw, 18);
                    surf.fill_rect(hr, chrome_bg);
                    draw_bevel_3d(surf, hr, true);
                    draw_text_ft(surf, cx + 5, hy + 3, font, px, lbl, Rgba8::new(0, 0, 0, 255), cx + cw - 3);
                }

                let mut ry = hy + 20;
                for (idx, proc) in procs.iter().enumerate() {
                    if ry + 18 > list.bottom() - 2 {
                        break;
                    }
                    let sel = idx == win.taskmgr.selected_proc;
                    let row_r = DwmRect::new(list.x + 2, ry, list.w - 4, 18);
                    if sel {
                        surf.fill_rect(row_r, Rgba8::new(10, 36, 106, 255));
                    }
                    let fg = if sel { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) };
                    let owner = if proc.executable_name.eq_ignore_ascii_case("explorer.exe")
                        || proc.executable_name.eq_ignore_ascii_case("taskmgr.exe")
                        || proc.executable_name.eq_ignore_ascii_case("mspaint.exe")
                        || proc.executable_name.eq_ignore_ascii_case("calc.exe")
                        || proc.executable_name.eq_ignore_ascii_case("notepad.exe")
                        || proc.executable_name.eq_ignore_ascii_case("cmd.exe")
                    {
                        user
                    } else {
                        "SYSTEM"
                    };
                    let p_cpu = if proc.executable_name.eq_ignore_ascii_case("taskmgr.exe") {
                        "04"
                    } else if proc.executable_name.eq_ignore_ascii_case("explorer.exe") {
                        "02"
                    } else {
                        "00"
                    };
                    let mem_kb = match proc.executable_name.to_ascii_lowercase().as_str() {
                        "explorer.exe" => "17,036 K",
                        "svchost.exe" => "4,540 K",
                        "services.exe" => "4,844 K",
                        "taskmgr.exe" => "3,632 K",
                        "csrss.exe" => "2,712 K",
                        "winlogon.exe" => "2,360 K",
                        "lsass.exe" => "1,156 K",
                        "smss.exe" => "388 K",
                        "mspaint.exe" => "5,120 K",
                        "calc.exe" => "1,840 K",
                        _ => "2,480 K",
                    };
                    draw_text_ft(surf, cols[0].0 + 5, ry + 3, font, px, &proc.executable_name, fg, cols[0].0 + c0 - 3);
                    draw_text_ft(surf, cols[1].0 + 5, ry + 3, font, px, owner, fg, cols[1].0 + c1 - 3);
                    draw_text_ft(surf, cols[2].0 + 12, ry + 3, font, px, p_cpu, fg, cols[2].0 + c2 - 3);
                    draw_text_ft(surf, cols[3].0 + 8, ry + 3, font, px, mem_kb, fg, list.right() - 6);
                    ry += 18;
                }

                // Bottom checkbox & End Process button
                let chk_box = DwmRect::new(page.x + 10, page.bottom() - 26, 13, 13);
                surf.fill_rect(chk_box, Rgba8::new(255, 255, 255, 255));
                draw_bevel_3d(surf, chk_box, false);
                if win.taskmgr.show_all_users {
                    draw_surface_line(surf, chk_box.x + 3, chk_box.y + 6, chk_box.x + 5, chk_box.y + 9, Rgba8::new(0, 0, 0, 255));
                    draw_surface_line(surf, chk_box.x + 5, chk_box.y + 9, chk_box.x + 10, chk_box.y + 3, Rgba8::new(0, 0, 0, 255));
                }
                draw_text_ft(surf, chk_box.right() + 6, page.bottom() - 25, font, px, "Show processes from all users", Rgba8::new(0, 0, 0, 255), page.right() - 110);

                let end_btn = DwmRect::new(page.right() - 104, page.bottom() - 30, 96, 22);
                surf.fill_rect(end_btn, chrome_bg);
                draw_bevel_3d(surf, end_btn, true);
                draw_text_ft(surf, end_btn.x + 16, end_btn.y + 5, font, px, "End Process", Rgba8::new(0, 0, 0, 255), end_btn.right() - 4);
            }
            2 => {
                // Performance tab: real green-on-black #00FF00 / #004000 grid CPU & PF graphs!
                let meter_w = 88;
                let hist_w = (page.w - meter_w - 24).max(100);
                let row_h = ((page.h - 118) / 2).max(76);

                // Top-left: CPU Usage bar meter
                let g1 = DwmRect::new(page.x + 8, page.y + 8, meter_w, row_h);
                draw_taskmgr_groupbox(surf, g1, "CPU Usage", font, px, page_bg);
                draw_taskmgr_bar_meter(surf, DwmRect::new(g1.x + 10, g1.y + 18, g1.w - 20, g1.h - 26), cpu_pct, &format!("{cpu_pct}%"), font);

                // Top-right: CPU Usage History grid graph
                let g2 = DwmRect::new(g1.right() + 8, page.y + 8, hist_w, row_h);
                draw_taskmgr_groupbox(surf, g2, "CPU Usage History", font, px, page_bg);
                draw_taskmgr_graph(surf, DwmRect::new(g2.x + 8, g2.y + 18, g2.w - 16, g2.h - 26), &win.taskmgr.cpu_history);

                // Bottom-left: PF Usage bar meter
                let g3 = DwmRect::new(page.x + 8, g1.bottom() + 8, meter_w, row_h);
                draw_taskmgr_groupbox(surf, g3, "PF Usage", font, px, page_bg);
                draw_taskmgr_bar_meter(surf, DwmRect::new(g3.x + 10, g3.y + 18, g3.w - 20, g3.h - 26), 28, "168 MB", font);

                // Bottom-right: Page File Usage History grid graph
                let g4 = DwmRect::new(g3.right() + 8, g1.bottom() + 8, hist_w, row_h);
                draw_taskmgr_groupbox(surf, g4, "Page File Usage History", font, px, page_bg);
                draw_taskmgr_graph(surf, DwmRect::new(g4.x + 8, g4.y + 18, g4.w - 16, g4.h - 26), &win.taskmgr.pf_history);

                // Bottom 4-quadrant kernel statistics
                let stats_y = g3.bottom() + 8;
                let qw = (page.w - 24) / 2;
                let qh = ((page.bottom() - stats_y - 8) / 2).max(38);
                let proc_count = procs.len().to_string();
                let quadrants: [(DwmRect, &str, [(&str, &str); 3]); 4] = [
                    (
                        DwmRect::new(page.x + 8, stats_y, qw, qh),
                        "Totals",
                        [("Handles", "4,128"), ("Threads", "184"), ("Processes", proc_count.as_str())],
                    ),
                    (
                        DwmRect::new(page.x + 16 + qw, stats_y, qw, qh),
                        "Physical Memory (K)",
                        [("Total", "523,760"), ("Available", "342,104"), ("System Cache", "118,432")],
                    ),
                    (
                        DwmRect::new(page.x + 8, stats_y + qh + 4, qw, qh),
                        "Commit Charge (K)",
                        [("Total", "172,032"), ("Limit", "1,276,928"), ("Peak", "194,560")],
                    ),
                    (
                        DwmRect::new(page.x + 16 + qw, stats_y + qh + 4, qw, qh),
                        "Kernel Memory (K)",
                        [("Total", "28,672"), ("Paged", "21,504"), ("Nonpaged", "7,168")],
                    ),
                ];
                for (qr, title, rows) in quadrants {
                    if qr.bottom() > page.bottom() - 2 {
                        continue;
                    }
                    draw_taskmgr_groupbox(surf, qr, title, font, 10.0, page_bg);
                    for (ri, (k, v)) in rows.iter().enumerate() {
                        let ry = qr.y + 12 + (ri as i32) * 11;
                        if ry + 10 > qr.bottom() {
                            break;
                        }
                        draw_text_ft(surf, qr.x + 6, ry, font, 10.0, k, Rgba8::new(0, 0, 0, 255), qr.x + qr.w / 2 + 12);
                        draw_text_ft(surf, qr.right() - 62, ry, font, 10.0, v, Rgba8::new(0, 0, 0, 255), qr.right() - 4);
                    }
                }
            }
            _ => {
                // Networking tab: green-on-black Local Area Connection utilization graph
                let g = DwmRect::new(page.x + 8, page.y + 8, page.w - 16, (page.h - 110).max(80));
                draw_taskmgr_groupbox(surf, g, "Local Area Connection", font, px, page_bg);
                draw_taskmgr_graph(surf, DwmRect::new(g.x + 8, g.y + 18, g.w - 16, g.h - 26), &win.taskmgr.net_history);

                let tbl = DwmRect::new(page.x + 8, g.bottom() + 8, page.w - 16, (page.bottom() - g.bottom() - 16).max(48));
                surf.fill_rect(tbl, Rgba8::new(255, 255, 255, 255));
                draw_bevel_3d(surf, tbl, false);
                draw_text_ft(surf, tbl.x + 8, tbl.y + 6, bold, 10.5, "Adapter Name", Rgba8::new(0, 0, 0, 255), tbl.x + 160);
                draw_text_ft(surf, tbl.x + 168, tbl.y + 6, bold, 10.5, "Link Speed", Rgba8::new(0, 0, 0, 255), tbl.x + 260);
                draw_text_ft(surf, tbl.x + 268, tbl.y + 6, bold, 10.5, "State", Rgba8::new(0, 0, 0, 255), tbl.right() - 8);
                draw_text_ft(surf, tbl.x + 8, tbl.y + 24, font, 10.5, "Local Area Connection", Rgba8::new(0, 0, 0, 255), tbl.x + 160);
                draw_text_ft(surf, tbl.x + 168, tbl.y + 24, font, 10.5, "100 Mbps", Rgba8::new(0, 0, 0, 255), tbl.x + 260);
                draw_text_ft(surf, tbl.x + 268, tbl.y + 24, font, 10.5, "Operational", Rgba8::new(0, 0, 0, 255), tbl.right() - 8);
            }
        }

        // 3. Bottom 3-pane sunken status bar: Processes | CPU Usage | Commit Charge
        let sb = DwmRect::new(client.x, client.bottom() - 22, client.w, 22);
        surf.fill_rect(sb, chrome_bg);
        let p1 = DwmRect::new(sb.x + 2, sb.y + 2, 108, 18);
        let p2 = DwmRect::new(p1.right() + 4, sb.y + 2, 124, 18);
        let p3 = DwmRect::new(p2.right() + 4, sb.y + 2, (sb.right() - p2.right() - 6).max(60), 18);
        for p in [p1, p2, p3] {
            draw_bevel_3d(surf, p, false);
        }
        draw_text_ft(surf, p1.x + 5, p1.y + 3, font, 10.5, &format!("Processes: {}", procs.len()), Rgba8::new(0, 0, 0, 255), p1.right() - 2);
        draw_text_ft(surf, p2.x + 5, p2.y + 3, font, 10.5, &format!("CPU Usage: {cpu_pct}%"), Rgba8::new(0, 0, 0, 255), p2.right() - 2);
        draw_text_ft(surf, p3.x + 5, p3.y + 3, font, 10.5, "Commit Charge: 168M / 1247M", Rgba8::new(0, 0, 0, 255), p3.right() - 2);
    }

    /// Replays captured `taskbar_normal`, `start_normal`, `tray_normal`, and localized
    /// `start_hover`/`start_tooltip` draw calls from `CapturedUiAtlas` onto `surf` when
    /// the capture resolution matches the live framebuffer.
    fn replay_captured_taskbar_draw_calls(&self, surf: &mut Surface, include_start_and_tray: bool) -> bool {
        let Some(ref atlas) = self.captured_atlas else {
            return false;
        };
        if atlas.manifest.width != self.width || atlas.manifest.height != self.height {
            return false;
        }
        let tb = atlas.manifest.taskbar_rect;
        if tb[2] == 0 || tb[3] == 0 || !atlas.sprites.contains_key("taskbar_normal") {
            return false;
        }

        let mut drew_bar = false;
        for dc in &atlas.manifest.draw_calls {
            match dc {
                CapturedDrawCall::BlitSprite { sprite_id, dst_x, dst_y, alpha, .. } => {
                    let allow = match sprite_id.as_str() {
                        "taskbar_normal" => true,
                        "start_normal" | "tray_normal" => include_start_and_tray,
                        _ => false,
                    };
                    if allow {
                        if let Some(sp) = atlas.sprites.get(sprite_id) {
                            blit_loaded_sprite_to_surface(surf, sp, *dst_x as i32, *dst_y as i32, *alpha);
                            if sprite_id == "taskbar_normal" {
                                drew_bar = true;
                            }
                        }
                    }
                }
                CapturedDrawCall::FillRect { rect, rgba } => {
                    if rect[1] >= tb[1] {
                        fill_rect_alpha(
                            surf,
                            DwmRect::new(rect[0] as i32, rect[1] as i32, rect[2] as i32, rect[3] as i32),
                            Rgba8::new(rgba[0], rgba[1], rgba[2], rgba[3]),
                        );
                    }
                }
                _ => {}
            }
        }

        if drew_bar && include_start_and_tray && !self.is_start_menu_open() {
            let start = self.start_button_rect();
            if start.contains(self.mouse_x, self.mouse_y) {
                for state_name in ["start_hover", "start_tooltip"] {
                    if let Some(st) = atlas.manifest.states.get(state_name) {
                        if st.changed_pixels >= 20 && st.patch_rect[2] <= 220 && st.patch_rect[3] <= 120 {
                            if let Some(sp) = atlas.sprites.get(&st.sprite_file) {
                                blit_loaded_sprite_to_surface(
                                    surf,
                                    sp,
                                    st.patch_rect[0] as i32,
                                    st.patch_rect[1] as i32,
                                    255,
                                );
                            }
                        }
                    }
                }
            }
        }
        drew_bar
    }

    /// Replays a captured `start_open` Start menu state patch when it contains a genuine full
    /// Start menu (filtering out cursor-only or orb-only diffs).
    fn replay_captured_start_menu(&self, surf: &mut Surface) -> bool {
        let Some(ref atlas) = self.captured_atlas else {
            return false;
        };
        if atlas.manifest.width != self.width || atlas.manifest.height != self.height {
            return false;
        }
        let Some(st) = atlas.manifest.states.get("start_open") else {
            return false;
        };
        if st.changed_pixels < 20_000 || st.patch_rect[2] < 200 || st.patch_rect[3] < 250 {
            return false;
        }
        let Some(sp) = atlas.sprites.get(&st.sprite_file) else {
            return false;
        };
        blit_loaded_sprite_to_surface(surf, sp, st.patch_rect[0] as i32, st.patch_rect[1] as i32, 255);
        true
    }

    /// Replays a captured `desktop_context_menu` state patch when it contains a clean
    /// localized context menu capture.
    fn replay_captured_context_menu(&self, surf: &mut Surface) -> bool {
        let Some(ref atlas) = self.captured_atlas else {
            return false;
        };
        if atlas.manifest.width != self.width || atlas.manifest.height != self.height {
            return false;
        }
        let Some(st) = atlas.manifest.states.get("desktop_context_menu") else {
            return false;
        };
        if st.changed_pixels < 2_000
            || st.patch_rect[2] < 100
            || st.patch_rect[2] > 320
            || st.patch_rect[3] < 100
            || st.patch_rect[3] > 420
        {
            return false;
        }
        let Some(sp) = atlas.sprites.get(&st.sprite_file) else {
            return false;
        };
        blit_loaded_sprite_to_surface(surf, sp, st.patch_rect[0] as i32, st.patch_rect[1] as i32, 255);
        true
    }

    fn win7_taskbar_entries(&self) -> Vec<(NativeAppKind, Option<PinnedIconKind>)> {
        let mut entries: Vec<(NativeAppKind, Option<PinnedIconKind>)> = self
            .pinned_items
            .iter()
            .map(|it| (it.app, Some(it.icon_kind)))
            .collect();
        for w in &self.windows {
            if !entries.iter().any(|(app, _)| *app == w.app) {
                entries.push((w.app, None));
            }
        }
        entries
    }

    fn win7_taskbar_click_targets(&self) -> Vec<(NativeAppKind, DwmRect)> {
        let th = self.taskbar_height();
        if th <= 0 {
            return Vec::new();
        }
        let ty = self.height as i32 - th;
        let bar = DwmRect::new(0, ty, self.width as i32, th);
        let entries = self.win7_taskbar_entries();
        let tm = compute_win7_taskbar_metrics(bar, entries.len());
        entries
            .into_iter()
            .map(|(app, _)| app)
            .zip(tm.button_rects)
            .collect()
    }

    fn draw_taskbar(&mut self, surf: &mut Surface) {
        let th = self.taskbar_height();
        if th <= 0 {
            return;
        }
        let ty = self.height as i32 - th;
        let bar = DwmRect::new(0, ty, self.width as i32, th);
        let start = self.start_button_rect();
        let start_open = self.is_start_menu_open();
        let start_hover = start.contains(self.mouse_x, self.mouse_y);
        let (clock_time, clock_date) = live_clock_strings();

        let tb_metrics = TaskbarMetrics::for_edition(self.edition);
        match self.edition {
            WindowsEdition::Win11 => {
                // Replay real captured Win11 taskbar backdrop & hairline if available at this resolution,
                // else fall back to exact Win11 Light Mica geometry.
                if !self.replay_captured_taskbar_draw_calls(surf, false) {
                    fill_rect_alpha(surf, bar, Rgba8::new(243, 243, 243, 224));
                    fill_rect_alpha(surf, DwmRect::new(0, ty, self.width as i32, 1), Rgba8::new(0, 0, 0, 20));
                }

                // Centered Start button
                if start_open || start_hover {
                    fill_rounded_rect_aa(surf, start, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 175));
                    stroke_rounded_rect_aa(surf, start, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 16));
                }
                draw_win11_logo_aa(surf, start.x + 10, start.y + 10, 20);

                // Light rounded Search pill
                let pill = DwmRect::new(start.x + start.w + 6, ty + 9, 136, 30);
                fill_rounded_rect_aa(surf, pill, 15.0, 15.0, 15.0, 15.0, Rgba8::new(255, 255, 255, 232));
                stroke_rounded_rect_aa(surf, pill, 15.0, 15.0, 15.0, 15.0, Rgba8::new(0, 0, 0, 26));
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE721,
                    UiGlyph::SearchMagnifier,
                    DwmRect::new(pill.x + 10, pill.y + 6, 18, 18),
                    13.0,
                    1.5,
                    Rgba8::new(72, 72, 72, 255),
                );
                draw_text_ft(surf, pill.x + 34, pill.y + 8, FontStyle::UiRegular, 12.0, "Search", Rgba8::new(92, 92, 92, 255), pill.right() - 8);

                // Task View button
                let tv = DwmRect::new(pill.right() + 6, ty + 4, 40, 40);
                if tv.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, tv, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 160));
                }
                if let Some(sp) = self.assets.icon_task_view.as_ref() {
                    blit_sprite_tinted(surf, sp, tv.x + 11, tv.y + 11, 18, 18, Rgba8::new(36, 36, 36, 255));
                }

                // Centered pinned icons + active pill indicators (Light Mica)
                self.draw_modern_pinned_icons(surf, true);

                // Right-side Win11 Light Mica system tray with live dynamic clock,
                // every tray element centered on the vertical centerline of the 48px taskbar.
                let right = self.width as i32;
                let tray_cy = ty + th / 2;
                let chev_hit = self.taskbar_chevron_rect();
                let chev_active = self.tray_overflow_open || chev_hit.contains(self.mouse_x, self.mouse_y);
                draw_tray_chevron(
                    &mut surf.pixels,
                    surf.width,
                    surf.height,
                    right - 176,
                    tray_cy,
                    !self.tray_overflow_open,
                    0xFF242424,
                    chev_active,
                );
                let qs_h = 32;
                let qs_y = ty + (th - qs_h) / 2;
                let qs_pill = DwmRect::new(right - 160, qs_y, 66, qs_h);
                if qs_pill.contains(self.mouse_x, self.mouse_y) || self.volume_flyout_open || self.network_flyout_open {
                    fill_rounded_rect_aa(surf, qs_pill, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 160));
                }
                let icon_y = ty + (th - 16) / 2;
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE701,
                    UiGlyph::Wifi,
                    DwmRect::new(qs_pill.x + 8, icon_y, 16, 16),
                    14.0,
                    1.4,
                    Rgba8::new(28, 28, 28, 255),
                );
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE767,
                    UiGlyph::Speaker,
                    DwmRect::new(qs_pill.x + 36, icon_y, 16, 16),
                    14.0,
                    1.4,
                    Rgba8::new(28, 28, 28, 255),
                );
                let clock_block_h = 28;
                let clock_top = ty + (th - clock_block_h) / 2;
                draw_text_ft(surf, right - 82, clock_top, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(26, 26, 26, 255), right - 8);
                draw_text_ft(surf, right - 82, clock_top + 15, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(64, 64, 64, 255), right - 8);
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                // Replay real captured Win10 taskbar, Start logo, and tray when resolution matches.
                let used_captured = self.edition == WindowsEdition::Win10
                    && self.replay_captured_taskbar_draw_calls(surf, true);
                if !used_captured {
                    // 40px Dark Acrylic taskbar with alpha-blended 1px rgba(255,255,255,0.06) top edge
                    fill_rect_alpha(surf, bar, Rgba8::new(16, 16, 16, 236));
                    fill_rect_alpha(surf, DwmRect::new(0, ty, self.width as i32, 1), tb_metrics.top_border.outer);
                    let logo_col = if start_hover || start_open {
                        Rgba8::new(76, 194, 255, 255)
                    } else {
                        Rgba8::new(245, 247, 250, 255)
                    };
                    draw_win10_flag_aa(surf, start.x + 15, start.y + 11, 18, logo_col);
                }
                if start_open || start_hover {
                    fill_rect_alpha(surf, start, Rgba8::new(255, 255, 255, 26));
                }

                if self.edition == WindowsEdition::Win10 {
                    // Authentic white "Type here to search" box
                    let sb = DwmRect::new(48, ty + 1, 232, th - 2);
                    surf.fill_rect(sb, Rgba8::new(255, 255, 255, 255));
                    stroke_rect(surf, sb, Rgba8::new(212, 212, 212, 255));
                    draw_icon_glyph_ft_or_sdf(
                        surf,
                        FontStyle::SegoeMdl2,
                        0xE721,
                        UiGlyph::SearchMagnifier,
                        DwmRect::new(sb.x + 11, sb.y + 10, 18, 18),
                        14.0,
                        1.5,
                        Rgba8::new(56, 56, 56, 255),
                    );
                    draw_text_ft(surf, sb.x + 36, sb.y + 11, FontStyle::UiRegular, 13.0, "Type here to search", Rgba8::new(92, 92, 92, 255), sb.right() - 8);

                    // Task View button
                    let tv = DwmRect::new(280, ty, 44, th);
                    if tv.contains(self.mouse_x, self.mouse_y) {
                        fill_rect_alpha(surf, tv, Rgba8::new(255, 255, 255, 24));
                    }
                    if let Some(sp) = self.assets.icon_task_view.as_ref() {
                        blit_sprite_tinted(surf, sp, tv.x + 13, tv.y + 11, 18, 18, Rgba8::new(238, 240, 244, 255));
                    }
                }

                // Pinned taskbar icons + running indicators
                self.draw_modern_pinned_icons(surf, false);

                // Right-side Win10 system tray with live dynamic clock overlay
                let right = self.width as i32;
                if used_captured {
                    // Sample captured taskbar background and clear the entire static tray area
                    // (up to the 6px Show Desktop sliver) so the live dynamic clock and Action
                    // Center glyph render cleanly with zero baked-in timestamp bleed.
                    let bg_px = surf.get_pixel((right - 140).max(0), ty + th / 2);
                    surf.fill_rect(DwmRect::new(right - 132, ty + 2, 124, th - 4), bg_px);
                }
                let tray_cy = ty + th / 2;
                let icon_y = ty + (th - 16) / 2;
                let chev_hit = self.taskbar_chevron_rect();
                let chev_active = self.tray_overflow_open || chev_hit.contains(self.mouse_x, self.mouse_y);
                draw_tray_chevron(
                    &mut surf.pixels,
                    surf.width,
                    surf.height,
                    right - 203,
                    tray_cy,
                    !self.tray_overflow_open,
                    0xFFE8ECF2,
                    chev_active,
                );
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 184, icon_y, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Wifi, DwmRect::new(right - 184, icon_y, 16, 16), 14, 1.4, Rgba8::new(240, 244, 250, 255));
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 156, icon_y, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Speaker, DwmRect::new(right - 156, icon_y, 16, 16), 14, 1.4, Rgba8::new(240, 244, 250, 255));
                }
                let is_win10 = self.edition == WindowsEdition::Win10;
                let clock_top = ty + (th - 28) / 2;
                if is_win10 {
                    draw_text_ft(surf, right - 124, clock_top, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(244, 246, 250, 255), right - 44);
                    draw_text_ft(surf, right - 128, clock_top + 14, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(224, 228, 236, 255), right - 44);
                    // Action Center notification icon (Segoe MDL2 / SDF glyph) centered vertically
                    let ac_y = ty + (th - 18) / 2;
                    draw_icon_glyph_ft_or_sdf(
                        surf,
                        FontStyle::SegoeMdl2,
                        0xE7E7,
                        UiGlyph::ActionCenter,
                        DwmRect::new(right - 36, ac_y, 18, 18),
                        14.0,
                        1.3,
                        Rgba8::new(236, 240, 246, 255),
                    );
                } else {
                    // Win 8 / 8.1 tray clock sits flush next to Show Desktop sliver (no Win 10 Action Center)
                    draw_text_ft(surf, right - 88, clock_top, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(244, 246, 250, 255), right - 10);
                    draw_text_ft(surf, right - 92, clock_top + 14, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(224, 228, 236, 255), right - 10);
                }
                if !used_captured {
                    // Show Desktop sliver
                    fill_rect_alpha(surf, DwmRect::new(right - 6, ty, 1, th), Rgba8::new(255, 255, 255, 64));
                }
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let mouse_down = (self.prev_buttons & 1) != 0;
                let entries = self.win7_taskbar_entries();
                let preview_tm = compute_win7_taskbar_metrics(bar, entries.len());

                let mut tb_buttons = Vec::with_capacity(entries.len());
                for (idx, &(app, pinned_kind)) in entries.iter().enumerate() {
                    let rect = preview_tm
                        .button_rects
                        .get(idx)
                        .copied()
                        .unwrap_or_else(|| DwmRect::new(0, 0, 0, 0));
                    let sprite = match pinned_kind {
                        Some(k) => self.sprite_for_pinned(k),
                        None => self.sprite_for_app(app),
                    };
                    let fallback = match pinned_kind {
                        Some(PinnedIconKind::Browser) => Rgba8::new(48, 168, 240, 255),
                        Some(PinnedIconKind::Explorer) => Rgba8::new(244, 194, 52, 255),
                        Some(PinnedIconKind::Notepad) => Rgba8::new(102, 178, 232, 255),
                        _ => Rgba8::new(92, 168, 242, 255),
                    };
                    let dominant = sprite_dominant_color(sprite, fallback);
                    // For pinned Browser (IE) vs Explorer sharing NativeAppKind::Explorer,
                    // only highlight Explorer tile as active/grouped when Explorer windows are open.
                    let is_ie_placeholder = pinned_kind == Some(PinnedIconKind::Browser);
                    let count = if is_ie_placeholder {
                        0usize
                    } else {
                        self.windows.iter().filter(|w| w.app == app).count()
                    };
                    let active = !is_ie_placeholder
                        && self.focused_win.is_some_and(|fid| {
                            self.windows.iter().any(|w| w.id == fid && w.app == app && !w.minimized)
                        });
                    let hover = rect.contains(self.mouse_x, self.mouse_y);
                    let state = if hover {
                        if mouse_down { ButtonState::Pressed } else { ButtonState::Hover }
                    } else {
                        ButtonState::Normal
                    };
                    let hover_x_rel = if rect.w > 0 && hover {
                        ((self.mouse_x - rect.x) as f32 / rect.w as f32).clamp(0.0, 1.0)
                    } else {
                        0.5
                    };
                    let mut btn = Win7TaskbarButton::new(dominant, active);
                    btn.state = state;
                    btn.grouped_count = (count as u8).max(1);
                    btn.hover_x_rel = hover_x_rel;
                    tb_buttons.push(btn);
                }

                let start_orb_state = if start_open || (start_hover && mouse_down) {
                    ButtonState::Pressed
                } else if start_hover {
                    ButtonState::Hover
                } else {
                    ButtonState::Normal
                };
                let sd_hover = preview_tm.show_desktop.contains(self.mouse_x, self.mouse_y);
                let show_desktop_state = if sd_hover {
                    if mouse_down { ButtonState::Pressed } else { ButtonState::Hover }
                } else {
                    ButtonState::Normal
                };

                let mut spec = Win7TaskbarSpec::bottom_bar(self.width as i32, self.height as i32, &tb_buttons);
                spec.colorization = CGlassColorizationParameters::win7_sky_default();
                spec.start_orb_state = start_orb_state;
                spec.show_desktop_state = show_desktop_state;
                let orb_idx = match start_orb_state {
                    ButtonState::Pressed => 2,
                    ButtonState::Hover => 1,
                    _ => 0,
                };
                if let Some(orb_sp) = self.win7_sprites.as_ref().and_then(|s| s.start_orb[orb_idx].as_ref()) {
                    spec.start_orb_rgba = Some((orb_sp.pixels.as_slice(), orb_sp.width, orb_sp.height));
                }
                let sprite_atlas = match (&self.win7_cap_buttons, &self.win7_sprites) {
                    (Some(caps), Some(raw)) => Some(caps.as_atlas(raw)),
                    _ => None,
                };

                let live_bg = surf.clone();
                let mut blur_scratch = std::mem::take(&mut self.win7_blur_scratch);
                let tm = render_win7_taskbar_with_sprites(
                    &live_bg,
                    surf,
                    &spec,
                    None,
                    &mut blur_scratch,
                    sprite_atlas.as_ref(),
                );
                self.win7_blur_scratch = blur_scratch;

                // Overlay real `aero.msstyles` IMAGE 1107 Show Desktop sliver & IMAGE 1014 TaskBand item tiles when present.
                if let Some(raw) = self.win7_sprites.as_ref() {
                    let sd_idx = match show_desktop_state {
                        ButtonState::Pressed => 2,
                        ButtonState::Hover => 1,
                        _ => 0,
                    };
                    if let Some(sd_sp) = raw.show_desktop[sd_idx].as_ref() {
                        blit_sprite_scaled(
                            surf,
                            sd_sp,
                            tm.show_desktop.x,
                            tm.show_desktop.y,
                            tm.show_desktop.w as u32,
                            tm.show_desktop.h as u32,
                        );
                    }
                    if !raw.taskbar_item.is_empty() {
                        for (rect, btn) in tm.button_rects.iter().zip(tb_buttons.iter()) {
                            let item_idx = if btn.active {
                                if btn.state == ButtonState::Hover { 5 } else { 4 }
                            } else if btn.state == ButtonState::Pressed {
                                3
                            } else if btn.state == ButtonState::Hover {
                                2
                            } else {
                                continue;
                            };
                            if let Some(tile_sp) = raw.taskbar_item.get(item_idx) {
                                blit_sprite_scaled(surf, tile_sp, rect.x, rect.y, rect.w as u32, rect.h as u32);
                            }
                        }
                    }
                }

                // Blit real app icons centered inside each 60x38 Color Hot-Track glass tile.
                for (rect, &(app, pinned_kind)) in tm.button_rects.iter().zip(entries.iter()) {
                    let sprite = match pinned_kind {
                        Some(k) => self.sprite_for_pinned(k),
                        None => self.sprite_for_app(app),
                    };
                    if let Some(sp) = sprite {
                        blit_sprite_scaled(surf, sp, rect.x + (rect.w - 30) / 2, rect.y + (rect.h - 30) / 2, 30, 30);
                    }
                }

                // Win7 system tray icons + live dynamic clock centered on the 40px taskbar vertical centerline.
                let right = self.width as i32;
                let tray_cy = ty + th / 2;
                let icon_y = ty + (th - 16) / 2;
                let chev_hit = self.taskbar_chevron_rect();
                let chev_active = self.tray_overflow_open || chev_hit.contains(self.mouse_x, self.mouse_y);
                draw_tray_chevron(
                    &mut surf.pixels,
                    surf.width,
                    surf.height,
                    right - 162,
                    tray_cy,
                    !self.tray_overflow_open,
                    0xFFF2F8FF,
                    chev_active,
                );
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 146, icon_y, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Wifi, DwmRect::new(right - 146, icon_y, 16, 16), 14, 1.4, Rgba8::new(242, 248, 255, 255));
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 122, icon_y, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Speaker, DwmRect::new(right - 122, icon_y, 16, 16), 14, 1.4, Rgba8::new(242, 248, 255, 255));
                }
                let clock_top = ty + (th - 28) / 2;
                draw_text_shadow_ft(surf, right - 92, clock_top, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 165), right - WIN7_SHOW_DESKTOP_W - 4);
                draw_text_shadow_ft(surf, right - 96, clock_top + 14, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(240, 246, 255, 255), Rgba8::new(0, 0, 0, 165), right - WIN7_SHOW_DESKTOP_W - 4);
            }
            WindowsEdition::WinXp => {
                if self.replay_captured_taskbar_draw_calls(surf, true) {
                    // Overlay live dynamic clock on top of the captured WinXP tray.
                    let right = self.width as i32;
                    let xp_font = edition_ui_regular(self.edition);
                    let bg_px = surf.get_pixel((right - 72).max(0), ty + th / 2);
                    surf.fill_rect(DwmRect::new(right - 68, ty + 5, 62, th - 10), bg_px);
                    let fg = if (bg_px.r as u32 + bg_px.g as u32 + bg_px.b as u32) > 384 {
                        Rgba8::new(0, 0, 0, 255)
                    } else {
                        Rgba8::new(255, 255, 255, 255)
                    };
                    draw_text_ft(surf, right - 62, ty + tb_metrics.clock_time_y, xp_font, tb_metrics.clock_time_font_px, &clock_time, fg, right - 6);
                    return;
                }
                // 30px Glossy Luna Royal-Blue Taskbar: prefer real NT 5.1 taskbarbackground.bmp
                let luna_real = real_xp_luna_sprites();
                if let Some(sp) = luna_real.and_then(|lr| lr.taskbar_bg.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (0, 0, 15, 11), bar);
                } else if let Some(sp) = self.assets.luna_taskbar_bg.as_ref() {
                    blit_sprite_scaled(surf, sp, bar.x, bar.y, bar.w as u32, bar.h as u32);
                } else {
                    let bar_stops = [
                        (0.00, Rgba8::new(49, 104, 213, 255)),  // #3168D5
                        (0.10, Rgba8::new(73, 147, 230, 255)),  // #4993E6
                        (0.22, Rgba8::new(36, 94, 220, 255)),   // #245EDC
                        (0.84, Rgba8::new(30, 82, 183, 255)),   // #1E52B7
                        (1.00, Rgba8::new(25, 65, 165, 255)),   // #1941A5
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, bar, 0.0, 0.0, 0.0, 0.0, &bar_stops);
                    surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), Rgba8::new(49, 104, 213, 255));
                    surf.fill_rect(DwmRect::new(0, ty + 1, self.width as i32, 2), Rgba8::new(73, 147, 230, 255));
                }

                // Real NT 5.1 Start Button (startbutton.bmp 3-frame vertical strip + startbuttonflag.bmp 24x18)
                let start_pressed = start_open || (start_hover && (self.prev_buttons & 1) != 0);
                if let Some(sp) = luna_real.and_then(|lr| lr.start_button.as_ref()) {
                    let frame = if start_pressed { 2 } else if start_hover { 1 } else { 0 };
                    blit_sprite_strip_9slice(surf, sp, frame, 3, (6, 52, 13, 14), start);
                    let ofs = if start_pressed { 1 } else { 0 };
                    if let Some(flag_sp) = luna_real.and_then(|lr| lr.start_button_flag.as_ref()) {
                        let fw = flag_sp.width;
                        let fh = flag_sp.height;
                        let fy = start.y + (start.h - fh as i32) / 2 + ofs;
                        blit_sprite_scaled(surf, flag_sp, start.x + 8 + ofs, fy, fw, fh);
                    } else {
                        let flag_r = DwmRect::new(start.x + 9 + ofs, start.y + 6 + ofs, 18, 18);
                        draw_xp_waving_flag_rect_aa(surf, flag_r);
                    }
                    let sb_metrics = StartButtonMetrics::for_scheme(LunaColorScheme::Blue);
                    // blue.ini Start::Button TextShadowColor = 69 76 16, TextColor = 255 255 255
                    draw_text_shadow_ft(
                        surf,
                        start.x + 34 + ofs,
                        start.y + 6 + ofs,
                        edition_ui_bold_italic(self.edition),
                        15.5,
                        sb_metrics.label,
                        Rgba8::new(255, 255, 255, 255),
                        Rgba8::new(69, 76, 16, 225),
                        start.right() - 8,
                    );
                } else if let Some(sp) = self.assets.luna_start_btn.as_ref() {
                    let frame = if start_pressed { 2 } else if start_hover { 1 } else { 0 };
                    blit_sprite_strip_frame(surf, sp, frame, 5, start);
                } else {
                    let start_stops = if start_pressed {
                        [
                            (0.00, Rgba8::new(28, 107, 28, 255)),
                            (0.14, Rgba8::new(36, 122, 36, 255)),
                            (0.45, Rgba8::new(32, 114, 32, 255)),
                            (0.85, Rgba8::new(26, 98, 26, 255)),
                            (1.00, Rgba8::new(22, 84, 22, 255)),
                        ]
                    } else if start_hover {
                        [
                            (0.00, Rgba8::new(88, 198, 88, 255)),
                            (0.12, Rgba8::new(116, 220, 116, 255)),
                            (0.28, Rgba8::new(77, 184, 77, 255)),
                            (0.80, Rgba8::new(54, 158, 54, 255)),
                            (1.00, Rgba8::new(40, 133, 40, 255)),
                        ]
                    } else {
                        [
                            (0.00, Rgba8::new(61, 157, 61, 255)),
                            (0.12, Rgba8::new(91, 185, 91, 255)),
                            (0.30, Rgba8::new(56, 149, 56, 255)),
                            (0.78, Rgba8::new(41, 130, 41, 255)),
                            (1.00, Rgba8::new(31, 117, 31, 255)),
                        ]
                    };
                    fill_rounded_multistop_vgrad_aa(surf, start, 0.0, 10.0, 10.0, 0.0, &start_stops);
                    if !start_pressed {
                        let sheen = DwmRect::new(start.x, start.y + 1, start.w - 4, 4);
                        fill_rounded_rect_aa(surf, sheen, 0.0, 6.0, 0.0, 0.0, Rgba8::new(186, 242, 186, 72));
                    } else {
                        surf.fill_rect(DwmRect::new(start.x, start.y + 1, start.w - 8, 2), Rgba8::new(14, 58, 14, 150));
                    }
                    stroke_rounded_rect_aa(surf, start, 0.0, 10.0, 10.0, 0.0, Rgba8::new(22, 86, 22, 230));
                    let ofs = if start_pressed { 1 } else { 0 };
                    let sb_metrics = StartButtonMetrics::for_scheme(LunaColorScheme::Blue);
                    let (fx, fy, fw, fh) = sb_metrics.flag_rect();
                    let (tx, ty_ofs) = sb_metrics.text_pos();
                    let flag_r = DwmRect::new(
                        start.x + fx as i32 + ofs,
                        start.y + fy as i32 + ofs,
                        fw as i32 + 2,
                        fh as i32 + 2,
                    );
                    draw_xp_waving_flag_rect_aa(surf, flag_r);
                    draw_text_shadow_ft(
                        surf,
                        start.x + tx as i32 + 2 + ofs,
                        start.y + ty_ofs as i32 + ofs,
                        edition_ui_bold_italic(self.edition),
                        15.5,
                        sb_metrics.label,
                        Rgba8::new(255, 255, 255, 255),
                        Rgba8::new(18, 74, 18, 220),
                        start.right() - 6,
                    );
                }

                // Quick Launch icons (16x16: Explorer, real IE6, Cmd)
                for (item, rect) in self.pinned_taskbar_rects() {
                    if rect.contains(self.mouse_x, self.mouse_y) {
                        fill_rounded_rect_aa(surf, rect, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 42));
                    }
                    if let Some(sp) = self.sprite_for_pinned(item.icon_kind) {
                        blit_sprite_scaled(surf, sp, rect.x + 4, rect.y + 4, 16, 16);
                    }
                }
                // Subtle Quick Launch separator
                surf.fill_rect(DwmRect::new(start.right() + 90, ty + 5, 1, th - 10), Rgba8::new(16, 56, 148, 220));
                surf.fill_rect(DwmRect::new(start.right() + 91, ty + 5, 1, th - 10), Rgba8::new(82, 148, 248, 180));

                // Open window Luna buttons (prefer real taskbandbutton.bmp 6-frame strip)
                let xp_font = edition_ui_regular(self.edition);
                for (win_id, rect) in self.taskbar_window_rects() {
                    let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
                        continue;
                    };
                    let active = Some(win_id) == self.focused_win && !win.minimized;
                    let hover = rect.contains(self.mouse_x, self.mouse_y);
                    if let Some(tb_sp) = luna_real.and_then(|lr| lr.taskband_button.as_ref()) {
                        let frame = if active {
                            if hover { 3 } else { 2 }
                        } else if hover {
                            1
                        } else {
                            0
                        };
                        blit_sprite_strip_9slice(surf, tb_sp, frame, 6, (17, 5, 15, 8), rect);
                    } else {
                        let stops = if active {
                            [
                                (0.00, Rgba8::new(22, 62, 148, 255)),
                                (0.18, Rgba8::new(30, 82, 183, 255)),
                                (0.82, Rgba8::new(34, 90, 196, 255)),
                                (1.00, Rgba8::new(26, 74, 170, 255)),
                                (1.00, Rgba8::new(26, 74, 170, 255)),
                            ]
                        } else if hover {
                            [
                                (0.00, Rgba8::new(118, 178, 255, 255)),
                                (0.16, Rgba8::new(83, 149, 255, 255)),
                                (0.82, Rgba8::new(66, 134, 248, 255)),
                                (1.00, Rgba8::new(48, 114, 232, 255)),
                                (1.00, Rgba8::new(48, 114, 232, 255)),
                            ]
                        } else {
                            [
                                (0.00, Rgba8::new(92, 154, 250, 255)),
                                (0.16, Rgba8::new(60, 129, 243, 255)),
                                (0.84, Rgba8::new(48, 114, 232, 255)),
                                (1.00, Rgba8::new(36, 94, 210, 255)),
                                (1.00, Rgba8::new(36, 94, 210, 255)),
                            ]
                        };
                        fill_rounded_multistop_vgrad_aa(surf, rect, 3.0, 3.0, 3.0, 3.0, &stops);
                        if active {
                            surf.fill_rect(DwmRect::new(rect.x + 2, rect.y + 1, (rect.w - 4).max(0), 1), Rgba8::new(14, 44, 112, 220));
                            surf.fill_rect(DwmRect::new(rect.x + 1, rect.y + 2, 1, (rect.h - 4).max(0)), Rgba8::new(14, 44, 112, 200));
                        } else {
                            surf.fill_rect(DwmRect::new(rect.x + 2, rect.y + 1, (rect.w - 4).max(0), 1), Rgba8::new(168, 208, 255, 160));
                        }
                        stroke_rounded_rect_aa(
                            surf,
                            rect,
                            3.0, 3.0, 3.0, 3.0,
                            if active { Rgba8::new(14, 46, 120, 255) } else { Rgba8::new(26, 78, 184, 255) },
                        );
                    }
                    let ofs = if active { 1 } else { 0 };
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, rect.x + 6 + ofs, rect.y + (rect.h - 16) / 2 + ofs, 16, 16);
                    }
                    draw_text_ft(surf, rect.x + 26 + ofs, rect.y + (rect.h - 11) / 2 + ofs, xp_font, 11.0, &win.title, Rgba8::new(255, 255, 255, 255), rect.right() - 6);
                }

                // Right-side light-blue System Tray Well: prefer real NT 5.1 taskbartray.bmp (#FF0000 colorkey)
                let tray_w = 112;
                let tray_x = self.width as i32 - tray_w;
                let tray_r = DwmRect::new(tray_x, ty, tray_w, th);
                if let Some(sp) = luna_real.and_then(|lr| lr.taskbar_tray.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (34, 10, 12, 12), tray_r);
                } else if let Some(sp) = self.assets.luna_taskbar_tray.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_r.x, tray_r.y, tray_r.w as u32, tray_r.h as u32);
                } else {
                    let tray_stops = [
                        (0.00, Rgba8::new(22, 163, 255, 255)),
                        (0.14, Rgba8::new(15, 143, 239, 255)),
                        (0.55, Rgba8::new(18, 144, 233, 255)),
                        (0.88, Rgba8::new(14, 128, 220, 255)),
                        (1.00, Rgba8::new(11, 108, 196, 255)),
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, tray_r, 0.0, 0.0, 0.0, 0.0, &tray_stops);
                    surf.fill_rect(DwmRect::new(tray_x, ty, tray_w, 1), Rgba8::new(9, 91, 201, 255));
                    surf.fill_rect(DwmRect::new(tray_x + 1, ty + 1, tray_w - 1, 2), Rgba8::new(22, 163, 255, 255));
                    surf.fill_rect(DwmRect::new(tray_x, ty, 1, th), Rgba8::new(9, 91, 201, 255));
                    surf.fill_rect(DwmRect::new(tray_x + 1, ty + 1, 1, th - 1), Rgba8::new(56, 176, 255, 255));
                }
                let xp_icon_y = ty + (th - 16) / 2;
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 14, xp_icon_y, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Wifi, DwmRect::new(tray_x + 14, xp_icon_y, 16, 16), 13, 1.4, Rgba8::new(255, 255, 255, 255));
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 34, xp_icon_y, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Speaker, DwmRect::new(tray_x + 34, xp_icon_y, 16, 16), 13, 1.4, Rgba8::new(255, 255, 255, 255));
                }
                let xp_clock_y = ty + (th - 11) / 2;
                draw_text_ft(surf, tray_x + 56, xp_clock_y, xp_font, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(255, 255, 255, 255), self.width as i32 - 6);
            }
            _ => {
                // Classic Windows 95/98/Me/NT4/2000 28px 3D beveled taskbar:
                // 1px face top line + 1px #FFFFFF inner highlight (2px total top bevel).
                let face = if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
                    Rgba8::new(212, 208, 200, 255)
                } else {
                    Rgba8::new(192, 192, 192, 255)
                };
                let reg_f = edition_ui_regular(self.edition);
                let bold_f = edition_ui_bold(self.edition);
                surf.fill_rect(bar, face);
                surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), face);
                surf.fill_rect(DwmRect::new(0, ty + 1, self.width as i32, 1), Rgba8::new(255, 255, 255, 255));

                // Start button: 54x22 at (2, ty + 4) with 2px EDGE_RAISED + 16x16 flag + centered bold "Start"
                surf.fill_rect(start, face);
                if start_open {
                    draw_classic_edge_sunken(surf, start, face);
                } else {
                    draw_classic_edge_raised(surf, start, face, false);
                }
                let start_ofs = if start_open { 1 } else { 0 };
                if let Some(flag) = self.assets.icon_start_flag.as_ref() {
                    blit_sprite_scaled(surf, flag, start.x + 4 + start_ofs, start.y + 3 + start_ofs, 16, 16);
                } else {
                    draw_xp_waving_flag_aa(surf, start.x + 4 + start_ofs, start.y + 4 + start_ofs, 14);
                }
                draw_text_ft(surf, start.x + 22 + start_ofs, start.y + 5 + start_ofs, bold_f, 11.0, "Start", Rgba8::new(0, 0, 0, 255), start.right() - 2);

                // 2px vertical etched separator + 3px raised gripper bar
                let sep_x = start.right() + 3;
                surf.fill_rect(DwmRect::new(sep_x, ty + 4, 1, 22), Rgba8::new(128, 128, 128, 255));
                surf.fill_rect(DwmRect::new(sep_x + 1, ty + 4, 1, 22), Rgba8::new(255, 255, 255, 255));
                let grip_r = DwmRect::new(sep_x + 4, ty + 6, 3, 18);
                surf.fill_rect(grip_r, face);
                surf.fill_rect(DwmRect::new(grip_r.x, grip_r.y, grip_r.w, 1), Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(grip_r.x, grip_r.y, 1, grip_r.h), Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(grip_r.x, grip_r.bottom() - 1, grip_r.w, 1), Rgba8::new(128, 128, 128, 255));
                surf.fill_rect(DwmRect::new(grip_r.right() - 1, grip_r.y, 1, grip_r.h), Rgba8::new(128, 128, 128, 255));

                for (win_id, rect) in self.taskbar_window_rects() {
                    let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
                        continue;
                    };
                    let active = Some(win_id) == self.focused_win && !win.minimized;
                    if active {
                        // Authentic Win2k/98/95 active taskbar button: EDGE_SUNKEN + 1px white/face checkerboard dither
                        let white = Rgba8::new(255, 255, 255, 255);
                        for py in (rect.y + 2)..(rect.bottom() - 2) {
                            for px in (rect.x + 2)..(rect.right() - 2) {
                                surf.set_pixel(px, py, if ((px + py) & 1) == 0 { white } else { face });
                            }
                        }
                        draw_classic_edge_sunken(surf, rect, face);
                    } else {
                        surf.fill_rect(rect, face);
                        draw_classic_edge_raised(surf, rect, face, false);
                    }
                    let ofs = if active { 1 } else { 0 };
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, rect.x + 4 + ofs, rect.y + 3 + ofs, 16, 16);
                    }
                    draw_text_ft(
                        surf,
                        rect.x + 24 + ofs,
                        rect.y + 5 + ofs,
                        if active { bold_f } else { reg_f },
                        11.0,
                        &win.title,
                        Rgba8::new(0, 0, 0, 255),
                        rect.right() - 4,
                    );
                }

                // Classic 1px EDGE_SUNKEN system tray well (#D4D0C8 with #808080 top/left, #FFFFFF bottom/right),
                // vertically centered inside the 28px taskbar.
                let tray_h = 22;
                let tray_rect = DwmRect::new(self.width as i32 - 84, ty + (th - tray_h) / 2, 82, tray_h);
                surf.fill_rect(tray_rect, face);
                draw_classic_sunken_1px(surf, tray_rect);
                let spk_y = tray_rect.y + (tray_rect.h - 16) / 2;
                draw_ui_glyph_centered(
                    surf,
                    UiGlyph::Speaker,
                    DwmRect::new(tray_rect.x + 4, spk_y, 16, 16),
                    13,
                    1.3,
                    Rgba8::new(32, 32, 32, 255),
                );
                let clk_y = tray_rect.y + (tray_rect.h - 12) / 2;
                draw_text_ft(surf, tray_rect.x + 24, clk_y, reg_f, 11.0, &clock_time, Rgba8::new(0, 0, 0, 255), tray_rect.right() - 4);
            }
        }
    }

    fn draw_modern_pinned_icons(&self, surf: &mut Surface, win11: bool) {
        let icon_sz: u32 = if win11 { 24 } else { 22 };
        for (item, rect) in self.pinned_taskbar_rects() {
            let running = self.windows.iter().any(|w| w.app == item.app);
            let active = self.focused_win.is_some_and(|fid| {
                self.windows.iter().any(|w| w.id == fid && w.app == item.app && !w.minimized)
            });
            let hover = rect.contains(self.mouse_x, self.mouse_y);

            if win11 {
                if active {
                    fill_rounded_rect_aa(surf, rect, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 195));
                    stroke_rounded_rect_aa(surf, rect, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 18));
                } else if hover {
                    fill_rounded_rect_aa(surf, rect, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 130));
                }
                if let Some(sp) = self.sprite_for_pinned(item.icon_kind) {
                    blit_sprite_scaled(surf, sp, rect.x + (rect.w - icon_sz as i32) / 2, rect.y + (rect.h - icon_sz as i32) / 2 - 1, icon_sz, icon_sz);
                }
                if active {
                    let pill = DwmRect::new(rect.x + (rect.w - 16) / 2, rect.bottom() - 4, 16, 3);
                    fill_rounded_rect_aa(surf, pill, 1.5, 1.5, 1.5, 1.5, Rgba8::new(0, 103, 192, 255));
                } else if running {
                    let pill = DwmRect::new(rect.x + (rect.w - 6) / 2, rect.bottom() - 4, 6, 3);
                    fill_rounded_rect_aa(surf, pill, 1.5, 1.5, 1.5, 1.5, Rgba8::new(134, 134, 134, 255));
                }
            } else {
                if active {
                    fill_rect_alpha(surf, rect, Rgba8::new(255, 255, 255, 34));
                } else if hover {
                    fill_rect_alpha(surf, rect, Rgba8::new(255, 255, 255, 20));
                }
                if let Some(sp) = self.sprite_for_pinned(item.icon_kind) {
                    blit_sprite_scaled(surf, sp, rect.x + (rect.w - icon_sz as i32) / 2, rect.y + (rect.h - icon_sz as i32) / 2, icon_sz, icon_sz);
                }
                if active {
                    surf.fill_rect(DwmRect::new(rect.x + 2, rect.bottom() - 2, rect.w - 4, 2), Rgba8::new(76, 194, 255, 255));
                } else if running {
                    surf.fill_rect(DwmRect::new(rect.x + 8, rect.bottom() - 2, rect.w - 16, 2), Rgba8::new(76, 194, 255, 210));
                }
            }
        }
    }

    fn explorer_location_icon(&self, loc: ExplorerLocation) -> Option<&RgbaSprite> {
        match loc {
            ExplorerLocation::Computer => self.assets.icon_computer.as_ref(),
            ExplorerLocation::DriveC => self.assets.icon_system_drive.as_ref().or(self.assets.icon_hard_disk.as_ref()),
            ExplorerLocation::DvdDrive => self.assets.icon_cd_drive.as_ref().or(self.assets.icon_hard_disk.as_ref()),
            ExplorerLocation::ControlPanel => self.assets.icon_control_panel.as_ref(),
            ExplorerLocation::RecycleBin => self.assets.icon_recycle_bin.as_ref(),
            ExplorerLocation::Network | ExplorerLocation::Homegroup => self.assets.icon_network.as_ref(),
            ExplorerLocation::UserHome => self.assets.icon_user_folder.as_ref().or(self.assets.icon_folder.as_ref()),
            _ => self.assets.icon_folder.as_ref(),
        }
    }

    fn sprite_for_entry_icon(&self, icon: ExplorerEntryIcon) -> Option<&RgbaSprite> {
        match icon {
            ExplorerEntryIcon::Computer => self.assets.icon_computer.as_ref(),
            ExplorerEntryIcon::SystemDrive => self.assets.icon_system_drive.as_ref().or(self.assets.icon_hard_disk.as_ref()),
            ExplorerEntryIcon::HardDisk => self.assets.icon_hard_disk.as_ref(),
            ExplorerEntryIcon::CdDrive => self.assets.icon_cd_drive.as_ref().or(self.assets.icon_hard_disk.as_ref()),
            ExplorerEntryIcon::Floppy => self.assets.icon_floppy.as_ref().or(self.assets.icon_hard_disk.as_ref()),
            ExplorerEntryIcon::Folder => self.assets.icon_folder.as_ref(),
            ExplorerEntryIcon::UserFolder => self.assets.icon_user_folder.as_ref().or(self.assets.icon_folder.as_ref()),
            ExplorerEntryIcon::Cmd => self.assets.icon_cmd.as_ref(),
            ExplorerEntryIcon::Notepad => self.assets.icon_notepad.as_ref(),
            ExplorerEntryIcon::Explorer => self.assets.icon_explorer.as_ref().or(self.assets.icon_computer.as_ref()),
            ExplorerEntryIcon::TaskMgr => self.assets.icon_taskmgr.as_ref(),
            ExplorerEntryIcon::ControlPanel => self.assets.icon_control_panel.as_ref(),
            ExplorerEntryIcon::Network => self.assets.icon_network.as_ref(),
            ExplorerEntryIcon::CplSystem => self.assets.cpl_system.as_ref().or(self.assets.icon_computer.as_ref()),
            ExplorerEntryIcon::CplNetwork => self.assets.cpl_network.as_ref().or(self.assets.icon_network.as_ref()),
            ExplorerEntryIcon::CplHardware => self.assets.cpl_hardware.as_ref().or(self.assets.icon_control_panel.as_ref()),
            ExplorerEntryIcon::CplPrograms => self.assets.cpl_programs.as_ref().or(self.assets.icon_explorer.as_ref()),
            ExplorerEntryIcon::CplUsers => self.assets.cpl_users.as_ref().or(self.assets.icon_user_folder.as_ref()),
            ExplorerEntryIcon::CplAppearance => self.assets.cpl_appearance.as_ref().or(self.assets.icon_mspaint.as_ref()),
            ExplorerEntryIcon::CplClock => self.assets.cpl_clock.as_ref().or(self.assets.icon_control_panel.as_ref()),
            ExplorerEntryIcon::CplEase => self.assets.cpl_ease.as_ref().or(self.assets.icon_settings.as_ref()),
        }
    }

    fn draw_explorer_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        let user = self.active_username();
        let exp = &win.explorer;
        match self.edition {
            WindowsEdition::Win11 => self.draw_explorer_win11(surf, win, client, user),
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                self.draw_explorer_win10(surf, win, client, user)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                self.draw_explorer_win7(surf, win, client, user)
            }
            _ => self.draw_explorer_xp_classic(surf, win, client, user, exp),
        }
    }

    fn draw_explorer_xp_classic(
        &self,
        surf: &mut Surface,
        win: &NativeWindow,
        client: DwmRect,
        user: &str,
        exp: &ExplorerState,
    ) {
        let is_xp = self.edition == WindowsEdition::WinXp;
        let chrome_bg = if is_xp {
            Rgba8::new(236, 233, 216, 255)
        } else if self.edition == WindowsEdition::Win2000 {
            Rgba8::new(212, 208, 200, 255)
        } else {
            Rgba8::new(192, 192, 192, 255)
        };
        let sel_bg = if is_xp {
            Rgba8::new(49, 106, 197, 255)
        } else if self.edition == WindowsEdition::Win2000 {
            Rgba8::new(10, 36, 106, 255)
        } else {
            Rgba8::new(0, 0, 128, 255)
        };
        let divider_col = if is_xp {
            Rgba8::new(172, 168, 153, 255)
        } else {
            Rgba8::new(128, 128, 128, 255)
        };
        surf.fill_rect(client, chrome_bg);

        // 1. Menubar: File  Edit  View  Favorites  Tools  Help (24px)
        let xp_reg = edition_ui_regular(self.edition);
        let xp_bold = edition_ui_bold(self.edition);
        let xp_px = edition_ui_px(self.edition);
        let mb = DwmRect::new(client.x, client.y, client.w, 24);
        surf.fill_rect(mb, chrome_bg);
        let active_menu_idx = self.popup_menu.as_ref().and_then(|m| {
            if m.source_win == Some(win.id) { m.source_menu_idx } else { None }
        });
        for (idx, (label, r)) in xp_explorer_menubar_rects(client).iter().enumerate() {
            let hover = r.contains(self.mouse_x, self.mouse_y) || active_menu_idx == Some(idx);
            if hover {
                surf.fill_rect(*r, sel_bg);
                draw_text_ft(surf, r.x + 8, r.y + 5, xp_reg, xp_px, label, Rgba8::new(255, 255, 255, 255), r.right() - 2);
            } else {
                draw_text_ft(surf, r.x + 8, r.y + 5, xp_reg, xp_px, label, Rgba8::new(0, 0, 0, 255), r.right() - 2);
            }
        }
        // Etched vertical divider + Windows flag emblem on right of menubar
        surf.fill_rect(DwmRect::new(client.right() - 38, client.y + 1, 1, 22), divider_col);
        surf.fill_rect(DwmRect::new(client.right() - 37, client.y + 1, 1, 22), Rgba8::new(255, 255, 255, 255));
        let flag_box = DwmRect::new(client.right() - 36, client.y + 1, 35, 22);
        surf.fill_rect(flag_box, Rgba8::new(255, 255, 255, 255));
        if is_xp {
            if let Some(flag_sp) = real_xp_luna_sprites().and_then(|lr| lr.start_button_flag.as_ref()) {
                blit_sprite_scaled(
                    surf,
                    flag_sp,
                    flag_box.x + (flag_box.w - 20) / 2,
                    flag_box.y + (flag_box.h - 15) / 2,
                    20,
                    15,
                );
            } else {
                draw_xp_waving_flag_aa(surf, flag_box.x + 10, flag_box.y + 4, 14);
            }
        } else {
            draw_xp_waving_flag_aa(surf, flag_box.x + 10, flag_box.y + 4, 14);
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 23, client.w, 1), divider_col);

        // 2. Standard Buttons toolbar (34px): Back | Forward | Up | Search | Folders | Views
        let tb = DwmRect::new(client.x, client.y + 24, client.w, 34);
        if is_xp {
            fill_vgradient(surf, tb, Rgba8::new(247, 245, 236, 255), Rgba8::new(236, 233, 216, 255));
            surf.fill_rect(DwmRect::new(client.x, client.y + 24, client.w, 1), Rgba8::new(255, 255, 255, 255));
        } else {
            surf.fill_rect(tb, chrome_bg);
            surf.fill_rect(DwmRect::new(client.x, client.y + 24, client.w, 1), Rgba8::new(255, 255, 255, 255));
        }
        let tb_y = client.y + 26;
        let back_r = DwmRect::new(client.x + 6, tb_y, 64, 28);
        let fwd_r = DwmRect::new(client.x + 74, tb_y, 28, 28);
        let up_r = DwmRect::new(client.x + 106, tb_y, 28, 28);
        let search_r = DwmRect::new(client.x + 144, tb_y, 68, 28);
        let folders_r = DwmRect::new(client.x + 216, tb_y, 72, 28);
        let views_r = DwmRect::new(client.x + 296, tb_y, 56, 28);

        if is_xp {
            // XP Luna toolbar: glossy green circles for Back/Forward and rounded hover chrome
            if back_r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, back_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(250, 248, 240, 255));
                stroke_rounded_rect_aa(surf, back_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(206, 206, 195, 255));
            }
            let back_circ = DwmRect::new(back_r.x + 4, back_r.y + 4, 20, 20);
            if exp.can_go_back() {
                let g_stops = [
                    (0.00, Rgba8::new(114, 210, 102, 255)),
                    (0.45, Rgba8::new(56, 168, 56, 255)),
                    (1.00, Rgba8::new(34, 126, 34, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, back_circ, 10.0, 10.0, 10.0, 10.0, &g_stops);
                stroke_rounded_rect_aa(surf, back_circ, 10.0, 10.0, 10.0, 10.0, Rgba8::new(28, 102, 28, 220));
            } else {
                fill_rounded_rect_aa(surf, back_circ, 10.0, 10.0, 10.0, 10.0, Rgba8::new(164, 176, 164, 255));
            }
            draw_ui_glyph_centered(surf, UiGlyph::BackArrow, back_circ, 13, 1.8, Rgba8::new(255, 255, 255, 255));
            let back_txt = if exp.can_go_back() { Rgba8::new(16, 16, 16, 255) } else { Rgba8::new(128, 128, 128, 255) };
            draw_text_ft(surf, back_r.x + 28, back_r.y + 8, xp_reg, xp_px, "Back", back_txt, back_r.right());

            let fwd_circ = DwmRect::new(fwd_r.x + 4, fwd_r.y + 4, 20, 20);
            if exp.can_go_forward() {
                let g_stops = [
                    (0.00, Rgba8::new(114, 210, 102, 255)),
                    (0.45, Rgba8::new(56, 168, 56, 255)),
                    (1.00, Rgba8::new(34, 126, 34, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, fwd_circ, 10.0, 10.0, 10.0, 10.0, &g_stops);
                stroke_rounded_rect_aa(surf, fwd_circ, 10.0, 10.0, 10.0, 10.0, Rgba8::new(28, 102, 28, 220));
            } else {
                fill_rounded_rect_aa(surf, fwd_circ, 10.0, 10.0, 10.0, 10.0, Rgba8::new(164, 176, 164, 255));
            }
            draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, fwd_circ, 13, 1.8, Rgba8::new(255, 255, 255, 255));

            if up_r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, up_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(250, 248, 240, 255));
                stroke_rounded_rect_aa(surf, up_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(206, 206, 195, 255));
            }
            if let Some(sp) = self.assets.icon_folder.as_ref() {
                blit_sprite_scaled(surf, sp, up_r.x + 6, up_r.y + 6, 16, 16);
            }
        } else {
            // Classic Windows 95/98/ME/NT4/2000 flat/beveled square toolbar buttons (no XP circles)
            let draw_classic_tb_btn = |surf: &mut Surface, r: DwmRect, hover: bool, pressed: bool| {
                if pressed {
                    // Subtle dithered/lightened pressed background + 1px sunken square bevel
                    let light = Rgba8::new(
                        chrome_bg.r.saturating_add(24),
                        chrome_bg.g.saturating_add(24),
                        chrome_bg.b.saturating_add(24),
                        255,
                    );
                    for py in (r.y + 1)..(r.bottom() - 1) {
                        for px in (r.x + 1)..(r.right() - 1) {
                            let c = if ((px + py) & 1) == 0 { light } else { chrome_bg };
                            surf.set_pixel(px, py, c);
                        }
                    }
                    draw_bevel_3d(surf, r, false);
                } else if hover {
                    draw_bevel_3d(surf, r, true);
                }
            };

            draw_classic_tb_btn(surf, back_r, back_r.contains(self.mouse_x, self.mouse_y), false);
            let back_icon_r = DwmRect::new(back_r.x + 5, back_r.y + 6, 16, 16);
            if exp.can_go_back() {
                draw_ui_glyph_centered(surf, UiGlyph::BackArrow, back_icon_r, 12, 1.8, Rgba8::new(0, 128, 0, 255));
                draw_text_ft(surf, back_r.x + 25, back_r.y + 8, xp_reg, xp_px, "Back", Rgba8::new(0, 0, 0, 255), back_r.right() - 2);
            } else {
                draw_ui_glyph_centered(surf, UiGlyph::BackArrow, DwmRect::new(back_icon_r.x + 1, back_icon_r.y + 1, 16, 16), 12, 1.8, Rgba8::new(255, 255, 255, 255));
                draw_ui_glyph_centered(surf, UiGlyph::BackArrow, back_icon_r, 12, 1.8, Rgba8::new(128, 128, 128, 255));
                draw_text_ft(surf, back_r.x + 26, back_r.y + 9, xp_reg, xp_px, "Back", Rgba8::new(255, 255, 255, 255), back_r.right() - 2);
                draw_text_ft(surf, back_r.x + 25, back_r.y + 8, xp_reg, xp_px, "Back", Rgba8::new(128, 128, 128, 255), back_r.right() - 2);
            }

            draw_classic_tb_btn(surf, fwd_r, fwd_r.contains(self.mouse_x, self.mouse_y), false);
            let fwd_icon_r = DwmRect::new(fwd_r.x + 6, fwd_r.y + 6, 16, 16);
            if exp.can_go_forward() {
                draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, fwd_icon_r, 12, 1.8, Rgba8::new(0, 128, 0, 255));
            } else {
                draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, DwmRect::new(fwd_icon_r.x + 1, fwd_icon_r.y + 1, 16, 16), 12, 1.8, Rgba8::new(255, 255, 255, 255));
                draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, fwd_icon_r, 12, 1.8, Rgba8::new(128, 128, 128, 255));
            }

            draw_classic_tb_btn(surf, up_r, up_r.contains(self.mouse_x, self.mouse_y), false);
            if let Some(sp) = self.assets.icon_folder.as_ref() {
                blit_sprite_scaled(surf, sp, up_r.x + 6, up_r.y + 6, 16, 16);
            }
        }

        // Etched toolbar separator
        surf.fill_rect(DwmRect::new(client.x + 139, tb_y + 3, 1, 22), divider_col);
        surf.fill_rect(DwmRect::new(client.x + 140, tb_y + 3, 1, 22), Rgba8::new(255, 255, 255, 255));

        // Search, Folders, Views buttons
        for (btn_r, label, pressed, icon_opt, is_search) in [
            (search_r, "Search", false, None, true),
            (folders_r, "Folders", exp.show_folders_pane, self.assets.icon_folder.as_ref(), false),
            (views_r, "Views", false, None, false),
        ] {
            if is_xp {
                if pressed {
                    fill_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(225, 224, 212, 255));
                    stroke_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(156, 154, 140, 255));
                } else if btn_r.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(250, 248, 240, 255));
                    stroke_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(206, 206, 195, 255));
                }
            } else if pressed {
                let light = Rgba8::new(
                    chrome_bg.r.saturating_add(24),
                    chrome_bg.g.saturating_add(24),
                    chrome_bg.b.saturating_add(24),
                    255,
                );
                for py in (btn_r.y + 1)..(btn_r.bottom() - 1) {
                    for px in (btn_r.x + 1)..(btn_r.right() - 1) {
                        let c = if ((px + py) & 1) == 0 { light } else { chrome_bg };
                        surf.set_pixel(px, py, c);
                    }
                }
                draw_bevel_3d(surf, btn_r, false);
            } else if btn_r.contains(self.mouse_x, self.mouse_y) {
                draw_bevel_3d(surf, btn_r, true);
            }
            let press_off = if !is_xp && pressed { 1 } else { 0 };
            let text_x = if is_search {
                draw_ui_glyph_centered(
                    surf,
                    UiGlyph::SearchMagnifier,
                    DwmRect::new(btn_r.x + 5 + press_off, btn_r.y + 6 + press_off, 16, 16),
                    13,
                    1.5,
                    Rgba8::new(42, 92, 168, 255),
                );
                btn_r.x + 24 + press_off
            } else if let Some(sp) = icon_opt {
                blit_sprite_scaled(surf, sp, btn_r.x + 5 + press_off, btn_r.y + 6 + press_off, 16, 16);
                btn_r.x + 24 + press_off
            } else {
                btn_r.x + 8 + press_off
            };
            draw_text_ft(surf, text_x, btn_r.y + 8 + press_off, xp_reg, xp_px, label, Rgba8::new(0, 0, 0, 255), btn_r.right() - 2);
            if label == "Views" {
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::Marlett,
                    0x36,
                    UiGlyph::ChevronDown,
                    DwmRect::new(btn_r.right() - 14 + press_off, btn_r.y + 8 + press_off, 10, 12),
                    8.5,
                    1.2,
                    Rgba8::new(48, 48, 48, 255),
                );
            }
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 57, client.w, 1), divider_col);

        // 3. Address bar (28px): Address [icon path    v] [Go]
        let ab = DwmRect::new(client.x, client.y + 58, client.w, 28);
        surf.fill_rect(ab, chrome_bg);
        surf.fill_rect(DwmRect::new(client.x, client.y + 58, client.w, 1), Rgba8::new(255, 255, 255, 255));
        let addr_lbl_col = if is_xp { Rgba8::new(100, 100, 92, 255) } else { Rgba8::new(0, 0, 0, 255) };
        draw_text_ft(surf, client.x + 8, ab.y + 8, xp_reg, xp_px, "Address", addr_lbl_col, client.x + 58);
        let addr_box = DwmRect::new(client.x + 60, ab.y + 3, (client.w - 118).max(80), 22);
        surf.fill_rect(addr_box, Rgba8::new(255, 255, 255, 255));
        if is_xp {
            stroke_rect(surf, addr_box, Rgba8::new(127, 157, 185, 255));
        } else {
            draw_classic_edge_sunken(surf, addr_box, chrome_bg);
        }
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, addr_box.x + 4, addr_box.y + 3, 16, 16);
        }
        let addr_str = exp.location.address_path(self.edition, user);
        draw_text_ft(surf, addr_box.x + 24, addr_box.y + 5, xp_reg, xp_px, &addr_str, Rgba8::new(0, 0, 0, 255), addr_box.right() - 20);
        let dd = DwmRect::new(addr_box.right() - 18, addr_box.y + 2, 16, 18);
        let go_r = DwmRect::new(addr_box.right() + 5, ab.y + 3, 46, 22);
        if is_xp {
            // Glossy XP Luna combobox dropdown button
            fill_vgradient(surf, dd, Rgba8::new(212, 228, 252, 255), Rgba8::new(164, 194, 240, 255));
            stroke_rect(surf, dd, Rgba8::new(127, 157, 185, 255));
            draw_icon_glyph_ft_or_sdf(surf, FontStyle::Marlett, 0x36, UiGlyph::ChevronDown, dd, 11.0, 1.5, Rgba8::new(42, 68, 120, 255));
            // Authentic NT 5.1 Explorer Go button (shell/browseui/address.cpp):
            // Flat on #ECE9D8 (hover highlight only on mouseover) + 20x20 green square icon with white right arrow + plain black Tahoma "Go"
            if go_r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, go_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(250, 248, 240, 255));
                stroke_rounded_rect_aa(surf, go_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(206, 206, 195, 255));
            }
            let go_icon = DwmRect::new(go_r.x + 1, go_r.y + 1, 20, 20);
            let go_stops = [
                (0.00, Rgba8::new(124, 214, 108, 255)),
                (0.45, Rgba8::new(56, 172, 56, 255)),
                (1.00, Rgba8::new(34, 126, 34, 255)),
            ];
            fill_rounded_multistop_vgrad_aa(surf, go_icon, 2.0, 2.0, 2.0, 2.0, &go_stops);
            stroke_rounded_rect_aa(surf, go_icon, 2.0, 2.0, 2.0, 2.0, Rgba8::new(28, 104, 28, 235));
            draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, go_icon, 11, 1.7, Rgba8::new(255, 255, 255, 255));
            let _ = xp_bold;
            draw_text_ft(surf, go_r.x + 25, go_r.y + 5, xp_reg, xp_px, "Go", Rgba8::new(0, 0, 0, 255), go_r.right() - 2);
        } else {
            // Classic 3D beveled combobox dropdown button + classic #D4D0C8/#C0C0C0 beveled Go button
            surf.fill_rect(dd, chrome_bg);
            draw_classic_edge_raised(surf, dd, chrome_bg, false);
            draw_icon_glyph_ft_or_sdf(surf, FontStyle::Marlett, 0x36, UiGlyph::ChevronDown, dd, 10.0, 1.4, Rgba8::new(0, 0, 0, 255));
            surf.fill_rect(go_r, chrome_bg);
            draw_classic_edge_raised(surf, go_r, chrome_bg, false);
            draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, DwmRect::new(go_r.x + 4, go_r.y + 4, 14, 14), 10, 1.6, Rgba8::new(0, 128, 0, 255));
            draw_text_ft(surf, go_r.x + 21, go_r.y + 5, xp_reg, xp_px, "Go", Rgba8::new(0, 0, 0, 255), go_r.right() - 2);
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 85, client.w, 1), divider_col);

        // 4. Body: XP Blue Common Tasks left pane (185px) OR Classic All Folders tree + Content
        let body_top = client.y + 86;
        let status_h = 22;
        let body_h = (client.bottom() - status_h - body_top).max(40);
        let left_w = if is_xp || exp.show_folders_pane { 185 } else { 0 };
        if is_xp {
            let left_pane = DwmRect::new(client.x, body_top, left_w, body_h);
            if !exp.show_folders_pane {
                self.draw_xp_common_tasks_pane(surf, left_pane, exp, user);
            } else {
                self.draw_classic_folders_pane(surf, left_pane, exp);
            }
        } else if exp.show_folders_pane {
            let left_pane = DwmRect::new(client.x, body_top, left_w, body_h);
            self.draw_classic_folders_pane(surf, left_pane, exp);
            // Classic 3px 3D splitter bar between Folders pane and Main View
            surf.fill_rect(DwmRect::new(client.x + left_w, body_top, 3, body_h), chrome_bg);
        }

        let content_x = if !is_xp && left_w > 0 { client.x + left_w + 3 } else { client.x + left_w };
        let content_w = (client.right() - content_x).max(80);
        let content_rect = DwmRect::new(content_x, body_top, content_w, body_h);
        let entries = explorer_content_entries(exp.location, self.edition, user);
        self.draw_explorer_content(surf, content_rect, exp, &entries, false, false);

        // 5. Status bar (22px)
        let sb = DwmRect::new(client.x, client.bottom() - status_h, client.w, status_h);
        surf.fill_rect(sb, chrome_bg);
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), divider_col);
        surf.fill_rect(DwmRect::new(sb.x, sb.y + 1, sb.w, 1), Rgba8::new(255, 255, 255, 255));
        let count_str = format!("{} object(s)", entries.len());
        let count_lbl = if is_xp { format!("{} objects", entries.len()) } else { count_str };
        if !is_xp {
            draw_bevel_3d(surf, DwmRect::new(sb.x + 2, sb.y + 2, (sb.w - 156).max(40), sb.h - 4), false);
            draw_bevel_3d(surf, DwmRect::new(sb.right() - 151, sb.y + 2, 149, sb.h - 4), false);
        } else {
            surf.fill_rect(DwmRect::new(sb.right() - 150, sb.y + 3, 1, sb.h - 6), divider_col);
            surf.fill_rect(DwmRect::new(sb.right() - 149, sb.y + 3, 1, sb.h - 6), Rgba8::new(255, 255, 255, 255));
        }
        draw_text_ft(surf, sb.x + 8, sb.y + 5, xp_reg, xp_px, &count_lbl, Rgba8::new(0, 0, 0, 255), sb.x + 180);
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, sb.right() - 144, sb.y + 3, 15, 15);
        }
        let loc_title = exp.location.display_title(self.edition, user);
        draw_text_ft(surf, sb.right() - 124, sb.y + 5, xp_reg, xp_px, &loc_title, Rgba8::new(0, 0, 0, 255), sb.right() - 6);
    }

    fn draw_xp_common_tasks_pane(&self, surf: &mut Surface, pane: DwmRect, exp: &ExplorerState, user: &str) {
        // Iconic XP Common Tasks Blue Left Pane (#7BA2E7 -> #6375D6 vertical gradient)
        fill_vgradient(surf, pane, Rgba8::new(123, 162, 231, 255), Rgba8::new(99, 117, 214, 255));
        let card_x = pane.x + 10;
        let card_w = (pane.w - 20).max(80);
        let xp_reg = edition_ui_regular(self.edition);
        let xp_bold = edition_ui_bold(self.edition);

        let luna_real = real_xp_luna_sprites();
        let draw_card_shell = |surf: &mut Surface, rect: DwmRect, title: &str| {
            // Card body (#D6DFF7) with crisp 1px white border
            fill_rounded_rect_aa(surf, rect, 4.0, 4.0, 0.0, 0.0, Rgba8::new(214, 223, 247, 255));
            // Rounded-top collapsible header: prefer real normalgrouphead.bmp
            let hdr = DwmRect::new(rect.x, rect.y, rect.w, 23);
            if let Some(sp) = luna_real.and_then(|lr| lr.normal_group_head.as_ref()) {
                blit_sprite_strip_9slice(surf, sp, 0, 1, (10, 10, 6, 6), hdr);
            } else {
                fill_rounded_hgrad_aa(surf, hdr, 4.0, 4.0, 0.0, 0.0, Rgba8::new(255, 255, 255, 255), Rgba8::new(198, 211, 247, 255));
            }
            stroke_rounded_rect_aa(surf, rect, 4.0, 4.0, 0.0, 0.0, Rgba8::new(255, 255, 255, 240));
            draw_text_ft(surf, rect.x + 10, rect.y + 6, xp_bold, 11.0, title, Rgba8::new(33, 93, 198, 255), rect.right() - 26);
            // Authentic XP circular collapse chevron button on top-right of card header
            let chev_c = DwmRect::new(rect.right() - 21, rect.y + 2, 19, 19);
            if let Some(sp) = luna_real.and_then(|lr| lr.normal_group_collapse.as_ref()) {
                blit_sprite_strip_frame(surf, sp, 0, 3, chev_c);
            } else {
                let fallback_c = DwmRect::new(rect.right() - 21, rect.y + 4, 15, 15);
                fill_rounded_rect_aa(surf, fallback_c, 7.5, 7.5, 7.5, 7.5, Rgba8::new(255, 255, 255, 235));
                stroke_rounded_rect_aa(surf, fallback_c, 7.5, 7.5, 7.5, 7.5, Rgba8::new(168, 188, 232, 255));
                draw_ui_glyph_centered(surf, UiGlyph::ChevronUp, fallback_c, 8, 1.4, Rgba8::new(33, 93, 198, 255));
            }
        };

        if exp.location == ExplorerLocation::ControlPanel {
            let c1 = DwmRect::new(card_x, pane.y + 10, card_w, 60);
            draw_card_shell(surf, c1, "Control Panel");
            draw_text_ft(surf, c1.x + 10, c1.y + 31, xp_reg, 10.5, "Switch to Category View", Rgba8::new(33, 93, 198, 255), c1.right() - 6);

            let c2 = DwmRect::new(card_x, pane.y + 82, card_w, 82);
            draw_card_shell(surf, c2, "See Also");
            draw_text_ft(surf, c2.x + 10, c2.y + 31, xp_reg, 10.5, "Windows Update", Rgba8::new(33, 93, 198, 255), c2.right() - 6);
            draw_text_ft(surf, c2.x + 10, c2.y + 52, xp_reg, 10.5, "Help and Support", Rgba8::new(33, 93, 198, 255), c2.right() - 6);
            return;
        }

        // Card 1: System Tasks
        let c1 = DwmRect::new(card_x, pane.y + 10, card_w, 98);
        draw_card_shell(surf, c1, "System Tasks");
        let sys_links: [(&str, Option<&RgbaSprite>); 3] = [
            ("View system information", self.assets.icon_computer.as_ref()),
            ("Add or remove programs", self.assets.icon_control_panel.as_ref()),
            ("Change a setting", self.assets.icon_control_panel.as_ref()),
        ];
        for (i, (txt, sp)) in sys_links.iter().enumerate() {
            let ly = c1.y + 29 + (i as i32) * 21;
            let row_r = DwmRect::new(c1.x + 6, ly - 1, c1.w - 12, 18);
            let hover = row_r.contains(self.mouse_x, self.mouse_y);
            if let Some(sp) = sp {
                blit_sprite_scaled(surf, sp, c1.x + 8, ly, 14, 14);
            }
            let fg = if hover { Rgba8::new(66, 142, 255, 255) } else { Rgba8::new(33, 93, 198, 255) };
            draw_text_ft(surf, c1.x + 26, ly + 1, xp_reg, 10.5, txt, fg, c1.right() - 6);
        }

        // Card 2: Other Places
        let c2 = DwmRect::new(card_x, pane.y + 118, card_w, 118);
        draw_card_shell(surf, c2, "Other Places");
        let places: [(&str, Option<&RgbaSprite>); 4] = [
            ("My Network Places", self.assets.icon_network.as_ref()),
            ("My Documents", self.assets.icon_user_folder.as_ref().or(self.assets.icon_folder.as_ref())),
            ("Shared Documents", self.assets.icon_folder.as_ref()),
            ("Control Panel", self.assets.icon_control_panel.as_ref()),
        ];
        for (i, (txt, sp)) in places.iter().enumerate() {
            let ly = c2.y + 29 + (i as i32) * 21;
            let row_r = DwmRect::new(c2.x + 6, ly - 1, c2.w - 12, 18);
            let hover = row_r.contains(self.mouse_x, self.mouse_y);
            if let Some(sp) = sp {
                blit_sprite_scaled(surf, sp, c2.x + 8, ly, 14, 14);
            }
            let fg = if hover { Rgba8::new(66, 142, 255, 255) } else { Rgba8::new(33, 93, 198, 255) };
            draw_text_ft(surf, c2.x + 26, ly + 1, xp_reg, 10.5, txt, fg, c2.right() - 6);
        }

        // Card 3: Details
        let c3 = DwmRect::new(card_x, pane.y + 246, card_w, 72);
        if c3.bottom() <= pane.bottom() - 4 {
            draw_card_shell(surf, c3, "Details");
            let loc_title = exp.location.display_title(self.edition, user);
            draw_text_ft(surf, c3.x + 10, c3.y + 30, xp_bold, 10.5, &loc_title, Rgba8::new(16, 36, 78, 255), c3.right() - 6);
            draw_text_ft(surf, c3.x + 10, c3.y + 47, xp_reg, 10.5, "System Folder", Rgba8::new(48, 68, 108, 255), c3.right() - 6);
        }
    }

    fn win7_command_bar_context(loc: ExplorerLocation) -> ParityFolderContext {
        match loc {
            ExplorerLocation::Computer => ParityFolderContext::Computer,
            ExplorerLocation::RecycleBin => ParityFolderContext::RecycleBin,
            ExplorerLocation::Network | ExplorerLocation::Homegroup => ParityFolderContext::Network,
            ExplorerLocation::Documents
            | ExplorerLocation::Music
            | ExplorerLocation::Pictures
            | ExplorerLocation::Videos => ParityFolderContext::Library,
            _ => ParityFolderContext::FileFolder,
        }
    }

    fn layout_win7_command_bar(cb: DwmRect, loc: ExplorerLocation) -> Vec<Win7CmdBtnPlacement> {
        // Drive button list directly from vibe_win::explorer_parity_all_editions::build_win7_command_bar.
        let parity = build_win7_command_bar(
            Self::win7_command_bar_context(loc),
            ExplorerSelectionState::default(),
            ExplorerLayoutToggles::default_for(ParityEdition::Win7),
        );
        let mut labels: Vec<(String, bool)> = Vec::with_capacity(1 + parity.context_buttons.len());
        labels.push(("Organize".to_string(), true));
        for btn in parity.context_buttons {
            labels.push((btn.label, btn.has_dropdown));
        }

        let pad_x = 12;
        let chevron_gap = 4;
        let chevron_w = 10;
        let item_gap = 2;
        let mut cursor_x = cb.x + 6;
        let max_x = cb.right() - 28;
        let mut out = Vec::with_capacity(labels.len());

        for (index, (label, has_dropdown)) in labels.into_iter().enumerate() {
            let text_w = measure_text_ft(FontStyle::UiRegular, 12.0, &label).0.ceil() as i32;
            let mut w = pad_x * 2 + text_w;
            if has_dropdown {
                w += chevron_gap + chevron_w;
            }
            if cursor_x + w > max_x && index > 0 {
                break;
            }
            let rect = DwmRect::new(cursor_x, cb.y + 3, w, (cb.h - 6).max(18));
            let text_x = cursor_x + pad_x;
            let chevron_x = rect.right() - pad_x - chevron_w;
            out.push(Win7CmdBtnPlacement {
                index,
                label,
                has_dropdown,
                rect,
                text_x,
                chevron_x,
            });
            cursor_x += w + item_gap;
        }
        out
    }

    fn draw_explorer_win7(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, user: &str) {
        let exp = &win.explorer;
        let chrome = ExplorerChromeMetrics::for_edition(self.edition);
        // Query vibe_win::shell_draw_calls::explorer_draws for authoritative Win7 Explorer geometry.
        let shell_state = ExplorerWindowState::default_xp_my_computer(ShellRect::from_xywh(
            win.bounds.x,
            win.bounds.y,
            win.bounds.w,
            win.bounds.h,
        ));
        let mut shell_stream = ShellDrawStream::new();
        emit_explorer_window_draws(&shell_state, ShellDrawEdition::Win7Aero, &mut shell_stream);
        let shell_cmd_h = shell_stream
            .ops()
            .iter()
            .find_map(|op| match op {
                ShellDrawOp::DrawThemeBackground {
                    class: ShellThemeClass::CommandModule,
                    part: ShellThemePart::CommandBarBackground,
                    rect,
                    ..
                } => Some(rect.height()),
                _ => None,
            })
            .map(|h| h.min(30))
            .unwrap_or(30);
        // Preserve the 36px live DwmExtendFrameIntoClientArea Aero Glass nav bar at top;
        // fill only the body below it with white.
        surf.fill_rect(
            DwmRect::new(client.x, client.y + 36, client.w, (client.h - 36).max(0)),
            Rgba8::new(255, 255, 255, 255),
        );

        // 1. Aero Glass Top Nav & Breadcrumb Bar (36px) with crisp bottom glass bevel
        let nav_bar = DwmRect::new(client.x, client.y, client.w, 36);
        fill_rect_alpha(surf, DwmRect::new(nav_bar.x, nav_bar.bottom() - 2, nav_bar.w, 1), Rgba8::new(255, 255, 255, 130));
        fill_rect_alpha(surf, DwmRect::new(nav_bar.x, nav_bar.bottom() - 1, nav_bar.w, 1), Rgba8::new(0, 0, 0, 112));

        // Real ExplorerFrame.dll Back/Forward pill sprites (BITMAP 577/578/579/581, 54x27)
        // when present, falling back to glossy Aero procedural Back/Forward buttons.
        let back_r = DwmRect::new(client.x + 8, client.y + 5, 25, 25);
        let fwd_r = DwmRect::new(client.x + 36, client.y + 5, 25, 25);
        let pill_sp = self.win7_sprites.as_ref().and_then(|s| {
            let idx = if back_r.contains(self.mouse_x, self.mouse_y) || fwd_r.contains(self.mouse_x, self.mouse_y) {
                if (self.prev_buttons & 1) != 0 { 2 } else { 1 }
            } else if exp.can_go_back() || exp.can_go_forward() {
                0
            } else {
                3
            };
            s.explorer_nav_pills[idx].as_ref().or(s.explorer_nav_pills[0].as_ref())
        });
        if let Some(pill) = pill_sp {
            blit_sprite_scaled(surf, pill, client.x + 8, client.y + 4, 54, 27);
        } else {
            if let Some(strip) = self.assets.win7_nav_strip.as_ref() {
                let frame_w = strip.width / 4;
                let frame_idx = if exp.can_go_back() || exp.can_go_forward() { 1 } else { 0 };
                blit_sprite_subrect_colorkey_black(
                    surf,
                    strip,
                    frame_idx * frame_w,
                    0,
                    frame_w,
                    strip.height,
                    client.x + 6,
                    client.y + 3,
                    70,
                    29,
                );
            }
            let back_c = if exp.can_go_back() { Rgba8::new(28, 118, 212, 255) } else { Rgba8::new(146, 174, 204, 210) };
            let fwd_c = if exp.can_go_forward() { Rgba8::new(28, 118, 212, 255) } else { Rgba8::new(146, 174, 204, 210) };
            fill_rounded_rect_aa(surf, back_r, 12.5, 12.5, 12.5, 12.5, back_c);
            stroke_rounded_rect_aa(surf, back_r, 12.5, 12.5, 12.5, 12.5, Rgba8::new(255, 255, 255, 220));
            draw_ui_glyph_centered(surf, UiGlyph::BackArrow, back_r, 14, 1.8, Rgba8::new(255, 255, 255, 255));

            fill_rounded_rect_aa(surf, fwd_r, 12.5, 12.5, 12.5, 12.5, fwd_c);
            stroke_rounded_rect_aa(surf, fwd_r, 12.5, 12.5, 12.5, 12.5, Rgba8::new(255, 255, 255, 220));
            draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, fwd_r, 14, 1.8, Rgba8::new(255, 255, 255, 255));
        }

        // Translucent Aero Glass Breadcrumb Address Bar
        let search_w = chrome.search_box_width.min((client.w / 3).max(110));
        let addr_r = DwmRect::new(client.x + 82, client.y + 6, (client.w - 92 - search_w - 8).max(120), 24);
        fill_rounded_rect_aa(surf, addr_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(252, 254, 255, 228));
        stroke_rounded_rect_aa(surf, addr_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(58, 92, 128, 210));
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, addr_r.x + 5, addr_r.y + 4, 16, 16);
        }
        let mut bx = addr_r.x + 26;
        for (i, (crumb, _)) in exp.location.breadcrumbs(self.edition, user).iter().enumerate() {
            if i > 0 {
                draw_ui_glyph_centered(
                    surf,
                    UiGlyph::ChevronRight,
                    DwmRect::new(bx, addr_r.y + 5, 12, 14),
                    9,
                    1.3,
                    Rgba8::new(72, 86, 104, 255),
                );
                bx += 14;
            }
            let (cw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, crumb);
            draw_text_ft(surf, bx, addr_r.y + 5, FontStyle::UiRegular, 12.0, crumb, Rgba8::new(16, 22, 30, 255), addr_r.right() - 24);
            bx += cw.round() as i32 + 10;
        }

        // Translucent Aero Glass Search box
        let search_r = DwmRect::new(addr_r.right() + 8, client.y + 6, search_w, 24);
        fill_rounded_rect_aa(surf, search_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(252, 254, 255, 228));
        stroke_rounded_rect_aa(surf, search_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(58, 92, 128, 210));
        let search_hint = format!("Search {}", exp.location.display_title(self.edition, user));
        draw_text_ft(surf, search_r.x + 8, search_r.y + 5, FontStyle::UiRegular, 12.0, &search_hint, Rgba8::new(118, 128, 142, 255), search_r.right() - 24);
        draw_ui_glyph_centered(
            surf,
            UiGlyph::SearchMagnifier,
            DwmRect::new(search_r.right() - 22, search_r.y + 4, 16, 16),
            13,
            1.4,
            Rgba8::new(66, 118, 186, 255),
        );

        // Optional Alt-toggled Menu Bar (22px): File | Edit | View | Tools | Help
        let menu_bar_h = if exp.show_menu_bar { 22 } else { 0 };
        if exp.show_menu_bar {
            let mb = DwmRect::new(client.x, client.y + 36, client.w, 22);
            fill_vgradient(surf, mb, Rgba8::new(248, 250, 253, 255), Rgba8::new(229, 234, 245, 255));
            surf.fill_rect(DwmRect::new(mb.x, mb.bottom() - 1, mb.w, 1), Rgba8::new(196, 206, 222, 255));
            let mut mx = mb.x + 6;
            for label in ["File", "Edit", "View", "Tools", "Help"] {
                let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, label);
                let mr = DwmRect::new(mx, mb.y + 2, lw.ceil() as i32 + 12, 18);
                if mr.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, mr, 2.0, 2.0, 2.0, 2.0, Rgba8::new(212, 232, 252, 220));
                    stroke_rounded_rect_aa(surf, mr, 2.0, 2.0, 2.0, 2.0, Rgba8::new(124, 174, 226, 220));
                }
                draw_text_ft(surf, mr.x + 6, mr.y + 3, FontStyle::UiRegular, 12.0, label, Rgba8::new(16, 22, 30, 255), mr.right());
                mx += mr.w + 2;
            }
        }

        // 2. Aero Command Bar (30px, ExplorerFrame.dll UIFILE 40960 / CommandModule):
        // Soft pale blue-gray vertical gradient (#F2F6FC -> #E6EEF9 -> #DCE6F4),
        // crisp 1px #FFFFFF top highlight, 1px #C9D4E3 bottom divider, 9pt Segoe UI #1E395B.
        let cb = DwmRect::new(client.x, client.y + 36 + menu_bar_h, client.w, shell_cmd_h);
        let cb_stops = [
            (0.00, Rgba8::new(0xF2, 0xF6, 0xFC, 255)),
            (0.50, Rgba8::new(0xE6, 0xEE, 0xF9, 255)),
            (1.00, Rgba8::new(0xDC, 0xE6, 0xF4, 255)),
        ];
        fill_rounded_multistop_vgrad_aa(surf, cb, 0.0, 0.0, 0.0, 0.0, &cb_stops);
        surf.fill_rect(DwmRect::new(cb.x, cb.y, cb.w, 1), Rgba8::new(255, 255, 255, 255));
        surf.fill_rect(DwmRect::new(cb.x, cb.bottom() - 1, cb.w, 1), Rgba8::new(0xC9, 0xD4, 0xE3, 255));

        let cmd_text_col = Rgba8::new(0x1E, 0x39, 0x5B, 255);
        let placed = Self::layout_win7_command_bar(cb, exp.location);
        for btn in &placed {
            let r = btn.rect;
            if r.contains(self.mouse_x, self.mouse_y) {
                let hi_stops = [
                    (0.00, Rgba8::new(242, 248, 255, 235)),
                    (0.50, Rgba8::new(214, 234, 254, 230)),
                    (1.00, Rgba8::new(196, 224, 252, 235)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, r, 3.0, 3.0, 3.0, 3.0, &hi_stops);
                stroke_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(124, 174, 226, 230));
            }
            draw_text_ft(
                surf,
                btn.text_x,
                cb.y + 8,
                FontStyle::UiRegular,
                12.0,
                &btn.label,
                cmd_text_col,
                r.right() - 2,
            );
            if btn.has_dropdown {
                draw_ui_glyph_centered(
                    surf,
                    UiGlyph::ChevronDown,
                    DwmRect::new(btn.chevron_x, cb.y + 8, 10, 14),
                    8,
                    1.3,
                    cmd_text_col,
                );
            }
        }

        // 3. Body: Navigation Tree + Content
        let body_top = client.y + 36 + menu_bar_h + shell_cmd_h;
        let details_h = chrome.details_pane_height;
        let body_h = (client.bottom() - details_h - body_top).max(40);
        let nav_w = chrome.nav_pane_width;
        self.draw_nav_tree_pane(surf, DwmRect::new(client.x, body_top, nav_w, body_h), exp, false);
        let content_rect = DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h);
        let entries = explorer_content_entries(exp.location, self.edition, user);
        self.draw_explorer_content(surf, content_rect, exp, &entries, false, true);

        // 4. Bottom Aero Details Pane (52px)
        let dp = DwmRect::new(client.x, client.bottom() - details_h, client.w, details_h);
        fill_vgradient(surf, dp, Rgba8::new(238, 244, 252, 255), Rgba8::new(222, 234, 248, 255));
        surf.fill_rect(DwmRect::new(dp.x, dp.y, dp.w, 1), Rgba8::new(178, 198, 222, 255));
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, dp.x + 14, dp.y + 8, 36, 36);
        }
        let loc_title = exp.location.display_title(self.edition, user);
        draw_text_ft(surf, dp.x + 62, dp.y + 10, FontStyle::UiRegular, 13.0, &loc_title, Rgba8::new(22, 42, 76, 255), dp.x + 260);
        let count_str = format!("{} items", entries.len());
        draw_text_ft(surf, dp.x + 62, dp.y + 28, FontStyle::UiRegular, 12.0, &count_str, Rgba8::new(82, 98, 122, 255), dp.x + 260);
        draw_text_ft(surf, dp.x + 260, dp.y + 11, FontStyle::UiRegular, 12.0, "Workgroup:  WORKGROUP", Rgba8::new(56, 72, 96, 255), dp.right() - 12);
        draw_text_ft(surf, dp.x + 260, dp.y + 28, FontStyle::UiRegular, 12.0, "Memory:  4.00 GB    System type:  64-bit Operating System", Rgba8::new(56, 72, 96, 255), dp.right() - 12);
    }

    fn draw_explorer_win10(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, user: &str) {
        let exp = &win.explorer;
        let chrome = ExplorerChromeMetrics::for_edition(self.edition);
        surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));

        // 1. Ribbon tab strip (24px): File | Home | Share | View + collapse/expand chevron
        let tab_bar = DwmRect::new(client.x, client.y, client.w, 24);
        surf.fill_rect(tab_bar, Rgba8::new(255, 255, 255, 255));
        surf.fill_rect(DwmRect::new(tab_bar.x, tab_bar.bottom() - 1, tab_bar.w, 1), Rgba8::new(218, 220, 224, 255));
        let tabs = [("File", 56), ("Home", 58), ("Share", 58), ("View", 54)];
        let mut tx = client.x;
        for (idx, (label, tw)) in tabs.iter().enumerate() {
            let tr = DwmRect::new(tx, client.y, *tw, 24);
            if idx == 0 {
                surf.fill_rect(tr, Rgba8::new(0, 120, 215, 255));
                draw_text_ft(surf, tr.x + 16, tr.y + 5, FontStyle::UiRegular, 12.0, label, Rgba8::new(255, 255, 255, 255), tr.right());
            } else if exp.ribbon_expanded && exp.active_ribbon_tab == idx {
                surf.fill_rect(tr, Rgba8::new(245, 246, 247, 255));
                stroke_rect(surf, tr, Rgba8::new(218, 220, 224, 255));
                surf.fill_rect(DwmRect::new(tr.x + 1, tr.bottom() - 1, tr.w - 2, 2), Rgba8::new(245, 246, 247, 255));
                draw_text_ft(surf, tr.x + 12, tr.y + 5, FontStyle::UiRegular, 12.0, label, Rgba8::new(16, 16, 16, 255), tr.right());
            } else {
                if tr.contains(self.mouse_x, self.mouse_y) {
                    surf.fill_rect(tr, Rgba8::new(242, 246, 250, 255));
                }
                draw_text_ft(surf, tr.x + 12, tr.y + 5, FontStyle::UiRegular, 12.0, label, Rgba8::new(48, 52, 60, 255), tr.right());
            }
            tx += *tw;
        }
        // Right-side Ribbon expand/collapse chevron
        let chev_r = DwmRect::new(client.right() - 28, client.y + 2, 22, 20);
        if chev_r.contains(self.mouse_x, self.mouse_y) {
            surf.fill_rect(chev_r, Rgba8::new(229, 243, 255, 255));
        }
        let chev_glyph = if exp.ribbon_expanded { UiGlyph::ChevronUp } else { UiGlyph::ChevronDown };
        let chev_cp = if exp.ribbon_expanded { 0xE70E } else { 0xE70D };
        draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeMdl2, chev_cp, chev_glyph, chev_r, 10.0, 1.3, Rgba8::new(64, 68, 76, 255));

        // 2. Optional expanded Ribbon body (92px when expanded, 0px collapsed by default -> 90px total top chrome!)
        let ribbon_h = chrome.active_ribbon_height(exp.ribbon_expanded);
        if ribbon_h > 0 {
            let rib = DwmRect::new(client.x, client.y + 24, client.w, ribbon_h);
            surf.fill_rect(rib, Rgba8::new(245, 246, 247, 255));
            surf.fill_rect(DwmRect::new(rib.x, rib.bottom() - 1, rib.w, 1), Rgba8::new(218, 220, 224, 255));
            let groups: &[(&str, &[(&str, i32)])] = match exp.active_ribbon_tab {
                2 => &[
                    ("Send", &[("Share", 64), ("Email", 62), ("Zip", 52), ("Burn to disc", 86), ("Print", 58)]),
                    ("Share with", &[("Advanced security", 120)]),
                ],
                3 => &[
                    ("Panes", &[("Navigation pane", 104), ("Preview pane", 92)]),
                    ("Layout", &[("Tiles", 64), ("Details", 68)]),
                    ("Current view", &[("Sort by", 68), ("Options", 66)]),
                ],
                _ => &[
                    ("Clipboard", &[("Pin to Quick access", 120), ("Copy", 52), ("Paste", 54)]),
                    ("Organize", &[("Move to", 64), ("Delete", 58), ("Rename", 66)]),
                    ("New", &[("New folder", 80)]),
                    ("Open", &[("Properties", 74)]),
                ],
            };
            let mut gx = client.x + 8;
            for (g_idx, &(group_label, cmds)) in groups.iter().enumerate() {
                if g_idx > 0 && gx < client.right() - 12 {
                    surf.fill_rect(DwmRect::new(gx, rib.y + 6, 1, rib.h - 12), Rgba8::new(218, 218, 218, 255));
                    gx += 6;
                }
                let g_start = gx;
                for &(cmd, cw) in cmds {
                    let cr = DwmRect::new(gx, rib.y + 6, cw, 58);
                    if cr.right() > client.right() - 8 {
                        break;
                    }
                    if cr.contains(self.mouse_x, self.mouse_y) {
                        surf.fill_rect(cr, Rgba8::new(226, 238, 252, 255));
                        stroke_rect(surf, cr, Rgba8::new(158, 198, 242, 255));
                    }
                    draw_text_ft(surf, cr.x + 6, cr.y + 22, FontStyle::UiRegular, 11.5, cmd, Rgba8::new(28, 32, 38, 255), cr.right() - 4);
                    gx += cw + 4;
                }
                let g_w = (gx - g_start).max(1);
                if g_start + 24 < client.right() - 8 {
                    let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 11.0, group_label);
                    let lx = g_start + ((g_w as f32 - lw) * 0.5).round().max(2.0) as i32;
                    draw_text_ft(surf, lx, rib.bottom() - 17, FontStyle::UiRegular, 11.0, group_label, Rgba8::new(102, 106, 114, 255), (g_start + g_w).min(client.right() - 6));
                }
            }
        }

        // 3. Navigation & Breadcrumb Address Bar (36px) with real Segoe MDL2 / SDF arrows (ZERO ASCII '<- -> ^ >'!)
        let nav_bar_y = client.y + 24 + ribbon_h;
        let nav_y = nav_bar_y + 6;
        let nav_btns = [
            (8, 0xE72B_u32, UiGlyph::BackArrow, exp.can_go_back()),
            (34, 0xE72A_u32, UiGlyph::ForwardArrow, exp.can_go_forward()),
            (60, 0xE74A_u32, UiGlyph::UpArrow, exp.location.parent().is_some()),
        ];
        for (ox, cp, glyph, enabled) in nav_btns {
            let r = DwmRect::new(client.x + ox, nav_y, 24, 24);
            if r.contains(self.mouse_x, self.mouse_y) && enabled {
                surf.fill_rect(r, Rgba8::new(229, 243, 255, 255));
            }
            let c = if enabled { Rgba8::new(28, 32, 40, 255) } else { Rgba8::new(178, 182, 190, 255) };
            draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeMdl2, cp, glyph, r, 13.0, 1.4, c);
        }
        let search_w = chrome.search_box_width.min((client.w / 3).max(110));
        let addr_r = DwmRect::new(client.x + 92, nav_y, (client.w - 104 - search_w - 8).max(120), 24);
        surf.fill_rect(addr_r, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, addr_r, Rgba8::new(217, 217, 217, 255));
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, addr_r.x + 5, addr_r.y + 4, 16, 16);
        }
        let mut bx = addr_r.x + 26;
        for (i, (crumb, _)) in exp.location.breadcrumbs(self.edition, user).iter().enumerate() {
            if i > 0 {
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeMdl2,
                    0xE76C,
                    UiGlyph::ChevronRight,
                    DwmRect::new(bx, addr_r.y + 5, 12, 14),
                    9.0,
                    1.3,
                    Rgba8::new(108, 112, 120, 255),
                );
                bx += 14;
            }
            let (cw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, crumb);
            draw_text_ft(surf, bx, addr_r.y + 5, FontStyle::UiRegular, 12.0, crumb, Rgba8::new(24, 24, 24, 255), addr_r.right() - 18);
            bx += cw.round() as i32 + 10;
        }
        let search_r = DwmRect::new(addr_r.right() + 8, nav_y, search_w, 24);
        surf.fill_rect(search_r, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, search_r, Rgba8::new(217, 217, 217, 255));
        let sh = format!("Search {}", exp.location.display_title(self.edition, user));
        draw_text_ft(surf, search_r.x + 8, search_r.y + 5, FontStyle::UiRegular, 12.0, &sh, Rgba8::new(112, 116, 124, 255), search_r.right() - 22);
        draw_icon_glyph_ft_or_sdf(
            surf,
            FontStyle::SegoeMdl2,
            0xE721,
            UiGlyph::SearchMagnifier,
            DwmRect::new(search_r.right() - 20, search_r.y + 4, 16, 16),
            12.0,
            1.4,
            Rgba8::new(96, 100, 108, 255),
        );

        // 4. Body: Navigation Tree + Content
        let body_top = nav_bar_y + 36;
        let status_h = 24;
        let body_h = (client.bottom() - status_h - body_top).max(40);
        let nav_w = chrome.nav_pane_width;
        self.draw_nav_tree_pane(surf, DwmRect::new(client.x, body_top, nav_w, body_h), exp, false);
        let content_rect = DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h);
        let entries = explorer_content_entries(exp.location, self.edition, user);
        self.draw_explorer_content(surf, content_rect, exp, &entries, false, true);

        // 5. Status bar
        let sb = DwmRect::new(client.x, client.bottom() - status_h, client.w, status_h);
        surf.fill_rect(sb, Rgba8::new(255, 255, 255, 255));
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(232, 234, 238, 255));
        let count_str = format!("{} items", entries.len());
        draw_text_ft(surf, sb.x + 10, sb.y + 5, FontStyle::UiRegular, 12.0, &count_str, Rgba8::new(52, 56, 64, 255), sb.right() - 60);
    }

    fn draw_explorer_win11(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, user: &str) {
        let exp = &win.explorer;
        // Light Mica Explorer matching Light Bloom desktop
        surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));

        // 1. Address / Nav bar (40px) with crisp Segoe Fluent Icons / SDF glyphs (ZERO ASCII '<- -> ^ >'!)
        let nav_bg = DwmRect::new(client.x, client.y, client.w, 40);
        surf.fill_rect(nav_bg, Rgba8::new(249, 249, 249, 255));
        let nav_y = client.y + 6;
        let nav_btns = [
            (8, 0xE72B_u32, UiGlyph::BackArrow, exp.can_go_back()),
            (38, 0xE72A_u32, UiGlyph::ForwardArrow, exp.can_go_forward()),
            (68, 0xE74A_u32, UiGlyph::UpArrow, exp.location.parent().is_some()),
        ];
        for (ox, cp, glyph, enabled) in nav_btns {
            let r = DwmRect::new(client.x + ox, nav_y, 28, 26);
            if r.contains(self.mouse_x, self.mouse_y) && enabled {
                fill_rounded_rect_aa(surf, r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 14));
            }
            let c = if enabled { Rgba8::new(32, 32, 32, 255) } else { Rgba8::new(168, 172, 180, 255) };
            draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, cp, glyph, r, 13.0, 1.4, c);
        }
        let search_w = 192.min((client.w / 3).max(110));
        let addr_r = DwmRect::new(client.x + 104, nav_y, (client.w - 116 - search_w - 8).max(120), 26);
        fill_rounded_rect_aa(surf, addr_r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(255, 255, 255, 255));
        stroke_rounded_rect_aa(surf, addr_r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(224, 224, 224, 255));
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, addr_r.x + 8, addr_r.y + 5, 15, 15);
        }
        let mut bx = addr_r.x + 30;
        for (i, (crumb, _)) in exp.location.breadcrumbs(self.edition, user).iter().enumerate() {
            if i > 0 {
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE76C,
                    UiGlyph::ChevronRight,
                    DwmRect::new(bx, addr_r.y + 6, 12, 14),
                    9.0,
                    1.3,
                    Rgba8::new(112, 116, 124, 255),
                );
                bx += 14;
            }
            let (cw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, crumb);
            draw_text_ft(surf, bx, addr_r.y + 6, FontStyle::UiRegular, 12.0, crumb, Rgba8::new(26, 26, 26, 255), addr_r.right() - 18);
            bx += cw.round() as i32 + 10;
        }
        let search_r = DwmRect::new(addr_r.right() + 8, nav_y, search_w, 26);
        fill_rounded_rect_aa(surf, search_r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(255, 255, 255, 255));
        stroke_rounded_rect_aa(surf, search_r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(224, 224, 224, 255));
        let sh = format!("Search {}", exp.location.display_title(self.edition, user));
        draw_text_ft(surf, search_r.x + 10, search_r.y + 6, FontStyle::UiRegular, 12.0, &sh, Rgba8::new(110, 114, 122, 255), search_r.right() - 24);
        draw_icon_glyph_ft_or_sdf(
            surf,
            FontStyle::SegoeFluentIcons,
            0xE721,
            UiGlyph::SearchMagnifier,
            DwmRect::new(search_r.right() - 22, search_r.y + 5, 16, 16),
            12.0,
            1.4,
            Rgba8::new(96, 100, 108, 255),
        );

        // 2. WinUI 3 Light Command Bar (42px) with crisp Segoe Fluent Icons / SDF glyphs (ZERO ASCII 'v' / '+')
        let cmd_bar = DwmRect::new(client.x, client.y + 40, client.w, 42);
        surf.fill_rect(cmd_bar, Rgba8::new(249, 249, 249, 255));
        surf.fill_rect(DwmRect::new(cmd_bar.x, cmd_bar.bottom() - 1, cmd_bar.w, 1), Rgba8::new(229, 229, 229, 255));
        let cmd_y = client.y + 44;

        // "+ New" button with SDF Plus + ChevronDown
        let new_r = DwmRect::new(client.x + 10, cmd_y, 76, 28);
        if new_r.contains(self.mouse_x, self.mouse_y) {
            fill_rounded_rect_aa(surf, new_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 12));
        }
        draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE710, UiGlyph::Plus, DwmRect::new(new_r.x + 6, new_r.y + 6, 16, 16), 12.0, 1.5, Rgba8::new(0, 103, 192, 255));
        draw_text_ft(surf, new_r.x + 25, new_r.y + 7, FontStyle::UiRegular, 12.0, "New", Rgba8::new(26, 26, 26, 255), new_r.right() - 16);
        draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE70D, UiGlyph::ChevronDown, DwmRect::new(new_r.right() - 16, new_r.y + 7, 12, 14), 9.0, 1.3, Rgba8::new(82, 86, 94, 255));

        // Cut / Copy / Paste / Delete
        for (ox, w, label) in [(96, 36, "Cut"), (134, 42, "Copy"), (178, 44, "Paste"), (224, 54, "Delete")] {
            let r = DwmRect::new(client.x + ox, cmd_y, w, 28);
            if r.right() > client.right() - 8 {
                break;
            }
            if r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 12));
            }
            draw_text_ft(surf, r.x + 6, r.y + 7, FontStyle::UiRegular, 12.0, label, Rgba8::new(132, 136, 144, 255), r.right() - 2);
        }

        // Sort / View with ChevronDown + "..."
        for (ox, w, label, has_chev) in [(286, 64, "Sort", true), (356, 64, "View", true), (426, 34, "...", false)] {
            let r = DwmRect::new(client.x + ox, cmd_y, w, 28);
            if r.right() > client.right() - 8 {
                break;
            }
            if r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 12));
            }
            draw_text_ft(surf, r.x + 10, r.y + 7, FontStyle::UiRegular, 12.0, label, Rgba8::new(26, 26, 26, 255), r.right() - 14);
            if has_chev {
                draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE70D, UiGlyph::ChevronDown, DwmRect::new(r.right() - 16, r.y + 7, 12, 14), 9.0, 1.3, Rgba8::new(82, 86, 94, 255));
            }
        }

        // 3. Body: Light Navigation Tree + Light Content
        let body_top = client.y + 82;
        let status_h = 24;
        let body_h = (client.bottom() - status_h - body_top).max(40);
        let nav_w = 176;
        self.draw_nav_tree_pane(surf, DwmRect::new(client.x, body_top, nav_w, body_h), exp, false);
        let content_rect = DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h);
        let entries = explorer_content_entries(exp.location, self.edition, user);
        self.draw_explorer_content(surf, content_rect, exp, &entries, false, true);

        // 4. Light Status bar
        let sb = DwmRect::new(client.x, client.bottom() - status_h, client.w, status_h);
        surf.fill_rect(sb, Rgba8::new(249, 249, 249, 255));
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), Rgba8::new(229, 229, 229, 255));
        let count_str = format!("{} items", entries.len());
        draw_text_ft(surf, sb.x + 12, sb.y + 5, FontStyle::UiRegular, 12.0, &count_str, Rgba8::new(68, 72, 80, 255), sb.right() - 40);
    }

    /// Authentic Classic Windows 95/98/ME/NT4/2000/XP Folders sidebar (`treeview.c` geometry):
    /// Header bar (`All Folders` / `Folders` + `[x]` close button), sunken 3D white TreeView box,
    /// 9x9 `[+]`/`[-]` boxes, 1px dotted `#808080` vertical & horizontal connecting lines, and
    /// classic solid navy label selection with crisp 1-bit aliased text.
    fn draw_classic_folders_pane(&self, surf: &mut Surface, pane: DwmRect, exp: &ExplorerState) {
        let is_xp = self.edition == WindowsEdition::WinXp;
        let chrome_bg = if is_xp {
            Rgba8::new(236, 233, 216, 255)
        } else if self.edition == WindowsEdition::Win2000 {
            Rgba8::new(212, 208, 200, 255)
        } else {
            Rgba8::new(192, 192, 192, 255)
        };
        let sel_bg = if is_xp {
            Rgba8::new(49, 106, 197, 255)
        } else if self.edition == WindowsEdition::Win2000 {
            Rgba8::new(10, 36, 106, 255)
        } else {
            Rgba8::new(0, 0, 128, 255)
        };
        let ui_reg = edition_ui_regular(self.edition);
        let ui_px = edition_ui_px(self.edition);

        // 1. Header bar (20px): "All Folders" (Win95/98/ME/NT4) or "Folders" (Win2000/XP) + [x] close button
        let hdr_h = 20;
        let hdr = DwmRect::new(pane.x, pane.y, pane.w, hdr_h);
        surf.fill_rect(hdr, chrome_bg);
        draw_bevel_3d(surf, hdr, true);
        let hdr_label = match self.edition {
            WindowsEdition::Win2000 | WindowsEdition::WinXp => "Folders",
            _ => "All Folders",
        };
        draw_text_ft(surf, hdr.x + 6, hdr.y + 4, ui_reg, ui_px, hdr_label, Rgba8::new(0, 0, 0, 255), hdr.right() - 22);
        let close_r = DwmRect::new(hdr.right() - 17, hdr.y + 3, 14, 14);
        if close_r.contains(self.mouse_x, self.mouse_y) {
            draw_bevel_3d(surf, close_r, true);
        }
        // Crisp 1px classic 'x' close glyph inside close_r
        let cx = close_r.x + 4;
        let cy_x = close_r.y + 4;
        let x_col = Rgba8::new(0, 0, 0, 255);
        for k in 0..6 {
            surf.set_pixel(cx + k, cy_x + k, x_col);
            surf.set_pixel(cx + 5 - k, cy_x + k, x_col);
        }

        // 2. TreeView client area with classic 2px sunken 3D border and pure white interior
        let tree_outer = DwmRect::new(pane.x, pane.y + hdr_h, pane.w, (pane.h - hdr_h).max(20));
        surf.fill_rect(tree_outer, Rgba8::new(255, 255, 255, 255));
        if is_xp {
            stroke_rect(surf, tree_outer, Rgba8::new(127, 157, 185, 255));
        } else {
            draw_classic_edge_sunken(surf, tree_outer, chrome_bg);
        }
        let tree = DwmRect::new(tree_outer.x + 2, tree_outer.y + 2, (tree_outer.w - 4).max(20), (tree_outer.h - 4).max(16));

        let raw_items = nav_tree_entries(self.edition);
        // Filter out items belonging to a collapsed section so tree line continuation is exact.
        let visible: Vec<&NavTreeEntry> = raw_items
            .iter()
            .filter(|entry| {
                if !entry.is_header {
                    if let Some(sec) = entry.section {
                        if exp.nav_collapsed.contains(sec) {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();

        let row_h = 18;
        let indent = 19;
        let dot_col = Rgba8::new(128, 128, 128, 255);
        let box_border = Rgba8::new(128, 128, 128, 255);
        let box_fg = Rgba8::new(0, 0, 0, 255);
        let white = Rgba8::new(255, 255, 255, 255);

        let draw_dotted_v = |surf: &mut Surface, lx: i32, y0: i32, y1: i32| {
            let y_start = y0.max(tree.y);
            let y_end = y1.min(tree.bottom());
            for py in y_start..y_end {
                if ((lx + py) & 1) == 0 {
                    surf.set_pixel(lx, py, dot_col);
                }
            }
        };
        let draw_dotted_h = |surf: &mut Surface, x0: i32, x1: i32, ly: i32| {
            if ly < tree.y || ly >= tree.bottom() {
                return;
            }
            let x_start = x0.max(tree.x);
            let x_end = x1.min(tree.right());
            for px in x_start..x_end {
                if ((px + ly) & 1) == 0 {
                    surf.set_pixel(px, ly, dot_col);
                }
            }
        };

        let mut cy = tree.y + 2;
        for (idx, entry) in visible.iter().enumerate() {
            if cy + row_h > tree.bottom() {
                break;
            }
            let d = entry.depth as i32;
            let row_cy = cy + row_h / 2;
            // Icon left X: depth 0 at tree.x + 6 (center at tree.x + 14), +19px per depth.
            let icon_x = tree.x + 6 + d * indent;

            // Draw 1px dotted #808080 vertical continuation lines for ancestor levels
            for anc in 0..d {
                let line_x = tree.x + 14 + anc * indent;
                let has_later_at_child = visible[(idx + 1)..]
                    .iter()
                    .take_while(|n| (n.depth as i32) > anc)
                    .any(|n| (n.depth as i32) == anc + 1);
                if anc + 1 == d {
                    // Direct parent vertical stem: top of row down to row_cy (and to bottom if more siblings follow)
                    let v_end = if has_later_at_child { cy + row_h } else { row_cy + 1 };
                    draw_dotted_v(surf, line_x, cy, v_end);
                    // Horizontal dotted connector from parent's vertical line to this item's icon
                    draw_dotted_h(surf, line_x, icon_x - 1, row_cy);
                } else if has_later_at_child {
                    // Continuing ancestor vertical line across full row height
                    draw_dotted_v(surf, line_x, cy, cy + row_h);
                }
            }

            // If this node is expanded and has visible children directly below, start its downward vertical stem
            // from just under its 16x16 icon down to the bottom of this row.
            let next_is_child = visible.get(idx + 1).is_some_and(|n| n.depth > entry.depth);
            if next_is_child {
                let own_stem_x = icon_x + 8;
                draw_dotted_v(surf, own_stem_x, cy + row_h - 2, cy + row_h);
            }

            // Classic NT 5.1 treeview.c 9x9 [+]/[-] box for expandable nodes (depth >= 1)
            if entry.has_children && d > 0 {
                let box_cx = tree.x + 14 + (d - 1) * indent;
                let box_r = DwmRect::new(box_cx - 4, row_cy - 4, 9, 9);
                surf.fill_rect(box_r, white);
                stroke_rect(surf, box_r, box_border);
                // Horizontal 5px minus bar
                for dx in -2..=2 {
                    surf.set_pixel(box_cx + dx, row_cy, box_fg);
                }
                let expanded = if entry.is_header {
                    entry.section.is_none_or(|sec| !exp.nav_collapsed.contains(sec))
                } else {
                    next_is_child
                };
                if !expanded {
                    // Vertical 5px plus bar
                    for dy in -2..=2 {
                        surf.set_pixel(box_cx, row_cy + dy, box_fg);
                    }
                }
            }

            if let Some(sp) = self.sprite_for_entry_icon(entry.icon) {
                blit_sprite_scaled(surf, sp, icon_x, cy + (row_h - 16) / 2, 16, 16);
            }

            let is_cur = entry.target == Some(exp.location);
            let text_x = icon_x + 19;
            let text_max_x = tree.right() - 2;
            let (tw, _, _) = measure_text_ft(ui_reg, ui_px, &entry.label);
            let label_w = (tw.ceil() as i32 + 4).min((text_max_x - text_x).max(8));
            let label_r = DwmRect::new(text_x - 2, cy + 1, label_w, row_h - 2);
            if is_cur {
                surf.fill_rect(label_r, sel_bg);
                draw_text_ft(surf, text_x, cy + 3, ui_reg, ui_px, &entry.label, white, text_max_x);
            } else {
                draw_text_ft(surf, text_x, cy + 3, ui_reg, ui_px, &entry.label, Rgba8::new(0, 0, 0, 255), text_max_x);
            }
            cy += row_h;
        }
    }

    fn draw_nav_tree_pane(&self, surf: &mut Surface, pane: DwmRect, exp: &ExplorerState, dark: bool) {
        let is_win7 = matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista);
        let nav_font = edition_ui_regular(self.edition);
        let nav_px = edition_ui_px(self.edition);
        let bg = if dark {
            Rgba8::new(28, 32, 40, 255)
        } else if is_win7 {
            Rgba8::new(241, 245, 251, 255)
        } else {
            Rgba8::new(248, 250, 253, 255)
        };
        let div = if dark { Rgba8::new(255, 255, 255, 18) } else { Rgba8::new(214, 222, 232, 255) };
        surf.fill_rect(pane, bg);
        surf.fill_rect(DwmRect::new(pane.right() - 1, pane.y, 1, pane.h), div);

        let items = nav_tree_entries(self.edition);
        let row_h = 21;
        let row_step = 21;
        let mut cy = pane.y + 4;
        for entry in items {
            if !entry.is_header {
                if let Some(sec) = entry.section {
                    if exp.nav_collapsed.contains(sec) {
                        continue;
                    }
                }
            }
            if cy + row_h > pane.bottom() - 2 {
                break;
            }
            let row = DwmRect::new(pane.x + 2, cy, pane.w - 4, row_h);
            let is_cur = entry.target == Some(exp.location)
                && entry.label != "Quick access"
                && entry.label != "Favorites"
                && entry.label != "Libraries";
            let hover = row.contains(self.mouse_x, self.mouse_y);
            if is_cur {
                let hi = if dark { Rgba8::new(76, 194, 255, 48) } else { Rgba8::new(204, 232, 255, 255) };
                fill_rounded_rect_aa(surf, row, 2.0, 2.0, 2.0, 2.0, hi);
                if is_win7 {
                    stroke_rounded_rect_aa(surf, row, 2.0, 2.0, 2.0, 2.0, Rgba8::new(132, 172, 221, 255));
                } else if dark {
                    fill_rounded_rect_aa(surf, DwmRect::new(row.x + 1, row.y + 4, 3, row.h - 8), 1.5, 1.5, 1.5, 1.5, Rgba8::new(76, 194, 255, 255));
                }
            } else if hover {
                let hi = if dark { Rgba8::new(255, 255, 255, 18) } else { Rgba8::new(229, 243, 255, 255) };
                fill_rounded_rect_aa(surf, row, 2.0, 2.0, 2.0, 2.0, hi);
            }
            // Tight 18px indentation per depth, 16x16 icon vertically centered, disclosure triangle 8px left of icon.
            let icon_x = row.x + 14 + (entry.depth as i32) * 18;
            if entry.is_header {
                let expanded = entry.section.is_none_or(|sec| !exp.nav_collapsed.contains(sec));
                draw_nav_disclosure_triangle(surf, icon_x - 8, row.y + (row_h - 6) / 2, expanded, is_win7);
            }
            if let Some(sp) = self.sprite_for_entry_icon(entry.icon) {
                blit_sprite_scaled(surf, sp, icon_x, row.y + (row_h - 16) / 2, 16, 16);
            }
            // Real Windows 7/10/11 Navigation Pane items are ALWAYS regular weight (never bold).
            let fg = if dark {
                Rgba8::new(224, 230, 240, 255)
            } else if is_win7 {
                Rgba8::new(0x1E, 0x39, 0x5B, 255)
            } else {
                Rgba8::new(0, 0, 0, 255)
            };
            let text_max_x = if entry.pinned { row.right() - 18 } else { row.right() - 4 };
            draw_text_ft(surf, icon_x + 20, row.y + (row_h - 12) / 2, nav_font, nav_px, &entry.label, fg, text_max_x);
            if entry.pinned {
                // Quick access pin glyph on right side of pinned Win10/11 rows
                let pin_r = DwmRect::new(row.right() - 16, row.y + 4, 12, 12);
                let pin_font = if self.edition == WindowsEdition::Win11 {
                    FontStyle::SegoeFluentIcons
                } else {
                    FontStyle::SegoeMdl2
                };
                draw_icon_glyph_ft_or_sdf(surf, pin_font, 0xE718, UiGlyph::ChevronRight, pin_r, 9.5, 1.1, Rgba8::new(112, 120, 134, 255));
            }
            cy += row_step;
        }
    }

    fn draw_explorer_content(
        &self,
        surf: &mut Surface,
        content: DwmRect,
        exp: &ExplorerState,
        entries: &[ExplorerEntry],
        dark: bool,
        show_capacity_bars: bool,
    ) {
        let is_classic = is_classic_edition(self.edition);
        let is_xp = self.edition == WindowsEdition::WinXp;
        let ui_reg = edition_ui_regular(self.edition);
        let ui_bold = edition_ui_bold(self.edition);
        let ui_px = edition_ui_px(self.edition);
        let chrome_bg = if self.edition == WindowsEdition::Win2000 {
            Rgba8::new(212, 208, 200, 255)
        } else {
            Rgba8::new(192, 192, 192, 255)
        };
        let classic_sel_bg = if self.edition == WindowsEdition::Win2000 {
            Rgba8::new(10, 36, 106, 255)
        } else {
            Rgba8::new(0, 0, 128, 255)
        };

        let bg = if dark { Rgba8::new(25, 29, 36, 255) } else { Rgba8::new(255, 255, 255, 255) };
        surf.fill_rect(content, bg);
        if is_classic {
            draw_classic_edge_sunken(surf, content, chrome_bg);
        }

        let text_primary = if dark {
            Rgba8::new(242, 245, 250, 255)
        } else if is_classic {
            Rgba8::new(0, 0, 0, 255)
        } else {
            Rgba8::new(22, 26, 34, 255)
        };
        let text_secondary = if dark { Rgba8::new(164, 172, 188, 255) } else { Rgba8::new(92, 100, 114, 255) };
        let header_col = if dark {
            Rgba8::new(146, 206, 255, 255)
        } else {
            Rgba8::new(30, 88, 168, 255)
        };
        let line_col = if dark { Rgba8::new(255, 255, 255, 22) } else { Rgba8::new(218, 226, 238, 255) };

        if entries.is_empty() {
            draw_text_ft(surf, content.x + 24, content.y + 24, ui_reg, ui_px, "This folder is empty.", text_secondary, content.right() - 12);
            return;
        }

        if exp.view_mode == ExplorerViewMode::Details && exp.location != ExplorerLocation::Computer && exp.location != ExplorerLocation::ControlPanel {
            if is_xp {
                // Authentic XP Luna HEADER bar (#ECE9D8 with warm #E2DECD bottom border & orange #E3914F hover accent)
                let hdr_bar = DwmRect::new(content.x, content.y, content.w, 22);
                fill_vgradient(surf, hdr_bar, Rgba8::new(250, 249, 245, 255), Rgba8::new(236, 233, 216, 255));
                surf.fill_rect(DwmRect::new(hdr_bar.x, hdr_bar.bottom() - 3, hdr_bar.w, 2), Rgba8::new(226, 222, 205, 255)); // #E2DECD
                surf.fill_rect(DwmRect::new(hdr_bar.x, hdr_bar.bottom() - 1, hdr_bar.w, 1), Rgba8::new(214, 210, 194, 255));
                let cols = [
                    ("Name", content.x, 224),
                    ("Type", content.x + 224, 156),
                    ("Size", content.x + 380, (content.w - 380).max(60)),
                ];
                for (label, cx, cw) in cols {
                    let cr = DwmRect::new(cx, hdr_bar.y, cw, hdr_bar.h);
                    if cr.contains(self.mouse_x, self.mouse_y) {
                        fill_vgradient(surf, cr, Rgba8::new(255, 255, 253, 255), Rgba8::new(250, 248, 243, 255));
                        surf.fill_rect(DwmRect::new(cr.x, cr.bottom() - 3, cr.w, 2), Rgba8::new(227, 145, 79, 255)); // #E3914F hover accent
                    }
                    draw_text_ft(surf, cr.x + 8, cr.y + 5, ui_reg, 11.0, label, Rgba8::new(16, 16, 16, 255), cr.right() - 4);
                    // Vertical column divider
                    surf.fill_rect(DwmRect::new(cr.right() - 2, cr.y + 3, 1, cr.h - 7), Rgba8::new(203, 199, 184, 255));
                    surf.fill_rect(DwmRect::new(cr.right() - 1, cr.y + 3, 1, cr.h - 7), Rgba8::new(255, 255, 255, 255));
                }
            } else if is_classic {
                // Classic Windows 95/98/ME/NT4/2000 3D raised column header buttons
                let hdr_bar = DwmRect::new(content.x + 2, content.y + 2, (content.w - 4).max(40), 20);
                surf.fill_rect(hdr_bar, chrome_bg);
                let cols = [
                    ("Name", hdr_bar.x, 220),
                    ("Type", hdr_bar.x + 220, 152),
                    ("Size", hdr_bar.x + 372, (hdr_bar.w - 372).max(56)),
                ];
                for (label, cx, cw) in cols {
                    let cr = DwmRect::new(cx, hdr_bar.y, cw, hdr_bar.h);
                    draw_classic_edge_raised(surf, cr, chrome_bg, false);
                    draw_text_ft(surf, cr.x + 6, cr.y + 4, ui_reg, ui_px, label, Rgba8::new(0, 0, 0, 255), cr.right() - 4);
                }
            } else {
                let hy = content.y + 8;
                draw_text_ft(surf, content.x + 34, hy, ui_bold, 11.5, "Name", text_secondary, content.x + 220);
                draw_text_ft(surf, content.x + 230, hy, ui_bold, 11.5, "Type", text_secondary, content.x + 380);
                draw_text_ft(surf, content.x + 390, hy, ui_bold, 11.5, "Size", text_secondary, content.right() - 8);
                surf.fill_rect(DwmRect::new(content.x + 8, hy + 18, content.w - 16, 1), line_col);
            }
            let rects = layout_explorer_entries(content, exp, entries, self.edition);
            for (idx, (entry, r)) in entries.iter().zip(rects.iter()).enumerate() {
                if r.bottom() > content.bottom() - 4 {
                    break;
                }
                let selected = exp.selected_item == Some(idx);
                let hover = r.contains(self.mouse_x, self.mouse_y);
                if selected || (hover && !is_classic) {
                    let hi = if is_classic {
                        classic_sel_bg
                    } else if is_xp {
                        if selected { Rgba8::new(49, 106, 197, 255) } else { Rgba8::new(236, 243, 254, 255) }
                    } else if dark {
                        if selected { Rgba8::new(76, 194, 255, 52) } else { Rgba8::new(255, 255, 255, 18) }
                    } else if selected {
                        Rgba8::new(204, 232, 255, 255)
                    } else {
                        Rgba8::new(229, 243, 255, 255)
                    };
                    surf.fill_rect(*r, hi);
                }
                if let Some(sp) = self.sprite_for_entry_icon(entry.icon) {
                    blit_sprite_scaled(surf, sp, r.x + 6, r.y + 3, 16, 16);
                }
                let row_fg = if (is_xp || is_classic) && selected { Rgba8::new(255, 255, 255, 255) } else { text_primary };
                let row_sub = if (is_xp || is_classic) && selected { Rgba8::new(232, 240, 255, 255) } else { text_secondary };
                draw_text_ft(surf, r.x + 28, r.y + 4, ui_reg, ui_px, &entry.label, row_fg, r.x + 220);
                draw_text_ft(surf, r.x + 224, r.y + 4, ui_reg, ui_px, entry.type_str, row_sub, r.x + 374);
                draw_text_ft(surf, r.x + 384, r.y + 4, ui_reg, ui_px, entry.size_str, row_sub, r.right() - 22);
            }
            if is_xp && content.w > 40 {
                let sb = DwmRect::new(content.right() - 17, content.y + 22, 17, (content.h - 22).max(34));
                draw_xp_luna_scrollbar_v(surf, sb, 0.0, 0.55);
            }
            return;
        }

        // Grouped tile/icon view (My Computer, Computer, This PC, Control Panel, Folders)
        let rects = layout_explorer_entries(content, exp, entries, self.edition);
        let mut last_group = "";
        for (idx, (entry, r)) in entries.iter().zip(rects.iter()).enumerate() {
            if !is_classic && !entry.group.is_empty() && entry.group != last_group {
                let gy = r.y - 20;
                if gy >= content.y + 2 && gy < content.bottom() - 16 {
                    if is_xp {
                        draw_text_ft(surf, content.x + 14, gy, ui_bold, 11.0, entry.group, Rgba8::new(0, 0, 0, 255), content.right() - 24);
                        // Iconic XP blue horizontal gradient fade line under group title
                        let line_w = (content.w - 42).max(40);
                        fill_hgradient(
                            surf,
                            DwmRect::new(content.x + 12, gy + 16, line_w, 1),
                            Rgba8::new(112, 162, 226, 255),
                            Rgba8::new(255, 255, 255, 255),
                        );
                    } else {
                        draw_text_ft(surf, content.x + 14, gy, ui_reg, ui_px, entry.group, header_col, content.right() - 12);
                        let (gw, _, _) = measure_text_ft(ui_reg, ui_px, entry.group);
                        let lx = content.x + 14 + gw.round() as i32 + 8;
                        if lx < content.right() - 14 {
                            surf.fill_rect(DwmRect::new(lx, gy + 7, content.right() - 14 - lx, 1), line_col);
                        }
                    }
                }
                last_group = entry.group;
            }
            if r.bottom() > content.bottom() - 2 {
                continue;
            }
            let selected = exp.selected_item == Some(idx);
            let hover = r.contains(self.mouse_x, self.mouse_y);

            // Classic Large Icons grid (Win95/98/ME/NT4/2000 My Computer, Folders, Control Panel) + XP Control Panel
            let is_classic_large_icons = is_classic
                || (exp.location == ExplorerLocation::ControlPanel && is_xp);
            if is_classic_large_icons {
                let icon_sz: u32 = 32;
                let sp = entry
                    .cpl_icon_key
                    .and_then(|k| self.assets.cpl_icons.get(k))
                    .or_else(|| self.sprite_for_entry_icon(entry.icon));
                if let Some(sp) = sp {
                    blit_sprite_scaled(surf, sp, r.x + (r.w - icon_sz as i32) / 2, r.y + 4, icon_sz, icon_sz);
                }
                let fpx = if is_classic { ui_px } else { 10.5 };
                let max_w = (r.w - 4) as f32;
                let words: Vec<&str> = entry.label.split_whitespace().collect();
                let mut lines: Vec<String> = Vec::new();
                let mut cur = String::new();
                for w in words {
                    let cand = if cur.is_empty() { w.to_string() } else { format!("{cur} {w}") };
                    let (cw, _, _) = measure_text_ft(ui_reg, fpx, &cand);
                    if cw <= max_w || cur.is_empty() {
                        cur = cand;
                    } else {
                        lines.push(cur);
                        cur = w.to_string();
                        if lines.len() >= 2 {
                            break;
                        }
                    }
                }
                if !cur.is_empty() && lines.len() < 2 {
                    lines.push(cur);
                }
                for (li, line) in lines.iter().enumerate() {
                    let (lw, _, _) = measure_text_ft(ui_reg, fpx, line);
                    let lx = (r.x + ((r.w as f32 - lw) * 0.5).round() as i32).max(r.x + 2);
                    let ly = r.y + 40 + (li as i32) * 13;
                    if selected {
                        let box_w = (lw.ceil() as i32 + 4).min(r.w - 2);
                        let sel_r = DwmRect::new((lx - 2).max(r.x + 1), ly - 1, box_w, 13);
                        surf.fill_rect(sel_r, if is_xp { Rgba8::new(49, 106, 197, 255) } else { classic_sel_bg });
                        draw_text_ft(surf, lx, ly, ui_reg, fpx, line, Rgba8::new(255, 255, 255, 255), r.right() - 2);
                    } else {
                        draw_text_ft(surf, lx, ly, ui_reg, fpx, line, text_primary, r.right() - 2);
                    }
                }
                continue;
            }

            if selected || hover {
                let hi = if dark {
                    if selected { Rgba8::new(76, 194, 255, 56) } else { Rgba8::new(255, 255, 255, 20) }
                } else if selected {
                    Rgba8::new(204, 232, 255, 255)
                } else {
                    Rgba8::new(229, 243, 255, 255)
                };
                fill_rounded_rect_aa(surf, *r, 4.0, 4.0, 4.0, 4.0, hi);
                if selected {
                    stroke_rounded_rect_aa(surf, *r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(76, 168, 245, 210));
                }
            }

            let icon_sz: u32 = if entry.capacity_pct.is_some() { 36 } else { 32 };
            if let Some(sp) = self.sprite_for_entry_icon(entry.icon) {
                blit_sprite_scaled(surf, sp, r.x + 8, r.y + (r.h - icon_sz as i32) / 2, icon_sz, icon_sz);
            }
            let tx = r.x + icon_sz as i32 + 14;
            let single_line = entry.capacity_pct.is_none() && entry.sublabel.is_empty();
            let label_y = if single_line { r.y + (r.h - 12) / 2 } else { r.y + 5 };
            draw_text_ft(surf, tx, label_y, ui_reg, ui_px, &entry.label, text_primary, r.right() - 6);
            if let Some(pct) = entry.capacity_pct {
                if show_capacity_bars {
                    let bar_r = DwmRect::new(tx, r.y + 22, (r.w - (tx - r.x) - 10).max(60), 10);
                    draw_capacity_bar(surf, bar_r, pct, dark);
                    draw_text_ft(surf, tx, r.y + 35, ui_reg, 10.5, &entry.sublabel, text_secondary, r.right() - 4);
                } else if !entry.sublabel.is_empty() {
                    draw_text_ft(surf, tx, r.y + 22, ui_reg, 11.0, &entry.sublabel, text_secondary, r.right() - 4);
                }
            } else if !entry.sublabel.is_empty() {
                draw_text_ft(surf, tx, r.y + 22, ui_reg, if is_xp { 10.5 } else { 11.0 }, &entry.sublabel, text_secondary, r.right() - 4);
            }
        }
        if is_xp && content.w > 40 {
            let sb = DwmRect::new(content.right() - 17, content.y, 17, content.h.max(34));
            draw_xp_luna_scrollbar_v(surf, sb, 0.0, 0.65);
        }
    }

    fn draw_progman_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        // 1. Classic Win 3.1 menubar: File  Options  Window  Help
        let mb = DwmRect::new(client.x, client.y, client.w, 22);
        surf.fill_rect(mb, Rgba8::new(255, 255, 255, 255));
        let active_menu_idx = self.popup_menu.as_ref().and_then(|m| {
            if m.source_win == Some(win.id) { m.source_menu_idx } else { None }
        });
        let pm_bold = edition_ui_bold(self.edition);
        for (idx, (label, r)) in progman_menubar_rects(client).iter().enumerate() {
            let hover = r.contains(self.mouse_x, self.mouse_y) || active_menu_idx == Some(idx);
            if hover {
                surf.fill_rect(*r, Rgba8::new(0, 0, 128, 255));
                draw_text_ft(surf, r.x + 8, r.y + 4, pm_bold, 11.0, label, Rgba8::new(255, 255, 255, 255), r.right());
            } else {
                draw_text_ft(surf, r.x + 8, r.y + 4, pm_bold, 11.0, label, Rgba8::new(0, 0, 0, 255), r.right());
            }
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 21, client.w, 1), Rgba8::new(0, 0, 0, 255));

        // 2. MDI Workspace background (light gray / white classic Win 3.1)
        let ws = DwmRect::new(client.x, client.y + 22, client.w, (client.h - 22).max(1));
        surf.fill_rect(ws, Rgba8::new(255, 255, 255, 255));

        // 3. Open MDI Child Group Window (Main / Accessories / Games / StartUp)
        let mdi = DwmRect::new(client.x + 10, client.y + 30, (client.w - 20).max(200), (client.h - 102).max(120));
        surf.fill_rect(mdi, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, mdi, Rgba8::new(0, 0, 0, 255));
        stroke_rect(surf, DwmRect::new(mdi.x + 1, mdi.y + 1, mdi.w - 2, mdi.h - 2), Rgba8::new(192, 192, 192, 255));
        stroke_rect(surf, DwmRect::new(mdi.x + 2, mdi.y + 2, mdi.w - 4, mdi.h - 4), Rgba8::new(0, 0, 0, 255));

        // MDI Child Titlebar
        let child_tb = DwmRect::new(mdi.x + 3, mdi.y + 3, mdi.w - 6, 20);
        surf.fill_rect(child_tb, Rgba8::new(0, 0, 128, 255));
        // [-] box
        let csys = DwmRect::new(child_tb.x, child_tb.y, 20, 20);
        surf.fill_rect(csys, Rgba8::new(192, 192, 192, 255));
        stroke_rect(surf, csys, Rgba8::new(0, 0, 0, 255));
        surf.fill_rect(DwmRect::new(csys.x + 4, csys.y + 9, 12, 2), Rgba8::new(0, 0, 0, 255));
        let group_title = match win.progman.active_group {
            0 => "Main",
            1 => "Accessories",
            2 => "Games",
            _ => "StartUp",
        };
        let (gw, _, _) = measure_text_ft(FontStyle::UiBold, 12.0, group_title);
        let gtx = (child_tb.x + ((child_tb.w as f32 - gw) * 0.5).round() as i32).max(csys.right() + 6);
        draw_text_ft(surf, gtx, child_tb.y + 3, FontStyle::UiBold, 12.0, group_title, Rgba8::new(255, 255, 255, 255), child_tb.right() - 42);
        // Min / Max buttons on MDI child ([▼][▲], zero ASCII 'v'/'^')
        for (i, down) in [true, false].iter().enumerate() {
            let br = DwmRect::new(child_tb.right() - 40 + (i as i32) * 20, child_tb.y, 20, 20);
            surf.fill_rect(br, Rgba8::new(192, 192, 192, 255));
            draw_bevel_3d(surf, br, true);
            draw_win31_triangle(surf, br, *down, Rgba8::new(0, 0, 0, 255));
        }

        // MDI Child Icons (tighter authentic Win3.1 spacing: ~92px horizontal, 68px vertical)
        let reg_f = edition_ui_regular(self.edition);
        let group_items = progman_group_items(win.progman.active_group);
        for (idx, item) in group_items.iter().enumerate() {
            let col = (idx % 6) as i32;
            let row = (idx / 6) as i32;
            let ix = mdi.x + 14 + col * 92;
            let iy = mdi.y + 30 + row * 68;
            if iy + 58 > mdi.bottom() - 4 {
                break;
            }
            let icon_sprite = match item.icon {
                ProgmanIcon::FileManager => self.assets.icon_file_manager.as_ref(),
                ProgmanIcon::ControlPanel => self.assets.icon_control_panel.as_ref(),
                ProgmanIcon::Printer => self.assets.icon_printer.as_ref(),
                ProgmanIcon::Clipboard => self.assets.icon_clipboard.as_ref(),
                ProgmanIcon::MsDos => self.assets.icon_msdos.as_ref(),
                ProgmanIcon::Setup => self.assets.icon_setup.as_ref(),
                ProgmanIcon::PifEdit => self.assets.icon_pifedit.as_ref(),
                ProgmanIcon::Notepad => self.assets.icon_notepad.as_ref(),
                ProgmanIcon::Calc => self.assets.icon_calc.as_ref(),
                ProgmanIcon::Paint => self.assets.icon_mspaint.as_ref(),
            };
            if let Some(sp) = icon_sprite {
                blit_sprite_scaled(surf, sp, ix + 27, iy + 2, 32, 32);
            } else {
                surf.fill_rect(DwmRect::new(ix + 27, iy + 2, 32, 32), Rgba8::new(192, 192, 192, 255));
                draw_bevel_3d(surf, DwmRect::new(ix + 27, iy + 2, 32, 32), true);
            }
            let selected = win.progman.selected_icon == Some(idx);
            let (lw, _, _) = measure_text_ft(reg_f, 11.0, item.label);
            let tx = (ix + ((86.0 - lw) * 0.5).round() as i32).max(ix);
            if selected {
                surf.fill_rect(DwmRect::new(tx - 3, iy + 36, lw.round() as i32 + 6, 15), Rgba8::new(0, 0, 128, 255));
                draw_text_ft(surf, tx, iy + 37, reg_f, 11.0, item.label, Rgba8::new(255, 255, 255, 255), ix + 90);
            } else {
                draw_text_ft(surf, tx, iy + 37, reg_f, 11.0, item.label, Rgba8::new(0, 0, 0, 255), ix + 90);
            }
        }

        // 4. Minimized Program Group icons along bottom of Program Manager
        let groups_y = client.bottom() - 62;
        for (g_idx, label) in ["Accessories", "Games", "StartUp"].iter().enumerate() {
            let gx = client.x + 18 + (g_idx as i32) * 96;
            if let Some(sp) = self.assets.icon_progman_group.as_ref() {
                blit_sprite_scaled(surf, sp, gx + 24, groups_y, 32, 32);
            }
            let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 11.5, label);
            let tx = (gx + ((80.0 - lw) * 0.5).round() as i32).max(gx);
            draw_text_ft(surf, tx, groups_y + 36, FontStyle::UiRegular, 11.5, label, Rgba8::new(0, 0, 0, 255), gx + 92);
        }
    }

    fn draw_popup_menu(&self, surf: &mut Surface) {
        let Some(ref menu) = self.popup_menu else {
            return;
        };
        if self.replay_captured_context_menu(surf) {
            return;
        }
        let mr = menu.rect();
        if menu.dark {
            draw_drop_shadow(surf, mr, 6.0, 12, 120);
            fill_rounded_rect_aa(surf, mr, 6.0, 6.0, 6.0, 6.0, Rgba8::new(40, 44, 52, 248));
            stroke_rounded_rect_aa(surf, mr, 6.0, 6.0, 6.0, 6.0, Rgba8::new(255, 255, 255, 34));
        } else if menu.rounded {
            draw_drop_shadow(surf, mr, 3.0, 10, 90);
            fill_rounded_rect_aa(surf, mr, 3.0, 3.0, 3.0, 3.0, Rgba8::new(244, 245, 247, 255));
            stroke_rounded_rect_aa(surf, mr, 3.0, 3.0, 3.0, 3.0, Rgba8::new(152, 156, 164, 255));
            // Classic Win7 left icon gutter line
            surf.fill_rect(DwmRect::new(mr.x + 26, mr.y + 3, 1, mr.h - 6), Rgba8::new(220, 224, 230, 255));
        } else {
            draw_drop_shadow(surf, mr, 0.0, 6, 70);
            surf.fill_rect(mr, Rgba8::new(255, 255, 255, 255));
            stroke_rect(surf, mr, Rgba8::new(128, 128, 128, 255));
        }

        for (idx, it) in menu.items.iter().enumerate() {
            let ir = menu.item_rect(idx);
            if it.separator {
                let sy = ir.y + ir.h / 2;
                let sep_c = if menu.dark { Rgba8::new(255, 255, 255, 26) } else { Rgba8::new(212, 214, 218, 255) };
                surf.fill_rect(DwmRect::new(ir.x + 6, sy, ir.w - 12, 1), sep_c);
                continue;
            }
            let hover = it.enabled && ir.contains(self.mouse_x, self.mouse_y);
            if hover {
                if menu.dark {
                    fill_rounded_rect_aa(surf, ir, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 28));
                } else if menu.rounded {
                    fill_rounded_rect_aa(surf, ir, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 232, 252, 255));
                    stroke_rounded_rect_aa(surf, ir, 3.0, 3.0, 3.0, 3.0, Rgba8::new(124, 174, 226, 255));
                } else {
                    surf.fill_rect(ir, Rgba8::new(49, 106, 197, 255));
                }
            }
            let fg = if !it.enabled {
                if menu.dark { Rgba8::new(112, 118, 128, 255) } else { Rgba8::new(148, 152, 158, 255) }
            } else if menu.dark {
                Rgba8::new(242, 245, 250, 255)
            } else if hover && !menu.rounded {
                Rgba8::new(255, 255, 255, 255)
            } else {
                Rgba8::new(20, 24, 30, 255)
            };
            let tx = if menu.rounded && !menu.dark { ir.x + 30 } else { ir.x + 10 };
            let menu_font = edition_ui_regular(self.edition);
            let menu_px = edition_ui_px(self.edition);
            draw_text_ft(surf, tx, ir.y + 5, menu_font, menu_px, &it.label, fg, ir.right() - 48);
            if !it.shortcut.is_empty() {
                if it.shortcut == ">" {
                    let sc = if hover && !menu.dark && !menu.rounded { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(108, 114, 126, 255) };
                    draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(ir.right() - 18, ir.y + 5, 12, 14), 9, 1.4, sc);
                } else {
                    let (sw, _, _) = measure_text_ft(menu_font, (menu_px - 1.0).max(10.0), it.shortcut);
                    let sx = (ir.right() - 8 - sw.round() as i32).max(tx + 60);
                    let sc = if hover && !menu.dark && !menu.rounded { Rgba8::new(230, 236, 248, 255) } else { Rgba8::new(128, 134, 146, 255) };
                    draw_text_ft(surf, sx, ir.y + 6, menu_font, (menu_px - 1.0).max(10.0), it.shortcut, sc, ir.right() - 4);
                }
            }
        }
    }

    fn draw_start_menu(&self, surf: &mut Surface) {
        if !self.is_start_menu_open() {
            return;
        }
        if self.replay_captured_start_menu(surf) {
            return;
        }
        let menu = self.start_menu_rect();
        let user = self.active_username();
        match self.edition {
            WindowsEdition::Win11 => {
                // Light Mica Start Menu (#F3F3F3 / #FFFFFF rounded card) matching Light Bloom desktop
                draw_drop_shadow(surf, menu, 8.0, 22, 105);
                fill_rounded_rect_aa(surf, menu, 8.0, 8.0, 8.0, 8.0, Rgba8::new(243, 243, 243, 246));
                stroke_rounded_rect_aa(surf, menu, 8.0, 8.0, 8.0, 8.0, Rgba8::new(0, 0, 0, 28));
                // White rounded Search pill
                let search = DwmRect::new(menu.x + 24, menu.y + 20, menu.w - 48, 34);
                fill_rounded_rect_aa(surf, search, 17.0, 17.0, 17.0, 17.0, Rgba8::new(255, 255, 255, 255));
                stroke_rounded_rect_aa(surf, search, 17.0, 17.0, 17.0, 17.0, Rgba8::new(0, 0, 0, 26));
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE721,
                    UiGlyph::SearchMagnifier,
                    DwmRect::new(search.x + 12, search.y + 8, 18, 18),
                    13.0,
                    1.5,
                    Rgba8::new(0, 103, 192, 255),
                );
                draw_text_ft(surf, search.x + 36, search.y + 10, FontStyle::UiRegular, 12.0, "Search for apps, settings, and documents", Rgba8::new(98, 102, 110, 255), search.right() - 10);

                // Pinned section header + All apps pill (with SDF ChevronRight, zero ASCII '>')
                draw_text_ft(surf, menu.x + 26, menu.y + 66, FontStyle::UiBold, 12.5, "Pinned", Rgba8::new(26, 26, 26, 255), menu.right() - 110);
                let all_pill = DwmRect::new(menu.right() - 96, menu.y + 62, 72, 22);
                fill_rounded_rect_aa(surf, all_pill, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 220));
                stroke_rounded_rect_aa(surf, all_pill, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 20));
                draw_text_ft(surf, all_pill.x + 10, all_pill.y + 4, FontStyle::UiRegular, 11.0, "All apps", Rgba8::new(28, 28, 28, 255), all_pill.right() - 16);
                draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE76C, UiGlyph::ChevronRight, DwmRect::new(all_pill.right() - 16, all_pill.y + 4, 12, 14), 9.0, 1.3, Rgba8::new(56, 56, 56, 255));

                // Row 1 of Pinned: start_items (4 centered icon tiles)
                for (idx, item) in self.start_items.iter().enumerate() {
                    let r = self.start_item_rect(idx);
                    if r.contains(self.mouse_x, self.mouse_y) {
                        fill_rounded_rect_aa(surf, r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(255, 255, 255, 210));
                        stroke_rounded_rect_aa(surf, r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(0, 0, 0, 14));
                    }
                    if let Some(sp) = self.sprite_for_app(item.app) {
                        blit_sprite_scaled(surf, sp, r.x + (r.w - 30) / 2, r.y + 10, 30, 30);
                    }
                    let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 11.0, item.label);
                    let tx = (r.x + ((r.w as f32 - lw) * 0.5).round() as i32).max(r.x + 2);
                    draw_text_ft(surf, tx, r.y + 46, FontStyle::UiRegular, 11.0, item.label, Rgba8::new(26, 26, 26, 255), r.right() - 2);
                }

                // Row 2 of Pinned (slots 2 & 3): Control Panel, Recycle Bin
                let cell_w = (menu.w - 48) / 4;
                for (i, (label, sp)) in [
                    ("Control Panel", self.assets.icon_control_panel.as_ref()),
                    ("Recycle Bin", self.assets.icon_recycle_bin.as_ref()),
                ].iter().enumerate() {
                    let r = DwmRect::new(menu.x + 24 + ((i + 2) as i32) * cell_w, menu.y + 170, cell_w - 6, 70);
                    if r.contains(self.mouse_x, self.mouse_y) {
                        fill_rounded_rect_aa(surf, r, 5.0, 5.0, 5.0, 5.0, Rgba8::new(255, 255, 255, 210));
                    }
                    if let Some(sp) = sp {
                        blit_sprite_scaled(surf, sp, r.x + (r.w - 30) / 2, r.y + 10, 30, 30);
                    }
                    let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 11.0, label);
                    let tx = (r.x + ((r.w as f32 - lw) * 0.5).round() as i32).max(r.x + 2);
                    draw_text_ft(surf, tx, r.y + 46, FontStyle::UiRegular, 11.0, label, Rgba8::new(26, 26, 26, 255), r.right() - 2);
                }

                // Recommended section
                draw_text_ft(surf, menu.x + 26, menu.y + 258, FontStyle::UiBold, 12.5, "Recommended", Rgba8::new(26, 26, 26, 255), menu.right() - 90);
                let rec_y = menu.y + 286;
                let hw = (menu.w - 56) / 2;
                let recs = [
                    (0, 0, "notes.txt", "Recently opened", self.assets.icon_notepad.as_ref()),
                    (1, 0, "Local Disk (C:)", "System drive", self.assets.icon_system_drive.as_ref()),
                    (0, 1, "Control Panel", "System settings", self.assets.icon_control_panel.as_ref()),
                    (1, 1, "System32", "C:\\Windows\\System32", self.assets.icon_folder.as_ref()),
                ];
                for (col, row, title, sub, sp) in recs {
                    let r = DwmRect::new(menu.x + 24 + col * (hw + 8), rec_y + row * 46, hw, 42);
                    if r.contains(self.mouse_x, self.mouse_y) {
                        fill_rounded_rect_aa(surf, r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 200));
                    }
                    if let Some(sp) = sp {
                        blit_sprite_scaled(surf, sp, r.x + 8, r.y + 9, 22, 22);
                    }
                    draw_text_ft(surf, r.x + 38, r.y + 6, FontStyle::UiRegular, 11.5, title, Rgba8::new(26, 26, 26, 255), r.right() - 4);
                    draw_text_ft(surf, r.x + 38, r.y + 22, FontStyle::UiRegular, 10.5, sub, Rgba8::new(96, 100, 108, 255), r.right() - 4);
                }

                // Bottom Light Mica User + Power footer (#EAEAEA with crisp SegoeIcons / SDF Power glyph)
                let footer = DwmRect::new(menu.x, menu.bottom() - 52, menu.w, 52);
                fill_rounded_rect_aa(surf, footer, 0.0, 0.0, 8.0, 8.0, Rgba8::new(234, 234, 234, 248));
                surf.fill_rect(DwmRect::new(footer.x, footer.y, footer.w, 1), Rgba8::new(0, 0, 0, 18));
                fill_rounded_rect_aa(surf, DwmRect::new(footer.x + 26, footer.y + 12, 28, 28), 14.0, 14.0, 14.0, 14.0, Rgba8::new(0, 103, 192, 255));
                draw_text_ft(surf, footer.x + 35, footer.y + 18, FontStyle::UiBold, 12.5, &user[..1.min(user.len())], Rgba8::new(255, 255, 255, 255), footer.x + 54);
                draw_text_ft(surf, footer.x + 64, footer.y + 19, FontStyle::UiRegular, 12.0, user, Rgba8::new(26, 26, 26, 255), footer.right() - 60);
                let pwr = DwmRect::new(footer.right() - 48, footer.y + 12, 28, 28);
                if pwr.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, pwr, 4.0, 4.0, 4.0, 4.0, Rgba8::new(0, 0, 0, 14));
                }
                draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE7E8, UiGlyph::Power, pwr, 16.0, 1.5, Rgba8::new(26, 26, 26, 255));
                return;
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                draw_drop_shadow(surf, menu, 0.0, 16, 120);
                fill_rect_alpha(surf, menu, Rgba8::new(28, 32, 40, 246));
                stroke_rect(surf, menu, Rgba8::new(72, 82, 98, 180));
                // Left 48px icon rail with real Segoe MDL2 / SDF icons (NO empty circle 'O'!)
                let rail = DwmRect::new(menu.x, menu.y, 48, menu.h);
                fill_rect_alpha(surf, rail, Rgba8::new(22, 25, 32, 248));
                // Hamburger lines at top
                for i in 0..3 {
                    surf.fill_rect(DwmRect::new(rail.x + 15, rail.y + 16 + i * 5, 18, 2), Rgba8::new(228, 232, 240, 255));
                }
                // User / Documents / Settings / Power on bottom of rail
                let user_r = DwmRect::new(rail.x + 12, rail.bottom() - 144, 24, 24);
                fill_rounded_rect_aa(surf, user_r, 12.0, 12.0, 12.0, 12.0, Rgba8::new(0, 120, 215, 255));
                draw_text_ft(surf, user_r.x + 8, user_r.y + 5, FontStyle::UiBold, 12.0, &user[..1.min(user.len())], Rgba8::new(255, 255, 255, 255), user_r.right());
                if let Some(sp) = self.assets.icon_folder.as_ref() {
                    blit_sprite_scaled(surf, sp, rail.x + 15, rail.bottom() - 108, 18, 18);
                }
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeMdl2,
                    0xE713,
                    UiGlyph::SettingsGear,
                    DwmRect::new(rail.x + 12, rail.bottom() - 74, 24, 24),
                    16.0,
                    1.4,
                    Rgba8::new(232, 236, 244, 255),
                );
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeMdl2,
                    0xE7E8,
                    UiGlyph::Power,
                    DwmRect::new(rail.x + 12, rail.bottom() - 38, 24, 24),
                    16.0,
                    1.5,
                    Rgba8::new(232, 236, 244, 255),
                );

                // Middle alphabetical app list
                draw_text_ft(surf, menu.x + 58, menu.y + 14, FontStyle::UiBold, 12.5, "Recently added", Rgba8::new(204, 212, 224, 255), menu.x + 250);
                for (idx, item) in self.start_items.iter().enumerate() {
                    let r = self.start_item_rect(idx);
                    if r.contains(self.mouse_x, self.mouse_y) {
                        fill_rect_alpha(surf, r, Rgba8::new(255, 255, 255, 28));
                    }
                    if let Some(sp) = self.sprite_for_app(item.app) {
                        blit_sprite_scaled(surf, sp, r.x + 8, r.y + 8, 24, 24);
                    }
                    draw_text_ft(surf, r.x + 40, r.y + 12, FontStyle::UiRegular, 12.5, item.label, Rgba8::new(244, 246, 250, 255), r.right() - 6);
                }

                // Right Live Tiles grid
                let tx = menu.x + 266;
                draw_text_ft(surf, tx, menu.y + 14, FontStyle::UiBold, 12.5, "Productivity", Rgba8::new(204, 212, 224, 255), menu.right() - 12);
                let tiles: [(DwmRect, Rgba8, &str, Option<&RgbaSprite>); 5] = [
                    (DwmRect::new(tx, menu.y + 44, 114, 92), Rgba8::new(0, 120, 215, 255), "File Explorer", self.assets.icon_explorer.as_ref()),
                    (DwmRect::new(tx + 120, menu.y + 44, 114, 92), Rgba8::new(42, 82, 138, 255), "Command Prompt", self.assets.icon_cmd.as_ref()),
                    (DwmRect::new(tx, menu.y + 142, 114, 92), Rgba8::new(16, 124, 16, 255), "Notepad", self.assets.icon_notepad.as_ref()),
                    (DwmRect::new(tx + 120, menu.y + 142, 114, 92), Rgba8::new(116, 77, 169, 255), "Control Panel", self.assets.icon_control_panel.as_ref()),
                    (DwmRect::new(tx, menu.y + 240, 234, 82), Rgba8::new(0, 99, 177, 255), "Task Manager", self.assets.icon_taskmgr.as_ref()),
                ];
                for (tr, bg, label, sp) in tiles {
                    surf.fill_rect(tr, bg);
                    if tr.contains(self.mouse_x, self.mouse_y) {
                        stroke_rect(surf, tr, Rgba8::new(255, 255, 255, 220));
                    }
                    if let Some(sp) = sp {
                        blit_sprite_scaled(surf, sp, tr.x + (tr.w - 32) / 2, tr.y + 16, 32, 32);
                    }
                    draw_text_ft(surf, tr.x + 10, tr.bottom() - 22, FontStyle::UiRegular, 11.5, label, Rgba8::new(255, 255, 255, 255), tr.right() - 8);
                }
                return;
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                draw_drop_shadow(surf, menu, 7.0, 18, 118);
                fill_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(24, 48, 82, 242));
                // Crisp 1px inner Aero glass highlight + 1px dark outer hairline
                let inner_menu = DwmRect::new(menu.x + 1, menu.y + 1, (menu.w - 2).max(1), (menu.h - 1).max(1));
                stroke_rounded_rect_aa(surf, inner_menu, 6.0, 6.0, 0.0, 0.0, Rgba8::new(196, 230, 255, 195));
                stroke_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(18, 38, 66, 230));
                // White left column
                let left_col = DwmRect::new(menu.x + 8, menu.y + 8, 232, menu.h - 48);
                fill_rounded_rect_aa(surf, left_col, 4.0, 4.0, 4.0, 4.0, Rgba8::new(252, 253, 255, 255));
                stroke_rounded_rect_aa(surf, left_col, 4.0, 4.0, 4.0, 4.0, Rgba8::new(150, 172, 198, 255));

                // Live Search results OR All Programs tree OR default Pinned/MFU list
                if !self.start_search_query.is_empty() {
                    let matches = self.win7_start_search_matches();
                    let hdr = format!("Programs ({})", matches.len());
                    draw_text_ft(surf, left_col.x + 10, left_col.y + 6, FontStyle::UiBold, 11.0, &hdr, Rgba8::new(30, 86, 152, 255), left_col.right() - 8);
                    surf.fill_rect(DwmRect::new(left_col.x + 8, left_col.y + 22, left_col.w - 16, 1), Rgba8::new(214, 222, 232, 255));
                    for (idx, (label, app)) in matches.iter().enumerate() {
                        let r = DwmRect::new(left_col.x + 4, left_col.y + 26 + (idx as i32) * 32, left_col.w - 8, 28);
                        if r.bottom() > left_col.bottom() - 34 {
                            break;
                        }
                        let hov = r.contains(self.mouse_x, self.mouse_y);
                        if hov {
                            fill_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 232, 252, 255));
                            stroke_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(124, 174, 226, 255));
                        }
                        if let Some(sp) = self.sprite_for_app(*app) {
                            blit_sprite_scaled(surf, sp, r.x + 6, r.y + 4, 20, 20);
                        }
                        draw_text_ft(surf, r.x + 32, r.y + 7, FontStyle::UiRegular, 11.5, label, Rgba8::new(20, 24, 32, 255), r.right() - 4);
                    }
                    if matches.is_empty() {
                        draw_text_ft(surf, left_col.x + 12, left_col.y + 36, FontStyle::UiRegular, 11.5, "No items match your search.", Rgba8::new(104, 114, 128, 255), left_col.right() - 8);
                    }
                } else if self.start_all_programs {
                    let all_progs = Self::win7_all_programs_entries();
                    for (idx, (label, app_opt)) in all_progs.iter().enumerate() {
                        let r = DwmRect::new(left_col.x + 4, left_col.y + 8 + (idx as i32) * 26, left_col.w - 8, 24);
                        if r.bottom() > left_col.bottom() - 34 {
                            break;
                        }
                        let hov = r.contains(self.mouse_x, self.mouse_y);
                        if hov {
                            fill_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 232, 252, 255));
                            stroke_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(124, 174, 226, 255));
                        }
                        let sp = match app_opt {
                            Some(app) => self.sprite_for_app(*app),
                            None => self.assets.icon_folder.as_ref(),
                        };
                        if let Some(sp) = sp {
                            blit_sprite_scaled(surf, sp, r.x + 6, r.y + 4, 16, 16);
                        }
                        draw_text_ft(surf, r.x + 28, r.y + 5, FontStyle::UiRegular, 11.5, label, Rgba8::new(20, 24, 32, 255), r.right() - 6);
                    }
                }

                // All Programs / Back bar at bottom of white column
                surf.fill_rect(DwmRect::new(left_col.x + 8, left_col.bottom() - 32, left_col.w - 16, 1), Rgba8::new(214, 222, 232, 255));
                let ap_bar = DwmRect::new(left_col.x + 4, left_col.bottom() - 30, left_col.w - 8, 26);
                if ap_bar.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, ap_bar, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 232, 252, 255));
                    stroke_rounded_rect_aa(surf, ap_bar, 3.0, 3.0, 3.0, 3.0, Rgba8::new(124, 174, 226, 255));
                }
                let (ap_glyph, ap_label) = if self.start_all_programs {
                    (UiGlyph::BackArrow, "Back")
                } else {
                    (UiGlyph::ChevronRight, "All Programs")
                };
                draw_ui_glyph_centered(surf, ap_glyph, DwmRect::new(left_col.x + 12, left_col.bottom() - 25, 12, 14), 10, 1.6, Rgba8::new(24, 32, 46, 255));
                draw_text_ft(surf, left_col.x + 28, left_col.bottom() - 24, FontStyle::UiBold, 12.0, ap_label, Rgba8::new(24, 32, 46, 255), left_col.right() - 8);

                // Search programs and files box (with live query display)
                let sb = DwmRect::new(menu.x + 10, menu.bottom() - 32, 228, 24);
                surf.fill_rect(sb, Rgba8::new(255, 255, 255, 255));
                stroke_rect(surf, sb, Rgba8::new(112, 146, 184, 255));
                if self.start_search_query.is_empty() {
                    draw_text_ft(surf, sb.x + 8, sb.y + 5, FontStyle::UiRegular, 11.5, "Search programs and files", Rgba8::new(110, 120, 134, 255), sb.right() - 22);
                } else {
                    let q = format!("{}|", self.start_search_query);
                    draw_text_ft(surf, sb.x + 8, sb.y + 5, FontStyle::UiRegular, 11.5, &q, Rgba8::new(16, 22, 30, 255), sb.right() - 22);
                }
                draw_ui_glyph_centered(surf, UiGlyph::SearchMagnifier, DwmRect::new(sb.right() - 22, sb.y + 4, 16, 16), 12, 1.4, Rgba8::new(66, 118, 186, 255));

                // Right translucent Aero column: 56x56 glossy Aero user avatar frame straddling top edge
                let rx = menu.x + 248;
                let rw = menu.w - 256;
                let av = DwmRect::new(rx + (rw - 56) / 2, (menu.y - 24).max(4), 56, 56);
                draw_win7_user_avatar_frame(surf, av);

                let right_places = [
                    (40, user),
                    (66, "Documents"),
                    (92, "Pictures"),
                    (118, "Music"),
                    (144, "Games"),
                    (178, "Computer"),
                    (212, "Control Panel"),
                    (238, "Devices and Printers"),
                    (264, "Default Programs"),
                    (290, "Help and Support"),
                ];
                surf.fill_rect(DwmRect::new(rx + 4, menu.y + 172, rw - 8, 1), Rgba8::new(255, 255, 255, 48));
                surf.fill_rect(DwmRect::new(rx + 4, menu.y + 206, rw - 8, 1), Rgba8::new(255, 255, 255, 48));
                for (dy, label) in right_places {
                    let pr = DwmRect::new(rx, menu.y + dy, rw, 24);
                    if pr.contains(self.mouse_x, self.mouse_y) {
                        fill_rounded_rect_aa(surf, pr, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 42));
                        stroke_rounded_rect_aa(surf, pr, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 110));
                    }
                    draw_text_shadow_ft(surf, pr.x + 8, pr.y + 5, FontStyle::UiRegular, 12.0, label, Rgba8::new(244, 248, 255, 255), Rgba8::new(0, 0, 0, 150), pr.right() - 4);
                }

                // [Shut down | ▸] split button
                let sd_btn = DwmRect::new(rx + 6, menu.bottom() - 32, rw - 12, 24);
                let sd_stops = [
                    (0.0, Rgba8::new(92, 134, 184, 230)),
                    (0.48, Rgba8::new(56, 98, 148, 230)),
                    (0.52, Rgba8::new(36, 74, 124, 235)),
                    (1.0, Rgba8::new(48, 88, 138, 235)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, sd_btn, 3.0, 3.0, 3.0, 3.0, &sd_stops);
                stroke_rounded_rect_aa(surf, sd_btn, 3.0, 3.0, 3.0, 3.0, Rgba8::new(196, 224, 252, 210));
                draw_text_shadow_ft(surf, sd_btn.x + 12, sd_btn.y + 5, FontStyle::UiRegular, 11.5, "Shut down", Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 150), sd_btn.right() - 22);
                surf.fill_rect(DwmRect::new(sd_btn.right() - 20, sd_btn.y + 2, 1, sd_btn.h - 4), Rgba8::new(196, 224, 252, 160));
                draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(sd_btn.right() - 18, sd_btn.y + 4, 14, 16), 9, 1.5, Rgba8::new(255, 255, 255, 255));

                // Open [Shut down | ▸] split button flyout menu
                if self.start_shutdown_flyout {
                    let flyout = DwmRect::new(menu.right() - 12, menu.bottom() - 156, 134, 148);
                    draw_drop_shadow(surf, flyout, 3.0, 10, 110);
                    fill_rounded_rect_aa(surf, flyout, 3.0, 3.0, 3.0, 3.0, Rgba8::new(244, 247, 252, 252));
                    stroke_rounded_rect_aa(surf, flyout, 3.0, 3.0, 3.0, 3.0, Rgba8::new(112, 138, 168, 255));
                    let power_items: [(i32, &str); 5] = [
                        (6, "Switch user"),
                        (32, "Log off"),
                        (58, "Lock"),
                        (92, "Restart"),
                        (118, "Sleep"),
                    ];
                    surf.fill_rect(DwmRect::new(flyout.x + 8, flyout.y + 86, flyout.w - 16, 1), Rgba8::new(208, 216, 226, 255));
                    for (dy, label) in power_items {
                        let ir = DwmRect::new(flyout.x + 4, flyout.y + dy, flyout.w - 8, 24);
                        if ir.contains(self.mouse_x, self.mouse_y) {
                            fill_rounded_rect_aa(surf, ir, 2.0, 2.0, 2.0, 2.0, Rgba8::new(212, 232, 252, 255));
                            stroke_rounded_rect_aa(surf, ir, 2.0, 2.0, 2.0, 2.0, Rgba8::new(124, 174, 226, 255));
                        }
                        draw_text_ft(surf, ir.x + 12, ir.y + 5, FontStyle::UiRegular, 11.5, label, Rgba8::new(20, 24, 32, 255), ir.right() - 6);
                    }
                }
            }
            WindowsEdition::WinXp => {
                let xp_reg = edition_ui_regular(self.edition);
                let xp_bold = edition_ui_bold(self.edition);
                let luna_real = real_xp_luna_sprites();
                draw_drop_shadow(surf, menu, 6.0, 14, 96);
                let has_real_hdr = luna_real.and_then(|lr| lr.start_user_panel.as_ref()).is_some();
                if has_real_hdr {
                    surf.fill_rect(
                        DwmRect::new(menu.x, menu.y + 54, menu.w, (menu.h - 54).max(0)),
                        Rgba8::new(211, 229, 250, 255),
                    );
                } else {
                    fill_rounded_rect_aa(surf, menu, 6.0, 6.0, 0.0, 0.0, Rgba8::new(211, 229, 250, 255));
                }

                // Glossy blue 54px User Header: prefer real NT 5.1 startuserpanel.bmp
                let hdr_rect = DwmRect::new(menu.x, menu.y, menu.w, 54);
                if let Some(sp) = luna_real.and_then(|lr| lr.start_user_panel.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (59, 60, 12, 12), hdr_rect);
                } else {
                    let header_stops = [
                        (0.00, Rgba8::new(29, 86, 200, 255)),
                        (0.14, Rgba8::new(66, 130, 230, 255)),
                        (0.45, Rgba8::new(42, 114, 224, 255)),
                        (0.85, Rgba8::new(29, 86, 200, 255)),
                        (1.00, Rgba8::new(22, 72, 178, 255)),
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, hdr_rect, 6.0, 6.0, 0.0, 0.0, &header_stops);
                }

                // 46x46 framed user avatar (using real usertilebackground.bmp / startpanelusertileoutline.bmp when present)
                let av = DwmRect::new(menu.x + 8, menu.y + 4, 46, 46);
                if let Some(sp) = luna_real.and_then(|lr| lr.start_user_tile_bg.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (6, 10, 6, 10), av);
                } else {
                    fill_rounded_rect_aa(surf, av, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 245));
                }
                let av_inner = DwmRect::new(av.x + 4, av.y + 4, av.w - 8, av.h - 8);
                let av_stops = [
                    (0.00, Rgba8::new(152, 204, 255, 255)),
                    (0.50, Rgba8::new(92, 162, 244, 255)),
                    (1.00, Rgba8::new(52, 118, 212, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, av_inner, 3.0, 3.0, 3.0, 3.0, &av_stops);
                if let Some(sp) = luna_real.and_then(|lr| lr.start_user_tile_outline.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (5, 5, 5, 5), av);
                } else {
                    stroke_rounded_rect_aa(surf, av, 4.0, 4.0, 4.0, 4.0, Rgba8::new(16, 56, 140, 200));
                }
                draw_text_shadow_ft(
                    surf,
                    av.x + 17,
                    av.y + 13,
                    xp_bold,
                    19.0,
                    &user[..1.min(user.len())],
                    Rgba8::new(255, 255, 255, 255),
                    Rgba8::new(18, 54, 130, 180),
                    av.right(),
                );
                draw_text_shadow_ft(
                    surf,
                    menu.x + 64,
                    menu.y + 18,
                    xp_bold,
                    14.5,
                    user,
                    Rgba8::new(255, 255, 255, 255),
                    Rgba8::new(9, 66, 139, 220),
                    menu.right() - 12,
                );

                // Orange/gold accent strip directly beneath the 54px header
                fill_hgradient(
                    surf,
                    DwmRect::new(menu.x + 2, menu.y + 54, (menu.w - 4) / 2, 2),
                    Rgba8::new(224, 136, 42, 255),
                    Rgba8::new(248, 186, 86, 255),
                );
                fill_hgradient(
                    surf,
                    DwmRect::new(menu.x + 2 + (menu.w - 4) / 2, menu.y + 54, (menu.w - 4) - (menu.w - 4) / 2, 2),
                    Rgba8::new(248, 186, 86, 255),
                    Rgba8::new(224, 136, 42, 255),
                );

                // Left column (190px, #FFFFFF) & Right column (190px, #D3E5FA): prefer real MFU & Places BMPs
                let footer_h = 42;
                let body_h = menu.h - 56 - footer_h;
                let left_col = DwmRect::new(menu.x + 2, menu.y + 56, 188, body_h);
                if let Some(sp) = luna_real.and_then(|lr| lr.start_mfu_bg.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (2, 153, 3, 0), DwmRect::new(menu.x, menu.y + 56, 190, body_h));
                } else {
                    surf.fill_rect(left_col, Rgba8::new(255, 255, 255, 255));
                }
                if let Some(sp) = luna_real.and_then(|lr| lr.start_places_bg.as_ref()) {
                    blit_sprite_strip_9slice(
                        surf,
                        sp,
                        0,
                        1,
                        (172, 7, 3, 1),
                        DwmRect::new(menu.x + 190, menu.y + 56, menu.w - 190, body_h),
                    );
                } else {
                    surf.fill_rect(DwmRect::new(menu.x + 190, menu.y + 56, 1, body_h), Rgba8::new(149, 189, 238, 255));
                }
                // Pinned / MFU horizontal fade separator after first 2 pinned apps
                let pin_sep_y = menu.y + 62 + 2 * 38 + 3;
                fill_hgradient(surf, DwmRect::new(left_col.x + 10, pin_sep_y, (left_col.w - 20) / 2, 1), Rgba8::new(255, 255, 255, 255), Rgba8::new(211, 211, 218, 255));
                fill_hgradient(surf, DwmRect::new(left_col.x + 10 + (left_col.w - 20) / 2, pin_sep_y, (left_col.w - 20) / 2, 1), Rgba8::new(211, 211, 218, 255), Rgba8::new(255, 255, 255, 255));

                // All Programs bar at bottom of white column
                let ap_sep_y = left_col.bottom() - 32;
                fill_hgradient(surf, DwmRect::new(left_col.x + 10, ap_sep_y, (left_col.w - 20) / 2, 1), Rgba8::new(255, 255, 255, 255), Rgba8::new(211, 211, 218, 255));
                fill_hgradient(surf, DwmRect::new(left_col.x + 10 + (left_col.w - 20) / 2, ap_sep_y, (left_col.w - 20) / 2, 1), Rgba8::new(211, 211, 218, 255), Rgba8::new(255, 255, 255, 255));
                let ap_row = DwmRect::new(left_col.x + 4, left_col.bottom() - 28, left_col.w - 8, 24);
                let ap_hover = ap_row.contains(self.mouse_x, self.mouse_y);
                if ap_hover {
                    surf.fill_rect(ap_row, Rgba8::new(49, 106, 197, 255));
                }
                draw_text_ft(
                    surf,
                    left_col.x + 42,
                    ap_row.y + 6,
                    xp_bold,
                    11.0,
                    "All Programs",
                    if ap_hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(24, 24, 24, 255) },
                    left_col.right() - 34,
                );
                let more_arrow = if ap_hover {
                    luna_real.and_then(|lr| lr.start_more_prog_arrow_hot.as_ref().or(lr.start_more_prog_arrow.as_ref()))
                } else {
                    luna_real.and_then(|lr| lr.start_more_prog_arrow.as_ref())
                };
                if let Some(sp) = more_arrow {
                    blit_sprite_scaled(surf, sp, left_col.right() - 28, ap_row.y, sp.width, sp.height);
                } else {
                    let ap_circ = DwmRect::new(left_col.right() - 30, ap_row.y + 3, 18, 18);
                    let ap_stops = [
                        (0.00, Rgba8::new(112, 206, 102, 255)),
                        (0.45, Rgba8::new(56, 168, 56, 255)),
                        (1.00, Rgba8::new(34, 128, 34, 255)),
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, ap_circ, 9.0, 9.0, 9.0, 9.0, &ap_stops);
                    stroke_rounded_rect_aa(surf, ap_circ, 9.0, 9.0, 9.0, 9.0, Rgba8::new(26, 98, 26, 220));
                    draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, ap_circ, 10, 1.8, Rgba8::new(255, 255, 255, 255));
                }

                // Right column (190px, #D3E5FA)
                let rx = menu.x + 194;
                let rw = menu.w - 198;
                let xp_places: [(i32, &str, bool, bool, Option<&RgbaSprite>); 11] = [
                    (62, "My Documents", true, false, self.assets.icon_user_folder.as_ref().or(self.assets.icon_folder.as_ref())),
                    (86, "My Recent Documents", true, true, self.assets.icon_folder.as_ref()),
                    (110, "My Pictures", true, false, self.assets.icon_folder.as_ref()),
                    (134, "My Music", true, false, self.assets.icon_folder.as_ref()),
                    (158, "My Computer", true, false, self.assets.icon_computer.as_ref()),
                    (192, "Control Panel", false, false, self.assets.icon_control_panel.as_ref()),
                    (216, "Set Program Access and Defaults", false, false, self.assets.icon_control_panel.as_ref()),
                    (240, "Printers and Faxes", false, false, self.assets.icon_printer.as_ref().or(self.assets.icon_control_panel.as_ref())),
                    (274, "Help and Support", false, false, None),
                    (298, "Search", false, false, None),
                    (322, "Run...", false, false, self.assets.icon_cmd.as_ref()),
                ];
                surf.fill_rect(DwmRect::new(rx + 4, menu.y + 186, rw - 10, 1), Rgba8::new(149, 189, 238, 255));
                surf.fill_rect(DwmRect::new(rx + 4, menu.y + 268, rw - 10, 1), Rgba8::new(149, 189, 238, 255));
                for (dy, label, bold, has_arrow, sp) in xp_places {
                    let pr = DwmRect::new(rx, menu.y + dy, rw, 23);
                    let hover = pr.contains(self.mouse_x, self.mouse_y);
                    if hover {
                        surf.fill_rect(pr, Rgba8::new(49, 106, 197, 255));
                    }
                    if label == "Search" {
                        let ic = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(34, 86, 168, 255) };
                        draw_ui_glyph_centered(surf, UiGlyph::SearchMagnifier, DwmRect::new(pr.x + 5, pr.y + 4, 15, 15), 12, 1.5, ic);
                    } else if label == "Help and Support" {
                        let badge = DwmRect::new(pr.x + 5, pr.y + 4, 15, 15);
                        fill_rounded_rect_aa(surf, badge, 7.5, 7.5, 7.5, 7.5, Rgba8::new(42, 148, 56, 255));
                        draw_text_ft(surf, badge.x + 4, badge.y + 1, xp_bold, 10.5, "?", Rgba8::new(255, 255, 255, 255), badge.right());
                    } else if let Some(sp) = sp {
                        blit_sprite_scaled(surf, sp, pr.x + 5, pr.y + 3, 16, 16);
                    }
                    let fg = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(10, 36, 106, 255) };
                    let st = if bold { xp_bold } else { xp_reg };
                    let item_px = if label.len() > 24 { 9.5 } else { 10.5 };
                    let max_x = if has_arrow { pr.right() - 16 } else { pr.right() - 4 };
                    draw_text_ft(surf, pr.x + 25, pr.y + 6, st, item_px, label, fg, max_x);
                    if has_arrow {
                        draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(pr.right() - 14, pr.y + 5, 10, 12), 8, 1.4, fg);
                    }
                }

                // Footer (42px): prefer real NT 5.1 startpanellogoffbackground.bmp
                let ftr = DwmRect::new(menu.x, menu.bottom() - footer_h, menu.w, footer_h);
                if let Some(sp) = luna_real.and_then(|lr| lr.start_logoff_bg.as_ref()) {
                    blit_sprite_strip_9slice(surf, sp, 0, 1, (49, 47, 0, 38), ftr);
                } else {
                    let ftr_stops = [
                        (0.00, Rgba8::new(58, 117, 227, 255)),
                        (0.20, Rgba8::new(48, 108, 220, 255)),
                        (0.82, Rgba8::new(29, 86, 200, 255)),
                        (1.00, Rgba8::new(22, 70, 174, 255)),
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, ftr, 0.0, 0.0, 0.0, 0.0, &ftr_stops);
                    surf.fill_rect(DwmRect::new(ftr.x + 1, ftr.y, ftr.w - 2, 1), Rgba8::new(22, 70, 168, 255));
                    surf.fill_rect(DwmRect::new(ftr.x + 1, ftr.y + 1, ftr.w - 2, 1), Rgba8::new(98, 152, 246, 200));
                }

                let logoff_r = DwmRect::new(ftr.right() - 242, ftr.y + 9, 24, 24);
                if let Some(sp) = self.assets.icon_logoff.as_ref() {
                    blit_sprite_scaled(surf, sp, logoff_r.x, logoff_r.y, 24, 24);
                } else {
                    let amber_stops = [
                        (0.00, Rgba8::new(252, 212, 92, 255)),
                        (0.50, Rgba8::new(236, 170, 32, 255)),
                        (1.00, Rgba8::new(196, 126, 16, 255)),
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, logoff_r, 4.0, 4.0, 4.0, 4.0, &amber_stops);
                    stroke_rounded_rect_aa(surf, logoff_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 220));
                    draw_ui_glyph_centered(surf, UiGlyph::Lock, logoff_r, 14, 1.5, Rgba8::new(255, 255, 255, 255));
                }
                draw_text_shadow_ft(surf, ftr.right() - 212, ftr.y + 15, xp_reg, 11.0, "Log Off", Rgba8::new(255, 255, 255, 255), Rgba8::new(12, 42, 110, 190), ftr.right() - 156);

                let shutdown_r = DwmRect::new(ftr.right() - 154, ftr.y + 9, 24, 24);
                if let Some(sp) = self.assets.icon_shutdown.as_ref() {
                    blit_sprite_scaled(surf, sp, shutdown_r.x, shutdown_r.y, 24, 24);
                } else {
                    let red_stops = [
                        (0.00, Rgba8::new(246, 126, 98, 255)),
                        (0.50, Rgba8::new(222, 62, 34, 255)),
                        (1.00, Rgba8::new(178, 34, 16, 255)),
                    ];
                    fill_rounded_multistop_vgrad_aa(surf, shutdown_r, 4.0, 4.0, 4.0, 4.0, &red_stops);
                    stroke_rounded_rect_aa(surf, shutdown_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 220));
                    draw_ui_glyph_centered(surf, UiGlyph::Power, shutdown_r, 14, 1.6, Rgba8::new(255, 255, 255, 255));
                }
                draw_text_shadow_ft(surf, ftr.right() - 124, ftr.y + 15, xp_reg, 11.0, "Turn Off Computer", Rgba8::new(255, 255, 255, 255), Rgba8::new(12, 42, 110, 190), ftr.right() - 6);

                if luna_real.and_then(|lr| lr.start_user_panel.as_ref()).is_none() {
                    let inner_xp = DwmRect::new(menu.x + 1, menu.y + 1, (menu.w - 2).max(1), (menu.h - 1).max(1));
                    stroke_rounded_rect_aa(surf, inner_xp, 5.0, 5.0, 0.0, 0.0, Rgba8::new(112, 168, 248, 180));
                    stroke_rounded_rect_aa(surf, menu, 6.0, 6.0, 0.0, 0.0, Rgba8::new(16, 62, 162, 255));
                }
            }
            _ => {
                // Classic Windows 95 / 98 / ME / NT4 / 2000 single-column Start Menu with vertical banner
                if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
                    draw_drop_shadow(surf, menu, 0.0, 6, 64);
                }
                let face = if matches!(self.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
                    Rgba8::new(212, 208, 200, 255)
                } else {
                    Rgba8::new(192, 192, 192, 255)
                };
                surf.fill_rect(menu, face);
                draw_bevel_3d(surf, menu, true);
                let banner = DwmRect::new(menu.x + 3, menu.y + 3, 22, menu.h - 6);
                let (b_top, b_bot, banner_text) = match self.edition {
                    WindowsEdition::Win95 => (Rgba8::new(128, 128, 128, 255), Rgba8::new(128, 128, 128, 255), "Windows 95"),
                    WindowsEdition::Win98 => (Rgba8::new(0, 0, 128, 255), Rgba8::new(16, 132, 208, 255), "Windows 98"),
                    WindowsEdition::WinMe => (Rgba8::new(0, 0, 128, 255), Rgba8::new(16, 132, 208, 255), "Windows Me"),
                    WindowsEdition::WinNt4 => (Rgba8::new(128, 128, 128, 255), Rgba8::new(128, 128, 128, 255), "Windows NT 4.0"),
                    _ => (Rgba8::new(10, 36, 106, 255), Rgba8::new(80, 136, 208, 255), "Windows 2000 Professional"),
                };
                fill_vgradient(surf, banner, b_top, b_bot);
                draw_vertical_banner_text(surf, banner, banner_text, edition_ui_bold(self.edition), 13.5, Rgba8::new(255, 255, 255, 255));

                // Control Panel + Run... rows below start_items + etched divider + Shut Down row
                let reg_f = edition_ui_regular(self.edition);
                let cpl_r = DwmRect::new(menu.x + 28, menu.y + 216, menu.w - 34, 30);
                let cpl_hover = cpl_r.contains(self.mouse_x, self.mouse_y);
                if cpl_hover {
                    surf.fill_rect(cpl_r, Rgba8::new(10, 36, 106, 255));
                }
                if let Some(sp) = self.assets.icon_control_panel.as_ref() {
                    blit_sprite_scaled(surf, sp, cpl_r.x + 6, cpl_r.y + 3, 24, 24);
                }
                draw_text_ft(
                    surf,
                    cpl_r.x + 36,
                    cpl_r.y + 9,
                    reg_f,
                    11.5,
                    "Control Panel",
                    if cpl_hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) },
                    cpl_r.right() - 6,
                );

                let run_r = DwmRect::new(menu.x + 28, menu.y + 248, menu.w - 34, 30);
                let run_hover = run_r.contains(self.mouse_x, self.mouse_y);
                if run_hover {
                    surf.fill_rect(run_r, Rgba8::new(10, 36, 106, 255));
                }
                if let Some(sp) = self.assets.icon_cmd.as_ref() {
                    blit_sprite_scaled(surf, sp, run_r.x + 6, run_r.y + 3, 24, 24);
                }
                draw_text_ft(
                    surf,
                    run_r.x + 36,
                    run_r.y + 9,
                    reg_f,
                    11.5,
                    "Run...",
                    if run_hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(0, 0, 0, 255) },
                    run_r.right() - 6,
                );

                // Etched separator above Shut Down...
                surf.fill_rect(DwmRect::new(menu.x + 28, menu.y + 284, menu.w - 34, 1), Rgba8::new(128, 128, 128, 255));
                surf.fill_rect(DwmRect::new(menu.x + 28, menu.y + 285, menu.w - 34, 1), Rgba8::new(255, 255, 255, 255));

                let sd_r = DwmRect::new(menu.x + 28, menu.y + 292, menu.w - 34, 34);
                if let Some(sp) = self.assets.icon_shutdown.as_ref() {
                    blit_sprite_scaled(surf, sp, sd_r.x + 6, sd_r.y + 5, 24, 24);
                }
                draw_text_ft(surf, sd_r.x + 36, sd_r.y + 11, reg_f, 11.5, "Shut Down...", Rgba8::new(0, 0, 0, 255), sd_r.right() - 6);
            }
        }

        // Left-column pinned items for XP, Win7 (when not in All Programs or Search), and Classic
        if matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista)
            && (self.start_all_programs || !self.start_search_query.is_empty())
        {
            return;
        }
        let is_classic_menu = matches!(
            self.edition,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        );
        for (idx, item) in self.start_items.iter().enumerate() {
            let r = self.start_item_rect(idx);
            let hover = r.contains(self.mouse_x, self.mouse_y);
            if hover {
                if is_classic_menu {
                    surf.fill_rect(r, Rgba8::new(10, 36, 106, 255));
                } else {
                    fill_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(49, 106, 197, 255));
                }
            }
            if let Some(sp) = self.sprite_for_app(item.app) {
                blit_sprite_scaled(surf, sp, r.x + 6, r.y + (r.h - 24) / 2, 24, 24);
            }
            let text_col = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(20, 24, 32, 255) };
            let sub_col = if hover { Rgba8::new(212, 226, 248, 255) } else { Rgba8::new(92, 102, 118, 255) };
            if is_classic_menu {
                draw_text_ft(surf, r.x + 36, r.y + 10, edition_ui_regular(self.edition), 11.5, item.label, text_col, r.right() - 6);
            } else {
                draw_text_ft(surf, r.x + 36, r.y + 5, edition_ui_bold(self.edition), 11.5, item.label, text_col, r.right() - 6);
                if r.h >= 36 {
                    draw_text_ft(surf, r.x + 36, r.y + 20, edition_ui_regular(self.edition), 10.0, item.subtitle, sub_col, r.right() - 6);
                }
            }
        }
    }

    fn draw_cursor(&self, surf: &mut Surface) {
        const ARROW: [&str; 14] = [
            "X             ",
            "XX            ",
            "X.X           ",
            "X..X          ",
            "X...X         ",
            "X....X        ",
            "X.....X       ",
            "X......X      ",
            "X.......X     ",
            "X....XXXXX    ",
            "X..X..X       ",
            "X.X X..X      ",
            "XX   X..X     ",
            "      XX      ",
        ];
        for (dy, row) in ARROW.iter().enumerate() {
            for (dx, ch) in row.chars().enumerate() {
                match ch {
                    'X' => surf.set_pixel(self.mouse_x + dx as i32, self.mouse_y + dy as i32, Rgba8::new(0, 0, 0, 255)),
                    '.' => surf.set_pixel(self.mouse_x + dx as i32, self.mouse_y + dy as i32, Rgba8::new(255, 255, 255, 255)),
                    _ => {}
                }
            }
        }
    }
}

impl Engine for NativeWinEngine {
    fn name(&self) -> &'static str {
        "Windows Native"
    }

    fn set_host_cursor_active(&mut self, active: bool) {
        NativeWinEngine::set_host_cursor_active(self, active);
    }

    fn run(&mut self, _n: u64) -> RunStats {
        self.ticks = self.ticks.saturating_add(1);
        for w in &mut self.windows {
            if let Some(pm) = w.perfmon.as_mut() {
                pm.push_live_sample();
            }
        }
        RunStats { instructions: 0, elapsed: Duration::from_micros(1), halted: true }
    }

    fn run_until(&mut self, _deadline: Instant) -> RunStats {
        self.ticks = self.ticks.saturating_add(1);
        for w in &mut self.windows {
            if let Some(pm) = w.perfmon.as_mut() {
                pm.push_live_sample();
            }
        }
        RunStats { instructions: 0, elapsed: Duration::from_micros(1), halted: true }
    }

    fn key(&mut self, scancode: u8) {
        let released = (scancode & 0x80) != 0;
        let code = scancode & 0x7F;
        if code == 0x2A || code == 0x36 {
            self.shift_down = !released;
            return;
        }
        if code == 0x38 {
            if !released {
                if !self.alt_down {
                    self.alt_used_combo = false;
                }
                self.alt_down = true;
            } else {
                self.alt_down = false;
                if self.alt_tab_active {
                    self.alt_tab_active = false;
                    if !self.windows.is_empty() {
                        let mru_idx = self.alt_tab_idx.min(self.windows.len() - 1);
                        let target_id = self.windows[self.windows.len() - 1 - mru_idx].id;
                        self.focus_window(target_id);
                    }
                } else if !self.alt_used_combo
                    && matches!(self.edition, WindowsEdition::Win7 | WindowsEdition::WinVista)
                {
                    if let Some(fid) = self.focused_win {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == fid && w.app == NativeAppKind::Explorer) {
                            w.explorer.show_menu_bar = !w.explorer.show_menu_bar;
                        }
                    }
                }
                self.alt_used_combo = false;
            }
            return;
        }
        if code == 0x5B || code == 0x5C {
            self.win_down = !released;
            return;
        }
        if released {
            return;
        }
        if self.alt_down {
            self.alt_used_combo = true;
        }
        // Explorer keyboard shortcuts: Alt+Left (Back), Alt+Right (Forward), Alt+Up (Up), Backspace, F5 (Refresh)
        if !self.is_start_menu_open() {
            if let Some(fid) = self.focused_win {
                let is_explorer = self.windows.iter().any(|w| w.id == fid && w.app == NativeAppKind::Explorer);
                if is_explorer {
                    let user = self.active_username().to_string();
                    let ed = self.edition;
                    if self.alt_down && code == 0x4B {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == fid) {
                            if w.explorer.go_back() {
                                w.title = w.explorer.location.display_title(ed, &user);
                            }
                        }
                        return;
                    }
                    if self.alt_down && code == 0x4D {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == fid) {
                            if w.explorer.go_forward() {
                                w.title = w.explorer.location.display_title(ed, &user);
                            }
                        }
                        return;
                    }
                    if self.alt_down && code == 0x48 {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == fid) {
                            if w.explorer.go_up() {
                                w.title = w.explorer.location.display_title(ed, &user);
                            }
                        }
                        return;
                    }
                    if !self.alt_down && code == 0x0E {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == fid) {
                            if w.explorer.go_back() {
                                w.title = w.explorer.location.display_title(ed, &user);
                            }
                        }
                        return;
                    }
                    if code == 0x3F {
                        if let Some(w) = self.windows.iter_mut().find(|w| w.id == fid) {
                            w.explorer.selected_item = None;
                        }
                        return;
                    }
                }
            }
        }
        // Alt+Tab live task switcher
        if code == 0x0F && self.alt_down && !self.windows.is_empty() {
            if !self.alt_tab_active {
                self.alt_tab_active = true;
                self.alt_tab_idx = if self.windows.len() > 1 { 1 } else { 0 };
            } else {
                self.alt_tab_idx = (self.alt_tab_idx + 1) % self.windows.len();
            }
            return;
        }
        // Win+R opens authentic Run dialog
        if code == 0x13 && self.win_down {
            self.open_app(NativeAppKind::RunDialog);
            return;
        }
        if code == 0x01 {
            if self.alt_tab_active {
                self.alt_tab_active = false;
            } else if self.snap_layouts_win.is_some() {
                self.snap_layouts_win = None;
                self.snap_layouts_hover = None;
            } else if self.clock_flyout_open
                || self.volume_flyout_open
                || self.network_flyout_open
                || self.tray_overflow_open
            {
                self.close_all_tray_flyouts();
            } else if self.popup_menu.is_some() {
                self.popup_menu = None;
            } else if self.is_start_menu_open() {
                self.set_start_menu_open(false);
            } else if let Some(fid) = self.focused_win {
                let is_dialog = self
                    .windows
                    .iter()
                    .find(|w| w.id == fid)
                    .is_some_and(|w| matches!(w.app, NativeAppKind::RunDialog | NativeAppKind::AboutWindows));
                if is_dialog {
                    self.close_window(fid);
                }
            }
            return;
        }
        if let Some(ch) = scancode_to_char(code, self.shift_down) {
            self.handle_char_input(ch);
        }
    }

    fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
        let nx = (self.mouse_x + dx).clamp(0, self.width as i32 - 1);
        let ny = (self.mouse_y + dy).clamp(0, self.height as i32 - 1);
        self.mouse_abs(nx, ny, buttons);
    }

    fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
        self.mouse_x = x.clamp(0, self.width as i32 - 1);
        self.mouse_y = y.clamp(0, self.height as i32 - 1);

        if let ShellHost::Modern { tray, .. } = &mut self.shell {
            let _ = tray.pointer_move(self.mouse_x, self.mouse_y);
            let _ = matches!(tray.hit_test(self.mouse_x, self.mouse_y), TrayHitTarget::StartButton);
        }

        let left_now = (buttons & 1) != 0;
        let left_prev = (self.prev_buttons & 1) != 0;
        let right_now = (buttons & 2) != 0;
        let right_prev = (self.prev_buttons & 2) != 0;

        if right_now && !right_prev {
            // Right-click inside MS Paint sets background color or draws with background color.
            let paint_hit = self
                .windows
                .iter()
                .rev()
                .find(|w| !w.minimized && w.app == NativeAppKind::Paint && w.bounds.contains(self.mouse_x, self.mouse_y))
                .map(|w| (w.id, w.bounds));
            if let Some((wid, bounds)) = paint_hit {
                let (_, _, _, client, _) = self.window_layout(bounds);
                if client.contains(self.mouse_x, self.mouse_y) {
                    self.focus_window(wid);
                    self.handle_paint_down(wid, client, self.mouse_x, self.mouse_y, true);
                } else {
                    self.handle_right_down(self.mouse_x, self.mouse_y);
                }
            } else {
                self.handle_right_down(self.mouse_x, self.mouse_y);
            }
        } else if left_now && !left_prev {
            self.handle_left_down(self.mouse_x, self.mouse_y);
        } else if (left_now && left_prev) || (right_now && right_prev) {
            if let Some((win_id, is_right)) = self.paint_drag {
                let bounds_opt = self.windows.iter().find(|w| w.id == win_id).map(|w| w.bounds);
                if let Some(bounds) = bounds_opt {
                    let (_, _, _, client, _) = self.window_layout(bounds);
                    let modern = matches!(
                        self.edition,
                        WindowsEdition::WinVista
                            | WindowsEdition::Win7
                            | WindowsEdition::Win8
                            | WindowsEdition::Win81
                            | WindowsEdition::Win10
                            | WindowsEdition::Win11
                    );
                    let (_, canvas_rect, _, _) = paint_layout(client, modern);
                    let cx = self.mouse_x - canvas_rect.x;
                    let cy = self.mouse_y - canvas_rect.y;
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.paint.move_stroke(cx, cy, is_right);
                    }
                }
            } else if left_now && left_prev {
                if let Some((win_id, mut ox, oy)) = self.drag_win {
                    let work_h = (self.height as i32 - self.taskbar_height()).max(120);
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        // Dragging away from a snapped/maximized window restores pre-snap bounds!
                        if let Some(orig) = w.pre_snap_bounds {
                            if (self.mouse_x - ox - w.bounds.x).abs() > 4 || (self.mouse_y - oy - w.bounds.y).abs() > 4 {
                                w.bounds.w = orig.w;
                                w.bounds.h = orig.h;
                                w.pre_snap_bounds = None;
                                ox = ox.clamp(24, (orig.w - 48).max(24));
                                self.drag_win = Some((win_id, ox, oy));
                            }
                        }
                        w.bounds.x = (self.mouse_x - ox).clamp(0, (self.width as i32 - w.bounds.w).max(0));
                        w.bounds.y = (self.mouse_y - oy).clamp(0, (work_h - 32).max(0));
                    }
                    self.snap_preview_rect = self.snap_target_for_cursor(self.mouse_x, self.mouse_y);
                }
            }
        } else if (!left_now && left_prev) || (!right_now && right_prev) {
            if let Some((win_id, _, _)) = self.drag_win.take() {
                if let Some(target) = self.snap_preview_rect.take() {
                    if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                        w.pre_snap_bounds.get_or_insert(w.bounds);
                        w.bounds = target;
                    }
                }
            }
            self.snap_preview_rect = None;
            if let Some((win_id, is_right)) = self.paint_drag.take() {
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.paint.end_stroke(is_right);
                }
            }
        } else if !left_now && !right_now && self.edition == WindowsEdition::Win11 && self.drag_win.is_none() {
            // Win 11 Snap Layouts: hovering over a window's Maximize button opens the 6-grid flyout
            let top_max = self
                .windows
                .iter()
                .rev()
                .find(|w| !w.minimized)
                .map(|w| (w.id, self.window_layout(w.bounds).1));
            if let Some((wid, max_btn)) = top_max {
                if max_btn.contains(self.mouse_x, self.mouse_y) {
                    self.snap_layouts_win = Some(wid);
                    self.snap_layouts_hover = None;
                } else if self.snap_layouts_win == Some(wid) {
                    let (popup, slots) = snap_layouts_geometry(self.width, self.height, max_btn.right(), max_btn.bottom());
                    let bridge = DwmRect::new(
                        popup.x,
                        max_btn.y,
                        popup.w.max(max_btn.right() - popup.x),
                        popup.bottom() - max_btn.y,
                    );
                    if popup.contains(self.mouse_x, self.mouse_y) {
                        self.snap_layouts_hover = slots
                            .into_iter()
                            .find(|(_, _, sr)| sr.contains(self.mouse_x, self.mouse_y))
                            .map(|(k, z, _)| (k, z));
                    } else if bridge.contains(self.mouse_x, self.mouse_y) {
                        self.snap_layouts_hover = None;
                    } else {
                        self.snap_layouts_win = None;
                        self.snap_layouts_hover = None;
                    }
                } else {
                    self.snap_layouts_win = None;
                    self.snap_layouts_hover = None;
                }
            } else {
                self.snap_layouts_win = None;
                self.snap_layouts_hover = None;
            }
        }

        self.prev_buttons = buttons;
    }

    fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
        if self.wallpaper_dirty || self.wallpaper.width != self.width || self.wallpaper.height != self.height {
            self.wallpaper = build_wallpaper(self.edition, self.width, self.height, &self.assets);
            self.wallpaper_dirty = false;
        }
        let mut frame = self.wallpaper.clone();
        self.draw_desktop_icons(&mut frame);
        self.draw_windows(&mut frame);
        if let Some(snap_r) = self.snap_preview_rect {
            render_snap_preview_overlay(&mut frame, self.edition, snap_r, 0.88);
        }
        if self.edition == WindowsEdition::Win11 {
            if let Some(wid) = self.snap_layouts_win {
                if let Some(bounds) = self.windows.iter().find(|w| w.id == wid && !w.minimized).map(|w| w.bounds) {
                    let (_, max_btn, _, _, _) = self.window_layout(bounds);
                    let (hl, hz) = match self.snap_layouts_hover {
                        Some((k, z)) => (Some(k), Some(z)),
                        None => (None, None),
                    };
                    let _ = render_snap_layouts_flyout(&mut frame, true, max_btn.right(), max_btn.bottom(), hl, hz);
                }
            }
        }
        self.draw_taskbar(&mut frame);
        self.draw_start_menu(&mut frame);
        let work_h = (self.height as i32 - self.taskbar_height()).max(120);
        let ui_font = edition_ui_regular(self.edition);
        let ui_bold = edition_ui_bold(self.edition);
        let flyout_era = match self.edition {
            WindowsEdition::Win11 => FlyoutEra::Win11,
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => FlyoutEra::Win10,
            WindowsEdition::Win7 | WindowsEdition::WinVista => FlyoutEra::Win7,
            WindowsEdition::WinXp => FlyoutEra::WinXp,
            _ => FlyoutEra::Classic,
        };
        let is_light_flyout = matches!(self.edition, WindowsEdition::Win11);
        let mut draw_flyout_text = |buf: &mut [u8],
                                    bw: usize,
                                    bh: usize,
                                    x: i32,
                                    y: i32,
                                    px: f32,
                                    style: FlyoutFontStyle,
                                    rgba: [u8; 4],
                                    max_x: i32,
                                    text: &str| {
            let f = match style {
                FlyoutFontStyle::Bold | FlyoutFontStyle::Semibold => ui_bold,
                FlyoutFontStyle::Regular | FlyoutFontStyle::Light => ui_font,
            };
            draw_text_ft_rgba_slice(
                buf,
                bw as u32,
                bh as u32,
                x,
                y,
                f,
                px,
                text,
                Rgba8::new(rgba[0], rgba[1], rgba[2], rgba[3]),
                max_x,
            );
        };
        if self.clock_flyout_open {
            let (year, month, day, hour, min, sec) = live_datetime_parts();
            let state = ClockCalendarState {
                today_year: year,
                today_month: month as u8,
                today_day: day as u8,
                view_year: year,
                view_month: month as u8,
                selected_day: None,
                hour: hour as u8,
                minute: min as u8,
                second: sec as u8,
                settings_hovered: false,
                light_theme: is_light_flyout,
            };
            let fw = frame.width as usize;
            let fh = frame.height as usize;
            let _ = render_clock_calendar_flyout(
                &mut frame.pixels,
                fw,
                fh,
                flyout_era,
                self.width as i32 - 8,
                work_h,
                &state,
                Some(&mut draw_flyout_text),
            );
        }
        if self.volume_flyout_open {
            let state = VolumeFlyoutState {
                volume: self.volume_pct,
                muted: self.volume_muted,
                light_theme: is_light_flyout,
                ..VolumeFlyoutState::default()
            };
            let fw = frame.width as usize;
            let fh = frame.height as usize;
            let vol_r = self.taskbar_volume_rect();
            let anchor_x = if vol_r.w > 0 { vol_r.right() + 24 } else { self.width as i32 - 8 };
            let _ = render_volume_flyout(
                &mut frame.pixels,
                fw,
                fh,
                flyout_era,
                anchor_x,
                work_h,
                &state,
                Some(&mut draw_flyout_text),
            );
        }
        if self.network_flyout_open {
            let state = NetworkFlyoutState {
                light_theme: is_light_flyout,
                ..NetworkFlyoutState::default()
            };
            let fw = frame.width as usize;
            let fh = frame.height as usize;
            let net_r = self.taskbar_network_rect();
            let anchor_x = if net_r.w > 0 { net_r.right() + 48 } else { self.width as i32 - 8 };
            let _ = render_network_flyout(
                &mut frame.pixels,
                fw,
                fh,
                flyout_era,
                anchor_x,
                work_h,
                &state,
                Some(&mut draw_flyout_text),
            );
        }
        if self.tray_overflow_open {
            let state = TrayOverflowState {
                light_theme: is_light_flyout,
                ..TrayOverflowState::default()
            };
            let fw = frame.width as usize;
            let fh = frame.height as usize;
            let chev_r = self.taskbar_chevron_rect();
            let chev_cx = if chev_r.w > 0 {
                chev_r.x + chev_r.w / 2
            } else {
                self.width as i32 - 168
            };
            let _ = render_tray_overflow_flyout(
                &mut frame.pixels,
                fw,
                fh,
                flyout_era,
                chev_cx,
                work_h,
                &state,
                Some(&mut draw_flyout_text),
            );
        }
        self.draw_popup_menu(&mut frame);
        if self.alt_tab_active && !self.windows.is_empty() {
            let accent = match self.edition {
                WindowsEdition::Win11 => WIN11_ACCENT_BLUE,
                WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => WIN10_ACCENT_BLUE,
                WindowsEdition::Win7 | WindowsEdition::WinVista => WIN7_AERO_BLUE,
                _ => Rgba8::new(0, 84, 227, 255),
            };
            let items: Vec<AltTabItem> = self
                .windows
                .iter()
                .rev()
                .map(|w| {
                    let mut item = AltTabItem::new(&w.title, accent);
                    item.is_minimized = w.minimized;
                    item
                })
                .collect();
            let _ = render_alt_tab_overlay(
                &mut frame,
                self.edition,
                self.width as i32,
                self.height as i32,
                &items,
                self.alt_tab_idx,
                |s, x, y, px, txt, col, max_x| draw_text_ft(s, x, y, ui_font, px, txt, col, max_x),
            );
        }
        if !self.host_cursor_active {
            self.draw_cursor(&mut frame);
        }

        let pixel_count = (self.width as usize) * (self.height as usize);
        out.clear();
        out.reserve(pixel_count);
        for chunk in frame.pixels.chunks_exact(4) {
            out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], 0xFF]));
        }

        // If a real-VM CapturedUiAtlas is loaded for this edition & resolution, replay
        // localized Windows-rendered hover/tooltip sprites (e.g. start_hover, tray_clock_hover).
        if !self.is_start_menu_open()
            && self.popup_menu.is_none()
            && !self.clock_flyout_open
            && !self.volume_flyout_open
            && !self.network_flyout_open
            && !self.tray_overflow_open
            && !self.alt_tab_active
        {
            if let Some(ref atlas) = self.captured_atlas {
                if atlas.manifest.width == self.width && atlas.manifest.height == self.height {
                    if let Some(state_name) = atlas.state_for_hover(self.mouse_x, self.mouse_y) {
                        if let Some(st) = atlas.manifest.states.get(state_name) {
                            if st.changed_pixels >= 20 && st.patch_rect[2] <= 260 && st.patch_rect[3] <= 180 {
                                atlas.replay_state(state_name, out, self.width, self.height);
                            }
                        }
                    }
                }
            }
        }
        (self.width, self.height)
    }

    fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
        let w = (width.clamp(320, 3840) & !1).max(320);
        let h = (height.clamp(240, 2160) & !1).max(240);
        if w == self.width && h == self.height {
            return (w, h);
        }
        let was_open = self.is_start_menu_open();
        self.width = w;
        self.height = h;
        self.wallpaper_dirty = true;
        match &mut self.shell {
            ShellHost::Modern { tray, start, desktop } => {
                let ed = tray.edition;
                *tray = ShellTrayHost::new(ed, w as i32, h as i32, 96);
                start.update_geometry(w as i32, h as i32, tray.taskbar_height(), tray.start_rect(), 96);
                desktop.update_work_area(w as i32, h as i32, tray.taskbar_height(), 96);
            }
            ShellHost::Classic { host } => {
                host.handle_display_change(w as i32, h as i32);
            }
        }
        self.set_start_menu_open(was_open);
        let work_h = (h as i32 - self.taskbar_height()).max(160);
        for win in &mut self.windows {
            win.bounds.w = win.bounds.w.min(w as i32 - 16).max(240);
            win.bounds.h = win.bounds.h.min(work_h - 16).max(140);
            win.bounds.x = win.bounds.x.clamp(0, (w as i32 - win.bounds.w).max(0));
            win.bounds.y = win.bounds.y.clamp(0, (work_h - win.bounds.h).max(0));
        }
        self.mouse_x = self.mouse_x.clamp(0, w as i32 - 1);
        self.mouse_y = self.mouse_y.clamp(0, h as i32 - 1);
        (w, h)
    }

    fn cpu_state(&mut self) -> CpuState {
        CpuState::default()
    }

    fn text_screen(&mut self) -> String {
        String::new()
    }

    fn save(&mut self) -> Option<Vec<u8>> {
        None
    }

    fn load(&mut self, _vds: &[u8]) -> Result<(), String> {
        Err("native engine does not use VDS1 x86 snapshots".into())
    }

    fn extra_stats(&mut self) -> String {
        let reg_ok = self.registry.key_exists(r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        let _ = (&self.objects, &self.scm, &self.kernel);
        format!(
            "edition={} boot={:.2}ms native_procs={} real_ms_exes={} native_dlls={} registry_ready={}",
            self.edition.display_name(),
            self.boot_elapsed.as_secs_f64() * 1e3,
            self.session.native_launches(),
            self.session.real_exe_fallbacks(),
            self.session.dll_registry().dll_count(),
            reg_ok
        )
    }

    fn profile_probe(&mut self) -> EngineProfileProbe {
        let guest_modules = self
            .session
            .processes()
            .iter()
            .map(|p| (p.executable_name.clone(), format!("PID {}", p.pid), 1.0))
            .collect();
        EngineProfileProbe {
            rip: 0,
            cr3: 0,
            cpl: 3,
            is_protected: true,
            is_64bit: true,
            guest_ram_mb: 0.0,
            svga_enabled: true,
            jit_enabled: false,
            disk_ops: 0,
            disk_irq_pending: false,
            net_ops: 0,
            audio_active: false,
            guest_modules,
        }
    }
}

/// Builds the wallpaper surface, preferring the real extracted Windows wallpaper when available.
fn build_wallpaper(edition: WindowsEdition, width: u32, height: u32, assets: &WindowsAssetPack) -> Surface {
    if let Some(ref wp) = assets.wallpaper {
        let scaled = wp.resize_cover(width, height);
        return Surface { width: scaled.width, height: scaled.height, pixels: scaled.pixels };
    }
    match edition {
        WindowsEdition::Win31 => Surface::new(width, height, Rgba8::new(192, 192, 192, 255)),
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => {
            Surface::new(width, height, Rgba8::new(0, 128, 128, 255))
        }
        WindowsEdition::Win2000 | WindowsEdition::WinMe => Surface::new(width, height, Rgba8::new(58, 110, 165, 255)),
        WindowsEdition::WinVista | WindowsEdition::Win7 => Surface::win7_harmony_wallpaper(width, height),
        _ => Surface::new(width, height, Rgba8::new(16, 46, 92, 255)),
    }
}

// ---------------------------------------------------------------------------
// Sprite blitting and anti-aliased SDF drawing primitives
// ---------------------------------------------------------------------------

/// Blits a cropped sub-rectangle of `sp` scaled into `(dx, dy, dw, dh)` on `surf`,
/// keying out opaque black DIB background pixels (`r <= 10 && g <= 10 && b <= 10`).
#[allow(clippy::too_many_arguments)]
fn blit_sprite_subrect_colorkey_black(
    surf: &mut Surface,
    sp: &RgbaSprite,
    src_x: u32,
    src_y: u32,
    src_w: u32,
    src_h: u32,
    dx: i32,
    dy: i32,
    dw: u32,
    dh: u32,
) {
    if src_w == 0 || src_h == 0 || dw == 0 || dh == 0 || src_x + src_w > sp.width || src_y + src_h > sp.height {
        return;
    }
    let mut sub = vec![0u8; (src_w as usize) * (src_h as usize) * 4];
    for sy in 0..src_h {
        let s_off = (((src_y + sy) * sp.width + src_x) * 4) as usize;
        let d_off = ((sy * src_w) * 4) as usize;
        for sx in 0..src_w as usize {
            let so = s_off + sx * 4;
            let do_ = d_off + sx * 4;
            let (r, g, b, a) = (sp.pixels[so], sp.pixels[so + 1], sp.pixels[so + 2], sp.pixels[so + 3]);
            if r <= 10 && g <= 10 && b <= 10 {
                sub[do_..do_ + 4].copy_from_slice(&[0, 0, 0, 0]);
            } else {
                sub[do_..do_ + 4].copy_from_slice(&[r, g, b, a]);
            }
        }
    }
    if let Some(crop) = RgbaSprite::new(src_w, src_h, sub) {
        blit_sprite_scaled(surf, &crop, dx, dy, dw, dh);
    }
}

/// Draws a crisp pixel-exact Windows 3.1 filled caption triangle (`down == true` for [▼], `false` for [▲]).
fn draw_win31_triangle(surf: &mut Surface, r: DwmRect, down: bool, col: Rgba8) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    for row in 0..5 {
        let half_w = if down { 4 - row } else { row };
        let y = cy - 2 + row;
        for x in (cx - half_w)..=(cx + half_w) {
            surf.set_pixel(x, y, col);
        }
    }
}

/// Returns current UTC `(year, month, day, hour24, minute, second)` via Howard Hinnant's civil-from-days.
fn live_datetime_parts() -> (i32, u8, u8, u8, u8, u8) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let sod = (secs % 86_400) as u32;
    let hour24 = (sod / 3_600) as u8;
    let minute = ((sod % 3_600) / 60) as u8;
    let second = (sod % 60) as u8;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u8;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u8;
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
    (year, m, d, hour24, minute, second)
}

/// Formats the current wall-clock time and date (`"H:MM AM/PM"`, `"M/D/YYYY"`) for the taskbar tray.
fn live_clock_strings() -> (String, String) {
    let (year, m, d, hour24, minute, _) = live_datetime_parts();
    let (hour12, ampm) = match hour24 {
        0 => (12, "AM"),
        1..=11 => (hour24, "AM"),
        12 => (12, "PM"),
        _ => (hour24 - 12, "PM"),
    };
    (format!("{hour12}:{minute:02} {ampm}"), format!("{m}/{d}/{year}"))
}

fn snap_layouts_geometry(
    surf_w: u32,
    surf_h: u32,
    anchor_x: i32,
    anchor_y: i32,
) -> (DwmRect, Vec<(SnapLayoutKind, usize, DwmRect)>) {
    const COLS: i32 = 3;
    const ROWS: i32 = 2;
    const THUMB_W: i32 = 88;
    const THUMB_H: i32 = 54;
    const GAP: i32 = 12;
    const PAD: i32 = 12;
    const INNER_GAP: i32 = 4;

    let popup_w = PAD * 2 + COLS * THUMB_W + (COLS - 1) * GAP;
    let popup_h = PAD * 2 + ROWS * THUMB_H + (ROWS - 1) * GAP;
    let max_x = (surf_w as i32 - popup_w - 4).max(0);
    let max_y = (surf_h as i32 - popup_h - 4).max(0);
    let px = (anchor_x - popup_w).clamp(4.min(max_x), max_x);
    let py = (anchor_y + 4).clamp(4.min(max_y), max_y);
    let popup = DwmRect::new(px, py, popup_w, popup_h);

    let mut slots = Vec::with_capacity(18);
    for (idx, &kind) in SnapLayoutKind::ALL.iter().enumerate() {
        let col = (idx as i32) % COLS;
        let row = (idx as i32) / COLS;
        let gx = popup.x + PAD + col * (THUMB_W + GAP);
        let gy = popup.y + PAD + row * (THUMB_H + GAP);
        let fx_bounds = FxRect::new(gx, gy, THUMB_W, THUMB_H);
        for (slot_idx, raw) in layout_slot_rects(kind, fx_bounds).into_iter().enumerate() {
            let sr = DwmRect::new(
                raw.x + INNER_GAP / 2,
                raw.y + INNER_GAP / 2,
                (raw.width - INNER_GAP).max(4),
                (raw.height - INNER_GAP).max(4),
            );
            slots.push((kind, slot_idx, sr));
        }
    }
    (popup, slots)
}

fn run_dialog_button_rects(client: DwmRect) -> (DwmRect, DwmRect, DwmRect) {
    let by = client.bottom() - 34;
    let bw = 74;
    let bh = 24;
    let browse = DwmRect::new(client.right() - 14 - bw, by, bw, bh);
    let cancel = DwmRect::new(browse.x - 8 - bw, by, bw, bh);
    let ok = DwmRect::new(cancel.x - 8 - bw, by, bw, bh);
    (ok, cancel, browse)
}

fn about_windows_ok_rect(client: DwmRect) -> DwmRect {
    DwmRect::new(client.right() - 16 - 78, client.bottom() - 34, 78, 24)
}

struct MsDosExecEntry {
    name: &'static str,
    app: NativeAppKind,
    explorer_loc: Option<ExplorerLocation>,
}

fn msdos_exec_entries() -> &'static [MsDosExecEntry] {
    const ENTRIES: &[MsDosExecEntry] = &[
        MsDosExecEntry { name: "CALC.EXE", app: NativeAppKind::Calculator, explorer_loc: None },
        MsDosExecEntry { name: "NOTEPAD.EXE", app: NativeAppKind::Notepad, explorer_loc: None },
        MsDosExecEntry { name: "PAINT.EXE", app: NativeAppKind::Paint, explorer_loc: None },
        MsDosExecEntry { name: "CMD.EXE", app: NativeAppKind::CmdPrompt, explorer_loc: None },
        MsDosExecEntry { name: "CONTROL.EXE", app: NativeAppKind::Explorer, explorer_loc: Some(ExplorerLocation::ControlPanel) },
        MsDosExecEntry { name: "TASKMGR.EXE", app: NativeAppKind::TaskManager, explorer_loc: None },
        MsDosExecEntry { name: "WINVER.EXE", app: NativeAppKind::AboutWindows, explorer_loc: None },
        MsDosExecEntry { name: "RUN.EXE", app: NativeAppKind::RunDialog, explorer_loc: None },
        MsDosExecEntry { name: "WIN.INI", app: NativeAppKind::Notepad, explorer_loc: None },
        MsDosExecEntry { name: "SYSTEM.INI", app: NativeAppKind::Notepad, explorer_loc: None },
        MsDosExecEntry { name: "README.TXT", app: NativeAppKind::Notepad, explorer_loc: None },
    ];
    ENTRIES
}

fn winver_details(edition: WindowsEdition, sub: ClassicSubEdition) -> (&'static str, &'static str, &'static str) {
    match sub {
        ClassicSubEdition::Win101 => (
            "Microsoft Windows 1.01",
            "Version 1.01 (Build 101)",
            "Copyright (C) 1985 Microsoft Corp.",
        ),
        ClassicSubEdition::Win203 => (
            "Microsoft Windows 2.03",
            "Version 2.03 (Build 203)",
            "Copyright (C) 1987 Microsoft Corp.",
        ),
        ClassicSubEdition::Win30 => (
            "Microsoft Windows 3.0",
            "Version 3.0 (386 Enhanced Mode)",
            "Copyright (C) 1985-1990 Microsoft Corp.",
        ),
        ClassicSubEdition::None => match edition {
            WindowsEdition::Win31 => (
                "Microsoft Windows 3.1",
                "Version 3.1 (386 Enhanced Mode)",
                "Copyright (C) 1985-1992 Microsoft Corp.",
            ),
            WindowsEdition::Win95 => (
                "Microsoft Windows 95",
                "Version 4.00.950",
                "Copyright (C) 1981-1995 Microsoft Corp.",
            ),
            WindowsEdition::Win98 => (
                "Microsoft Windows 98",
                "Version 4.10.2222 A (Second Edition)",
                "Copyright (C) 1981-1999 Microsoft Corp.",
            ),
            WindowsEdition::WinMe => (
                "Microsoft Windows Me",
                "Version 4.90.3000",
                "Copyright (C) 1981-2000 Microsoft Corp.",
            ),
            WindowsEdition::WinNt4 => (
                "Microsoft Windows NT 4.0",
                "Version 4.0 (Build 1381: Service Pack 6)",
                "Copyright (C) 1985-1996 Microsoft Corp.",
            ),
            WindowsEdition::Win2000 => (
                "Microsoft Windows 2000",
                "Version 5.0 (Build 2195: Service Pack 4)",
                "Copyright (C) 1981-2000 Microsoft Corp.",
            ),
            WindowsEdition::WinXp => (
                "Microsoft Windows XP",
                "Version 5.1 (Build 2600.xpsp_sp3_gdr)",
                "Copyright (C) 2007 Microsoft Corporation.",
            ),
            WindowsEdition::WinVista => (
                "Windows Vista",
                "Version 6.0 (Build 6002: Service Pack 2)",
                "Copyright (C) 2009 Microsoft Corporation.",
            ),
            WindowsEdition::Win7 => (
                "Windows 7",
                "Version 6.1 (Build 7601: Service Pack 1)",
                "Copyright (C) 2009 Microsoft Corporation.",
            ),
            WindowsEdition::Win8 => (
                "Windows 8",
                "Version 6.2 (Build 9200)",
                "Copyright (C) 2012 Microsoft Corporation.",
            ),
            WindowsEdition::Win81 => (
                "Windows 8.1",
                "Version 6.3 (Build 9600)",
                "Copyright (C) 2013 Microsoft Corporation.",
            ),
            WindowsEdition::Win10 => (
                "Windows 10",
                "Version 22H2 (OS Build 19045.4412)",
                "Copyright (C) Microsoft Corporation.",
            ),
            WindowsEdition::Win11 => (
                "Windows 11",
                "Version 23H2 (OS Build 22631.3593)",
                "Copyright (C) Microsoft Corporation.",
            ),
        },
    }
}

/// Blits a `CapturedUiAtlas` `LoadedSprite` (little-endian `[R, G, B, A]` `u32` pixels) onto `surf`.
fn blit_loaded_sprite_to_surface(surf: &mut Surface, sp: &LoadedSprite, dst_x: i32, dst_y: i32, alpha: u8) {
    if alpha == 0 || sp.width == 0 || sp.height == 0 {
        return;
    }
    let sw = sp.width as i32;
    let sh = sp.height as i32;
    let fw = surf.width as i32;
    let fh = surf.height as i32;
    for sy in 0..sh {
        let dy = dst_y + sy;
        if dy < 0 || dy >= fh {
            continue;
        }
        let row = (sy as usize) * (sp.width as usize);
        for sx in 0..sw {
            let dx = dst_x + sx;
            if dx < 0 || dx >= fw {
                continue;
            }
            let px = sp.pixels[row + sx as usize].to_le_bytes();
            let a = ((px[3] as u32 * alpha as u32 + 127) / 255) as u8;
            if a == 0 {
                continue;
            }
            let c = Rgba8::new(px[0], px[1], px[2], a);
            if a == 255 {
                surf.set_pixel(dx, dy, c);
            } else {
                surf.blend_pixel(dx, dy, c);
            }
        }
    }
}

fn blit_sprite_scaled(surf: &mut Surface, sp: &RgbaSprite, dx: i32, dy: i32, dw: u32, dh: u32) {
    if dw == 0 || dh == 0 || sp.width == 0 || sp.height == 0 {
        return;
    }
    // Exact 1:1 unresampled pixel copy when source and destination dimensions match.
    if sp.width == dw && sp.height == dh {
        for sy in 0..sp.height as i32 {
            let py = dy + sy;
            if py < 0 || py >= surf.height as i32 {
                continue;
            }
            for sx in 0..sp.width as i32 {
                let px = dx + sx;
                if px < 0 || px >= surf.width as i32 {
                    continue;
                }
                let o = ((sy as u32 * sp.width + sx as u32) * 4) as usize;
                let a = sp.pixels[o + 3];
                if a == 0 {
                    continue;
                }
                let c = Rgba8::new(sp.pixels[o], sp.pixels[o + 1], sp.pixels[o + 2], a);
                if a == 255 {
                    surf.set_pixel(px, py, c);
                } else {
                    surf.blend_pixel(px, py, c);
                }
            }
        }
        return;
    }

    // Use crisp nearest-neighbor for small UI/Explorer/desktop/taskbar icons so 1px icon
    // outlines and pixel-art edges stay razor-sharp without bilinear blur.
    if dw <= 48 && dh <= 48 && sp.width <= 64 && sp.height <= 64 {
        for y in 0..dh as i32 {
            let py = dy + y;
            if py < 0 || py >= surf.height as i32 {
                continue;
            }
            let src_y = ((y as u64 * sp.height as u64) / dh as u64).min(sp.height as u64 - 1) as u32;
            let row_off = (src_y * sp.width) as usize;
            for x in 0..dw as i32 {
                let px = dx + x;
                if px < 0 || px >= surf.width as i32 {
                    continue;
                }
                let src_x = ((x as u64 * sp.width as u64) / dw as u64).min(sp.width as u64 - 1) as u32;
                let o = (row_off + src_x as usize) * 4;
                let a = sp.pixels[o + 3];
                if a == 0 {
                    continue;
                }
                let c = Rgba8::new(sp.pixels[o], sp.pixels[o + 1], sp.pixels[o + 2], a);
                if a == 255 {
                    surf.set_pixel(px, py, c);
                } else {
                    surf.blend_pixel(px, py, c);
                }
            }
        }
        return;
    }

    let resized = sp.resize_bilinear(dw, dh);
    for sy in 0..resized.height as i32 {
        let py = dy + sy;
        if py < 0 || py >= surf.height as i32 {
            continue;
        }
        for sx in 0..resized.width as i32 {
            let px = dx + sx;
            if px < 0 || px >= surf.width as i32 {
                continue;
            }
            let o = ((sy as u32 * resized.width + sx as u32) * 4) as usize;
            let a = resized.pixels[o + 3];
            if a == 0 {
                continue;
            }
            let c = Rgba8::new(resized.pixels[o], resized.pixels[o + 1], resized.pixels[o + 2], a);
            if a == 255 {
                surf.set_pixel(px, py, c);
            } else {
                surf.blend_pixel(px, py, c);
            }
        }
    }
}

fn blit_sprite_tinted(surf: &mut Surface, sp: &RgbaSprite, dx: i32, dy: i32, dw: u32, dh: u32, tint: Rgba8) {
    let resized;
    let src = if sp.width == dw && sp.height == dh {
        sp
    } else {
        resized = sp.resize_bilinear(dw, dh);
        &resized
    };
    for sy in 0..src.height as i32 {
        let py = dy + sy;
        if py < 0 || py >= surf.height as i32 {
            continue;
        }
        for sx in 0..src.width as i32 {
            let px = dx + sx;
            if px < 0 || px >= surf.width as i32 {
                continue;
            }
            let o = ((sy as u32 * src.width + sx as u32) * 4) as usize;
            let a = ((src.pixels[o + 3] as u32 * tint.a as u32 + 127) / 255) as u8;
            if a > 0 {
                surf.blend_pixel(px, py, Rgba8::new(tint.r, tint.g, tint.b, a));
            }
        }
    }
}

/// Signed distance to a rounded rectangle (negative inside, positive outside).
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, r: DwmRect, r_tl: f32, r_tr: f32, r_br: f32, r_bl: f32) -> f32 {
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    let hx = r.w as f32 * 0.5;
    let hy = r.h as f32 * 0.5;
    let lx = px - cx;
    let ly = py - cy;
    let rad = if lx < 0.0 {
        if ly < 0.0 { r_tl } else { r_bl }
    } else if ly < 0.0 {
        r_tr
    } else {
        r_br
    }
    .min(hx)
    .min(hy);
    let qx = lx.abs() - hx + rad;
    let qy = ly.abs() - hy + rad;
    let out = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    let inside = qx.max(qy).min(0.0);
    out + inside - rad
}

#[inline]
fn rounded_rect_coverage(px: f32, py: f32, r: DwmRect, r_tl: f32, r_tr: f32, r_br: f32, r_bl: f32) -> f32 {
    (0.5 - rounded_rect_sdf(px, py, r, r_tl, r_tr, r_br, r_bl)).clamp(0.0, 1.0)
}

fn fill_rounded_rect_aa(surf: &mut Surface, r: DwmRect, r_tl: f32, r_tr: f32, r_br: f32, r_bl: f32, col: Rgba8) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    for py in clamped.y..clamped.bottom() {
        for px in clamped.x..clamped.right() {
            let cov = rounded_rect_coverage(px as f32 + 0.5, py as f32 + 0.5, r, r_tl, r_tr, r_br, r_bl);
            if cov > 0.0 {
                let a = (cov * col.a as f32).round() as u8;
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(col.r, col.g, col.b, a));
                }
            }
        }
    }
}

fn stroke_rounded_rect_aa(surf: &mut Surface, r: DwmRect, r_tl: f32, r_tr: f32, r_br: f32, r_bl: f32, col: Rgba8) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    for py in clamped.y..clamped.bottom() {
        for px in clamped.x..clamped.right() {
            let d = rounded_rect_sdf(px as f32 + 0.5, py as f32 + 0.5, r, r_tl, r_tr, r_br, r_bl);
            let ring = (1.0 - (d + 0.5).abs()).clamp(0.0, 1.0);
            if ring > 0.0 {
                let a = (ring * col.a as f32).round() as u8;
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(col.r, col.g, col.b, a));
                }
            }
        }
    }
}

fn sample_stops(stops: &[(f32, Rgba8)], t: f32) -> Rgba8 {
    if stops.is_empty() {
        return Rgba8::new(0, 0, 0, 255);
    }
    if stops.len() == 1 {
        return stops[0].1;
    }
    let t = t.clamp(0.0, 1.0);
    let last = stops.len() - 1;
    for i in 0..last {
        let (t0, c0) = stops[i];
        let (t1, c1) = stops[i + 1];
        if t <= t1 || i + 1 == last {
            let span = (t1 - t0).max(1e-4);
            return c0.lerp(c1, ((t - t0) / span).clamp(0.0, 1.0));
        }
    }
    stops[last].1
}

fn fill_rounded_multistop_vgrad_aa(
    surf: &mut Surface,
    r: DwmRect,
    r_tl: f32,
    r_tr: f32,
    r_br: f32,
    r_bl: f32,
    stops: &[(f32, Rgba8)],
) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    let h = (r.h - 1).max(1) as f32;
    for py in clamped.y..clamped.bottom() {
        let t = ((py - r.y) as f32 / h).clamp(0.0, 1.0);
        let c = sample_stops(stops, t);
        for px in clamped.x..clamped.right() {
            let cov = rounded_rect_coverage(px as f32 + 0.5, py as f32 + 0.5, r, r_tl, r_tr, r_br, r_bl);
            if cov >= 0.999 && c.a == 255 {
                surf.set_pixel(px, py, c);
            } else if cov > 0.0 {
                let a = (cov * c.a as f32).round() as u8;
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(c.r, c.g, c.b, a));
                }
            }
        }
    }
}

fn fill_rounded_hgrad_aa(
    surf: &mut Surface,
    r: DwmRect,
    r_tl: f32,
    r_tr: f32,
    r_br: f32,
    r_bl: f32,
    left: Rgba8,
    right: Rgba8,
) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    let w = (r.w - 1).max(1) as f32;
    for py in clamped.y..clamped.bottom() {
        for px in clamped.x..clamped.right() {
            let cov = rounded_rect_coverage(px as f32 + 0.5, py as f32 + 0.5, r, r_tl, r_tr, r_br, r_bl);
            if cov <= 0.0 {
                continue;
            }
            let t = ((px - r.x) as f32 / w).clamp(0.0, 1.0);
            let c = left.lerp(right, t);
            if cov >= 0.999 && c.a == 255 {
                surf.set_pixel(px, py, c);
            } else {
                let a = (cov * c.a as f32).round() as u8;
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(c.r, c.g, c.b, a));
                }
            }
        }
    }
}

/// Cached real Windows XP Luna Blue theme sprites loaded directly from the NT 5.1
/// `shell/themes/themedir/luna/blue/` `.bmp` files (with clean fallback to `luna_exact` when absent).
struct RealXpLunaSprites {
    start_button: Option<RgbaSprite>,
    start_button_flag: Option<RgbaSprite>,
    frame_caption: Option<RgbaSprite>,
    frame_left: Option<RgbaSprite>,
    frame_right: Option<RgbaSprite>,
    frame_bottom: Option<RgbaSprite>,
    caption_button: Option<RgbaSprite>,
    close_button: Option<RgbaSprite>,
    minimize_glyph: Option<RgbaSprite>,
    maximize_glyph: Option<RgbaSprite>,
    restore_glyph: Option<RgbaSprite>,
    close_glyph: Option<RgbaSprite>,
    taskbar_bg: Option<RgbaSprite>,
    taskbar_tray: Option<RgbaSprite>,
    taskband_button: Option<RgbaSprite>,
    start_user_panel: Option<RgbaSprite>,
    start_logoff_bg: Option<RgbaSprite>,
    start_user_tile_bg: Option<RgbaSprite>,
    start_user_tile_outline: Option<RgbaSprite>,
    start_more_prog_arrow: Option<RgbaSprite>,
    start_more_prog_arrow_hot: Option<RgbaSprite>,
    start_mfu_bg: Option<RgbaSprite>,
    start_places_bg: Option<RgbaSprite>,
    normal_group_head: Option<RgbaSprite>,
    normal_group_collapse: Option<RgbaSprite>,
}

const NT51_LUNA_BLUE_DIR: &str = "/home/dev/src/NT5.1/Source/XPSP1/NT/shell/themes/themedir/luna/blue";

/// Zero-dependency decoder for uncompressed 8-bit palettized, 24-bit BGR, and 32-bit BGRA Windows BMPs.
/// Converts `colorkey` (typically `#FF00FF` magenta or `#FF0000` red per `blue.ini`) to `alpha = 0`
/// for 8-bit and 24-bit bitmaps, while preserving straight alpha channels on 32-bit bitmaps.
fn decode_windows_bmp_rgba(bytes: &[u8], colorkey: Option<(u8, u8, u8)>) -> Option<RgbaSprite> {
    if bytes.len() < 54 || &bytes[0..2] != b"BM" {
        return None;
    }
    let px_off = u32::from_le_bytes(bytes[10..14].try_into().ok()?) as usize;
    let dib_size = u32::from_le_bytes(bytes[14..18].try_into().ok()?) as usize;
    let width = i32::from_le_bytes(bytes[18..22].try_into().ok()?);
    let height = i32::from_le_bytes(bytes[22..26].try_into().ok()?);
    let bpp = u16::from_le_bytes(bytes[28..30].try_into().ok()?);
    let compression = u32::from_le_bytes(bytes[30..34].try_into().ok()?);
    let clr_used = u32::from_le_bytes(bytes[46..50].try_into().ok()?) as usize;
    if width <= 0 || height == 0 || compression != 0 || px_off >= bytes.len() {
        return None;
    }
    let w = width as u32;
    let h = height.unsigned_abs();
    let top_down = height < 0;
    let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];

    match bpp {
        32 => {
            let stride = (w as usize) * 4;
            if px_off + stride * (h as usize) > bytes.len() {
                return None;
            }
            for y in 0..h as usize {
                let src_y = if top_down { y } else { (h as usize) - 1 - y };
                let row = &bytes[px_off + src_y * stride..px_off + (src_y + 1) * stride];
                let dst_row = &mut pixels[y * stride..(y + 1) * stride];
                for x in 0..w as usize {
                    let s = x * 4;
                    dst_row[s] = row[s + 2];
                    dst_row[s + 1] = row[s + 1];
                    dst_row[s + 2] = row[s];
                    dst_row[s + 3] = row[s + 3];
                }
            }
        }
        24 => {
            let stride = ((w as usize) * 3 + 3) & !3;
            if px_off + stride * (h as usize) > bytes.len() {
                return None;
            }
            for y in 0..h as usize {
                let src_y = if top_down { y } else { (h as usize) - 1 - y };
                let row = &bytes[px_off + src_y * stride..px_off + (src_y + 1) * stride];
                let dst_row = &mut pixels[y * (w as usize) * 4..(y + 1) * (w as usize) * 4];
                for x in 0..w as usize {
                    let b = row[x * 3];
                    let g = row[x * 3 + 1];
                    let r = row[x * 3 + 2];
                    let a = if colorkey == Some((r, g, b)) { 0 } else { 255 };
                    let d = x * 4;
                    dst_row[d] = r;
                    dst_row[d + 1] = g;
                    dst_row[d + 2] = b;
                    dst_row[d + 3] = a;
                }
            }
        }
        8 => {
            let pal_off = 14 + dib_size;
            let ncolors = if clr_used > 0 { clr_used.min(256) } else { 256 };
            if pal_off + ncolors * 4 > bytes.len() {
                return None;
            }
            let stride = ((w as usize) + 3) & !3;
            if px_off + stride * (h as usize) > bytes.len() {
                return None;
            }
            for y in 0..h as usize {
                let src_y = if top_down { y } else { (h as usize) - 1 - y };
                let row = &bytes[px_off + src_y * stride..px_off + (src_y + 1) * stride];
                let dst_row = &mut pixels[y * (w as usize) * 4..(y + 1) * (w as usize) * 4];
                for x in 0..w as usize {
                    let idx = (row[x] as usize).min(ncolors.saturating_sub(1));
                    let po = pal_off + idx * 4;
                    let b = bytes[po];
                    let g = bytes[po + 1];
                    let r = bytes[po + 2];
                    let a = if colorkey == Some((r, g, b)) { 0 } else { 255 };
                    let d = x * 4;
                    dst_row[d] = r;
                    dst_row[d + 1] = g;
                    dst_row[d + 2] = b;
                    dst_row[d + 3] = a;
                }
            }
        }
        _ => return None,
    }

    Some(RgbaSprite { width: w, height: h, pixels })
}

fn load_luna_bmp(dir: &std::path::Path, filename: &str, colorkey: Option<(u8, u8, u8)>) -> Option<RgbaSprite> {
    let bytes = std::fs::read(dir.join(filename)).ok()?;
    decode_windows_bmp_rgba(&bytes, colorkey)
}

fn real_xp_luna_sprites() -> Option<&'static RealXpLunaSprites> {
    static CACHE: OnceLock<Option<RealXpLunaSprites>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let dir = std::path::Path::new(NT51_LUNA_BLUE_DIR);
            if !dir.is_dir() {
                return None;
            }
            let magenta = Some((255, 0, 255));
            let red = Some((255, 0, 0));
            let sprites = RealXpLunaSprites {
                start_button: load_luna_bmp(dir, "startbutton.bmp", magenta),
                start_button_flag: load_luna_bmp(dir, "startbuttonflag.bmp", None),
                frame_caption: load_luna_bmp(dir, "framecaption.bmp", magenta),
                frame_left: load_luna_bmp(dir, "frameleft.bmp", None),
                frame_right: load_luna_bmp(dir, "frameright.bmp", None),
                frame_bottom: load_luna_bmp(dir, "framebottom.bmp", None),
                caption_button: load_luna_bmp(dir, "captionbutton.bmp", None),
                close_button: load_luna_bmp(dir, "closebutton.bmp", None),
                minimize_glyph: load_luna_bmp(dir, "minimizeglyph.bmp", magenta),
                maximize_glyph: load_luna_bmp(dir, "maximizeglyph.bmp", magenta),
                restore_glyph: load_luna_bmp(dir, "restoreglyph.bmp", magenta),
                close_glyph: load_luna_bmp(dir, "closeglyph.bmp", None),
                taskbar_bg: load_luna_bmp(dir, "taskbarbackground.bmp", None),
                taskbar_tray: load_luna_bmp(dir, "taskbartray.bmp", red),
                taskband_button: load_luna_bmp(dir, "taskbandbutton.bmp", magenta),
                start_user_panel: load_luna_bmp(dir, "startuserpanel.bmp", magenta),
                start_logoff_bg: load_luna_bmp(dir, "startpanellogoffbackground.bmp", None),
                start_user_tile_bg: load_luna_bmp(dir, "usertilebackground.bmp", None),
                start_user_tile_outline: load_luna_bmp(dir, "startpanelusertileoutline.bmp", magenta),
                start_more_prog_arrow: load_luna_bmp(dir, "startpanelmoreprogarrow.bmp", None),
                start_more_prog_arrow_hot: load_luna_bmp(dir, "startpanelmoreprogarrowhot.bmp", None),
                start_mfu_bg: load_luna_bmp(dir, "startpanelmfubackground.bmp", None),
                start_places_bg: load_luna_bmp(dir, "startpanelplacesbackground.bmp", None),
                normal_group_head: load_luna_bmp(dir, "normalgrouphead.bmp", magenta),
                normal_group_collapse: load_luna_bmp(dir, "normalgroupcollapse.bmp", magenta),
            };
            if sprites.start_button.is_some() || sprites.frame_caption.is_some() {
                Some(sprites)
            } else {
                None
            }
        })
        .as_ref()
}

/// Blits a single vertical frame `frame_idx` out of `total_frames` using uxtheme 9-slice
/// sizing margins `(left, right, top, bottom)` so rounded corners stay crisp 1:1 while
/// the center stretches smoothly.
#[allow(clippy::too_many_arguments)]
fn blit_sprite_strip_9slice(
    surf: &mut Surface,
    sp: &RgbaSprite,
    frame_idx: u32,
    total_frames: u32,
    margins: (u32, u32, u32, u32),
    dst: DwmRect,
) {
    if sp.width == 0 || sp.height == 0 || total_frames == 0 || dst.w <= 0 || dst.h <= 0 {
        return;
    }
    let frame_h = (sp.height / total_frames).max(1);
    let clamped_idx = frame_idx.min(total_frames - 1);
    let src_y0 = clamped_idx * frame_h;
    let sw = sp.width;
    let dw = dst.w as u32;
    let dh = dst.h as u32;

    let (mut ml, mut mr, mut mt, mut mb) = margins;
    if ml + mr > sw {
        ml = (ml * sw) / (ml + mr).max(1);
        mr = sw.saturating_sub(ml);
    }
    if ml + mr > dw {
        ml = (ml * dw) / (ml + mr).max(1);
        mr = dw.saturating_sub(ml);
    }
    if mt + mb > frame_h {
        mt = (mt * frame_h) / (mt + mb).max(1);
        mb = frame_h.saturating_sub(mt);
    }
    if mt + mb > dh {
        mt = (mt * dh) / (mt + mb).max(1);
        mb = dh.saturating_sub(mt);
    }

    let src_mid_w = sw.saturating_sub(ml + mr);
    let dst_mid_w = dw.saturating_sub(ml + mr);
    let src_mid_h = frame_h.saturating_sub(mt + mb);
    let dst_mid_h = dh.saturating_sub(mt + mb);

    let clamped = dst.clamp_to_bounds(surf.width, surf.height);
    for py in clamped.y..clamped.bottom() {
        let dy = (py - dst.y) as u32;
        let fy = if dy < mt {
            dy
        } else if dy >= dh - mb {
            frame_h - (dh - dy)
        } else if src_mid_h > 0 && dst_mid_h > 0 {
            mt + ((dy - mt) * src_mid_h) / dst_mid_h
        } else {
            mt.min(frame_h - 1)
        };
        let sy = src_y0 + fy.min(frame_h - 1);
        for px in clamped.x..clamped.right() {
            let dx = (px - dst.x) as u32;
            let sx = if dx < ml {
                dx
            } else if dx >= dw - mr {
                sw - (dw - dx)
            } else if src_mid_w > 0 && dst_mid_w > 0 {
                ml + ((dx - ml) * src_mid_w) / dst_mid_w
            } else {
                ml.min(sw - 1)
            }
            .min(sw - 1);
            let off = ((sy * sw + sx) * 4) as usize;
            if off + 3 < sp.pixels.len() {
                let a = sp.pixels[off + 3];
                if a > 0 {
                    surf.blend_pixel(
                        px,
                        py,
                        Rgba8::new(sp.pixels[off], sp.pixels[off + 1], sp.pixels[off + 2], a),
                    );
                }
            }
        }
    }
}

/// Blits a single vertical frame `frame_idx` out of `total_frames` from a Windows msstyles sprite strip.
fn blit_sprite_strip_frame(surf: &mut Surface, sp: &RgbaSprite, frame_idx: u32, total_frames: u32, dst: DwmRect) {
    if sp.width == 0 || sp.height == 0 || total_frames == 0 || dst.w <= 0 || dst.h <= 0 {
        return;
    }
    let frame_h = (sp.height / total_frames).max(1);
    let clamped_idx = frame_idx.min(total_frames - 1);
    let src_y0 = clamped_idx * frame_h;
    let clamped = dst.clamp_to_bounds(surf.width, surf.height);
    for py in clamped.y..clamped.bottom() {
        let sy = src_y0 + (((py - dst.y) as u32 * frame_h) / (dst.h as u32)).min(frame_h - 1);
        for px in clamped.x..clamped.right() {
            let sx = (((px - dst.x) as u32 * sp.width) / (dst.w as u32)).min(sp.width - 1);
            let off = ((sy * sp.width + sx) * 4) as usize;
            if off + 3 < sp.pixels.len() {
                let a = sp.pixels[off + 3];
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(sp.pixels[off], sp.pixels[off + 1], sp.pixels[off + 2], a));
                }
            }
        }
    }
}

/// Authentic Windows XP Luna vertical scrollbar (17px wide, glossy light-blue thumb & arrow buttons).
fn draw_xp_luna_scrollbar_v(surf: &mut Surface, r: DwmRect, scroll_frac: f32, thumb_frac: f32) {
    if r.w < 10 || r.h < 34 {
        return;
    }
    // Track (#F1EFE2 -> #FAF9F5 subtle horizontal sheen)
    fill_hgradient(surf, r, Rgba8::new(238, 236, 226, 255), Rgba8::new(249, 248, 243, 255));
    surf.fill_rect(DwmRect::new(r.x, r.y, 1, r.h), Rgba8::new(214, 210, 194, 255));

    let btn_h = 17.min(r.h / 2);
    let up_btn = DwmRect::new(r.x + 1, r.y, r.w - 1, btn_h);
    let dn_btn = DwmRect::new(r.x + 1, r.bottom() - btn_h, r.w - 1, btn_h);
    let btn_stops = [
        (0.00, Rgba8::new(212, 228, 254, 255)),
        (0.45, Rgba8::new(182, 208, 248, 255)),
        (1.00, Rgba8::new(156, 188, 240, 255)),
    ];
    for (br, is_up) in [(up_btn, true), (dn_btn, false)] {
        fill_rounded_multistop_vgrad_aa(surf, br, 2.0, 2.0, 2.0, 2.0, &btn_stops);
        stroke_rounded_rect_aa(surf, br, 2.0, 2.0, 2.0, 2.0, Rgba8::new(124, 156, 212, 255));
        draw_ui_glyph_centered(
            surf,
            if is_up { UiGlyph::ChevronUp } else { UiGlyph::ChevronDown },
            br,
            8,
            1.4,
            Rgba8::new(66, 98, 156, 255),
        );
    }

    // Glossy light-blue thumb with 3 horizontal grip lines
    let track_top = up_btn.bottom() + 1;
    let track_h = (dn_btn.y - track_top - 1).max(0);
    if track_h >= 18 {
        let th = ((track_h as f32 * thumb_frac.clamp(0.15, 0.95)).round() as i32).max(18).min(track_h);
        let ty = track_top + ((track_h - th) as f32 * scroll_frac.clamp(0.0, 1.0)).round() as i32;
        let thumb = DwmRect::new(r.x + 1, ty, r.w - 2, th);
        fill_rounded_hgrad_aa(surf, thumb, 2.0, 2.0, 2.0, 2.0, Rgba8::new(208, 226, 254, 255), Rgba8::new(164, 194, 244, 255));
        stroke_rounded_rect_aa(surf, thumb, 2.0, 2.0, 2.0, 2.0, Rgba8::new(122, 154, 212, 255));
        let mid_y = thumb.y + thumb.h / 2;
        for dy in [-3, 0, 3] {
            surf.fill_rect(DwmRect::new(thumb.x + 4, mid_y + dy, (thumb.w - 8).max(2), 1), Rgba8::new(255, 255, 255, 220));
            surf.fill_rect(DwmRect::new(thumb.x + 4, mid_y + dy + 1, (thumb.w - 8).max(2), 1), Rgba8::new(124, 158, 216, 255));
        }
    }
}

/// Authentic Windows XP Luna rounded pushbutton (`#003C74` border, cream/white vertical sheen, orange hover ring, blue default ring).
fn draw_xp_luna_button(
    surf: &mut Surface,
    r: DwmRect,
    label: &str,
    is_default: bool,
    hover: bool,
    font: FontStyle,
    px: f32,
) {
    let stops = [
        (0.00, Rgba8::new(255, 255, 255, 255)),
        (0.18, Rgba8::new(248, 247, 242, 255)),
        (0.82, Rgba8::new(236, 234, 224, 255)),
        (1.00, Rgba8::new(218, 214, 200, 255)),
    ];
    fill_rounded_multistop_vgrad_aa(surf, r, 3.0, 3.0, 3.0, 3.0, &stops);
    let inner = DwmRect::new(r.x + 1, r.y + 1, (r.w - 2).max(1), (r.h - 2).max(1));
    if hover {
        stroke_rounded_rect_aa(surf, inner, 2.0, 2.0, 2.0, 2.0, Rgba8::new(248, 182, 82, 255));
    } else if is_default {
        stroke_rounded_rect_aa(surf, inner, 2.0, 2.0, 2.0, 2.0, Rgba8::new(156, 198, 247, 255));
    }
    stroke_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(0, 60, 116, 255));
    let (tw, _, _) = measure_text_ft(font, px, label);
    let tx = r.x + ((r.w as f32 - tw) * 0.5).round() as i32;
    draw_text_ft(surf, tx, r.y + (r.h - 12) / 2, font, px, label, Rgba8::new(0, 0, 0, 255), r.right() - 2);
}

/// Draw Windows 7 Aero title glow using real `STREAM 971` Part 55 `title_text_glow`
/// (falling back to Wave 252's C1-continuous elliptical Gaussian cloud) behind crisp
/// Segoe UI `#000000` (active) / `#202020` (inactive) caption text.
#[allow(clippy::too_many_arguments)]
fn draw_win7_caption_halo_and_text(
    surf: &mut Surface,
    text_x: i32,
    text_y: i32,
    bounds: DwmRect,
    caption_height: i32,
    max_x: i32,
    title: &str,
    active: bool,
    title_text_glow: Option<&RgbaSprite>,
) {
    if title.is_empty() || text_x >= max_x {
        return;
    }
    let font_px = 12.0;
    let (tw, _, _) = measure_text_ft(FontStyle::UiRegular, font_px, title);
    let text_w = (tw.ceil() as i32).min((max_x - text_x).max(0));
    if text_w <= 0 {
        return;
    }
    let text_h = 12;
    let caption_clip = DwmRect::new(
        bounds.x + 2,
        bounds.y + 2,
        (max_x + 4 - (bounds.x + 2)).max(0),
        (caption_height - 3).max(0),
    )
    .clamp_to_bounds(surf.width, surf.height);

    let glow_slice = title_text_glow.map(|sp| (sp.pixels.as_slice(), sp.width, sp.height));
    draw_win7_title_glow_clipped(
        &mut surf.pixels,
        surf.width,
        surf.height,
        text_x,
        text_y,
        text_w,
        text_h,
        active,
        glow_slice,
        caption_clip,
    );

    let text_col = if active {
        Rgba8::new(0, 0, 0, 255)
    } else {
        Rgba8::new(32, 32, 32, 225)
    };
    draw_text_ft(surf, text_x, text_y, FontStyle::UiRegular, font_px, title, text_col, max_x);
}

/// Extract dominant saturated icon color for Windows 7 Color Hot-Track taskbar tiles.
fn sprite_dominant_color(sp: Option<&RgbaSprite>, fallback: Rgba8) -> Rgba8 {
    let Some(sp) = sp else {
        return fallback;
    };
    let mut r_sum = 0u64;
    let mut g_sum = 0u64;
    let mut b_sum = 0u64;
    let mut weight_sum = 0u64;
    for px in sp.pixels.chunks_exact(4) {
        let a = px[3] as u64;
        if a < 128 {
            continue;
        }
        let r = px[0] as i32;
        let g = px[1] as i32;
        let b = px[2] as i32;
        let sat = (r.max(g).max(b) - r.min(g).min(b)) as u64;
        let w = (sat + 16) * (a / 16);
        r_sum += r as u64 * w;
        g_sum += g as u64 * w;
        b_sum += b as u64 * w;
        weight_sum += w;
    }
    if weight_sum == 0 {
        return fallback;
    }
    Rgba8::new(
        (r_sum / weight_sum).min(255) as u8,
        (g_sum / weight_sum).min(255) as u8,
        (b_sum / weight_sum).min(255) as u8,
        255,
    )
}

/// Smooth multi-ring Gaussian diffused DWM drop shadow (tight contact ring + wide
/// softly offset penumbra with C1-continuous taper so zero rectangular banding appears).
fn draw_drop_shadow(surf: &mut Surface, r: DwmRect, radius: f32, spread: i32, max_alpha: u8) {
    if spread <= 0 || max_alpha == 0 || r.w <= 0 || r.h <= 0 {
        return;
    }
    let y_ofs = (spread / 4).clamp(2, 5);
    let shadow_rect = DwmRect::new(
        r.x - spread,
        r.y - spread + y_ofs / 2,
        r.w + spread * 2,
        r.h + spread * 2 + y_ofs,
    );
    let clamped = shadow_rect.clamp_to_bounds(surf.width, surf.height);
    let spread_f = spread as f32;
    let inv_s = 1.0 / spread_f;
    let inv_2s_tight = 1.0 / (2.0 * (spread_f * 0.17).powi(2));
    let inv_2s_wide = 1.0 / (2.0 * (spread_f * 0.44).powi(2));
    let max_a = max_alpha as f32;

    for py in clamped.y..clamped.bottom() {
        for px in clamped.x..clamped.right() {
            if px >= r.x + 2 && px < r.right() - 2 && py >= r.y + 2 && py < r.bottom() - 2 {
                continue;
            }
            let d_tight = rounded_rect_sdf(
                px as f32 + 0.5,
                (py - 1) as f32 + 0.5,
                r,
                radius,
                radius,
                radius,
                radius,
            );
            let d_wide = rounded_rect_sdf(
                px as f32 + 0.5,
                (py - y_ofs) as f32 + 0.5,
                r,
                radius,
                radius,
                radius,
                radius,
            );
            if d_wide >= spread_f && d_tight >= spread_f {
                continue;
            }
            let mut sum = 0.0f32;
            if d_tight > 0.0 && d_tight < spread_f {
                let u = d_tight * inv_s;
                let taper = (1.0 - u * u * u * u).max(0.0);
                sum += 0.30 * (-d_tight * d_tight * inv_2s_tight).exp() * taper;
            }
            if d_wide > 0.0 && d_wide < spread_f {
                let u = d_wide * inv_s;
                let taper = (1.0 - u * u * u * u).max(0.0);
                sum += 0.70 * (-d_wide * d_wide * inv_2s_wide).exp() * taper;
            }
            let a = (sum * max_a + 0.5).clamp(0.0, 255.0) as u8;
            if a > 0 {
                surf.blend_pixel(px, py, Rgba8::new(0, 0, 0, a));
            }
        }
    }
}

fn draw_xp_caption_btn(
    surf: &mut Surface,
    r: DwmRect,
    is_close: bool,
    active: bool,
    hover: bool,
    pressed: bool,
    kind: u8,
    msstyles_sprite: Option<&RgbaSprite>,
) {
    if let Some(sp) = msstyles_sprite {
        // luna.msstyles caption button bitmaps have 8 vertical states:
        // 0: active normal, 1: active hover, 2: active pressed, 3: active disabled,
        // 4: inactive normal, 5: inactive hover, 6: inactive pressed, 7: inactive disabled.
        let base = if active { 0 } else { 4 };
        let frame = base + if pressed { 2 } else if hover { 1 } else { 0 };
        blit_sprite_strip_frame(surf, sp, frame, 8, r);
        return;
    }
    let stops = if is_close {
        if !active {
            [
                (0.00, Rgba8::new(224, 152, 138, 255)),
                (0.24, Rgba8::new(210, 126, 110, 255)),
                (0.68, Rgba8::new(192, 104, 88, 255)),
                (1.00, Rgba8::new(172, 86, 70, 255)),
            ]
        } else if pressed {
            [
                (0.00, Rgba8::new(152, 34, 14, 255)),
                (0.22, Rgba8::new(176, 42, 14, 255)),  // #B02A0E
                (0.70, Rgba8::new(192, 52, 22, 255)),
                (1.00, Rgba8::new(166, 36, 12, 255)),
            ]
        } else if hover {
            [
                (0.00, Rgba8::new(255, 168, 142, 255)),
                (0.22, Rgba8::new(245, 131, 101, 255)), // #F58365
                (0.66, Rgba8::new(228, 72, 42, 255)),
                (1.00, Rgba8::new(196, 46, 20, 255)),
            ]
        } else {
            [
                (0.00, Rgba8::new(246, 152, 126, 255)),
                (0.22, Rgba8::new(232, 111, 80, 255)),  // #E86F50
                (0.66, Rgba8::new(212, 59, 27, 255)),   // #D43B1B
                (1.00, Rgba8::new(178, 38, 16, 255)),
            ]
        }
    } else if !active {
        [
            (0.00, Rgba8::new(156, 180, 236, 255)),
            (0.24, Rgba8::new(128, 156, 224, 255)),
            (0.68, Rgba8::new(108, 138, 212, 255)),
            (1.00, Rgba8::new(92, 122, 198, 255)),
        ]
    } else if pressed {
        [
            (0.00, Rgba8::new(18, 60, 156, 255)),
            (0.22, Rgba8::new(22, 72, 184, 255)),   // #1648B8
            (0.70, Rgba8::new(28, 86, 204, 255)),
            (1.00, Rgba8::new(20, 66, 168, 255)),
        ]
    } else if hover {
        [
            (0.00, Rgba8::new(146, 204, 255, 255)),
            (0.22, Rgba8::new(91, 162, 255, 255)),  // #5BA2FF
            (0.66, Rgba8::new(42, 118, 240, 255)),
            (1.00, Rgba8::new(26, 92, 216, 255)),
        ]
    } else {
        [
            (0.00, Rgba8::new(118, 184, 255, 255)),
            (0.22, Rgba8::new(62, 137, 248, 255)),  // #3E89F8
            (0.66, Rgba8::new(26, 91, 216, 255)),   // #1A5BD8
            (1.00, Rgba8::new(16, 70, 184, 255)),
        ]
    };
    // Clean dark blue/red outer rounded border + crisp 1px #FFFFFF inner bevel with zero cut-off corners.
    let outer_border = if is_close {
        if active {
            Rgba8::new(152, 32, 10, 255)
        } else {
            Rgba8::new(164, 96, 82, 255)
        }
    } else if active {
        Rgba8::new(0, 56, 152, 255)
    } else {
        Rgba8::new(102, 128, 186, 255)
    };
    fill_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, outer_border);
    let inner = DwmRect::new(r.x + 1, r.y + 1, (r.w - 2).max(1), (r.h - 2).max(1));
    fill_rounded_multistop_vgrad_aa(surf, inner, 2.0, 2.0, 2.0, 2.0, &stops);
    // Glossy upper dome highlight
    if !pressed {
        let dome = DwmRect::new(r.x + 2, r.y + 2, (r.w - 4).max(1), 6);
        fill_rounded_rect_aa(surf, dome, 1.5, 1.5, 0.0, 0.0, Rgba8::new(255, 255, 255, if active { 68 } else { 36 }));
    }
    // Crisp 1px #FFFFFF inner bevel inside the dark outer border
    let white_a = if active { 235 } else { 175 };
    stroke_rounded_rect_aa(surf, inner, 2.0, 2.0, 2.0, 2.0, Rgba8::new(255, 255, 255, white_a));
    let glyph_r = if pressed { DwmRect::new(r.x + 1, r.y + 1, r.w, r.h) } else { r };
    draw_caption_glyph(surf, glyph_r, kind, Rgba8::new(255, 255, 255, if active { 255 } else { 220 }));
}

fn draw_modern_caption_btn_for(
    surf: &mut Surface,
    r: DwmRect,
    kind: u8,
    hover: bool,
    dark: bool,
    icon_font: FontStyle,
) {
    if hover {
        let bg = if kind == 2 {
            Rgba8::new(232, 17, 35, 255)
        } else if dark {
            Rgba8::new(255, 255, 255, 26)
        } else {
            Rgba8::new(0, 0, 0, 22)
        };
        surf.fill_rect(r, bg);
    }
    let fg = if hover && kind == 2 {
        Rgba8::new(255, 255, 255, 255)
    } else if dark {
        Rgba8::new(235, 238, 244, 255)
    } else {
        Rgba8::new(24, 24, 24, 255)
    };
    let (cp, glyph) = match kind {
        0 => (0xE921_u32, UiGlyph::Minimize),
        1 => (0xE922_u32, UiGlyph::Maximize),
        3 => (0xE923_u32, UiGlyph::Maximize),
        _ => (0xE8BB_u32, UiGlyph::Close),
    };
    draw_icon_glyph_ft_or_sdf(surf, icon_font, cp, glyph, r, 10.0, 1.15, fg);
}

fn draw_classic_marlett_glyph(surf: &mut Surface, r: DwmRect, kind: u8, pressed: bool, col: Rgba8) {
    let shift = if pressed { 1 } else { 0 };
    match kind {
        0 => {
            // 16x14 Marlett Minimize: crisp 6x2 bar centered horizontally inside the 12x10 interior
            surf.fill_rect(DwmRect::new(r.x + 4 + shift, r.y + 9 + shift, 6, 2), col);
        }
        1 => {
            // 16x14 Marlett Maximize: crisp 9x8 hollow box with 2px top bar
            let bx = r.x + 3 + shift;
            let by = r.y + 3 + shift;
            surf.fill_rect(DwmRect::new(bx, by, 9, 2), col);
            surf.fill_rect(DwmRect::new(bx, by + 7, 9, 1), col);
            surf.fill_rect(DwmRect::new(bx, by, 1, 8), col);
            surf.fill_rect(DwmRect::new(bx + 8, by, 1, 8), col);
        }
        3 => {
            // 16x14 Marlett Restore: overlapping 6x6 double boxes
            let bx = r.x + 6 + shift;
            let by = r.y + 3 + shift;
            surf.fill_rect(DwmRect::new(bx, by, 6, 2), col);
            surf.fill_rect(DwmRect::new(bx + 5, by, 1, 6), col);
            surf.fill_rect(DwmRect::new(bx + 3, by + 5, 3, 1), col);
            let fx = r.x + 4 + shift;
            let fy = r.y + 5 + shift;
            surf.fill_rect(DwmRect::new(fx, fy, 6, 2), col);
            surf.fill_rect(DwmRect::new(fx, fy + 5, 6, 1), col);
            surf.fill_rect(DwmRect::new(fx, fy, 1, 6), col);
            surf.fill_rect(DwmRect::new(fx + 5, fy, 1, 6), col);
        }
        _ => {
            // 16x14 Marlett Close: crisp 8x7 pixel-exact 2px-thick X centered in 16x14
            let x0 = r.x + 4 + shift;
            let y0 = r.y + 3 + shift;
            for i in 0..7 {
                surf.set_pixel(x0 + i, y0 + i, col);
                surf.set_pixel(x0 + i + 1, y0 + i, col);
                surf.set_pixel(x0 + 6 - i, y0 + i, col);
                surf.set_pixel(x0 + 7 - i, y0 + i, col);
            }
        }
    }
}

/// Renders the authentic 56x56 glossy Windows 7 Aero Start Menu user avatar picture frame
/// straddling the top edge of the right pane (beveled glass outer rim + inner photo tile + portrait).
fn draw_win7_user_avatar_frame(surf: &mut Surface, av: DwmRect) {
    draw_drop_shadow(surf, av, 5.0, 10, 125);
    // Outer translucent Aero glass bezel
    let rim_stops = [
        (0.00, Rgba8::new(236, 246, 255, 232)),
        (0.45, Rgba8::new(168, 204, 238, 218)),
        (0.55, Rgba8::new(112, 154, 198, 224)),
        (1.00, Rgba8::new(186, 218, 246, 232)),
    ];
    fill_rounded_multistop_vgrad_aa(surf, av, 5.0, 5.0, 5.0, 5.0, &rim_stops);
    stroke_rounded_rect_aa(surf, av, 5.0, 5.0, 5.0, 5.0, Rgba8::new(42, 74, 112, 235));
    let inner_rim = DwmRect::new(av.x + 1, av.y + 1, av.w - 2, av.h - 2);
    stroke_rounded_rect_aa(surf, inner_rim, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 190));

    // Inner 46x46 recessed portrait tile (Windows 7 floral/sky blue backdrop + stylized portrait silhouette)
    let tile = DwmRect::new(av.x + 5, av.y + 5, av.w - 10, av.h - 10);
    let bg_stops = [
        (0.00, Rgba8::new(186, 226, 255, 255)),
        (0.42, Rgba8::new(98, 174, 238, 255)),
        (0.76, Rgba8::new(48, 122, 198, 255)),
        (1.00, Rgba8::new(28, 86, 158, 255)),
    ];
    fill_rounded_multistop_vgrad_aa(surf, tile, 2.5, 2.5, 2.5, 2.5, &bg_stops);

    // Subtle sunlit radial glow behind the portrait
    let cx = tile.x as f32 + tile.w as f32 * 0.5;
    let cy = tile.y as f32 + tile.h as f32 * 0.44;
    for py in tile.y..tile.bottom() {
        for px in tile.x..tile.right() {
            let dx = (px as f32 + 0.5 - cx) / (tile.w as f32 * 0.55);
            let dy = (py as f32 + 0.5 - cy) / (tile.h as f32 * 0.55);
            let d = (dx * dx + dy * dy).sqrt();
            if d < 1.0 {
                let glow = ((1.0 - d) * (1.0 - d) * 95.0) as u8;
                surf.blend_pixel(px, py, Rgba8::new(235, 248, 255, glow));
            }
        }
    }

    // Crisp anti-aliased user bust silhouette (head + shoulders)
    let head_cx = tile.x as f32 + tile.w as f32 * 0.5;
    let head_cy = tile.y as f32 + tile.h as f32 * 0.36;
    let head_r = tile.w as f32 * 0.19;
    let sh_cy = tile.y as f32 + tile.h as f32 * 0.96;
    let sh_rx = tile.w as f32 * 0.37;
    let sh_ry = tile.h as f32 * 0.34;
    for py in tile.y..tile.bottom() {
        for px in tile.x..tile.right() {
            let fx = px as f32 + 0.5;
            let fy = py as f32 + 0.5;
            let hd = ((fx - head_cx).powi(2) + (fy - head_cy).powi(2)).sqrt() - head_r;
            let sx = (fx - head_cx) / sh_rx;
            let sy = (fy - sh_cy) / sh_ry;
            let sd = ((sx * sx + sy * sy).sqrt() - 1.0) * sh_ry;
            let d = hd.min(sd);
            if d < 1.0 {
                let cov = (1.0 - d).clamp(0.0, 1.0);
                let shade = ((fy - tile.y as f32) / tile.h as f32).clamp(0.0, 1.0);
                let r = (250.0 - shade * 38.0) as u8;
                let g = (252.0 - shade * 28.0) as u8;
                let b = (255.0 - shade * 14.0) as u8;
                surf.blend_pixel(px, py, Rgba8::new(r, g, b, (cov * 238.0) as u8));
            }
        }
    }

    // Diagonal glass gloss reflection over upper-left half of portrait tile
    for py in tile.y..(tile.y + tile.h / 2) {
        let t = (py - tile.y) as f32 / (tile.h as f32 * 0.5);
        let a = ((1.0 - t) * 76.0) as u8;
        for px in tile.x..tile.right() {
            surf.blend_pixel(px, py, Rgba8::new(255, 255, 255, a));
        }
    }
    stroke_rounded_rect_aa(surf, tile, 2.5, 2.5, 2.5, 2.5, Rgba8::new(22, 54, 96, 200));
}

fn draw_modern_caption_btn(surf: &mut Surface, r: DwmRect, kind: u8, hover: bool, dark: bool) {
    if hover {
        let bg = if kind == 2 {
            Rgba8::new(232, 17, 35, 255)
        } else if dark {
            Rgba8::new(255, 255, 255, 26)
        } else {
            Rgba8::new(0, 0, 0, 22)
        };
        surf.fill_rect(r, bg);
    }
    let fg = if hover && kind == 2 {
        Rgba8::new(255, 255, 255, 255)
    } else if dark {
        Rgba8::new(235, 238, 244, 255)
    } else {
        Rgba8::new(24, 24, 24, 255)
    };
    let glyph = match kind {
        0 => UiGlyph::Minimize,
        1 => UiGlyph::Maximize,
        _ => UiGlyph::Close,
    };
    draw_ui_glyph_centered(surf, glyph, r, 11, 1.2, fg);
}

fn draw_caption_glyph(surf: &mut Surface, r: DwmRect, kind: u8, col: Rgba8) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    match kind {
        0 => {
            // Minimize horizontal bar
            surf.fill_rect(DwmRect::new(cx - 5, cy + 2, 10, 2), col);
        }
        1 => {
            // Maximize square
            stroke_rect(surf, DwmRect::new(cx - 5, cy - 5, 10, 10), col);
            surf.fill_rect(DwmRect::new(cx - 5, cy - 5, 10, 2), col);
        }
        3 => {
            // Restore overlapping double squares
            stroke_rect(surf, DwmRect::new(cx - 2, cy - 5, 7, 7), col);
            surf.fill_rect(DwmRect::new(cx - 2, cy - 5, 7, 2), col);
            stroke_rect(surf, DwmRect::new(cx - 5, cy - 2, 7, 7), col);
            surf.fill_rect(DwmRect::new(cx - 5, cy - 2, 7, 2), col);
        }
        _ => {
            // Anti-aliased diagonal X
            for i in -4..=4 {
                surf.blend_pixel(cx + i, cy + i, col);
                surf.blend_pixel(cx + i + 1, cy + i, col);
                surf.blend_pixel(cx + i, cy - i, col);
                surf.blend_pixel(cx + i + 1, cy - i, col);
            }
        }
    }
}

/// Crisp anti-aliased Windows 10 perspective 4-pane Start button logo.
fn draw_win10_flag_aa(surf: &mut Surface, x: i32, y: i32, size: i32, col: Rgba8) {
    let sf = size as f32;
    for py in 0..size {
        for px in 0..size {
            let u = (px as f32 + 0.5) / sf;
            let v = (py as f32 + 0.5) / sf;
            let top = 0.13 * (1.0 - u);
            let bot = 1.0 - 0.13 * (1.0 - u);
            if v < top || v > bot {
                continue;
            }
            let nv = (v - top) / (bot - top);
            let v_gap = (u - 0.44).abs();
            let h_gap = (nv - 0.50).abs();
            if v_gap < 0.045 || h_gap < 0.05 {
                continue;
            }
            // Anti-alias top & bottom slanted edges
            let edge_t = ((v - top) * sf).clamp(0.0, 1.0);
            let edge_b = ((bot - v) * sf).clamp(0.0, 1.0);
            let cov = edge_t.min(edge_b);
            let a = (cov * col.a as f32).round() as u8;
            if a > 0 {
                surf.blend_pixel(x + px, y + py, Rgba8::new(col.r, col.g, col.b, a));
            }
        }
    }
}

/// Crisp anti-aliased Windows 11 4-pane blue gradient logo.
fn draw_win11_logo_aa(surf: &mut Surface, x: i32, y: i32, size: i32) {
    let half = (size - 2) / 2;
    let c_tl = Rgba8::new(92, 225, 255, 255);
    let c_br = Rgba8::new(0, 120, 212, 255);
    for (idx, (ox, oy)) in [(0, 0), (half + 2, 0), (0, half + 2), (half + 2, half + 2)].into_iter().enumerate() {
        let pane = DwmRect::new(x + ox, y + oy, half, half);
        let t0: f32 = match idx { 0 => 0.0, 1 | 2 => 0.35, _ => 0.65 };
        let t1 = (t0 + 0.35).min(1.0);
        let stops = [
            (0.0, c_tl.lerp(c_br, t0)),
            (0.5, c_tl.lerp(c_br, (t0 + t1) * 0.5)),
            (1.0, c_tl.lerp(c_br, t1)),
            (1.0, c_tl.lerp(c_br, t1)),
            (1.0, c_tl.lerp(c_br, t1)),
        ];
        fill_rounded_multistop_vgrad_aa(surf, pane, 1.2, 1.2, 1.2, 1.2, &stops);
    }
}

/// Crisp 4x4 supersampled waving 4-color Windows XP flag (red `#F25022`, green `#7FBA00`,
/// blue `#00A4EF`, yellow `#FFB900`) with 3D cloth wave shading and subtle drop shadow.
fn draw_xp_waving_flag_rect_aa(surf: &mut Surface, r: DwmRect) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let colors: [[f32; 3]; 4] = [
        [242.0, 80.0, 34.0],  // #F25022 red-orange
        [127.0, 186.0, 0.0],  // #7FBA00 green
        [0.0, 164.0, 239.0],  // #00A4EF blue
        [255.0, 185.0, 0.0],  // #FFB900 yellow
    ];
    let wf = r.w as f32;
    let hf = r.h as f32;
    let sample_flag = |u: f32, v: f32| -> Option<[f32; 3]> {
        // Authentic XP flag forward tilt + smooth S-curve vertical wave
        let tilt_u = u - (v - 0.5) * 0.14;
        let phase = tilt_u * std::f32::consts::PI * 1.85 - 0.35;
        let wave_v = v + phase.sin() * 0.095;
        if !(0.05..=0.95).contains(&tilt_u) || !(0.07..=0.93).contains(&wave_v) {
            return None;
        }
        // Clean cross gap between the 4 waving panes
        if (tilt_u - 0.50).abs() < 0.052 || (wave_v - 0.50).abs() < 0.056 {
            return None;
        }
        let idx = (if tilt_u > 0.50 { 1 } else { 0 }) + (if wave_v > 0.50 { 2 } else { 0 });
        let base = colors[idx];
        // 3D cloth wave lighting: bright specular ridge on the wave slope + soft trough
        let slope = phase.cos();
        let shade = (0.94 + 0.14 * slope + 0.08 * (1.0 - wave_v)).clamp(0.76, 1.16);
        let spec = (slope.max(0.0).powi(3) * 34.0).min(38.0);
        Some([
            (base[0] * shade + spec).min(255.0),
            (base[1] * shade + spec).min(255.0),
            (base[2] * shade + spec).min(255.0),
        ])
    };

    // Pass 1: subtle (1, 1) dark green drop shadow so the flag lifts off the green Start pill
    for py in 0..=r.h {
        for px in 0..=r.w {
            let mut hits = 0u32;
            for sy in 0..4 {
                let v = (py as f32 - 1.0 + (sy as f32 + 0.5) * 0.25) / hf;
                for sx in 0..4 {
                    let u = (px as f32 - 1.0 + (sx as f32 + 0.5) * 0.25) / wf;
                    if sample_flag(u, v).is_some() {
                        hits += 1;
                    }
                }
            }
            if hits > 0 {
                let a = ((hits as f32 / 16.0) * 135.0 + 0.5) as u8;
                surf.blend_pixel(r.x + px, r.y + py, Rgba8::new(10, 44, 10, a));
            }
        }
    }

    // Pass 2: 4x4 supersampled vibrant 4-color waving flag
    for py in 0..r.h {
        for px in 0..r.w {
            let mut r_acc = 0.0f32;
            let mut g_acc = 0.0f32;
            let mut b_acc = 0.0f32;
            let mut hits = 0u32;
            for sy in 0..4 {
                let v = (py as f32 + (sy as f32 + 0.5) * 0.25) / hf;
                for sx in 0..4 {
                    let u = (px as f32 + (sx as f32 + 0.5) * 0.25) / wf;
                    if let Some(rgb) = sample_flag(u, v) {
                        r_acc += rgb[0];
                        g_acc += rgb[1];
                        b_acc += rgb[2];
                        hits += 1;
                    }
                }
            }
            if hits > 0 {
                let inv = 1.0 / hits as f32;
                let a = ((hits as f32 / 16.0) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
                surf.blend_pixel(
                    r.x + px,
                    r.y + py,
                    Rgba8::new(
                        (r_acc * inv + 0.5) as u8,
                        (g_acc * inv + 0.5) as u8,
                        (b_acc * inv + 0.5) as u8,
                        a,
                    ),
                );
            }
        }
    }
}

/// Crisp anti-aliased waving 4-color Windows XP flag for square icon slots.
fn draw_xp_waving_flag_aa(surf: &mut Surface, x: i32, y: i32, size: i32) {
    draw_xp_waving_flag_rect_aa(surf, DwmRect::new(x, y, size, size));
}

fn fill_rect_alpha(surf: &mut Surface, r: DwmRect, col: Rgba8) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    for y in clamped.y..clamped.bottom() {
        for x in clamped.x..clamped.right() {
            surf.blend_pixel(x, y, col);
        }
    }
}

fn fill_vgradient(surf: &mut Surface, r: DwmRect, top: Rgba8, bottom: Rgba8) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    let h = (r.h - 1).max(1) as f32;
    for y in clamped.y..clamped.bottom() {
        let t = ((y - r.y) as f32 / h).clamp(0.0, 1.0);
        let c = top.lerp(bottom, t);
        for x in clamped.x..clamped.right() {
            surf.set_pixel(x, y, c);
        }
    }
}

fn fill_hgradient(surf: &mut Surface, r: DwmRect, left: Rgba8, right: Rgba8) {
    let clamped = r.clamp_to_bounds(surf.width, surf.height);
    let w = (r.w - 1).max(1) as f32;
    for y in clamped.y..clamped.bottom() {
        for x in clamped.x..clamped.right() {
            let t = ((x - r.x) as f32 / w).clamp(0.0, 1.0);
            surf.set_pixel(x, y, left.lerp(right, t));
        }
    }
}

fn stroke_rect(surf: &mut Surface, r: DwmRect, col: Rgba8) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    for x in r.x..(r.x + r.w) {
        surf.blend_pixel(x, r.y, col);
        surf.blend_pixel(x, r.y + r.h - 1, col);
    }
    for y in r.y..(r.y + r.h) {
        surf.blend_pixel(r.x, y, col);
        surf.blend_pixel(r.x + r.w - 1, y, col);
    }
}

fn draw_bevel_3d(surf: &mut Surface, r: DwmRect, raised: bool) {
    let tl = if raised { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(128, 128, 128, 255) };
    let br = if raised { Rgba8::new(64, 64, 64, 255) } else { Rgba8::new(255, 255, 255, 255) };
    for x in r.x..(r.x + r.w) {
        surf.set_pixel(x, r.y, tl);
        surf.set_pixel(x, r.y + r.h - 1, br);
    }
    for y in r.y..(r.y + r.h) {
        surf.set_pixel(r.x, y, tl);
        surf.set_pixel(r.x + r.w - 1, y, br);
    }
}

/// Authentic Win32 `DrawEdge(EDGE_RAISED)` 2px 3D bevel.
/// When `outer_frame` is true (window border), outer top-left is `face` and inner top-left is `#FFFFFF`.
/// When false (pushbutton / Start / caption button), outer top-left is `#FFFFFF` and inner top-left is `#DFDFDF`.
fn draw_classic_edge_raised(surf: &mut Surface, r: DwmRect, face: Rgba8, outer_frame: bool) {
    if r.w < 4 || r.h < 4 {
        draw_bevel_3d(surf, r, true);
        return;
    }
    let white = Rgba8::new(255, 255, 255, 255);
    let light = Rgba8::new(223, 223, 223, 255);
    let shadow = Rgba8::new(128, 128, 128, 255);
    let dkshadow = Rgba8::new(0, 0, 0, 255);
    let outer_tl = if outer_frame { face } else { white };
    let inner_tl = if outer_frame { white } else { light };
    // Outer 1px
    for x in r.x..r.right() {
        surf.set_pixel(x, r.y, outer_tl);
        surf.set_pixel(x, r.bottom() - 1, dkshadow);
    }
    for y in r.y..r.bottom() {
        surf.set_pixel(r.x, y, outer_tl);
        surf.set_pixel(r.right() - 1, y, dkshadow);
    }
    // Inner 1px
    for x in (r.x + 1)..(r.right() - 1) {
        surf.set_pixel(x, r.y + 1, inner_tl);
        surf.set_pixel(x, r.bottom() - 2, shadow);
    }
    for y in (r.y + 1)..(r.bottom() - 1) {
        surf.set_pixel(r.x + 1, y, inner_tl);
        surf.set_pixel(r.right() - 2, y, shadow);
    }
}

/// Authentic Win32 `DrawEdge(EDGE_SUNKEN)` 2px 3D bevel for pressed/active Classic buttons.
fn draw_classic_edge_sunken(surf: &mut Surface, r: DwmRect, face: Rgba8) {
    if r.w < 4 || r.h < 4 {
        draw_bevel_3d(surf, r, false);
        return;
    }
    let white = Rgba8::new(255, 255, 255, 255);
    let shadow = Rgba8::new(128, 128, 128, 255);
    let dkshadow = Rgba8::new(0, 0, 0, 255);
    // Outer 1px: dark shadow top-left, white bottom-right
    for x in r.x..r.right() {
        surf.set_pixel(x, r.y, dkshadow);
        surf.set_pixel(x, r.bottom() - 1, white);
    }
    for y in r.y..r.bottom() {
        surf.set_pixel(r.x, y, dkshadow);
        surf.set_pixel(r.right() - 1, y, white);
    }
    // Inner 1px: shadow top-left, face bottom-right
    for x in (r.x + 1)..(r.right() - 1) {
        surf.set_pixel(x, r.y + 1, shadow);
        surf.set_pixel(x, r.bottom() - 2, face);
    }
    for y in (r.y + 1)..(r.bottom() - 1) {
        surf.set_pixel(r.x + 1, y, shadow);
        surf.set_pixel(r.right() - 2, y, face);
    }
}

/// Crisp 1px Classic `BDR_SUNKENOUTER` well border (`#808080` top/left, `#FFFFFF` bottom/right).
fn draw_classic_sunken_1px(surf: &mut Surface, r: DwmRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    let tl = Rgba8::new(128, 128, 128, 255);
    let br = Rgba8::new(255, 255, 255, 255);
    for x in r.x..r.right() {
        surf.set_pixel(x, r.y, tl);
        surf.set_pixel(x, r.bottom() - 1, br);
    }
    for y in r.y..r.bottom() {
        surf.set_pixel(r.x, y, tl);
        surf.set_pixel(r.right() - 1, y, br);
    }
}

fn scancode_to_char(code: u8, shift: bool) -> Option<char> {
    let pair = match code {
        0x02 => ('1', '!'),
        0x03 => ('2', '@'),
        0x04 => ('3', '#'),
        0x05 => ('4', '$'),
        0x06 => ('5', '%'),
        0x07 => ('6', '^'),
        0x08 => ('7', '&'),
        0x09 => ('8', '*'),
        0x0A => ('9', '('),
        0x0B => ('0', ')'),
        0x0C => ('-', '_'),
        0x0D => ('=', '+'),
        0x0E => return Some('\x08'),
        0x0F => return Some('\t'),
        0x10 => ('q', 'Q'),
        0x11 => ('w', 'W'),
        0x12 => ('e', 'E'),
        0x13 => ('r', 'R'),
        0x14 => ('t', 'T'),
        0x15 => ('y', 'Y'),
        0x16 => ('u', 'U'),
        0x17 => ('i', 'I'),
        0x18 => ('o', 'O'),
        0x19 => ('p', 'P'),
        0x1A => ('[', '{'),
        0x1B => (']', '}'),
        0x1C => return Some('\r'),
        0x1E => ('a', 'A'),
        0x1F => ('s', 'S'),
        0x20 => ('d', 'D'),
        0x21 => ('f', 'F'),
        0x22 => ('g', 'G'),
        0x23 => ('h', 'H'),
        0x24 => ('j', 'J'),
        0x25 => ('k', 'K'),
        0x26 => ('l', 'L'),
        0x27 => (';', ':'),
        0x28 => ('\'', '"'),
        0x29 => ('`', '~'),
        0x2B => ('\\', '|'),
        0x2C => ('z', 'Z'),
        0x2D => ('x', 'X'),
        0x2E => ('c', 'C'),
        0x2F => ('v', 'V'),
        0x30 => ('b', 'B'),
        0x31 => ('n', 'N'),
        0x32 => ('m', 'M'),
        0x33 => (',', '<'),
        0x34 => ('.', '>'),
        0x35 => ('/', '?'),
        0x39 => (' ', ' '),
        _ => return None,
    };
    Some(if shift { pair.1 } else { pair.0 })
}

// ---------------------------------------------------------------------------
// Explorer & Program Manager layout, data, and capacity bar helpers
// ---------------------------------------------------------------------------

fn xp_explorer_menubar_rects(client: DwmRect) -> [(&'static str, DwmRect); 6] {
    let labels = [("File", 38), ("Edit", 38), ("View", 42), ("Favorites", 64), ("Tools", 46), ("Help", 42)];
    let mut x = client.x + 2;
    let mut out = [("", DwmRect::new(0, 0, 0, 0)); 6];
    for (i, (label, w)) in labels.into_iter().enumerate() {
        out[i] = (label, DwmRect::new(x, client.y + 1, w, 22));
        x += w;
    }
    out
}

fn progman_menubar_rects(client: DwmRect) -> [(&'static str, DwmRect); 4] {
    let labels = [("File", 40), ("Options", 60), ("Window", 60), ("Help", 44)];
    let mut x = client.x + 2;
    let mut out = [("", DwmRect::new(0, 0, 0, 0)); 4];
    for (i, (label, w)) in labels.into_iter().enumerate() {
        out[i] = (label, DwmRect::new(x, client.y + 1, w, 20));
        x += w;
    }
    out
}

#[derive(Clone, Copy, Debug)]
enum ProgmanIcon {
    FileManager,
    ControlPanel,
    Printer,
    Clipboard,
    MsDos,
    Setup,
    PifEdit,
    Notepad,
    Calc,
    Paint,
}

#[derive(Clone, Copy, Debug)]
enum ProgmanItemAction {
    App(NativeAppKind),
    Explorer(ExplorerLocation),
    None,
}

#[derive(Clone, Copy, Debug)]
struct ProgmanGroupItem {
    label: &'static str,
    icon: ProgmanIcon,
    action: ProgmanItemAction,
}

fn progman_group_items(group: usize) -> Vec<ProgmanGroupItem> {
    match group {
        0 => vec![
            ProgmanGroupItem { label: "File Manager", icon: ProgmanIcon::FileManager, action: ProgmanItemAction::App(NativeAppKind::Explorer) },
            ProgmanGroupItem { label: "Control Panel", icon: ProgmanIcon::ControlPanel, action: ProgmanItemAction::Explorer(ExplorerLocation::ControlPanel) },
            ProgmanGroupItem { label: "Print Manager", icon: ProgmanIcon::Printer, action: ProgmanItemAction::None },
            ProgmanGroupItem { label: "Clipboard Viewer", icon: ProgmanIcon::Clipboard, action: ProgmanItemAction::None },
            ProgmanGroupItem { label: "MS-DOS Prompt", icon: ProgmanIcon::MsDos, action: ProgmanItemAction::App(NativeAppKind::CmdPrompt) },
            ProgmanGroupItem { label: "Windows Setup", icon: ProgmanIcon::Setup, action: ProgmanItemAction::Explorer(ExplorerLocation::ControlPanel) },
            ProgmanGroupItem { label: "PIF Editor", icon: ProgmanIcon::PifEdit, action: ProgmanItemAction::App(NativeAppKind::Notepad) },
            ProgmanGroupItem { label: "Read Me", icon: ProgmanIcon::Notepad, action: ProgmanItemAction::App(NativeAppKind::Notepad) },
        ],
        1 => vec![
            ProgmanGroupItem { label: "Notepad", icon: ProgmanIcon::Notepad, action: ProgmanItemAction::App(NativeAppKind::Notepad) },
            ProgmanGroupItem { label: "Paintbrush", icon: ProgmanIcon::Paint, action: ProgmanItemAction::None },
            ProgmanGroupItem { label: "Calculator", icon: ProgmanIcon::Calc, action: ProgmanItemAction::None },
            ProgmanGroupItem { label: "Terminal", icon: ProgmanIcon::MsDos, action: ProgmanItemAction::App(NativeAppKind::CmdPrompt) },
        ],
        2 => vec![
            ProgmanGroupItem { label: "Solitaire", icon: ProgmanIcon::Setup, action: ProgmanItemAction::None },
            ProgmanGroupItem { label: "Minesweeper", icon: ProgmanIcon::Setup, action: ProgmanItemAction::None },
        ],
        _ => vec![
            ProgmanGroupItem { label: "MS-DOS Prompt", icon: ProgmanIcon::MsDos, action: ProgmanItemAction::App(NativeAppKind::CmdPrompt) },
        ],
    }
}

fn xp_task_pane_links(pane: DwmRect) -> Vec<(DwmRect, ExplorerLocation)> {
    let card_x = pane.x + 10;
    let card_w = (pane.w - 20).max(80);
    vec![
        // System Tasks card
        (DwmRect::new(card_x + 6, pane.y + 36, card_w - 12, 20), ExplorerLocation::ControlPanel),
        (DwmRect::new(card_x + 6, pane.y + 57, card_w - 12, 20), ExplorerLocation::ControlPanel),
        (DwmRect::new(card_x + 6, pane.y + 78, card_w - 12, 20), ExplorerLocation::ControlPanel),
        // Other Places card
        (DwmRect::new(card_x + 6, pane.y + 144, card_w - 12, 20), ExplorerLocation::Network),
        (DwmRect::new(card_x + 6, pane.y + 165, card_w - 12, 20), ExplorerLocation::Documents),
        (DwmRect::new(card_x + 6, pane.y + 186, card_w - 12, 20), ExplorerLocation::UsersDir),
        (DwmRect::new(card_x + 6, pane.y + 207, card_w - 12, 20), ExplorerLocation::ControlPanel),
    ]
}

#[derive(Clone, Copy, Debug)]
enum ExplorerEntryIcon {
    Computer,
    SystemDrive,
    HardDisk,
    CdDrive,
    Floppy,
    Folder,
    UserFolder,
    Cmd,
    Notepad,
    Explorer,
    TaskMgr,
    ControlPanel,
    Network,
    CplSystem,
    CplNetwork,
    CplHardware,
    CplPrograms,
    CplUsers,
    CplAppearance,
    CplClock,
    CplEase,
}

#[derive(Clone, Debug)]
struct Win7CmdBtnPlacement {
    index: usize,
    label: String,
    has_dropdown: bool,
    rect: DwmRect,
    text_x: i32,
    chevron_x: i32,
}

#[derive(Clone, Debug)]
struct NavTreeEntry {
    label: String,
    icon: ExplorerEntryIcon,
    target: Option<ExplorerLocation>,
    depth: u8,
    section: Option<&'static str>,
    is_header: bool,
    has_children: bool,
    pinned: bool,
}

fn parity_edition_for(edition: WindowsEdition) -> ParityEdition {
    match edition {
        WindowsEdition::Win31 | WindowsEdition::Win95 => ParityEdition::Win95,
        WindowsEdition::Win98 => ParityEdition::Win98,
        WindowsEdition::WinMe => ParityEdition::WinMe,
        WindowsEdition::WinNt4 => ParityEdition::WinNt4,
        WindowsEdition::Win2000 => ParityEdition::Win2k,
        WindowsEdition::WinXp => ParityEdition::WinXp,
        WindowsEdition::WinVista => ParityEdition::WinVista,
        WindowsEdition::Win7 => ParityEdition::Win7,
        WindowsEdition::Win8 | WindowsEdition::Win81 => ParityEdition::Win81,
        WindowsEdition::Win10 => ParityEdition::Win10,
        WindowsEdition::Win11 => ParityEdition::Win11,
    }
}

fn nav_icon_from_parity(icon: ParityNavIconKind) -> ExplorerEntryIcon {
    match icon {
        ParityNavIconKind::Computer => ExplorerEntryIcon::Computer,
        ParityNavIconKind::LocalDisk => ExplorerEntryIcon::SystemDrive,
        ParityNavIconKind::OpticalDrive => ExplorerEntryIcon::CdDrive,
        ParityNavIconKind::FloppyDrive => ExplorerEntryIcon::Floppy,
        ParityNavIconKind::ControlPanel => ExplorerEntryIcon::ControlPanel,
        ParityNavIconKind::Network | ParityNavIconKind::Homegroup => ExplorerEntryIcon::Network,
        _ => ExplorerEntryIcon::Folder,
    }
}

fn nav_target_from_parity(id: &str, label: &str) -> Option<ExplorerLocation> {
    if id.contains("drive_c") || label.contains("(C:)") {
        Some(ExplorerLocation::DriveC)
    } else if id.contains("drive_d") || label.contains("(D:)") {
        Some(ExplorerLocation::DvdDrive)
    } else if id.contains("control_panel") || label == "Control Panel" {
        Some(ExplorerLocation::ControlPanel)
    } else if id.contains("recycle") || label == "Recycle Bin" {
        Some(ExplorerLocation::RecycleBin)
    } else if id.contains("homegroup") || label == "Homegroup" {
        Some(ExplorerLocation::Homegroup)
    } else if id.contains("network") || label.contains("Network") {
        Some(ExplorerLocation::Network)
    } else if id.contains("onedrive") || label == "OneDrive" {
        Some(ExplorerLocation::OneDrive)
    } else if id.contains("computer") || id.contains("this_pc") || label == "Computer" || label == "This PC" || label == "My Computer" {
        Some(ExplorerLocation::Computer)
    } else if id.contains("quick_access") || label == "Quick access" {
        Some(ExplorerLocation::Computer)
    } else if id.contains("desktop") || label == "Desktop" || label == "Favorites" {
        Some(ExplorerLocation::Desktop)
    } else if id.contains("downloads") || label == "Downloads" {
        Some(ExplorerLocation::Downloads)
    } else if id.contains("recent") || label == "Recent Places" {
        Some(ExplorerLocation::RecentPlaces)
    } else if id.contains("documents") || label == "Documents" || label == "My Documents" || label == "Libraries" {
        Some(ExplorerLocation::Documents)
    } else if id.contains("music") || label == "Music" {
        Some(ExplorerLocation::Music)
    } else if id.contains("pictures") || label == "Pictures" {
        Some(ExplorerLocation::Pictures)
    } else if id.contains("videos") || label == "Videos" {
        Some(ExplorerLocation::Videos)
    } else {
        None
    }
}

fn nav_section_tag(label: &str) -> Option<&'static str> {
    match label {
        "Quick access" => Some("Quick access"),
        "This PC" => Some("This PC"),
        "Favorites" => Some("Favorites"),
        "Libraries" => Some("Libraries"),
        "Computer" => Some("Computer"),
        "My Computer" => Some("My Computer"),
        "Desktop" => Some("Desktop"),
        _ => None,
    }
}

/// Builds the edition-exact Navigation Pane tree directly from
/// `vibe_win::explorer_parity_all_editions::ExplorerNavTree`.
fn nav_tree_entries(edition: WindowsEdition) -> Vec<NavTreeEntry> {
    let mut tree = ParityNavTree::build_for_edition(parity_edition_for(edition), None);
    // Keep Win10/11 "This PC" compact (show Local Disk C: cleanly) matching Explorer default.
    if matches!(edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
        let rows = tree.visible_rows();
        let mut out = Vec::with_capacity(rows.len());
        let mut current_sec: Option<&'static str> = None;
        for row in rows {
            if row.depth == 0 {
                current_sec = nav_section_tag(&row.label);
            }
            // Skip duplicate user-folder leaves under This PC when Quick access already lists them
            if current_sec == Some("This PC")
                && row.depth > 0
                && matches!(
                    row.label.as_str(),
                    "3D Objects" | "Desktop" | "Documents" | "Downloads" | "Music" | "Pictures" | "Videos"
                )
            {
                continue;
            }
            out.push(NavTreeEntry {
                icon: nav_icon_from_parity(row.icon),
                target: nav_target_from_parity(&row.id, &row.label),
                depth: row.depth,
                section: current_sec,
                is_header: row.depth == 0 && row.has_children,
                has_children: row.has_children,
                pinned: row.pinned,
                label: row.label,
            });
        }
        return out;
    }
    let _ = tree.set_expanded("computer", true);
    let rows = tree.visible_rows();
    let mut out = Vec::with_capacity(rows.len());
    let mut current_sec: Option<&'static str> = None;
    for row in rows {
        if row.depth == 0 {
            current_sec = nav_section_tag(&row.label);
        }
        out.push(NavTreeEntry {
            icon: nav_icon_from_parity(row.icon),
            target: nav_target_from_parity(&row.id, &row.label),
            depth: row.depth,
            section: current_sec,
            is_header: row.depth == 0 && row.has_children,
            has_children: row.has_children,
            pinned: row.pinned,
            label: row.label,
        });
    }
    out
}

fn draw_nav_disclosure_triangle(surf: &mut Surface, x: i32, y: i32, expanded: bool, win7_style: bool) {
    if win7_style {
        if expanded {
            // Filled dark-gray right-bottom triangle (◢) matching real Windows 7 Aero TreeView
            let fill = Rgba8::new(82, 92, 106, 255);
            for row in 0..6 {
                for col in (5 - row)..6 {
                    surf.set_pixel(x + col, y + row, fill);
                }
            }
        } else {
            // Hollow right-pointing triangle (▷) matching real Windows 7 Aero TreeView
            let edge = Rgba8::new(134, 146, 162, 255);
            for row in 0..7 {
                let dx = if row <= 3 { row } else { 6 - row };
                surf.set_pixel(x, y + row, edge);
                surf.set_pixel(x + dx, y + row, edge);
            }
        }
    } else {
        let glyph = if expanded { UiGlyph::ChevronDown } else { UiGlyph::ChevronRight };
        draw_ui_glyph_centered(surf, glyph, DwmRect::new(x - 2, y - 2, 10, 10), 8, 1.2, Rgba8::new(112, 118, 128, 255));
    }
}

#[derive(Clone, Debug)]
struct ExplorerEntry {
    label: String,
    sublabel: String,
    icon: ExplorerEntryIcon,
    cpl_icon_key: Option<&'static str>,
    group: &'static str,
    target_loc: Option<ExplorerLocation>,
    target_app: Option<NativeAppKind>,
    capacity_pct: Option<f32>,
    type_str: &'static str,
    size_str: &'static str,
}

impl ExplorerEntry {
    fn cpl(label: &'static str, cpl_icon_key: &'static str, fallback: ExplorerEntryIcon) -> Self {
        Self {
            label: label.into(),
            sublabel: String::new(),
            icon: fallback,
            cpl_icon_key: Some(cpl_icon_key),
            group: "",
            target_loc: None,
            target_app: None,
            capacity_pct: None,
            type_str: "Control Panel",
            size_str: "",
        }
    }
}

fn explorer_content_entries(loc: ExplorerLocation, edition: WindowsEdition, user: &str) -> Vec<ExplorerEntry> {
    match loc {
        ExplorerLocation::Computer => match edition {
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
                ExplorerEntry { label: "Desktop".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders (6)", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Documents".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders (6)", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Downloads".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders (6)", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Music".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders (6)", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Pictures".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders (6)", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Videos".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders (6)", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "38.4 GB free of 64.0 GB".into(), icon: ExplorerEntryIcon::SystemDrive, cpl_icon_key: None, group: "Devices and drives (1)", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: Some(0.40), type_str: "Local Disk", size_str: "64.0 GB" },
            ],
            WindowsEdition::Win11 => vec![
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "38.4 GB free of 64.0 GB".into(), icon: ExplorerEntryIcon::SystemDrive, cpl_icon_key: None, group: "Devices and drives", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: Some(0.40), type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "Desktop".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Documents".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Downloads".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Pictures".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Folders", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ],
            WindowsEdition::Win7 | WindowsEdition::WinVista => vec![
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "38.4 GB free of 64.0 GB".into(), icon: ExplorerEntryIcon::SystemDrive, cpl_icon_key: None, group: "Hard Disk Drives (1)", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: Some(0.40), type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "DVD RW Drive (D:)".into(), sublabel: "CD-ROM".into(), icon: ExplorerEntryIcon::CdDrive, cpl_icon_key: None, group: "Devices with Removable Storage (1)", target_loc: None, target_app: None, capacity_pct: None, type_str: "CD Drive", size_str: "" },
            ],
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => vec![
                ExplorerEntry { label: "3½ Floppy (A:)".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Floppy, cpl_icon_key: None, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "3½-Inch Floppy Disk", size_str: "1.44 MB" },
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "".into(), icon: ExplorerEntryIcon::HardDisk, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: None, type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "CD Drive (D:)".into(), sublabel: "".into(), icon: ExplorerEntryIcon::CdDrive, cpl_icon_key: None, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "CD Drive", size_str: "" },
                ExplorerEntry { label: "Control Panel".into(), sublabel: "".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::ControlPanel), target_app: None, capacity_pct: None, type_str: "System Folder", size_str: "" },
            ],
            _ => vec![
                ExplorerEntry { label: "Shared Documents".into(), sublabel: "File Folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Files Stored on This Computer", target_loc: Some(ExplorerLocation::UsersDir), target_app: None, capacity_pct: None, type_str: "File Folder", size_str: "" },
                ExplorerEntry { label: format!("{user}'s Documents"), sublabel: "File Folder".into(), icon: ExplorerEntryIcon::UserFolder, cpl_icon_key: None, group: "Files Stored on This Computer", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File Folder", size_str: "" },
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "Local Disk".into(), icon: ExplorerEntryIcon::HardDisk, cpl_icon_key: None, group: "Hard Disk Drives", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: None, type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "3.5 Floppy (A:)".into(), sublabel: "3.5-Inch Floppy Disk".into(), icon: ExplorerEntryIcon::Floppy, cpl_icon_key: None, group: "Devices with Removable Storage", target_loc: None, target_app: None, capacity_pct: None, type_str: "Floppy", size_str: "1.44 MB" },
                ExplorerEntry { label: "CD Drive (D:)".into(), sublabel: "CD Drive".into(), icon: ExplorerEntryIcon::CdDrive, cpl_icon_key: None, group: "Devices with Removable Storage", target_loc: None, target_app: None, capacity_pct: None, type_str: "CD Drive", size_str: "" },
            ],
        },
        ExplorerLocation::DriveC => vec![
            ExplorerEntry { label: "Program Files".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: ExplorerLocation::UsersDir.display_title(edition, user), sublabel: "File folder".into(), icon: ExplorerEntryIcon::UserFolder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::UsersDir), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Windows".into(), sublabel: "System folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::WindowsDir), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::WindowsDir => vec![
            ExplorerEntry { label: "System32".into(), sublabel: "System folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::System32Dir), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "explorer.exe".into(), sublabel: "4,482 KB".into(), icon: ExplorerEntryIcon::Explorer, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::Explorer), capacity_pct: None, type_str: "Application", size_str: "4,482 KB" },
            ExplorerEntry { label: "notepad.exe".into(), sublabel: "201 KB".into(), icon: ExplorerEntryIcon::Notepad, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::Notepad), capacity_pct: None, type_str: "Application", size_str: "201 KB" },
        ],
        ExplorerLocation::System32Dir => vec![
            ExplorerEntry { label: "cmd.exe".into(), sublabel: "289 KB".into(), icon: ExplorerEntryIcon::Cmd, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::CmdPrompt), capacity_pct: None, type_str: "Application", size_str: "289 KB" },
            ExplorerEntry { label: "powershell.exe".into(), sublabel: "452 KB".into(), icon: ExplorerEntryIcon::Cmd, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::PowerShell), capacity_pct: None, type_str: "Application", size_str: "452 KB" },
            ExplorerEntry { label: "notepad.exe".into(), sublabel: "201 KB".into(), icon: ExplorerEntryIcon::Notepad, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::Notepad), capacity_pct: None, type_str: "Application", size_str: "201 KB" },
            ExplorerEntry { label: "wordpad.exe".into(), sublabel: "312 KB".into(), icon: ExplorerEntryIcon::Notepad, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::WordPad), capacity_pct: None, type_str: "Application", size_str: "312 KB" },
            ExplorerEntry { label: "regedit.exe".into(), sublabel: "398 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::Regedit), capacity_pct: None, type_str: "Application", size_str: "398 KB" },
            ExplorerEntry { label: "charmap.exe".into(), sublabel: "168 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::CharMap), capacity_pct: None, type_str: "Application", size_str: "168 KB" },
            ExplorerEntry { label: "msinfo32.exe".into(), sublabel: "372 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::MsInfo32), capacity_pct: None, type_str: "Application", size_str: "372 KB" },
            ExplorerEntry { label: "dxdiag.exe".into(), sublabel: "296 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::DxDiag), capacity_pct: None, type_str: "Application", size_str: "296 KB" },
            ExplorerEntry { label: "eventvwr.exe".into(), sublabel: "224 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::EventVwr), capacity_pct: None, type_str: "Application", size_str: "224 KB" },
            ExplorerEntry { label: "perfmon.exe".into(), sublabel: "260 KB".into(), icon: ExplorerEntryIcon::TaskMgr, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::PerfMon), capacity_pct: None, type_str: "Application", size_str: "260 KB" },
            ExplorerEntry { label: "taskmgr.exe".into(), sublabel: "1,128 KB".into(), icon: ExplorerEntryIcon::TaskMgr, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::TaskManager), capacity_pct: None, type_str: "Application", size_str: "1,128 KB" },
            ExplorerEntry { label: "kernel32.dll".into(), sublabel: "768 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "Application extension", size_str: "768 KB" },
            ExplorerEntry { label: "user32.dll".into(), sublabel: "1,692 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "Application extension", size_str: "1,692 KB" },
            ExplorerEntry { label: "shell32.dll".into(), sublabel: "7,420 KB".into(), icon: ExplorerEntryIcon::ControlPanel, cpl_icon_key: None, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "Application extension", size_str: "7,420 KB" },
        ],
        ExplorerLocation::UsersDir => vec![
            ExplorerEntry { label: user.to_string(), sublabel: "User Profile".into(), icon: ExplorerEntryIcon::UserFolder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::UserHome), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Public".into(), sublabel: "Shared folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::UserHome => vec![
            ExplorerEntry { label: "Desktop".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Documents".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Downloads".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Pictures".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::Desktop | ExplorerLocation::Documents | ExplorerLocation::Downloads | ExplorerLocation::Pictures => vec![
            ExplorerEntry { label: "notes.txt".into(), sublabel: "Text Document".into(), icon: ExplorerEntryIcon::Notepad, cpl_icon_key: None, group: "", target_loc: None, target_app: Some(NativeAppKind::Notepad), capacity_pct: None, type_str: "Text Document", size_str: "1 KB" },
        ],
        ExplorerLocation::ControlPanel => {
            if matches!(
                edition,
                WindowsEdition::Win95
                    | WindowsEdition::Win98
                    | WindowsEdition::WinMe
                    | WindowsEdition::WinNt4
                    | WindowsEdition::Win2000
                    | WindowsEdition::WinXp
            ) {
                vec![
                    ExplorerEntry::cpl("Accessibility Options", "accessibility-options", ExplorerEntryIcon::CplEase),
                    ExplorerEntry::cpl("Add Hardware", "add-hardware", ExplorerEntryIcon::CplHardware),
                    ExplorerEntry::cpl("Add or Remove Programs", "add-or-remove-programs", ExplorerEntryIcon::CplPrograms),
                    ExplorerEntry::cpl("Administrative Tools", "administrative-tools", ExplorerEntryIcon::CplSystem),
                    ExplorerEntry::cpl("Automatic Updates", "automatic-updates", ExplorerEntryIcon::CplSystem),
                    ExplorerEntry::cpl("Date and Time", "date-and-time", ExplorerEntryIcon::CplClock),
                    ExplorerEntry::cpl("Display", "display", ExplorerEntryIcon::CplAppearance),
                    ExplorerEntry::cpl("Folder Options", "folder-options", ExplorerEntryIcon::Folder),
                    ExplorerEntry::cpl("Fonts", "fonts", ExplorerEntryIcon::Folder),
                    ExplorerEntry::cpl("Keyboard", "keyboard", ExplorerEntryIcon::CplHardware),
                    ExplorerEntry::cpl("Mouse", "mouse", ExplorerEntryIcon::CplHardware),
                    ExplorerEntry::cpl("Network Connections", "network-connections", ExplorerEntryIcon::CplNetwork),
                    ExplorerEntry::cpl("Power Options", "power-options", ExplorerEntryIcon::CplHardware),
                    ExplorerEntry::cpl("Regional and Language Options", "regional-and-language-options", ExplorerEntryIcon::CplClock),
                    ExplorerEntry::cpl("Scanners and Cameras", "scanners-and-cameras", ExplorerEntryIcon::CplHardware),
                    ExplorerEntry::cpl("Sounds and Audio Devices", "sounds-and-audio-devices", ExplorerEntryIcon::CplHardware),
                    ExplorerEntry::cpl("System", "system", ExplorerEntryIcon::CplSystem),
                    ExplorerEntry::cpl("Taskbar and Start Menu", "taskbar-and-start-menu", ExplorerEntryIcon::CplAppearance),
                    ExplorerEntry::cpl("User Accounts", "user-accounts", ExplorerEntryIcon::CplUsers),
                ]
            } else {
                vec![
                    ExplorerEntry { label: "System and Security".into(), sublabel: "Review computer status".into(), icon: ExplorerEntryIcon::CplSystem, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: None, target_app: Some(NativeAppKind::TaskManager), capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "Network and Internet".into(), sublabel: "View network status".into(), icon: ExplorerEntryIcon::CplNetwork, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: Some(ExplorerLocation::Network), target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "Hardware and Sound".into(), sublabel: "View devices and printers".into(), icon: ExplorerEntryIcon::CplHardware, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "Programs".into(), sublabel: "Uninstall a program".into(), icon: ExplorerEntryIcon::CplPrograms, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "User Accounts".into(), sublabel: format!("Active user: {user}"), icon: ExplorerEntryIcon::CplUsers, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: Some(ExplorerLocation::UserHome), target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "Appearance and Personalization".into(), sublabel: "Change theme and desktop".into(), icon: ExplorerEntryIcon::CplAppearance, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "Clock and Region".into(), sublabel: "Change date and time".into(), icon: ExplorerEntryIcon::CplClock, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                    ExplorerEntry { label: "Ease of Access".into(), sublabel: "Optimize visual display".into(), icon: ExplorerEntryIcon::CplEase, cpl_icon_key: None, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
                ]
            }
        }
        ExplorerLocation::RecycleBin => Vec::new(),
        ExplorerLocation::DvdDrive => Vec::new(),
        ExplorerLocation::RecentPlaces => vec![
            ExplorerEntry { label: "Desktop".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Recent Places", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Documents".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Recent Places", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Downloads".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Recent Places", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::Music => vec![
            ExplorerEntry { label: "Sample Music".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Music", target_loc: None, target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::Videos => vec![
            ExplorerEntry { label: "Sample Videos".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "Videos", target_loc: None, target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::Homegroup => Vec::new(),
        ExplorerLocation::OneDrive => vec![
            ExplorerEntry { label: "Documents".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "OneDrive", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Pictures".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, cpl_icon_key: None, group: "OneDrive", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::Network => vec![
            ExplorerEntry { label: "USER-PC".into(), sublabel: "Workgroup: WORKGROUP".into(), icon: ExplorerEntryIcon::Computer, cpl_icon_key: None, group: "Computer (1)", target_loc: Some(ExplorerLocation::Computer), target_app: None, capacity_pct: None, type_str: "Computer", size_str: "" },
        ],
    }
}

fn layout_explorer_entries(
    content: DwmRect,
    exp: &ExplorerState,
    entries: &[ExplorerEntry],
    edition: WindowsEdition,
) -> Vec<DwmRect> {
    if exp.view_mode == ExplorerViewMode::Details && exp.location != ExplorerLocation::Computer && exp.location != ExplorerLocation::ControlPanel {
        return entries
            .iter()
            .enumerate()
            .map(|(i, _)| DwmRect::new(content.x + 8, content.y + 30 + (i as i32) * 24, (content.w - 16).max(60), 22))
            .collect();
    }
    if is_classic_edition(edition)
        || (exp.location == ExplorerLocation::ControlPanel && entries.first().is_some_and(|e| e.cpl_icon_key.is_some()))
    {
        // Classic Windows 95/98/ME/NT4/2000 Large Icons grid + XP Control Panel icon grid (32x32 centered icon + label below)
        let cell_w = 88;
        let cell_h = 72;
        let cols = ((content.w - 16) / cell_w).max(1) as usize;
        return entries
            .iter()
            .enumerate()
            .map(|(i, _)| {
                let col = (i % cols) as i32;
                let row = (i / cols) as i32;
                DwmRect::new(content.x + 8 + col * cell_w, content.y + 10 + row * cell_h, cell_w - 4, cell_h - 4)
            })
            .collect();
    }
    let mut out = Vec::with_capacity(entries.len());
    let mut y = content.y + 8;
    let mut col = 0usize;
    let mut last_group = "";
    let mut cur_row_h = 44;

    for entry in entries {
        let is_compact_folder = entry.capacity_pct.is_none()
            && entry.sublabel.is_empty()
            && exp.location != ExplorerLocation::ControlPanel;
        let tile_w = if exp.location == ExplorerLocation::ControlPanel {
            246.min((content.w - 28).max(160))
        } else if is_compact_folder {
            180.min((content.w - 28).max(140))
        } else {
            214.min((content.w - 28).max(150))
        };
        let tile_h = if is_compact_folder { 44 } else { 52 };
        let gap_x = if is_compact_folder { 4 } else { 8 };
        let gap_y = if is_compact_folder { 4 } else { 6 };
        let cols = ((content.w - 28 + gap_x) / (tile_w + gap_x)).max(1) as usize;

        if !entry.group.is_empty() && entry.group != last_group {
            if col > 0 {
                y += cur_row_h + gap_y;
                col = 0;
            }
            if !last_group.is_empty() {
                y += 10;
            }
            y += 20;
            last_group = entry.group;
        }
        cur_row_h = tile_h;
        let x = content.x + 14 + (col as i32) * (tile_w + gap_x);
        out.push(DwmRect::new(x, y, tile_w, tile_h));
        col += 1;
        if col >= cols {
            col = 0;
            y += tile_h + gap_y;
        }
    }
    out
}

fn draw_capacity_bar(surf: &mut Surface, r: DwmRect, pct: f32, dark: bool) {
    let pct = pct.clamp(0.0, 1.0);
    let track = if dark { Rgba8::new(56, 62, 74, 255) } else { Rgba8::new(230, 230, 230, 255) };
    let border = if dark { Rgba8::new(82, 90, 106, 255) } else { Rgba8::new(188, 188, 188, 255) };
    let rad = if dark { 4.0 } else { 2.0 };
    fill_rounded_rect_aa(surf, r, rad, rad, rad, rad, track);
    let fill_w = ((r.w - 2) as f32 * pct).round().max(2.0) as i32;
    let fill_r = DwmRect::new(r.x + 1, r.y + 1, fill_w, (r.h - 2).max(1));
    let fill_col = if dark { Rgba8::new(76, 194, 255, 255) } else { Rgba8::new(38, 160, 218, 255) };
    fill_rounded_rect_aa(surf, fill_r, rad, rad, rad, rad, fill_col);
    stroke_rounded_rect_aa(surf, r, rad, rad, rad, rad, border);
}

// ---------------------------------------------------------------------------
// Interactive Inbox App Layouts & Crisp Drawing Primitives (Paint, Calc, TaskMgr)
// ---------------------------------------------------------------------------

fn paint_layout(client: DwmRect, modern: bool) -> (Vec<DwmRect>, DwmRect, Vec<DwmRect>, Vec<DwmRect>) {
    let mut tools = Vec::with_capacity(16);
    let mut swatches = Vec::with_capacity(28);
    let mut sizes = Vec::with_capacity(3);
    if modern {
        // Win7-11 Ribbon Paint: 2 rows of 8 tools on left, 2 rows of 14 swatches on right
        for i in 0..16 {
            let col = (i % 8) as i32;
            let row = (i / 8) as i32;
            tools.push(DwmRect::new(client.x + 8 + col * 24, client.y + 28 + row * 19, 22, 18));
        }
        for i in 0..28 {
            let col = (i % 14) as i32;
            let row = (i / 14) as i32;
            swatches.push(DwmRect::new(client.x + 266 + col * 18, client.y + 28 + row * 18, 16, 16));
        }
        let canvas = DwmRect::new(client.x + 12, client.y + 90, (client.w - 24).min(420).max(80), (client.h - 122).min(280).max(60));
        (tools, canvas, swatches, sizes)
    } else {
        // Classic 95-XP Paint: 2-column x 8-row toolbox on left, 2-row x 14-col palette at bottom
        for i in 0..16 {
            let col = (i % 2) as i32;
            let row = (i / 2) as i32;
            tools.push(DwmRect::new(client.x + 4 + col * 25, client.y + 26 + row * 25, 25, 25));
        }
        for i in 0..3 {
            sizes.push(DwmRect::new(client.x + 11, client.y + 238 + (i as i32) * 18, 34, 15));
        }
        let pal_top = client.bottom() - 60;
        for i in 0..28 {
            let col = (i % 14) as i32;
            let row = (i / 14) as i32;
            swatches.push(DwmRect::new(client.x + 40 + col * 16, pal_top + row * 16, 15, 15));
        }
        let ws_w = (client.w - 60 - 20).max(80);
        let ws_h = (client.h - 92 - 20).max(60);
        let canvas = DwmRect::new(client.x + 60, client.y + 28, ws_w.min(420), ws_h.min(280));
        (tools, canvas, swatches, sizes)
    }
}

fn calc_button_rects(client: DwmRect) -> Vec<(&'static str, DwmRect, bool)> {
    let mut out = Vec::with_capacity(27);
    let top_y = client.y + 60;
    let right_x = client.x + 48;
    let avail_w = (client.w - 60).max(160);
    let act_w = (avail_w - 8) / 3;
    // Top action row: Backspace, CE, C (all red text)
    out.push(("Backspace", DwmRect::new(right_x, top_y, act_w + 4, 25), true));
    out.push(("CE", DwmRect::new(right_x + act_w + 8, top_y, act_w - 2, 25), true));
    out.push(("C", DwmRect::new(right_x + act_w * 2 + 10, top_y, act_w - 2, 25), true));

    // Left memory column: MC, MR, MS, M+ (all red text)
    let grid_y = top_y + 32;
    let row_step = 32;
    for (r, lbl) in ["MC", "MR", "MS", "M+"].iter().enumerate() {
        out.push((lbl, DwmRect::new(client.x + 10, grid_y + (r as i32) * row_step, 34, 27), true));
    }

    // 5-column x 4-row main keypad
    let col_w = ((avail_w - 16) / 5).max(32);
    let rows: [[(&'static str, bool); 5]; 4] = [
        [("7", false), ("8", false), ("9", false), ("/", true), ("sqrt", false)],
        [("4", false), ("5", false), ("6", false), ("*", true), ("%", false)],
        [("1", false), ("2", false), ("3", false), ("-", true), ("1/x", false)],
        [("0", false), ("+/-", false), (".", false), ("+", true), ("=", true)],
    ];
    for (ri, row) in rows.iter().enumerate() {
        for (ci, &(lbl, is_red)) in row.iter().enumerate() {
            let bx = right_x + (ci as i32) * (col_w + 4);
            let by = grid_y + (ri as i32) * row_step;
            out.push((lbl, DwmRect::new(bx, by, col_w, 27), is_red));
        }
    }
    out
}

fn taskmgr_tab_rects(client: DwmRect) -> [(&'static str, DwmRect); 4] {
    let y = client.y + 26;
    [
        ("Applications", DwmRect::new(client.x + 10, y, 76, 20)),
        ("Processes", DwmRect::new(client.x + 87, y, 66, 20)),
        ("Performance", DwmRect::new(client.x + 154, y, 76, 20)),
        ("Networking", DwmRect::new(client.x + 231, y, 70, 20)),
    ]
}

fn draw_surface_line(surf: &mut Surface, x0: i32, y0: i32, x1: i32, y1: i32, col: Rgba8) {
    let mut x = x0;
    let mut y = y0;
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        surf.set_pixel(x, y, col);
        if x == x1 && y == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
    }
}

fn draw_paint_tool_icon(surf: &mut Surface, r: DwmRect, idx: usize) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    let blk = Rgba8::new(0, 0, 0, 255);
    match idx {
        0 => {
            // Free-Form Select (star)
            draw_surface_line(surf, cx, cy - 5, cx + 4, cy + 4, blk);
            draw_surface_line(surf, cx, cy - 5, cx - 4, cy + 4, blk);
            draw_surface_line(surf, cx - 5, cy - 1, cx + 5, cy - 1, blk);
        }
        1 => {
            // Select (dashed rectangle)
            for i in (-5..=5).step_by(2) {
                surf.set_pixel(cx + i, cy - 4, blk);
                surf.set_pixel(cx + i, cy + 4, blk);
            }
            for i in (-4..=4).step_by(2) {
                surf.set_pixel(cx - 5, cy + i, blk);
                surf.set_pixel(cx + 5, cy + i, blk);
            }
        }
        2 => {
            // Eraser (yellow/pink block)
            surf.fill_rect(DwmRect::new(cx - 5, cy - 2, 10, 6), Rgba8::new(255, 224, 102, 255));
            surf.fill_rect(DwmRect::new(cx - 5, cy - 2, 4, 6), Rgba8::new(240, 160, 180, 255));
            stroke_rect(surf, DwmRect::new(cx - 5, cy - 2, 10, 6), blk);
        }
        3 => {
            // Fill bucket (cyan pouring)
            surf.fill_rect(DwmRect::new(cx - 4, cy - 3, 7, 7), Rgba8::new(0, 160, 192, 255));
            stroke_rect(surf, DwmRect::new(cx - 4, cy - 3, 7, 7), blk);
            surf.fill_rect(DwmRect::new(cx - 6, cy + 1, 3, 4), Rgba8::new(0, 128, 192, 255));
        }
        4 => {
            // Pick Color (eyedropper)
            draw_surface_line(surf, cx - 4, cy + 4, cx + 4, cy - 4, blk);
            draw_surface_line(surf, cx - 3, cy + 4, cx + 4, cy - 3, Rgba8::new(0, 160, 192, 255));
            surf.fill_rect(DwmRect::new(cx + 2, cy - 5, 3, 3), blk);
        }
        5 => {
            // Magnifier
            stroke_rounded_rect_aa(surf, DwmRect::new(cx - 5, cy - 5, 8, 8), 4.0, 4.0, 4.0, 4.0, blk);
            draw_surface_line(surf, cx + 1, cy + 1, cx + 5, cy + 5, Rgba8::new(0, 0, 192, 255));
            draw_surface_line(surf, cx + 2, cy + 1, cx + 6, cy + 5, Rgba8::new(0, 0, 192, 255));
        }
        6 => {
            // Pencil (yellow body + red eraser + tip)
            draw_surface_line(surf, cx - 4, cy + 4, cx + 3, cy - 3, Rgba8::new(230, 180, 20, 255));
            draw_surface_line(surf, cx - 3, cy + 4, cx + 4, cy - 3, Rgba8::new(230, 180, 20, 255));
            draw_surface_line(surf, cx - 4, cy + 5, cx + 4, cy - 3, blk);
            surf.fill_rect(DwmRect::new(cx + 2, cy - 5, 3, 3), Rgba8::new(210, 40, 40, 255));
        }
        7 => {
            // Brush
            surf.fill_rect(DwmRect::new(cx - 1, cy - 5, 3, 5), Rgba8::new(210, 180, 30, 255));
            surf.fill_rect(DwmRect::new(cx - 3, cy, 7, 5), Rgba8::new(230, 230, 230, 255));
            stroke_rect(surf, DwmRect::new(cx - 3, cy, 7, 5), blk);
        }
        8 => {
            // Airbrush
            surf.fill_rect(DwmRect::new(cx, cy - 1, 5, 6), Rgba8::new(0, 0, 200, 255));
            stroke_rect(surf, DwmRect::new(cx, cy - 1, 5, 6), blk);
            for (ox, oy) in [(-4, -3), (-2, -4), (-5, -1), (-3, -1), (-4, 1)] {
                surf.set_pixel(cx + ox, cy + oy, Rgba8::new(0, 0, 180, 255));
            }
        }
        9 => {
            // Text ('A')
            draw_text_ft(surf, cx - 4, cy - 6, FontStyle::TahomaBold, 12.0, "A", blk, r.right() - 1);
        }
        10 => {
            // Line
            draw_surface_line(surf, cx - 5, cy - 5, cx + 5, cy + 5, blk);
        }
        11 => {
            // Curve (S-shape)
            draw_surface_line(surf, cx - 3, cy - 5, cx + 2, cy - 1, blk);
            draw_surface_line(surf, cx + 2, cy - 1, cx - 2, cy + 2, blk);
            draw_surface_line(surf, cx - 2, cy + 2, cx + 3, cy + 5, blk);
        }
        12 => {
            // Rectangle
            stroke_rect(surf, DwmRect::new(cx - 5, cy - 4, 11, 8), blk);
        }
        13 => {
            // Polygon
            draw_surface_line(surf, cx - 5, cy + 4, cx - 2, cy - 4, blk);
            draw_surface_line(surf, cx - 2, cy - 4, cx + 4, cy - 4, blk);
            draw_surface_line(surf, cx + 4, cy - 4, cx + 1, cy + 1, blk);
            draw_surface_line(surf, cx + 1, cy + 1, cx + 5, cy + 4, blk);
            draw_surface_line(surf, cx + 5, cy + 4, cx - 5, cy + 4, blk);
        }
        14 => {
            // Ellipse
            stroke_rounded_rect_aa(surf, DwmRect::new(cx - 6, cy - 4, 12, 8), 6.0, 6.0, 6.0, 6.0, blk);
        }
        _ => {
            // Rounded Rectangle
            stroke_rounded_rect_aa(surf, DwmRect::new(cx - 6, cy - 4, 12, 8), 2.5, 2.5, 2.5, 2.5, blk);
        }
    }
}

fn draw_taskmgr_groupbox(surf: &mut Surface, r: DwmRect, title: &str, font: FontStyle, px: f32, bg: Rgba8) {
    let box_r = DwmRect::new(r.x, r.y + 5, r.w, (r.h - 5).max(12));
    stroke_rect(surf, box_r, Rgba8::new(192, 192, 192, 255));
    let (tw, _, _) = measure_text_ft(font, px, title);
    surf.fill_rect(DwmRect::new(r.x + 6, r.y, tw.ceil() as i32 + 6, 12), bg);
    draw_text_ft(surf, r.x + 9, r.y, font, px, title, Rgba8::new(0, 70, 213, 255), r.right() - 4);
}

fn draw_taskmgr_bar_meter(surf: &mut Surface, r: DwmRect, pct: u8, label: &str, font: FontStyle) {
    surf.fill_rect(r, Rgba8::new(0, 0, 0, 255));
    draw_bevel_3d(surf, r, false);
    let inner = DwmRect::new(r.x + 8, r.y + 6, (r.w - 16).max(16), (r.h - 24).max(16));
    let segs = (inner.h / 3).max(4);
    let lit = ((segs as u32 * pct.min(100) as u32) / 100) as i32;
    let half_w = (inner.w - 3) / 2;
    for i in 0..segs {
        let sy = inner.bottom() - (i + 1) * 3;
        let col = if i < lit {
            Rgba8::new(0, 255, 0, 255)
        } else {
            Rgba8::new(0, 64, 0, 255)
        };
        surf.fill_rect(DwmRect::new(inner.x, sy, half_w, 2), col);
        surf.fill_rect(DwmRect::new(inner.x + half_w + 3, sy, half_w, 2), col);
    }
    let (lw, _, _) = measure_text_ft(font, 10.5, label);
    let lx = (r.x + ((r.w as f32 - lw) * 0.5).round() as i32).max(r.x + 2);
    draw_text_ft(surf, lx, r.bottom() - 15, font, 10.5, label, Rgba8::new(0, 255, 0, 255), r.right() - 2);
}

fn draw_taskmgr_graph(surf: &mut Surface, r: DwmRect, samples: &[u8]) {
    surf.fill_rect(r, Rgba8::new(0, 0, 0, 255));
    draw_bevel_3d(surf, r, false);
    let grid_col = Rgba8::new(0, 64, 0, 255);
    let gx0 = r.x + 2;
    let gy0 = r.y + 2;
    let gw = (r.w - 4).max(4);
    let gh = (r.h - 4).max(4);
    for gx in (gx0..gx0 + gw).step_by(12) {
        surf.fill_rect(DwmRect::new(gx, gy0, 1, gh), grid_col);
    }
    for gy in (gy0..gy0 + gh).step_by(12) {
        surf.fill_rect(DwmRect::new(gx0, gy, gw, 1), grid_col);
    }
    if samples.len() >= 2 {
        let line_col = Rgba8::new(0, 255, 0, 255);
        let n = samples.len();
        for i in 0..n - 1 {
            let x0 = gx0 + ((i as i32 * (gw - 1)) / (n as i32 - 1));
            let x1 = gx0 + (((i + 1) as i32 * (gw - 1)) / (n as i32 - 1));
            let y0 = gy0 + gh - 1 - ((samples[i].min(100) as i32 * (gh - 2)) / 100);
            let y1 = gy0 + gh - 1 - ((samples[i + 1].min(100) as i32 * (gh - 2)) / 100);
            draw_surface_line(surf, x0, y0, x1, y1, line_col);
        }
    }
}

/// Renders rotated 90-degree CCW vertical sidebar banner text (for Windows 95/98/2000 Start Menu).
fn draw_vertical_banner_text(
    surf: &mut Surface,
    banner: DwmRect,
    text: &str,
    font: FontStyle,
    px: f32,
    col: Rgba8,
) {
    let (tw, _, _) = measure_text_ft(font, px, text);
    let tmp_w = (tw.ceil() as u32 + 12).min(banner.h.max(24) as u32);
    let tmp_h = banner.w.max(16) as u32;
    let mut tmp = Surface::new(tmp_w, tmp_h, Rgba8::new(0, 0, 0, 0));
    draw_text_ft(&mut tmp, 4, ((tmp_h as i32) - (px.round() as i32)) / 2, font, px, text, col, tmp_w as i32);
    // Blit rotated 90 degrees counter-clockwise anchored at bottom of `banner`
    let base_y = banner.bottom() - 8;
    for sy in 0..tmp_h as i32 {
        for sx in 0..tmp_w as i32 {
            let p = tmp.get_pixel(sx, sy);
            if p.a == 0 {
                continue;
            }
            let dx = banner.x + sy;
            let dy = base_y - sx;
            if dx >= banner.x && dx < banner.right() && dy >= banner.y && dy < banner.bottom() {
                surf.blend_pixel(dx, dy, p);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boots_editions_with_real_assets_and_freetype() {
        for (preset, expected) in [
            ("win31", WindowsEdition::Win31),
            ("win95", WindowsEdition::Win95),
            ("win98", WindowsEdition::Win98),
            ("winme", WindowsEdition::WinMe),
            ("winnt4", WindowsEdition::WinNt4),
            ("win2k", WindowsEdition::Win2000),
            ("winxp", WindowsEdition::WinXp),
            ("tiny7", WindowsEdition::Win7),
            ("tiny81", WindowsEdition::Win81),
            ("tiny10", WindowsEdition::Win10),
            ("tiny11", WindowsEdition::Win11),
        ] {
            let mut eng = NativeWinEngine::from_preset(preset, "");
            assert_eq!(eng.edition(), expected, "preset {preset}");
            assert_eq!(eng.real_exe_fallbacks(), 0, "preset {preset} loaded a real MS EXE");
            assert!(eng.native_launches() > 0, "preset {preset} should launch native processes");

            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            assert_eq!((w, h), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
            assert_eq!(px.len(), (w * h) as usize);
            assert!(px.iter().any(|&p| p != px[0]), "preset {preset} rendered flat frame");
        }
    }

    #[test]
    fn authentic_cmd_banners_and_user_profile() {
        let mut xp = NativeWinEngine::from_preset("winxp", "");
        xp.open_app(NativeAppKind::CmdPrompt);
        let snap = xp.cmd_output_snapshot().unwrap();
        assert!(snap.contains("Microsoft Windows XP [Version 5.1.2600]"));
        assert!(snap.contains("(C) Copyright 1985-2001 Microsoft Corp."));
        assert!(!snap.contains("100% Rust"));
        assert_eq!(user_profile_dir(WindowsEdition::WinXp), "C:\\Documents and Settings\\User");

        crate::type_text(&mut xp, "ver\r");
        let after = xp.cmd_output_snapshot().unwrap();
        assert!(after.contains("C:\\Documents and Settings\\User>ver"));
        assert!(!after.contains("C:\\Users\\dev"));
    }

    #[test]
    fn start_menu_click_and_app_launch() {
        let mut eng = NativeWinEngine::from_preset("tiny10", "");
        assert!(!eng.is_start_menu_open());

        let mut before = Vec::new();
        eng.render(&mut before);

        let sb = eng.start_button_rect();
        let sx = sb.x + sb.w / 2;
        let sy = sb.y + sb.h / 2;
        eng.mouse_abs(sx, sy, 1);
        eng.mouse_abs(sx, sy, 0);
        assert!(eng.is_start_menu_open(), "clicking Start button must open Start menu");

        let mut after_open = Vec::new();
        eng.render(&mut after_open);
        assert_ne!(before, after_open, "opening Start menu must update framebuffer");

        let item0 = eng.start_item_rect(0);
        eng.mouse_abs(item0.x + 12, item0.y + 12, 1);
        eng.mouse_abs(item0.x + 12, item0.y + 12, 0);
        assert!(!eng.is_start_menu_open(), "launching an app closes Start menu");
        assert_eq!(eng.open_window_count(), 1);
    }

    #[test]
    fn keyboard_typing_runs_cmd_and_freetype_renders() {
        let mut eng = NativeWinEngine::from_preset("winxp", "");
        eng.open_app(NativeAppKind::CmdPrompt);
        crate::type_text(&mut eng, "echo HELLO_NATIVE\r");
        let out = eng.cmd_output_snapshot().expect("cmd window should exist");
        assert!(out.contains("HELLO_NATIVE"), "got:\n{out}");

        let (tw, _, _) = measure_text_ft(FontStyle::UiRegular, 13.0, "Command Prompt");
        assert!(tw > 40.0, "FreeType text measurement should be positive, got {tw}");

        let mut px = Vec::new();
        let (w, h) = eng.render(&mut px);
        assert_eq!((w, h), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
    }

    #[test]
    fn live_display_resize_updates_framebuffer() {
        let mut eng = NativeWinEngine::from_preset("tiny11", "");
        eng.open_app(NativeAppKind::TaskManager);

        let (w1, h1) = eng.request_display_resize(1280, 720);
        assert_eq!((w1, h1), (1280, 720));
        let mut px = Vec::new();
        let (rw, rh) = eng.render(&mut px);
        assert_eq!((rw, rh), (1280, 720));
        assert_eq!(px.len(), 1280 * 720);

        let (w2, h2) = eng.request_display_resize(800, 600);
        assert_eq!((w2, h2), (800, 600));
        let (rw2, rh2) = eng.render(&mut px);
        assert_eq!((rw2, rh2), (800, 600));
        assert_eq!(px.len(), 800 * 600);
    }

    fn save_rgba_u32_png(path: &str, w: u32, h: u32, px: &[u32]) {
        let mut bytes = Vec::with_capacity(px.len() * 4);
        for &p in px {
            let b = p.to_le_bytes();
            bytes.extend_from_slice(&[b[0], b[1], b[2], 255]);
        }
        let sp = RgbaSprite::new(w, h, bytes).expect("valid sprite");
        sp.save_png(std::path::Path::new(path)).expect("save png");
    }

    #[test]
    fn explorer_navigation_menus_context_and_multi_user() {
        let mut xp = NativeWinEngine::from_preset("winxp", "");
        assert_eq!(xp.active_username(), "User");
        assert_eq!(xp.active_profile_dir(), "C:\\Documents and Settings\\User");

        let wid = xp.open_app(NativeAppKind::Explorer);
        assert_eq!(xp.explorer_location(wid), Some(ExplorerLocation::Computer));

        // Click File menu in XP Explorer menubar
        let bounds = xp.windows.iter().find(|w| w.id == wid).unwrap().bounds;
        let (_, _, _, client, _) = xp.window_layout(bounds);
        let file_r = xp_explorer_menubar_rects(client)[0].1;
        xp.mouse_abs(file_r.x + 8, file_r.y + 8, 1);
        xp.mouse_abs(file_r.x + 8, file_r.y + 8, 0);
        assert!(xp.has_popup_menu(), "clicking File must open Explorer dropdown");

        // Click "Open" (first item) to navigate to Local Disk (C:)
        let open_r = xp.popup_menu.as_ref().unwrap().item_rect(0);
        xp.mouse_abs(open_r.x + 12, open_r.y + 10, 1);
        xp.mouse_abs(open_r.x + 12, open_r.y + 10, 0);
        assert!(!xp.has_popup_menu());
        assert_eq!(xp.explorer_location(wid), Some(ExplorerLocation::DriveC));

        // Click Back button to return to My Computer
        xp.mouse_abs(client.x + 20, client.y + 36, 1);
        xp.mouse_abs(client.x + 20, client.y + 36, 0);
        assert_eq!(xp.explorer_location(wid), Some(ExplorerLocation::Computer));

        // Right-click desktop opens context menu
        xp.mouse_abs(900, 100, 2);
        xp.mouse_abs(900, 100, 0);
        assert!(xp.has_popup_menu(), "right-clicking desktop must open context menu");
    }

    #[test]
    fn win31_progman_renders_and_opens_menus() {
        let mut w31 = NativeWinEngine::from_preset("win31", "");
        assert_eq!(w31.open_window_count(), 1);
        let bounds = w31.windows[0].bounds;
        let (_, _, _, client, _) = w31.window_layout(bounds);
        let win_menu_r = progman_menubar_rects(client)[2].1; // Window menu
        w31.mouse_abs(win_menu_r.x + 10, win_menu_r.y + 8, 1);
        w31.mouse_abs(win_menu_r.x + 10, win_menu_r.y + 8, 0);
        assert!(w31.has_popup_menu(), "Program Manager Window menu should open");
    }

    #[test]
    fn renders_parity_screenshots_for_all_eras() {
        // 1. Win 3.1 Program Manager
        {
            let mut eng = NativeWinEngine::from_preset("win31", "");
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            save_rgba_u32_png("/tmp/parity-win31-progman.png", w, h, &px);
            save_rgba_u32_png("/tmp/refactor-win31.png", w, h, &px);
        }
        // 2. Win XP Explorer (My Computer) + Luna Start Menu
        {
            let mut eng = NativeWinEngine::from_preset("winxp", "");
            let wid = eng.open_app(NativeAppKind::Explorer);
            if let Some(w) = eng.windows.iter_mut().find(|w| w.id == wid) {
                w.bounds.x = 240;
                w.bounds.y = 32;
            }
            eng.toggle_start_menu();
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            save_rgba_u32_png("/tmp/parity-winxp-explorer.png", w, h, &px);
            save_rgba_u32_png("/tmp/refactor-winxp.png", w, h, &px);
        }
        // 3. Win 7 Aero Explorer (Computer) + Aero Start Menu
        {
            let mut eng = NativeWinEngine::from_preset("tiny7", "");
            let wid = eng.open_app(NativeAppKind::Explorer);
            if let Some(w) = eng.windows.iter_mut().find(|w| w.id == wid) {
                w.bounds.x = 246;
                w.bounds.y = 28;
            }
            eng.toggle_start_menu();
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            save_rgba_u32_png("/tmp/parity-win7-explorer.png", w, h, &px);
            save_rgba_u32_png("/tmp/refactor-win7.png", w, h, &px);
        }
        // 4. Win 10 Explorer (This PC) + collapsed default Ribbon
        {
            let mut eng = NativeWinEngine::from_preset("tiny10", "");
            eng.open_app(NativeAppKind::Explorer);
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            save_rgba_u32_png("/tmp/parity-win10-explorer.png", w, h, &px);
            save_rgba_u32_png("/tmp/refactor-win10.png", w, h, &px);
        }
        // 5. Win 11 Light Mica Explorer (This PC) + Light Mica Centered Start Menu
        {
            let mut eng = NativeWinEngine::from_preset("tiny11", "");
            let wid = eng.open_app(NativeAppKind::Explorer);
            if let Some(w) = eng.windows.iter_mut().find(|w| w.id == wid) {
                w.bounds.x = 132;
                w.bounds.y = 20;
            }
            eng.toggle_start_menu();
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            save_rgba_u32_png("/tmp/parity-win11-explorer.png", w, h, &px);
            save_rgba_u32_png("/tmp/refactor-win11.png", w, h, &px);
        }
    }

    #[test]
    fn interactive_paint_calc_taskmgr_and_classic_parity() {
        // 1. Live MS Paint drawing + live Calculator math (7 * 6 = 42) on Windows XP
        {
            let mut xp = NativeWinEngine::from_preset("winxp", "");
            let paint_id = xp.open_app(NativeAppKind::Paint);
            if let Some(w) = xp.windows.iter_mut().find(|w| w.id == paint_id) {
                w.bounds.x = 96;
                w.bounds.y = 26;
            }
            let paint_bounds = xp.windows.iter().find(|w| w.id == paint_id).unwrap().bounds;
            let (_, _, _, p_client, _) = xp.window_layout(paint_bounds);
            let (tools, canvas_r, swatches, _) = paint_layout(p_client, false);

            // Pick Brush tool (index 7) and red swatch (index 16)
            xp.mouse_abs(tools[7].x + 10, tools[7].y + 10, 1);
            xp.mouse_abs(tools[7].x + 10, tools[7].y + 10, 0);
            xp.mouse_abs(swatches[16].x + 6, swatches[16].y + 6, 1);
            xp.mouse_abs(swatches[16].x + 6, swatches[16].y + 6, 0);

            // Draw a live red diagonal stroke across the white canvas
            xp.mouse_abs(canvas_r.x + 30, canvas_r.y + 30, 1);
            xp.mouse_abs(canvas_r.x + 140, canvas_r.y + 90, 1);
            xp.mouse_abs(canvas_r.x + 220, canvas_r.y + 50, 1);
            xp.mouse_abs(canvas_r.x + 220, canvas_r.y + 50, 0);

            // Pick blue swatch (index 20) and draw a rectangle (tool 12)
            xp.mouse_abs(swatches[20].x + 6, swatches[20].y + 6, 1);
            xp.mouse_abs(swatches[20].x + 6, swatches[20].y + 6, 0);
            xp.mouse_abs(tools[12].x + 10, tools[12].y + 10, 1);
            xp.mouse_abs(tools[12].x + 10, tools[12].y + 10, 0);
            xp.mouse_abs(canvas_r.x + 60, canvas_r.y + 120, 1);
            xp.mouse_abs(canvas_r.x + 240, canvas_r.y + 210, 1);
            xp.mouse_abs(canvas_r.x + 240, canvas_r.y + 210, 0);

            let painted_px = xp.windows.iter().find(|w| w.id == paint_id).unwrap().paint.non_white_pixel_count();
            assert!(painted_px > 200, "interactive Paint stroke must draw pixels onto canvas, got {painted_px}");

            // Open Calculator beside Paint and click 7 * 6 = -> 42.
            let calc_id = xp.open_app(NativeAppKind::Calculator);
            if let Some(w) = xp.windows.iter_mut().find(|w| w.id == calc_id) {
                w.bounds.x = 720;
                w.bounds.y = 84;
            }
            let calc_bounds = xp.windows.iter().find(|w| w.id == calc_id).unwrap().bounds;
            let (_, _, _, c_client, _) = xp.window_layout(calc_bounds);
            let btns = calc_button_rects(c_client);
            for key in ["7", "*", "6", "="] {
                let (_, br, _) = btns.iter().find(|(l, _, _)| *l == key).expect("calc button");
                xp.mouse_abs(br.x + br.w / 2, br.y + br.h / 2, 1);
                xp.mouse_abs(br.x + br.w / 2, br.y + br.h / 2, 0);
            }
            let calc_disp = xp.windows.iter().find(|w| w.id == calc_id).unwrap().calc.display.clone();
            assert_eq!(calc_disp, "42.", "Calculator 7*6= must equal 42., got {calc_disp}");

            let mut px = Vec::new();
            let (w, h) = xp.render(&mut px);
            save_rgba_u32_png("/tmp/parity3-winxp-paint.png", w, h, &px);
        }

        // 2. Win XP Task Manager (Performance tab) + Control Panel (18 classic XP icons!)
        {
            let mut xp = NativeWinEngine::from_preset("winxp", "");
            let cpl_id = xp.open_explorer_at(ExplorerLocation::ControlPanel);
            if let Some(w) = xp.windows.iter_mut().find(|w| w.id == cpl_id) {
                w.bounds.x = 34;
                w.bounds.y = 22;
                w.bounds.w = 640;
                w.bounds.h = 460;
            }
            let cpl_entries = explorer_content_entries(ExplorerLocation::ControlPanel, WindowsEdition::WinXp, "User");
            assert!(cpl_entries.len() >= 18, "XP Control Panel should have >=18 classic icons, got {}", cpl_entries.len());

            let tm_id = xp.open_app(NativeAppKind::TaskManager);
            if let Some(w) = xp.windows.iter_mut().find(|w| w.id == tm_id) {
                w.bounds.x = 528;
                w.bounds.y = 220;
            }
            let tm_bounds = xp.windows.iter().find(|w| w.id == tm_id).unwrap().bounds;
            let (_, _, _, tm_client, _) = xp.window_layout(tm_bounds);
            let perf_tab = taskmgr_tab_rects(tm_client)[2].1;
            xp.mouse_abs(perf_tab.x + 12, perf_tab.y + 8, 1);
            xp.mouse_abs(perf_tab.x + 12, perf_tab.y + 8, 0);
            assert_eq!(xp.windows.iter().find(|w| w.id == tm_id).unwrap().taskmgr.active_tab, 2);

            let mut px = Vec::new();
            let (w, h) = xp.render(&mut px);
            save_rgba_u32_png("/tmp/parity3-winxp-taskmgr.png", w, h, &px);
        }

        // 3. Win 98 desktop (#008080 teal) + classic Start Menu + My Computer
        {
            let mut w98 = NativeWinEngine::from_preset("win98", "");
            let wid = w98.open_app(NativeAppKind::Explorer);
            if let Some(w) = w98.windows.iter_mut().find(|w| w.id == wid) {
                w.bounds.x = 248;
                w.bounds.y = 36;
            }
            w98.toggle_start_menu();
            let mut px = Vec::new();
            let (w, h) = w98.render(&mut px);
            // Verify teal background pixel at top-right
            let top_right = px[(20 * w + (w - 20)) as usize].to_le_bytes();
            assert_eq!((top_right[0], top_right[1], top_right[2]), (0, 128, 128), "Win98 desktop must be #008080 teal");
            save_rgba_u32_png("/tmp/parity3-win98.png", w, h, &px);
        }

        // 4. Win 2000 desktop (#3A6EA5 steel blue) + classic Start Menu + Calculator
        {
            let mut w2k = NativeWinEngine::from_preset("win2k", "");
            let cid = w2k.open_app(NativeAppKind::Calculator);
            if let Some(w) = w2k.windows.iter_mut().find(|w| w.id == cid) {
                w.bounds.x = 340;
                w.bounds.y = 110;
            }
            let tid = w2k.open_app(NativeAppKind::TaskManager);
            if let Some(w) = w2k.windows.iter_mut().find(|w| w.id == tid) {
                w.bounds.x = 520;
                w.bounds.y = 210;
            }
            w2k.toggle_start_menu();
            let mut px = Vec::new();
            let (w, h) = w2k.render(&mut px);
            let top_right = px[(20 * w + (w - 20)) as usize].to_le_bytes();
            assert_eq!((top_right[0], top_right[1], top_right[2]), (58, 110, 165), "Win2000 desktop must be #3A6EA5 steel blue");
            save_rgba_u32_png("/tmp/parity3-win2k.png", w, h, &px);
        }
    }

    #[test]
    fn live_fx_clock_volume_aero_snap_run_winver_and_all_classic_editions() {
        // 1. All 14 Windows editions boot 100% natively in Rust (including win101, win203, win30, win95, tiny81)
        for preset in [
            "win101", "win203", "win30", "win31", "win95", "win98", "winme",
            "winnt4", "win2k", "winxp", "tiny7", "tiny81", "tiny10", "tiny11",
        ] {
            let mut eng = NativeWinEngine::from_preset(preset, "");
            assert_eq!(eng.real_exe_fallbacks(), 0, "{preset} must have 0 MS EXE fallbacks");
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            assert_eq!((w, h), (DEFAULT_WIDTH, DEFAULT_HEIGHT), "{preset} resolution");
            assert!(px.iter().any(|&p| p != px[0]), "{preset} rendered flat frame");
        }

        // 2. Win 1.01 & Win 2.03 boot into MS-DOS Executive and clicking CALC.EXE launches Calculator
        {
            let mut w101 = NativeWinEngine::from_preset("win101", "");
            assert_eq!(w101.sub_edition(), ClassicSubEdition::Win101);
            assert_eq!(w101.effective_edition_name(), "Windows 1.01");
            assert_eq!(w101.windows.len(), 1);
            assert_eq!(w101.windows[0].app, NativeAppKind::MsDosExecutive);
            let bounds = w101.windows[0].bounds;
            let (_, _, _, client, _) = w101.window_layout(bounds);
            // Click first entry (CALC.EXE) at (client.x + 24, client.y + 64)
            w101.mouse_abs(client.x + 24, client.y + 64, 1);
            w101.mouse_abs(client.x + 24, client.y + 64, 0);
            assert!(
                w101.windows.iter().any(|w| w.app == NativeAppKind::Calculator),
                "Clicking CALC.EXE in Win 1.01 MS-DOS Executive must launch Calculator"
            );

            let w203 = NativeWinEngine::from_preset("win203", "");
            assert_eq!(w203.sub_edition(), ClassicSubEdition::Win203);
            assert_eq!(w203.windows[0].app, NativeAppKind::MsDosExecutive);
        }

        // 3. Win 11: Aero Snap left-half via drag + drag-away restore + Clock flyout + Volume flyout + Snap Layouts hover
        {
            let mut w11 = NativeWinEngine::from_preset("tiny11", "");
            let exp_id = w11.open_app(NativeAppKind::Explorer);
            let orig_bounds = w11.windows.iter().find(|w| w.id == exp_id).unwrap().bounds;
            // Start dragging Explorer titlebar
            let tx = orig_bounds.x + 120;
            let ty = orig_bounds.y + 12;
            w11.mouse_abs(tx, ty, 1);
            // Drag to left screen edge (x <= 12) -> live snap preview activates
            w11.mouse_abs(6, 200, 1);
            assert!(w11.snap_preview_rect.is_some(), "Dragging to left edge must activate Aero Snap preview");
            // Release -> snaps to exact left half of work area
            w11.mouse_abs(6, 200, 0);
            let snapped = w11.windows.iter().find(|w| w.id == exp_id).unwrap().bounds;
            let work_h = DEFAULT_HEIGHT as i32 - w11.taskbar_height();
            assert_eq!(snapped, DwmRect::new(0, 0, DEFAULT_WIDTH as i32 / 2, work_h));
            assert!(w11.snap_preview_rect.is_none());

            // Drag away from snapped window -> restores original pre-snap size
            w11.mouse_abs(120, 12, 1);
            w11.mouse_abs(220, 80, 1);
            w11.mouse_abs(220, 80, 0);
            let restored = w11.windows.iter().find(|w| w.id == exp_id).unwrap().bounds;
            assert_eq!((restored.w, restored.h), (orig_bounds.w, orig_bounds.h), "Dragging away must restore pre-snap size");

            // Snap left again for the Win 11 visual verification screenshot
            let b = w11.windows.iter().find(|w| w.id == exp_id).unwrap().bounds;
            w11.mouse_abs(b.x + 100, b.y + 12, 1);
            w11.mouse_abs(4, 180, 1);
            w11.mouse_abs(4, 180, 0);

            // Click Volume / Quick Settings pill -> opens live Volume/Quick Settings flyout
            let vol_r = w11.taskbar_volume_rect();
            w11.mouse_abs(vol_r.x + vol_r.w / 2, vol_r.y + vol_r.h / 2, 1);
            w11.mouse_abs(vol_r.x + vol_r.w / 2, vol_r.y + vol_r.h / 2, 0);
            assert!(w11.is_volume_flyout_open(), "Clicking volume tray must open Volume flyout");

            // Click Clock -> opens live Clock & Calendar flyout (closes Volume flyout)
            let clk_r = w11.taskbar_clock_rect();
            w11.mouse_abs(clk_r.x + clk_r.w / 2, clk_r.y + clk_r.h / 2, 1);
            w11.mouse_abs(clk_r.x + clk_r.w / 2, clk_r.y + clk_r.h / 2, 0);
            assert!(w11.is_clock_flyout_open(), "Clicking taskbar clock must open Clock/Calendar flyout");
            assert!(!w11.is_volume_flyout_open());

            let mut px = Vec::new();
            let (w, h) = w11.render(&mut px);
            save_rgba_u32_png("/tmp/rust100-win11-flyout.png", w, h, &px);
        }

        // 4. Win 95: Win+R opens Run dialog, typing "calc\r" launches Calculator, Start menu + Run dialog rendered
        {
            let mut w95 = NativeWinEngine::from_preset("win95", "");
            // Press Win+R (0x5B down, 0x13 down, 0x13 up, 0xDB up)
            w95.key(0x5B);
            w95.key(0x13);
            w95.key(0x93);
            w95.key(0xDB);
            assert!(w95.windows.iter().any(|w| w.app == NativeAppKind::RunDialog), "Win+R must open Run dialog");

            // Type "calc\r" -> launches Calculator and closes Run dialog
            crate::type_text(&mut w95, "calc\r");
            assert!(w95.windows.iter().any(|w| w.app == NativeAppKind::Calculator), "Run 'calc' must launch Calculator");
            assert!(!w95.windows.iter().any(|w| w.app == NativeAppKind::RunDialog), "Run dialog must close after launch");

            // Position Calculator nicely, reopen Run dialog with pre-typed "winver", and open Start Menu
            if let Some(c) = w95.windows.iter_mut().find(|w| w.app == NativeAppKind::Calculator) {
                c.bounds.x = 640;
                c.bounds.y = 86;
            }
            let run_id = w95.open_app(NativeAppKind::RunDialog);
            if let Some(r) = w95.windows.iter_mut().find(|w| w.id == run_id) {
                r.bounds.x = 264;
                r.bounds.y = 390;
                r.run_input = "winver".to_string();
            }
            w95.toggle_start_menu();

            let mut px = Vec::new();
            let (w, h) = w95.render(&mut px);
            save_rgba_u32_png("/tmp/rust100-win95.png", w, h, &px);
        }

        // 5. Win XP: Run "winver\r" opens About Windows + Volume flyout + Alt+Tab cycling
        {
            let mut xp = NativeWinEngine::from_preset("winxp", "");
            xp.open_app(NativeAppKind::RunDialog);
            crate::type_text(&mut xp, "winver\r");
            assert!(xp.windows.iter().any(|w| w.app == NativeAppKind::AboutWindows), "Run 'winver' must open About Windows");

            // Open a second window and verify Alt+Tab cycles windows
            let calc_id = xp.open_app(NativeAppKind::Calculator);
            assert_eq!(xp.focused_win, Some(calc_id));
            xp.key(0x38); // Alt down
            xp.key(0x0F); // Tab down
            assert!(xp.is_alt_tab_active(), "Alt+Tab must activate task switcher overlay");
            xp.key(0xB8); // Alt up -> focuses previous window (AboutWindows)
            assert!(!xp.is_alt_tab_active());
            let focused_app = xp.windows.iter().find(|w| Some(w.id) == xp.focused_win).map(|w| w.app);
            assert_eq!(focused_app, Some(NativeAppKind::AboutWindows), "Alt+Tab must switch focus to About Windows");

            // Close Calculator and open Volume flyout beside About Windows for visual verification
            xp.close_window(calc_id);
            let vol_r = xp.taskbar_volume_rect();
            xp.mouse_abs(vol_r.x + vol_r.w / 2, vol_r.y + vol_r.h / 2, 1);
            xp.mouse_abs(vol_r.x + vol_r.w / 2, vol_r.y + vol_r.h / 2, 0);
            assert!(xp.is_volume_flyout_open(), "Clicking XP tray volume must open Volume flyout");

            let mut px = Vec::new();
            let (w, h) = xp.render(&mut px);
            save_rgba_u32_png("/tmp/rust100-winxp-winver.png", w, h, &px);
        }
    }

    #[test]
    fn wave194_powershell_and_all_extra_inbox_apps_live() {
        let mut eng = NativeWinEngine::from_preset("tiny10", "");
        let mut desktop_px = Vec::new();
        let (dw, dh) = eng.render(&mut desktop_px);
        assert_eq!((dw, dh), (DEFAULT_WIDTH, DEFAULT_HEIGHT));

        let launch_cases: &[(&str, NativeAppKind)] = &[
            ("powershell", NativeAppKind::PowerShell),
            ("regedit", NativeAppKind::Regedit),
            ("wordpad", NativeAppKind::WordPad),
            ("charmap", NativeAppKind::CharMap),
            ("msinfo32", NativeAppKind::MsInfo32),
            ("dxdiag", NativeAppKind::DxDiag),
            ("eventvwr", NativeAppKind::EventVwr),
            ("perfmon", NativeAppKind::PerfMon),
        ];

        for &(cmd, expected_app) in launch_cases {
            // Launch via RunDialog (Win+R)
            eng.open_app(NativeAppKind::RunDialog);
            crate::type_text(&mut eng, &format!("{cmd}\r"));
            assert!(
                !eng.windows.iter().any(|w| w.app == NativeAppKind::RunDialog),
                "RunDialog must close after launching '{cmd}'"
            );
            let win_id = eng
                .windows
                .iter()
                .rev()
                .find(|w| w.app == expected_app)
                .map(|w| w.id)
                .unwrap_or_else(|| panic!("Run '{cmd}' must open {expected_app:?}"));

            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            assert_eq!((w, h), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
            assert_eq!(px.len(), (w * h) as usize);
            assert_ne!(px, desktop_px, "Rendered frame for {expected_app:?} must differ from empty desktop");
            // Verify non-blank (multiple distinct colors in framebuffer)
            let first = px[0];
            assert!(px.iter().any(|&p| p != first), "Rendered frame for {expected_app:?} must not be blank");

            eng.close_window(win_id);
        }

        // Verify aliases (`write`, `resmon`) via RunDialog and `cmd.exe`
        eng.open_app(NativeAppKind::RunDialog);
        crate::type_text(&mut eng, "write\r");
        assert!(eng.windows.iter().any(|w| w.app == NativeAppKind::WordPad), "Run 'write' must open WordPad");
        eng.open_app(NativeAppKind::RunDialog);
        crate::type_text(&mut eng, "resmon\r");
        assert!(
            eng.windows.iter().any(|w| w.app == NativeAppKind::PerfMon && w.perfmon.as_ref().is_some_and(|p| p.view_resmon)),
            "Run 'resmon' must open Performance/Resource Monitor in Resource Monitor view"
        );

        // Launch PowerShell from cmd.exe and verify live Get-Process + Get-ChildItem execution
        eng.windows.clear();
        eng.focused_win = None;
        eng.open_app(NativeAppKind::CmdPrompt);
        crate::type_text(&mut eng, "powershell\r");
        assert!(
            eng.windows.iter().any(|w| w.app == NativeAppKind::PowerShell),
            "cmd.exe 'powershell' must launch PowerShell console"
        );

        // Verify authentic dark-blue #012456 console pixels in rendered frame
        let mut ps_px = Vec::new();
        eng.render(&mut ps_px);
        let ps_blue = u32::from_le_bytes([1, 36, 86, 255]);
        let blue_count = ps_px.iter().filter(|&&p| p == ps_blue).count();
        assert!(blue_count > 10_000, "PowerShell console must render #012456 dark-blue background, got {blue_count} pixels");

        // Run live PowerShell commands
        crate::type_text(&mut eng, "Get-Process\r");
        crate::type_text(&mut eng, "Get-ChildItem\r");
        let ps_out = eng
            .powershell_output_snapshot()
            .expect("PowerShell window should have output snapshot");
        assert!(
            ps_out.contains("System") && ps_out.contains("ProcessName"),
            "PowerShell Get-Process must list live processes, got:\n{ps_out}"
        );
        assert!(
            ps_out.contains("Documents") && ps_out.contains("Desktop"),
            "PowerShell Get-ChildItem must list user profile directories, got:\n{ps_out}"
        );

        // Interactive checks on WordPad, DxDiag, EventVwr, PerfMon
        let wp_id = eng.open_app(NativeAppKind::WordPad);
        crate::type_text(&mut eng, " LIVE_EDIT");
        let wp_text = eng
            .windows
            .iter()
            .find(|w| w.id == wp_id)
            .and_then(|w| w.wordpad.as_ref())
            .map(|wp| wp.app.plain_text())
            .unwrap_or_default();
        assert!(wp_text.contains("LIVE_EDIT"), "WordPad must accept live keyboard edits, got:\n{wp_text}");

        let dx_id = eng.open_app(NativeAppKind::DxDiag);
        let dx_bounds = eng.windows.iter().find(|w| w.id == dx_id).unwrap().bounds;
        let (_, _, _, dx_client, _) = eng.window_layout(dx_bounds);
        eng.mouse_abs(dx_client.x + 120, dx_client.y + 20, 1);
        eng.mouse_abs(dx_client.x + 120, dx_client.y + 20, 0);
        assert_eq!(
            eng.windows.iter().find(|w| w.id == dx_id).unwrap().dxdiag.as_ref().unwrap().app.active_tab,
            DxDiagTab::Display,
            "Clicking DxDiag Display tab must switch active tab"
        );

        let pm_id = eng.open_app(NativeAppKind::PerfMon);
        let before_samples = eng
            .windows
            .iter()
            .find(|w| w.id == pm_id)
            .unwrap()
            .perfmon
            .as_ref()
            .unwrap()
            .sample_step;
        eng.run(1000);
        let after_samples = eng
            .windows
            .iter()
            .find(|w| w.id == pm_id)
            .unwrap()
            .perfmon
            .as_ref()
            .unwrap()
            .sample_step;
        assert!(after_samples > before_samples, "PerfMon must record live samples on engine tick");
    }

    #[test]
    fn win7_udwm_exact_aero_glass_live_wiring() {
        for edition in [WindowsEdition::Win7, WindowsEdition::WinVista] {
            let mut eng = NativeWinEngine::new(edition);
            // Taskbar geometry matches exact Win7 uDWM metrics: 40px height, 54x40 Start Orb, 60x38 tiles.
            assert_eq!(eng.taskbar_height(), 40);
            let start = eng.start_button_rect();
            assert_eq!(start.w, 54);
            assert_eq!(start.h, 40);
            let pinned = eng.pinned_taskbar_rects();
            assert!(!pinned.is_empty());
            assert_eq!(pinned[0].1.w, 60);
            assert_eq!(pinned[0].1.h, 38);

            // Open Explorer + Notepad so we have both inactive (Explorer) and active (Notepad) Aero Glass windows.
            let exp_id = eng.open_explorer_at(ExplorerLocation::Computer);
            let note_id = eng.open_app(NativeAppKind::Notepad);
            let note_bounds = eng.windows.iter().find(|w| w.id == note_id).unwrap().bounds;
            let (min_btn, max_btn, close_btn, client, tb_h) = eng.window_layout(note_bounds);
            assert_eq!(min_btn.w, 26);
            assert_eq!(max_btn.w, 26);
            assert_eq!(close_btn.w, 44);
            assert_eq!(close_btn.h, 18);
            assert_eq!(tb_h, 29);
            assert_eq!(client.x, note_bounds.x + 8);
            assert_eq!(client.y, note_bounds.y + 29);

            // Render normal frame vs Close-hovered frame and verify glowing red Close pill reacts live.
            let mut fb_normal = Vec::new();
            eng.render(&mut fb_normal);
            eng.mouse_abs(close_btn.x + 12, close_btn.y + 10, 0);
            let mut fb_hover = Vec::new();
            eng.render(&mut fb_hover);
            assert_ne!(fb_normal, fb_hover, "Hovering Win7 Close button must trigger live red glow");

            // Clicking Show Desktop 15px glass sliver minimizes all windows, clicking again restores them.
            let ty = eng.height as i32 - eng.taskbar_height();
            eng.mouse_abs(eng.width as i32 - 5, ty + 20, 1);
            eng.mouse_abs(eng.width as i32 - 5, ty + 20, 0);
            assert!(eng.windows.iter().all(|w| w.minimized), "Show Desktop sliver must minimize all windows");
            eng.mouse_abs(eng.width as i32 - 5, ty + 20, 1);
            eng.mouse_abs(eng.width as i32 - 5, ty + 20, 0);
            assert!(eng.windows.iter().any(|w| w.id == exp_id && !w.minimized), "Second Show Desktop click must restore windows");
        }
    }

    #[test]
    fn wave251_classic_aliased_fonts_and_per_edition_explorer_parity() {
        // 1. Strict era-locked fonts: Classic editions MUST use 1-bit aliased Classic* fonts (never Segoe UI).
        for ed in [
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
        ] {
            let reg = edition_ui_regular(ed);
            let bold = edition_ui_bold(ed);
            assert!(reg.is_aliased(), "{ed:?} regular font must be 1-bit aliased");
            assert!(bold.is_aliased(), "{ed:?} bold font must be 1-bit aliased");
            assert_eq!(edition_ui_px(ed), 11.0, "{ed:?} UI size must be 11px (8pt @ 96 DPI)");
            if let Some(p) = resolve_font_path(reg) {
                let s = p.to_string_lossy().to_ascii_lowercase();
                assert!(!s.contains("segoe"), "{ed:?} must NEVER resolve to Segoe UI, got {s}");
            }
        }
        assert_eq!(edition_ui_regular(WindowsEdition::WinXp), FontStyle::TahomaRegular);
        assert_eq!(edition_ui_px(WindowsEdition::WinXp), 11.0);
        assert_eq!(edition_ui_regular(WindowsEdition::Win7), FontStyle::UiRegular);
        assert_eq!(edition_ui_regular(WindowsEdition::Win10), FontStyle::UiRegular);
        assert_eq!(edition_ui_regular(WindowsEdition::Win11), FontStyle::UiRegular);

        // 2. Classic My Computer must be a plain 4-object Large Icons grid with ZERO XP group headers.
        for ed in [WindowsEdition::Win95, WindowsEdition::Win98, WindowsEdition::Win2000] {
            let entries = explorer_content_entries(ExplorerLocation::Computer, ed, "User");
            assert_eq!(entries.len(), 4, "{ed:?} My Computer must have 4 classic objects");
            assert!(
                entries.iter().all(|e| e.group.is_empty()),
                "{ed:?} My Computer must not have XP group headers"
            );
            assert_eq!(entries[0].label, "3½ Floppy (A:)");
            assert_eq!(entries[1].label, "Local Disk (C:)");
            assert_eq!(entries[2].label, "CD Drive (D:)");
            assert_eq!(entries[3].label, "Control Panel");
        }

        // 3. WinXP My Computer must retain XP grouped views (Files Stored on This Computer / Hard Disk Drives).
        let xp_entries = explorer_content_entries(ExplorerLocation::Computer, WindowsEdition::WinXp, "User");
        assert!(xp_entries.iter().any(|e| e.group == "Files Stored on This Computer"));
        assert!(xp_entries.iter().any(|e| e.group == "Hard Disk Drives"));
        assert!(xp_entries.iter().any(|e| e.group == "Devices with Removable Storage"));

        // 4. Render Explorer frames for Win2000, Win98, and WinXP and verify distinct edition output.
        for (ed, out_path) in [
            (WindowsEdition::Win2000, "/tmp/win2k-v4.png"),
            (WindowsEdition::Win98, "/tmp/win98-v4.png"),
            (WindowsEdition::WinXp, "/tmp/winxp-v4.png"),
        ] {
            let mut eng = NativeWinEngine::new(ed);
            let _ = eng.open_explorer_at(ExplorerLocation::Computer);
            let mut px = Vec::new();
            let (w, h) = eng.render(&mut px);
            assert_eq!((w, h), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
            assert_eq!(px.len(), (w * h) as usize);
            save_rgba_u32_png(out_path, w, h, &px);
        }
    }

    #[test]
    fn wave266_real_xp_luna_sprites_and_explorer_go_button() {
        // 1. Verify RealXpLunaSprites loads real NT 5.1 Luna Blue BMPs when present on disk.
        if std::path::Path::new(NT51_LUNA_BLUE_DIR).is_dir() {
            let lr = real_xp_luna_sprites().expect("RealXpLunaSprites must load from NT5.1 luna/blue");
            let sb = lr.start_button.as_ref().expect("startbutton.bmp");
            assert_eq!((sb.width, sb.height), (99, 99));
            let sbf = lr.start_button_flag.as_ref().expect("startbuttonflag.bmp");
            assert_eq!((sbf.width, sbf.height), (24, 18));
            let fc = lr.frame_caption.as_ref().expect("framecaption.bmp");
            assert_eq!((fc.width, fc.height), (66, 58));
            assert!(lr.caption_button.is_some());
            assert!(lr.close_button.is_some());
            assert!(lr.minimize_glyph.is_some());
            assert!(lr.maximize_glyph.is_some());
            assert!(lr.restore_glyph.is_some());
            assert!(lr.close_glyph.is_some());
            assert!(lr.taskbar_bg.is_some());
            assert!(lr.taskbar_tray.is_some());
            assert!(lr.taskband_button.is_some());
            assert!(lr.start_user_panel.is_some());
            assert!(lr.start_logoff_bg.is_some());
            assert!(lr.start_more_prog_arrow.is_some());
            // Verify magenta transparency key on startbutton.bmp bottom-right corner
            let br_off = (((sb.height - 1) * sb.width + (sb.width - 1)) * 4) as usize;
            assert_eq!(sb.pixels[br_off + 3], 0, "startbutton.bmp #FF00FF must decode to alpha=0");
            // Verify red transparency key on taskbartray.bmp top-left corner
            let tray = lr.taskbar_tray.as_ref().unwrap();
            assert_eq!(tray.pixels[3], 0, "taskbartray.bmp #FF0000 must decode to alpha=0");
        }

        // 2. Render WinXP with My Computer Explorer (positioned cleanly beside Start Menu) + Start Menu open.
        let mut eng = NativeWinEngine::new(WindowsEdition::WinXp);
        // Disable captured atlas replay if any so the real Luna BMP sprites are rendered directly.
        eng.captured_atlas = None;
        let exp_id = eng.open_explorer_at(ExplorerLocation::Computer);
        if let Some(w) = eng.windows.iter_mut().find(|w| w.id == exp_id) {
            w.bounds = DwmRect::new(404, 48, 592, 460);
        }
        // Verify the flat XP Explorer Go button sits on #ECE9D8 (not a green pill behind the "Go" text).
        let mut px_no_menu = Vec::new();
        let (w, h) = eng.render(&mut px_no_menu);
        assert_eq!((w, h), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
        let exp_bounds = eng.windows.iter().find(|w| w.id == exp_id).unwrap().bounds;
        let (_, _, _, client, _) = eng.window_layout(exp_bounds);
        let addr_box_right = client.x + 60 + (client.w - 118).max(80);
        let go_r = DwmRect::new(addr_box_right + 5, client.y + 61, 46, 22);
        // Right side behind "Go" text (top-right corner of go_r) must be flat #ECE9D8, not green!
        let sample_x = (go_r.right() - 2) as usize;
        let sample_y = (go_r.y + 1) as usize;
        let p = px_no_menu[sample_y * (w as usize) + sample_x];
        let (r, g, b) = ((p & 0xFF) as u8, ((p >> 8) & 0xFF) as u8, ((p >> 16) & 0xFF) as u8);
        assert!(
            r > 220 && g > 220 && b > 200,
            "XP Go button background must be flat #ECE9D8, got RGB=({r},{g},{b})"
        );
        // Left 20x20 icon inside go_r must be green!
        let gx = (go_r.x + 4) as usize;
        let gy = (go_r.y + 4) as usize;
        let gp = px_no_menu[gy * (w as usize) + gx];
        let (gr, gg, gb) = ((gp & 0xFF) as u8, ((gp >> 8) & 0xFF) as u8, ((gp >> 16) & 0xFF) as u8);
        assert!(
            gg > gr + 30 && gg > gb + 30,
            "XP Go 20x20 icon must be green, got RGB=({gr},{gg},{gb})"
        );

        // Open Start Menu so /tmp/winxp-v6-real-luna.png shows desktop + Explorer + Start Menu + Taskbar!
        let sb_rect = eng.start_button_rect();
        eng.mouse_abs(sb_rect.x + 20, sb_rect.y + 12, 1);
        eng.mouse_abs(sb_rect.x + 20, sb_rect.y + 12, 0);
        assert!(eng.is_start_menu_open(), "Clicking XP Start button must open Start Menu");
        // Move cursor away from Start button flag so the real flag + "start" text are unobstructed in the PNG.
        eng.mouse_abs(240, 180, 0);

        let mut px = Vec::new();
        let (w, h) = eng.render(&mut px);
        save_rgba_u32_png("/tmp/winxp-v6-real-luna.png", w, h, &px);
    }
}
