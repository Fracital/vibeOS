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
use std::time::{Duration, Instant};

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
use vibe_win::native_win_host::{NativeWindowsSession, WindowsEdition};

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};
use crate::pe_rsrc_loader::{RgbaSprite, WindowsAssetPack, find_public_dir};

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

struct NativeWindow {
    id: u32,
    app: NativeAppKind,
    title: String,
    bounds: DwmRect,
    minimized: bool,
    cmd_lines: Vec<String>,
    cmd_input: String,
    notepad_lines: Vec<String>,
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
                candidates.push(wf.join("tahomabd.ttf"));
            }
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"));
            candidates.push(PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"));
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
    draw_text_ft(surf, x + 1, y + 1, style, px, text, shadow, max_x);
    draw_text_ft(surf, x, y, style, px, text, col, max_x);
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
    registry: NtRegistry,
    objects: NtObjectManager,
    scm: ServiceControlManager,
    kernel: NtFastKernel,
    shell: ShellHost,
    cmd_runtime: CmdRuntime,
    assets: Arc<WindowsAssetPack>,
    wallpaper: Surface,
    wallpaper_dirty: bool,
    shortcuts: Vec<DesktopShortcut>,
    start_items: Vec<StartMenuItem>,
    pinned_items: Vec<PinnedTaskItem>,
    windows: Vec<NativeWindow>,
    next_win_id: u32,
    focused_win: Option<u32>,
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

        // 2. Boot `vibe-win` native session & shell.
        let session = NativeWindowsSession::boot(edition);
        let shell = Self::init_shell(edition, width as i32, height as i32);

        // 3. Configure `cmd.exe` runtime with authentic `User` profile & environment.
        let mut cmd_runtime = CmdRuntime::new();
        let profile_dir = user_profile_dir(edition);
        let _ = cmd_runtime.run_batch(
            &format!("set USERNAME=User\r\nset USERPROFILE={profile_dir}\r\nset HOMEPATH=\\Users\\User\r\n"),
            "C:\\Windows\\System32\\init.cmd",
            &[],
        );
        let _ = cmd_runtime.host.fs.write_file(
            &format!("{profile_dir}\\Desktop\\notes.txt"),
            b"Welcome to Windows.\r\n",
        );

        // 4. Load real Windows assets (wallpapers, icons, Aero sprites) from cache / repo.
        let assets = WindowsAssetPack::load(edition);
        let wallpaper = build_wallpaper(edition, width, height, &assets);

        let computer_label = match edition {
            WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC",
            WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::WinVista => "Computer",
            _ => "My Computer",
        };
        let shortcuts = vec![
            DesktopShortcut { id: 1, label: computer_label, app: NativeAppKind::Explorer, x: 18, y: 18, selected: false },
            DesktopShortcut { id: 2, label: "Recycle Bin", app: NativeAppKind::Explorer, x: 18, y: 108, selected: false },
            DesktopShortcut { id: 3, label: "Command Prompt", app: NativeAppKind::CmdPrompt, x: 18, y: 198, selected: false },
            DesktopShortcut { id: 4, label: "Notepad", app: NativeAppKind::Notepad, x: 18, y: 288, selected: false },
            DesktopShortcut { id: 5, label: "Task Manager", app: NativeAppKind::TaskManager, x: 18, y: 378, selected: false },
        ];

        let start_items = vec![
            StartMenuItem {
                label: "Command Prompt",
                subtitle: "Windows Command Processor",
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

        let pinned_items = vec![
            PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Explorer },
            PinnedTaskItem { app: NativeAppKind::Explorer, icon_kind: PinnedIconKind::Browser },
            PinnedTaskItem { app: NativeAppKind::CmdPrompt, icon_kind: PinnedIconKind::Cmd },
            PinnedTaskItem { app: NativeAppKind::Notepad, icon_kind: PinnedIconKind::Notepad },
            PinnedTaskItem { app: NativeAppKind::TaskManager, icon_kind: PinnedIconKind::TaskMgr },
        ];

        let mut engine = Self {
            edition,
            width,
            height,
            boot_elapsed: Duration::ZERO,
            session,
            registry,
            objects,
            scm,
            kernel,
            shell,
            cmd_runtime,
            assets,
            wallpaper,
            wallpaper_dirty: false,
            shortcuts,
            start_items,
            pinned_items,
            windows: Vec::new(),
            next_win_id: 1,
            focused_win: None,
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

    fn start_menu_rect(&self) -> DwmRect {
        let th = self.taskbar_height();
        let work_h = (self.height as i32 - th).max(160);
        match self.edition {
            WindowsEdition::Win11 => {
                let w = 440.min(self.width as i32 - 24);
                let h = 340.min(work_h - 16);
                DwmRect::new((self.width as i32 - w) / 2, work_h - h - 10, w, h)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                let w = 380.min(self.width as i32 - 16);
                let h = 340.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                let w = 360.min(self.width as i32 - 16);
                let h = 344.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            WindowsEdition::WinXp => {
                let w = 350.min(self.width as i32 - 16);
                let h = 316.min(work_h - 8);
                DwmRect::new(0, work_h - h, w, h)
            }
            _ => {
                let w = 232.min(self.width as i32 - 16);
                let h = 230.min(work_h - 8);
                DwmRect::new(2, work_h - h, w, h)
            }
        }
    }

    fn start_item_rect(&self, index: usize) -> DwmRect {
        let menu = self.start_menu_rect();
        match self.edition {
            WindowsEdition::Win11 => {
                let col = (index % 2) as i32;
                let row = (index / 2) as i32;
                let cell_w = (menu.w - 48) / 2;
                DwmRect::new(menu.x + 20 + col * (cell_w + 8), menu.y + 72 + row * 68, cell_w, 58)
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                DwmRect::new(menu.x + 12, menu.y + 44 + (index as i32) * 52, 200, 44)
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                DwmRect::new(menu.x + 10, menu.y + 16 + (index as i32) * 52, 206, 44)
            }
            WindowsEdition::WinXp => {
                DwmRect::new(menu.x + 8, menu.y + 54 + (index as i32) * 48, 186, 42)
            }
            _ => DwmRect::new(menu.x + 28, menu.y + 10 + (index as i32) * 44, menu.w - 34, 38),
        }
    }

    pub fn open_app(&mut self, app: NativeAppKind) -> u32 {
        let _ = self.session.launch(app.exe_name());
        let id = self.next_win_id;
        self.next_win_id += 1;

        let offset = ((self.windows.len() as i32) % 6) * 28;
        let work_h = (self.height as i32 - self.taskbar_height()).max(200);
        let (dw, dh) = match app {
            NativeAppKind::CmdPrompt => (600, 380),
            NativeAppKind::Notepad => (540, 360),
            NativeAppKind::Explorer => (580, 380),
            NativeAppKind::TaskManager => (540, 360),
            NativeAppKind::ProgramManager => (500, 320),
        };
        let w = dw.min(self.width as i32 - 32).max(260);
        let h = dh.min(work_h - 32).max(180);
        let x = (132 + offset).min((self.width as i32 - w - 8).max(8));
        let y = (54 + offset).min((work_h - h - 8).max(8));

        let cmd_lines = cmd_banner_lines(self.edition);
        let notepad_lines = vec![String::new()];

        self.windows.push(NativeWindow {
            id,
            app,
            title: app.title(self.edition).to_string(),
            bounds: DwmRect::new(x, y, w, h),
            minimized: false,
            cmd_lines,
            cmd_input: String::new(),
            notepad_lines,
        });
        self.focused_win = Some(id);
        self.set_start_menu_open(false);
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
            _ => {
                let m = FrameMetrics::for_style(self.dwm_style(), b, false);
                (m.min_btn, m.max_btn, m.close_btn, m.client_rect, m.titlebar_height as i32)
            }
        }
    }

    fn handle_left_down(&mut self, x: i32, y: i32) {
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
            let titlebar = DwmRect::new(bounds.x, bounds.y, bounds.w, tb_h);
            if titlebar.contains(x, y) {
                self.drag_win = Some((id, x - bounds.x, y - bounds.y));
                return;
            }
            if app == NativeAppKind::ProgramManager {
                let items = [
                    (NativeAppKind::CmdPrompt, client.x + 24, client.y + 32),
                    (NativeAppKind::Notepad, client.x + 132, client.y + 32),
                    (NativeAppKind::Explorer, client.x + 240, client.y + 32),
                    (NativeAppKind::TaskManager, client.x + 348, client.y + 32),
                ];
                for (target_app, ix, iy) in items {
                    if DwmRect::new(ix, iy, 88, 64).contains(x, y) {
                        self.open_app(target_app);
                        return;
                    }
                }
            }
            return;
        }

        // Check desktop icons.
        let mut hit_icon = None;
        for icon in &mut self.shortcuts {
            let r = DwmRect::new(icon.x, icon.y, 78, 76);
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
                self.open_app(app);
            } else {
                self.last_clicked_icon = Some(icon_id);
            }
        } else {
            self.last_clicked_icon = None;
            self.focused_win = None;
        }
    }

    fn execute_cmd_line(&mut self, win_id: u32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
            return;
        };
        let cmdline = std::mem::take(&mut self.windows[pos].cmd_input);
        let trimmed = cmdline.trim().to_string();
        let prompt_dir = user_profile_dir(self.edition);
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
        let icon_sz: u32 = match self.edition {
            WindowsEdition::Win10 | WindowsEdition::Win11 | WindowsEdition::Win7 | WindowsEdition::WinVista => 38,
            _ => 32,
        };
        for icon in &self.shortcuts {
            if icon.selected {
                fill_rounded_rect_aa(surf, DwmRect::new(icon.x, icon.y, 78, 76), 3.0, 3.0, 3.0, 3.0, Rgba8::new(56, 138, 232, 92));
                stroke_rounded_rect_aa(surf, DwmRect::new(icon.x, icon.y, 78, 76), 3.0, 3.0, 3.0, 3.0, Rgba8::new(160, 212, 255, 200));
            }
            let sprite = match icon.app {
                NativeAppKind::Explorer if icon.id == 2 => self.assets.icon_recycle_bin.as_ref(),
                NativeAppKind::Explorer => self.assets.icon_computer.as_ref(),
                other => self.sprite_for_app(other),
            };
            let ix = icon.x + (78 - icon_sz as i32) / 2;
            let iy = icon.y + 6;
            if let Some(sp) = sprite {
                blit_sprite_scaled(surf, sp, ix, iy, icon_sz, icon_sz);
            } else {
                fill_rounded_rect_aa(surf, DwmRect::new(ix, iy, icon_sz as i32, icon_sz as i32), 5.0, 5.0, 5.0, 5.0, Rgba8::new(72, 132, 214, 255));
            }

            // Crisp FreeType centered label with drop shadow (2-line wrap if needed).
            let label_y = iy + icon_sz as i32 + 5;
            let (lw, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, icon.label);
            if lw <= 76.0 || !icon.label.contains(' ') {
                let tx = (icon.x + ((78.0 - lw) * 0.5).round() as i32).max(2);
                draw_text_shadow_ft(
                    surf,
                    tx,
                    label_y,
                    FontStyle::UiRegular,
                    12.0,
                    icon.label,
                    Rgba8::new(255, 255, 255, 255),
                    Rgba8::new(0, 0, 0, 195),
                    surf.width as i32 - 2,
                );
            } else if let Some((l1, l2)) = icon.label.split_once(' ') {
                let (w1, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, l1);
                let (w2, _, _) = measure_text_ft(FontStyle::UiRegular, 12.0, l2);
                let tx1 = (icon.x + ((78.0 - w1) * 0.5).round() as i32).max(2);
                let tx2 = (icon.x + ((78.0 - w2) * 0.5).round() as i32).max(2);
                draw_text_shadow_ft(surf, tx1, label_y, FontStyle::UiRegular, 12.0, l1, Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 195), surf.width as i32 - 2);
                draw_text_shadow_ft(surf, tx2, label_y + 14, FontStyle::UiRegular, 12.0, l2, Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 195), surf.width as i32 - 2);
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
                        b.y + 7,
                        FontStyle::UiBold,
                        13.0,
                        &win.title,
                        Rgba8::new(255, 255, 255, 255),
                        Rgba8::new(0, 32, 110, 210),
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
                    draw_drop_shadow(surf, b, 8.0, 20, if active { 130 } else { 72 });
                    let mica_bg = if active { Rgba8::new(32, 36, 44, 255) } else { Rgba8::new(40, 44, 52, 255) };
                    fill_rounded_rect_aa(surf, b, 8.0, 8.0, 8.0, 8.0, mica_bg);
                    stroke_rounded_rect_aa(surf, b, 8.0, 8.0, 8.0, 8.0, Rgba8::new(255, 255, 255, if active { 42 } else { 22 }));

                    if let Some(sp) = self.sprite_for_app(win.app) {
                        blit_sprite_scaled(surf, sp, b.x + 10, b.y + 8, 16, 16);
                    }
                    let title_col = if active { Rgba8::new(244, 246, 252, 255) } else { Rgba8::new(168, 174, 186, 255) };
                    draw_text_ft(surf, b.x + 32, b.y + 8, FontStyle::UiRegular, 12.5, &win.title, title_col, min_btn.x - 8);

                    draw_modern_caption_btn(surf, min_btn, 0, min_hover, true);
                    draw_modern_caption_btn(surf, max_btn, 1, max_hover, true);
                    draw_modern_caption_btn(surf, close_btn, 2, close_hover, true);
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
                surf.fill_rect(client, Rgba8::new(12, 12, 12, 255));
                let line_h = 16;
                let max_rows = ((client.h - 14) / line_h).max(1) as usize;
                let total = win.cmd_lines.len();
                let start_row = total.saturating_sub(max_rows.saturating_sub(1));
                let mut y = client.y + 8;
                for line in &win.cmd_lines[start_row..] {
                    draw_text_ft(surf, client.x + 8, y, FontStyle::Mono, 13.0, line, Rgba8::new(204, 204, 204, 255), client.right() - 8);
                    y += line_h;
                }
                let prompt = format!("{}>{}_", user_profile_dir(self.edition), win.cmd_input);
                draw_text_ft(surf, client.x + 8, y, FontStyle::Mono, 13.0, &prompt, Rgba8::new(235, 235, 235, 255), client.right() - 8);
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
                surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));
                surf.fill_rect(DwmRect::new(client.x, client.y, client.w, 30), Rgba8::new(243, 245, 248, 255));
                let addr_box = DwmRect::new(client.x + 10, client.y + 4, (client.w - 20).max(40), 22);
                surf.fill_rect(addr_box, Rgba8::new(255, 255, 255, 255));
                stroke_rect(surf, addr_box, Rgba8::new(204, 210, 220, 255));
                draw_text_ft(surf, addr_box.x + 8, addr_box.y + 4, FontStyle::UiRegular, 12.0, "C:\\Windows\\System32", Rgba8::new(28, 32, 40, 255), addr_box.right() - 6);
                surf.fill_rect(DwmRect::new(client.x, client.y + 30, client.w, 1), Rgba8::new(218, 222, 230, 255));

                let mut y = client.y + 38;
                draw_text_ft(surf, client.x + 34, y, FontStyle::UiBold, 12.0, "Name", Rgba8::new(92, 100, 114, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 220, y, FontStyle::UiBold, 12.0, "Type", Rgba8::new(92, 100, 114, 255), client.right() - 8);
                draw_text_ft(surf, client.x + 390, y, FontStyle::UiBold, 12.0, "Size", Rgba8::new(92, 100, 114, 255), client.right() - 8);
                y += 20;
                surf.fill_rect(DwmRect::new(client.x + 8, y - 4, client.w - 16, 1), Rgba8::new(232, 235, 240, 255));

                let rows = [
                    ("cmd.exe", "Application", "289 KB"),
                    ("notepad.exe", "Application", "201 KB"),
                    ("explorer.exe", "Application", "4,482 KB"),
                    ("taskmgr.exe", "Application", "1,128 KB"),
                    ("kernel32.dll", "Application extension", "768 KB"),
                    ("user32.dll", "Application extension", "1,692 KB"),
                    ("shell32.dll", "Application extension", "7,420 KB"),
                ];
                for (name, typ, sz) in rows {
                    if y + 18 > client.bottom() - 8 {
                        break;
                    }
                    if let Some(sp) = self.assets.icon_folder.as_ref() {
                        blit_sprite_scaled(surf, sp, client.x + 12, y - 1, 16, 16);
                    }
                    draw_text_ft(surf, client.x + 34, y, FontStyle::UiRegular, 12.0, name, Rgba8::new(22, 26, 34, 255), client.x + 212);
                    draw_text_ft(surf, client.x + 220, y, FontStyle::UiRegular, 12.0, typ, Rgba8::new(82, 88, 100, 255), client.x + 382);
                    draw_text_ft(surf, client.x + 390, y, FontStyle::UiRegular, 12.0, sz, Rgba8::new(82, 88, 100, 255), client.right() - 8);
                    y += 22;
                }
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
                surf.fill_rect(client, Rgba8::new(255, 255, 255, 255));
                draw_text_ft(surf, client.x + 12, client.y + 10, FontStyle::UiBold, 13.0, "Main", Rgba8::new(0, 0, 128, 255), client.right() - 8);
                let items = [
                    ("MS-DOS Prompt", NativeAppKind::CmdPrompt, client.x + 24, client.y + 36),
                    ("Notepad", NativeAppKind::Notepad, client.x + 132, client.y + 36),
                    ("File Manager", NativeAppKind::Explorer, client.x + 240, client.y + 36),
                    ("Task List", NativeAppKind::TaskManager, client.x + 348, client.y + 36),
                ];
                for (label, app, ix, iy) in items {
                    if let Some(sp) = self.sprite_for_app(app) {
                        blit_sprite_scaled(surf, sp, ix + 18, iy, 32, 32);
                    }
                    draw_text_ft(surf, ix + 4, iy + 38, FontStyle::UiRegular, 11.5, label, Rgba8::new(0, 0, 0, 255), ix + 96);
                }
            }
        }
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

        match self.edition {
            WindowsEdition::Win11 => {
                // 48px Dark Mica taskbar
                fill_rect_alpha(surf, bar, Rgba8::new(24, 28, 36, 232));
                surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), Rgba8::new(255, 255, 255, 36));

                // Centered Start button
                if start_open || start_hover {
                    fill_rounded_rect_aa(surf, start, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 28));
                }
                draw_win11_logo_aa(surf, start.x + 10, start.y + 10, 20);

                // Rounded Search pill
                let pill = DwmRect::new(start.x + start.w + 6, ty + 9, 136, 30);
                fill_rounded_rect_aa(surf, pill, 15.0, 15.0, 15.0, 15.0, Rgba8::new(255, 255, 255, 24));
                stroke_rounded_rect_aa(surf, pill, 15.0, 15.0, 15.0, 15.0, Rgba8::new(255, 255, 255, 42));
                if let Some(sp) = self.assets.icon_search.as_ref() {
                    blit_sprite_tinted(surf, sp, pill.x + 12, pill.y + 7, 15, 15, Rgba8::new(220, 228, 240, 255));
                }
                draw_text_ft(surf, pill.x + 34, pill.y + 8, FontStyle::UiRegular, 12.5, "Search", Rgba8::new(210, 218, 230, 255), pill.right() - 8);

                // Task View button
                let tv = DwmRect::new(pill.right() + 6, ty + 4, 40, 40);
                if tv.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, tv, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 24));
                }
                if let Some(sp) = self.assets.icon_task_view.as_ref() {
                    blit_sprite_tinted(surf, sp, tv.x + 11, tv.y + 11, 18, 18, Rgba8::new(235, 240, 248, 255));
                }

                // Centered pinned icons + active pill indicators
                self.draw_modern_pinned_icons(surf, true);

                // Right-side Win11 system tray
                let right = self.width as i32;
                if let Some(sp) = self.assets.tray_chevron_light.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 182, ty + 18, 12, 12);
                }
                let qs_pill = DwmRect::new(right - 160, ty + 8, 66, 32);
                if qs_pill.contains(self.mouse_x, self.mouse_y) {
                    fill_rounded_rect_aa(surf, qs_pill, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 24));
                }
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, qs_pill.x + 10, qs_pill.y + 8, 16, 16);
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, qs_pill.x + 36, qs_pill.y + 8, 16, 16);
                }
                draw_text_ft(surf, right - 82, ty + 9, FontStyle::UiRegular, 12.0, "12:00 PM", Rgba8::new(244, 246, 250, 255), right - 8);
                draw_text_ft(surf, right - 82, ty + 25, FontStyle::UiRegular, 11.5, "12/13/2026", Rgba8::new(210, 216, 226, 255), right - 8);
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                // 40px Dark Acrylic taskbar
                fill_rect_alpha(surf, bar, Rgba8::new(16, 16, 16, 236));
                surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), Rgba8::new(255, 255, 255, 24));

                // Perspective Windows 10 Start icon
                if start_open || start_hover {
                    fill_rect_alpha(surf, start, Rgba8::new(255, 255, 255, 26));
                }
                let logo_col = if start_hover || start_open {
                    Rgba8::new(76, 194, 255, 255)
                } else {
                    Rgba8::new(245, 247, 250, 255)
                };
                draw_win10_flag_aa(surf, start.x + 15, start.y + 11, 18, logo_col);

                if self.edition == WindowsEdition::Win10 {
                    // Authentic white "Type here to search" box
                    let sb = DwmRect::new(48, ty + 1, 232, th - 2);
                    surf.fill_rect(sb, Rgba8::new(255, 255, 255, 255));
                    stroke_rect(surf, sb, Rgba8::new(212, 212, 212, 255));
                    if let Some(sp) = self.assets.icon_search.as_ref() {
                        blit_sprite_tinted(surf, sp, sb.x + 12, sb.y + 11, 16, 16, Rgba8::new(64, 64, 64, 255));
                    }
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

                // Right-side Win10 system tray
                let right = self.width as i32;
                if let Some(sp) = self.assets.tray_chevron_light.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 208, ty + 14, 12, 12);
                }
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 184, ty + 12, 16, 16);
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 156, ty + 12, 16, 16);
                }
                draw_text_ft(surf, right - 124, ty + 5, FontStyle::UiRegular, 11.5, "12:00 PM", Rgba8::new(244, 246, 250, 255), right - 44);
                draw_text_ft(surf, right - 128, ty + 21, FontStyle::UiRegular, 11.0, "12/13/2026", Rgba8::new(224, 228, 236, 255), right - 44);
                // Action Center notification icon
                draw_action_center_icon(surf, right - 34, ty + 12, Rgba8::new(236, 240, 246, 255));
                // Show Desktop sliver
                surf.fill_rect(DwmRect::new(right - 6, ty, 1, th), Rgba8::new(255, 255, 255, 64));
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                // 40px Translucent Aero Glass taskbar
                let params = ColorizationParams::win7_sky_active();
                for py in ty..(self.height as i32) {
                    for px in 0..(self.width as i32) {
                        let bg = surf.get_pixel(px, py);
                        let glass = apply_win7_aero_glass_pixel(bg, &params, px, py - ty, th);
                        surf.set_pixel(px, py, glass);
                    }
                }
                surf.fill_rect(DwmRect::new(0, ty, self.width as i32, 1), Rgba8::new(24, 42, 64, 210));
                surf.fill_rect(DwmRect::new(0, ty + 1, self.width as i32, 1), Rgba8::new(220, 238, 255, 190));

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

                // Pinned Aero glass icons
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
                        blit_sprite_scaled(surf, sp, rect.x + (rect.w - 28) / 2, rect.y + (rect.h - 28) / 2, 28, 28);
                    }
                }

                // Win7 system tray + Show Desktop glass sliver
                let right = self.width as i32;
                if let Some(sp) = self.assets.tray_chevron_light.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 168, ty + 14, 12, 12);
                }
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 146, ty + 12, 16, 16);
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, right - 122, ty + 12, 16, 16);
                }
                draw_text_shadow_ft(surf, right - 92, ty + 5, FontStyle::UiRegular, 11.5, "12:00 PM", Rgba8::new(255, 255, 255, 255), Rgba8::new(0, 0, 0, 140), right - 16);
                draw_text_shadow_ft(surf, right - 96, ty + 20, FontStyle::UiRegular, 11.0, "12/13/2026", Rgba8::new(240, 246, 255, 255), Rgba8::new(0, 0, 0, 140), right - 16);
                // Show Desktop glass rectangle
                let sd = DwmRect::new(right - 14, ty + 1, 14, th - 1);
                fill_rect_alpha(surf, sd, Rgba8::new(255, 255, 255, 48));
                surf.fill_rect(DwmRect::new(sd.x, ty + 1, 1, th - 1), Rgba8::new(255, 255, 255, 160));
            }
            WindowsEdition::WinXp => {
                // 30px Glossy Luna Royal-Blue Taskbar
                let bar_stops = [
                    (0.00, Rgba8::new(49, 104, 213, 255)),
                    (0.10, Rgba8::new(73, 147, 230, 255)),
                    (0.24, Rgba8::new(36, 93, 218, 255)),
                    (0.86, Rgba8::new(31, 83, 200, 255)),
                    (1.00, Rgba8::new(25, 65, 165, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, bar, 0.0, 0.0, 0.0, 0.0, &bar_stops);

                // Rounded pill-shaped glossy green Luna Start button (curved right edge!)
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
                    FontStyle::UiBoldItalic,
                    16.0,
                    "start",
                    Rgba8::new(255, 255, 255, 255),
                    Rgba8::new(16, 68, 16, 220),
                    start.right() - 6,
                );

                // Quick Launch icons (Explorer, Browser, Cmd)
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

                // Open window Luna buttons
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
                    draw_text_ft(surf, rect.x + 26, rect.y + 5, FontStyle::UiRegular, 12.0, &win.title, Rgba8::new(255, 255, 255, 255), rect.right() - 6);
                }

                // Right-side light-blue Luna notification tray
                let tray_w = 132;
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
                if let Some(sp) = self.assets.tray_security.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 8, ty + 7, 16, 16);
                }
                if let Some(sp) = self.assets.tray_wifi.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 28, ty + 7, 16, 16);
                }
                if let Some(sp) = self.assets.tray_volume.as_ref() {
                    blit_sprite_scaled(surf, sp, tray_x + 48, ty + 7, 16, 16);
                }
                draw_text_ft(surf, tray_x + 70, ty + 8, FontStyle::UiRegular, 12.0, "12:00 PM", Rgba8::new(255, 255, 255, 255), self.width as i32 - 6);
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
                draw_text_ft(surf, clock_rect.x + 8, ty + 7, FontStyle::UiRegular, 11.5, "12:00 PM", Rgba8::new(0, 0, 0, 255), clock_rect.right() - 4);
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
                    fill_rounded_rect_aa(surf, rect, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 32));
                } else if hover {
                    fill_rounded_rect_aa(surf, rect, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 20));
                }
                if let Some(sp) = self.sprite_for_pinned(item.icon_kind) {
                    blit_sprite_scaled(surf, sp, rect.x + (rect.w - icon_sz as i32) / 2, rect.y + (rect.h - icon_sz as i32) / 2 - 1, icon_sz, icon_sz);
                }
                if active {
                    let pill = DwmRect::new(rect.x + (rect.w - 16) / 2, rect.bottom() - 4, 16, 3);
                    fill_rounded_rect_aa(surf, pill, 1.5, 1.5, 1.5, 1.5, Rgba8::new(76, 194, 255, 255));
                } else if running {
                    let pill = DwmRect::new(rect.x + (rect.w - 6) / 2, rect.bottom() - 4, 6, 3);
                    fill_rounded_rect_aa(surf, pill, 1.5, 1.5, 1.5, 1.5, Rgba8::new(180, 190, 204, 255));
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

    fn draw_start_menu(&self, surf: &mut Surface) {
        if !self.is_start_menu_open() {
            return;
        }
        let menu = self.start_menu_rect();
        match self.edition {
            WindowsEdition::Win11 => {
                draw_drop_shadow(surf, menu, 8.0, 20, 120);
                fill_rounded_rect_aa(surf, menu, 8.0, 8.0, 8.0, 8.0, Rgba8::new(30, 34, 44, 244));
                stroke_rounded_rect_aa(surf, menu, 8.0, 8.0, 8.0, 8.0, Rgba8::new(255, 255, 255, 36));
                let search = DwmRect::new(menu.x + 20, menu.y + 18, menu.w - 40, 32);
                fill_rounded_rect_aa(surf, search, 16.0, 16.0, 16.0, 16.0, Rgba8::new(20, 24, 32, 255));
                stroke_rounded_rect_aa(surf, search, 16.0, 16.0, 16.0, 16.0, Rgba8::new(76, 194, 255, 160));
                draw_text_ft(surf, search.x + 14, search.y + 9, FontStyle::UiRegular, 12.5, "Search for apps, settings, and documents", Rgba8::new(168, 178, 194, 255), search.right() - 10);
                draw_text_ft(surf, menu.x + 22, menu.y + 56, FontStyle::UiBold, 12.5, "Pinned", Rgba8::new(236, 240, 248, 255), menu.right() - 12);
            }
            WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => {
                draw_drop_shadow(surf, menu, 0.0, 16, 110);
                fill_rect_alpha(surf, menu, Rgba8::new(28, 32, 40, 246));
                stroke_rect(surf, menu, Rgba8::new(72, 82, 98, 180));
                draw_text_ft(surf, menu.x + 16, menu.y + 14, FontStyle::UiBold, 13.5, "All apps", Rgba8::new(240, 244, 250, 255), menu.right() - 12);
                let tile = DwmRect::new(menu.x + 224, menu.y + 44, 140, 96);
                surf.fill_rect(tile, Rgba8::new(0, 120, 215, 255));
                if let Some(sp) = self.assets.icon_explorer.as_ref() {
                    blit_sprite_scaled(surf, sp, tile.x + 52, tile.y + 20, 36, 36);
                }
                draw_text_ft(surf, tile.x + 10, tile.y + 72, FontStyle::UiRegular, 12.0, "File Explorer", Rgba8::new(255, 255, 255, 255), tile.right() - 8);
            }
            WindowsEdition::Win7 | WindowsEdition::WinVista => {
                draw_drop_shadow(surf, menu, 7.0, 18, 120);
                fill_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(26, 48, 78, 240));
                stroke_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(164, 212, 250, 220));
                fill_rounded_rect_aa(surf, DwmRect::new(menu.x + 8, menu.y + 8, 212, menu.h - 46), 4.0, 4.0, 4.0, 4.0, Rgba8::new(252, 253, 255, 255));
                draw_text_ft(surf, menu.x + 232, menu.y + 22, FontStyle::UiBold, 13.0, "User", Rgba8::new(255, 255, 255, 255), menu.right() - 8);
                draw_text_ft(surf, menu.x + 232, menu.y + 48, FontStyle::UiRegular, 12.0, "Documents", Rgba8::new(214, 232, 252, 255), menu.right() - 8);
                draw_text_ft(surf, menu.x + 232, menu.y + 70, FontStyle::UiRegular, 12.0, "Computer", Rgba8::new(214, 232, 252, 255), menu.right() - 8);
                draw_text_ft(surf, menu.x + 232, menu.y + 92, FontStyle::UiRegular, 12.0, "Control Panel", Rgba8::new(214, 232, 252, 255), menu.right() - 8);
                let sb = DwmRect::new(menu.x + 10, menu.y + menu.h - 30, 208, 22);
                surf.fill_rect(sb, Rgba8::new(255, 255, 255, 255));
                draw_text_ft(surf, sb.x + 8, sb.y + 4, FontStyle::UiRegular, 11.5, "Search programs and files", Rgba8::new(110, 120, 134, 255), sb.right() - 6);
            }
            WindowsEdition::WinXp => {
                draw_drop_shadow(surf, menu, 7.0, 14, 110);
                fill_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(211, 229, 250, 255));
                let header_stops = [
                    (0.00, Rgba8::new(24, 102, 222, 255)),
                    (0.50, Rgba8::new(48, 134, 242, 255)),
                    (1.00, Rgba8::new(24, 96, 214, 255)),
                    (1.00, Rgba8::new(24, 96, 214, 255)),
                    (1.00, Rgba8::new(24, 96, 214, 255)),
                ];
                fill_rounded_multistop_vgrad_aa(surf, DwmRect::new(menu.x, menu.y, menu.w, 46), 7.0, 7.0, 0.0, 0.0, &header_stops);
                draw_text_shadow_ft(surf, menu.x + 18, menu.y + 15, FontStyle::UiBold, 15.0, "User", Rgba8::new(255, 255, 255, 255), Rgba8::new(12, 42, 110, 200), menu.right() - 12);
                surf.fill_rect(DwmRect::new(menu.x + 2, menu.y + 46, 198, menu.h - 76), Rgba8::new(255, 255, 255, 255));
                draw_text_ft(surf, menu.x + 210, menu.y + 62, FontStyle::UiBold, 12.0, "My Documents", Rgba8::new(16, 48, 112, 255), menu.right() - 8);
                draw_text_ft(surf, menu.x + 210, menu.y + 84, FontStyle::UiBold, 12.0, "My Computer", Rgba8::new(16, 48, 112, 255), menu.right() - 8);
                draw_text_ft(surf, menu.x + 210, menu.y + 106, FontStyle::UiRegular, 12.0, "Control Panel", Rgba8::new(16, 48, 112, 255), menu.right() - 8);
                fill_vgradient(surf, DwmRect::new(menu.x, menu.y + menu.h - 30, menu.w, 30), Rgba8::new(56, 134, 240, 255), Rgba8::new(24, 90, 206, 255));
                stroke_rounded_rect_aa(surf, menu, 7.0, 7.0, 0.0, 0.0, Rgba8::new(18, 72, 186, 255));
            }
            _ => {
                surf.fill_rect(menu, Rgba8::new(192, 192, 192, 255));
                draw_bevel_3d(surf, menu, true);
                surf.fill_rect(DwmRect::new(menu.x + 3, menu.y + 3, 22, menu.h - 6), Rgba8::new(0, 0, 128, 255));
            }
        }

        for (idx, item) in self.start_items.iter().enumerate() {
            let r = self.start_item_rect(idx);
            let hover = r.contains(self.mouse_x, self.mouse_y);
            let dark_menu = matches!(
                self.edition,
                WindowsEdition::Win11 | WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81
            );
            if hover {
                fill_rounded_rect_aa(
                    surf,
                    r,
                    4.0, 4.0, 4.0, 4.0,
                    if dark_menu { Rgba8::new(76, 194, 255, 64) } else { Rgba8::new(49, 106, 197, 255) },
                );
            } else if self.edition == WindowsEdition::Win11 {
                fill_rounded_rect_aa(surf, r, 4.0, 4.0, 4.0, 4.0, Rgba8::new(255, 255, 255, 16));
            }
            if let Some(sp) = self.sprite_for_app(item.app) {
                blit_sprite_scaled(surf, sp, r.x + 8, r.y + (r.h - 24) / 2, 24, 24);
            }
            let text_col = if dark_menu || hover { Rgba8::new(248, 250, 255, 255) } else { Rgba8::new(20, 24, 32, 255) };
            let sub_col = if dark_menu || hover { Rgba8::new(186, 200, 220, 255) } else { Rgba8::new(92, 102, 118, 255) };
            draw_text_ft(surf, r.x + 40, r.y + 7, FontStyle::UiBold, 12.5, item.label, text_col, r.right() - 6);
            if r.h >= 40 {
                draw_text_ft(surf, r.x + 40, r.y + 23, FontStyle::UiRegular, 11.0, item.subtitle, sub_col, r.right() - 6);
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
            if self.is_start_menu_open() {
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

        if left_now && !left_prev {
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
        self.draw_cursor(&mut frame);

        let pixel_count = (self.width as usize) * (self.height as usize);
        out.clear();
        out.reserve(pixel_count);
        for chunk in frame.pixels.chunks_exact(4) {
            out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], 0xFF]));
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
    draw_caption_glyph(surf, r, kind, fg);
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

fn draw_action_center_icon(surf: &mut Surface, x: i32, y: i32, col: Rgba8) {
    stroke_rect(surf, DwmRect::new(x, y, 16, 12), col);
    surf.fill_rect(DwmRect::new(x + 3, y + 4, 10, 1), col);
    surf.fill_rect(DwmRect::new(x + 3, y + 7, 7, 1), col);
    surf.blend_pixel(x + 11, y + 12, col);
    surf.blend_pixel(x + 12, y + 13, col);
    surf.blend_pixel(x + 13, y + 12, col);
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
}
