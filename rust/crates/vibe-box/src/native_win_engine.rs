//! Native Rust Windows desktop engine (`--engine=native`).
//!
//! Runs directly on `vibe-win` (`native_win_host`, `explorer_hot`, `explorer_classic`,
//! `dwm_exact`, `cmd_conhost_exact`) and `vibe-kernel` (`NtRegistry`, `NtObjectManager`,
//! `ServiceControlManager`, `NtFastKernel`), rendering with FreeType TrueType/OpenType fonts
//! and real Windows sprites, icons, Aero chrome, and wallpapers via `pe_rsrc_loader`.

use std::collections::HashMap;
use std::ffi::{CString, c_char, c_int};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use vibe_kernel::nt::boot_fast::NtFastKernel;
use vibe_kernel::nt::object_manager::NtObjectManager;
use vibe_kernel::nt::registry::{NtRegistry, RegValue};
use vibe_kernel::nt::scm::ServiceControlManager;
use vibe_win::cmd_conhost_exact::CmdRuntime;
use vibe_win::dwm_exact::{
    ColorizationParams, DwmStyle, FrameMetrics, Rect as DwmRect, Rgba8, Surface,
    apply_win7_aero_glass_pixel,
};
use vibe_win::explorer_classic::{ClassicExplorerEdition, ClassicExplorerHost};
use vibe_win::explorer_hot::{
    DesktopHostState, ExplorerEdition, ShellTrayHost, StartHotController, StartVisibility,
    TrayHitTarget,
};
use vibe_win::multi_user::{MultiUserSessionManager, ProfileLayout};
use vibe_win::native_win_host::{NativeWindowsSession, WindowsEdition};

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};
use crate::pe_rsrc_loader::{RgbaSprite, WindowsAssetPack, find_public_dir};
use crate::ui_capture::{CapturedDrawCall, CapturedUiAtlas, LoadedSprite};
use crate::win_exact_metrics::{
    CommandBarButtonSpec, DesktopIconMetrics, DrawShadowTextParams, ExplorerChromeMetrics,
    ShadowKernelSize, TaskbarMetrics, UiGlyph, draw_ui_glyph_centered, layout_command_bar_buttons,
};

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

/// Resolves a preset name, window title, or snapshot path to a `WindowsEdition`.
pub fn edition_from_preset(title: &str, snapshot: &str) -> WindowsEdition {
    let combined = format!("{} {}", title, snapshot).to_ascii_lowercase();
    if combined.contains("win31") || combined.contains("windows 3.") || combined.contains("win30") {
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
    Notepad,
    Explorer,
    TaskManager,
    ProgramManager,
}

impl NativeAppKind {
    fn title(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::CmdPrompt => "Command Prompt",
            Self::Notepad => "Untitled - Notepad",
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
            Self::TaskManager => "Task Manager",
            Self::ProgramManager => "Program Manager",
        }
    }

    fn exe_name(self) -> &'static str {
        match self {
            Self::CmdPrompt => "cmd.exe",
            Self::Notepad => "notepad.exe",
            Self::Explorer => "explorer.exe",
            Self::TaskManager => "taskmgr.exe",
            Self::ProgramManager => "progman.exe",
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
    WindowsDir,
    System32Dir,
    UsersDir,
    UserHome,
    Documents,
    Desktop,
    Downloads,
    Pictures,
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
            Self::Pictures => match edition {
                WindowsEdition::WinXp => "My Pictures".into(),
                _ => "Pictures".into(),
            },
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
            Self::Pictures => {
                if nt5 {
                    format!("C:\\Documents and Settings\\{user}\\My Documents\\My Pictures")
                } else {
                    format!("C:\\Users\\{user}\\Pictures")
                }
            }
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
            Self::Documents => vec![(comp, Self::Computer), (self.display_title(edition, user), Self::Documents)],
            Self::Desktop => vec![(comp, Self::Computer), ("Desktop".into(), Self::Desktop)],
            Self::Downloads => vec![(comp, Self::Computer), ("Downloads".into(), Self::Downloads)],
            Self::Pictures => vec![(comp, Self::Computer), (self.display_title(edition, user), Self::Pictures)],
            Self::ControlPanel => vec![("Control Panel".into(), Self::ControlPanel), ("All Control Panel Items".into(), Self::ControlPanel)],
            Self::RecycleBin => vec![("Recycle Bin".into(), Self::RecycleBin)],
            Self::Network => vec![(self.display_title(edition, user), Self::Network)],
        }
    }

    fn parent(self) -> Option<ExplorerLocation> {
        match self {
            Self::Computer => None,
            Self::DriveC | Self::Documents | Self::Desktop | Self::Downloads | Self::Pictures | Self::ControlPanel | Self::RecycleBin | Self::Network => Some(Self::Computer),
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

#[derive(Clone, Debug)]
enum PopupMenuAction {
    NoOp,
    CloseWindow(u32),
    OpenApp(NativeAppKind),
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
    minimized: bool,
    cmd_lines: Vec<String>,
    cmd_input: String,
    notepad_lines: Vec<String>,
    explorer: ExplorerState,
    progman: ProgmanState,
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
    TahomaRegular,
    TahomaBold,
    TahomaBoldItalic,
    MonoClassic,
    SegoeMdl2,
    SegoeFluentIcons,
    Marlett,
}

fn edition_ui_regular(edition: WindowsEdition) -> FontStyle {
    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => FontStyle::TahomaRegular,
        _ => FontStyle::UiRegular,
    }
}

fn edition_ui_bold(edition: WindowsEdition) -> FontStyle {
    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => FontStyle::TahomaBold,
        _ => FontStyle::UiBold,
    }
}

fn edition_ui_bold_italic(edition: WindowsEdition) -> FontStyle {
    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => FontStyle::TahomaBoldItalic,
        _ => FontStyle::UiBoldItalic,
    }
}

fn edition_mono(edition: WindowsEdition) -> FontStyle {
    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => FontStyle::MonoClassic,
        _ => FontStyle::Mono,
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
        FontStyle::TahomaRegular => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahoma.ttf"));
                candidates.push(wf.join("micross.ttf"));
                candidates.push(wf.join("segoeui.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"));
        }
        FontStyle::TahomaBold => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahomabd.ttf"));
                candidates.push(wf.join("tahoma.ttf"));
                candidates.push(wf.join("segoeuib.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"));
        }
        FontStyle::TahomaBoldItalic => {
            if let Some(ref wf) = win_fonts {
                candidates.push(wf.join("tahomabd.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"));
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

/// Draws crisp FreeType anti-aliased text where `y` is the top of the text box.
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
        for yy in 0..g.h {
            let py = gy + yy;
            if py < 0 || py >= surf.height as i32 {
                continue;
            }
            for xx in 0..g.w {
                let px_x = gx + xx;
                if px_x < 0 || px_x >= max_x || px_x >= surf.width as i32 {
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
        pen += g.advance;
    }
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
pub struct NativeWinEngine {
    edition: WindowsEdition,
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
    last_clicked_icon: Option<u32>,
    shift_down: bool,
    ticks: u64,
}

impl NativeWinEngine {
    pub fn from_preset(title: &str, snapshot: &str) -> Self {
        Self::new(edition_from_preset(title, snapshot))
    }

    pub fn new(edition: WindowsEdition) -> Self {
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
        let shortcuts = vec![
            DesktopShortcut { id: 1, label: computer_label, app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy, selected: false },
            DesktopShortcut { id: 2, label: "Recycle Bin", app: NativeAppKind::Explorer, x: grid_ox, y: grid_oy + cell_h, selected: false },
            DesktopShortcut { id: 3, label: "Command Prompt", app: NativeAppKind::CmdPrompt, x: grid_ox, y: grid_oy + cell_h * 2, selected: false },
            DesktopShortcut { id: 4, label: "Notepad", app: NativeAppKind::Notepad, x: grid_ox, y: grid_oy + cell_h * 3, selected: false },
            DesktopShortcut { id: 5, label: "Task Manager", app: NativeAppKind::TaskManager, x: grid_ox, y: grid_oy + cell_h * 4, selected: false },
        ];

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
            last_clicked_icon: None,
            shift_down: false,
            ticks: 0,
        };

        if edition == WindowsEdition::Win31 {
            engine.open_app(NativeAppKind::ProgramManager);
        }

        engine.boot_elapsed = t0.elapsed();
        engine
    }

    /// Exact desktop icon grid origin `(x, y)` and vertical cell step per edition.
    /// Measured from real VMs at 96 DPI:
    /// - WinXP/9x/2k: 32x32 icons in 75x75 cells, origin (2, 2).
    /// - Win7: 48x48 icons in 74x90 cells, origin (4, 4).
    /// - Win10/11: 48x48 slot (40px max visible glyph) in 74x86 cells, origin (2, 2), matching
    ///   real Tiny11/Tiny10 Recycle Bin bbox x=[20..57], y=[10..51] and label y=[60..75].
    fn desktop_icon_grid_origin_and_step(edition: WindowsEdition) -> (i32, i32, i32) {
        match edition {
            WindowsEdition::Win11 | WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => (2, 2, 86),
            WindowsEdition::WinVista | WindowsEdition::Win7 => (4, 4, 90),
            _ => (2, 2, 75),
        }
    }

    fn desktop_icon_cell_size(edition: WindowsEdition) -> (i32, i32) {
        match edition {
            WindowsEdition::Win11 | WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => (74, 86),
            WindowsEdition::WinVista | WindowsEdition::Win7 => (74, 90),
            _ => (75, 75),
        }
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
            WindowsEdition::Win7 | WindowsEdition::WinVista => DwmRect::new(4, ty - 4, 48, 44),
            WindowsEdition::WinXp => DwmRect::new(0, ty, 98, th),
            _ => DwmRect::new(2, ty + 3, 62, th - 6),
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
                let mut x = 62;
                self.pinned_items
                    .iter()
                    .map(|&item| {
                        let r = DwmRect::new(x, ty + 1, 46, th - 2);
                        x += 48;
                        (item, r)
                    })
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

    pub fn has_popup_menu(&self) -> bool {
        self.popup_menu.is_some()
    }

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
                let w = 392.min(self.width as i32 - 16);
                let h = 418.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            WindowsEdition::WinXp => {
                let w = 380.min(self.width as i32 - 16);
                let h = 408.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            _ => {
                let w = 236.min(self.width as i32 - 16);
                let h = 256.min(work_h - 8);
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
                DwmRect::new(menu.x + 54, menu.y + 44 + (index as i32) * 44, 198, 40)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                DwmRect::new(menu.x + 12, menu.y + 14 + (index as i32) * 44, 224, 40)
            }
            WindowsEdition::WinXp => {
                DwmRect::new(menu.x + 8, menu.y + 62 + (index as i32) * 46, 186, 42)
            }
            _ => DwmRect::new(menu.x + 28, menu.y + 10 + (index as i32) * 42, menu.w - 34, 38),
        }
    }

    /// Clickable secondary items in the Start Menu (right column places, Live Tiles, Recommended).
    fn start_menu_extra_targets(&self) -> Vec<(DwmRect, PopupMenuAction)> {
        let menu = self.start_menu_rect();
        let mut out = Vec::new();
        match self.edition {
            WindowsEdition::WinXp => {
                let rx = menu.x + 202;
                let rw = menu.w - 208;
                let places = [
                    (62, ExplorerLocation::Documents),
                    (90, ExplorerLocation::Pictures),
                    (118, ExplorerLocation::Documents),
                    (146, ExplorerLocation::Computer),
                    (182, ExplorerLocation::ControlPanel),
                    (210, ExplorerLocation::Network),
                ];
                for (dy, loc) in places {
                    out.push((DwmRect::new(rx, menu.y + dy, rw, 26), PopupMenuAction::OpenExplorerAt(loc)));
                }
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let rx = menu.x + 248;
                let rw = menu.w - 256;
                let places = [
                    (54, ExplorerLocation::UserHome),
                    (82, ExplorerLocation::Documents),
                    (110, ExplorerLocation::Pictures),
                    (138, ExplorerLocation::Documents),
                    (174, ExplorerLocation::Computer),
                    (210, ExplorerLocation::ControlPanel),
                    (238, ExplorerLocation::Network),
                ];
                for (dy, loc) in places {
                    out.push((DwmRect::new(rx, menu.y + dy, rw, 26), PopupMenuAction::OpenExplorerAt(loc)));
                }
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let tx = menu.x + 266;
                out.push((DwmRect::new(tx, menu.y + 44, 114, 92), PopupMenuAction::OpenExplorerAt(ExplorerLocation::Computer)));
                out.push((DwmRect::new(tx + 120, menu.y + 44, 114, 92), PopupMenuAction::OpenApp(NativeAppKind::CmdPrompt)));
                out.push((DwmRect::new(tx, menu.y + 142, 114, 92), PopupMenuAction::OpenApp(NativeAppKind::Notepad)));
                out.push((DwmRect::new(tx + 120, menu.y + 142, 114, 92), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(tx, menu.y + 240, 234, 82), PopupMenuAction::OpenApp(NativeAppKind::TaskManager)));
            }
            WindowsEdition::Win11 => {
                let cell_w = (menu.w - 48) / 4;
                // Row 2 of Pinned (Control Panel, Recycle Bin)
                out.push((DwmRect::new(menu.x + 24, menu.y + 170, cell_w - 6, 70), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(menu.x + 24 + cell_w, menu.y + 170, cell_w - 6, 70), PopupMenuAction::OpenExplorerAt(ExplorerLocation::RecycleBin)));
                // Recommended items
                let rec_y = menu.y + 286;
                let hw = (menu.w - 56) / 2;
                out.push((DwmRect::new(menu.x + 24, rec_y, hw, 42), PopupMenuAction::OpenApp(NativeAppKind::Notepad)));
                out.push((DwmRect::new(menu.x + 32 + hw, rec_y, hw, 42), PopupMenuAction::OpenExplorerAt(ExplorerLocation::DriveC)));
                out.push((DwmRect::new(menu.x + 24, rec_y + 46, hw, 42), PopupMenuAction::OpenExplorerAt(ExplorerLocation::ControlPanel)));
                out.push((DwmRect::new(menu.x + 32 + hw, rec_y + 46, hw, 42), PopupMenuAction::OpenExplorerAt(ExplorerLocation::System32Dir)));
            }
            _ => {}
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
            NativeAppKind::Notepad => (560, 380),
            NativeAppKind::Explorer => (760, 510),
            NativeAppKind::TaskManager => (560, 380),
            NativeAppKind::ProgramManager => (740, 520),
        };
        let w = dw.min(self.width as i32 - 32).max(260);
        let h = dh.min(work_h - 24).max(180);
        let (base_x, base_y) = if app == NativeAppKind::ProgramManager {
            (((self.width as i32 - w) / 2).max(16), ((work_h - h) / 2).max(16))
        } else {
            (120, 38)
        };
        let x = (base_x + offset).min((self.width as i32 - w - 8).max(8));
        let y = (base_y + offset).min((work_h - h - 8).max(8));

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

        self.windows.push(NativeWindow {
            id,
            app,
            title,
            bounds: DwmRect::new(x, y, w, h),
            minimized: false,
            cmd_lines,
            cmd_input: String::new(),
            notepad_lines,
            explorer,
            progman: ProgmanState::default(),
        });
        self.focused_win = Some(id);
        self.set_start_menu_open(false);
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
                let bw = 21;
                let bh = 21;
                let by = b.y + 5;
                let close = DwmRect::new(b.x + b.w - 4 - bw, by, bw, bh);
                let max = DwmRect::new(close.x - 2 - bw, by, bw, bh);
                let min = DwmRect::new(max.x - 2 - bw, by, bw, bh);
                let client = DwmRect::new(b.x + 3, b.y + tb_h, (b.w - 6).max(1), (b.h - tb_h - 3).max(1));
                (min, max, close, client, tb_h)
            }
            WindowsEdition::WinVista | WindowsEdition::Win7 => {
                let tb_h = 30;
                let cw = 49;
                let mw = 29;
                let bh = 20;
                let by = b.y + 1;
                let close = DwmRect::new(b.x + b.w - 6 - cw, by, cw, bh);
                let max = DwmRect::new(close.x - mw, by, mw, bh);
                let min = DwmRect::new(max.x - mw, by, mw, bh);
                let client = DwmRect::new(b.x + 6, b.y + tb_h, (b.w - 12).max(1), (b.h - tb_h - 6).max(1));
                (min, max, close, client, tb_h)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let tb_h = 30;
                let bw = 46;
                let bh = 29;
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
                PopupMenuItem::item("About Windows", "", PopupMenuAction::OpenApp(NativeAppKind::CmdPrompt)),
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
                PopupMenuItem::item("Run...", "", PopupMenuAction::OpenApp(NativeAppKind::CmdPrompt)),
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
                PopupMenuItem::item("About Program Manager...", "", PopupMenuAction::OpenApp(NativeAppKind::CmdPrompt)),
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
            self.toggle_start_menu();
            return;
        }

        if self.is_start_menu_open() {
            let menu_rect = self.start_menu_rect();
            if menu_rect.contains(x, y) {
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

        // Check open windows top-to-bottom.
        let hit_win = self
            .windows
            .iter()
            .enumerate()
            .rev()
            .find(|(_, w)| !w.minimized && w.bounds.contains(x, y))
            .map(|(idx, w)| (idx, w.id, w.bounds, w.app));

        if let Some((_, id, bounds, app)) = hit_win {
            let (min_btn, _max_btn, close_btn, client, tb_h) = self.window_layout(bounds);
            if close_btn.contains(x, y) {
                self.close_window(id);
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
                NativeAppKind::Explorer => {
                    self.handle_explorer_click(id, client, x, y);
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
                // Aero Command Bar: dynamically laid out via layout_command_bar_buttons
                let cb = DwmRect::new(client.x, client.y + 36, client.w, 31);
                let specs = Self::win7_command_bar_specs();
                let layout = layout_command_bar_buttons(cb, &specs, 16, |label| {
                    measure_text_ft(FontStyle::UiRegular, 12.0, label).0.ceil() as i32
                });
                for btn in &layout.placed {
                    if btn.rect.contains(x, y) {
                        match btn.index {
                            0 => self.open_explorer_dropdown(win_id, 6, btn.rect.x, btn.rect.bottom()),
                            4 => self.explorer_navigate(win_id, ExplorerLocation::ControlPanel),
                            _ => {}
                        }
                        return;
                    }
                }
                let body_top = client.y + 67;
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
                // 3. Body: XP Common Tasks pane OR Folders tree + Content
                let body_top = client.y + 86;
                let body_h = (client.bottom() - 22 - body_top).max(40);
                let left_w = 186;
                if exp.show_folders_pane || ed != WindowsEdition::WinXp {
                    if self.handle_nav_tree_click(win_id, DwmRect::new(client.x, body_top, left_w, body_h), x, y) {
                        return;
                    }
                } else {
                    // XP Common Tasks clickable links
                    let links = xp_task_pane_links(DwmRect::new(client.x, body_top, left_w, body_h));
                    for (r, loc) in links {
                        if r.contains(x, y) {
                            self.explorer_navigate(win_id, loc);
                            return;
                        }
                    }
                }
                let content_rect = DwmRect::new(client.x + left_w, body_top, (client.w - left_w).max(80), body_h);
                self.handle_explorer_content_click(win_id, content_rect, &exp, x, y);
            }
        }
    }

    fn handle_nav_tree_click(&mut self, win_id: u32, pane: DwmRect, x: i32, y: i32) -> bool {
        if !pane.contains(x, y) {
            return false;
        }
        let items = nav_tree_entries(self.edition);
        let mut cy = pane.y + 8;
        for entry in items {
            let row = DwmRect::new(pane.x + 4, cy, pane.w - 8, 22);
            if row.contains(x, y) {
                if let Some(loc) = entry.target {
                    self.explorer_navigate(win_id, loc);
                }
                return true;
            }
            cy += 24;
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
        let rects = layout_explorer_entries(content, exp, &entries);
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

    fn handle_char_input(&mut self, ch: char) {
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
            _ => {}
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
            start.x + start.w + 10
        };
        let btn_w = 152;
        let mut out = Vec::with_capacity(self.windows.len());
        for w in &self.windows {
            if x + btn_w > self.width as i32 - 124 {
                break;
            }
            out.push((w.id, DwmRect::new(x, ty + 3, btn_w, th - 6)));
            x += btn_w + 4;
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

    fn sprite_for_app(&self, app: NativeAppKind) -> Option<&RgbaSprite> {
        match app {
            NativeAppKind::CmdPrompt => self.assets.icon_cmd.as_ref(),
            NativeAppKind::Notepad => self.assets.icon_notepad.as_ref(),
            NativeAppKind::Explorer => self.assets.icon_explorer.as_ref().or(self.assets.icon_computer.as_ref()),
            NativeAppKind::TaskManager => self.assets.icon_taskmgr.as_ref(),
            NativeAppKind::ProgramManager => self.assets.icon_computer.as_ref(),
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
        let icon_sz = dm.icon_size as u32;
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
                NativeAppKind::Explorer => self.assets.icon_computer.as_ref(),
                other => self.sprite_for_app(other),
            };
            let ix = icon.x + (cell_w - icon_sz as i32) / 2;
            let iy = icon.y + 4;
            if let Some(sp) = sprite {
                // Real Windows 10/11 48x48 .ico frames carry ~4-6px internal transparent padding
                // (e.g., Recycle Bin visible opaque bounds are 36x42 in Tiny11 and 38x42 in Tiny10).
                // Scale down unpadded square PNGs proportionally so their visible opaque extent
                // never exceeds `dm.icon_visual_max_px`, keeping every desktop icon visually uniform.
                let max_vis = dm.icon_visual_max_px.max(16) as f32;
                let (draw_w, draw_h) = if let Some((_, _, ow, oh)) = sp.opaque_bounds() {
                    let scale_to_slot = icon_sz as f32 / (sp.width.max(sp.height).max(1) as f32);
                    let vis_max = (ow.max(oh) as f32) * scale_to_slot;
                    if vis_max > max_vis {
                        let shrink = max_vis / vis_max;
                        let s = ((icon_sz as f32) * shrink).round().clamp(16.0, icon_sz as f32) as u32;
                        (s, s)
                    } else {
                        (icon_sz, icon_sz)
                    }
                } else {
                    (icon_sz, icon_sz)
                };
                let dx = ix + ((icon_sz as i32) - (draw_w as i32)) / 2;
                let dy = iy + ((icon_sz as i32) - (draw_h as i32)) / 2;
                blit_sprite_scaled(surf, sp, dx, dy, draw_w, draw_h);
            } else {
                fill_rounded_rect_aa(surf, DwmRect::new(ix, iy, icon_sz as i32, icon_sz as i32), 5.0, 5.0, 5.0, 5.0, Rgba8::new(72, 132, 214, 255));
            }

            // Edition-exact desktop icon label (Tahoma 11px on XP/classic, Segoe UI 12px on Win7+)
            // with genuine 5x5 Gaussian `DrawShadowText` halo on XP+.
            let label_y = iy + icon_sz as i32 + dm.icon_to_label_gap;
            let (lw, _, _) = measure_text_ft(font_style, font_px, icon.label);
            let lines: Vec<&str> = if lw <= wrap_w || !icon.label.contains(' ') {
                vec![icon.label]
            } else if let Some((l1, l2)) = icon.label.split_once(' ') {
                vec![l1, l2]
            } else {
                vec![icon.label]
            };

            for (line_idx, line) in lines.iter().enumerate() {
                let (w_line, _, _) = measure_text_ft(font_style, font_px, line);
                let tx = (icon.x + ((cell_w as f32 - w_line) * 0.5).round() as i32).max(2);
                let ty = label_y + (line_idx as i32) * dm.label_line_height;
                if let Some(bg) = dm.opaque_label_bg {
                    let pill = DwmRect::new(tx - 2, ty - 1, w_line.ceil() as i32 + 4, dm.label_line_height);
                    surf.fill_rect(pill, if icon.selected { dm.selection_fill } else { bg });
                    draw_text_ft(surf, tx, ty, font_style, font_px, line, dm.label_color, surf.width as i32 - 2);
                } else {
                    draw_text_shadow_gaussian_ft(
                        surf,
                        tx,
                        ty,
                        font_style,
                        font_px,
                        line,
                        dm.label_color,
                        &dm.shadow,
                        surf.width as i32 - 2,
                    );
                }
            }
        }
    }

    fn draw_windows(&mut self, surf: &mut Surface) {
        let focused = self.focused_win;
        let backdrop = surf.clone();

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
                    draw_drop_shadow(surf, b, 8.0, 10, if active { 95 } else { 55 });
                    // Outer Luna blue rounded-top frame
                    let border_c = if active { Rgba8::new(0, 84, 227, 255) } else { Rgba8::new(122, 150, 223, 255) };
                    fill_rounded_rect_aa(surf, b, 8.0, 8.0, 0.0, 0.0, border_c);
                    // Glossy Luna titlebar with 4-stop gradient
                    let tb = DwmRect::new(b.x, b.y, b.w, tb_h);
                    let stops = if active {
                        [
                            (0.00, Rgba8::new(12, 92, 228, 255)),
                            (0.14, Rgba8::new(62, 150, 255, 255)),
                            (0.32, Rgba8::new(10, 96, 238, 255)),
                            (0.88, Rgba8::new(0, 74, 212, 255)),
                            (1.00, Rgba8::new(0, 56, 184, 255)),
                        ]
                    } else {
                        [
                            (0.00, Rgba8::new(120, 150, 214, 255)),
                            (0.14, Rgba8::new(158, 186, 236, 255)),
                            (0.32, Rgba8::new(124, 154, 218, 255)),
                            (0.88, Rgba8::new(112, 142, 208, 255)),
                            (1.00, Rgba8::new(102, 130, 196, 255)),
                        ]
                    };
                    fill_rounded_multistop_vgrad_aa(surf, tb, 8.0, 8.0, 0.0, 0.0, &stops);
                    stroke_rounded_rect_aa(surf, b, 8.0, 8.0, 0.0, 0.0, Rgba8::new(0, 48, 156, 255));

                    // App icon + bold Tahoma title with drop shadow
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, b.x + 8, b.y + 7, 16, 16);
                    }
                    draw_text_shadow_ft(
                        surf,
                        b.x + 28,
                        b.y + 8,
                        edition_ui_bold(self.edition),
                        12.0,
                        &win.title,
                        Rgba8::new(255, 255, 255, 255),
                        Rgba8::new(0, 32, 110, 175),
                        min_btn.x - 6,
                    );

                    // Glossy Luna Minimize, Maximize, Close buttons
                    draw_xp_caption_btn(surf, min_btn, false, min_hover, 0);
                    draw_xp_caption_btn(surf, max_btn, false, max_hover, 1);
                    draw_xp_caption_btn(surf, close_btn, true, close_hover, 2);
                }
                WindowsEdition::WinVista | WindowsEdition::Win7 => {
                    draw_drop_shadow(surf, b, 7.0, 16, if active { 125 } else { 70 });
                    // Aero Glass translucent rounded border + titlebar
                    let params = if active {
                        ColorizationParams::win7_sky_active()
                    } else {
                        ColorizationParams::win7_sky_inactive()
                    };
                    let clamped = b.clamp_to_bounds(surf.width, surf.height);
                    for py in clamped.y..clamped.bottom() {
                        for px in clamped.x..clamped.right() {
                            if px >= client.x && px < client.right() && py >= client.y && py < client.bottom() {
                                continue;
                            }
                            let cov = rounded_rect_coverage(px as f32 + 0.5, py as f32 + 0.5, b, 7.0, 7.0, 7.0, 7.0);
                            if cov <= 0.0 {
                                continue;
                            }
                            let bg = backdrop.get_pixel(px, py);
                            let mut glass = apply_win7_aero_glass_pixel(bg, &params, px - b.x, py - b.y, b.h);
                            glass.a = (cov * 255.0).round() as u8;
                            surf.blend_pixel(px, py, glass);
                        }
                    }
                    // Inner white glass glow + outer hairline
                    stroke_rounded_rect_aa(
                        surf,
                        DwmRect::new(b.x + 1, b.y + 1, b.w - 2, b.h - 2),
                        6.0, 6.0, 6.0, 6.0,
                        Rgba8::new(255, 255, 255, if active { 170 } else { 110 }),
                    );
                    stroke_rounded_rect_aa(surf, b, 7.0, 7.0, 7.0, 7.0, Rgba8::new(22, 42, 68, 220));
                    stroke_rect(surf, DwmRect::new(client.x - 1, client.y - 1, client.w + 2, client.h + 2), Rgba8::new(40, 64, 96, 180));

                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, b.x + 8, b.y + 7, 16, 16);
                    }
                    // Aero soft white title halo + dark text
                    for (ox, oy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                        draw_text_ft(surf, b.x + 28 + ox, b.y + 7 + oy, FontStyle::UiRegular, 13.0, &win.title, Rgba8::new(255, 255, 255, 165), min_btn.x - 6);
                    }
                    draw_text_ft(surf, b.x + 28, b.y + 7, FontStyle::UiRegular, 13.0, &win.title, Rgba8::new(14, 18, 26, 255), min_btn.x - 6);

                    // Real Win7 Aero caption button sprites
                    let min_sp = if min_hover { self.assets.aero_cap_min_hover.as_ref().or(self.assets.aero_cap_min.as_ref()) } else { self.assets.aero_cap_min.as_ref() };
                    let max_sp = if max_hover { self.assets.aero_cap_max_hover.as_ref().or(self.assets.aero_cap_max.as_ref()) } else { self.assets.aero_cap_max.as_ref() };
                    let cls_sp = if close_hover { self.assets.aero_cap_close_hover.as_ref().or(self.assets.aero_cap_close.as_ref()) } else { self.assets.aero_cap_close.as_ref() };
                    if let Some(sp) = min_sp { blit_sprite_scaled(surf, sp, min_btn.x, min_btn.y, min_btn.w as u32, min_btn.h as u32); }
                    if let Some(sp) = max_sp { blit_sprite_scaled(surf, sp, max_btn.x, max_btn.y, max_btn.w as u32, max_btn.h as u32); }
                    if let Some(sp) = cls_sp { blit_sprite_scaled(surf, sp, close_btn.x, close_btn.y, close_btn.w as u32, close_btn.h as u32); }
                }
                WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                    draw_drop_shadow(surf, b, 0.0, 16, if active { 110 } else { 60 });
                    let tb_bg = if active { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(242, 242, 242, 255) };
                    surf.fill_rect(b, tb_bg);
                    let border_col = if active { Rgba8::new(0, 120, 215, 255) } else { Rgba8::new(112, 112, 112, 255) };
                    stroke_rect(surf, b, border_col);

                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, b.x + 8, b.y + 7, 16, 16);
                    }
                    let title_col = if active { Rgba8::new(16, 16, 16, 255) } else { Rgba8::new(112, 112, 112, 255) };
                    draw_text_ft(surf, b.x + 30, b.y + 7, FontStyle::UiRegular, 12.5, &win.title, title_col, min_btn.x - 8);

                    draw_modern_caption_btn(surf, min_btn, 0, min_hover, false);
                    draw_modern_caption_btn(surf, max_btn, 1, max_hover, false);
                    draw_modern_caption_btn(surf, close_btn, 2, close_hover, false);
                }
                WindowsEdition::Win11 => {
                    // Light Mica window matching Windows 11 Light Bloom desktop
                    draw_drop_shadow(surf, b, 8.0, 20, if active { 110 } else { 62 });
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
                        if let Some(sp) = self.sprite_for_app(win.app) {
                            blit_sprite_scaled(surf, sp, b.x + 10, b.y + 8, 16, 16);
                        }
                        let title_col = if active { Rgba8::new(24, 24, 24, 255) } else { Rgba8::new(112, 112, 112, 255) };
                        draw_text_ft(surf, b.x + 32, b.y + 8, FontStyle::UiRegular, 12.0, &win.title, title_col, min_btn.x - 8);
                    }

                    draw_modern_caption_btn(surf, min_btn, 0, min_hover, false);
                    draw_modern_caption_btn(surf, max_btn, 1, max_hover, false);
                    draw_modern_caption_btn(surf, close_btn, 2, close_hover, false);
                }
                WindowsEdition::Win31 => {
                    // Authentic Windows 3.1 bordered window: left [-] system box + right [▼][▲] ONLY
                    surf.fill_rect(b, Rgba8::new(192, 192, 192, 255));
                    stroke_rect(surf, b, Rgba8::new(0, 0, 0, 255));
                    stroke_rect(surf, DwmRect::new(b.x + 1, b.y + 1, b.w - 2, b.h - 2), Rgba8::new(192, 192, 192, 255));
                    stroke_rect(surf, DwmRect::new(b.x + 3, b.y + 3, b.w - 6, b.h - 6), Rgba8::new(0, 0, 0, 255));
                    let tb = DwmRect::new(b.x + 4, b.y + 4, b.w - 8, tb_h - 4);
                    let tb_col = if active { Rgba8::new(0, 0, 128, 255) } else { Rgba8::new(255, 255, 255, 255) };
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
                    // Classic 95/98/Me/NT4/2000/3.1 beveled frame
                    surf.fill_rect(b, Rgba8::new(192, 192, 192, 255));
                    draw_bevel_3d(surf, b, true);
                    let tb = DwmRect::new(b.x + 3, b.y + 3, b.w - 6, tb_h - 4);
                    let (c1, c2) = if active {
                        (Rgba8::new(0, 0, 128, 255), Rgba8::new(16, 132, 208, 255))
                    } else {
                        (Rgba8::new(128, 128, 128, 255), Rgba8::new(181, 181, 181, 255))
                    };
                    fill_hgradient(surf, tb, c1, c2);
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, tb.x + 3, tb.y + 2, 16, 16);
                    }
                    draw_text_ft(surf, tb.x + 22, tb.y + 3, FontStyle::UiBold, 12.0, &win.title, Rgba8::new(255, 255, 255, 255), min_btn.x - 4);
                    for (btn, kind) in [(min_btn, 0), (max_btn, 1), (close_btn, 2)] {
                        surf.fill_rect(btn, Rgba8::new(192, 192, 192, 255));
                        draw_bevel_3d(surf, btn, true);
                        draw_caption_glyph(surf, btn, kind, Rgba8::new(0, 0, 0, 255));
                    }
                }
            }

            // Render client area
            self.draw_window_client(surf, win, client, active);
        }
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
            NativeAppKind::Notepad => {
                surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 22), Rgba8::new(245, 246, 247, 255));
                draw_text_ft(surf, client.x + 8, client.y + 4, FontStyle::UiRegular, 12.0, "File    Edit    Format    View    Help", Rgba8::new(24, 24, 24, 255), client.right() - 8);
                surf.fill_rect(DwmRect::new(client.x, client.y + 22, client.w, 1), Rgba8::new(218, 220, 224, 255));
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
                    draw_text_ft(surf, client.x + 10, y, FontStyle::Mono, 13.0, &shown, Rgba8::new(20, 20, 20, 255), client.right() - 8);
                    y += 17;
                }
            }
            NativeAppKind::Explorer => {
                self.draw_explorer_client(surf, win, client);
            }
            NativeAppKind::TaskManager => {
                surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 28), Rgba8::new(242, 244, 248, 255));
                draw_text_ft(surf, client.x + 12, client.y + 7, FontStyle::UiBold, 12.0, "Processes", Rgba8::new(0, 102, 204, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 92, client.y + 7, FontStyle::UiRegular, 12.0, "Performance", Rgba8::new(84, 90, 100, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 186, client.y + 7, FontStyle::UiRegular, 12.0, "Services", Rgba8::new(84, 90, 100, 255), client.right() - 8);
                surf.fill_rect(DwmRect::new(client.x, client.y + 28, client.w, 1), Rgba8::new(214, 218, 226, 255));

                let mut y = client.y + 36;
                draw_text_ft(surf, client.x + 14, y, FontStyle::UiBold, 12.0, "Name", Rgba8::new(84, 92, 104, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 210, y, FontStyle::UiBold, 12.0, "PID", Rgba8::new(84, 92, 104, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 280, y, FontStyle::UiBold, 12.0, "Status", Rgba8::new(84, 92, 104, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 370, y, FontStyle::UiBold, 12.0, "CPU", Rgba8::new(84, 92, 104, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 430, y, FontStyle::UiBold, 12.0, "Memory", Rgba8::new(84, 92, 104, 255), client.right() - 8);
                y += 20;
                surf.fill_rect(DwmRect::new(client.x + 8, y - 4, client.w - 16, 1), Rgba8::new(232, 235, 240, 255));

                for proc in self.session.processes().iter().take(12) {
                    if y + 18 > client.bottom() - 26 {
                        break;
                    }
                    draw_text_ft(surf, client.x + 14, y, FontStyle::UiRegular, 12.0, &proc.executable_name, Rgba8::new(20, 24, 30, 255), client.x + 204);
                    draw_text_ft(surf, client.x + 210, y, FontStyle::UiRegular, 12.0, &proc.pid.to_string(), Rgba8::new(60, 68, 78, 255), client.x + 274);
                    draw_text_ft(surf, client.x + 280, y, FontStyle::UiRegular, 12.0, "Running", Rgba8::new(28, 124, 60, 255), client.x + 364);
                    draw_text_ft(surf, client.x + 370, y, FontStyle::UiRegular, 12.0, "0.1%", Rgba8::new(60, 68, 78, 255), client.x + 424);
                    draw_text_ft(surf, client.x + 430, y, FontStyle::UiRegular, 12.0, "4.2 MB", Rgba8::new(60, 68, 78, 255), client.right() - 8);
                    y += 20;
                }
                surf.fill_rect(DwmRect::new(client.x, client.bottom() - 24, client.w, 24), Rgba8::new(242, 244, 248, 255));
                let status = format!("Processes: {}    CPU Usage: 1%    Memory: 12%", self.session.processes().len());
                draw_text_ft(surf, client.x + 12, client.bottom() - 18, FontStyle::UiRegular, 11.5, &status, Rgba8::new(54, 60, 70, 255), client.right() - 8);
            }
            NativeAppKind::ProgramManager => {
                self.draw_progman_client(surf, win, client);
            }
        }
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

    fn draw_taskbar(&self, surf: &mut Surface) {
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

                // Right-side Win11 Light Mica system tray with live dynamic clock
                let right = self.width as i32;
                let chev_r = DwmRect::new(right - 184, ty + 16, 16, 16);
                draw_icon_glyph_ft_or_sdf(surf, FontStyle::SegoeFluentIcons, 0xE70E, UiGlyph::ChevronUp, chev_r, 11.0, 1.4, Rgba8::new(36, 36, 36, 255));
                let qs_pill = DwmRect::new(right - 160, ty + 8, 66, 32);
                if qs_pill.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, qs_pill, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 160));
                }
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE701,
                    UiGlyph::Wifi,
                    DwmRect::new(qs_pill.x + 8, qs_pill.y + 8, 16, 16),
                    14.0,
                    1.4,
                    Rgba8::new(28, 28, 28, 255),
                );
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeFluentIcons,
                    0xE767,
                    UiGlyph::Speaker,
                    DwmRect::new(qs_pill.x + 36, qs_pill.y + 8, 16, 16),
                    14.0,
                    1.4,
                    Rgba8::new(28, 28, 28, 255),
                );
                draw_text_ft(surf, right - 82, ty + tb_metrics.clock_time_y, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(26, 26, 26, 255), right - 8);
                draw_text_ft(surf, right - 82, ty + tb_metrics.clock_date_y, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(64, 64, 64, 255), right - 8);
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
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeMdl2,
                    0xE70E,
                    UiGlyph::ChevronUp,
                    DwmRect::new(right - 210, ty + 13, 14, 14),
                    10.0,
                    1.4,
                    Rgba8::new(236, 240, 246, 255),
                );
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 184, ty + 12, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Wifi, DwmRect::new(right - 184, ty + 12, 16, 16), 14, 1.4, Rgba8::new(240, 244, 250, 255));
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 156, ty + 12, 16, 16);
                } else {
                    draw_ui_glyph_centered(surf, UiGlyph::Speaker, DwmRect::new(right - 156, ty + 12, 16, 16), 14, 1.4, Rgba8::new(240, 244, 250, 255));
                }
                draw_text_ft(surf, right - 124, ty + tb_metrics.clock_time_y, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(244, 246, 250, 255), right - 44);
                draw_text_ft(surf, right - 128, ty + tb_metrics.clock_date_y, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(224, 228, 236, 255), right - 44);
                // Action Center notification icon (Segoe MDL2 / SDF glyph)
                draw_icon_glyph_ft_or_sdf(
                    surf,
                    FontStyle::SegoeMdl2,
                    0xE7E7,
                    UiGlyph::ActionCenter,
                    DwmRect::new(right - 36, ty + 11, 18, 18),
                    14.0,
                    1.3,
                    Rgba8::new(236, 240, 246, 255),
                );
                if !used_captured {
                    // Show Desktop sliver
                    fill_rect_alpha(surf, DwmRect::new(right - 6, ty, 1, th), Rgba8::new(255, 255, 255, 64));
                }
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let used_captured = self.edition == WindowsEdition::Win7
                    && self.replay_captured_taskbar_draw_calls(surf, true);
                if !used_captured {
                    // 40px Translucent Aero Glass taskbar
                    let params = ColorizationParams::win7_sky_active();
                    for py in ty..(self.height as i32) {
                        for px in 0..(self.width as i32) {
                            let bg = surf.get_pixel(px, py);
                            let glass = apply_win7_aero_glass_pixel(bg, &params, px, py - ty, th);
                            surf.set_pixel(px, py, glass);
                        }
                    }
                    // Exact Win7 Aero 2px top border: 1px rgba(0,0,0,0.45) outer + 1px rgba(255,255,255,0.35) inner
                    fill_rect_alpha(surf, DwmRect::new(0, ty, self.width as i32, 1), tb_metrics.top_border.outer);
                    fill_rect_alpha(surf, DwmRect::new(0, ty + 1, self.width as i32, 1), tb_metrics.top_border.inner);

                    // Real Win7 Aero Start Orb protruding above the taskbar
                    let orb = if start_open {
                        self.assets.aero_start_orb_pressed.as_ref().or(self.assets.aero_start_orb_normal.as_ref())
                    } else if start_hover {
                        self.assets.aero_start_orb_hover.as_ref().or(self.assets.aero_start_orb_normal.as_ref())
                    } else {
                        self.assets.aero_start_orb_normal.as_ref()
                    };
                    if let Some(sp) = orb {
                        blit_sprite_scaled(surf, sp, 4, ty - 7, 48, 48);
                    }
                }

                // Pinned Aero glass icons (IE8/9, Explorer, Notepad)
                for (item, rect) in self.pinned_taskbar_rects() {
                    let running = self.windows.iter().any(|w| w.app == item.app);
                    let active = self.focused_win.is_some_and(|fid| {
                        self.windows.iter().any(|w| w.id == fid && w.app == item.app && !w.minimized)
                    });
                    let hover = rect.contains(self.mouse_x, self.mouse_y);
                    if active || running || hover {
                        let bg = if active {
                            Rgba8::new(210, 236, 255, 128)
                        } else if running {
                            Rgba8::new(255, 255, 255, 64)
                        } else {
                            Rgba8::new(255, 255, 255, 42)
                        };
                        fill_rounded_rect_aa(surf, rect, 3.0, 3.0, 3.0, 3.0, bg);
                        stroke_rounded_rect_aa(surf, rect, 3.0, 3.0, 3.0, 3.0, Rgba8::new(235, 245, 255, 175));
                    }
                    if let Some(sp) = self.sprite_for_pinned(item.icon_kind) {
                        blit_sprite_scaled(surf, sp, rect.x + (rect.w - 30) / 2, rect.y + (rect.h - 30) / 2, 30, 30);
                    }
                }

                // Win7 system tray + Show Desktop glass sliver (with live dynamic clock overlay)
                let right = self.width as i32;
                if used_captured {
                    let bg_px = surf.get_pixel((right - 120).max(0), ty + th / 2);
                    surf.fill_rect(DwmRect::new(right - 98, ty + 4, 82, th - 6), bg_px);
                } else {
                    if let Some(sp) = self.assets.tray_chevron_light.as_ref() {
                        blit_sprite_scaled(surf, sp, right - 168, ty + 14, 12, 12);
                    }
                    if let Some(sp) = self.assets.tray_wifi.as_ref() {
                        blit_sprite_scaled(surf, sp, right - 146, ty + 12, 16, 16);
                    }
                    if let Some(sp) = self.assets.tray_volume.as_ref() {
                        blit_sprite_scaled(surf, sp, right - 122, ty + 12, 16, 16);
                    }
                }
                draw_text_shadow_ft(surf, right - 92, ty + tb_metrics.clock_time_y, FontStyle::UiRegular, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 140), right - 16);
                draw_text_shadow_ft(surf, right - 96, ty + tb_metrics.clock_date_y, FontStyle::UiRegular, tb_metrics.clock_date_font_px, &clock_date, Rgba8::new(240, 246, 255, 255), Rgba8::new(0, 0, 0, 140), right - 16);
                if !used_captured {
                    // Show Desktop glass rectangle
                    let sd = DwmRect::new(right - tb_metrics.show_desktop_width, ty + 1, tb_metrics.show_desktop_width, th - 1);
                    fill_rect_alpha(surf, sd, Rgba8::new(255, 255, 255, 48));
                    fill_rect_alpha(surf, DwmRect::new(sd.x, ty + 1, 1, th - 1), Rgba8::new(255, 255, 255, 160));
                }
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
                // 30px Glossy Luna Royal-Blue Taskbar with exact 2px #3168D5 / #4993E6 top bevel
                let bar_stops = [
                    (0.00, Rgba8::new(49, 104, 213, 255)),
                    (0.10, Rgba8::new(73, 147, 230, 255)),
                    (0.24, Rgba8::new(36, 93, 218, 255)),
                    (0.86, Rgba8::new(31, 83, 200, 255)),
                    (1.00, Rgba8::new(25, 65, 165, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, bar, 0.0, 0.0, 0.0, 0.0, &bar_stops);
                surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), tb_metrics.top_border.outer);
                surf.fill_rect(DwmRect::new(0, ty + 1, self.width as i32, 1), tb_metrics.top_border.inner);

                // Rounded pill-shaped glossy green Luna Start button (curved right edge)
                let start_stops = if start_open {
                    [
                        (0.00, Rgba8::new(40, 118, 40, 255)),
                        (0.15, Rgba8::new(58, 144, 56, 255)),
                        (0.50, Rgba8::new(44, 126, 44, 255)),
                        (0.90, Rgba8::new(32, 104, 32, 255)),
                        (1.00, Rgba8::new(24, 86, 24, 255)),
                    ]
                } else if start_hover {
                    [
                        (0.00, Rgba8::new(118, 208, 102, 255)),
                        (0.15, Rgba8::new(84, 186, 74, 255)),
                        (0.50, Rgba8::new(66, 166, 62, 255)),
                        (0.90, Rgba8::new(48, 138, 46, 255)),
                        (1.00, Rgba8::new(36, 114, 36, 255)),
                    ]
                } else {
                    [
                        (0.00, Rgba8::new(106, 194, 92, 255)),
                        (0.14, Rgba8::new(72, 174, 64, 255)),
                        (0.48, Rgba8::new(56, 154, 52, 255)),
                        (0.88, Rgba8::new(42, 128, 40, 255)),
                        (1.00, Rgba8::new(30, 104, 30, 255)),
                    ]
                };
                fill_rounded_multistop_vgrad_aa(surf, start, 0.0, 13.0, 13.0, 0.0, &start_stops);
                stroke_rounded_rect_aa(surf, start, 0.0, 13.0, 13.0, 0.0, Rgba8::new(24, 82, 24, 210));
                draw_xp_waving_flag_aa(surf, start.x + 11, start.y + 6, 17);
                draw_text_shadow_ft(
                    surf,
                    start.x + 33,
                    start.y + 6,
                    edition_ui_bold_italic(self.edition),
                    15.5,
                    "start",
                    Rgba8::new(255, 255, 255, 255),
                    Rgba8::new(16, 68, 16, 175),
                    start.right() - 6,
                );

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

                // Open window Luna buttons (Tahoma 11px)
                let xp_font = edition_ui_regular(self.edition);
                for (win_id, rect) in self.taskbar_window_rects() {
                    let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
                        continue;
                    };
                    let active = Some(win_id) == self.focused_win && !win.minimized;
                    let stops = if active {
                        [
                            (0.00, Rgba8::new(22, 68, 164, 255)),
                            (0.18, Rgba8::new(28, 82, 186, 255)),
                            (0.85, Rgba8::new(34, 92, 198, 255)),
                            (1.00, Rgba8::new(26, 76, 174, 255)),
                            (1.00, Rgba8::new(26, 76, 174, 255)),
                        ]
                    } else {
                        [
                            (0.00, Rgba8::new(92, 158, 252, 255)),
                            (0.18, Rgba8::new(62, 130, 244, 255)),
                            (0.85, Rgba8::new(50, 114, 232, 255)),
                            (1.00, Rgba8::new(36, 94, 210, 255)),
                            (1.00, Rgba8::new(36, 94, 210, 255)),
                        ]
                    };
                    fill_rounded_multistop_vgrad_aa(surf, rect, 3.0, 3.0, 3.0, 3.0, &stops);
                    stroke_rounded_rect_aa(
                        surf,
                        rect,
                        3.0, 3.0, 3.0, 3.0,
                        if active { Rgba8::new(14, 48, 126, 255) } else { Rgba8::new(26, 78, 184, 255) },
                    );
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, rect.x + 6, rect.y + 4, 16, 16);
                    }
                    draw_text_ft(surf, rect.x + 26, rect.y + 6, xp_font, 11.0, &win.title, Rgba8::new(255, 255, 255, 255), rect.right() - 6);
                }

                // Right-side light-blue Luna notification tray (real netshell + sndvol32 icons, NO green Tango shield!)
                let tray_w = 112;
                let tray_x = self.width as i32 - tray_w;
                let tray_stops = [
                    (0.00, Rgba8::new(22, 164, 244, 255)),
                    (0.14, Rgba8::new(18, 152, 238, 255)),
                    (0.86, Rgba8::new(14, 130, 224, 255)),
                    (1.00, Rgba8::new(12, 106, 198, 255)),
                    (1.00, Rgba8::new(12, 106, 198, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, DwmRect::new(tray_x, ty, tray_w, th), 0.0, 0.0, 0.0, 0.0, &tray_stops);
                surf.fill_rect(DwmRect::new(tray_x, ty, 1, th), Rgba8::new(10, 74, 152, 255));
                surf.fill_rect(DwmRect::new(tray_x + 1, ty, 1, th), Rgba8::new(66, 194, 255, 220));
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 10, ty + 7, 16, 16);
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 30, ty + 7, 16, 16);
                }
                draw_text_ft(surf, tray_x + 54, ty + tb_metrics.clock_time_y, xp_font, tb_metrics.clock_time_font_px, &clock_time, Rgba8::new(255, 255, 255, 255), self.width as i32 - 6);
            }
            _ => {
                // Classic Windows 95/98/Me/NT4/2000 silver taskbar
                surf.fill_rect(bar, Rgba8::new(192, 192, 192, 255));
                surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(start, Rgba8::new(192, 192, 192, 255));
                draw_bevel_3d(surf, start, !start_open);
                draw_xp_waving_flag_aa(surf, start.x + 5, start.y + 4, 14);
                draw_text_ft(surf, start.x + 22, start.y + 5, FontStyle::UiBold, 12.0, "Start", Rgba8::new(0, 0, 0, 255), start.right() - 2);

                for (win_id, rect) in self.taskbar_window_rects() {
                    let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
                        continue;
                    };
                    let active = Some(win_id) == self.focused_win && !win.minimized;
                    surf.fill_rect(rect, if active { Rgba8::new(224, 224, 224, 255) } else { Rgba8::new(192, 192, 192, 255) });
                    draw_bevel_3d(surf, rect, !active);
                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, rect.x + 4, rect.y + 3, 16, 16);
                    }
                    draw_text_ft(surf, rect.x + 24, rect.y + 4, FontStyle::UiRegular, 12.0, &win.title, Rgba8::new(0, 0, 0, 255), rect.right() - 4);
                }

                let clock_rect = DwmRect::new(self.width as i32 - 76, ty + 3, 72, th - 6);
                draw_bevel_3d(surf, clock_rect, false);
                draw_text_ft(surf, clock_rect.x + 8, ty + 7, FontStyle::UiRegular, 11.5, &clock_time, Rgba8::new(0, 0, 0, 255), clock_rect.right() - 4);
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
            ExplorerLocation::ControlPanel => self.assets.icon_control_panel.as_ref(),
            ExplorerLocation::RecycleBin => self.assets.icon_recycle_bin.as_ref(),
            ExplorerLocation::Network => self.assets.icon_network.as_ref(),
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
        let chrome_bg = if is_xp { Rgba8::new(236, 233, 216, 255) } else { Rgba8::new(212, 208, 200, 255) };
        let divider_col = Rgba8::new(172, 168, 153, 255);
        surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));

        // 1. Menubar: File  Edit  View  Favorites  Tools  Help (24px)
        let mb = DwmRect::new(client.x, client.y, client.w, 24);
        surf.fill_rect(mb, chrome_bg);
        let active_menu_idx = self.popup_menu.as_ref().and_then(|m| {
            if m.source_win == Some(win.id) { m.source_menu_idx } else { None }
        });
        for (idx, (label, r)) in xp_explorer_menubar_rects(client).iter().enumerate() {
            let hover = r.contains(self.mouse_x, self.mouse_y) || active_menu_idx == Some(idx);
            if hover {
                surf.fill_rect(*r, Rgba8::new(49, 106, 197, 255));
                draw_text_ft(surf, r.x + 8, r.y + 4, FontStyle::UiRegular, 12.0, label, Rgba8::new(255, 255, 255, 255), r.right() - 2);
            } else {
                draw_text_ft(surf, r.x + 8, r.y + 4, FontStyle::UiRegular, 12.0, label, Rgba8::new(16, 16, 16, 255), r.right() - 2);
            }
        }
        // Windows flag emblem on right of menubar
        let flag_box = DwmRect::new(client.right() - 36, client.y + 1, 35, 22);
        surf.fill_rect(flag_box, Rgba8::new(255, 255, 255, 255));
        draw_xp_waving_flag_aa(surf, flag_box.x + 10, flag_box.y + 4, 14);
        surf.fill_rect(DwmRect::new(client.x, client.y + 23, client.w, 1), divider_col);

        // 2. Standard Buttons toolbar (34px): Back | Forward | Up | Search | Folders | Views
        let tb = DwmRect::new(client.x, client.y + 24, client.w, 34);
        if is_xp {
            fill_vgradient(surf, tb, Rgba8::new(248, 246, 238, 255), Rgba8::new(232, 228, 212, 255));
        } else {
            surf.fill_rect(tb, chrome_bg);
        }
        let tb_y = client.y + 26;
        let back_r = DwmRect::new(client.x + 6, tb_y, 64, 28);
        let fwd_r = DwmRect::new(client.x + 74, tb_y, 28, 28);
        let up_r = DwmRect::new(client.x + 106, tb_y, 28, 28);
        let search_r = DwmRect::new(client.x + 144, tb_y, 68, 28);
        let folders_r = DwmRect::new(client.x + 216, tb_y, 72, 28);
        let views_r = DwmRect::new(client.x + 296, tb_y, 56, 28);

        // Back button with green XP circle + crisp vector arrow (zero ASCII '<')
        let xp_reg = edition_ui_regular(self.edition);
        let xp_bold = edition_ui_bold(self.edition);
        let xp_px = edition_ui_px(self.edition);
        if back_r.contains(self.mouse_x, self.mouse_y) {
            fill_rounded_rect_aa(surf, back_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 180));
            stroke_rounded_rect_aa(surf, back_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(160, 178, 206, 255));
        }
        let back_col = if exp.can_go_back() { Rgba8::new(56, 168, 56, 255) } else { Rgba8::new(164, 176, 164, 255) };
        let back_circ = DwmRect::new(back_r.x + 4, back_r.y + 4, 20, 20);
        fill_rounded_rect_aa(surf, back_circ, 10.0, 10.0, 10.0, 10.0, back_col);
        draw_ui_glyph_centered(surf, UiGlyph::BackArrow, back_circ, 13, 1.8, Rgba8::new(255, 255, 255, 255));
        let back_txt = if exp.can_go_back() { Rgba8::new(16, 16, 16, 255) } else { Rgba8::new(128, 128, 128, 255) };
        draw_text_ft(surf, back_r.x + 28, back_r.y + 8, xp_reg, xp_px, "Back", back_txt, back_r.right());

        // Forward button + crisp vector arrow (zero ASCII '>')
        let fwd_col = if exp.can_go_forward() { Rgba8::new(56, 168, 56, 255) } else { Rgba8::new(164, 176, 164, 255) };
        let fwd_circ = DwmRect::new(fwd_r.x + 4, fwd_r.y + 4, 20, 20);
        fill_rounded_rect_aa(surf, fwd_circ, 10.0, 10.0, 10.0, 10.0, fwd_col);
        draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, fwd_circ, 13, 1.8, Rgba8::new(255, 255, 255, 255));

        // Up button
        if up_r.contains(self.mouse_x, self.mouse_y) {
            fill_rounded_rect_aa(surf, up_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 180));
            stroke_rounded_rect_aa(surf, up_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(160, 178, 206, 255));
        }
        if let Some(sp) = self.assets.icon_folder.as_ref() {
            blit_sprite_scaled(surf, sp, up_r.x + 6, up_r.y + 6, 16, 16);
        }

        // Separator
        surf.fill_rect(DwmRect::new(client.x + 139, tb_y + 3, 1, 22), divider_col);

        // Search, Folders, Views buttons
        for (btn_r, label, pressed, icon_opt, is_search) in [
            (search_r, "Search", false, None, true),
            (folders_r, "Folders", exp.show_folders_pane, self.assets.icon_folder.as_ref(), false),
            (views_r, "Views", false, None, false),
        ] {
            if pressed {
                fill_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 224, 244, 255));
                stroke_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(49, 106, 197, 255));
            } else if btn_r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 180));
                stroke_rounded_rect_aa(surf, btn_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(160, 178, 206, 255));
            }
            let text_x = if is_search {
                draw_ui_glyph_centered(
                    surf,
                    UiGlyph::SearchMagnifier,
                    DwmRect::new(btn_r.x + 5, btn_r.y + 6, 16, 16),
                    13,
                    1.5,
                    Rgba8::new(42, 92, 168, 255),
                );
                btn_r.x + 24
            } else if let Some(sp) = icon_opt {
                blit_sprite_scaled(surf, sp, btn_r.x + 5, btn_r.y + 6, 16, 16);
                btn_r.x + 24
            } else {
                btn_r.x + 10
            };
            draw_text_ft(surf, text_x, btn_r.y + 8, xp_reg, xp_px, label, Rgba8::new(16, 16, 16, 255), btn_r.right() - 2);
        }
        surf.fill_rect(DwmRect::new(client.x, client.y + 57, client.w, 1), divider_col);

        // 3. Address bar (28px): Address [icon path    v] [Go]
        let ab = DwmRect::new(client.x, client.y + 58, client.w, 28);
        surf.fill_rect(ab, chrome_bg);
        draw_text_ft(surf, client.x + 8, ab.y + 7, FontStyle::UiRegular, 11.5, "Address", Rgba8::new(92, 92, 92, 255), client.x + 60);
        let addr_box = DwmRect::new(client.x + 60, ab.y + 3, (client.w - 114).max(80), 22);
        surf.fill_rect(addr_box, Rgba8::new(255, 255, 255, 255));
        stroke_rect(surf, addr_box, Rgba8::new(127, 157, 185, 255));
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, addr_box.x + 4, addr_box.y + 3, 16, 16);
        }
        let addr_str = exp.location.address_path(self.edition, user);
        draw_text_ft(surf, addr_box.x + 24, addr_box.y + 4, FontStyle::UiRegular, 12.0, &addr_str, Rgba8::new(16, 16, 16, 255), addr_box.right() - 20);
        // Dropdown arrow in address box (Marlett / SDF chevron, zero ASCII 'v')
        let dd = DwmRect::new(addr_box.right() - 18, addr_box.y + 1, 17, 20);
        surf.fill_rect(dd, Rgba8::new(198, 214, 242, 255));
        draw_icon_glyph_ft_or_sdf(surf, FontStyle::Marlett, 0x36, UiGlyph::ChevronDown, dd, 11.0, 1.5, Rgba8::new(42, 68, 120, 255));
        // Go button
        let go_r = DwmRect::new(addr_box.right() + 4, ab.y + 3, 44, 22);
        fill_rounded_rect_aa(surf, go_r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(62, 168, 56, 255));
        draw_text_ft(surf, go_r.x + 12, go_r.y + 5, xp_bold, xp_px, "Go", Rgba8::new(255, 255, 255, 255), go_r.right());
        surf.fill_rect(DwmRect::new(client.x, client.y + 85, client.w, 1), divider_col);

        // 4. Body: XP Blue Common Tasks left pane OR Folders tree + Content
        let body_top = client.y + 86;
        let status_h = 22;
        let body_h = (client.bottom() - status_h - body_top).max(40);
        let left_w = 186;
        let left_pane = DwmRect::new(client.x, body_top, left_w, body_h);
        if is_xp && !exp.show_folders_pane {
            self.draw_xp_common_tasks_pane(surf, left_pane, exp, user);
        } else {
            self.draw_nav_tree_pane(surf, left_pane, exp, false);
        }

        let content_rect = DwmRect::new(client.x + left_w, body_top, (client.w - left_w).max(80), body_h);
        let entries = explorer_content_entries(exp.location, self.edition, user);
        self.draw_explorer_content(surf, content_rect, exp, &entries, false, false);

        // 5. Status bar (22px)
        let sb = DwmRect::new(client.x, client.bottom() - status_h, client.w, status_h);
        surf.fill_rect(sb, chrome_bg);
        surf.fill_rect(DwmRect::new(sb.x, sb.y, sb.w, 1), divider_col);
        let count_str = format!("{} objects", entries.len());
        draw_text_ft(surf, sb.x + 8, sb.y + 4, FontStyle::UiRegular, 11.5, &count_str, Rgba8::new(24, 24, 24, 255), sb.x + 180);
        surf.fill_rect(DwmRect::new(sb.right() - 150, sb.y + 3, 1, sb.h - 6), divider_col);
        if let Some(sp) = self.explorer_location_icon(exp.location) {
            blit_sprite_scaled(surf, sp, sb.right() - 142, sb.y + 3, 15, 15);
        }
        let loc_title = exp.location.display_title(self.edition, user);
        draw_text_ft(surf, sb.right() - 122, sb.y + 4, FontStyle::UiRegular, 11.5, &loc_title, Rgba8::new(24, 24, 24, 255), sb.right() - 6);
    }

    fn draw_xp_common_tasks_pane(&self, surf: &mut Surface, pane: DwmRect, exp: &ExplorerState, user: &str) {
        fill_vgradient(surf, pane, Rgba8::new(123, 162, 231, 255), Rgba8::new(99, 117, 214, 255));
        let card_x = pane.x + 10;
        let card_w = (pane.w - 20).max(80);

        // Card 1: System Tasks
        let c1 = DwmRect::new(card_x, pane.y + 10, card_w, 98);
        fill_rounded_rect_aa(surf, c1, 4.0, 4.0, 0.0, 0.0, Rgba8::new(214, 223, 247, 255));
        stroke_rounded_rect_aa(surf, c1, 4.0, 4.0, 0.0, 0.0, Rgba8::new(255, 255, 255, 230));
        fill_hgradient(surf, DwmRect::new(c1.x, c1.y, c1.w, 22), Rgba8::new(255, 255, 255, 255), Rgba8::new(198, 211, 247, 255));
        draw_text_ft(surf, c1.x + 10, c1.y + 4, FontStyle::UiBold, 11.5, "System Tasks", Rgba8::new(33, 93, 198, 255), c1.right() - 6);
        let sys_links = [
            "View system information",
            "Add or remove programs",
            "Change a setting",
        ];
        for (i, txt) in sys_links.iter().enumerate() {
            let ly = c1.y + 28 + (i as i32) * 21;
            draw_text_ft(surf, c1.x + 10, ly, FontStyle::UiRegular, 11.0, txt, Rgba8::new(33, 93, 198, 255), c1.right() - 6);
        }

        // Card 2: Other Places
        let c2 = DwmRect::new(card_x, pane.y + 118, card_w, 116);
        fill_rounded_rect_aa(surf, c2, 4.0, 4.0, 0.0, 0.0, Rgba8::new(214, 223, 247, 255));
        stroke_rounded_rect_aa(surf, c2, 4.0, 4.0, 0.0, 0.0, Rgba8::new(255, 255, 255, 230));
        fill_hgradient(surf, DwmRect::new(c2.x, c2.y, c2.w, 22), Rgba8::new(255, 255, 255, 255), Rgba8::new(198, 211, 247, 255));
        draw_text_ft(surf, c2.x + 10, c2.y + 4, FontStyle::UiBold, 11.5, "Other Places", Rgba8::new(33, 93, 198, 255), c2.right() - 6);
        let places = [
            "My Network Places",
            "My Documents",
            "Shared Documents",
            "Control Panel",
        ];
        for (i, txt) in places.iter().enumerate() {
            let ly = c2.y + 28 + (i as i32) * 21;
            draw_text_ft(surf, c2.x + 10, ly, FontStyle::UiRegular, 11.0, txt, Rgba8::new(33, 93, 198, 255), c2.right() - 6);
        }

        // Card 3: Details
        let c3 = DwmRect::new(card_x, pane.y + 244, card_w, 72);
        if c3.bottom() <= pane.bottom() - 4 {
            fill_rounded_rect_aa(surf, c3, 4.0, 4.0, 0.0, 0.0, Rgba8::new(214, 223, 247, 255));
            stroke_rounded_rect_aa(surf, c3, 4.0, 4.0, 0.0, 0.0, Rgba8::new(255, 255, 255, 230));
            fill_hgradient(surf, DwmRect::new(c3.x, c3.y, c3.w, 22), Rgba8::new(255, 255, 255, 255), Rgba8::new(198, 211, 247, 255));
            draw_text_ft(surf, c3.x + 10, c3.y + 4, FontStyle::UiBold, 11.5, "Details", Rgba8::new(33, 93, 198, 255), c3.right() - 6);
            let loc_title = exp.location.display_title(self.edition, user);
            draw_text_ft(surf, c3.x + 10, c3.y + 28, FontStyle::UiBold, 11.0, &loc_title, Rgba8::new(16, 36, 78, 255), c3.right() - 6);
            draw_text_ft(surf, c3.x + 10, c3.y + 46, FontStyle::UiRegular, 10.5, "System Folder", Rgba8::new(48, 68, 108, 255), c3.right() - 6);
        }
    }

    fn win7_command_bar_specs() -> [CommandBarButtonSpec<'static>; 5] {
        [
            CommandBarButtonSpec { label: "Organize", has_icon: false, has_dropdown_chevron: true, is_separator: false },
            CommandBarButtonSpec { label: "System properties", has_icon: false, has_dropdown_chevron: false, is_separator: false },
            CommandBarButtonSpec { label: "Uninstall or change a program", has_icon: false, has_dropdown_chevron: false, is_separator: false },
            CommandBarButtonSpec { label: "Map network drive", has_icon: false, has_dropdown_chevron: false, is_separator: false },
            CommandBarButtonSpec { label: "Open Control Panel", has_icon: false, has_dropdown_chevron: false, is_separator: false },
        ]
    }

    fn draw_explorer_win7(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect, user: &str) {
        let exp = &win.explorer;
        let chrome = ExplorerChromeMetrics::for_edition(self.edition);
        surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));

        // 1. Aero Glass Top Nav & Breadcrumb Bar (36px)
        let nav_bar = DwmRect::new(client.x, client.y, client.w, 36);
        fill_vgradient(surf, nav_bar, Rgba8::new(198, 224, 248, 255), Rgba8::new(172, 206, 238, 255));

        // Real ExplorerFrame.dll RT_BITMAP 280 Back/Forward glass pill frame (70x29 slice from 280x29 strip,
        // keying out the opaque black DIB matte so Aero glass shines cleanly around the pill).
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

        // Glossy Aero Back & Forward buttons with crisp SDF arrows (zero ASCII '<' / '>')
        let back_r = DwmRect::new(client.x + 8, client.y + 5, 25, 25);
        let fwd_r = DwmRect::new(client.x + 36, client.y + 5, 25, 25);
        let back_c = if exp.can_go_back() { Rgba8::new(28, 118, 212, 255) } else { Rgba8::new(146, 174, 204, 235) };
        let fwd_c = if exp.can_go_forward() { Rgba8::new(28, 118, 212, 255) } else { Rgba8::new(146, 174, 204, 235) };
        fill_rounded_rect_aa(surf, back_r, 12.5, 12.5, 12.5, 12.5, back_c);
        stroke_rounded_rect_aa(surf, back_r, 12.5, 12.5, 12.5, 12.5, Rgba8::new(255, 255, 255, 215));
        draw_ui_glyph_centered(surf, UiGlyph::BackArrow, back_r, 14, 1.8, Rgba8::new(255, 255, 255, 255));

        fill_rounded_rect_aa(surf, fwd_r, 12.5, 12.5, 12.5, 12.5, fwd_c);
        stroke_rounded_rect_aa(surf, fwd_r, 12.5, 12.5, 12.5, 12.5, Rgba8::new(255, 255, 255, 215));
        draw_ui_glyph_centered(surf, UiGlyph::ForwardArrow, fwd_r, 14, 1.8, Rgba8::new(255, 255, 255, 255));

        // Breadcrumb Address Bar
        let search_w = chrome.search_box_width.min((client.w / 3).max(110));
        let addr_r = DwmRect::new(client.x + 82, client.y + 6, (client.w - 92 - search_w - 8).max(120), 24);
        fill_rounded_rect_aa(surf, addr_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(252, 254, 255, 245));
        stroke_rounded_rect_aa(surf, addr_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(98, 138, 178, 220));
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
                    Rgba8::new(96, 108, 124, 255),
                );
                bx += 14;
            }
            let (cw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, crumb);
            draw_text_ft(surf, bx, addr_r.y + 5, FontStyle::UiRegular, 12.0, crumb, Rgba8::new(22, 28, 36, 255), addr_r.right() - 24);
            bx += cw.round() as i32 + 10;
        }

        // Search Computer box
        let search_r = DwmRect::new(addr_r.right() + 8, client.y + 6, search_w, 24);
        fill_rounded_rect_aa(surf, search_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(252, 254, 255, 245));
        stroke_rounded_rect_aa(surf, search_r, 2.0, 2.0, 2.0, 2.0, Rgba8::new(98, 138, 178, 220));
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

        // 2. Aero Command Bar (31px): dynamic text-measured layout_command_bar_buttons (ZERO truncation!)
        let cb = DwmRect::new(client.x, client.y + 36, client.w, chrome.command_bar_height);
        fill_vgradient(surf, cb, Rgba8::new(244, 248, 253, 255), Rgba8::new(226, 236, 248, 255));
        surf.fill_rect(DwmRect::new(cb.x, cb.bottom() - 1, cb.w, 1), Rgba8::new(186, 204, 224, 255));
        let specs = Self::win7_command_bar_specs();
        let layout = layout_command_bar_buttons(cb, &specs, chrome.command_bar_icon_size, |label| {
            measure_text_ft(FontStyle::UiRegular, chrome.command_bar_font_px, label).0.ceil() as i32
        });
        for btn in &layout.placed {
            let spec = &specs[btn.index];
            let r = btn.rect;
            if r.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 232, 252, 220));
                stroke_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(124, 174, 226, 220));
            }
            draw_text_ft(
                surf,
                btn.text_x,
                r.y + 5,
                FontStyle::UiRegular,
                chrome.command_bar_font_px,
                spec.label,
                Rgba8::new(28, 52, 86, 255),
                r.right() - 2,
            );
            if spec.has_dropdown_chevron {
                draw_ui_glyph_centered(
                    surf,
                    UiGlyph::ChevronDown,
                    DwmRect::new(btn.chevron_x, r.y + 5, 10, 14),
                    9,
                    1.4,
                    Rgba8::new(28, 52, 86, 255),
                );
            }
        }
        if let Some(ov) = layout.overflow_rect {
            if ov.contains(self.mouse_x, self.mouse_y) {
                fill_rounded_rect_aa(surf, ov, 3.0, 3.0, 3.0, 3.0, Rgba8::new(212, 232, 252, 220));
            }
            draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(ov.x + 2, ov.y, 10, ov.h), 9, 1.3, Rgba8::new(28, 52, 86, 255));
            draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(ov.x + 8, ov.y, 10, ov.h), 9, 1.3, Rgba8::new(28, 52, 86, 255));
        }

        // 3. Body: Navigation Tree + Content
        let body_top = client.y + 36 + chrome.command_bar_height;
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

    fn draw_nav_tree_pane(&self, surf: &mut Surface, pane: DwmRect, exp: &ExplorerState, dark: bool) {
        let bg = if dark { Rgba8::new(28, 32, 40, 255) } else { Rgba8::new(248, 250, 253, 255) };
        let div = if dark { Rgba8::new(255, 255, 255, 18) } else { Rgba8::new(222, 226, 232, 255) };
        surf.fill_rect(pane, bg);
        surf.fill_rect(DwmRect::new(pane.right() - 1, pane.y, 1, pane.h), div);

        let items = nav_tree_entries(self.edition);
        let mut cy = pane.y + 8;
        for entry in items {
            if cy + 22 > pane.bottom() - 4 {
                break;
            }
            let row = DwmRect::new(pane.x + 4, cy, pane.w - 8, 22);
            let is_cur = entry.target == Some(exp.location) && entry.label != "Quick access" && entry.label != "Home";
            let hover = row.contains(self.mouse_x, self.mouse_y);
            if is_cur {
                let hi = if dark { Rgba8::new(76, 194, 255, 48) } else { Rgba8::new(204, 232, 255, 255) };
                fill_rounded_rect_aa(surf, row, 4.0, 4.0, 4.0, 4.0, hi);
                if dark {
                    fill_rounded_rect_aa(surf, DwmRect::new(row.x + 1, row.y + 4, 3, row.h - 8), 1.5, 1.5, 1.5, 1.5, Rgba8::new(76, 194, 255, 255));
                }
            } else if hover {
                let hi = if dark { Rgba8::new(255, 255, 255, 18) } else { Rgba8::new(229, 243, 255, 255) };
                fill_rounded_rect_aa(surf, row, 4.0, 4.0, 4.0, 4.0, hi);
            }
            let indent = if entry.indented { 14 } else { 4 };
            if let Some(sp) = self.sprite_for_entry_icon(entry.icon) {
                blit_sprite_scaled(surf, sp, row.x + indent + 4, row.y + 3, 15, 15);
            }
            let fg = if dark {
                if entry.bold { Rgba8::new(244, 246, 252, 255) } else { Rgba8::new(214, 220, 232, 255) }
            } else {
                Rgba8::new(24, 28, 36, 255)
            };
            let style = if entry.bold { FontStyle::UiBold } else { FontStyle::UiRegular };
            draw_text_ft(surf, row.x + indent + 24, row.y + 4, style, 11.5, entry.label, fg, row.right() - 4);
            cy += 24;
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
        let bg = if dark { Rgba8::new(25, 29, 36, 255) } else { Rgba8::new(255, 255, 255, 255) };
        surf.fill_rect(content, bg);

        let text_primary = if dark { Rgba8::new(242, 245, 250, 255) } else { Rgba8::new(22, 26, 34, 255) };
        let text_secondary = if dark { Rgba8::new(164, 172, 188, 255) } else { Rgba8::new(92, 100, 114, 255) };
        let header_col = if dark {
            Rgba8::new(146, 206, 255, 255)
        } else {
            Rgba8::new(30, 88, 168, 255)
        };
        let line_col = if dark { Rgba8::new(255, 255, 255, 22) } else { Rgba8::new(218, 226, 238, 255) };

        if entries.is_empty() {
            draw_text_ft(surf, content.x + 24, content.y + 24, FontStyle::UiRegular, 12.5, "This folder is empty.", text_secondary, content.right() - 12);
            return;
        }

        if exp.view_mode == ExplorerViewMode::Details && exp.location != ExplorerLocation::Computer && exp.location != ExplorerLocation::ControlPanel {
            let hy = content.y + 8;
            draw_text_ft(surf, content.x + 34, hy, FontStyle::UiBold, 11.5, "Name", text_secondary, content.x + 220);
            draw_text_ft(surf, content.x + 230, hy, FontStyle::UiBold, 11.5, "Type", text_secondary, content.x + 380);
            draw_text_ft(surf, content.x + 390, hy, FontStyle::UiBold, 11.5, "Size", text_secondary, content.right() - 8);
            surf.fill_rect(DwmRect::new(content.x + 8, hy + 18, content.w - 16, 1), line_col);
            let rects = layout_explorer_entries(content, exp, entries);
            for (idx, (entry, r)) in entries.iter().zip(rects.iter()).enumerate() {
                if r.bottom() > content.bottom() - 4 {
                    break;
                }
                let selected = exp.selected_item == Some(idx);
                let hover = r.contains(self.mouse_x, self.mouse_y);
                if selected || hover {
                    let hi = if dark {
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
                draw_text_ft(surf, r.x + 28, r.y + 4, FontStyle::UiRegular, 12.0, &entry.label, text_primary, r.x + 220);
                draw_text_ft(surf, r.x + 224, r.y + 4, FontStyle::UiRegular, 11.5, entry.type_str, text_secondary, r.x + 374);
                draw_text_ft(surf, r.x + 384, r.y + 4, FontStyle::UiRegular, 11.5, entry.size_str, text_secondary, r.right() - 6);
            }
            return;
        }

        // Grouped tile/icon view (My Computer, Computer, This PC, Control Panel, Folders)
        let rects = layout_explorer_entries(content, exp, entries);
        let mut last_group = "";
        for (idx, (entry, r)) in entries.iter().zip(rects.iter()).enumerate() {
            if !entry.group.is_empty() && entry.group != last_group {
                let gy = r.y - 24;
                if gy >= content.y + 2 && gy < content.bottom() - 16 {
                    draw_text_ft(surf, content.x + 14, gy, FontStyle::UiBold, 12.0, entry.group, header_col, content.right() - 12);
                    let (gw, _, _) = measure_text_ft(FontStyle::UiBold, 12.0, entry.group);
                    let lx = content.x + 14 + gw.round() as i32 + 10;
                    if lx < content.right() - 16 {
                        surf.fill_rect(DwmRect::new(lx, gy + 8, content.right() - 14 - lx, 1), line_col);
                    }
                }
                last_group = entry.group;
            }
            if r.bottom() > content.bottom() - 2 {
                continue;
            }
            let selected = exp.selected_item == Some(idx);
            let hover = r.contains(self.mouse_x, self.mouse_y);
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
            let tx = r.x + icon_sz as i32 + 16;
            draw_text_ft(surf, tx, r.y + 6, FontStyle::UiRegular, 12.0, &entry.label, text_primary, r.right() - 6);
            if let Some(pct) = entry.capacity_pct {
                if show_capacity_bars {
                    let bar_r = DwmRect::new(tx, r.y + 24, (r.w - (tx - r.x) - 10).max(60), 10);
                    draw_capacity_bar(surf, bar_r, pct, dark);
                    draw_text_ft(surf, tx, r.y + 38, FontStyle::UiRegular, 10.5, &entry.sublabel, text_secondary, r.right() - 4);
                } else if !entry.sublabel.is_empty() {
                    draw_text_ft(surf, tx, r.y + 24, FontStyle::UiRegular, 11.0, &entry.sublabel, text_secondary, r.right() - 4);
                }
            } else if !entry.sublabel.is_empty() {
                draw_text_ft(surf, tx, r.y + 24, FontStyle::UiRegular, 11.0, &entry.sublabel, text_secondary, r.right() - 4);
            }
        }
    }

    fn draw_progman_client(&self, surf: &mut Surface, win: &NativeWindow, client: DwmRect) {
        // 1. Classic Win 3.1 menubar: File  Options  Window  Help
        let mb = DwmRect::new(client.x, client.y, client.w, 22);
        surf.fill_rect(mb, Rgba8::new(255, 255, 255, 255));
        let active_menu_idx = self.popup_menu.as_ref().and_then(|m| {
            if m.source_win == Some(win.id) { m.source_menu_idx } else { None }
        });
        for (idx, (label, r)) in progman_menubar_rects(client).iter().enumerate() {
            let hover = r.contains(self.mouse_x, self.mouse_y) || active_menu_idx == Some(idx);
            if hover {
                surf.fill_rect(*r, Rgba8::new(0, 0, 128, 255));
                draw_text_ft(surf, r.x + 8, r.y + 4, FontStyle::UiBold, 12.0, label, Rgba8::new(255, 255, 255, 255), r.right());
            } else {
                draw_text_ft(surf, r.x + 8, r.y + 4, FontStyle::UiBold, 12.0, label, Rgba8::new(0, 0, 0, 255), r.right());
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
            draw_text_ft(surf, tx, ir.y + 5, FontStyle::UiRegular, 12.0, &it.label, fg, ir.right() - 48);
            if !it.shortcut.is_empty() {
                if it.shortcut == ">" {
                    let sc = if hover && !menu.dark && !menu.rounded { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(108, 114, 126, 255) };
                    draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(ir.right() - 18, ir.y + 5, 12, 14), 9, 1.4, sc);
                } else {
                    let (sw, _, _) = measure_text_ft(FontStyle::UiRegular, 11.0, it.shortcut);
                    let sx = (ir.right() - 8 - sw.round() as i32).max(tx + 60);
                    let sc = if hover && !menu.dark && !menu.rounded { Rgba8::new(230, 236, 248, 255) } else { Rgba8::new(128, 134, 146, 255) };
                    draw_text_ft(surf, sx, ir.y + 6, FontStyle::UiRegular, 11.0, it.shortcut, sc, ir.right() - 4);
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

                // Row 2 of Pinned: Control Panel, Recycle Bin
                let cell_w = (menu.w - 48) / 4;
                for (i, (label, sp)) in [
                    ("Control Panel", self.assets.icon_control_panel.as_ref()),
                    ("Recycle Bin", self.assets.icon_recycle_bin.as_ref()),
                ].iter().enumerate() {
                    let r = DwmRect::new(menu.x + 24 + (i as i32) * cell_w, menu.y + 170, cell_w - 6, 70);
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
                draw_drop_shadow(surf, menu, 7.0, 20, 130);
                fill_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(24, 48, 82, 242));
                stroke_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(178, 220, 255, 225));
                // White left column
                let left_col = DwmRect::new(menu.x + 8, menu.y + 8, 232, menu.h - 48);
                fill_rounded_rect_aa(surf, left_col, 4.0, 4.0, 4.0, 4.0, Rgba8::new(252, 253, 255, 255));
                stroke_rounded_rect_aa(surf, left_col, 4.0, 4.0, 4.0, 4.0, Rgba8::new(150, 172, 198, 255));
                // All Programs bar at bottom of white column (with crisp SDF ChevronRight, zero ASCII '>')
                surf.fill_rect(DwmRect::new(left_col.x + 8, left_col.bottom() - 32, left_col.w - 16, 1), Rgba8::new(214, 222, 232, 255));
                draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(left_col.x + 12, left_col.bottom() - 25, 12, 14), 10, 1.6, Rgba8::new(24, 32, 46, 255));
                draw_text_ft(surf, left_col.x + 28, left_col.bottom() - 24, FontStyle::UiBold, 12.0, "All Programs", Rgba8::new(24, 32, 46, 255), left_col.right() - 8);
                // Search programs and files box
                let sb = DwmRect::new(menu.x + 10, menu.bottom() - 32, 228, 24);
                surf.fill_rect(sb, Rgba8::new(255, 255, 255, 255));
                stroke_rect(surf, sb, Rgba8::new(112, 146, 184, 255));
                draw_text_ft(surf, sb.x + 8, sb.y + 5, FontStyle::UiRegular, 11.5, "Search programs and files", Rgba8::new(110, 120, 134, 255), sb.right() - 22);
                draw_ui_glyph_centered(surf, UiGlyph::SearchMagnifier, DwmRect::new(sb.right() - 22, sb.y + 4, 16, 16), 12, 1.4, Rgba8::new(66, 118, 186, 255));

                // Right translucent Aero column: framed user avatar + places + Shut down split button
                let rx = menu.x + 248;
                let rw = menu.w - 256;
                let av = DwmRect::new(rx + (rw - 44) / 2, menu.y + 6, 44, 44);
                fill_rounded_rect_aa(surf, av, 4.0, 4.0, 4.0, 4.0, Rgba8::new(72, 136, 212, 255));
                stroke_rounded_rect_aa(surf, av, 4.0, 4.0, 4.0, 4.0, Rgba8::new(235, 245, 255, 235));
                draw_text_ft(surf, av.x + 15, av.y + 12, FontStyle::UiBold, 18.0, &user[..1.min(user.len())], Rgba8::new(255, 255, 255, 255), av.right());

                let right_places = [
                    (54, user),
                    (82, "Documents"),
                    (110, "Pictures"),
                    (138, "Music"),
                    (174, "Computer"),
                    (210, "Control Panel"),
                    (238, "Devices and Printers"),
                    (266, "Default Programs"),
                    (294, "Help and Support"),
                ];
                surf.fill_rect(DwmRect::new(rx + 4, menu.y + 168, rw - 8, 1), Rgba8::new(255, 255, 255, 42));
                surf.fill_rect(DwmRect::new(rx + 4, menu.y + 204, rw - 8, 1), Rgba8::new(255, 255, 255, 42));
                for (dy, label) in right_places {
                    let pr = DwmRect::new(rx, menu.y + dy, rw, 24);
                    if pr.contains(self.mouse_x, self.mouse_y) {
                        fill_rounded_rect_aa(surf, pr, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 42));
                        stroke_rounded_rect_aa(surf, pr, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 110));
                    }
                    draw_text_shadow_ft(surf, pr.x + 8, pr.y + 5, FontStyle::UiRegular, 12.0, label, Rgba8::new(244, 248, 255, 255), Rgba8::new(0, 0, 0, 150), pr.right() - 4);
                }

                // Shut down split button (with crisp SDF ChevronRight, zero ASCII '>')
                let sd_btn = DwmRect::new(rx + 8, menu.bottom() - 32, rw - 16, 24);
                let sd_stops = [
                    (0.0, Rgba8::new(92, 134, 184, 230)),
                    (0.48, Rgba8::new(56, 98, 148, 230)),
                    (0.52, Rgba8::new(36, 74, 124, 235)),
                    (1.0, Rgba8::new(48, 88, 138, 235)),
                    (1.0, Rgba8::new(48, 88, 138, 235)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, sd_btn, 3.0, 3.0, 3.0, 3.0, &sd_stops);
                stroke_rounded_rect_aa(surf, sd_btn, 3.0, 3.0, 3.0, 3.0, Rgba8::new(196, 224, 252, 210));
                draw_text_shadow_ft(surf, sd_btn.x + 12, sd_btn.y + 5, FontStyle::UiRegular, 11.5, "Shut down", Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 150), sd_btn.right() - 22);
                surf.fill_rect(DwmRect::new(sd_btn.right() - 20, sd_btn.y + 2, 1, sd_btn.h - 4), Rgba8::new(196, 224, 252, 160));
                draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, DwmRect::new(sd_btn.right() - 18, sd_btn.y + 4, 14, 16), 9, 1.5, Rgba8::new(255, 255, 255, 255));
            }
            WindowsEdition::WinXp => {
                let xp_reg = edition_ui_regular(self.edition);
                let xp_bold = edition_ui_bold(self.edition);
                draw_drop_shadow(surf, menu, 7.0, 16, 120);
                fill_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(211, 229, 250, 255));
                // Glossy blue Luna top header (54px)
                let header_stops = [
                    (0.00, Rgba8::new(20, 94, 216, 255)),
                    (0.20, Rgba8::new(56, 146, 252, 255)),
                    (0.50, Rgba8::new(34, 118, 234, 255)),
                    (0.85, Rgba8::new(24, 96, 214, 255)),
                    (1.00, Rgba8::new(18, 82, 198, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, DwmRect::new(menu.x, menu.y, menu.w, 54), 7.0, 7.0, 0.0, 0.0, &header_stops);
                // Framed user avatar + username
                let av = DwmRect::new(menu.x + 10, menu.y + 7, 40, 40);
                fill_rounded_rect_aa(surf, av, 4.0, 4.0, 4.0, 4.0, Rgba8::new(112, 178, 252, 255));
                stroke_rounded_rect_aa(surf, av, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 240));
                draw_text_ft(surf, av.x + 13, av.y + 10, xp_bold, 17.0, &user[..1.min(user.len())], Rgba8::new(255, 255, 255, 255), av.right());
                draw_text_shadow_ft(surf, menu.x + 60, menu.y + 18, xp_bold, 14.5, user, Rgba8::new(255, 255, 255, 255), Rgba8::new(10, 38, 108, 175), menu.right() - 12);
                // Signature orange accent line under header
                surf.fill_rect(DwmRect::new(menu.x + 2, menu.y + 54, menu.w - 4, 2), Rgba8::new(230, 144, 48, 255));

                // Left white column + All Programs bar (crisp green circle + SDF ChevronRight, zero ASCII '>')
                let left_col = DwmRect::new(menu.x + 2, menu.y + 56, 196, menu.h - 94);
                surf.fill_rect(left_col, Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(left_col.x + 10, left_col.bottom() - 34, left_col.w - 20, 1), Rgba8::new(210, 214, 224, 255));
                draw_text_ft(surf, left_col.x + 36, left_col.bottom() - 24, xp_bold, 11.5, "All Programs", Rgba8::new(24, 24, 24, 255), left_col.right() - 32);
                let ap_circ = DwmRect::new(left_col.right() - 28, left_col.bottom() - 26, 18, 18);
                fill_rounded_rect_aa(surf, ap_circ, 9.0, 9.0, 9.0, 9.0, Rgba8::new(56, 168, 56, 255));
                draw_ui_glyph_centered(surf, UiGlyph::ChevronRight, ap_circ, 10, 1.7, Rgba8::new(255, 255, 255, 255));

                // Right light-blue column
                surf.fill_rect(DwmRect::new(menu.x + 198, menu.y + 56, 1, menu.h - 94), Rgba8::new(150, 182, 226, 255));
                let rx = menu.x + 202;
                let rw = menu.w - 208;
                let xp_places = [
                    (62, "My Documents", true, self.assets.icon_folder.as_ref()),
                    (90, "My Pictures", true, self.assets.icon_folder.as_ref()),
                    (118, "My Music", true, self.assets.icon_folder.as_ref()),
                    (146, "My Computer", true, self.assets.icon_computer.as_ref()),
                    (182, "Control Panel", false, self.assets.icon_control_panel.as_ref()),
                    (210, "My Network Places", false, self.assets.icon_network.as_ref()),
                    (246, "Help and Support", false, self.assets.icon_settings.as_ref()),
                    (274, "Search", false, self.assets.icon_search.as_ref()),
                    (302, "Run...", false, self.assets.icon_cmd.as_ref()),
                ];
                surf.fill_rect(DwmRect::new(rx + 6, menu.y + 176, rw - 12, 1), Rgba8::new(154, 188, 232, 255));
                surf.fill_rect(DwmRect::new(rx + 6, menu.y + 240, rw - 12, 1), Rgba8::new(154, 188, 232, 255));
                for (dy, label, bold, sp) in xp_places {
                    let pr = DwmRect::new(rx, menu.y + dy, rw, 26);
                    let hover = pr.contains(self.mouse_x, self.mouse_y);
                    if hover {
                        surf.fill_rect(pr, Rgba8::new(49, 106, 197, 255));
                    }
                    if label == "Search" {
                        let ic = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(34, 86, 168, 255) };
                        draw_ui_glyph_centered(surf, UiGlyph::SearchMagnifier, DwmRect::new(pr.x + 6, pr.y + 5, 16, 16), 13, 1.5, ic);
                    } else if label == "Help and Support" {
                        let ic = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(34, 86, 168, 255) };
                        draw_ui_glyph_centered(surf, UiGlyph::SettingsGear, DwmRect::new(pr.x + 6, pr.y + 5, 16, 16), 13, 1.4, ic);
                    } else if let Some(sp) = sp {
                        blit_sprite_scaled(surf, sp, pr.x + 6, pr.y + 5, 16, 16);
                    }
                    let fg = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(12, 42, 104, 255) };
                    let st = if bold { xp_bold } else { xp_reg };
                    draw_text_ft(surf, pr.x + 28, pr.y + 7, st, 11.0, label, fg, pr.right() - 4);
                }

                // Glossy blue footer (38px) with REAL shell32.dll ID 325 (logoff.png) & ID 329 (shutdown.png) at 24x24!
                let ftr = DwmRect::new(menu.x, menu.bottom() - 38, menu.w, 38);
                fill_vgradient(surf, ftr, Rgba8::new(56, 134, 240, 255), Rgba8::new(22, 86, 202, 255));
                let logoff_r = DwmRect::new(ftr.right() - 246, ftr.y + 7, 24, 24);
                if let Some(sp) = self.assets.icon_logoff.as_ref() {
                    blit_sprite_scaled(surf, sp, logoff_r.x, logoff_r.y, 24, 24);
                } else {
                    fill_rounded_rect_aa(surf, logoff_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(238, 178, 36, 255));
                    draw_ui_glyph_centered(surf, UiGlyph::Lock, logoff_r, 14, 1.5, Rgba8::new(255, 255, 255, 255));
                }
                draw_text_shadow_ft(surf, ftr.right() - 216, ftr.y + 13, xp_reg, 11.0, "Log Off", Rgba8::new(255, 255, 255, 255), Rgba8::new(12, 42, 110, 160), ftr.right() - 160);

                let shutdown_r = DwmRect::new(ftr.right() - 156, ftr.y + 7, 24, 24);
                if let Some(sp) = self.assets.icon_shutdown.as_ref() {
                    blit_sprite_scaled(surf, sp, shutdown_r.x, shutdown_r.y, 24, 24);
                } else {
                    fill_rounded_rect_aa(surf, shutdown_r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(222, 62, 34, 255));
                    draw_ui_glyph_centered(surf, UiGlyph::Power, shutdown_r, 14, 1.6, Rgba8::new(255, 255, 255, 255));
                }
                draw_text_shadow_ft(surf, ftr.right() - 126, ftr.y + 13, xp_reg, 11.0, "Turn Off Computer", Rgba8::new(255, 255, 255, 255), Rgba8::new(12, 42, 110, 160), ftr.right() - 6);

                stroke_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(18, 72, 186, 255));
            }
            _ => {
                surf.fill_rect(menu, Rgba8::new(192, 192, 192, 255));
                draw_bevel_3d(surf, menu, true);
                surf.fill_rect(DwmRect::new(menu.x + 3, menu.y + 3, 22, menu.h - 6), Rgba8::new(0, 0, 128, 255));
            }
        }

        // Left-column pinned items for XP, Win7, and Classic
        for (idx, item) in self.start_items.iter().enumerate() {
            let r = self.start_item_rect(idx);
            let hover = r.contains(self.mouse_x, self.mouse_y);
            if hover {
                fill_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(49, 106, 197, 255));
            }
            if let Some(sp) = self.sprite_for_app(item.app) {
                blit_sprite_scaled(surf, sp, r.x + 8, r.y + (r.h - 24) / 2, 24, 24);
            }
            let text_col = if hover { Rgba8::new(255, 255, 255, 255) } else { Rgba8::new(20, 24, 32, 255) };
            let sub_col = if hover { Rgba8::new(212, 226, 248, 255) } else { Rgba8::new(92, 102, 118, 255) };
            draw_text_ft(surf, r.x + 38, r.y + 6, FontStyle::UiBold, 12.0, item.label, text_col, r.right() - 6);
            if r.h >= 40 {
                draw_text_ft(surf, r.x + 38, r.y + 22, FontStyle::UiRegular, 10.5, item.subtitle, sub_col, r.right() - 6);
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

    fn run(&mut self, _n: u64) -> RunStats {
        self.ticks = self.ticks.saturating_add(1);
        RunStats { instructions: 0, elapsed: Duration::from_micros(1), halted: true }
    }

    fn run_until(&mut self, _deadline: Instant) -> RunStats {
        self.ticks = self.ticks.saturating_add(1);
        RunStats { instructions: 0, elapsed: Duration::from_micros(1), halted: true }
    }

    fn key(&mut self, scancode: u8) {
        let released = (scancode & 0x80) != 0;
        let code = scancode & 0x7F;
        if code == 0x2A || code == 0x36 {
            self.shift_down = !released;
            return;
        }
        if released {
            return;
        }
        if code == 0x01 {
            if self.popup_menu.is_some() {
                self.popup_menu = None;
            } else if self.is_start_menu_open() {
                self.set_start_menu_open(false);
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
            self.handle_right_down(self.mouse_x, self.mouse_y);
        } else if left_now && !left_prev {
            self.handle_left_down(self.mouse_x, self.mouse_y);
        } else if left_now && left_prev {
            if let Some((win_id, ox, oy)) = self.drag_win {
                let work_h = (self.height as i32 - self.taskbar_height()).max(120);
                if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
                    w.bounds.x = (self.mouse_x - ox).clamp(0, (self.width as i32 - w.bounds.w).max(0));
                    w.bounds.y = (self.mouse_y - oy).clamp(0, (work_h - 32).max(0));
                }
            }
        } else if !left_now && left_prev {
            self.drag_win = None;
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
        self.draw_taskbar(&mut frame);
        self.draw_start_menu(&mut frame);
        self.draw_popup_menu(&mut frame);
        self.draw_cursor(&mut frame);

        let pixel_count = (self.width as usize) * (self.height as usize);
        out.clear();
        out.reserve(pixel_count);
        for chunk in frame.pixels.chunks_exact(4) {
            out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], 0xFF]));
        }

        // If a real-VM CapturedUiAtlas is loaded for this edition & resolution, replay
        // localized Windows-rendered hover/tooltip sprites (e.g. start_hover, tray_clock_hover).
        if !self.is_start_menu_open() && self.popup_menu.is_none() {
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
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 => {
            Surface::new(width, height, Rgba8::new(0, 128, 128, 255))
        }
        WindowsEdition::Win2000 => Surface::new(width, height, Rgba8::new(58, 110, 165, 255)),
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

/// Formats the current wall-clock time and date (`"H:MM AM/PM"`, `"M/D/YYYY"`) for the taskbar tray.
fn live_clock_strings() -> (String, String) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let sod = (secs % 86_400) as u32;
    let hour24 = sod / 3_600;
    let minute = (sod % 3_600) / 60;
    let (hour12, ampm) = match hour24 {
        0 => (12, "AM"),
        1..=11 => (hour24, "AM"),
        12 => (12, "PM"),
        _ => (hour24 - 12, "PM"),
    };
    // Howard Hinnant civil-from-days algorithm (UTC).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (format!("{hour12}:{minute:02} {ampm}"), format!("{m}/{d}/{year}"))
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
            let a = src.pixels[o + 3];
            if a == 0 {
                continue;
            }
            let c = Rgba8::new(src.pixels[o], src.pixels[o + 1], src.pixels[o + 2], a);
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

fn sample_stops(stops: &[(f32, Rgba8); 5], t: f32) -> Rgba8 {
    let t = t.clamp(0.0, 1.0);
    for i in 0..4 {
        let (t0, c0) = stops[i];
        let (t1, c1) = stops[i + 1];
        if t <= t1 || i == 3 {
            let span = (t1 - t0).max(1e-4);
            return c0.lerp(c1, ((t - t0) / span).clamp(0.0, 1.0));
        }
    }
    stops[4].1
}

fn fill_rounded_multistop_vgrad_aa(
    surf: &mut Surface,
    r: DwmRect,
    r_tl: f32,
    r_tr: f32,
    r_br: f32,
    r_bl: f32,
    stops: &[(f32, Rgba8); 5],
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

fn draw_drop_shadow(surf: &mut Surface, r: DwmRect, radius: f32, spread: i32, max_alpha: u8) {
    let shadow_rect = DwmRect::new(r.x - spread, r.y - spread / 2 + 3, r.w + spread * 2, r.h + spread + 4);
    let clamped = shadow_rect.clamp_to_bounds(surf.width, surf.height);
    let inv_s = 1.0 / (spread.max(1) as f32);
    for py in clamped.y..clamped.bottom() {
        for px in clamped.x..clamped.right() {
            if px >= r.x + 2 && px < r.right() - 2 && py >= r.y + 2 && py < r.bottom() - 2 {
                continue;
            }
            let d = rounded_rect_sdf(px as f32 + 0.5, (py - 3) as f32 + 0.5, r, radius, radius, radius, radius);
            if d > 0.0 && d < spread as f32 {
                let falloff = (1.0 - d * inv_s).powi(2);
                let a = (falloff * max_alpha as f32).round() as u8;
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(0, 0, 0, a));
                }
            }
        }
    }
}

fn draw_xp_caption_btn(surf: &mut Surface, r: DwmRect, is_close: bool, hover: bool, kind: u8) {
    let stops = if is_close {
        if hover {
            [
                (0.00, Rgba8::new(252, 134, 108, 255)),
                (0.22, Rgba8::new(242, 92, 64, 255)),
                (0.65, Rgba8::new(220, 56, 32, 255)),
                (1.00, Rgba8::new(186, 36, 18, 255)),
                (1.00, Rgba8::new(186, 36, 18, 255)),
            ]
        } else {
            [
                (0.00, Rgba8::new(244, 118, 94, 255)),
                (0.22, Rgba8::new(228, 78, 52, 255)),
                (0.65, Rgba8::new(204, 48, 26, 255)),
                (1.00, Rgba8::new(170, 32, 16, 255)),
                (1.00, Rgba8::new(170, 32, 16, 255)),
            ]
        }
    } else if hover {
        [
            (0.00, Rgba8::new(124, 188, 255, 255)),
            (0.22, Rgba8::new(72, 148, 252, 255)),
            (0.65, Rgba8::new(42, 114, 232, 255)),
            (1.00, Rgba8::new(26, 86, 204, 255)),
            (1.00, Rgba8::new(26, 86, 204, 255)),
        ]
    } else {
        [
            (0.00, Rgba8::new(98, 166, 254, 255)),
            (0.22, Rgba8::new(50, 128, 242, 255)),
            (0.65, Rgba8::new(28, 96, 218, 255)),
            (1.00, Rgba8::new(18, 72, 186, 255)),
            (1.00, Rgba8::new(18, 72, 186, 255)),
        ]
    };
    fill_rounded_multistop_vgrad_aa(surf, r, 3.0, 3.0, 3.0, 3.0, &stops);
    stroke_rounded_rect_aa(surf, r, 3.0, 3.0, 3.0, 3.0, Rgba8::new(255, 255, 255, 220));
    draw_caption_glyph(surf, r, kind, Rgba8::new(255, 255, 255, 255));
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

/// Crisp anti-aliased waving 4-color Windows XP flag for the Luna Start button.
fn draw_xp_waving_flag_aa(surf: &mut Surface, x: i32, y: i32, size: i32) {
    let sf = size as f32;
    let colors = [
        Rgba8::new(242, 80, 34, 255),  // red-orange
        Rgba8::new(127, 186, 0, 255),  // green
        Rgba8::new(0, 164, 239, 255),  // blue
        Rgba8::new(255, 185, 0, 255),  // yellow
    ];
    for py in 0..size {
        for px in 0..size {
            let u = (px as f32 + 0.5) / sf;
            let wave = (u * std::f32::consts::PI * 2.0 - 0.5).sin() * 0.08;
            let v = (py as f32 + 0.5) / sf + wave;
            if !(0.08..=0.92).contains(&v) || !(0.06..=0.94).contains(&u) {
                continue;
            }
            if (u - 0.50).abs() < 0.055 || (v - 0.50).abs() < 0.055 {
                continue;
            }
            let idx = (if u > 0.50 { 1 } else { 0 }) + (if v > 0.50 { 2 } else { 0 });
            let c = colors[idx];
            // Subtle glossy highlight on upper-left of each pane
            let shade = 0.88 + 0.12 * (1.0 - (v - 0.5).abs());
            let out = Rgba8::new(
                (c.r as f32 * shade).min(255.0) as u8,
                (c.g as f32 * shade).min(255.0) as u8,
                (c.b as f32 * shade).min(255.0) as u8,
                255,
            );
            surf.blend_pixel(x + px, y + py, out);
        }
    }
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

#[derive(Clone, Copy, Debug)]
struct NavTreeEntry {
    label: &'static str,
    icon: ExplorerEntryIcon,
    target: Option<ExplorerLocation>,
    indented: bool,
    bold: bool,
}

fn nav_tree_entries(edition: WindowsEdition) -> Vec<NavTreeEntry> {
    match edition {
        WindowsEdition::Win11 => vec![
            NavTreeEntry { label: "Home", icon: ExplorerEntryIcon::Computer, target: Some(ExplorerLocation::Computer), indented: false, bold: true },
            NavTreeEntry { label: "Gallery", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Pictures), indented: false, bold: false },
            NavTreeEntry { label: "Desktop", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Desktop), indented: false, bold: false },
            NavTreeEntry { label: "Downloads", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Downloads), indented: false, bold: false },
            NavTreeEntry { label: "Documents", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Documents), indented: false, bold: false },
            NavTreeEntry { label: "Pictures", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Pictures), indented: false, bold: false },
            NavTreeEntry { label: "This PC", icon: ExplorerEntryIcon::Computer, target: Some(ExplorerLocation::Computer), indented: false, bold: true },
            NavTreeEntry { label: "Local Disk (C:)", icon: ExplorerEntryIcon::SystemDrive, target: Some(ExplorerLocation::DriveC), indented: true, bold: false },
            NavTreeEntry { label: "Network", icon: ExplorerEntryIcon::Network, target: Some(ExplorerLocation::Network), indented: false, bold: false },
        ],
        WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
            NavTreeEntry { label: "Quick access", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Computer), indented: false, bold: true },
            NavTreeEntry { label: "Desktop", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Desktop), indented: true, bold: false },
            NavTreeEntry { label: "Downloads", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Downloads), indented: true, bold: false },
            NavTreeEntry { label: "Documents", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Documents), indented: true, bold: false },
            NavTreeEntry { label: "Pictures", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Pictures), indented: true, bold: false },
            NavTreeEntry { label: "This PC", icon: ExplorerEntryIcon::Computer, target: Some(ExplorerLocation::Computer), indented: false, bold: true },
            NavTreeEntry { label: "Local Disk (C:)", icon: ExplorerEntryIcon::SystemDrive, target: Some(ExplorerLocation::DriveC), indented: true, bold: false },
            NavTreeEntry { label: "Network", icon: ExplorerEntryIcon::Network, target: Some(ExplorerLocation::Network), indented: false, bold: false },
        ],
        WindowsEdition::Win7 | WindowsEdition::WinVista => vec![
            NavTreeEntry { label: "Favorites", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Desktop), indented: false, bold: true },
            NavTreeEntry { label: "Desktop", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Desktop), indented: true, bold: false },
            NavTreeEntry { label: "Downloads", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Downloads), indented: true, bold: false },
            NavTreeEntry { label: "Libraries", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Documents), indented: false, bold: true },
            NavTreeEntry { label: "Documents", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Documents), indented: true, bold: false },
            NavTreeEntry { label: "Pictures", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Pictures), indented: true, bold: false },
            NavTreeEntry { label: "Computer", icon: ExplorerEntryIcon::Computer, target: Some(ExplorerLocation::Computer), indented: false, bold: true },
            NavTreeEntry { label: "Local Disk (C:)", icon: ExplorerEntryIcon::SystemDrive, target: Some(ExplorerLocation::DriveC), indented: true, bold: false },
            NavTreeEntry { label: "Network", icon: ExplorerEntryIcon::Network, target: Some(ExplorerLocation::Network), indented: false, bold: false },
        ],
        _ => vec![
            NavTreeEntry { label: "Desktop", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Desktop), indented: false, bold: true },
            NavTreeEntry { label: "My Documents", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::Documents), indented: true, bold: false },
            NavTreeEntry { label: "My Computer", icon: ExplorerEntryIcon::Computer, target: Some(ExplorerLocation::Computer), indented: true, bold: true },
            NavTreeEntry { label: "Local Disk (C:)", icon: ExplorerEntryIcon::HardDisk, target: Some(ExplorerLocation::DriveC), indented: true, bold: false },
            NavTreeEntry { label: "Control Panel", icon: ExplorerEntryIcon::ControlPanel, target: Some(ExplorerLocation::ControlPanel), indented: true, bold: false },
            NavTreeEntry { label: "My Network Places", icon: ExplorerEntryIcon::Network, target: Some(ExplorerLocation::Network), indented: true, bold: false },
            NavTreeEntry { label: "Recycle Bin", icon: ExplorerEntryIcon::Folder, target: Some(ExplorerLocation::RecycleBin), indented: true, bold: false },
        ],
    }
}

#[derive(Clone, Debug)]
struct ExplorerEntry {
    label: String,
    sublabel: String,
    icon: ExplorerEntryIcon,
    group: &'static str,
    target_loc: Option<ExplorerLocation>,
    target_app: Option<NativeAppKind>,
    capacity_pct: Option<f32>,
    type_str: &'static str,
    size_str: &'static str,
}

fn explorer_content_entries(loc: ExplorerLocation, edition: WindowsEdition, user: &str) -> Vec<ExplorerEntry> {
    match loc {
        ExplorerLocation::Computer => match edition {
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
                ExplorerEntry { label: "Desktop".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, group: "Folders (6)", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Documents".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, group: "Folders (6)", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Downloads".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, group: "Folders (6)", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Music".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, group: "Folders (6)", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Pictures".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, group: "Folders (6)", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Videos".into(), sublabel: "".into(), icon: ExplorerEntryIcon::Folder, group: "Folders (6)", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "38.4 GB free of 64.0 GB".into(), icon: ExplorerEntryIcon::SystemDrive, group: "Devices and drives (1)", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: Some(0.40), type_str: "Local Disk", size_str: "64.0 GB" },
            ],
            WindowsEdition::Win11 => vec![
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "38.4 GB free of 64.0 GB".into(), icon: ExplorerEntryIcon::SystemDrive, group: "Devices and drives", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: Some(0.40), type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "Desktop".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, group: "Folders", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Documents".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, group: "Folders", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Downloads".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, group: "Folders", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
                ExplorerEntry { label: "Pictures".into(), sublabel: "Pinned folder".into(), icon: ExplorerEntryIcon::Folder, group: "Folders", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ],
            WindowsEdition::Win7 | WindowsEdition::WinVista => vec![
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "38.4 GB free of 64.0 GB".into(), icon: ExplorerEntryIcon::SystemDrive, group: "Hard Disk Drives (1)", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: Some(0.40), type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "DVD RW Drive (D:)".into(), sublabel: "CD-ROM".into(), icon: ExplorerEntryIcon::CdDrive, group: "Devices with Removable Storage (1)", target_loc: None, target_app: None, capacity_pct: None, type_str: "CD Drive", size_str: "" },
            ],
            _ => vec![
                ExplorerEntry { label: "Shared Documents".into(), sublabel: "File Folder".into(), icon: ExplorerEntryIcon::Folder, group: "Files Stored on This Computer", target_loc: Some(ExplorerLocation::UsersDir), target_app: None, capacity_pct: None, type_str: "File Folder", size_str: "" },
                ExplorerEntry { label: format!("{user}'s Documents"), sublabel: "File Folder".into(), icon: ExplorerEntryIcon::UserFolder, group: "Files Stored on This Computer", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File Folder", size_str: "" },
                ExplorerEntry { label: "Local Disk (C:)".into(), sublabel: "Local Disk".into(), icon: ExplorerEntryIcon::HardDisk, group: "Hard Disk Drives", target_loc: Some(ExplorerLocation::DriveC), target_app: None, capacity_pct: None, type_str: "Local Disk", size_str: "64.0 GB" },
                ExplorerEntry { label: "3.5 Floppy (A:)".into(), sublabel: "3.5-Inch Floppy Disk".into(), icon: ExplorerEntryIcon::Floppy, group: "Devices with Removable Storage", target_loc: None, target_app: None, capacity_pct: None, type_str: "Floppy", size_str: "1.44 MB" },
                ExplorerEntry { label: "CD Drive (D:)".into(), sublabel: "CD Drive".into(), icon: ExplorerEntryIcon::CdDrive, group: "Devices with Removable Storage", target_loc: None, target_app: None, capacity_pct: None, type_str: "CD Drive", size_str: "" },
            ],
        },
        ExplorerLocation::DriveC => vec![
            ExplorerEntry { label: "Program Files".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: ExplorerLocation::UsersDir.display_title(edition, user), sublabel: "File folder".into(), icon: ExplorerEntryIcon::UserFolder, group: "", target_loc: Some(ExplorerLocation::UsersDir), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Windows".into(), sublabel: "System folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::WindowsDir), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::WindowsDir => vec![
            ExplorerEntry { label: "System32".into(), sublabel: "System folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::System32Dir), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "explorer.exe".into(), sublabel: "4,482 KB".into(), icon: ExplorerEntryIcon::Explorer, group: "", target_loc: None, target_app: Some(NativeAppKind::Explorer), capacity_pct: None, type_str: "Application", size_str: "4,482 KB" },
            ExplorerEntry { label: "notepad.exe".into(), sublabel: "201 KB".into(), icon: ExplorerEntryIcon::Notepad, group: "", target_loc: None, target_app: Some(NativeAppKind::Notepad), capacity_pct: None, type_str: "Application", size_str: "201 KB" },
        ],
        ExplorerLocation::System32Dir => vec![
            ExplorerEntry { label: "cmd.exe".into(), sublabel: "289 KB".into(), icon: ExplorerEntryIcon::Cmd, group: "", target_loc: None, target_app: Some(NativeAppKind::CmdPrompt), capacity_pct: None, type_str: "Application", size_str: "289 KB" },
            ExplorerEntry { label: "notepad.exe".into(), sublabel: "201 KB".into(), icon: ExplorerEntryIcon::Notepad, group: "", target_loc: None, target_app: Some(NativeAppKind::Notepad), capacity_pct: None, type_str: "Application", size_str: "201 KB" },
            ExplorerEntry { label: "taskmgr.exe".into(), sublabel: "1,128 KB".into(), icon: ExplorerEntryIcon::TaskMgr, group: "", target_loc: None, target_app: Some(NativeAppKind::TaskManager), capacity_pct: None, type_str: "Application", size_str: "1,128 KB" },
            ExplorerEntry { label: "kernel32.dll".into(), sublabel: "768 KB".into(), icon: ExplorerEntryIcon::ControlPanel, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "Application extension", size_str: "768 KB" },
            ExplorerEntry { label: "user32.dll".into(), sublabel: "1,692 KB".into(), icon: ExplorerEntryIcon::ControlPanel, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "Application extension", size_str: "1,692 KB" },
            ExplorerEntry { label: "shell32.dll".into(), sublabel: "7,420 KB".into(), icon: ExplorerEntryIcon::ControlPanel, group: "", target_loc: None, target_app: None, capacity_pct: None, type_str: "Application extension", size_str: "7,420 KB" },
        ],
        ExplorerLocation::UsersDir => vec![
            ExplorerEntry { label: user.to_string(), sublabel: "User Profile".into(), icon: ExplorerEntryIcon::UserFolder, group: "", target_loc: Some(ExplorerLocation::UserHome), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Public".into(), sublabel: "Shared folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::UserHome => vec![
            ExplorerEntry { label: "Desktop".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::Desktop), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Documents".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::Documents), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Downloads".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::Downloads), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
            ExplorerEntry { label: "Pictures".into(), sublabel: "File folder".into(), icon: ExplorerEntryIcon::Folder, group: "", target_loc: Some(ExplorerLocation::Pictures), target_app: None, capacity_pct: None, type_str: "File folder", size_str: "" },
        ],
        ExplorerLocation::Desktop | ExplorerLocation::Documents | ExplorerLocation::Downloads | ExplorerLocation::Pictures => vec![
            ExplorerEntry { label: "notes.txt".into(), sublabel: "Text Document".into(), icon: ExplorerEntryIcon::Notepad, group: "", target_loc: None, target_app: Some(NativeAppKind::Notepad), capacity_pct: None, type_str: "Text Document", size_str: "1 KB" },
        ],
        ExplorerLocation::ControlPanel => vec![
            ExplorerEntry { label: "System and Security".into(), sublabel: "Review computer status".into(), icon: ExplorerEntryIcon::CplSystem, group: "Adjust your computer's settings", target_loc: None, target_app: Some(NativeAppKind::TaskManager), capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "Network and Internet".into(), sublabel: "View network status".into(), icon: ExplorerEntryIcon::CplNetwork, group: "Adjust your computer's settings", target_loc: Some(ExplorerLocation::Network), target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "Hardware and Sound".into(), sublabel: "View devices and printers".into(), icon: ExplorerEntryIcon::CplHardware, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "Programs".into(), sublabel: "Uninstall a program".into(), icon: ExplorerEntryIcon::CplPrograms, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "User Accounts".into(), sublabel: format!("Active user: {user}"), icon: ExplorerEntryIcon::CplUsers, group: "Adjust your computer's settings", target_loc: Some(ExplorerLocation::UserHome), target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "Appearance and Personalization".into(), sublabel: "Change theme and desktop".into(), icon: ExplorerEntryIcon::CplAppearance, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "Clock and Region".into(), sublabel: "Change date and time".into(), icon: ExplorerEntryIcon::CplClock, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
            ExplorerEntry { label: "Ease of Access".into(), sublabel: "Optimize visual display".into(), icon: ExplorerEntryIcon::CplEase, group: "Adjust your computer's settings", target_loc: None, target_app: None, capacity_pct: None, type_str: "Control Panel", size_str: "" },
        ],
        ExplorerLocation::RecycleBin => Vec::new(),
        ExplorerLocation::Network => vec![
            ExplorerEntry { label: "USER-PC".into(), sublabel: "Workgroup: WORKGROUP".into(), icon: ExplorerEntryIcon::Computer, group: "Computer (1)", target_loc: Some(ExplorerLocation::Computer), target_app: None, capacity_pct: None, type_str: "Computer", size_str: "" },
        ],
    }
}

fn layout_explorer_entries(content: DwmRect, exp: &ExplorerState, entries: &[ExplorerEntry]) -> Vec<DwmRect> {
    if exp.view_mode == ExplorerViewMode::Details && exp.location != ExplorerLocation::Computer && exp.location != ExplorerLocation::ControlPanel {
        return entries
            .iter()
            .enumerate()
            .map(|(i, _)| DwmRect::new(content.x + 8, content.y + 30 + (i as i32) * 24, (content.w - 16).max(60), 22))
            .collect();
    }
    let tile_w = if exp.location == ExplorerLocation::ControlPanel {
        250.min((content.w - 28).max(160))
    } else {
        214.min((content.w - 28).max(150))
    };
    let tile_h = 56;
    let cols = ((content.w - 24) / (tile_w + 10)).max(1) as usize;
    let mut out = Vec::with_capacity(entries.len());
    let mut y = content.y + 12;
    let mut col = 0usize;
    let mut last_group = "";

    for entry in entries {
        if !entry.group.is_empty() && entry.group != last_group {
            if col > 0 {
                y += tile_h + 10;
                col = 0;
            }
            if !last_group.is_empty() {
                y += 10;
            }
            y += 24;
            last_group = entry.group;
        }
        let x = content.x + 14 + (col as i32) * (tile_w + 10);
        out.push(DwmRect::new(x, y, tile_w, tile_h));
        col += 1;
        if col >= cols {
            col = 0;
            y += tile_h + 8;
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
}
