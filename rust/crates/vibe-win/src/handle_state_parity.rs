#![forbid(unsafe_code)]

//! Wave 317: Win32 Handle & Draw-Call State-Machine Parity Engine.
//!
//! Tracks, audits, and verifies every Windows Kernel/USER/GDI handle
//! (`HWND`, `HDC`, `HFONT`, `HBRUSH`, `HPEN`, `HICON`, `HMENU`, `HCURSOR`,
//! `HTHEME`, `HBITMAP`, `HRGN`) created, mutated, and destroyed across every
//! UI state transition for all 12 Windows editions (`Win31` through `Win11`).
//!
//! Subsystems:
//! 1. `Win32HandleTable`: deterministic Windows-style typed handle table with
//!    generation-tagged handle values, authentic class names, `WS_*` /
//!    `WS_EX_*` style state, parent-child `HWND` trees, Z-order, focus,
//!    `BeginPaint`/`EndPaint` `HDC` pairing, `OpenThemeData`/`CloseThemeData`
//!    `HTHEME` tracking, `#32768` popup menu tracking, and cascading
//!    `destroy_window` cleanup.
//! 2. Draw-call state-machine trace (`DrawCallEvent` / `DrawCallKind`) that
//!    validates every GDI/USER/UxTheme call against live handles and records
//!    the exact draw-call sequence for parity verification.
//! 3. `snapshot_handles()` / `restore_handles()` with deterministic FNV-1a
//!    64-bit state hashing for sub-millisecond save/restore verification.
//! 4. `audit_desktop_handle_parity(edition)` and `audit_all_editions()` for
//!    end-to-end verification across all 12 Windows editions.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

// ============================================================================
// Windows Edition Definitions
// ============================================================================

/// All 12 Windows editions audited by the handle and draw-call parity engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered list of all 12 supported Windows editions.
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// True for editions that host the Explorer taskbar (`Shell_TrayWnd`).
    pub const fn has_taskbar(self) -> bool {
        !matches!(self, WindowsEdition::Win31)
    }

    /// True for editions that use UxTheme (`HTHEME` / `OpenThemeData`).
    pub const fn uses_uxtheme(self) -> bool {
        matches!(
            self,
            WindowsEdition::WinXp
                | WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }

    /// True for DWM-composited editions (Vista and newer).
    pub const fn uses_dwm(self) -> bool {
        matches!(
            self,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }

    /// Human-readable edition tag.
    pub const fn label(self) -> &'static str {
        match self {
            WindowsEdition::Win31 => "Win31",
            WindowsEdition::Win95 => "Win95",
            WindowsEdition::Win98 => "Win98",
            WindowsEdition::WinMe => "WinMe",
            WindowsEdition::WinNt4 => "WinNt4",
            WindowsEdition::Win2000 => "Win2000",
            WindowsEdition::WinXp => "WinXp",
            WindowsEdition::WinVista => "WinVista",
            WindowsEdition::Win7 => "Win7",
            WindowsEdition::Win8 => "Win8",
            WindowsEdition::Win10 => "Win10",
            WindowsEdition::Win11 => "Win11",
        }
    }

    /// Taskbar height in pixels for editions with a taskbar (0 on Win3.1).
    pub const fn taskbar_height(self) -> i32 {
        match self {
            WindowsEdition::Win31 => 0,
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => 28,
            WindowsEdition::WinXp | WindowsEdition::WinVista => 30,
            WindowsEdition::Win7 | WindowsEdition::Win8 | WindowsEdition::Win10 => 40,
            WindowsEdition::Win11 => 48,
        }
    }
}

// ============================================================================
// Win32 Window Styles (WS_* and WS_EX_*) and ShowWindow Commands
// ============================================================================

pub const WS_OVERLAPPED: u32 = 0x0000_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_MINIMIZE: u32 = 0x2000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_MAXIMIZE: u32 = 0x0100_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_DLGFRAME: u32 = 0x0040_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_HSCROLL: u32 = 0x0010_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_OVERLAPPEDWINDOW: u32 =
    WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
pub const WS_POPUPWINDOW: u32 = WS_POPUP | WS_BORDER | WS_SYSMENU;

pub const WS_EX_DLGMODALFRAME: u32 = 0x0000_0001;
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
pub const WS_EX_CONTEXTHELP: u32 = 0x0000_0400;
pub const WS_EX_CONTROLPARENT: u32 = 0x0001_0000;
pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
pub const WS_EX_LAYERED: u32 = 0x0008_0000;
pub const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
pub const WS_EX_COMPOSITED: u32 = 0x0200_0000;
pub const WS_EX_NOREDIRECTIONBITMAP: u32 = 0x0020_0000;

/// Win32 `ShowWindow` command values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShowCmd {
    SwHide = 0,
    SwShowNormal = 1,
    SwShowMinimized = 2,
    SwShowMaximized = 3,
    SwShowNoActivate = 4,
    SwShow = 5,
    SwMinimize = 6,
    SwRestore = 9,
}

// ============================================================================
// Exact Windows Class Names
// ============================================================================

pub const CLASS_SHELL_TRAY_WND: &str = "Shell_TrayWnd";
pub const CLASS_TRAY_NOTIFY_WND: &str = "TrayNotifyWnd";
pub const CLASS_TRAY_CLOCK: &str = "TrayClockWClass";
pub const CLASS_BUTTON: &str = "Button";
pub const CLASS_REBAR_WINDOW32: &str = "ReBarWindow32";
pub const CLASS_MS_TASK_SW: &str = "MSTaskSwWClass";
pub const CLASS_MS_TASK_LIST: &str = "MSTaskListWClass";
pub const CLASS_PROGMAN: &str = "Progman";
pub const CLASS_SHELLDLL_DEFVIEW: &str = "SHELLDLL_DefView";
pub const CLASS_SYS_LISTVIEW32: &str = "SysListView32";
pub const CLASS_CABINET_WCLASS: &str = "CabinetWClass";
pub const CLASS_NOTEPAD: &str = "Notepad";
pub const CLASS_CONSOLE_WINDOW: &str = "ConsoleWindowClass";
pub const CLASS_SCI_CALC: &str = "SciCalc";
pub const CLASS_MSPAINT_APP: &str = "MSPaintApp";
pub const CLASS_TASK_MANAGER: &str = "TaskManagerWindow";
pub const CLASS_MENU_POPUP: &str = "#32768";
pub const CLASS_TOOLTIPS: &str = "tooltips_class32";
pub const CLASS_DIALOG: &str = "#32770";

/// Known built-in Windows shell, application, and system window classes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowClass {
    ShellTrayWnd,
    TrayNotifyWnd,
    TrayClockWClass,
    Button,
    ReBarWindow32,
    MsTaskSwWClass,
    MsTaskListWClass,
    Progman,
    ShellDllDefView,
    SysListView32,
    CabinetWClass,
    Notepad,
    ConsoleWindowClass,
    SciCalc,
    MsPaintApp,
    TaskManagerWindow,
    MenuPopup,
    TooltipsClass32,
    Dialog,
}

impl WindowClass {
    /// Exact Win32 class name string registered in USER32/Explorer.
    pub const fn as_str(self) -> &'static str {
        match self {
            WindowClass::ShellTrayWnd => CLASS_SHELL_TRAY_WND,
            WindowClass::TrayNotifyWnd => CLASS_TRAY_NOTIFY_WND,
            WindowClass::TrayClockWClass => CLASS_TRAY_CLOCK,
            WindowClass::Button => CLASS_BUTTON,
            WindowClass::ReBarWindow32 => CLASS_REBAR_WINDOW32,
            WindowClass::MsTaskSwWClass => CLASS_MS_TASK_SW,
            WindowClass::MsTaskListWClass => CLASS_MS_TASK_LIST,
            WindowClass::Progman => CLASS_PROGMAN,
            WindowClass::ShellDllDefView => CLASS_SHELLDLL_DEFVIEW,
            WindowClass::SysListView32 => CLASS_SYS_LISTVIEW32,
            WindowClass::CabinetWClass => CLASS_CABINET_WCLASS,
            WindowClass::Notepad => CLASS_NOTEPAD,
            WindowClass::ConsoleWindowClass => CLASS_CONSOLE_WINDOW,
            WindowClass::SciCalc => CLASS_SCI_CALC,
            WindowClass::MsPaintApp => CLASS_MSPAINT_APP,
            WindowClass::TaskManagerWindow => CLASS_TASK_MANAGER,
            WindowClass::MenuPopup => CLASS_MENU_POPUP,
            WindowClass::TooltipsClass32 => CLASS_TOOLTIPS,
            WindowClass::Dialog => CLASS_DIALOG,
        }
    }

    /// Parses an exact Windows class name string into a known `WindowClass`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            CLASS_SHELL_TRAY_WND => Some(WindowClass::ShellTrayWnd),
            CLASS_TRAY_NOTIFY_WND => Some(WindowClass::TrayNotifyWnd),
            CLASS_TRAY_CLOCK => Some(WindowClass::TrayClockWClass),
            CLASS_BUTTON => Some(WindowClass::Button),
            CLASS_REBAR_WINDOW32 => Some(WindowClass::ReBarWindow32),
            CLASS_MS_TASK_SW => Some(WindowClass::MsTaskSwWClass),
            CLASS_MS_TASK_LIST => Some(WindowClass::MsTaskListWClass),
            CLASS_PROGMAN => Some(WindowClass::Progman),
            CLASS_SHELLDLL_DEFVIEW => Some(WindowClass::ShellDllDefView),
            CLASS_SYS_LISTVIEW32 => Some(WindowClass::SysListView32),
            CLASS_CABINET_WCLASS => Some(WindowClass::CabinetWClass),
            CLASS_NOTEPAD => Some(WindowClass::Notepad),
            CLASS_CONSOLE_WINDOW => Some(WindowClass::ConsoleWindowClass),
            CLASS_SCI_CALC => Some(WindowClass::SciCalc),
            CLASS_MSPAINT_APP => Some(WindowClass::MsPaintApp),
            CLASS_TASK_MANAGER => Some(WindowClass::TaskManagerWindow),
            CLASS_MENU_POPUP => Some(WindowClass::MenuPopup),
            CLASS_TOOLTIPS => Some(WindowClass::TooltipsClass32),
            CLASS_DIALOG => Some(WindowClass::Dialog),
            _ => None,
        }
    }
}

// ============================================================================
// Typed Win32 Handle Primitives
// ============================================================================

/// Every Kernel/USER/GDI/UxTheme handle type tracked by the parity engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum HandleKind {
    Hwnd,
    Hdc,
    Hfont,
    Hbrush,
    Hpen,
    Hicon,
    Hmenu,
    Hcursor,
    Htheme,
    Hbitmap,
    Hrgn,
}

impl HandleKind {
    /// Complete ordered list of all 11 handle kinds.
    pub const ALL: [HandleKind; 11] = [
        HandleKind::Hwnd,
        HandleKind::Hdc,
        HandleKind::Hfont,
        HandleKind::Hbrush,
        HandleKind::Hpen,
        HandleKind::Hicon,
        HandleKind::Hmenu,
        HandleKind::Hcursor,
        HandleKind::Htheme,
        HandleKind::Hbitmap,
        HandleKind::Hrgn,
    ];

    /// Authentic 4-bit type tag encoded into the upper bits of a raw handle.
    pub const fn type_tag(self) -> u32 {
        match self {
            HandleKind::Hwnd => 0x1,
            HandleKind::Hdc => 0x2,
            HandleKind::Hfont => 0x3,
            HandleKind::Hbrush => 0x4,
            HandleKind::Hpen => 0x5,
            HandleKind::Hicon => 0x6,
            HandleKind::Hmenu => 0x7,
            HandleKind::Hcursor => 0x8,
            HandleKind::Htheme => 0x9,
            HandleKind::Hbitmap => 0xA,
            HandleKind::Hrgn => 0xB,
        }
    }

    /// True if this handle kind is a GDI selectable object.
    pub const fn is_gdi_selectable(self) -> bool {
        matches!(
            self,
            HandleKind::Hfont
                | HandleKind::Hbrush
                | HandleKind::Hpen
                | HandleKind::Hbitmap
                | HandleKind::Hrgn
        )
    }
}

/// Real Windows-style typed handle value.
///
/// Layout of `raw`:
/// - bits 28..31: `HandleKind::type_tag()` (non-zero 4-bit type discriminator)
/// - bits 16..27: 12-bit reuse generation counter
/// - bits  0..15: 16-bit table slot index (1-based, never 0)
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Win32Handle {
    pub raw: u32,
    pub kind: HandleKind,
}

impl Win32Handle {
    /// Constructs a typed handle from its table slot index and generation.
    pub const fn from_parts(kind: HandleKind, index: u16, generation: u16) -> Self {
        let tag = (kind.type_tag() & 0xF) << 28;
        let gen_bits = ((generation as u32) & 0x0FFF) << 16;
        let raw = tag | gen_bits | (index as u32);
        Self { raw, kind }
    }

    /// 1-based slot index encoded in the lower 16 bits.
    pub const fn index(self) -> u16 {
        (self.raw & 0xFFFF) as u16
    }

    /// 12-bit generation counter encoded in bits 16..27.
    pub const fn generation(self) -> u16 {
        ((self.raw >> 16) & 0x0FFF) as u16
    }

    /// True if the handle has a non-zero raw value and matching type tag.
    pub const fn is_well_formed(self) -> bool {
        self.raw != 0 && ((self.raw >> 28) & 0xF) == self.kind.type_tag() && self.index() != 0
    }
}

/// Screen-space rectangle in Win32 coordinates (`left <= right`, `top <= bottom`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }
}

// ============================================================================
// Errors & Records
// ============================================================================

/// Error returned when a Win32 handle or state-machine invariant is violated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandleError {
    InvalidHandle(Win32Handle),
    WrongHandleKind {
        handle: Win32Handle,
        expected: HandleKind,
    },
    AlreadyDestroyed(Win32Handle),
    InvalidParent(Win32Handle),
    PaintAlreadyActive(Win32Handle),
    PaintNotActive(Win32Handle),
    HdcMismatch {
        hwnd: Win32Handle,
        expected: Option<Win32Handle>,
        actual: Win32Handle,
    },
    WindowNotMaximized(Win32Handle),
    MenuNotOpen(Win32Handle),
    ThemeNotFound(Win32Handle),
    EmptyClassName,
}

/// Parameters for `Win32HandleTable::create_window`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowCreateParams {
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub rect: Rect,
    pub parent: Option<Win32Handle>,
    pub owner: Option<Win32Handle>,
    pub menu: Option<Win32Handle>,
}

impl WindowCreateParams {
    pub fn new(class_name: &str, title: &str, style: u32, ex_style: u32, rect: Rect) -> Self {
        Self {
            class_name: class_name.to_string(),
            title: title.to_string(),
            style,
            ex_style,
            rect,
            parent: None,
            owner: None,
            menu: None,
        }
    }

    pub fn with_parent(mut self, parent: Win32Handle) -> Self {
        self.parent = Some(parent);
        self
    }

    pub fn with_owner(mut self, owner: Win32Handle) -> Self {
        self.owner = Some(owner);
        self
    }

    pub fn with_menu(mut self, menu: Win32Handle) -> Self {
        self.menu = Some(menu);
        self
    }
}

/// Metadata for any allocated handle in the table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandleEntry {
    pub handle: Win32Handle,
    pub owner_hwnd: Option<Win32Handle>,
    pub tag: String,
    pub alive: bool,
    pub created_seq: u64,
    pub destroyed_seq: Option<u64>,
}

/// Live state for a Win32 `HWND`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowRecord {
    pub hwnd: Win32Handle,
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub parent: Option<Win32Handle>,
    pub owner: Option<Win32Handle>,
    pub children: Vec<Win32Handle>,
    pub rect: Rect,
    pub restore_rect: Rect,
    pub visible: bool,
    pub maximized: bool,
    pub minimized: bool,
    pub menu: Option<Win32Handle>,
    pub owned_handles: Vec<Win32Handle>,
    pub active_themes: Vec<Win32Handle>,
    pub active_paint_dc: Option<Win32Handle>,
}

/// Live state for an acquired `HDC` from `BeginPaint`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceContextRecord {
    pub hdc: Win32Handle,
    pub hwnd: Win32Handle,
    pub paint_rect: Rect,
    pub selected_font: Option<Win32Handle>,
    pub selected_brush: Option<Win32Handle>,
    pub selected_pen: Option<Win32Handle>,
    pub selected_bitmap: Option<Win32Handle>,
    pub selected_rgn: Option<Win32Handle>,
}

/// Live state for an opened UxTheme `HTHEME` handle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeRecord {
    pub htheme: Win32Handle,
    pub hwnd: Win32Handle,
    pub class_list: String,
}

/// Live state for an open `#32768` popup menu tracking session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuSession {
    pub menu_hwnd: Win32Handle,
    pub hmenu: Win32Handle,
    pub owner_hwnd: Win32Handle,
    pub prev_focus: Option<Win32Handle>,
    pub theme: Option<Win32Handle>,
}

/// Statistics returned by `destroy_window`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DestroyStats {
    pub windows_destroyed: u32,
    pub owned_handles_destroyed: u32,
    pub unclosed_hdcs_reclaimed: u32,
    pub unclosed_themes_reclaimed: u32,
}

// ============================================================================
// Draw-Call State-Machine Events
// ============================================================================

/// Structured draw-call and USER/GDI/UxTheme state-transition events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrawCallKind {
    CreateWindow {
        hwnd: Win32Handle,
        class_name: String,
        style: u32,
        ex_style: u32,
        parent: Option<Win32Handle>,
    },
    ShowWindow {
        hwnd: Win32Handle,
        cmd: ShowCmd,
        visible: bool,
        maximized: bool,
        minimized: bool,
    },
    SetFocus {
        prev_hwnd: Option<Win32Handle>,
        new_hwnd: Option<Win32Handle>,
    },
    Maximize {
        hwnd: Win32Handle,
        old_rect: Rect,
        new_rect: Rect,
    },
    TearOffRestore {
        hwnd: Win32Handle,
        drag_x: i32,
        drag_y: i32,
        restored_rect: Rect,
    },
    OpenMenu {
        menu_hwnd: Win32Handle,
        hmenu: Win32Handle,
        owner_hwnd: Win32Handle,
        x: i32,
        y: i32,
    },
    CloseMenu {
        menu_hwnd: Win32Handle,
        hmenu: Win32Handle,
        owner_hwnd: Win32Handle,
    },
    BeginPaint {
        hwnd: Win32Handle,
        hdc: Win32Handle,
        paint_rect: Rect,
    },
    SelectObject {
        hdc: Win32Handle,
        object: Win32Handle,
        prev_object: Option<Win32Handle>,
    },
    FillRect {
        hwnd: Win32Handle,
        hdc: Win32Handle,
        brush: Option<Win32Handle>,
        rect: Rect,
    },
    DrawFrame {
        hwnd: Win32Handle,
        hdc: Win32Handle,
        edition: WindowsEdition,
        class_name: String,
        theme: Option<Win32Handle>,
    },
    DrawText {
        hwnd: Win32Handle,
        hdc: Win32Handle,
        font: Option<Win32Handle>,
        text: String,
    },
    EndPaint {
        hwnd: Win32Handle,
        hdc: Win32Handle,
    },
    OpenThemeData {
        hwnd: Win32Handle,
        htheme: Win32Handle,
        class_list: String,
    },
    CloseThemeData {
        hwnd: Win32Handle,
        htheme: Win32Handle,
    },
    CreateObject {
        handle: Win32Handle,
        owner_hwnd: Option<Win32Handle>,
        tag: String,
    },
    DeleteObject {
        handle: Win32Handle,
    },
    DestroyWindow {
        hwnd: Win32Handle,
        class_name: String,
        cascaded_handles: u32,
    },
}

/// Sequence-numbered draw-call event recorded by `Win32HandleTable`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DrawCallEvent {
    pub seq: u64,
    pub kind: DrawCallKind,
}

/// Lifetime counters for leak and pairing audits.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HandleAuditMetrics {
    pub total_created: u64,
    pub total_destroyed: u64,
    pub begin_paint_count: u64,
    pub end_paint_count: u64,
    pub open_theme_count: u64,
    pub close_theme_count: u64,
    pub unclosed_hdc_reclaims: u64,
    pub unclosed_theme_reclaims: u64,
}

/// Deterministic snapshot of the entire `Win32HandleTable` state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandleTableSnapshot {
    pub edition: WindowsEdition,
    pub next_seq: u64,
    pub next_slot: u16,
    pub generation: u16,
    pub z_order: Vec<Win32Handle>,
    pub focused_hwnd: Option<Win32Handle>,
    pub active_menu: Option<Win32Handle>,
    pub handles: BTreeMap<u32, HandleEntry>,
    pub windows: BTreeMap<u32, WindowRecord>,
    pub active_dcs: BTreeMap<u32, DeviceContextRecord>,
    pub active_themes: BTreeMap<u32, ThemeRecord>,
    pub active_menus: BTreeMap<u32, MenuSession>,
    pub metrics: HandleAuditMetrics,
    pub draw_calls: Vec<DrawCallEvent>,
    pub state_hash: u64,
}

// ============================================================================
// Win32HandleTable
// ============================================================================

/// Exact Win32 handle table and draw-call state machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win32HandleTable {
    edition: WindowsEdition,
    next_seq: u64,
    next_slot: u16,
    generation: u16,
    z_order: Vec<Win32Handle>,
    focused_hwnd: Option<Win32Handle>,
    active_menu: Option<Win32Handle>,
    handles: BTreeMap<u32, HandleEntry>,
    windows: BTreeMap<u32, WindowRecord>,
    active_dcs: BTreeMap<u32, DeviceContextRecord>,
    active_themes: BTreeMap<u32, ThemeRecord>,
    active_menus: BTreeMap<u32, MenuSession>,
    metrics: HandleAuditMetrics,
    draw_calls: Vec<DrawCallEvent>,
}

impl Win32HandleTable {
    /// Creates an empty handle table configured for a specific Windows edition.
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            next_seq: 1,
            next_slot: 1,
            generation: 1,
            z_order: Vec::new(),
            focused_hwnd: None,
            active_menu: None,
            handles: BTreeMap::new(),
            windows: BTreeMap::new(),
            active_dcs: BTreeMap::new(),
            active_themes: BTreeMap::new(),
            active_menus: BTreeMap::new(),
            metrics: HandleAuditMetrics::default(),
            draw_calls: Vec::new(),
        }
    }

    pub const fn edition(&self) -> WindowsEdition {
        self.edition
    }

    pub const fn metrics(&self) -> HandleAuditMetrics {
        self.metrics
    }

    pub fn focused_hwnd(&self) -> Option<Win32Handle> {
        self.focused_hwnd
    }

    pub fn z_order(&self) -> &[Win32Handle] {
        &self.z_order
    }

    pub fn draw_calls(&self) -> &[DrawCallEvent] {
        &self.draw_calls
    }

    pub fn window(&self, hwnd: Win32Handle) -> Option<&WindowRecord> {
        if hwnd.kind != HandleKind::Hwnd {
            return None;
        }
        self.windows.get(&hwnd.raw)
    }

    pub fn handle_entry(&self, handle: Win32Handle) -> Option<&HandleEntry> {
        self.handles.get(&handle.raw)
    }

    pub fn is_alive(&self, handle: Win32Handle) -> bool {
        self.handles
            .get(&handle.raw)
            .is_some_and(|e| e.alive && e.handle == handle)
    }

    /// Count of currently live handles across all kinds.
    pub fn live_handle_count(&self) -> usize {
        self.handles.values().filter(|e| e.alive).count()
    }

    /// Count of currently live handles of a specific `HandleKind`.
    pub fn live_count_by_kind(&self, kind: HandleKind) -> usize {
        self.handles
            .values()
            .filter(|e| e.alive && e.handle.kind == kind)
            .count()
    }

    /// Returns all currently live handles in deterministic raw-value order.
    pub fn live_handles(&self) -> Vec<Win32Handle> {
        self.handles
            .values()
            .filter(|e| e.alive)
            .map(|e| e.handle)
            .collect()
    }

    fn alloc_handle(
        &mut self,
        kind: HandleKind,
        owner_hwnd: Option<Win32Handle>,
        tag: String,
    ) -> Win32Handle {
        let slot = self.next_slot;
        let gen_val = self.generation;
        self.next_slot = self.next_slot.wrapping_add(1);
        if self.next_slot == 0 {
            self.next_slot = 1;
            self.generation = (self.generation.wrapping_add(1)) & 0x0FFF;
            if self.generation == 0 {
                self.generation = 1;
            }
        }
        let handle = Win32Handle::from_parts(kind, slot, gen_val);
        let seq = self.next_seq;
        self.next_seq += 1;
        self.handles.insert(
            handle.raw,
            HandleEntry {
                handle,
                owner_hwnd,
                tag,
                alive: true,
                created_seq: seq,
                destroyed_seq: None,
            },
        );
        self.metrics.total_created += 1;
        handle
    }

    fn mark_destroyed(&mut self, handle: Win32Handle) -> Result<(), HandleError> {
        let entry = self
            .handles
            .get_mut(&handle.raw)
            .ok_or(HandleError::InvalidHandle(handle))?;
        if entry.handle.kind != handle.kind {
            return Err(HandleError::WrongHandleKind {
                handle,
                expected: entry.handle.kind,
            });
        }
        if !entry.alive {
            return Err(HandleError::AlreadyDestroyed(handle));
        }
        entry.alive = false;
        entry.destroyed_seq = Some(self.next_seq);
        self.next_seq += 1;
        self.metrics.total_destroyed += 1;
        Ok(())
    }

    fn push_event(&mut self, kind: DrawCallKind) {
        let seq = self.next_seq;
        self.next_seq += 1;
        self.draw_calls.push(DrawCallEvent { seq, kind });
    }

    fn require_live_kind(
        &self,
        handle: Win32Handle,
        expected: HandleKind,
    ) -> Result<(), HandleError> {
        if handle.kind != expected {
            return Err(HandleError::WrongHandleKind { handle, expected });
        }
        match self.handles.get(&handle.raw) {
            Some(entry) if entry.alive && entry.handle == handle => Ok(()),
            Some(_) => Err(HandleError::AlreadyDestroyed(handle)),
            None => Err(HandleError::InvalidHandle(handle)),
        }
    }

    /// Creates a new GDI or USER non-window object handle and optionally binds
    /// its lifetime to an owning `HWND` for cascading destruction.
    pub fn create_object(
        &mut self,
        kind: HandleKind,
        owner_hwnd: Option<Win32Handle>,
        tag: &str,
    ) -> Result<Win32Handle, HandleError> {
        if kind == HandleKind::Hwnd || kind == HandleKind::Hdc || kind == HandleKind::Htheme {
            return Err(HandleError::WrongHandleKind {
                handle: Win32Handle::from_parts(kind, 1, 1),
                expected: HandleKind::Hfont,
            });
        }
        if let Some(owner) = owner_hwnd {
            self.require_live_kind(owner, HandleKind::Hwnd)?;
        }
        let handle = self.alloc_handle(kind, owner_hwnd, tag.to_string());
        if let Some(owner) = owner_hwnd {
            if let Some(win) = self.windows.get_mut(&owner.raw) {
                win.owned_handles.push(handle);
            }
        }
        self.push_event(DrawCallKind::CreateObject {
            handle,
            owner_hwnd,
            tag: tag.to_string(),
        });
        Ok(handle)
    }

    /// Destroys a GDI or USER non-window object handle.
    pub fn delete_object(&mut self, handle: Win32Handle) -> Result<(), HandleError> {
        if handle.kind == HandleKind::Hwnd
            || handle.kind == HandleKind::Hdc
            || handle.kind == HandleKind::Htheme
        {
            return Err(HandleError::WrongHandleKind {
                handle,
                expected: HandleKind::Hfont,
            });
        }
        let owner_hwnd = self
            .handles
            .get(&handle.raw)
            .ok_or(HandleError::InvalidHandle(handle))?
            .owner_hwnd;
        self.mark_destroyed(handle)?;
        if let Some(owner) = owner_hwnd {
            if let Some(win) = self.windows.get_mut(&owner.raw) {
                win.owned_handles.retain(|h| *h != handle);
                if win.menu == Some(handle) {
                    win.menu = None;
                }
            }
        }
        self.push_event(DrawCallKind::DeleteObject { handle });
        Ok(())
    }

    /// Win32 `CreateWindowEx` equivalent. Registers the `HWND`, wires the
    /// parent-child tree, and inserts top-level windows into Z-order.
    pub fn create_window(&mut self, params: WindowCreateParams) -> Result<Win32Handle, HandleError> {
        if params.class_name.is_empty() {
            return Err(HandleError::EmptyClassName);
        }
        if let Some(parent) = params.parent {
            self.require_live_kind(parent, HandleKind::Hwnd)
                .map_err(|_| HandleError::InvalidParent(parent))?;
        }
        if let Some(owner) = params.owner {
            self.require_live_kind(owner, HandleKind::Hwnd)?;
        }
        if let Some(menu) = params.menu {
            self.require_live_kind(menu, HandleKind::Hmenu)?;
        }

        let hwnd = self.alloc_handle(HandleKind::Hwnd, params.parent, params.class_name.clone());
        let visible = (params.style & WS_VISIBLE) != 0;
        let maximized = (params.style & WS_MAXIMIZE) != 0;
        let minimized = (params.style & WS_MINIMIZE) != 0;

        let mut owned_handles = Vec::new();
        if let Some(menu) = params.menu {
            if let Some(entry) = self.handles.get_mut(&menu.raw) {
                entry.owner_hwnd = Some(hwnd);
            }
            owned_handles.push(menu);
        }

        let record = WindowRecord {
            hwnd,
            class_name: params.class_name.clone(),
            title: params.title,
            style: params.style,
            ex_style: params.ex_style,
            parent: params.parent,
            owner: params.owner,
            children: Vec::new(),
            rect: params.rect,
            restore_rect: params.rect,
            visible,
            maximized,
            minimized,
            menu: params.menu,
            owned_handles,
            active_themes: Vec::new(),
            active_paint_dc: None,
        };
        self.windows.insert(hwnd.raw, record);

        if let Some(parent) = params.parent {
            if let Some(parent_rec) = self.windows.get_mut(&parent.raw) {
                parent_rec.children.push(hwnd);
            }
        } else {
            self.z_order.push(hwnd);
        }

        self.push_event(DrawCallKind::CreateWindow {
            hwnd,
            class_name: params.class_name,
            style: params.style,
            ex_style: params.ex_style,
            parent: params.parent,
        });
        Ok(hwnd)
    }

    /// Win32 `ShowWindow` equivalent. Updates visibility, maximize/minimize
    /// flags, style bits, and Z-order.
    pub fn show_window(&mut self, hwnd: Win32Handle, cmd: ShowCmd) -> Result<bool, HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        let (was_visible, visible, maximized, minimized, is_top_level) = {
            let win = self
                .windows
                .get_mut(&hwnd.raw)
                .ok_or(HandleError::InvalidHandle(hwnd))?;
            let was_visible = win.visible;
            match cmd {
                ShowCmd::SwHide => {
                    win.visible = false;
                    win.style &= !WS_VISIBLE;
                }
                ShowCmd::SwShowNormal | ShowCmd::SwRestore => {
                    win.visible = true;
                    win.maximized = false;
                    win.minimized = false;
                    win.style = (win.style | WS_VISIBLE) & !(WS_MAXIMIZE | WS_MINIMIZE);
                    win.rect = win.restore_rect;
                }
                ShowCmd::SwShowMinimized | ShowCmd::SwMinimize => {
                    win.visible = true;
                    win.minimized = true;
                    win.maximized = false;
                    win.style = (win.style | WS_VISIBLE | WS_MINIMIZE) & !WS_MAXIMIZE;
                }
                ShowCmd::SwShowMaximized => {
                    win.visible = true;
                    win.maximized = true;
                    win.minimized = false;
                    win.style = (win.style | WS_VISIBLE | WS_MAXIMIZE) & !WS_MINIMIZE;
                }
                ShowCmd::SwShow | ShowCmd::SwShowNoActivate => {
                    win.visible = true;
                    win.style |= WS_VISIBLE;
                }
            }
            (
                was_visible,
                win.visible,
                win.maximized,
                win.minimized,
                win.parent.is_none(),
            )
        };

        if visible && is_top_level && cmd != ShowCmd::SwShowNoActivate {
            self.bring_to_front(hwnd);
        }

        self.push_event(DrawCallKind::ShowWindow {
            hwnd,
            cmd,
            visible,
            maximized,
            minimized,
        });
        Ok(was_visible)
    }

    fn bring_to_front(&mut self, hwnd: Win32Handle) {
        if let Some(pos) = self.z_order.iter().position(|h| *h == hwnd) {
            self.z_order.remove(pos);
            self.z_order.push(hwnd);
        }
    }

    /// Win32 `SetFocus` equivalent. Moves keyboard focus and brings top-level
    /// windows to the front of Z-order.
    pub fn set_focus(
        &mut self,
        hwnd: Option<Win32Handle>,
    ) -> Result<Option<Win32Handle>, HandleError> {
        if let Some(target) = hwnd {
            self.require_live_kind(target, HandleKind::Hwnd)?;
            let is_top_level = self
                .windows
                .get(&target.raw)
                .is_some_and(|w| w.parent.is_none());
            if is_top_level {
                self.bring_to_front(target);
            }
        }
        let prev = self.focused_hwnd;
        self.focused_hwnd = hwnd;
        self.push_event(DrawCallKind::SetFocus {
            prev_hwnd: prev,
            new_hwnd: hwnd,
        });
        Ok(prev)
    }

    /// Maximizes a window into `work_area`, preserving `restore_rect` and
    /// setting `WS_MAXIMIZE`.
    pub fn maximize_window(
        &mut self,
        hwnd: Win32Handle,
        work_area: Rect,
    ) -> Result<Rect, HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        let old_rect = {
            let win = self
                .windows
                .get_mut(&hwnd.raw)
                .ok_or(HandleError::InvalidHandle(hwnd))?;
            let old = win.rect;
            if !win.maximized {
                win.restore_rect = old;
            }
            win.rect = work_area;
            win.maximized = true;
            win.minimized = false;
            win.visible = true;
            win.style = (win.style | WS_VISIBLE | WS_MAXIMIZE) & !WS_MINIMIZE;
            old
        };
        self.bring_to_front(hwnd);
        self.push_event(DrawCallKind::Maximize {
            hwnd,
            old_rect,
            new_rect: work_area,
        });
        Ok(work_area)
    }

    /// Performs maximized titlebar tear-off restore: clears `WS_MAXIMIZE` and
    /// positions the restored rectangle proportionally around `(drag_x, drag_y)`.
    pub fn tear_off_restore(
        &mut self,
        hwnd: Win32Handle,
        drag_x: i32,
        drag_y: i32,
        screen_width: i32,
    ) -> Result<Rect, HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        let restored = {
            let win = self
                .windows
                .get_mut(&hwnd.raw)
                .ok_or(HandleError::InvalidHandle(hwnd))?;
            if !win.maximized {
                return Err(HandleError::WindowNotMaximized(hwnd));
            }
            let rw = win.restore_rect.width().max(160);
            let rh = win.restore_rect.height().max(120);
            let sw = screen_width.max(1);
            let anchor_offset = ((drag_x as i64) * (rw as i64) / (sw as i64)) as i32;
            let left = drag_x - anchor_offset;
            let top = drag_y.max(0);
            let new_rect = Rect::new(left, top, left + rw, top + rh);
            win.maximized = false;
            win.style &= !WS_MAXIMIZE;
            win.rect = new_rect;
            win.restore_rect = new_rect;
            new_rect
        };
        self.push_event(DrawCallKind::TearOffRestore {
            hwnd,
            drag_x,
            drag_y,
            restored_rect: restored,
        });
        Ok(restored)
    }

    /// Opens a Win32 popup menu (`HMENU` + `#32768` topmost popup `HWND`).
    /// On UxTheme editions, opens the `"Menu"` `HTHEME` handle on the popup.
    pub fn open_menu(
        &mut self,
        owner_hwnd: Win32Handle,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> Result<(Win32Handle, Win32Handle), HandleError> {
        self.require_live_kind(owner_hwnd, HandleKind::Hwnd)?;
        let hmenu = self.alloc_handle(HandleKind::Hmenu, None, "PopupMenu".to_string());
        let menu_params = WindowCreateParams {
            class_name: CLASS_MENU_POPUP.to_string(),
            title: String::new(),
            style: WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_BORDER,
            ex_style: WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            rect: Rect::new(x, y, x + width, y + height),
            parent: None,
            owner: Some(owner_hwnd),
            menu: Some(hmenu),
        };
        let menu_hwnd = self.create_window(menu_params)?;
        let prev_focus = self.focused_hwnd;
        let theme = if self.edition.uses_uxtheme() {
            Some(self.open_theme_data(menu_hwnd, "Menu")?)
        } else {
            None
        };
        self.active_menu = Some(menu_hwnd);
        self.active_menus.insert(
            menu_hwnd.raw,
            MenuSession {
                menu_hwnd,
                hmenu,
                owner_hwnd,
                prev_focus,
                theme,
            },
        );
        self.push_event(DrawCallKind::OpenMenu {
            menu_hwnd,
            hmenu,
            owner_hwnd,
            x,
            y,
        });
        Ok((menu_hwnd, hmenu))
    }

    /// Closes an active `#32768` popup menu, releasing its `HTHEME`, `HMENU`,
    /// and popup `HWND`, and restoring focus to the previous window.
    pub fn close_menu(&mut self, menu_hwnd: Win32Handle) -> Result<(), HandleError> {
        let session = self
            .active_menus
            .remove(&menu_hwnd.raw)
            .ok_or(HandleError::MenuNotOpen(menu_hwnd))?;
        if let Some(htheme) = session.theme {
            if self.is_alive(htheme) {
                self.close_theme_data(htheme)?;
            }
        }
        if self.active_menu == Some(menu_hwnd) {
            self.active_menu = None;
        }
        self.push_event(DrawCallKind::CloseMenu {
            menu_hwnd,
            hmenu: session.hmenu,
            owner_hwnd: session.owner_hwnd,
        });
        let _ = self.destroy_window(menu_hwnd)?;
        if let Some(prev) = session.prev_focus {
            if self.is_alive(prev) {
                let _ = self.set_focus(Some(prev))?;
            }
        }
        Ok(())
    }

    /// Win32 `BeginPaint` equivalent. Acquires an `HDC` bound to `hwnd`.
    pub fn begin_paint(&mut self, hwnd: Win32Handle) -> Result<Win32Handle, HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        let paint_rect = {
            let win = self
                .windows
                .get(&hwnd.raw)
                .ok_or(HandleError::InvalidHandle(hwnd))?;
            if win.active_paint_dc.is_some() {
                return Err(HandleError::PaintAlreadyActive(hwnd));
            }
            win.rect
        };
        let hdc = self.alloc_handle(HandleKind::Hdc, Some(hwnd), "PaintDC".to_string());
        if let Some(win) = self.windows.get_mut(&hwnd.raw) {
            win.active_paint_dc = Some(hdc);
        }
        self.active_dcs.insert(
            hdc.raw,
            DeviceContextRecord {
                hdc,
                hwnd,
                paint_rect,
                selected_font: None,
                selected_brush: None,
                selected_pen: None,
                selected_bitmap: None,
                selected_rgn: None,
            },
        );
        self.metrics.begin_paint_count += 1;
        self.push_event(DrawCallKind::BeginPaint {
            hwnd,
            hdc,
            paint_rect,
        });
        Ok(hdc)
    }

    /// Win32 `SelectObject` equivalent. Validates that `hdc` and `object` are
    /// both live and updates the selected slot on the `HDC`.
    pub fn select_object(
        &mut self,
        hdc: Win32Handle,
        object: Win32Handle,
    ) -> Result<Option<Win32Handle>, HandleError> {
        self.require_live_kind(hdc, HandleKind::Hdc)?;
        if !object.kind.is_gdi_selectable() {
            return Err(HandleError::WrongHandleKind {
                handle: object,
                expected: HandleKind::Hfont,
            });
        }
        if !self.is_alive(object) {
            return Err(HandleError::InvalidHandle(object));
        }
        let dc = self
            .active_dcs
            .get_mut(&hdc.raw)
            .ok_or(HandleError::InvalidHandle(hdc))?;
        let prev = match object.kind {
            HandleKind::Hfont => core::mem::replace(&mut dc.selected_font, Some(object)),
            HandleKind::Hbrush => core::mem::replace(&mut dc.selected_brush, Some(object)),
            HandleKind::Hpen => core::mem::replace(&mut dc.selected_pen, Some(object)),
            HandleKind::Hbitmap => core::mem::replace(&mut dc.selected_bitmap, Some(object)),
            HandleKind::Hrgn => core::mem::replace(&mut dc.selected_rgn, Some(object)),
            _ => None,
        };
        self.push_event(DrawCallKind::SelectObject {
            hdc,
            object,
            prev_object: prev,
        });
        Ok(prev)
    }

    /// Emits a validated draw-call sequence (`FillRect`, `DrawFrame`,
    /// `DrawText`) against an active `BeginPaint` `HDC`.
    pub fn emit_paint_draw_calls(
        &mut self,
        hwnd: Win32Handle,
        hdc: Win32Handle,
        font: Option<Win32Handle>,
        brush: Option<Win32Handle>,
        theme: Option<Win32Handle>,
        text: &str,
    ) -> Result<(), HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        self.require_live_kind(hdc, HandleKind::Hdc)?;
        let (class_name, paint_rect) = {
            let win = self
                .windows
                .get(&hwnd.raw)
                .ok_or(HandleError::InvalidHandle(hwnd))?;
            if win.active_paint_dc != Some(hdc) {
                return Err(HandleError::HdcMismatch {
                    hwnd,
                    expected: win.active_paint_dc,
                    actual: hdc,
                });
            }
            (win.class_name.clone(), win.rect)
        };
        if let Some(hbrush) = brush {
            let _ = self.select_object(hdc, hbrush)?;
        }
        if let Some(hfont) = font {
            let _ = self.select_object(hdc, hfont)?;
        }
        if let Some(htheme) = theme {
            self.require_live_kind(htheme, HandleKind::Htheme)?;
        }

        self.push_event(DrawCallKind::FillRect {
            hwnd,
            hdc,
            brush,
            rect: paint_rect,
        });
        self.push_event(DrawCallKind::DrawFrame {
            hwnd,
            hdc,
            edition: self.edition,
            class_name,
            theme,
        });
        self.push_event(DrawCallKind::DrawText {
            hwnd,
            hdc,
            font,
            text: text.to_string(),
        });
        Ok(())
    }

    /// Win32 `EndPaint` equivalent. Releases the `HDC` acquired by `BeginPaint`.
    pub fn end_paint(&mut self, hwnd: Win32Handle, hdc: Win32Handle) -> Result<(), HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        self.require_live_kind(hdc, HandleKind::Hdc)?;
        {
            let win = self
                .windows
                .get_mut(&hwnd.raw)
                .ok_or(HandleError::InvalidHandle(hwnd))?;
            match win.active_paint_dc {
                Some(active) if active == hdc => {
                    win.active_paint_dc = None;
                }
                other => {
                    return Err(HandleError::HdcMismatch {
                        hwnd,
                        expected: other,
                        actual: hdc,
                    });
                }
            }
        }
        self.active_dcs.remove(&hdc.raw);
        self.mark_destroyed(hdc)?;
        self.metrics.end_paint_count += 1;
        self.push_event(DrawCallKind::EndPaint { hwnd, hdc });
        Ok(())
    }

    /// UxTheme `OpenThemeData` equivalent. Allocates an `HTHEME` bound to `hwnd`.
    pub fn open_theme_data(
        &mut self,
        hwnd: Win32Handle,
        class_list: &str,
    ) -> Result<Win32Handle, HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        let htheme = self.alloc_handle(HandleKind::Htheme, Some(hwnd), class_list.to_string());
        if let Some(win) = self.windows.get_mut(&hwnd.raw) {
            win.active_themes.push(htheme);
        }
        self.active_themes.insert(
            htheme.raw,
            ThemeRecord {
                htheme,
                hwnd,
                class_list: class_list.to_string(),
            },
        );
        self.metrics.open_theme_count += 1;
        self.push_event(DrawCallKind::OpenThemeData {
            hwnd,
            htheme,
            class_list: class_list.to_string(),
        });
        Ok(htheme)
    }

    /// UxTheme `CloseThemeData` equivalent. Releases an `HTHEME` handle.
    pub fn close_theme_data(&mut self, htheme: Win32Handle) -> Result<(), HandleError> {
        self.require_live_kind(htheme, HandleKind::Htheme)?;
        let record = self
            .active_themes
            .remove(&htheme.raw)
            .ok_or(HandleError::ThemeNotFound(htheme))?;
        if let Some(win) = self.windows.get_mut(&record.hwnd.raw) {
            win.active_themes.retain(|t| *t != htheme);
        }
        self.mark_destroyed(htheme)?;
        self.metrics.close_theme_count += 1;
        self.push_event(DrawCallKind::CloseThemeData {
            hwnd: record.hwnd,
            htheme,
        });
        Ok(())
    }

    /// Win32 `DestroyWindow` equivalent. Recursively destroys all child windows
    /// bottom-up, destroys any owned GDI/USER handles, and reclaims any
    /// unclosed `HDC` or `HTHEME` handles while accounting for leaks in metrics.
    pub fn destroy_window(&mut self, hwnd: Win32Handle) -> Result<DestroyStats, HandleError> {
        self.require_live_kind(hwnd, HandleKind::Hwnd)?;
        let mut stats = DestroyStats {
            windows_destroyed: 0,
            owned_handles_destroyed: 0,
            unclosed_hdcs_reclaimed: 0,
            unclosed_themes_reclaimed: 0,
        };
        self.destroy_window_recursive(hwnd, &mut stats)?;
        Ok(stats)
    }

    fn destroy_window_recursive(
        &mut self,
        hwnd: Win32Handle,
        stats: &mut DestroyStats,
    ) -> Result<(), HandleError> {
        let children = self
            .windows
            .get(&hwnd.raw)
            .ok_or(HandleError::InvalidHandle(hwnd))?
            .children
            .clone();

        for child in children {
            if self.is_alive(child) {
                self.destroy_window_recursive(child, stats)?;
            }
        }

        // Detach from parent's child list.
        let record = self
            .windows
            .remove(&hwnd.raw)
            .ok_or(HandleError::InvalidHandle(hwnd))?;
        if let Some(parent) = record.parent {
            if let Some(parent_rec) = self.windows.get_mut(&parent.raw) {
                parent_rec.children.retain(|c| *c != hwnd);
            }
        }

        // Remove from Z-order and clear focus if this window held it.
        self.z_order.retain(|h| *h != hwnd);
        if self.focused_hwnd == Some(hwnd) {
            self.focused_hwnd = record.parent.filter(|p| self.is_alive(*p));
        }
        if self.active_menu == Some(hwnd) {
            self.active_menu = None;
        }
        self.active_menus.remove(&hwnd.raw);

        let mut cascaded: u32 = 0;

        // Reclaim any unclosed paint HDC (counted as a leak reclaim).
        if let Some(hdc) = record.active_paint_dc {
            if self.is_alive(hdc) {
                self.active_dcs.remove(&hdc.raw);
                let _ = self.mark_destroyed(hdc);
                stats.unclosed_hdcs_reclaimed += 1;
                self.metrics.unclosed_hdc_reclaims += 1;
                cascaded += 1;
            }
        }

        // Reclaim any unclosed HTHEME handles (counted as a leak reclaim).
        for htheme in record.active_themes {
            if self.is_alive(htheme) {
                self.active_themes.remove(&htheme.raw);
                let _ = self.mark_destroyed(htheme);
                stats.unclosed_themes_reclaimed += 1;
                self.metrics.unclosed_theme_reclaims += 1;
                cascaded += 1;
            }
        }

        // Cascade-destroy all owned GDI/USER handles (fonts, brushes, pens,
        // icons, cursors, menus, bitmaps, regions).
        for owned in record.owned_handles {
            if self.is_alive(owned) {
                let _ = self.mark_destroyed(owned);
                stats.owned_handles_destroyed += 1;
                cascaded += 1;
            }
        }

        self.mark_destroyed(hwnd)?;
        stats.windows_destroyed += 1;
        self.push_event(DrawCallKind::DestroyWindow {
            hwnd,
            class_name: record.class_name,
            cascaded_handles: cascaded,
        });
        Ok(())
    }

    /// Computes a deterministic FNV-1a 64-bit hash covering all live handles,
    /// Z-order, focus, window styles/rects, and active themes.
    pub fn state_hash(&self) -> u64 {
        let mut h: u64 = 0xCBF2_9CE4_8422_2325;
        let mix = |acc: &mut u64, bytes: &[u8]| {
            for &b in bytes {
                *acc ^= b as u64;
                *acc = acc.wrapping_mul(0x0000_0100_0000_01B3);
            }
        };

        mix(&mut h, &(self.edition as u32).to_le_bytes());
        mix(&mut h, &self.next_slot.to_le_bytes());
        mix(&mut h, &self.generation.to_le_bytes());
        mix(
            &mut h,
            &self.focused_hwnd.map_or(0u32, |f| f.raw).to_le_bytes(),
        );
        mix(
            &mut h,
            &self.active_menu.map_or(0u32, |m| m.raw).to_le_bytes(),
        );

        for z in &self.z_order {
            mix(&mut h, &z.raw.to_le_bytes());
        }
        for entry in self.handles.values() {
            mix(&mut h, &entry.handle.raw.to_le_bytes());
            mix(&mut h, &[u8::from(entry.alive)]);
        }
        for win in self.windows.values() {
            mix(&mut h, &win.hwnd.raw.to_le_bytes());
            mix(&mut h, win.class_name.as_bytes());
            mix(&mut h, &win.style.to_le_bytes());
            mix(&mut h, &win.ex_style.to_le_bytes());
            mix(&mut h, &win.rect.left.to_le_bytes());
            mix(&mut h, &win.rect.top.to_le_bytes());
            mix(&mut h, &win.rect.right.to_le_bytes());
            mix(&mut h, &win.rect.bottom.to_le_bytes());
        }
        for theme in self.active_themes.values() {
            mix(&mut h, &theme.htheme.raw.to_le_bytes());
            mix(&mut h, &theme.hwnd.raw.to_le_bytes());
            mix(&mut h, theme.class_list.as_bytes());
        }
        h
    }

    /// Captures a complete, deterministic snapshot of the handle table.
    pub fn snapshot_handles(&self) -> HandleTableSnapshot {
        HandleTableSnapshot {
            edition: self.edition,
            next_seq: self.next_seq,
            next_slot: self.next_slot,
            generation: self.generation,
            z_order: self.z_order.clone(),
            focused_hwnd: self.focused_hwnd,
            active_menu: self.active_menu,
            handles: self.handles.clone(),
            windows: self.windows.clone(),
            active_dcs: self.active_dcs.clone(),
            active_themes: self.active_themes.clone(),
            active_menus: self.active_menus.clone(),
            metrics: self.metrics,
            draw_calls: self.draw_calls.clone(),
            state_hash: self.state_hash(),
        }
    }

    /// Restores the handle table to an exact previously captured snapshot.
    pub fn restore_handles(&mut self, snapshot: &HandleTableSnapshot) {
        self.edition = snapshot.edition;
        self.next_seq = snapshot.next_seq;
        self.next_slot = snapshot.next_slot;
        self.generation = snapshot.generation;
        self.z_order = snapshot.z_order.clone();
        self.focused_hwnd = snapshot.focused_hwnd;
        self.active_menu = snapshot.active_menu;
        self.handles = snapshot.handles.clone();
        self.windows = snapshot.windows.clone();
        self.active_dcs = snapshot.active_dcs.clone();
        self.active_themes = snapshot.active_themes.clone();
        self.active_menus = snapshot.active_menus.clone();
        self.metrics = snapshot.metrics;
        self.draw_calls = snapshot.draw_calls.clone();
    }
}

// ============================================================================
// Desktop Shell Hierarchy Builder
// ============================================================================

/// Handles produced when constructing the authentic Windows desktop shell tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopShellHandles {
    pub progman: Win32Handle,
    pub shelldll_defview: Win32Handle,
    pub sys_listview32: Win32Handle,
    pub shell_tray_wnd: Option<Win32Handle>,
    pub start_button: Option<Win32Handle>,
    pub rebar_window32: Option<Win32Handle>,
    pub ms_task_sw: Option<Win32Handle>,
    pub ms_task_list: Option<Win32Handle>,
    pub tray_notify_wnd: Option<Win32Handle>,
    pub tray_clock: Option<Win32Handle>,
    pub tooltips: Win32Handle,
    pub shell_themes: Vec<Win32Handle>,
}

/// Builds the authentic desktop shell `HWND` parent-child hierarchy for an
/// edition:
/// - `Progman -> SHELLDLL_DefView -> SysListView32`
/// - On Win95..Win11: `Shell_TrayWnd -> Button(Start) + ReBarWindow32 ->
///   MSTaskSwWClass -> MSTaskListWClass + TrayNotifyWnd -> TrayClockWClass`
/// - `tooltips_class32` tooltip host
/// - UxTheme `HTHEME` handles on XP..Win11.
pub fn build_desktop_shell(
    table: &mut Win32HandleTable,
    screen_w: i32,
    screen_h: i32,
) -> Result<DesktopShellHandles, HandleError> {
    let edition = table.edition();
    let tb_h = edition.taskbar_height();
    let work_h = screen_h - tb_h;
    let dwm_ex = if edition.uses_dwm() {
        WS_EX_COMPOSITED
    } else {
        0
    };

    // 1. Desktop background host tree: Progman -> SHELLDLL_DefView -> SysListView32
    let progman = table.create_window(WindowCreateParams::new(
        CLASS_PROGMAN,
        "Program Manager",
        WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
        WS_EX_TOOLWINDOW,
        Rect::new(0, 0, screen_w, work_h),
    ))?;
    let shelldll_defview = table.create_window(
        WindowCreateParams::new(
            CLASS_SHELLDLL_DEFVIEW,
            "",
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
            0,
            Rect::new(0, 0, screen_w, work_h),
        )
        .with_parent(progman),
    )?;
    let sys_listview32 = table.create_window(
        WindowCreateParams::new(
            CLASS_SYS_LISTVIEW32,
            "FolderView",
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            0,
            Rect::new(0, 0, screen_w, work_h),
        )
        .with_parent(shelldll_defview),
    )?;

    let mut shell_themes = Vec::new();
    if edition.uses_uxtheme() {
        shell_themes.push(table.open_theme_data(sys_listview32, "ListView")?);
    }

    // 2. Taskbar hierarchy (Win95 through Win11):
    //    Shell_TrayWnd -> Button("Start")
    //                  -> ReBarWindow32 -> MSTaskSwWClass -> MSTaskListWClass
    //                  -> TrayNotifyWnd -> TrayClockWClass
    let (
        shell_tray_wnd,
        start_button,
        rebar_window32,
        ms_task_sw,
        ms_task_list,
        tray_notify_wnd,
        tray_clock,
    ) = if edition.has_taskbar() {
        let tray = table.create_window(WindowCreateParams::new(
            CLASS_SHELL_TRAY_WND,
            "",
            WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | dwm_ex,
            Rect::new(0, work_h, screen_w, screen_h),
        ))?;
        let start = table.create_window(
            WindowCreateParams::new(
                CLASS_BUTTON,
                "Start",
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                Rect::new(0, 0, 54, tb_h),
            )
            .with_parent(tray),
        )?;
        let rebar = table.create_window(
            WindowCreateParams::new(
                CLASS_REBAR_WINDOW32,
                "",
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                0,
                Rect::new(58, 0, screen_w - 120, tb_h),
            )
            .with_parent(tray),
        )?;
        let task_sw = table.create_window(
            WindowCreateParams::new(
                CLASS_MS_TASK_SW,
                "Running Applications",
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                0,
                Rect::new(0, 0, screen_w - 180, tb_h),
            )
            .with_parent(rebar),
        )?;
        let task_list = table.create_window(
            WindowCreateParams::new(
                CLASS_MS_TASK_LIST,
                "Running Applications",
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                Rect::new(0, 0, screen_w - 180, tb_h),
            )
            .with_parent(task_sw),
        )?;
        let notify = table.create_window(
            WindowCreateParams::new(
                CLASS_TRAY_NOTIFY_WND,
                "",
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                0,
                Rect::new(screen_w - 116, 0, screen_w, tb_h),
            )
            .with_parent(tray),
        )?;
        let clock = table.create_window(
            WindowCreateParams::new(
                CLASS_TRAY_CLOCK,
                "12:00 PM",
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                Rect::new(40, 0, 116, tb_h),
            )
            .with_parent(notify),
        )?;

        if edition.uses_uxtheme() {
            shell_themes.push(table.open_theme_data(tray, "TaskBar")?);
            shell_themes.push(table.open_theme_data(start, "StartPanel")?);
            shell_themes.push(table.open_theme_data(notify, "TrayNotify")?);
            shell_themes.push(table.open_theme_data(clock, "Clock")?);
        }

        (
            Some(tray),
            Some(start),
            Some(rebar),
            Some(task_sw),
            Some(task_list),
            Some(notify),
            Some(clock),
        )
    } else {
        (None, None, None, None, None, None, None)
    };

    // 3. Global tooltip host window.
    let tooltips = table.create_window(WindowCreateParams::new(
        CLASS_TOOLTIPS,
        "",
        WS_POPUP | WS_CLIPSIBLINGS,
        WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
        Rect::new(0, 0, 0, 0),
    ))?;
    if edition.uses_uxtheme() {
        shell_themes.push(table.open_theme_data(tooltips, "Tooltip")?);
    }

    Ok(DesktopShellHandles {
        progman,
        shelldll_defview,
        sys_listview32,
        shell_tray_wnd,
        start_button,
        rebar_window32,
        ms_task_sw,
        ms_task_list,
        tray_notify_wnd,
        tray_clock,
        tooltips,
        shell_themes,
    })
}

/// Cleanly tears down all desktop shell handles, closing `HTHEME` handles
/// explicitly before destroying root `HWND`s.
pub fn destroy_desktop_shell(
    table: &mut Win32HandleTable,
    shell: &DesktopShellHandles,
) -> Result<(), HandleError> {
    for &htheme in &shell.shell_themes {
        if table.is_alive(htheme) {
            table.close_theme_data(htheme)?;
        }
    }
    if let Some(tray) = shell.shell_tray_wnd {
        if table.is_alive(tray) {
            let _ = table.destroy_window(tray)?;
        }
    }
    if table.is_alive(shell.tooltips) {
        let _ = table.destroy_window(shell.tooltips)?;
    }
    if table.is_alive(shell.progman) {
        let _ = table.destroy_window(shell.progman)?;
    }
    Ok(())
}

// ============================================================================
// State-Transition Parity Assertions
// ============================================================================

/// Specification for an application window exercised during parity auditing.
#[derive(Debug, Clone, Copy)]
struct AppWindowSpec {
    class_name: &'static str,
    title: &'static str,
    style: u32,
    ex_style: u32,
    theme_class: &'static str,
    can_maximize: bool,
}

const APP_SPECS: [AppWindowSpec; 7] = [
    AppWindowSpec {
        class_name: CLASS_CABINET_WCLASS,
        title: "Documents",
        style: WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
        ex_style: WS_EX_WINDOWEDGE | WS_EX_APPWINDOW,
        theme_class: "Explorer",
        can_maximize: true,
    },
    AppWindowSpec {
        class_name: CLASS_NOTEPAD,
        title: "Untitled - Notepad",
        style: WS_OVERLAPPEDWINDOW | WS_VSCROLL | WS_HSCROLL,
        ex_style: WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE,
        theme_class: "Edit",
        can_maximize: true,
    },
    AppWindowSpec {
        class_name: CLASS_CONSOLE_WINDOW,
        title: "Command Prompt",
        style: WS_OVERLAPPEDWINDOW | WS_VSCROLL,
        ex_style: WS_EX_WINDOWEDGE | WS_EX_APPWINDOW,
        theme_class: "Window",
        can_maximize: true,
    },
    AppWindowSpec {
        class_name: CLASS_SCI_CALC,
        title: "Calculator",
        style: WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
        ex_style: WS_EX_WINDOWEDGE,
        theme_class: "Button",
        can_maximize: false,
    },
    AppWindowSpec {
        class_name: CLASS_MSPAINT_APP,
        title: "untitled - Paint",
        style: WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
        ex_style: WS_EX_WINDOWEDGE | WS_EX_APPWINDOW,
        theme_class: "Window",
        can_maximize: true,
    },
    AppWindowSpec {
        class_name: CLASS_TASK_MANAGER,
        title: "Windows Task Manager",
        style: WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
        ex_style: WS_EX_WINDOWEDGE,
        theme_class: "Tab",
        can_maximize: true,
    },
    AppWindowSpec {
        class_name: CLASS_DIALOG,
        title: "Run",
        style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_DLGFRAME,
        ex_style: WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CONTEXTHELP | WS_EX_CONTROLPARENT,
        theme_class: "Window",
        can_maximize: false,
    },
];

/// Structured audit report returned by `audit_desktop_handle_parity`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParityAuditReport {
    pub edition: WindowsEdition,
    pub passed: bool,
    pub shell_tree_verified: bool,
    pub style_checks_passed: u32,
    pub draw_call_sequence_verified: bool,
    pub snapshot_restore_verified: bool,
    pub begin_paint_count: u64,
    pub end_paint_count: u64,
    pub open_theme_count: u64,
    pub close_theme_count: u64,
    pub leaked_handles_after_apps: usize,
    pub leaked_handles_after_teardown: usize,
    pub leaked_hdcs: u64,
    pub leaked_themes: u64,
    pub total_handles_created: u64,
    pub total_handles_destroyed: u64,
    pub violations: Vec<String>,
}

fn verify_parent_child(
    table: &Win32HandleTable,
    parent: Win32Handle,
    child: Win32Handle,
    expected_parent_class: &str,
    expected_child_class: &str,
    violations: &mut Vec<String>,
) {
    match (table.window(parent), table.window(child)) {
        (Some(p), Some(c)) => {
            if p.class_name != expected_parent_class {
                violations.push(format!(
                    "parent class mismatch: expected {}, got {}",
                    expected_parent_class, p.class_name
                ));
            }
            if c.class_name != expected_child_class {
                violations.push(format!(
                    "child class mismatch: expected {}, got {}",
                    expected_child_class, c.class_name
                ));
            }
            if c.parent != Some(parent) {
                violations.push(format!(
                    "child {} parent mismatch: expected {:?}, got {:?}",
                    expected_child_class,
                    Some(parent),
                    c.parent
                ));
            }
            if !p.children.contains(&child) {
                violations.push(format!(
                    "parent {} missing child {}",
                    expected_parent_class, expected_child_class
                ));
            }
        }
        _ => violations.push(format!(
            "missing window record for {} -> {}",
            expected_parent_class, expected_child_class
        )),
    }
}

/// Runs the full desktop shell, application lifecycle, draw-call sequence,
/// style-flag, handle-leak, and snapshot/restore parity audit for `edition`.
pub fn audit_desktop_handle_parity(edition: WindowsEdition) -> ParityAuditReport {
    let mut violations = Vec::new();
    let mut table = Win32HandleTable::new(edition);
    let screen_w = 1024;
    let screen_h = 768;
    let work_area = Rect::new(0, 0, screen_w, screen_h - edition.taskbar_height());

    let shell = match build_desktop_shell(&mut table, screen_w, screen_h) {
        Ok(s) => s,
        Err(e) => {
            violations.push(format!("build_desktop_shell failed: {:?}", e));
            return ParityAuditReport {
                edition,
                passed: false,
                shell_tree_verified: false,
                style_checks_passed: 0,
                draw_call_sequence_verified: false,
                snapshot_restore_verified: false,
                begin_paint_count: 0,
                end_paint_count: 0,
                open_theme_count: 0,
                close_theme_count: 0,
                leaked_handles_after_apps: table.live_handle_count(),
                leaked_handles_after_teardown: table.live_handle_count(),
                leaked_hdcs: 0,
                leaked_themes: 0,
                total_handles_created: table.metrics().total_created,
                total_handles_destroyed: table.metrics().total_destroyed,
                violations,
            };
        }
    };

    // 1. Verify exact parent-child shell HWND tree.
    let v_before_tree = violations.len();
    verify_parent_child(
        &table,
        shell.progman,
        shell.shelldll_defview,
        CLASS_PROGMAN,
        CLASS_SHELLDLL_DEFVIEW,
        &mut violations,
    );
    verify_parent_child(
        &table,
        shell.shelldll_defview,
        shell.sys_listview32,
        CLASS_SHELLDLL_DEFVIEW,
        CLASS_SYS_LISTVIEW32,
        &mut violations,
    );

    if edition.has_taskbar() {
        match (
            shell.shell_tray_wnd,
            shell.start_button,
            shell.rebar_window32,
            shell.ms_task_sw,
            shell.ms_task_list,
            shell.tray_notify_wnd,
            shell.tray_clock,
        ) {
            (
                Some(tray),
                Some(start),
                Some(rebar),
                Some(task_sw),
                Some(task_list),
                Some(notify),
                Some(clock),
            ) => {
                verify_parent_child(
                    &table,
                    tray,
                    start,
                    CLASS_SHELL_TRAY_WND,
                    CLASS_BUTTON,
                    &mut violations,
                );
                verify_parent_child(
                    &table,
                    tray,
                    rebar,
                    CLASS_SHELL_TRAY_WND,
                    CLASS_REBAR_WINDOW32,
                    &mut violations,
                );
                verify_parent_child(
                    &table,
                    rebar,
                    task_sw,
                    CLASS_REBAR_WINDOW32,
                    CLASS_MS_TASK_SW,
                    &mut violations,
                );
                verify_parent_child(
                    &table,
                    task_sw,
                    task_list,
                    CLASS_MS_TASK_SW,
                    CLASS_MS_TASK_LIST,
                    &mut violations,
                );
                verify_parent_child(
                    &table,
                    tray,
                    notify,
                    CLASS_SHELL_TRAY_WND,
                    CLASS_TRAY_NOTIFY_WND,
                    &mut violations,
                );
                verify_parent_child(
                    &table,
                    notify,
                    clock,
                    CLASS_TRAY_NOTIFY_WND,
                    CLASS_TRAY_CLOCK,
                    &mut violations,
                );
            }
            _ => violations.push("taskbar edition missing required taskbar child HWNDs".to_string()),
        }
    } else if shell.shell_tray_wnd.is_some() {
        violations.push("Win31 must not create Shell_TrayWnd".to_string());
    }
    let shell_tree_verified = violations.len() == v_before_tree;

    // 2. Paint the desktop shell and verify matched BeginPaint/EndPaint.
    if let Ok(hdc) = table.begin_paint(shell.sys_listview32) {
        let _ = table.emit_paint_draw_calls(
            shell.sys_listview32,
            hdc,
            None,
            None,
            shell.shell_themes.first().copied(),
            "Desktop",
        );
        if let Err(e) = table.end_paint(shell.sys_listview32, hdc) {
            violations.push(format!("desktop EndPaint failed: {:?}", e));
        }
    } else {
        violations.push("desktop BeginPaint failed".to_string());
    }
    if let Some(clock) = shell.tray_clock {
        if let Ok(hdc) = table.begin_paint(clock) {
            let _ = table.emit_paint_draw_calls(clock, hdc, None, None, None, "12:00 PM");
            if let Err(e) = table.end_paint(clock, hdc) {
                violations.push(format!("TrayClock EndPaint failed: {:?}", e));
            }
        }
    }

    let baseline_live = table.live_handle_count();
    let baseline_snapshot = table.snapshot_handles();

    // 3. Exercise every representative app class through:
    //    Create -> Show -> Maximize -> TearOffRestore -> MenuTrack -> Close
    let mut style_checks_passed: u32 = 0;
    let mut draw_call_sequence_verified = true;
    let mut mid_snapshot: Option<HandleTableSnapshot> = None;

    for (idx, spec) in APP_SPECS.iter().enumerate() {
        let trace_start = table.draw_calls().len();
        let ex_style = if edition.uses_dwm() {
            spec.ex_style | WS_EX_COMPOSITED
        } else {
            spec.ex_style
        };
        let initial_rect = Rect::new(
            60 + (idx as i32) * 16,
            40 + (idx as i32) * 14,
            640 + (idx as i32) * 16,
            460 + (idx as i32) * 14,
        );

        let hwnd = match table.create_window(WindowCreateParams::new(
            spec.class_name,
            spec.title,
            spec.style,
            ex_style,
            initial_rect,
        )) {
            Ok(h) => h,
            Err(e) => {
                violations.push(format!("create_window({}) failed: {:?}", spec.class_name, e));
                continue;
            }
        };

        // Attach owned GDI/USER resources (every HandleKind exercised).
        let hfont = table.create_object(HandleKind::Hfont, Some(hwnd), "MS Shell Dlg");
        let hbrush = table.create_object(HandleKind::Hbrush, Some(hwnd), "COLOR_WINDOW");
        let hpen = table.create_object(HandleKind::Hpen, Some(hwnd), "COLOR_WINDOWFRAME");
        let hicon = table.create_object(HandleKind::Hicon, Some(hwnd), "IDI_APPLICATION");
        let hcursor = table.create_object(HandleKind::Hcursor, Some(hwnd), "IDC_ARROW");
        let hbitmap = table.create_object(HandleKind::Hbitmap, Some(hwnd), "BackBuffer");
        let hrgn = table.create_object(HandleKind::Hrgn, Some(hwnd), "UpdateRgn");
        let (hfont, hbrush) = match (hfont, hbrush, hpen, hicon, hcursor, hbitmap, hrgn) {
            (Ok(f), Ok(b), Ok(_), Ok(_), Ok(_), Ok(_), Ok(_)) => (f, b),
            _ => {
                violations.push(format!(
                    "failed allocating GDI/USER resources for {}",
                    spec.class_name
                ));
                continue;
            }
        };

        let htheme = if edition.uses_uxtheme() {
            match table.open_theme_data(hwnd, spec.theme_class) {
                Ok(t) => Some(t),
                Err(e) => {
                    violations.push(format!("open_theme_data({}) failed: {:?}", spec.class_name, e));
                    None
                }
            }
        } else {
            None
        };

        // Verify exact initial style & ex_style flags.
        if let Some(rec) = table.window(hwnd) {
            if rec.style == spec.style && rec.ex_style == ex_style {
                style_checks_passed += 1;
            } else {
                violations.push(format!(
                    "{} style mismatch: expected ({:#x}, {:#x}), got ({:#x}, {:#x})",
                    spec.class_name, spec.style, ex_style, rec.style, rec.ex_style
                ));
            }
        }

        // Show + Focus + Paint.
        if let Err(e) = table.show_window(hwnd, ShowCmd::SwShowNormal) {
            violations.push(format!("show_window({}) failed: {:?}", spec.class_name, e));
        }
        if let Err(e) = table.set_focus(Some(hwnd)) {
            violations.push(format!("set_focus({}) failed: {:?}", spec.class_name, e));
        }
        if let Ok(hdc) = table.begin_paint(hwnd) {
            let _ = table.emit_paint_draw_calls(
                hwnd,
                hdc,
                Some(hfont),
                Some(hbrush),
                htheme,
                spec.title,
            );
            let _ = table.end_paint(hwnd, hdc);
        } else {
            violations.push(format!("begin_paint({}) failed", spec.class_name));
        }

        // Capture a mid-session snapshot on the first maximizable app.
        if idx == 0 {
            mid_snapshot = Some(table.snapshot_handles());
        }

        // Maximize -> TearOffRestore (for resizable/maximizable windows).
        if spec.can_maximize {
            if let Err(e) = table.maximize_window(hwnd, work_area) {
                violations.push(format!("maximize_window({}) failed: {:?}", spec.class_name, e));
            } else if let Some(rec) = table.window(hwnd) {
                if (rec.style & WS_MAXIMIZE) != 0 && rec.maximized {
                    style_checks_passed += 1;
                } else {
                    violations.push(format!(
                        "{} missing WS_MAXIMIZE after maximize",
                        spec.class_name
                    ));
                }
            }

            if let Ok(hdc) = table.begin_paint(hwnd) {
                let _ = table.emit_paint_draw_calls(
                    hwnd,
                    hdc,
                    Some(hfont),
                    Some(hbrush),
                    htheme,
                    spec.title,
                );
                let _ = table.end_paint(hwnd, hdc);
            }

            if let Err(e) = table.tear_off_restore(hwnd, 512, 24, screen_w) {
                violations.push(format!(
                    "tear_off_restore({}) failed: {:?}",
                    spec.class_name, e
                ));
            } else if let Some(rec) = table.window(hwnd) {
                if (rec.style & WS_MAXIMIZE) == 0 && !rec.maximized {
                    style_checks_passed += 1;
                } else {
                    violations.push(format!(
                        "{} retained WS_MAXIMIZE after tear_off_restore",
                        spec.class_name
                    ));
                }
            }
        }

        // MenuTrack: OpenMenu -> Paint #32768 -> CloseMenu.
        match table.open_menu(hwnd, 120, 80, 180, 220) {
            Ok((menu_hwnd, _hmenu)) => {
                if let Ok(mhdc) = table.begin_paint(menu_hwnd) {
                    let _ = table.emit_paint_draw_calls(menu_hwnd, mhdc, None, None, None, "File");
                    let _ = table.end_paint(menu_hwnd, mhdc);
                }
                if let Err(e) = table.close_menu(menu_hwnd) {
                    violations.push(format!("close_menu({}) failed: {:?}", spec.class_name, e));
                }
            }
            Err(e) => violations.push(format!("open_menu({}) failed: {:?}", spec.class_name, e)),
        }

        // Close: explicitly close HTHEME then destroy_window (cascades owned handles).
        if let Some(t) = htheme {
            if let Err(e) = table.close_theme_data(t) {
                violations.push(format!("close_theme_data({}) failed: {:?}", spec.class_name, e));
            }
        }
        if let Err(e) = table.destroy_window(hwnd) {
            violations.push(format!("destroy_window({}) failed: {:?}", spec.class_name, e));
        }

        // Verify the draw-call sequence for this window lifecycle.
        let slice = &table.draw_calls()[trace_start..];
        let has_create = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::CreateWindow { hwnd: h, .. } if h == hwnd));
        let has_show = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::ShowWindow { hwnd: h, .. } if h == hwnd));
        let has_begin = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::BeginPaint { hwnd: h, .. } if h == hwnd));
        let has_end = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::EndPaint { hwnd: h, .. } if h == hwnd));
        let has_menu_open = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::OpenMenu { owner_hwnd: h, .. } if h == hwnd));
        let has_menu_close = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::CloseMenu { owner_hwnd: h, .. } if h == hwnd));
        let has_destroy = slice
            .iter()
            .any(|e| matches!(e.kind, DrawCallKind::DestroyWindow { hwnd: h, .. } if h == hwnd));
        if !(has_create
            && has_show
            && has_begin
            && has_end
            && has_menu_open
            && has_menu_close
            && has_destroy)
        {
            draw_call_sequence_verified = false;
            violations.push(format!(
                "incomplete draw-call sequence for {}",
                spec.class_name
            ));
        }
    }

    let leaked_handles_after_apps = table.live_handle_count().saturating_sub(baseline_live);
    if leaked_handles_after_apps != 0 {
        violations.push(format!(
            "leaked {} handles after app lifecycles",
            leaked_handles_after_apps
        ));
    }

    // 4. Verify deterministic snapshot & restore (handle IDs, Z-order, focus, theme state).
    let mut snapshot_restore_verified = false;
    if let Some(ref snap) = mid_snapshot {
        table.restore_handles(snap);
        let restored_hash = table.state_hash();
        let same_z = table.z_order() == snap.z_order.as_slice();
        let same_focus = table.focused_hwnd() == snap.focused_hwnd;
        let same_themes = table.live_count_by_kind(HandleKind::Htheme)
            == snap
                .handles
                .values()
                .filter(|e| e.alive && e.handle.kind == HandleKind::Htheme)
                .count();
        snapshot_restore_verified =
            restored_hash == snap.state_hash && same_z && same_focus && same_themes;
        if !snapshot_restore_verified {
            violations.push("mid-session snapshot restore mismatch".to_string());
        }
    } else {
        violations.push("mid-session snapshot was not captured".to_string());
    }

    // Restore baseline shell snapshot and tear down the desktop cleanly.
    table.restore_handles(&baseline_snapshot);
    if table.state_hash() != baseline_snapshot.state_hash {
        snapshot_restore_verified = false;
        violations.push("baseline snapshot restore hash mismatch".to_string());
    }
    if let Err(e) = destroy_desktop_shell(&mut table, &shell) {
        violations.push(format!("destroy_desktop_shell failed: {:?}", e));
    }

    let metrics = table.metrics();
    let leaked_handles_after_teardown = table.live_handle_count();
    let leaked_hdcs =
        metrics.begin_paint_count.saturating_sub(metrics.end_paint_count) + metrics.unclosed_hdc_reclaims;
    let leaked_themes =
        metrics.open_theme_count.saturating_sub(metrics.close_theme_count) + metrics.unclosed_theme_reclaims;

    if leaked_handles_after_teardown != 0 {
        violations.push(format!(
            "leaked {} handles after full desktop teardown",
            leaked_handles_after_teardown
        ));
    }
    if leaked_hdcs != 0 {
        violations.push(format!("leaked {} HDC handles", leaked_hdcs));
    }
    if leaked_themes != 0 {
        violations.push(format!("leaked {} HTHEME handles", leaked_themes));
    }

    let passed = violations.is_empty()
        && shell_tree_verified
        && draw_call_sequence_verified
        && snapshot_restore_verified
        && leaked_handles_after_apps == 0
        && leaked_handles_after_teardown == 0
        && leaked_hdcs == 0
        && leaked_themes == 0;

    ParityAuditReport {
        edition,
        passed,
        shell_tree_verified,
        style_checks_passed,
        draw_call_sequence_verified,
        snapshot_restore_verified,
        begin_paint_count: metrics.begin_paint_count,
        end_paint_count: metrics.end_paint_count,
        open_theme_count: metrics.open_theme_count,
        close_theme_count: metrics.close_theme_count,
        leaked_handles_after_apps,
        leaked_handles_after_teardown,
        leaked_hdcs,
        leaked_themes,
        total_handles_created: metrics.total_created,
        total_handles_destroyed: metrics.total_destroyed,
        violations,
    }
}

/// Audits all 12 Windows editions (`Win31` through `Win11`) and returns their
/// individual parity reports.
pub fn audit_all_editions() -> Vec<ParityAuditReport> {
    WindowsEdition::ALL
        .iter()
        .map(|&ed| audit_desktop_handle_parity(ed))
        .collect()
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_12_editions_pass_desktop_handle_parity_with_zero_leaks() {
        let reports = audit_all_editions();
        assert_eq!(reports.len(), 12);
        for report in &reports {
            assert!(
                report.passed,
                "edition {:?} failed parity audit: {:?}",
                report.edition, report.violations
            );
            assert!(report.shell_tree_verified);
            assert!(report.draw_call_sequence_verified);
            assert!(report.snapshot_restore_verified);
            assert_eq!(report.leaked_handles_after_apps, 0);
            assert_eq!(report.leaked_handles_after_teardown, 0);
            assert_eq!(report.leaked_hdcs, 0);
            assert_eq!(report.leaked_themes, 0);
            assert_eq!(report.begin_paint_count, report.end_paint_count);
            assert_eq!(report.open_theme_count, report.close_theme_count);
            assert_eq!(report.total_handles_created, report.total_handles_destroyed);
            if report.edition.uses_uxtheme() {
                assert!(
                    report.open_theme_count > 0,
                    "themed edition {:?} must open HTHEME handles",
                    report.edition
                );
            } else {
                assert_eq!(
                    report.open_theme_count, 0,
                    "classic edition {:?} must not open HTHEME handles",
                    report.edition
                );
            }
        }
    }

    #[test]
    fn window_class_roundtrip_covers_all_required_classes() {
        let expected = [
            "Shell_TrayWnd",
            "TrayNotifyWnd",
            "TrayClockWClass",
            "Button",
            "ReBarWindow32",
            "MSTaskSwWClass",
            "MSTaskListWClass",
            "Progman",
            "SHELLDLL_DefView",
            "SysListView32",
            "CabinetWClass",
            "Notepad",
            "ConsoleWindowClass",
            "SciCalc",
            "MSPaintApp",
            "TaskManagerWindow",
            "#32768",
            "tooltips_class32",
            "#32770",
        ];
        for name in expected {
            let cls = WindowClass::from_name(name).expect("known Windows class");
            assert_eq!(cls.as_str(), name);
        }
        assert_eq!(WindowClass::from_name("UnknownClass"), None);
    }

    #[test]
    fn handle_bit_layout_is_typed_and_well_formed() {
        for &kind in &HandleKind::ALL {
            let h = Win32Handle::from_parts(kind, 42, 7);
            assert!(h.is_well_formed());
            assert_eq!(h.index(), 42);
            assert_eq!(h.generation(), 7);
            assert_eq!(h.kind, kind);
        }
    }

    #[test]
    fn begin_paint_and_end_paint_enforce_strict_pairing() {
        let mut table = Win32HandleTable::new(WindowsEdition::Win7);
        let hwnd = table
            .create_window(WindowCreateParams::new(
                CLASS_NOTEPAD,
                "Untitled - Notepad",
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                WS_EX_WINDOWEDGE,
                Rect::new(10, 10, 410, 310),
            ))
            .expect("create_window");

        let hdc = table.begin_paint(hwnd).expect("begin_paint");
        assert_eq!(table.live_count_by_kind(HandleKind::Hdc), 1);

        // Nested BeginPaint on the same HWND without EndPaint is rejected.
        assert_eq!(
            table.begin_paint(hwnd),
            Err(HandleError::PaintAlreadyActive(hwnd))
        );

        // Wrong handle kind passed to EndPaint is rejected.
        assert!(matches!(
            table.end_paint(hwnd, hwnd),
            Err(HandleError::WrongHandleKind { .. })
        ));

        table.end_paint(hwnd, hdc).expect("end_paint");
        assert_eq!(table.live_count_by_kind(HandleKind::Hdc), 0);
        assert!(!table.is_alive(hdc));

        // Double EndPaint is rejected.
        assert_eq!(
            table.end_paint(hwnd, hdc),
            Err(HandleError::AlreadyDestroyed(hdc))
        );

        let _ = table.destroy_window(hwnd).expect("destroy_window");
        assert_eq!(table.live_handle_count(), 0);
    }

    #[test]
    fn cascading_destroy_cleans_children_owned_objects_and_records_unclosed_reclaims() {
        let mut table = Win32HandleTable::new(WindowsEdition::Win10);
        let parent = table
            .create_window(WindowCreateParams::new(
                CLASS_CABINET_WCLASS,
                "Explorer",
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                WS_EX_WINDOWEDGE,
                Rect::new(0, 0, 800, 600),
            ))
            .expect("parent");
        let child = table
            .create_window(
                WindowCreateParams::new(
                    CLASS_SYS_LISTVIEW32,
                    "ItemsView",
                    WS_CHILD | WS_VISIBLE,
                    0,
                    Rect::new(0, 0, 800, 560),
                )
                .with_parent(parent),
            )
            .expect("child");

        let font = table
            .create_object(HandleKind::Hfont, Some(child), "Segoe UI")
            .expect("font");
        let brush = table
            .create_object(HandleKind::Hbrush, Some(parent), "WindowBg")
            .expect("brush");
        let htheme = table.open_theme_data(child, "ListView").expect("htheme");
        let hdc = table.begin_paint(child).expect("hdc");

        // Deliberately destroy parent without EndPaint / CloseThemeData to verify
        // both cascading cleanup and leak detection metrics.
        let stats = table.destroy_window(parent).expect("destroy parent");
        assert_eq!(stats.windows_destroyed, 2);
        assert_eq!(stats.owned_handles_destroyed, 2);
        assert_eq!(stats.unclosed_hdcs_reclaimed, 1);
        assert_eq!(stats.unclosed_themes_reclaimed, 1);
        assert_eq!(table.live_handle_count(), 0);
        assert!(!table.is_alive(child));
        assert!(!table.is_alive(font));
        assert!(!table.is_alive(brush));
        assert!(!table.is_alive(htheme));
        assert!(!table.is_alive(hdc));
        assert_eq!(table.metrics().unclosed_hdc_reclaims, 1);
        assert_eq!(table.metrics().unclosed_theme_reclaims, 1);
    }

    #[test]
    fn snapshot_and_restore_are_100_percent_deterministic() {
        let mut table = Win32HandleTable::new(WindowsEdition::Win11);
        let shell = build_desktop_shell(&mut table, 1280, 720).expect("shell");
        let app1 = table
            .create_window(WindowCreateParams::new(
                CLASS_NOTEPAD,
                "a.txt - Notepad",
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                WS_EX_WINDOWEDGE | WS_EX_COMPOSITED,
                Rect::new(100, 100, 600, 500),
            ))
            .expect("app1");
        let app2 = table
            .create_window(WindowCreateParams::new(
                CLASS_CONSOLE_WINDOW,
                "cmd.exe",
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                WS_EX_WINDOWEDGE | WS_EX_COMPOSITED,
                Rect::new(150, 140, 750, 540),
            ))
            .expect("app2");
        let theme1 = table.open_theme_data(app1, "Edit").expect("theme1");
        table.set_focus(Some(app1)).expect("focus app1");

        let snap = table.snapshot_handles();

        // Mutate Z-order, focus, themes, and live handles heavily.
        table.set_focus(Some(app2)).expect("focus app2");
        table
            .maximize_window(app2, Rect::new(0, 0, 1280, 672))
            .expect("maximize");
        table.close_theme_data(theme1).expect("close theme1");
        let _ = table.destroy_window(app1).expect("destroy app1");
        let (menu_hwnd, _) = table.open_menu(app2, 200, 200, 160, 180).expect("menu");
        assert!(table.is_alive(menu_hwnd));
        assert_ne!(table.state_hash(), snap.state_hash);

        // Restore and verify bit-for-bit parity.
        table.restore_handles(&snap);
        assert_eq!(table.state_hash(), snap.state_hash);
        assert_eq!(table.focused_hwnd(), Some(app1));
        assert_eq!(table.z_order(), snap.z_order.as_slice());
        assert!(table.is_alive(app1));
        assert!(table.is_alive(theme1));
        assert!(!table.is_alive(menu_hwnd));
        assert!(table.is_alive(shell.progman));
        assert_eq!(table.snapshot_handles(), snap);
    }

    #[test]
    fn maximize_and_tear_off_restore_preserve_proportional_anchor() {
        let mut table = Win32HandleTable::new(WindowsEdition::Win7);
        let hwnd = table
            .create_window(WindowCreateParams::new(
                CLASS_MSPAINT_APP,
                "untitled - Paint",
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                WS_EX_WINDOWEDGE,
                Rect::new(100, 80, 500, 380),
            ))
            .expect("create");
        let work = Rect::new(0, 0, 1000, 728);
        table.maximize_window(hwnd, work).expect("maximize");
        assert_eq!(table.window(hwnd).expect("win").rect, work);
        assert!((table.window(hwnd).expect("win").style & WS_MAXIMIZE) != 0);

        // Dragging at x = 500 on a 1000px screen centers the 400px window at [300, 700].
        let restored = table.tear_off_restore(hwnd, 500, 20, 1000).expect("tear_off");
        assert_eq!(restored, Rect::new(300, 20, 700, 320));
        assert!((table.window(hwnd).expect("win").style & WS_MAXIMIZE) == 0);
    }
}
