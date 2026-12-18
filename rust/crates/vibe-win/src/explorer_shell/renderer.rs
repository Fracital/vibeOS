//! 1:1 authentic Windows `explorer.exe` RGBA32 framebuffer renderer for all
//! major Windows shell editions (Windows 95 through Windows 11 Mica).
//!
//! Pure safe Rust with zero external dependencies. Renders desktop backdrop,
//! selectable desktop icons with rubber-band selection, era-accurate taskbars
//! (28px Classic, 30px XP Luna, 40px Win7 Aero + 3-state glowing 38x38 Start
//! Orb + 15px Aero Peek pill, 40px Win8.1/Win10 Fluent Acrylic, 48px Win11
//! centered Mica), Start Menus, and DWM/Classic window frames with guest client
//! surface compositing.

/// Supported Windows `explorer.exe` shell editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerShellEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXpLuna,
    Win7Aero,
    Win81,
    Win10Fluent,
    Win11Mica,
}

impl ExplorerShellEdition {
    /// All 10 supported Windows shell editions in chronological order.
    pub const ALL: [Self; 10] = [
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXpLuna,
        Self::Win7Aero,
        Self::Win81,
        Self::Win10Fluent,
        Self::Win11Mica,
    ];

    /// Authentic edition display name.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXpLuna => "Windows XP",
            Self::Win7Aero => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10Fluent => "Windows 10",
            Self::Win11Mica => "Windows 11",
        }
    }

    /// Authentic 96-DPI taskbar height in pixels.
    pub const fn taskbar_height(self) -> i32 {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => 28,
            Self::WinXpLuna => 30,
            Self::Win7Aero | Self::Win81 | Self::Win10Fluent => 40,
            Self::Win11Mica => 48,
        }
    }

    /// Whether this edition uses the Classic 95-2000 3D beveled taskbar and frames.
    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000
        )
    }

    /// Whether this edition shows a Quick Launch band by default.
    pub const fn has_quick_launch(self) -> bool {
        matches!(
            self,
            Self::Win98 | Self::WinMe | Self::Win2000 | Self::WinXpLuna
        )
    }

    /// Width of the Show Desktop / Aero Peek pill on the far right of the taskbar.
    pub const fn show_desktop_width(self) -> i32 {
        match self {
            Self::Win7Aero => 15,
            Self::Win81 => 8,
            Self::Win10Fluent => 5,
            Self::Win11Mica => 6,
            _ => 0,
        }
    }

    /// Desktop icon grid cell size `(w, h)`.
    pub const fn desktop_icon_cell(self) -> (i32, i32) {
        match self {
            Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::WinNt4
            | Self::Win2000
            | Self::WinXpLuna => (75, 75),
            Self::Win7Aero | Self::Win81 | Self::Win10Fluent | Self::Win11Mica => (78, 86),
        }
    }

    /// Window titlebar height in pixels.
    pub const fn window_titlebar_height(self) -> i32 {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => 22,
            Self::WinXpLuna => 28,
            Self::Win7Aero => 30,
            Self::Win81 | Self::Win10Fluent | Self::Win11Mica => 32,
        }
    }

    /// Window frame border thickness in pixels (when not maximized).
    pub const fn window_border_width(self) -> i32 {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => 4,
            Self::WinXpLuna => 4,
            Self::Win7Aero => 8,
            Self::Win81 | Self::Win10Fluent | Self::Win11Mica => 1,
        }
    }
}

/// Axis-aligned integer rectangle `(x, y, w, h)` in framebuffer pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn from_ltrb(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            x: left,
            y: top,
            w: right - left,
            h: bottom - top,
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: Self) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    pub fn intersect(self, other: Self) -> Self {
        let l = self.x.max(other.x);
        let t = self.y.max(other.y);
        let r = self.right().min(other.right());
        let b = self.bottom().min(other.bottom());
        if r <= l || b <= t {
            Self::default()
        } else {
            Self::from_ltrb(l, t, r, b)
        }
    }

    pub fn union(self, other: Self) -> Self {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        Self::from_ltrb(
            self.x.min(other.x),
            self.y.min(other.y),
            self.right().max(other.right()),
            self.bottom().max(other.bottom()),
        )
    }
}

/// 8-bit RGBA pixel color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba8 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba8 {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }

    pub const fn with_alpha(self, a: u8) -> Self {
        Self { a, ..self }
    }

    pub fn lerp(self, other: Self, t_num: u32, t_den: u32) -> Self {
        if t_den == 0 {
            return self;
        }
        let t = t_num.min(t_den);
        let inv = t_den - t;
        Self {
            r: ((self.r as u32 * inv + other.r as u32 * t) / t_den) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * t) / t_den) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * t) / t_den) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * t) / t_den) as u8,
        }
    }

    pub fn blend_over(self, dst: Self) -> Self {
        if self.a == 255 {
            return self;
        }
        if self.a == 0 {
            return dst;
        }
        let a = self.a as u32;
        let inv = 255 - a;
        Self {
            r: ((self.r as u32 * a + dst.r as u32 * inv + 127) / 255) as u8,
            g: ((self.g as u32 * a + dst.g as u32 * inv + 127) / 255) as u8,
            b: ((self.b as u32 * a + dst.b as u32 * inv + 127) / 255) as u8,
            a: 255,
        }
    }
}

/// Dirty-rectangle tracker for partial or full framebuffer invalidation.
#[derive(Debug, Clone, Default)]
pub struct DirtyTracker {
    rects: Vec<Rect>,
    full: bool,
}

impl DirtyTracker {
    pub fn new() -> Self {
        Self {
            rects: Vec::new(),
            full: true,
        }
    }

    pub fn mark_full(&mut self) {
        self.full = true;
        self.rects.clear();
    }

    pub fn mark_dirty(&mut self, rect: Rect) {
        if self.full || rect.is_empty() {
            return;
        }
        self.rects.push(rect);
    }

    pub fn is_dirty(&self) -> bool {
        self.full || !self.rects.is_empty()
    }

    pub fn dirty_union(&self, bounds: Rect) -> Option<Rect> {
        if self.full {
            return Some(bounds);
        }
        if self.rects.is_empty() {
            return None;
        }
        let mut acc = Rect::default();
        for &r in &self.rects {
            acc = acc.union(r);
        }
        let clipped = acc.intersect(bounds);
        if clipped.is_empty() {
            None
        } else {
            Some(clipped)
        }
    }

    pub fn clear(&mut self) {
        self.full = false;
        self.rects.clear();
    }
}

/// Visual state of a button or Start Orb.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ControlState {
    #[default]
    Normal,
    Hover,
    Pressed,
}

/// Semantic icon glyph kind rendered procedurally at 16x16 or 32x32.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellIconKind {
    Computer,
    RecycleBin,
    Network,
    Documents,
    ControlPanel,
    Browser,
    Notepad,
    CommandPrompt,
    Folder,
    RunDialog,
    Power,
    Settings,
    AppWindow,
}

/// Selectable desktop icon entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopIcon {
    pub id: u32,
    pub label: String,
    pub icon: ShellIconKind,
    pub exe_path: String,
    pub exe_args: String,
    pub rect: Rect,
    pub selected: bool,
}

/// Start Menu item entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuItem {
    pub id: u32,
    pub label: String,
    pub icon: ShellIconKind,
    pub exe_path: String,
    pub exe_args: String,
    pub is_shutdown: bool,
    pub is_right_column: bool,
    pub rect: Rect,
}

/// Quick Launch button entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickLaunchItem {
    pub id: u32,
    pub label: String,
    pub icon: ShellIconKind,
    pub exe_path: String,
    pub exe_args: String,
    pub rect: Rect,
}

/// Taskbar button entry synchronized with open windows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarButton {
    pub hwnd: u32,
    pub title: String,
    pub icon: ShellIconKind,
    pub active: bool,
    pub minimized: bool,
    pub rect: Rect,
}

/// Caption button hit/hover states on a shell window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowCaptionStates {
    pub minimize: ControlState,
    pub maximize: ControlState,
    pub close: ControlState,
}

/// Open window managed and composited by `ExplorerShellRuntime`.
#[derive(Debug, Clone)]
pub struct ShellWindow {
    pub hwnd: u32,
    pub title: String,
    pub exe_path: String,
    pub icon: ShellIconKind,
    pub rect: Rect,
    pub restore_rect: Rect,
    pub minimized: bool,
    pub maximized: bool,
    pub active: bool,
    pub z_order: u32,
    pub caption_states: WindowCaptionStates,
    pub scroll_y: i32,
    /// Optional guest client area RGBA32 pixels `(width, height, rgba_bytes)`.
    pub client_rgba: Option<(u32, u32, Vec<u8>)>,
}

impl ShellWindow {
    pub fn new(hwnd: u32, title: impl Into<String>, exe_path: impl Into<String>, rect: Rect) -> Self {
        Self {
            hwnd,
            title: title.into(),
            exe_path: exe_path.into(),
            icon: ShellIconKind::AppWindow,
            rect,
            restore_rect: rect,
            minimized: false,
            maximized: false,
            active: false,
            z_order: 0,
            caption_states: WindowCaptionStates::default(),
            scroll_y: 0,
            client_rgba: None,
        }
    }

    /// Returns true if this window represents the Windows taskbar (`Shell_TrayWnd`).
    pub fn is_taskbar_window(&self) -> bool {
        let title = self.title.trim().to_ascii_lowercase();
        let exe = self.exe_path.trim().to_ascii_lowercase();
        title == "shell_traywnd"
            || title == "shell_secondarytraywnd"
            || exe == "shell_traywnd"
    }

    /// Returns true if this window represents the desktop shell host (`Progman`, `WorkerW`,
    /// or `Program Manager`).
    pub fn is_desktop_host_window(&self) -> bool {
        let title = self.title.trim().to_ascii_lowercase();
        let exe = self.exe_path.trim().to_ascii_lowercase();
        title == "progman"
            || title == "workerw"
            || title == "program manager"
            || exe == "progman"
            || exe.ends_with("progman.exe")
    }

    /// Returns true if this window represents a Windows Explorer / File Explorer window.
    pub fn is_explorer_window(&self) -> bool {
        let title = self.title.trim().to_ascii_lowercase();
        let exe = self.exe_path.trim().to_ascii_lowercase();
        exe.ends_with("explorer.exe")
            || title == "explorewclass"
            || title == "cabinetwclass"
    }

    /// Returns true if `self.rect` filled `target` within an 8px border tolerance.
    pub fn matches_rect_approx(&self, target: Rect) -> bool {
        if target.w <= 0 || target.h <= 0 {
            return false;
        }
        self.rect.x <= target.x + 4
            && self.rect.y <= target.y + 4
            && self.rect.right() >= target.right() - 8
            && self.rect.bottom() >= target.bottom() - 8
    }

    /// Compute caption button and client rectangles for the given edition.
    pub fn frame_layout(&self, edition: ExplorerShellEdition) -> WindowFrameLayout {
        let b = if self.maximized {
            0
        } else {
            edition.window_border_width()
        };
        let tb_h = edition.window_titlebar_height();
        let r = self.rect;

        let (min_btn, max_btn, close_btn) = match edition {
            ExplorerShellEdition::Win95
            | ExplorerShellEdition::Win98
            | ExplorerShellEdition::WinMe
            | ExplorerShellEdition::WinNt4
            | ExplorerShellEdition::Win2000 => {
                let bw = 16;
                let bh = 14;
                let by = r.y + b + ((tb_h - bh) / 2).max(1);
                let cx = r.right() - b - 2 - bw;
                let mx = cx - 2 - bw;
                let nx = mx - bw;
                (
                    Rect::new(nx, by, bw, bh),
                    Rect::new(mx, by, bw, bh),
                    Rect::new(cx, by, bw, bh),
                )
            }
            ExplorerShellEdition::WinXpLuna => {
                let bw = 21;
                let bh = 21;
                let by = r.y + 4;
                let cx = r.right() - b - 3 - bw;
                let mx = cx - 2 - bw;
                let nx = mx - 2 - bw;
                (
                    Rect::new(nx, by, bw, bh),
                    Rect::new(mx, by, bw, bh),
                    Rect::new(cx, by, bw, bh),
                )
            }
            ExplorerShellEdition::Win7Aero => {
                // Joined 29/27/49 x 20 Aero glass pill.
                let bh = 20;
                let by = r.y + 1;
                let inset = if self.maximized { 0 } else { 7 };
                let cw = 49;
                let mw = 27;
                let nw = 29;
                let cx = r.right() - inset - cw;
                let mx = cx - mw;
                let nx = mx - nw;
                (
                    Rect::new(nx, by, nw, bh),
                    Rect::new(mx, by, mw, bh),
                    Rect::new(cx, by, cw, bh),
                )
            }
            ExplorerShellEdition::Win81
            | ExplorerShellEdition::Win10Fluent
            | ExplorerShellEdition::Win11Mica => {
                let bw = 46;
                let bh = tb_h;
                let by = r.y + b;
                let cx = r.right() - b - bw;
                let mx = cx - bw;
                let nx = mx - bw;
                (
                    Rect::new(nx, by, bw, bh),
                    Rect::new(mx, by, bw, bh),
                    Rect::new(cx, by, bw, bh),
                )
            }
        };

        let titlebar_rect = Rect::new(r.x + b, r.y + b, (r.w - b * 2).max(0), tb_h);
        let client_rect = Rect::new(
            r.x + b,
            r.y + b + tb_h,
            (r.w - b * 2).max(0),
            (r.h - tb_h - b * 2).max(0),
        );

        WindowFrameLayout {
            titlebar_rect,
            client_rect,
            min_btn,
            max_btn,
            close_btn,
        }
    }
}

/// Computed rectangles for an open window's chrome.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowFrameLayout {
    pub titlebar_rect: Rect,
    pub client_rect: Rect,
    pub min_btn: Rect,
    pub max_btn: Rect,
    pub close_btn: Rect,
}

/// Computed taskbar and Start Menu layout for the current resolution.
#[derive(Debug, Clone, Default)]
pub struct ShellLayout {
    pub screen: Rect,
    pub work_area: Rect,
    pub taskbar: Rect,
    pub start_button: Rect,
    pub quick_launch_band: Rect,
    pub task_band: Rect,
    pub tray_area: Rect,
    pub clock_rect: Rect,
    pub show_desktop_rect: Rect,
    pub start_menu_rect: Rect,
}

/// Active interactive drag operation tracked by the input bridge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ActiveDrag {
    None,
    MoveWindow {
        hwnd: u32,
        offset_x: i32,
        offset_y: i32,
    },
    ResizeWindow {
        hwnd: u32,
        start_x: i32,
        start_y: i32,
        orig_rect: Rect,
    },
    DesktopSelect {
        anchor_x: i32,
        anchor_y: i32,
    },
}

/// Live 1:1 Rust `explorer.exe` shell runtime with RGBA32 framebuffer,
/// dirty-rect tracking, layout engine, and interactive bridge state.
pub struct ExplorerShellRuntime {
    pub edition: ExplorerShellEdition,
    pub width: u32,
    pub height: u32,
    pub framebuffer: Vec<u8>,
    pub dirty: DirtyTracker,
    pub layout: ShellLayout,
    pub desktop_icons: Vec<DesktopIcon>,
    pub quick_launch: Vec<QuickLaunchItem>,
    pub start_menu_items: Vec<StartMenuItem>,
    pub taskbar_buttons: Vec<TaskbarButton>,
    pub windows: Vec<ShellWindow>,
    pub start_menu_open: bool,
    pub start_button_state: ControlState,
    pub hovered_start_item: Option<u32>,
    pub hovered_taskbar_hwnd: Option<u32>,
    pub hovered_show_desktop: bool,
    pub drag_select: Option<Rect>,
    pub clock_hour: u8,
    pub clock_minute: u8,
    pub clock_text: String,
    pub date_text: String,
    pub elapsed_ms: u64,
    pub(crate) clock_accum_ms: u64,
    pub(crate) next_z_order: u32,
    pub(crate) active_drag: ActiveDrag,
    pub(crate) last_click_ms: u64,
    pub(crate) last_click_icon_id: Option<u32>,
    pub(crate) show_desktop_saved: Vec<u32>,
    pub(crate) command_queue: Vec<super::input_vm_bridge::GuestLaunchCommand>,
    wallpaper_rgba: Option<(u32, u32, Vec<u8>)>,
}

impl ExplorerShellRuntime {
    /// Create a new live shell runtime for `edition` at `(width, height)`.
    pub fn new(edition: ExplorerShellEdition, width: u32, height: u32) -> Self {
        let w = width.max(320);
        let h = height.max(240);
        let mut shell = Self {
            edition,
            width: w,
            height: h,
            framebuffer: vec![0u8; (w as usize) * (h as usize) * 4],
            dirty: DirtyTracker::new(),
            layout: ShellLayout::default(),
            desktop_icons: default_desktop_icons(edition),
            quick_launch: default_quick_launch(edition),
            start_menu_items: default_start_menu_items(edition),
            taskbar_buttons: Vec::new(),
            windows: Vec::new(),
            start_menu_open: false,
            start_button_state: ControlState::Normal,
            hovered_start_item: None,
            hovered_taskbar_hwnd: None,
            hovered_show_desktop: false,
            drag_select: None,
            clock_hour: 12,
            clock_minute: 0,
            clock_text: "12:00 PM".to_string(),
            date_text: "12/12/2026".to_string(),
            elapsed_ms: 0,
            clock_accum_ms: 0,
            next_z_order: 1,
            active_drag: ActiveDrag::None,
            last_click_ms: 0,
            last_click_icon_id: None,
            show_desktop_saved: Vec::new(),
            command_queue: Vec::new(),
            wallpaper_rgba: None,
        };
        shell.relayout();
        shell.render();
        shell
    }

    /// Switch Windows shell edition in place, re-populating authentic defaults
    /// and re-rendering immediately.
    pub fn set_edition(&mut self, edition: ExplorerShellEdition) {
        if self.edition == edition {
            return;
        }
        self.edition = edition;
        self.desktop_icons = default_desktop_icons(edition);
        self.quick_launch = default_quick_launch(edition);
        self.start_menu_items = default_start_menu_items(edition);
        self.start_menu_open = false;
        self.start_button_state = ControlState::Normal;
        self.hovered_start_item = None;
        self.relayout();
        self.dirty.mark_full();
        self.render();
    }

    /// Provide a custom RGBA32 wallpaper image that is blitted across the desktop.
    pub fn set_wallpaper(&mut self, width: u32, height: u32, rgba: Vec<u8>) {
        if width > 0 && height > 0 && rgba.len() == (width as usize) * (height as usize) * 4 {
            self.wallpaper_rgba = Some((width, height, rgba));
            self.dirty.mark_full();
        }
    }

    /// Clear custom wallpaper and revert to the authentic era default backdrop.
    pub fn clear_wallpaper(&mut self) {
        self.wallpaper_rgba = None;
        self.dirty.mark_full();
    }

    /// Instant resolution resize that re-layouts desktop icons, taskbar,
    /// Quick Launch, tray, clock, Start Menu, snaps shell/taskbar/explorer/program
    /// windows and their backing client surfaces to exact screen size, and
    /// immediately renders a complete new RGBA32 frame into `self.framebuffer`.
    pub fn resize(&mut self, width: u32, height: u32) {
        let w = width.max(320);
        let h = height.max(240);
        if self.width == w && self.height == h {
            return;
        }
        let prev_screen = self.layout.screen;
        let prev_work_area = self.layout.work_area;
        self.width = w;
        self.height = h;
        self.framebuffer.resize((w as usize) * (h as usize) * 4, 0);
        self.relayout();
        self.realign_windows_for_screen(prev_screen, prev_work_area);
        self.sync_taskbar_buttons();
        // Immediately paint a complete fresh frame so `self.framebuffer` is valid right after resize.
        self.render_region_now(self.layout.screen);
        // Keep full dirty mark so callers that follow `resize()` with `render()` still receive `Some(screen)`.
        self.dirty.mark_full();
    }

    /// Resize if needed and immediately return a freshly rendered full-screen frame rect.
    pub fn render_at(&mut self, width: u32, height: u32) -> Rect {
        let w = width.max(320);
        let h = height.max(240);
        if self.width != w || self.height != h {
            self.resize(w, h);
        } else {
            self.ensure_screen_synced();
            if self.dirty.is_dirty() {
                let _ = self.render();
            }
        }
        self.dirty.clear();
        self.layout.screen
    }

    /// Add or register an open window and synchronize the taskbar.
    pub fn add_window(&mut self, mut win: ShellWindow) {
        for w in &mut self.windows {
            w.active = false;
        }
        win.active = true;
        win.z_order = self.next_z_order;
        self.next_z_order = self.next_z_order.saturating_add(1);
        self.windows.push(win);
        self.clamp_windows_to_work_area();
        self.sync_taskbar_buttons();
        self.dirty.mark_full();
    }

    /// Update a window's guest client RGBA32 surface and mark its client area dirty.
    pub fn set_window_client_surface(
        &mut self,
        hwnd: u32,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
    ) -> bool {
        if width == 0 || height == 0 || rgba.len() != (width as usize) * (height as usize) * 4 {
            return false;
        }
        if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
            let rect = win.rect;
            win.client_rgba = Some((width, height, rgba));
            self.dirty.mark_dirty(rect);
            true
        } else {
            false
        }
    }

    /// Focus and raise a window by HWND.
    pub fn focus_window(&mut self, hwnd: u32) -> bool {
        let mut found = false;
        let next_z = self.next_z_order;
        for w in &mut self.windows {
            if w.hwnd == hwnd {
                w.active = true;
                w.minimized = false;
                w.z_order = next_z;
                found = true;
            } else {
                w.active = false;
            }
        }
        if found {
            self.next_z_order = self.next_z_order.saturating_add(1);
            self.sync_taskbar_buttons();
            self.dirty.mark_full();
        }
        found
    }

    /// Remove a window by HWND and synchronize taskbar buttons.
    pub fn close_window(&mut self, hwnd: u32) -> bool {
        let before = self.windows.len();
        self.windows.retain(|w| w.hwnd != hwnd);
        if self.windows.len() != before {
            if let Some(top) = self
                .windows
                .iter_mut()
                .filter(|w| !w.minimized)
                .max_by_key(|w| w.z_order)
            {
                top.active = true;
            }
            self.sync_taskbar_buttons();
            self.dirty.mark_full();
            true
        } else {
            false
        }
    }

    /// Recompute all shell geometry for `(self.width, self.height)` and `self.edition`.
    pub fn relayout(&mut self) {
        let w = self.width as i32;
        let h = self.height as i32;
        let tb_h = self.edition.taskbar_height();
        let tb_y = (h - tb_h).max(0);

        let screen = Rect::new(0, 0, w, h);
        let work_area = Rect::new(0, 0, w, tb_y);
        let taskbar = Rect::new(0, tb_y, w, tb_h);

        // Right-side Show Desktop / Aero Peek pill + tray + clock.
        let peek_w = self.edition.show_desktop_width();
        let show_desktop_rect = Rect::new(w - peek_w, tb_y, peek_w, tb_h);

        let clock_w = match self.edition {
            ExplorerShellEdition::Win11Mica => 82,
            ExplorerShellEdition::Win10Fluent | ExplorerShellEdition::Win7Aero => 72,
            ExplorerShellEdition::Win81 => 68,
            _ => 56,
        };
        let tray_icons_w = match self.edition {
            ExplorerShellEdition::Win11Mica => 68,
            ExplorerShellEdition::Win7Aero
            | ExplorerShellEdition::Win81
            | ExplorerShellEdition::Win10Fluent => 54,
            _ => 42,
        };
        let tray_total_w = clock_w + tray_icons_w + 8;
        let tray_x = (w - peek_w - tray_total_w).max(0);
        let tray_area = Rect::new(tray_x, tb_y + 2, tray_total_w, (tb_h - 4).max(1));
        let clock_rect = Rect::new(
            w - peek_w - clock_w - 4,
            tb_y + 2,
            clock_w,
            (tb_h - 4).max(1),
        );

        // Start button + Quick Launch + Taskbar button band.
        let (start_button, quick_launch_band, task_band) = match self.edition {
            ExplorerShellEdition::Win95
            | ExplorerShellEdition::Win98
            | ExplorerShellEdition::WinMe
            | ExplorerShellEdition::WinNt4
            | ExplorerShellEdition::Win2000 => {
                let start = Rect::new(2, tb_y + 3, 54, 22);
                let ql_w = if self.edition.has_quick_launch() {
                    8 + (self.quick_launch.len() as i32) * 24
                } else {
                    0
                };
                let ql = Rect::new(start.right() + 4, tb_y + 3, ql_w, 22);
                let tb_left = if ql_w > 0 {
                    ql.right() + 6
                } else {
                    start.right() + 6
                };
                let tasks = Rect::new(tb_left, tb_y + 3, (tray_x - tb_left - 4).max(0), 22);
                (start, ql, tasks)
            }
            ExplorerShellEdition::WinXpLuna => {
                let start = Rect::new(0, tb_y, 98, tb_h);
                let ql_w = 8 + (self.quick_launch.len() as i32) * 24;
                let ql = Rect::new(start.right() + 4, tb_y + 3, ql_w, 24);
                let tb_left = ql.right() + 6;
                let tasks = Rect::new(tb_left, tb_y + 3, (tray_x - tb_left - 4).max(0), 24);
                (start, ql, tasks)
            }
            ExplorerShellEdition::Win7Aero => {
                // 38x38 glowing Start Orb overflowing 2px above the 40px taskbar.
                let start = Rect::new(4, tb_y - 2, 38, 38);
                let ql = Rect::default();
                let tb_left = start.right() + 10;
                let tasks = Rect::new(tb_left, tb_y + 1, (tray_x - tb_left - 6).max(0), 38);
                (start, ql, tasks)
            }
            ExplorerShellEdition::Win81 | ExplorerShellEdition::Win10Fluent => {
                let start = Rect::new(0, tb_y, 48, tb_h);
                let ql = Rect::default();
                let tb_left = start.right() + 4;
                let tasks = Rect::new(tb_left, tb_y, (tray_x - tb_left - 4).max(0), tb_h);
                (start, ql, tasks)
            }
            ExplorerShellEdition::Win11Mica => {
                // Centered Start + running task tiles group.
                let tile_w = 40;
                let gap = 4;
                let count = 1 + (self.windows.len() as i32);
                let group_w = count * tile_w + (count - 1).max(0) * gap;
                let group_x = ((w - group_w) / 2).max(8).min((tray_x - group_w - 8).max(8));
                let start = Rect::new(group_x, tb_y + 4, tile_w, 40);
                let ql = Rect::default();
                let tasks = Rect::new(
                    start.right() + gap,
                    tb_y + 4,
                    (tray_x - (start.right() + gap) - 8).max(0),
                    40,
                );
                (start, ql, tasks)
            }
        };

        // Layout Quick Launch item buttons.
        if !quick_launch_band.is_empty() {
            let mut qx = quick_launch_band.x + 6;
            for item in &mut self.quick_launch {
                item.rect = Rect::new(qx, quick_launch_band.y + 1, 22, quick_launch_band.h - 2);
                qx += 24;
            }
        }

        // Layout Start Menu popup.
        let start_menu_rect = compute_start_menu_rect(self.edition, screen, work_area);

        self.layout = ShellLayout {
            screen,
            work_area,
            taskbar,
            start_button,
            quick_launch_band,
            task_band,
            tray_area,
            clock_rect,
            show_desktop_rect,
            start_menu_rect,
        };

        // Layout desktop icons in column-major order within work_area.
        let (cell_w, cell_h) = self.edition.desktop_icon_cell();
        let margin_x = 10;
        let margin_y = 10;
        let rows = ((work_area.h - margin_y * 2) / cell_h).max(1);
        for (idx, icon) in self.desktop_icons.iter_mut().enumerate() {
            let col = (idx as i32) / rows;
            let row = (idx as i32) % rows;
            icon.rect = Rect::new(
                margin_x + col * cell_w,
                margin_y + row * cell_h,
                cell_w - 4,
                cell_h - 4,
            );
        }

        // Layout Start Menu items inside start_menu_rect.
        layout_start_menu_items(self.edition, start_menu_rect, &mut self.start_menu_items);

        // Synchronize taskbar buttons.
        self.sync_taskbar_buttons();
    }

    /// Synchronize taskbar button rectangles with `self.windows`.
    pub fn sync_taskbar_buttons(&mut self) {
        self.taskbar_buttons.clear();
        if self.windows.is_empty() {
            return;
        }
        let band = self.layout.task_band;
        let count = self.windows.len() as i32;

        let (btn_w, gap) = match self.edition {
            ExplorerShellEdition::Win7Aero => (60, 2),
            ExplorerShellEdition::Win11Mica => (40, 4),
            ExplorerShellEdition::Win81 | ExplorerShellEdition::Win10Fluent => (48, 2),
            _ => {
                let avail = (band.w - (count - 1).max(0) * 3).max(40);
                ((avail / count).clamp(48, 160), 3)
            }
        };

        // For Win11 centered layout, re-center start_button and task_band when window count changes.
        if self.edition == ExplorerShellEdition::Win11Mica {
            let tile_w = 40;
            let g = 4;
            let total_items = 1 + count;
            let group_w = total_items * tile_w + (total_items - 1).max(0) * g;
            let w = self.width as i32;
            let tray_x = self.layout.tray_area.x;
            let group_x = ((w - group_w) / 2).max(8).min((tray_x - group_w - 8).max(8));
            self.layout.start_button.x = group_x;
            self.layout.task_band.x = self.layout.start_button.right() + g;
            self.layout.task_band.w = (tray_x - self.layout.task_band.x - 8).max(0);
        }

        let mut x = self.layout.task_band.x;
        let y = self.layout.task_band.y;
        let h = self.layout.task_band.h;

        for win in &self.windows {
            if x + 16 > self.layout.task_band.right() {
                break;
            }
            let w = btn_w.min((self.layout.task_band.right() - x).max(16));
            self.taskbar_buttons.push(TaskbarButton {
                hwnd: win.hwnd,
                title: win.title.clone(),
                icon: win.icon,
                active: win.active && !win.minimized,
                minimized: win.minimized,
                rect: Rect::new(x, y, w, h),
            });
            x += w + gap;
        }
    }

    /// Realigns taskbar, desktop host (`Progman`/`WorkerW`), Explorer, and maximized/open
    /// program windows plus their backing `client_rgba` surfaces to match the current screen.
    pub fn realign_windows_for_screen(&mut self, prev_screen: Rect, prev_work_area: Rect) {
        let screen = self.layout.screen;
        let wa = self.layout.work_area;
        let taskbar = self.layout.taskbar;
        let edition = self.edition;

        for win in &mut self.windows {
            if win.is_desktop_host_window() {
                win.rect = screen;
            } else if win.is_taskbar_window() {
                win.rect = taskbar;
            } else if win.maximized
                || win.matches_rect_approx(prev_work_area)
                || win.matches_rect_approx(prev_screen)
            {
                win.maximized = true;
                win.rect = wa;
            } else {
                win.rect.w = win.rect.w.clamp(180, wa.w.max(180));
                win.rect.h = win.rect.h.clamp(120, wa.h.max(120));
                let max_x = (wa.w - win.rect.w).max(0);
                let max_y = (wa.h - win.rect.h).max(0);
                win.rect.x = win.rect.x.clamp(0, max_x);
                win.rect.y = win.rect.y.clamp(0, max_y);
            }

            let fl = win.frame_layout(edition);
            if fl.client_rect.w > 0 && fl.client_rect.h > 0 {
                let target_w = fl.client_rect.w as u32;
                let target_h = fl.client_rect.h as u32;
                if let Some((cw, ch, ref rgba)) = win.client_rgba {
                    if cw != target_w || ch != target_h {
                        let resized = rescale_rgba_buf(rgba, cw, ch, target_w, target_h);
                        win.client_rgba = Some((target_w, target_h, resized));
                    }
                }
            }
        }
    }

    /// Detects any drift between `(self.width, self.height)` and the cached framebuffer,
    /// taskbar/explorer layout, desktop icons, or open program windows/surfaces, and snaps
    /// everything to exact screen size immediately before drawing.
    pub fn ensure_screen_synced(&mut self) -> bool {
        let w = self.width.max(320);
        let h = self.height.max(240);
        if self.width != w || self.height != h {
            self.width = w;
            self.height = h;
        }
        let expected_len = (w as usize) * (h as usize) * 4;
        let expected_screen = Rect::new(0, 0, w as i32, h as i32);
        let tb_h = self.edition.taskbar_height();
        let expected_tb = Rect::new(0, (h as i32 - tb_h).max(0), w as i32, tb_h);
        let expected_wa = Rect::new(0, 0, w as i32, (h as i32 - tb_h).max(0));

        let fb_mismatch = self.framebuffer.len() != expected_len;
        let layout_mismatch = self.layout.screen != expected_screen
            || self.layout.taskbar != expected_tb
            || self.layout.work_area != expected_wa;
        let icon_mismatch = self.desktop_icons.iter().any(|ic| {
            ic.rect.x < 0
                || ic.rect.y < 0
                || ic.rect.right() > expected_wa.w
                || ic.rect.bottom() > expected_wa.h
        });
        let edition = self.edition;
        let win_mismatch = self.windows.iter().any(|win| {
            if win.is_desktop_host_window() && win.rect != expected_screen {
                return true;
            }
            if win.is_taskbar_window() && win.rect != expected_tb {
                return true;
            }
            if win.maximized && win.rect != expected_wa {
                return true;
            }
            if let Some((cw, ch, _)) = win.client_rgba {
                let fl = win.frame_layout(edition);
                if fl.client_rect.w > 0
                    && fl.client_rect.h > 0
                    && (cw != fl.client_rect.w as u32 || ch != fl.client_rect.h as u32)
                {
                    return true;
                }
            }
            false
        });

        if !fb_mismatch && !layout_mismatch && !icon_mismatch && !win_mismatch {
            return false;
        }

        let prev_screen = self.layout.screen;
        let prev_work_area = self.layout.work_area;
        if fb_mismatch {
            self.framebuffer.resize(expected_len, 0);
        }
        if layout_mismatch || icon_mismatch {
            self.relayout();
        }
        self.realign_windows_for_screen(prev_screen, prev_work_area);
        self.sync_taskbar_buttons();
        self.dirty.mark_full();
        true
    }

    /// Clamp all open windows so they remain accessible inside the current work area.
    pub fn clamp_windows_to_work_area(&mut self) {
        let wa = self.layout.work_area;
        let screen = self.layout.screen;
        let taskbar = self.layout.taskbar;
        for win in &mut self.windows {
            if win.is_desktop_host_window() {
                win.rect = screen;
            } else if win.is_taskbar_window() {
                win.rect = taskbar;
            } else if win.maximized {
                win.rect = wa;
            } else {
                win.rect.w = win.rect.w.clamp(180, wa.w.max(180));
                win.rect.h = win.rect.h.clamp(120, wa.h.max(120));
                let max_x = (wa.w - win.rect.w).max(0);
                let max_y = (wa.h - win.rect.h).max(0);
                win.rect.x = win.rect.x.clamp(0, max_x);
                win.rect.y = win.rect.y.clamp(0, max_y);
            }
        }
    }

    fn render_region_now(&mut self, dirty_rect: Rect) {
        self.render_desktop_backdrop(dirty_rect);
        self.render_desktop_icons(dirty_rect);
        if let Some(sel) = self.drag_select {
            self.render_drag_select(sel, dirty_rect);
        }
        self.render_windows(dirty_rect);
        self.render_taskbar(dirty_rect);
        if self.start_menu_open {
            self.render_start_menu(dirty_rect);
        }
    }

    /// Render the dirty region (or full frame) into `self.framebuffer` (RGBA32).
    /// Automatically detects any screen/taskbar/explorer/program size mismatch before
    /// dispatching draw calls so every frame renders at exact screen dimensions.
    /// Returns the rendered dirty rect if any pixels were updated.
    pub fn render(&mut self) -> Option<Rect> {
        self.ensure_screen_synced();
        let dirty_rect = self.dirty.dirty_union(self.layout.screen)?;
        self.render_region_now(dirty_rect);
        self.dirty.clear();
        Some(dirty_rect)
    }

    /// Read a pixel from the live RGBA32 framebuffer.
    pub fn get_pixel(&self, x: i32, y: i32) -> Rgba8 {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return Rgba8::default();
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Rgba8::new(
            self.framebuffer[idx],
            self.framebuffer[idx + 1],
            self.framebuffer[idx + 2],
            self.framebuffer[idx + 3],
        )
    }

    fn put_pixel(&mut self, x: i32, y: i32, color: Rgba8, clip: Rect) {
        if !clip.contains(x, y)
            || x < 0
            || y < 0
            || x >= self.width as i32
            || y >= self.height as i32
        {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if color.a == 255 {
            self.framebuffer[idx] = color.r;
            self.framebuffer[idx + 1] = color.g;
            self.framebuffer[idx + 2] = color.b;
            self.framebuffer[idx + 3] = 255;
        } else if color.a > 0 {
            let dst = Rgba8::new(
                self.framebuffer[idx],
                self.framebuffer[idx + 1],
                self.framebuffer[idx + 2],
                255,
            );
            let out = color.blend_over(dst);
            self.framebuffer[idx] = out.r;
            self.framebuffer[idx + 1] = out.g;
            self.framebuffer[idx + 2] = out.b;
            self.framebuffer[idx + 3] = 255;
        }
    }

    fn fill_rect(&mut self, rect: Rect, color: Rgba8, clip: Rect) {
        let r = rect.intersect(clip).intersect(self.layout.screen);
        if r.is_empty() || color.a == 0 {
            return;
        }
        let stride = self.width as usize;
        if color.a == 255 {
            for y in r.y..r.bottom() {
                let row = (y as usize) * stride;
                for x in r.x..r.right() {
                    let idx = (row + (x as usize)) * 4;
                    self.framebuffer[idx] = color.r;
                    self.framebuffer[idx + 1] = color.g;
                    self.framebuffer[idx + 2] = color.b;
                    self.framebuffer[idx + 3] = 255;
                }
            }
        } else {
            for y in r.y..r.bottom() {
                let row = (y as usize) * stride;
                for x in r.x..r.right() {
                    let idx = (row + (x as usize)) * 4;
                    let dst = Rgba8::new(
                        self.framebuffer[idx],
                        self.framebuffer[idx + 1],
                        self.framebuffer[idx + 2],
                        255,
                    );
                    let out = color.blend_over(dst);
                    self.framebuffer[idx] = out.r;
                    self.framebuffer[idx + 1] = out.g;
                    self.framebuffer[idx + 2] = out.b;
                    self.framebuffer[idx + 3] = 255;
                }
            }
        }
    }

    fn fill_vgradient(&mut self, rect: Rect, top: Rgba8, bottom: Rgba8, clip: Rect) {
        let r = rect.intersect(clip).intersect(self.layout.screen);
        if r.is_empty() {
            return;
        }
        let total_h = rect.h.max(1) as u32;
        for y in r.y..r.bottom() {
            let t = (y - rect.y).max(0) as u32;
            let c = top.lerp(bottom, t, total_h);
            self.fill_rect(Rect::new(r.x, y, r.w, 1), c, clip);
        }
    }

    fn fill_hgradient(&mut self, rect: Rect, left: Rgba8, right: Rgba8, clip: Rect) {
        let r = rect.intersect(clip).intersect(self.layout.screen);
        if r.is_empty() {
            return;
        }
        let total_w = rect.w.max(1) as u32;
        for x in r.x..r.right() {
            let t = (x - rect.x).max(0) as u32;
            let c = left.lerp(right, t, total_w);
            self.fill_rect(Rect::new(x, r.y, 1, r.h), c, clip);
        }
    }

    fn stroke_rect(&mut self, rect: Rect, color: Rgba8, clip: Rect) {
        if rect.is_empty() {
            return;
        }
        self.fill_rect(Rect::new(rect.x, rect.y, rect.w, 1), color, clip);
        self.fill_rect(Rect::new(rect.x, rect.bottom() - 1, rect.w, 1), color, clip);
        self.fill_rect(Rect::new(rect.x, rect.y, 1, rect.h), color, clip);
        self.fill_rect(Rect::new(rect.right() - 1, rect.y, 1, rect.h), color, clip);
    }

    fn draw_bevel_rect(&mut self, rect: Rect, sunken: bool, clip: Rect) {
        let (tl_outer, tl_inner, br_inner, br_outer) = if sunken {
            (
                Rgba8::from_hex(0x808080),
                Rgba8::from_hex(0x404040),
                Rgba8::from_hex(0xdfdfdf),
                Rgba8::from_hex(0xffffff),
            )
        } else {
            (
                Rgba8::from_hex(0xffffff),
                Rgba8::from_hex(0xdfdfdf),
                Rgba8::from_hex(0x808080),
                Rgba8::from_hex(0x404040),
            )
        };
        // Outer top/left
        self.fill_rect(Rect::new(rect.x, rect.y, rect.w, 1), tl_outer, clip);
        self.fill_rect(Rect::new(rect.x, rect.y, 1, rect.h), tl_outer, clip);
        // Outer bottom/right
        self.fill_rect(
            Rect::new(rect.x, rect.bottom() - 1, rect.w, 1),
            br_outer,
            clip,
        );
        self.fill_rect(
            Rect::new(rect.right() - 1, rect.y, 1, rect.h),
            br_outer,
            clip,
        );
        if rect.w >= 4 && rect.h >= 4 {
            let inner = Rect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
            self.fill_rect(Rect::new(inner.x, inner.y, inner.w, 1), tl_inner, clip);
            self.fill_rect(Rect::new(inner.x, inner.y, 1, inner.h), tl_inner, clip);
            self.fill_rect(
                Rect::new(inner.x, inner.bottom() - 1, inner.w, 1),
                br_inner,
                clip,
            );
            self.fill_rect(
                Rect::new(inner.right() - 1, inner.y, 1, inner.h),
                br_inner,
                clip,
            );
        }
    }

    fn render_desktop_backdrop(&mut self, clip: Rect) {
        let r = clip.intersect(self.layout.screen);
        if r.is_empty() {
            return;
        }
        if let Some((wp_w, wp_h, ref wp_rgba)) = self.wallpaper_rgba {
            let sw = self.width as usize;
            let sh = self.height as usize;
            let ww = wp_w as usize;
            let wh = wp_h as usize;
            for y in r.y..r.bottom() {
                let sy = ((y as usize) * wh) / sh.max(1);
                let dst_row = (y as usize) * sw;
                let src_row = sy.min(wh - 1) * ww;
                for x in r.x..r.right() {
                    let sx = ((x as usize) * ww) / sw.max(1);
                    let sidx = (src_row + sx.min(ww - 1)) * 4;
                    let didx = (dst_row + (x as usize)) * 4;
                    self.framebuffer[didx] = wp_rgba[sidx];
                    self.framebuffer[didx + 1] = wp_rgba[sidx + 1];
                    self.framebuffer[didx + 2] = wp_rgba[sidx + 2];
                    self.framebuffer[didx + 3] = 255;
                }
            }
            return;
        }

        let w = self.width as i32;
        let h = self.height as i32;
        match self.edition {
            ExplorerShellEdition::Win95
            | ExplorerShellEdition::Win98
            | ExplorerShellEdition::WinMe => {
                self.fill_rect(r, Rgba8::from_hex(0x008080), clip);
            }
            ExplorerShellEdition::WinNt4 | ExplorerShellEdition::Win2000 => {
                self.fill_rect(r, Rgba8::from_hex(0x3a6ea5), clip);
            }
            ExplorerShellEdition::WinXpLuna => {
                // Authentic Bliss-inspired sky gradient over rolling green meadow.
                let horizon_base = (h * 58) / 100;
                for y in r.y..r.bottom() {
                    for x in r.x..r.right() {
                        let dx = x - (w * 38) / 100;
                        let curve = (dx * dx) / (w * 9).max(1);
                        let hill_y = (horizon_base + curve - (h / 20)).min(h);
                        let c = if y < hill_y {
                            Rgba8::from_hex(0x245edc).lerp(
                                Rgba8::from_hex(0x7cb8f0),
                                y.max(0) as u32,
                                hill_y.max(1) as u32,
                            )
                        } else {
                            let dy = (y - hill_y).max(0) as u32;
                            let span = (h - hill_y).max(1) as u32;
                            Rgba8::from_hex(0x52b034).lerp(Rgba8::from_hex(0x2d6e1e), dy, span)
                        };
                        self.put_pixel(x, y, c, clip);
                    }
                }
            }
            ExplorerShellEdition::Win7Aero => {
                // Harmony-inspired radiant blue/cyan backdrop.
                let cx = w / 2;
                let cy = (h * 45) / 100;
                let max_d = ((w * w + h * h) as f32).sqrt().max(1.0);
                for y in r.y..r.bottom() {
                    for x in r.x..r.right() {
                        let dx = (x - cx) as f32;
                        let dy = (y - cy) as f32;
                        let dist = ((dx * dx + dy * dy).sqrt() / (max_d * 0.65)).min(1.0);
                        let t = (dist * 255.0) as u32;
                        let c = Rgba8::from_hex(0x4fc3f7).lerp(Rgba8::from_hex(0x09356b), t, 255);
                        self.put_pixel(x, y, c, clip);
                    }
                }
            }
            ExplorerShellEdition::Win81 => {
                self.fill_vgradient(
                    self.layout.screen,
                    Rgba8::from_hex(0x004b8d),
                    Rgba8::from_hex(0x008299),
                    clip,
                );
            }
            ExplorerShellEdition::Win10Fluent => {
                // Hero deep navy with right-offset cyan light beam.
                let cx = (w * 65) / 100;
                let cy = (h * 46) / 100;
                let max_d = ((w * w + h * h) as f32).sqrt().max(1.0);
                for y in r.y..r.bottom() {
                    for x in r.x..r.right() {
                        let dx = (x - cx) as f32;
                        let dy = (y - cy) as f32;
                        let dist = ((dx * dx + dy * dy).sqrt() / (max_d * 0.55)).min(1.0);
                        let t = (dist * 255.0) as u32;
                        let c = Rgba8::from_hex(0x1f82d8).lerp(Rgba8::from_hex(0x041529), t, 255);
                        self.put_pixel(x, y, c, clip);
                    }
                }
            }
            ExplorerShellEdition::Win11Mica => {
                // Bloom-inspired centered soft blue/violet glow.
                let cx = w / 2;
                let cy = (h * 48) / 100;
                let max_d = ((w * w + h * h) as f32).sqrt().max(1.0);
                for y in r.y..r.bottom() {
                    for x in r.x..r.right() {
                        let dx = (x - cx) as f32;
                        let dy = (y - cy) as f32;
                        let dist = ((dx * dx + dy * dy).sqrt() / (max_d * 0.48)).min(1.0);
                        let t = (dist * 255.0) as u32;
                        let c = Rgba8::from_hex(0x4ba3ff).lerp(Rgba8::from_hex(0x0a1936), t, 255);
                        self.put_pixel(x, y, c, clip);
                    }
                }
            }
        }
    }

    fn render_desktop_icons(&mut self, clip: Rect) {
        let icons = self.desktop_icons.clone();
        for icon in &icons {
            if !icon.rect.intersects(clip) {
                continue;
            }
            if icon.selected {
                let (fill, border) = match self.edition {
                    ExplorerShellEdition::Win95
                    | ExplorerShellEdition::Win98
                    | ExplorerShellEdition::WinMe
                    | ExplorerShellEdition::WinNt4
                    | ExplorerShellEdition::Win2000 => (
                        Rgba8::from_hex(0x000080).with_alpha(180),
                        Rgba8::from_hex(0xffff00),
                    ),
                    ExplorerShellEdition::WinXpLuna => (
                        Rgba8::from_hex(0x316ac5).with_alpha(190),
                        Rgba8::from_hex(0x99c0ff),
                    ),
                    _ => (
                        Rgba8::from_hex(0x3399ff).with_alpha(110),
                        Rgba8::from_hex(0x70c0ff).with_alpha(220),
                    ),
                };
                self.fill_rect(icon.rect, fill, clip);
                self.stroke_rect(icon.rect, border, clip);
            }
            let ix = icon.rect.x + (icon.rect.w - 32) / 2;
            let iy = icon.rect.y + 6;
            self.draw_icon_32(ix, iy, icon.icon, clip);

            // Centered single-line truncated label with drop shadow for legibility.
            let max_chars = ((icon.rect.w - 4) / 6).max(4) as usize;
            let label = truncate_label(&icon.label, max_chars);
            let text_w = (label.len() as i32) * 6;
            let tx = icon.rect.x + ((icon.rect.w - text_w) / 2).max(2);
            let ty = iy + 36;
            self.draw_text(tx + 1, ty + 1, &label, Rgba8::new(0, 0, 0, 180), clip);
            self.draw_text(tx, ty, &label, Rgba8::from_hex(0xffffff), clip);
        }
    }

    fn render_drag_select(&mut self, sel: Rect, clip: Rect) {
        if !sel.intersects(clip) {
            return;
        }
        let (fill, border) = if self.edition.is_classic() {
            (
                Rgba8::from_hex(0x000080).with_alpha(70),
                Rgba8::from_hex(0xffffff),
            )
        } else {
            (
                Rgba8::from_hex(0x3399ff).with_alpha(75),
                Rgba8::from_hex(0x3399ff).with_alpha(230),
            )
        };
        self.fill_rect(sel, fill, clip);
        self.stroke_rect(sel, border, clip);
    }

    fn render_windows(&mut self, clip: Rect) {
        let mut order: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| !w.minimized)
            .map(|(i, _)| i)
            .collect();
        order.sort_by_key(|&i| self.windows[i].z_order);

        for idx in order {
            let win = self.windows[idx].clone();
            if !win.rect.intersects(clip) {
                continue;
            }
            self.render_single_window(&win, clip);
        }
    }

    fn render_single_window(&mut self, win: &ShellWindow, clip: Rect) {
        let layout = win.frame_layout(self.edition);
        let r = win.rect;

        match self.edition {
            ExplorerShellEdition::Win95
            | ExplorerShellEdition::Win98
            | ExplorerShellEdition::WinMe
            | ExplorerShellEdition::WinNt4
            | ExplorerShellEdition::Win2000 => {
                self.fill_rect(r, Rgba8::from_hex(0xc0c0c0), clip);
                if !win.maximized {
                    self.draw_bevel_rect(r, false, clip);
                }
                let (tb_l, tb_r) = if win.active {
                    if matches!(
                        self.edition,
                        ExplorerShellEdition::Win95 | ExplorerShellEdition::WinNt4
                    ) {
                        (Rgba8::from_hex(0x000080), Rgba8::from_hex(0x000080))
                    } else {
                        (Rgba8::from_hex(0x0a246a), Rgba8::from_hex(0xa6caf0))
                    }
                } else {
                    (Rgba8::from_hex(0x808080), Rgba8::from_hex(0xb5b5b5))
                };
                self.fill_hgradient(layout.titlebar_rect, tb_l, tb_r, clip);
                self.draw_text(
                    layout.titlebar_rect.x + 6,
                    layout.titlebar_rect.y + 7,
                    &win.title,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                // Classic beveled caption buttons.
                for (btn, glyph) in [
                    (layout.min_btn, "_"),
                    (layout.max_btn, if win.maximized { "R" } else { "[]" }),
                    (layout.close_btn, "X"),
                ] {
                    self.fill_rect(btn, Rgba8::from_hex(0xc0c0c0), clip);
                    self.draw_bevel_rect(btn, false, clip);
                    self.draw_text(btn.x + 4, btn.y + 4, glyph, Rgba8::from_hex(0x000000), clip);
                }
            }
            ExplorerShellEdition::WinXpLuna => {
                let border_c = if win.active {
                    Rgba8::from_hex(0x0054e3)
                } else {
                    Rgba8::from_hex(0x7a96df)
                };
                self.fill_rect(r, border_c, clip);
                let (tb_top, tb_bot) = if win.active {
                    (Rgba8::from_hex(0x3a93ff), Rgba8::from_hex(0x0054e3))
                } else {
                    (Rgba8::from_hex(0x9eb6e6), Rgba8::from_hex(0x7a96df))
                };
                self.fill_vgradient(layout.titlebar_rect, tb_top, tb_bot, clip);
                self.draw_text(
                    layout.titlebar_rect.x + 8,
                    layout.titlebar_rect.y + 10,
                    &win.title,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                // Luna blue min/max, red close.
                for (btn, state, is_close, glyph) in [
                    (layout.min_btn, win.caption_states.minimize, false, "_"),
                    (layout.max_btn, win.caption_states.maximize, false, "[]"),
                    (layout.close_btn, win.caption_states.close, true, "X"),
                ] {
                    let bg = if is_close {
                        match state {
                            ControlState::Hover => Rgba8::from_hex(0xf2634c),
                            ControlState::Pressed => Rgba8::from_hex(0xb82e1c),
                            ControlState::Normal => Rgba8::from_hex(0xd94832),
                        }
                    } else {
                        match state {
                            ControlState::Hover => Rgba8::from_hex(0x52a8ff),
                            ControlState::Pressed => Rgba8::from_hex(0x184eb8),
                            ControlState::Normal => Rgba8::from_hex(0x286ce6),
                        }
                    };
                    self.fill_rect(btn, bg, clip);
                    self.stroke_rect(btn, Rgba8::from_hex(0xffffff), clip);
                    self.draw_text(btn.x + 6, btn.y + 7, glyph, Rgba8::from_hex(0xffffff), clip);
                }
            }
            ExplorerShellEdition::Win7Aero => {
                // Translucent Aero glass frame with 3-layer border and joined 29/27/49 x 20 pill.
                let glass_tint = if win.active {
                    Rgba8::new(116, 184, 252, 165)
                } else {
                    Rgba8::new(190, 210, 230, 130)
                };
                self.fill_rect(r, glass_tint, clip);
                // Outer dark border + middle white specular + inner client inset.
                self.stroke_rect(r, Rgba8::new(0, 0, 0, 140), clip);
                if r.w > 2 && r.h > 2 {
                    self.stroke_rect(
                        Rect::new(r.x + 1, r.y + 1, r.w - 2, r.h - 2),
                        Rgba8::new(255, 255, 255, 165),
                        clip,
                    );
                }
                // Soft white caption halo + black title text.
                let title_w = (win.title.len() as i32 * 6 + 12).min(layout.titlebar_rect.w - 115);
                if title_w > 0 {
                    self.fill_rect(
                        Rect::new(
                            layout.titlebar_rect.x + 4,
                            layout.titlebar_rect.y + 5,
                            title_w,
                            16,
                        ),
                        Rgba8::new(255, 255, 255, 130),
                        clip,
                    );
                }
                self.draw_text(
                    layout.titlebar_rect.x + 8,
                    layout.titlebar_rect.y + 9,
                    &win.title,
                    Rgba8::from_hex(0x000000),
                    clip,
                );
                // Joined 29/27/49 x 20 Aero glass caption button pill.
                for (btn, state, is_close, glyph) in [
                    (layout.min_btn, win.caption_states.minimize, false, "_"),
                    (layout.max_btn, win.caption_states.maximize, false, "[]"),
                    (layout.close_btn, win.caption_states.close, true, "X"),
                ] {
                    let bg = if is_close {
                        match state {
                            ControlState::Hover => Rgba8::new(240, 72, 60, 235),
                            ControlState::Pressed => Rgba8::new(180, 36, 28, 245),
                            ControlState::Normal => Rgba8::new(206, 80, 70, 200),
                        }
                    } else {
                        match state {
                            ControlState::Hover => Rgba8::new(66, 198, 255, 210),
                            ControlState::Pressed => Rgba8::new(30, 128, 210, 220),
                            ControlState::Normal => Rgba8::new(255, 255, 255, 85),
                        }
                    };
                    self.fill_rect(btn, bg, clip);
                    self.stroke_rect(btn, Rgba8::new(255, 255, 255, 160), clip);
                    let gx = btn.x + (btn.w - (glyph.len() as i32) * 6) / 2;
                    self.draw_text(gx, btn.y + 6, glyph, Rgba8::from_hex(0xffffff), clip);
                }
            }
            ExplorerShellEdition::Win81
            | ExplorerShellEdition::Win10Fluent
            | ExplorerShellEdition::Win11Mica => {
                let is_win11 = self.edition == ExplorerShellEdition::Win11Mica;
                let tb_bg = if is_win11 {
                    if win.active {
                        Rgba8::new(36, 36, 40, 235)
                    } else {
                        Rgba8::new(44, 44, 48, 225)
                    }
                } else if win.active {
                    Rgba8::from_hex(0x202020)
                } else {
                    Rgba8::from_hex(0x2d2d30)
                };
                let border_c = if win.active {
                    if is_win11 {
                        Rgba8::new(255, 255, 255, 45)
                    } else {
                        Rgba8::from_hex(0x0078d7)
                    }
                } else {
                    Rgba8::from_hex(0x444444)
                };
                self.fill_rect(r, tb_bg, clip);
                if !win.maximized {
                    self.stroke_rect(r, border_c, clip);
                }
                self.draw_text(
                    layout.titlebar_rect.x + 12,
                    layout.titlebar_rect.y + 12,
                    &win.title,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                for (btn, state, is_close, glyph) in [
                    (layout.min_btn, win.caption_states.minimize, false, "_"),
                    (layout.max_btn, win.caption_states.maximize, false, "[]"),
                    (layout.close_btn, win.caption_states.close, true, "X"),
                ] {
                    let bg = if is_close {
                        match state {
                            ControlState::Hover => Rgba8::from_hex(0xe81123),
                            ControlState::Pressed => Rgba8::from_hex(0xb30d1b),
                            ControlState::Normal => Rgba8::new(0, 0, 0, 0),
                        }
                    } else {
                        match state {
                            ControlState::Hover => Rgba8::new(255, 255, 255, 35),
                            ControlState::Pressed => Rgba8::new(255, 255, 255, 60),
                            ControlState::Normal => Rgba8::new(0, 0, 0, 0),
                        }
                    };
                    if bg.a > 0 {
                        self.fill_rect(btn, bg, clip);
                    }
                    let gx = btn.x + (btn.w - (glyph.len() as i32) * 6) / 2;
                    self.draw_text(gx, btn.y + 12, glyph, Rgba8::from_hex(0xffffff), clip);
                }
            }
        }

        // Composite client area (guest RGBA32 surface scaled cleanly to full client rect,
        // or authentic era default client fill).
        let client_clip = layout.client_rect.intersect(clip);
        if !client_clip.is_empty() {
            if let Some((cw, ch, ref rgba)) = win.client_rgba {
                let cw_u = cw.max(1) as usize;
                let ch_u = ch.max(1) as usize;
                let dw_u = layout.client_rect.w.max(1) as usize;
                let dh_u = layout.client_rect.h.max(1) as usize;
                let stride = self.width as usize;
                let exact_match = cw_u == dw_u && ch_u == dh_u;
                for y in client_clip.y..client_clip.bottom() {
                    let dy = (y - layout.client_rect.y).max(0) as usize;
                    let sy = if exact_match {
                        dy.min(ch_u - 1)
                    } else {
                        ((dy * ch_u) / dh_u).min(ch_u - 1)
                    };
                    let row = (y as usize) * stride;
                    let src_row = sy * cw_u;
                    for x in client_clip.x..client_clip.right() {
                        let dx = (x - layout.client_rect.x).max(0) as usize;
                        let sx = if exact_match {
                            dx.min(cw_u - 1)
                        } else {
                            ((dx * cw_u) / dw_u).min(cw_u - 1)
                        };
                        let didx = (row + (x as usize)) * 4;
                        let sidx = (src_row + sx) * 4;
                        self.framebuffer[didx] = rgba[sidx];
                        self.framebuffer[didx + 1] = rgba[sidx + 1];
                        self.framebuffer[didx + 2] = rgba[sidx + 2];
                        self.framebuffer[didx + 3] = 255;
                    }
                }
            } else {
                let client_bg = match self.edition {
                    ExplorerShellEdition::Win10Fluent | ExplorerShellEdition::Win11Mica => {
                        Rgba8::from_hex(0x1f1f1f)
                    }
                    _ => Rgba8::from_hex(0xffffff),
                };
                self.fill_rect(layout.client_rect, client_bg, client_clip);
            }
        }
    }

    fn render_taskbar(&mut self, clip: Rect) {
        let tb = self.layout.taskbar;
        // Win7 Start Orb overflows 2px above the taskbar.
        let tb_bounds = Rect::new(tb.x, tb.y - 4, tb.w, tb.h + 4);
        if !tb_bounds.intersects(clip) {
            return;
        }

        match self.edition {
            ExplorerShellEdition::Win95
            | ExplorerShellEdition::Win98
            | ExplorerShellEdition::WinMe
            | ExplorerShellEdition::WinNt4
            | ExplorerShellEdition::Win2000 => {
                self.fill_rect(tb, Rgba8::from_hex(0xc0c0c0), clip);
                self.fill_rect(Rect::new(tb.x, tb.y, tb.w, 1), Rgba8::from_hex(0xdfdfdf), clip);
                self.fill_rect(
                    Rect::new(tb.x, tb.y + 1, tb.w, 1),
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                // Start button.
                let sb = self.layout.start_button;
                let sunken = self.start_menu_open
                    || self.start_button_state == ControlState::Pressed;
                self.fill_rect(sb, Rgba8::from_hex(0xc0c0c0), clip);
                self.draw_bevel_rect(sb, sunken, clip);
                let off = if sunken { 1 } else { 0 };
                self.draw_win_flag_small(sb.x + 5 + off, sb.y + 5 + off, clip);
                self.draw_text(
                    sb.x + 20 + off,
                    sb.y + 7 + off,
                    "Start",
                    Rgba8::from_hex(0x000000),
                    clip,
                );

                // Quick Launch band.
                if !self.layout.quick_launch_band.is_empty() {
                    let ql = self.layout.quick_launch_band;
                    self.fill_rect(
                        Rect::new(ql.x, ql.y + 2, 2, ql.h - 4),
                        Rgba8::from_hex(0xffffff),
                        clip,
                    );
                    self.fill_rect(
                        Rect::new(ql.x + 2, ql.y + 2, 1, ql.h - 4),
                        Rgba8::from_hex(0x808080),
                        clip,
                    );
                    let items = self.quick_launch.clone();
                    for item in &items {
                        self.draw_icon_16(item.rect.x + 3, item.rect.y + 2, item.icon, clip);
                    }
                }

                // Taskbar buttons.
                let btns = self.taskbar_buttons.clone();
                for btn in &btns {
                    let bg = if btn.active {
                        Rgba8::from_hex(0xdfdfdf)
                    } else {
                        Rgba8::from_hex(0xc0c0c0)
                    };
                    self.fill_rect(btn.rect, bg, clip);
                    self.draw_bevel_rect(btn.rect, btn.active, clip);
                    let max_c = ((btn.rect.w - 10) / 6).max(2) as usize;
                    let t = truncate_label(&btn.title, max_c);
                    self.draw_text(
                        btn.rect.x + 6,
                        btn.rect.y + 7,
                        &t,
                        Rgba8::from_hex(0x000000),
                        clip,
                    );
                }

                // Sunken tray + clock.
                let tray = self.layout.tray_area;
                self.fill_rect(tray, Rgba8::from_hex(0xc0c0c0), clip);
                self.draw_bevel_rect(tray, true, clip);
                self.draw_tray_icons(tray.x + 6, tray.y + 5, false, clip);
                let clock_str = self.clock_text.clone();
                self.draw_text(
                    self.layout.clock_rect.x + 4,
                    self.layout.clock_rect.y + 8,
                    &clock_str,
                    Rgba8::from_hex(0x000000),
                    clip,
                );
            }
            ExplorerShellEdition::WinXpLuna => {
                // Luna blue vertical gradient taskbar (30px).
                self.fill_vgradient(
                    tb,
                    Rgba8::from_hex(0x3168d5),
                    Rgba8::from_hex(0x1941a5),
                    clip,
                );
                self.fill_rect(Rect::new(tb.x, tb.y, tb.w, 2), Rgba8::from_hex(0x4b8ef5), clip);

                // Curved green #388e2f Start button.
                let sb = self.layout.start_button;
                let (top_g, bot_g) = if self.start_menu_open
                    || self.start_button_state == ControlState::Pressed
                {
                    (Rgba8::from_hex(0x286e22), Rgba8::from_hex(0x388e2f))
                } else if self.start_button_state == ControlState::Hover {
                    (Rgba8::from_hex(0x52b848), Rgba8::from_hex(0x388e2f))
                } else {
                    (Rgba8::from_hex(0x48a440), Rgba8::from_hex(0x2e7d26))
                };
                self.fill_vgradient(sb, top_g, bot_g, clip);
                self.draw_win_flag_small(sb.x + 12, sb.y + 9, clip);
                self.draw_text(
                    sb.x + 30,
                    sb.y + 11,
                    "start",
                    Rgba8::from_hex(0xffffff),
                    clip,
                );

                // Quick Launch.
                let items = self.quick_launch.clone();
                for item in &items {
                    self.draw_icon_16(item.rect.x + 3, item.rect.y + 3, item.icon, clip);
                }

                // Luna task buttons.
                let btns = self.taskbar_buttons.clone();
                for btn in &btns {
                    let (t_c, b_c) = if btn.active {
                        (Rgba8::from_hex(0x1b4eb7), Rgba8::from_hex(0x143b8c))
                    } else {
                        (Rgba8::from_hex(0x468bf6), Rgba8::from_hex(0x2b69d8))
                    };
                    self.fill_vgradient(btn.rect, t_c, b_c, clip);
                    self.stroke_rect(btn.rect, Rgba8::from_hex(0x184299), clip);
                    let max_c = ((btn.rect.w - 10) / 6).max(2) as usize;
                    let t = truncate_label(&btn.title, max_c);
                    self.draw_text(
                        btn.rect.x + 6,
                        btn.rect.y + 8,
                        &t,
                        Rgba8::from_hex(0xffffff),
                        clip,
                    );
                }

                // Bright sky-blue #1290e8 notification tray.
                let tray = Rect::new(self.layout.tray_area.x, tb.y, self.width as i32 - self.layout.tray_area.x, tb.h);
                self.fill_vgradient(
                    tray,
                    Rgba8::from_hex(0x19a0f5),
                    Rgba8::from_hex(0x0c78d4),
                    clip,
                );
                self.fill_rect(Rect::new(tray.x, tray.y, 1, tray.h), Rgba8::from_hex(0x0c59b9), clip);
                self.fill_rect(Rect::new(tray.x + 1, tray.y, 1, tray.h), Rgba8::from_hex(0x45baff), clip);
                self.draw_tray_icons(tray.x + 8, tray.y + 7, true, clip);
                let clock_str = self.clock_text.clone();
                self.draw_text(
                    self.layout.clock_rect.x + 4,
                    self.layout.clock_rect.y + 9,
                    &clock_str,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
            }
            ExplorerShellEdition::Win7Aero => {
                // 40px translucent Aero glass taskbar.
                self.fill_rect(tb, Rgba8::new(18, 46, 82, 185), clip);
                self.fill_rect(Rect::new(tb.x, tb.y, tb.w, 1), Rgba8::new(0, 0, 0, 140), clip);
                self.fill_rect(
                    Rect::new(tb.x, tb.y + 1, tb.w, 1),
                    Rgba8::new(255, 255, 255, 165),
                    clip,
                );

                // 3-state glowing 38x38 Start Orb overflowing 2px above taskbar.
                self.draw_win7_start_orb(self.layout.start_button, clip);

                // 60x38 Aero glass Superbar tiles.
                let btns = self.taskbar_buttons.clone();
                for btn in &btns {
                    let hovered = self.hovered_taskbar_hwnd == Some(btn.hwnd);
                    let bg = if btn.active {
                        Rgba8::new(255, 255, 255, 115)
                    } else if hovered {
                        Rgba8::new(130, 210, 255, 110)
                    } else {
                        Rgba8::new(255, 255, 255, 45)
                    };
                    self.fill_rect(btn.rect, bg, clip);
                    self.stroke_rect(btn.rect, Rgba8::new(255, 255, 255, 130), clip);
                    self.draw_icon_16(btn.rect.x + 22, btn.rect.y + 11, btn.icon, clip);
                }

                // Tray icons + stacked time/date clock.
                self.draw_tray_icons(self.layout.tray_area.x + 6, tb.y + 12, true, clip);
                let clock_str = self.clock_text.clone();
                let date_str = self.date_text.clone();
                self.draw_text(
                    self.layout.clock_rect.x + 6,
                    tb.y + 9,
                    &clock_str,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                self.draw_text(
                    self.layout.clock_rect.x + 4,
                    tb.y + 22,
                    &date_str,
                    Rgba8::from_hex(0xe0f0ff),
                    clip,
                );

                // 15px Show Desktop Aero Peek pill.
                let peek = self.layout.show_desktop_rect;
                let peek_bg = if self.hovered_show_desktop {
                    Rgba8::new(255, 255, 255, 130)
                } else {
                    Rgba8::new(255, 255, 255, 55)
                };
                self.fill_rect(peek, peek_bg, clip);
                self.stroke_rect(peek, Rgba8::new(255, 255, 255, 165), clip);
            }
            ExplorerShellEdition::Win81 | ExplorerShellEdition::Win10Fluent => {
                // 40px dark Fluent Acrylic taskbar.
                let bar_bg = if self.edition == ExplorerShellEdition::Win10Fluent {
                    Rgba8::new(16, 16, 18, 222)
                } else {
                    Rgba8::new(20, 32, 48, 228)
                };
                self.fill_rect(tb, bar_bg, clip);

                // Start button.
                let sb = self.layout.start_button;
                if self.start_menu_open || self.start_button_state != ControlState::Normal {
                    self.fill_rect(sb, Rgba8::new(255, 255, 255, 32), clip);
                }
                let flag_c = if self.start_button_state == ControlState::Hover {
                    Rgba8::from_hex(0x4cc2ff)
                } else {
                    Rgba8::from_hex(0xffffff)
                };
                self.draw_flat_win_flag(sb.x + 16, sb.y + 12, flag_c, clip);

                // Taskbar buttons with 3px accent bottom bar.
                let btns = self.taskbar_buttons.clone();
                for btn in &btns {
                    let hovered = self.hovered_taskbar_hwnd == Some(btn.hwnd);
                    if btn.active {
                        self.fill_rect(btn.rect, Rgba8::new(255, 255, 255, 35), clip);
                    } else if hovered {
                        self.fill_rect(btn.rect, Rgba8::new(255, 255, 255, 22), clip);
                    }
                    self.draw_icon_16(btn.rect.x + 16, btn.rect.y + 11, btn.icon, clip);
                    // 3px accent active bar.
                    let bar_w = if btn.active { btn.rect.w } else { btn.rect.w - 16 };
                    let bar_x = btn.rect.x + (btn.rect.w - bar_w) / 2;
                    self.fill_rect(
                        Rect::new(bar_x, btn.rect.bottom() - 3, bar_w, 3),
                        Rgba8::from_hex(0x4cc2ff),
                        clip,
                    );
                }

                self.draw_tray_icons(self.layout.tray_area.x + 6, tb.y + 12, true, clip);
                let clock_str = self.clock_text.clone();
                let date_str = self.date_text.clone();
                self.draw_text(
                    self.layout.clock_rect.x + 6,
                    tb.y + 9,
                    &clock_str,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                self.draw_text(
                    self.layout.clock_rect.x + 4,
                    tb.y + 22,
                    &date_str,
                    Rgba8::from_hex(0xd8d8d8),
                    clip,
                );

                // Show Desktop sliver.
                let peek = self.layout.show_desktop_rect;
                self.fill_rect(
                    Rect::new(peek.x, peek.y, 1, peek.h),
                    Rgba8::new(255, 255, 255, 90),
                    clip,
                );
            }
            ExplorerShellEdition::Win11Mica => {
                // 48px centered Mica taskbar with 1px top specular hairline.
                self.fill_rect(tb, Rgba8::new(28, 30, 36, 226), clip);
                self.fill_rect(
                    Rect::new(tb.x, tb.y, tb.w, 1),
                    Rgba8::new(255, 255, 255, 38),
                    clip,
                );

                // Centered Start button with blue 4-square Win11 logo.
                let sb = self.layout.start_button;
                if self.start_menu_open || self.start_button_state != ControlState::Normal {
                    self.fill_rect(sb, Rgba8::new(255, 255, 255, 28), clip);
                }
                self.draw_flat_win_flag(sb.x + 12, sb.y + 12, Rgba8::from_hex(0x4cc2ff), clip);

                // Centered task tiles with 16px active pill / 6px inactive pill.
                let btns = self.taskbar_buttons.clone();
                for btn in &btns {
                    let hovered = self.hovered_taskbar_hwnd == Some(btn.hwnd);
                    if btn.active {
                        self.fill_rect(btn.rect, Rgba8::new(255, 255, 255, 26), clip);
                    } else if hovered {
                        self.fill_rect(btn.rect, Rgba8::new(255, 255, 255, 18), clip);
                    }
                    self.draw_icon_16(btn.rect.x + 12, btn.rect.y + 10, btn.icon, clip);
                    let pill_w = if btn.active { 16 } else { 6 };
                    let pill_c = if btn.active {
                        Rgba8::from_hex(0x4cc2ff)
                    } else {
                        Rgba8::from_hex(0x9a9aa6)
                    };
                    self.fill_rect(
                        Rect::new(
                            btn.rect.x + (btn.rect.w - pill_w) / 2,
                            btn.rect.bottom() - 4,
                            pill_w,
                            3,
                        ),
                        pill_c,
                        clip,
                    );
                }

                // Quick Settings pill + Date/Time pill on the right.
                let qs_pill = Rect::new(self.layout.tray_area.x, tb.y + 6, 62, 36);
                self.fill_rect(qs_pill, Rgba8::new(255, 255, 255, 14), clip);
                self.draw_tray_icons(qs_pill.x + 8, qs_pill.y + 10, true, clip);

                let dt_pill = Rect::new(self.layout.clock_rect.x, tb.y + 6, self.layout.clock_rect.w, 36);
                self.fill_rect(dt_pill, Rgba8::new(255, 255, 255, 14), clip);
                let clock_str = self.clock_text.clone();
                let date_str = self.date_text.clone();
                self.draw_text(
                    dt_pill.x + 8,
                    dt_pill.y + 7,
                    &clock_str,
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                self.draw_text(
                    dt_pill.x + 6,
                    dt_pill.y + 20,
                    &date_str,
                    Rgba8::from_hex(0xd4d4dc),
                    clip,
                );
            }
        }
    }

    fn draw_win7_start_orb(&mut self, rect: Rect, clip: Rect) {
        let cx = rect.x + rect.w / 2;
        let cy = rect.y + rect.h / 2;
        let radius = (rect.w.min(rect.h) / 2) as f32;
        let (inner_c, outer_c) = if self.start_menu_open
            || self.start_button_state == ControlState::Pressed
        {
            (Rgba8::from_hex(0x9ef0ff), Rgba8::from_hex(0x0a569e))
        } else if self.start_button_state == ControlState::Hover {
            (Rgba8::from_hex(0x7ae2ff), Rgba8::from_hex(0x1068b8))
        } else {
            (Rgba8::from_hex(0x3696e0), Rgba8::from_hex(0x0b3460))
        };

        for y in rect.y..rect.bottom() {
            for x in rect.x..rect.right() {
                let dx = (x - cx) as f32;
                let dy = (y - cy) as f32;
                let d = (dx * dx + dy * dy).sqrt();
                if d <= radius {
                    let t = ((d / radius) * 255.0) as u32;
                    let mut c = inner_c.lerp(outer_c, t, 255);
                    // Upper glass specular highlight.
                    if dy < 0.0 && d < radius * 0.85 {
                        c = Rgba8::new(255, 255, 255, 90).blend_over(c);
                    }
                    if d > radius - 1.5 {
                        c = Rgba8::new(255, 255, 255, 190).blend_over(c);
                    }
                    self.put_pixel(x, y, c, clip);
                }
            }
        }
        self.draw_win_flag_small(cx - 6, cy - 6, clip);
    }

    fn render_start_menu(&mut self, clip: Rect) {
        let sm = self.layout.start_menu_rect;
        if !sm.intersects(clip) {
            return;
        }
        let items = self.start_menu_items.clone();

        match self.edition {
            ExplorerShellEdition::Win95
            | ExplorerShellEdition::Win98
            | ExplorerShellEdition::WinMe
            | ExplorerShellEdition::WinNt4
            | ExplorerShellEdition::Win2000 => {
                self.fill_rect(sm, Rgba8::from_hex(0xc0c0c0), clip);
                self.draw_bevel_rect(sm, false, clip);
                // 21px left vertical branding banner.
                let banner = Rect::new(sm.x + 3, sm.y + 3, 21, sm.h - 6);
                let (b_top, b_bot) = if matches!(
                    self.edition,
                    ExplorerShellEdition::Win95 | ExplorerShellEdition::WinNt4
                ) {
                    (Rgba8::from_hex(0x808080), Rgba8::from_hex(0x808080))
                } else {
                    (Rgba8::from_hex(0x000080), Rgba8::from_hex(0x1084d0))
                };
                self.fill_vgradient(banner, b_top, b_bot, clip);

                for item in &items {
                    let hovered = self.hovered_start_item == Some(item.id);
                    if hovered {
                        self.fill_rect(item.rect, Rgba8::from_hex(0x000080), clip);
                    }
                    self.draw_icon_16(item.rect.x + 4, item.rect.y + 4, item.icon, clip);
                    let fg = if hovered {
                        Rgba8::from_hex(0xffffff)
                    } else {
                        Rgba8::from_hex(0x000000)
                    };
                    self.draw_text(item.rect.x + 26, item.rect.y + 8, &item.label, fg, clip);
                }
            }
            ExplorerShellEdition::WinXpLuna => {
                // Two-column XP Luna Start Menu: blue header, white left, pale-blue right, blue footer.
                self.fill_rect(sm, Rgba8::from_hex(0x215dc6), clip);
                let header = Rect::new(sm.x + 2, sm.y + 2, sm.w - 4, 48);
                self.fill_vgradient(
                    header,
                    Rgba8::from_hex(0x438ae8),
                    Rgba8::from_hex(0x1a5ec8),
                    clip,
                );
                self.fill_rect(
                    Rect::new(header.x + 8, header.y + 8, 32, 32),
                    Rgba8::from_hex(0xe8f2ff),
                    clip,
                );
                self.draw_text(
                    header.x + 48,
                    header.y + 19,
                    "Administrator",
                    Rgba8::from_hex(0xffffff),
                    clip,
                );

                let mid_y = header.bottom();
                let footer_h = 38;
                let mid_h = (sm.h - 4 - 48 - footer_h).max(40);
                let half_w = (sm.w - 4) / 2;
                let left_col = Rect::new(sm.x + 2, mid_y, half_w, mid_h);
                let right_col = Rect::new(left_col.right(), mid_y, sm.w - 4 - half_w, mid_h);
                self.fill_rect(left_col, Rgba8::from_hex(0xffffff), clip);
                self.fill_rect(right_col, Rgba8::from_hex(0xd3e5fa), clip);

                let footer = Rect::new(sm.x + 2, sm.bottom() - 2 - footer_h, sm.w - 4, footer_h);
                self.fill_vgradient(
                    footer,
                    Rgba8::from_hex(0x3c84e3),
                    Rgba8::from_hex(0x1b5ac4),
                    clip,
                );

                for item in &items {
                    let hovered = self.hovered_start_item == Some(item.id);
                    if hovered {
                        self.fill_rect(item.rect, Rgba8::from_hex(0x316ac5), clip);
                    }
                    self.draw_icon_16(item.rect.x + 6, item.rect.y + 6, item.icon, clip);
                    let fg = if hovered || item.is_shutdown {
                        Rgba8::from_hex(0xffffff)
                    } else if item.is_right_column {
                        Rgba8::from_hex(0x0a246a)
                    } else {
                        Rgba8::from_hex(0x000000)
                    };
                    self.draw_text(item.rect.x + 28, item.rect.y + 10, &item.label, fg, clip);
                }
            }
            ExplorerShellEdition::Win7Aero => {
                // Aero glass 2-column Start Menu + Search box + Shut down button.
                self.fill_rect(sm, Rgba8::new(22, 52, 86, 215), clip);
                self.stroke_rect(sm, Rgba8::new(255, 255, 255, 175), clip);
                let left_w = (sm.w * 58) / 100;
                let left_col = Rect::new(sm.x + 8, sm.y + 8, left_w - 10, sm.h - 46);
                self.fill_rect(left_col, Rgba8::from_hex(0xffffff), clip);

                // Search box at bottom-left.
                let search = Rect::new(sm.x + 8, sm.bottom() - 32, left_w - 10, 24);
                self.fill_rect(search, Rgba8::from_hex(0xffffff), clip);
                self.stroke_rect(search, Rgba8::from_hex(0x7090b0), clip);
                self.draw_text(
                    search.x + 6,
                    search.y + 8,
                    "Search programs and files",
                    Rgba8::from_hex(0x666666),
                    clip,
                );

                for item in &items {
                    let hovered = self.hovered_start_item == Some(item.id);
                    if hovered {
                        let hl = if item.is_right_column || item.is_shutdown {
                            Rgba8::new(255, 255, 255, 55)
                        } else {
                            Rgba8::from_hex(0xd4ebff)
                        };
                        self.fill_rect(item.rect, hl, clip);
                    }
                    if item.is_shutdown {
                        self.stroke_rect(item.rect, Rgba8::new(255, 255, 255, 140), clip);
                    }
                    self.draw_icon_16(item.rect.x + 6, item.rect.y + 6, item.icon, clip);
                    let fg = if item.is_right_column || item.is_shutdown {
                        Rgba8::from_hex(0xffffff)
                    } else {
                        Rgba8::from_hex(0x000000)
                    };
                    self.draw_text(item.rect.x + 28, item.rect.y + 10, &item.label, fg, clip);
                }
            }
            ExplorerShellEdition::Win81 | ExplorerShellEdition::Win10Fluent => {
                // Dark Fluent Acrylic Start Menu.
                self.fill_rect(sm, Rgba8::new(24, 24, 28, 238), clip);
                self.stroke_rect(sm, Rgba8::new(255, 255, 255, 40), clip);
                self.draw_text(
                    sm.x + 14,
                    sm.y + 12,
                    "All apps",
                    Rgba8::from_hex(0xc8c8d0),
                    clip,
                );
                for item in &items {
                    let hovered = self.hovered_start_item == Some(item.id);
                    if hovered {
                        self.fill_rect(item.rect, Rgba8::new(255, 255, 255, 36), clip);
                    } else if item.is_right_column && !item.is_shutdown {
                        self.fill_rect(item.rect, Rgba8::from_hex(0x0078d7), clip);
                    }
                    self.draw_icon_16(item.rect.x + 6, item.rect.y + 7, item.icon, clip);
                    self.draw_text(
                        item.rect.x + 28,
                        item.rect.y + 11,
                        &item.label,
                        Rgba8::from_hex(0xffffff),
                        clip,
                    );
                }
            }
            ExplorerShellEdition::Win11Mica => {
                // Centered rounded Mica Start Menu.
                self.fill_rect(sm, Rgba8::new(32, 34, 42, 240), clip);
                self.stroke_rect(sm, Rgba8::new(255, 255, 255, 42), clip);
                // Search pill at top.
                let search = Rect::new(sm.x + 24, sm.y + 16, sm.w - 48, 28);
                self.fill_rect(search, Rgba8::new(20, 22, 28, 240), clip);
                self.stroke_rect(search, Rgba8::new(76, 194, 255, 180), clip);
                self.draw_text(
                    search.x + 12,
                    search.y + 10,
                    "Search for apps, settings, and documents",
                    Rgba8::from_hex(0xa8a8b8),
                    clip,
                );
                self.draw_text(
                    sm.x + 24,
                    sm.y + 56,
                    "Pinned",
                    Rgba8::from_hex(0xffffff),
                    clip,
                );
                // Footer bar.
                let footer = Rect::new(sm.x + 1, sm.bottom() - 48, sm.w - 2, 47);
                self.fill_rect(footer, Rgba8::new(24, 26, 32, 242), clip);
                self.draw_text(
                    footer.x + 24,
                    footer.y + 19,
                    "User",
                    Rgba8::from_hex(0xe8e8f0),
                    clip,
                );

                for item in &items {
                    let hovered = self.hovered_start_item == Some(item.id);
                    if hovered {
                        self.fill_rect(item.rect, Rgba8::new(255, 255, 255, 32), clip);
                    }
                    self.draw_icon_16(item.rect.x + 8, item.rect.y + 7, item.icon, clip);
                    self.draw_text(
                        item.rect.x + 30,
                        item.rect.y + 11,
                        &item.label,
                        Rgba8::from_hex(0xffffff),
                        clip,
                    );
                }
            }
        }
    }

    fn draw_tray_icons(&mut self, x: i32, y: i32, light: bool, clip: Rect) {
        let fg = if light {
            Rgba8::from_hex(0xffffff)
        } else {
            Rgba8::from_hex(0x202020)
        };
        // Network bars icon.
        self.fill_rect(Rect::new(x, y + 8, 2, 4), fg, clip);
        self.fill_rect(Rect::new(x + 3, y + 5, 2, 7), fg, clip);
        self.fill_rect(Rect::new(x + 6, y + 2, 2, 10), fg, clip);
        // Volume speaker icon.
        let vx = x + 16;
        self.fill_rect(Rect::new(vx, y + 4, 3, 5), fg, clip);
        self.fill_rect(Rect::new(vx + 3, y + 2, 3, 9), fg, clip);
        self.fill_rect(Rect::new(vx + 8, y + 4, 1, 5), fg, clip);
    }

    fn draw_win_flag_small(&mut self, x: i32, y: i32, clip: Rect) {
        self.fill_rect(Rect::new(x, y, 5, 5), Rgba8::from_hex(0xf25022), clip);
        self.fill_rect(Rect::new(x + 6, y, 5, 5), Rgba8::from_hex(0x7fba00), clip);
        self.fill_rect(Rect::new(x, y + 6, 5, 5), Rgba8::from_hex(0x00a4ef), clip);
        self.fill_rect(
            Rect::new(x + 6, y + 6, 5, 5),
            Rgba8::from_hex(0xffb900),
            clip,
        );
    }

    fn draw_flat_win_flag(&mut self, x: i32, y: i32, color: Rgba8, clip: Rect) {
        self.fill_rect(Rect::new(x, y, 7, 7), color, clip);
        self.fill_rect(Rect::new(x + 9, y, 7, 7), color, clip);
        self.fill_rect(Rect::new(x, y + 9, 7, 7), color, clip);
        self.fill_rect(Rect::new(x + 9, y + 9, 7, 7), color, clip);
    }

    fn draw_icon_16(&mut self, x: i32, y: i32, kind: ShellIconKind, clip: Rect) {
        let (primary, accent) = icon_colors(kind);
        self.fill_rect(Rect::new(x + 1, y + 1, 14, 14), primary, clip);
        self.stroke_rect(Rect::new(x + 1, y + 1, 14, 14), Rgba8::new(0, 0, 0, 120), clip);
        self.fill_rect(Rect::new(x + 4, y + 4, 8, 6), accent, clip);
    }

    fn draw_icon_32(&mut self, x: i32, y: i32, kind: ShellIconKind, clip: Rect) {
        let (primary, accent) = icon_colors(kind);
        match kind {
            ShellIconKind::Computer => {
                // CRT / Monitor + stand.
                self.fill_rect(Rect::new(x + 3, y + 3, 26, 19), Rgba8::from_hex(0xd8d8d8), clip);
                self.stroke_rect(Rect::new(x + 3, y + 3, 26, 19), Rgba8::from_hex(0x404040), clip);
                self.fill_rect(Rect::new(x + 6, y + 6, 20, 13), primary, clip);
                self.fill_rect(Rect::new(x + 12, y + 22, 8, 3), Rgba8::from_hex(0x808080), clip);
                self.fill_rect(Rect::new(x + 7, y + 25, 18, 4), Rgba8::from_hex(0xc0c0c0), clip);
            }
            ShellIconKind::RecycleBin => {
                self.fill_rect(Rect::new(x + 7, y + 7, 18, 21), primary, clip);
                self.stroke_rect(Rect::new(x + 7, y + 7, 18, 21), Rgba8::from_hex(0x404040), clip);
                self.fill_rect(Rect::new(x + 5, y + 5, 22, 3), accent, clip);
                self.fill_rect(Rect::new(x + 11, y + 12, 10, 10), accent, clip);
            }
            ShellIconKind::Documents | ShellIconKind::Folder => {
                self.fill_rect(Rect::new(x + 3, y + 6, 11, 4), primary, clip);
                self.fill_rect(Rect::new(x + 3, y + 9, 26, 18), primary, clip);
                self.stroke_rect(Rect::new(x + 3, y + 9, 26, 18), Rgba8::from_hex(0x8a6510), clip);
                self.fill_rect(Rect::new(x + 6, y + 12, 20, 11), accent, clip);
            }
            _ => {
                self.fill_rect(Rect::new(x + 4, y + 4, 24, 24), primary, clip);
                self.stroke_rect(Rect::new(x + 4, y + 4, 24, 24), Rgba8::new(0, 0, 0, 140), clip);
                self.fill_rect(Rect::new(x + 8, y + 8, 16, 12), accent, clip);
            }
        }
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, color: Rgba8, clip: Rect) {
        if text.is_empty()
            || clip.w <= 0
            || clip.h <= 0
            || y >= clip.y + clip.h
            || y + 16 < clip.y
            || x >= clip.x + clip.w
        {
            return;
        }
        crate::ported::text_render::draw_text_rgba32(
            &mut self.framebuffer,
            self.width as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            crate::ported::text_render::TextStyle::regular(11.0),
            (clip.x + clip.w).min(self.width as i32),
        );
    }
}

fn icon_colors(kind: ShellIconKind) -> (Rgba8, Rgba8) {
    match kind {
        ShellIconKind::Computer => (Rgba8::from_hex(0x1f78c8), Rgba8::from_hex(0x90d0ff)),
        ShellIconKind::RecycleBin => (Rgba8::from_hex(0xb8c8d8), Rgba8::from_hex(0x40a040)),
        ShellIconKind::Network => (Rgba8::from_hex(0x2888d8), Rgba8::from_hex(0x80e0a0)),
        ShellIconKind::Documents | ShellIconKind::Folder => {
            (Rgba8::from_hex(0xf2c84b), Rgba8::from_hex(0xffe690))
        }
        ShellIconKind::ControlPanel | ShellIconKind::Settings => {
            (Rgba8::from_hex(0x4b78b8), Rgba8::from_hex(0xe0e8f0))
        }
        ShellIconKind::Browser => (Rgba8::from_hex(0x1e88e5), Rgba8::from_hex(0xffd54f)),
        ShellIconKind::Notepad => (Rgba8::from_hex(0xf8f8f8), Rgba8::from_hex(0x4a90d9)),
        ShellIconKind::CommandPrompt => (Rgba8::from_hex(0x141414), Rgba8::from_hex(0xc0c0c0)),
        ShellIconKind::RunDialog => (Rgba8::from_hex(0x3a78c8), Rgba8::from_hex(0x88d4ff)),
        ShellIconKind::Power => (Rgba8::from_hex(0xd83b28), Rgba8::from_hex(0xffffff)),
        ShellIconKind::AppWindow => (Rgba8::from_hex(0x3070c0), Rgba8::from_hex(0xe8f0ff)),
    }
}

fn compute_start_menu_rect(
    edition: ExplorerShellEdition,
    screen: Rect,
    work_area: Rect,
) -> Rect {
    let (w, h, centered) = match edition {
        ExplorerShellEdition::Win95
        | ExplorerShellEdition::Win98
        | ExplorerShellEdition::WinMe
        | ExplorerShellEdition::WinNt4
        | ExplorerShellEdition::Win2000 => (210, 236, false),
        ExplorerShellEdition::WinXpLuna => (380, 360, false),
        ExplorerShellEdition::Win7Aero => (404, 380, false),
        ExplorerShellEdition::Win81 | ExplorerShellEdition::Win10Fluent => (440, 420, false),
        ExplorerShellEdition::Win11Mica => (500, 420, true),
    };
    let cw = w.min((screen.w - 16).max(180));
    let ch = h.min((work_area.h - 12).max(160));
    let x = if centered {
        ((screen.w - cw) / 2).max(8)
    } else {
        2
    };
    let bottom_gap = if edition == ExplorerShellEdition::Win11Mica {
        12
    } else {
        0
    };
    let y = (work_area.bottom() - ch - bottom_gap).max(4);
    Rect::new(x, y, cw, ch)
}

fn layout_start_menu_items(
    edition: ExplorerShellEdition,
    sm: Rect,
    items: &mut [StartMenuItem],
) {
    match edition {
        ExplorerShellEdition::Win95
        | ExplorerShellEdition::Win98
        | ExplorerShellEdition::WinMe
        | ExplorerShellEdition::WinNt4
        | ExplorerShellEdition::Win2000 => {
            let mut y = sm.y + 6;
            for item in items.iter_mut() {
                item.rect = Rect::new(sm.x + 26, y, sm.w - 30, 26);
                y += 28;
            }
        }
        ExplorerShellEdition::WinXpLuna => {
            let half_w = (sm.w - 8) / 2;
            let mut ly = sm.y + 56;
            let mut ry = sm.y + 56;
            for item in items.iter_mut() {
                if item.is_shutdown {
                    item.rect = Rect::new(sm.right() - 156, sm.bottom() - 34, 148, 28);
                } else if item.is_right_column {
                    item.rect = Rect::new(sm.x + 4 + half_w, ry, half_w - 4, 28);
                    ry += 30;
                } else {
                    item.rect = Rect::new(sm.x + 6, ly, half_w - 8, 28);
                    ly += 30;
                }
            }
        }
        ExplorerShellEdition::Win7Aero => {
            let left_w = (sm.w * 58) / 100;
            let right_x = sm.x + left_w + 4;
            let right_w = (sm.right() - right_x - 8).max(80);
            let mut ly = sm.y + 14;
            let mut ry = sm.y + 24;
            for item in items.iter_mut() {
                if item.is_shutdown {
                    item.rect = Rect::new(right_x, sm.bottom() - 34, right_w, 26);
                } else if item.is_right_column {
                    item.rect = Rect::new(right_x, ry, right_w, 28);
                    ry += 30;
                } else {
                    item.rect = Rect::new(sm.x + 12, ly, left_w - 18, 28);
                    ly += 30;
                }
            }
        }
        ExplorerShellEdition::Win81 | ExplorerShellEdition::Win10Fluent => {
            let left_w = (sm.w * 48) / 100;
            let right_x = sm.x + left_w + 8;
            let right_w = (sm.right() - right_x - 12).max(80);
            let mut ly = sm.y + 32;
            let mut ry = sm.y + 32;
            for item in items.iter_mut() {
                if item.is_shutdown {
                    item.rect = Rect::new(sm.x + 12, sm.bottom() - 38, left_w - 16, 30);
                } else if item.is_right_column {
                    item.rect = Rect::new(right_x, ry, right_w, 34);
                    ry += 40;
                } else {
                    item.rect = Rect::new(sm.x + 12, ly, left_w - 16, 30);
                    ly += 34;
                }
            }
        }
        ExplorerShellEdition::Win11Mica => {
            let cols = 3;
            let cell_w = ((sm.w - 48) / cols).max(80);
            let mut idx = 0i32;
            for item in items.iter_mut() {
                if item.is_shutdown {
                    item.rect = Rect::new(sm.right() - 110, sm.bottom() - 40, 92, 30);
                } else {
                    let col = idx % cols;
                    let row = idx / cols;
                    item.rect = Rect::new(
                        sm.x + 24 + col * cell_w,
                        sm.y + 76 + row * 40,
                        cell_w - 8,
                        32,
                    );
                    idx += 1;
                }
            }
        }
    }
}

fn default_desktop_icons(edition: ExplorerShellEdition) -> Vec<DesktopIcon> {
    let entries: &[(&str, ShellIconKind, &str, &str)] = match edition {
        ExplorerShellEdition::Win95 | ExplorerShellEdition::WinNt4 => &[
            ("My Computer", ShellIconKind::Computer, "explorer.exe", "/root,::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ("Network Neighborhood", ShellIconKind::Network, "explorer.exe", "/root,::{208D2C60-3AEA-1069-A2D7-08002B30309D}"),
            ("Recycle Bin", ShellIconKind::RecycleBin, "explorer.exe", "/root,::{645FF040-5081-101B-9F08-00AA002F954E}"),
        ],
        ExplorerShellEdition::Win98 | ExplorerShellEdition::WinMe => &[
            ("My Documents", ShellIconKind::Documents, "explorer.exe", "C:\\My Documents"),
            ("My Computer", ShellIconKind::Computer, "explorer.exe", "/root,::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ("Network Neighborhood", ShellIconKind::Network, "explorer.exe", "/root,::{208D2C60-3AEA-1069-A2D7-08002B30309D}"),
            ("Recycle Bin", ShellIconKind::RecycleBin, "explorer.exe", "/root,::{645FF040-5081-101B-9F08-00AA002F954E}"),
            ("Internet Explorer", ShellIconKind::Browser, "iexplore.exe", ""),
        ],
        ExplorerShellEdition::Win2000 | ExplorerShellEdition::WinXpLuna => &[
            ("My Documents", ShellIconKind::Documents, "explorer.exe", "C:\\Documents and Settings\\Administrator\\My Documents"),
            ("My Computer", ShellIconKind::Computer, "explorer.exe", "/root,::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ("My Network Places", ShellIconKind::Network, "explorer.exe", "/root,::{208D2C60-3AEA-1069-A2D7-08002B30309D}"),
            ("Recycle Bin", ShellIconKind::RecycleBin, "explorer.exe", "/root,::{645FF040-5081-101B-9F08-00AA002F954E}"),
            ("Internet Explorer", ShellIconKind::Browser, "iexplore.exe", ""),
        ],
        ExplorerShellEdition::Win7Aero => &[
            ("Computer", ShellIconKind::Computer, "explorer.exe", "/root,::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ("Control Panel", ShellIconKind::ControlPanel, "control.exe", ""),
            ("Network", ShellIconKind::Network, "explorer.exe", "/root,::{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}"),
            ("Recycle Bin", ShellIconKind::RecycleBin, "explorer.exe", "/root,::{645FF040-5081-101B-9F08-00AA002F954E}"),
            ("Documents", ShellIconKind::Documents, "explorer.exe", "C:\\Users\\User\\Documents"),
        ],
        ExplorerShellEdition::Win81
        | ExplorerShellEdition::Win10Fluent
        | ExplorerShellEdition::Win11Mica => &[
            ("This PC", ShellIconKind::Computer, "explorer.exe", "/root,::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ("Recycle Bin", ShellIconKind::RecycleBin, "explorer.exe", "/root,::{645FF040-5081-101B-9F08-00AA002F954E}"),
            ("Control Panel", ShellIconKind::ControlPanel, "control.exe", ""),
            ("Documents", ShellIconKind::Documents, "explorer.exe", "C:\\Users\\User\\Documents"),
        ],
    };

    entries
        .iter()
        .enumerate()
        .map(|(i, &(label, icon, exe_path, exe_args))| DesktopIcon {
            id: (i as u32) + 1,
            label: label.to_string(),
            icon,
            exe_path: exe_path.to_string(),
            exe_args: exe_args.to_string(),
            rect: Rect::default(),
            selected: false,
        })
        .collect()
}

fn default_quick_launch(edition: ExplorerShellEdition) -> Vec<QuickLaunchItem> {
    if !edition.has_quick_launch() {
        return Vec::new();
    }
    vec![
        QuickLaunchItem {
            id: 1,
            label: "Internet Explorer".to_string(),
            icon: ShellIconKind::Browser,
            exe_path: "iexplore.exe".to_string(),
            exe_args: String::new(),
            rect: Rect::default(),
        },
        QuickLaunchItem {
            id: 2,
            label: "Explorer".to_string(),
            icon: ShellIconKind::Folder,
            exe_path: "explorer.exe".to_string(),
            exe_args: String::new(),
            rect: Rect::default(),
        },
        QuickLaunchItem {
            id: 3,
            label: "Command Prompt".to_string(),
            icon: ShellIconKind::CommandPrompt,
            exe_path: "cmd.exe".to_string(),
            exe_args: String::new(),
            rect: Rect::default(),
        },
    ]
}

fn default_start_menu_items(edition: ExplorerShellEdition) -> Vec<StartMenuItem> {
    let browser_exe = match edition {
        ExplorerShellEdition::Win10Fluent | ExplorerShellEdition::Win11Mica => "msedge.exe",
        _ => "iexplore.exe",
    };
    let browser_label = match edition {
        ExplorerShellEdition::Win10Fluent | ExplorerShellEdition::Win11Mica => "Microsoft Edge",
        _ => "Internet Explorer",
    };
    let computer_label = match edition {
        ExplorerShellEdition::Win7Aero => "Computer",
        ExplorerShellEdition::Win81
        | ExplorerShellEdition::Win10Fluent
        | ExplorerShellEdition::Win11Mica => "This PC",
        _ => "My Computer",
    };
    let shutdown_label = match edition {
        ExplorerShellEdition::WinXpLuna => "Turn Off Computer",
        ExplorerShellEdition::Win7Aero => "Shut down",
        ExplorerShellEdition::Win81
        | ExplorerShellEdition::Win10Fluent
        | ExplorerShellEdition::Win11Mica => "Power",
        _ => "Shut Down...",
    };

    let entries: &[(&str, ShellIconKind, &str, &str, bool, bool)] = &[
        (browser_label, ShellIconKind::Browser, browser_exe, "", false, false),
        ("Notepad", ShellIconKind::Notepad, "notepad.exe", "", false, false),
        ("Command Prompt", ShellIconKind::CommandPrompt, "cmd.exe", "", false, false),
        ("File Explorer", ShellIconKind::Folder, "explorer.exe", "", false, false),
        (computer_label, ShellIconKind::Computer, "explorer.exe", "/root,::{20D04FE0-3AEA-1069-A2D8-08002B30309D}", false, true),
        ("Control Panel", ShellIconKind::ControlPanel, "control.exe", "", false, true),
        ("Run...", ShellIconKind::RunDialog, "rundll32.exe", "shell32.dll,#61", false, true),
        (shutdown_label, ShellIconKind::Power, "", "", true, true),
    ];

    entries
        .iter()
        .enumerate()
        .map(|(i, &(label, icon, exe_path, exe_args, is_shutdown, is_right_column))| {
            StartMenuItem {
                id: (i as u32) + 1,
                label: label.to_string(),
                icon,
                exe_path: exe_path.to_string(),
                exe_args: exe_args.to_string(),
                is_shutdown,
                is_right_column,
                rect: Rect::default(),
            }
        })
        .collect()
}

fn rescale_rgba_buf(src: &[u8], sw: u32, sh: u32, dw: u32, dh: u32) -> Vec<u8> {
    let sw_u = sw.max(1) as usize;
    let sh_u = sh.max(1) as usize;
    let dw_u = dw.max(1) as usize;
    let dh_u = dh.max(1) as usize;
    let mut out = vec![0u8; dw_u * dh_u * 4];
    if src.len() < sw_u * sh_u * 4 {
        return out;
    }
    for y in 0..dh_u {
        let sy = ((y * sh_u) / dh_u).min(sh_u - 1);
        let src_row = sy * sw_u;
        let dst_row = y * dw_u;
        for x in 0..dw_u {
            let sx = ((x * sw_u) / dw_u).min(sw_u - 1);
            let sidx = (src_row + sx) * 4;
            let didx = (dst_row + x) * 4;
            out[didx] = src[sidx];
            out[didx + 1] = src[sidx + 1];
            out[didx + 2] = src[sidx + 2];
            out[didx + 3] = src[sidx + 3];
        }
    }
    out
}

fn truncate_label(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('.');
    out
}

#[cfg(test)]
mod text_bridge_tests {
    use super::*;

    #[test]
    fn explorer_shell_text_routes_through_host_truetype_bridge() {
        use std::cell::Cell;
        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.chars().count() as i32) * 7
        }

        DRAW_CALLS.with(|c| c.set(0));
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let mut renderer = ExplorerShellRuntime::new(ExplorerShellEdition::WinXpLuna, 320, 240);
        renderer.draw_text(
            10,
            10,
            "Start",
            Rgba8::new(255, 255, 255, 255),
            Rect::new(0, 0, 320, 240),
        );
        assert!(
            DRAW_CALLS.with(|c| c.get()) >= 1,
            "ExplorerShellRuntime::draw_text must invoke host TrueType renderer"
        );
    }
}
