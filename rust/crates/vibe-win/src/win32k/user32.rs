//! `user32` Window Manager: WNDCLASS registry, HWND hierarchy & Z-order,
//! per-thread message queues, hit-testing, focus/active/capture, timers,
//! menus, dialogs, clipboard, and era-accurate `GetSystemMetrics`.

use std::collections::{BTreeMap, HashMap, VecDeque};

use super::{
    Point, Rect, SW_HIDE, SW_MINIMIZE, SW_RESTORE, SW_SHOW, SW_SHOWMAXIMIZED,
    SW_SHOWMINIMIZED, SW_SHOWMINNOACTIVE, SW_SHOWNA, SW_SHOWNOACTIVATE, SW_SHOWNORMAL, WM_ACTIVATE,
    WM_CAPTURECHANGED, WM_CHAR, WM_CLOSE, WM_CREATE, WM_DESTROY, WM_ENABLE, WM_INITDIALOG,
    WM_KEYDOWN, WM_KILLFOCUS, WM_MOVE, WM_NCCREATE, WM_NCDESTROY, WM_PAINT, WM_QUIT, WM_SETFOCUS,
    WM_SETTEXT, WM_SHOWWINDOW, WM_SIZE, WM_TIMER, WS_BORDER, WS_CAPTION, WS_CHILD, WS_DISABLED,
    WS_DLGFRAME, WS_EX_TOPMOST, WS_MAXIMIZE, WS_MINIMIZE, WS_THICKFRAME, WS_VISIBLE, WindowsEra,
};

// Sentinel HWNDs for SetWindowPos / PostMessage
pub const HWND_BROADCAST: u32 = 0xFFFF;
pub const HWND_TOP: i32 = 0;
pub const HWND_BOTTOM: i32 = 1;
pub const HWND_TOPMOST: i32 = -1;
pub const HWND_NOTOPMOST: i32 = -2;

// SetWindowPos flags (SWP_*)
pub const SWP_NOSIZE: u32 = 0x0001;
pub const SWP_NOMOVE: u32 = 0x0002;
pub const SWP_NOZORDER: u32 = 0x0004;
pub const SWP_NOACTIVATE: u32 = 0x0010;
pub const SWP_SHOWWINDOW: u32 = 0x0040;
pub const SWP_HIDEWINDOW: u32 = 0x0080;

// PeekMessage flags
pub const PM_NOREMOVE: u32 = 0x0000;
pub const PM_REMOVE: u32 = 0x0001;

// Clipboard formats (CF_*)
pub const CF_TEXT: u32 = 1;
pub const CF_BITMAP: u32 = 2;
pub const CF_DIB: u32 = 8;
pub const CF_UNICODETEXT: u32 = 13;

// Menu item flags (MF_*)
pub const MF_STRING: u32 = 0x0000;
pub const MF_ENABLED: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_DISABLED: u32 = 0x0002;
pub const MF_UNCHECKED: u32 = 0x0000;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

// MessageBox buttons & return values
pub const MB_OK: u32 = 0x0000;
pub const MB_OKCANCEL: u32 = 0x0001;
pub const MB_YESNOCANCEL: u32 = 0x0003;
pub const MB_YESNO: u32 = 0x0004;
pub const IDOK: i32 = 1;
pub const IDCANCEL: i32 = 2;
pub const IDYES: i32 = 6;
pub const IDNO: i32 = 7;

// GetSystemMetrics indices (SM_*)
pub const SM_CXSCREEN: i32 = 0;
pub const SM_CYSCREEN: i32 = 1;
pub const SM_CXVSCROLL: i32 = 2;
pub const SM_CYHSCROLL: i32 = 3;
pub const SM_CYCAPTION: i32 = 4;
pub const SM_CXBORDER: i32 = 5;
pub const SM_CYBORDER: i32 = 6;
pub const SM_CXDLGFRAME: i32 = 7;
pub const SM_CYDLGFRAME: i32 = 8;
pub const SM_CYVTHUMB: i32 = 9;
pub const SM_CXHTHUMB: i32 = 10;
pub const SM_CXICON: i32 = 11;
pub const SM_CYICON: i32 = 12;
pub const SM_CXCURSOR: i32 = 13;
pub const SM_CYCURSOR: i32 = 14;
pub const SM_CYMENU: i32 = 15;
pub const SM_CXFULLSCREEN: i32 = 16;
pub const SM_CYFULLSCREEN: i32 = 17;
pub const SM_MOUSEPRESENT: i32 = 19;
pub const SM_CXMIN: i32 = 28;
pub const SM_CYMIN: i32 = 29;
pub const SM_CXSIZE: i32 = 30;
pub const SM_CYSIZE: i32 = 31;
pub const SM_CXFRAME: i32 = 32;
pub const SM_CYFRAME: i32 = 33;
pub const SM_CXDOUBLECLK: i32 = 36;
pub const SM_CYDOUBLECLK: i32 = 37;
pub const SM_CXEDGE: i32 = 45;
pub const SM_CYEDGE: i32 = 46;
pub const SM_CXSMICON: i32 = 49;
pub const SM_CYSMICON: i32 = 50;
pub const SM_CYSMCAPTION: i32 = 51;
pub const SM_CXVIRTUALSCREEN: i32 = 78;
pub const SM_CYVIRTUALSCREEN: i32 = 79;
pub const SM_CMONITORS: i32 = 80;
pub const SM_CXPADDEDBORDER: i32 = 92;

// Virtual keys for TranslateMessage
pub const VK_BACK: usize = 0x08;
pub const VK_TAB: usize = 0x09;
pub const VK_RETURN: usize = 0x0D;
pub const VK_ESCAPE: usize = 0x1B;
pub const VK_SPACE: usize = 0x20;

/// Registered window class (`WNDCLASS` / `WNDCLASSEX`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WndClass {
    pub atom: u16,
    pub class_name: String,
    pub style: u32,
    pub wnd_proc: u64,
    pub cls_extra: i32,
    pub wnd_extra: i32,
    pub instance: u64,
    pub icon: u32,
    pub cursor: u32,
    pub background_brush: u32,
    pub menu_name: Option<String>,
}

/// Parameters for `create_window`.
#[derive(Debug, Clone)]
pub struct CreateWindowParams {
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub parent: u32,
    pub menu: u32,
    pub thread_id: u32,
    pub control_id: i32,
}

impl Default for CreateWindowParams {
    fn default() -> Self {
        Self {
            class_name: String::new(),
            title: String::new(),
            style: WS_VISIBLE,
            ex_style: 0,
            x: 0,
            y: 0,
            width: 320,
            height: 240,
            parent: 0,
            menu: 0,
            thread_id: 1,
            control_id: 0,
        }
    }
}

/// Live window record managed by [`WindowManager`].
#[derive(Debug, Clone)]
pub struct WindowRecord {
    pub hwnd: u32,
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub rect: Rect,
    pub normal_rect: Rect,
    pub parent: u32,
    pub children: Vec<u32>,
    pub thread_id: u32,
    pub visible: bool,
    pub enabled: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub menu: u32,
    pub control_id: i32,
    pub wnd_proc: u64,
    pub user_data: usize,
    pub invalid_rect: Option<Rect>,
    pub properties: BTreeMap<String, usize>,
}

impl WindowRecord {
    pub fn is_topmost(&self) -> bool {
        (self.ex_style & WS_EX_TOPMOST) != 0
    }
}

/// Queued Win32 message (`MSG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Msg {
    pub hwnd: u32,
    pub message: u32,
    pub wparam: usize,
    pub lparam: isize,
    pub time: u32,
    pub pt: Point,
}

/// Per-thread message queue.
#[derive(Debug, Default)]
struct ThreadQueue {
    posted: VecDeque<Msg>,
    quit_posted: bool,
    quit_code: usize,
}

/// Active timer entry (`SetTimer`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TimerEntry {
    hwnd: u32,
    id: usize,
    elapse_ms: u32,
    next_fire_ms: u64,
    thread_id: u32,
}

/// Menu item entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItem {
    pub id: u32,
    pub text: String,
    pub flags: u32,
    pub submenu: Option<u32>,
}

/// Win32 menu (`HMENU`).
#[derive(Debug, Clone, Default)]
pub struct Menu {
    pub hmenu: u32,
    pub is_popup: bool,
    pub items: Vec<MenuItem>,
}

/// Control definition inside a [`DialogTemplate`].
#[derive(Debug, Clone)]
pub struct DialogItem {
    pub control_id: i32,
    pub class_name: String,
    pub text: String,
    pub style: u32,
    pub rect: Rect,
}

/// In-memory dialog template (`DLGTEMPLATE`).
#[derive(Debug, Clone)]
pub struct DialogTemplate {
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub rect: Rect,
    pub items: Vec<DialogItem>,
}

/// Active dialog runtime state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DialogState {
    ended: bool,
    result: i32,
}

/// Clipboard state.
#[derive(Debug, Default)]
struct Clipboard {
    owner: Option<u32>,
    opened_by: Option<u32>,
    formats: BTreeMap<u32, Vec<u8>>,
}

/// Complete Win32 `user32` Window Manager.
pub struct WindowManager {
    era: WindowsEra,
    screen_width: i32,
    screen_height: i32,
    next_atom: u16,
    next_hwnd: u32,
    next_hmenu: u32,
    desktop_hwnd: u32,
    classes: HashMap<String, WndClass>,
    windows: HashMap<u32, WindowRecord>,
    /// Top-level window Z-order from bottom (index 0) to top (last element).
    z_order: Vec<u32>,
    queues: HashMap<u32, ThreadQueue>,
    timers: Vec<TimerEntry>,
    menus: HashMap<u32, Menu>,
    dialogs: HashMap<u32, DialogState>,
    clipboard: Clipboard,
    focus_hwnd: u32,
    active_hwnd: u32,
    foreground_hwnd: u32,
    capture_hwnd: u32,
    cursor_pos: Point,
    tick_ms: u32,
    sent_log: Vec<Msg>,
}

impl Default for WindowManager {
    fn default() -> Self {
        Self::new(WindowsEra::WinXp, 1024, 768)
    }
}

impl WindowManager {
    pub fn new(era: WindowsEra, screen_width: i32, screen_height: i32) -> Self {
        let desktop_hwnd = 0x0001_0000;
        let mut wm = Self {
            era,
            screen_width: screen_width.max(320),
            screen_height: screen_height.max(200),
            next_atom: 0xC000,
            next_hwnd: 0x0001_0010,
            next_hmenu: 0x0002_0000,
            desktop_hwnd,
            classes: HashMap::new(),
            windows: HashMap::new(),
            z_order: Vec::new(),
            queues: HashMap::new(),
            timers: Vec::new(),
            menus: HashMap::new(),
            dialogs: HashMap::new(),
            clipboard: Clipboard::default(),
            focus_hwnd: 0,
            active_hwnd: 0,
            foreground_hwnd: 0,
            capture_hwnd: 0,
            cursor_pos: Point::new(0, 0),
            tick_ms: 0,
            sent_log: Vec::new(),
        };

        // Register built-in system classes
        for builtin in ["#32769", "#32770", "BUTTON", "EDIT", "STATIC", "LISTBOX", "COMBOBOX"] {
            wm.register_class(builtin, 0, 0, 0, 0);
        }

        // Create root desktop window
        let desktop_rect = Rect::from_xywh(0, 0, wm.screen_width, wm.screen_height);
        wm.windows.insert(
            desktop_hwnd,
            WindowRecord {
                hwnd: desktop_hwnd,
                class_name: "#32769".to_string(),
                title: "Desktop".to_string(),
                style: WS_VISIBLE,
                ex_style: 0,
                rect: desktop_rect,
                normal_rect: desktop_rect,
                parent: 0,
                children: Vec::new(),
                thread_id: 0,
                visible: true,
                enabled: true,
                minimized: false,
                maximized: false,
                menu: 0,
                control_id: 0,
                wnd_proc: 0,
                user_data: 0,
                invalid_rect: None,
                properties: BTreeMap::new(),
            },
        );
        wm
    }

    pub fn era(&self) -> WindowsEra {
        self.era
    }

    pub fn set_era(&mut self, era: WindowsEra) {
        self.era = era;
    }

    pub fn desktop_hwnd(&self) -> u32 {
        self.desktop_hwnd
    }

    pub fn set_screen_size(&mut self, width: i32, height: i32) {
        self.screen_width = width.max(320);
        self.screen_height = height.max(200);
        if let Some(desk) = self.windows.get_mut(&self.desktop_hwnd) {
            let r = Rect::from_xywh(0, 0, self.screen_width, self.screen_height);
            desk.rect = r;
            desk.normal_rect = r;
        }
    }

    pub fn set_cursor_pos(&mut self, pt: Point) {
        self.cursor_pos = pt;
    }

    pub fn get_cursor_pos(&self) -> Point {
        self.cursor_pos
    }

    pub fn advance_tick(&mut self, delta_ms: u32) {
        self.tick_ms = self.tick_ms.wrapping_add(delta_ms);
    }

    // -----------------------------------------------------------------------
    // WNDCLASS registry
    // -----------------------------------------------------------------------

    pub fn register_class(
        &mut self,
        class_name: &str,
        style: u32,
        wnd_proc: u64,
        background_brush: u32,
        instance: u64,
    ) -> Option<u16> {
        let key = class_name.trim().to_ascii_lowercase();
        if key.is_empty() || self.classes.contains_key(&key) {
            return None;
        }
        let atom = self.next_atom;
        self.next_atom = self.next_atom.wrapping_add(1).max(0xC000);
        self.classes.insert(
            key,
            WndClass {
                atom,
                class_name: class_name.to_string(),
                style,
                wnd_proc,
                cls_extra: 0,
                wnd_extra: 0,
                instance,
                icon: 0,
                cursor: 0,
                background_brush,
                menu_name: None,
            },
        );
        Some(atom)
    }

    pub fn unregister_class(&mut self, class_name: &str) -> bool {
        let key = class_name.trim().to_ascii_lowercase();
        if self.windows.values().any(|w| w.class_name.eq_ignore_ascii_case(&key)) {
            return false;
        }
        self.classes.remove(&key).is_some()
    }

    pub fn get_class(&self, class_name: &str) -> Option<&WndClass> {
        self.classes.get(&class_name.trim().to_ascii_lowercase())
    }

    // -----------------------------------------------------------------------
    // Window creation, hierarchy, and Z-order
    // -----------------------------------------------------------------------

    pub fn create_window(&mut self, params: CreateWindowParams) -> Option<u32> {
        let key = params.class_name.trim().to_ascii_lowercase();
        let cls = self.classes.get(&key)?.clone();

        let is_child = (params.style & WS_CHILD) != 0;
        let parent = if params.parent != 0 {
            if !self.windows.contains_key(&params.parent) {
                return None;
            }
            params.parent
        } else if is_child {
            return None;
        } else {
            self.desktop_hwnd
        };

        let hwnd = self.next_hwnd;
        self.next_hwnd = self.next_hwnd.wrapping_add(0x10);
        if self.next_hwnd == 0 {
            self.next_hwnd = 0x0001_0010;
        }

        let rect = Rect::from_xywh(
            params.x,
            params.y,
            params.width.max(0),
            params.height.max(0),
        );
        let visible = (params.style & WS_VISIBLE) != 0;
        let enabled = (params.style & WS_DISABLED) == 0;
        let minimized = (params.style & WS_MINIMIZE) != 0;
        let maximized = (params.style & WS_MAXIMIZE) != 0;

        let record = WindowRecord {
            hwnd,
            class_name: cls.class_name,
            title: params.title,
            style: params.style,
            ex_style: params.ex_style,
            rect,
            normal_rect: rect,
            parent,
            children: Vec::new(),
            thread_id: params.thread_id,
            visible,
            enabled,
            minimized,
            maximized,
            menu: params.menu,
            control_id: params.control_id,
            wnd_proc: cls.wnd_proc,
            user_data: 0,
            invalid_rect: if visible { Some(Rect::from_xywh(0, 0, rect.width(), rect.height())) } else { None },
            properties: BTreeMap::new(),
        };

        self.windows.insert(hwnd, record);
        if let Some(p) = self.windows.get_mut(&parent) {
            p.children.push(hwnd);
        }

        if parent == self.desktop_hwnd {
            self.insert_top_level_z(hwnd);
        }

        let _ = self.send_message(hwnd, WM_NCCREATE, 0, 0);
        let _ = self.send_message(hwnd, WM_CREATE, 0, 0);
        if visible && parent == self.desktop_hwnd {
            self.set_active_window(hwnd);
        }

        Some(hwnd)
    }

    fn insert_top_level_z(&mut self, hwnd: u32) {
        self.z_order.retain(|&h| h != hwnd);
        let is_topmost = self.windows.get(&hwnd).is_some_and(WindowRecord::is_topmost);
        if is_topmost {
            self.z_order.push(hwnd);
        } else {
            let insert_idx = self
                .z_order
                .iter()
                .position(|&h| self.windows.get(&h).is_some_and(WindowRecord::is_topmost))
                .unwrap_or(self.z_order.len());
            self.z_order.insert(insert_idx, hwnd);
        }
    }

    pub fn destroy_window(&mut self, hwnd: u32) -> bool {
        if hwnd == 0 || hwnd == self.desktop_hwnd || !self.windows.contains_key(&hwnd) {
            return false;
        }

        let _ = self.send_message(hwnd, WM_DESTROY, 0, 0);

        // Recursively destroy children first.
        let children = self
            .windows
            .get(&hwnd)
            .map(|w| w.children.clone())
            .unwrap_or_default();
        for child in children {
            self.destroy_window(child);
        }

        let _ = self.send_message(hwnd, WM_NCDESTROY, 0, 0);

        if let Some(rec) = self.windows.remove(&hwnd) {
            if let Some(parent) = self.windows.get_mut(&rec.parent) {
                parent.children.retain(|&h| h != hwnd);
            }
        }
        self.z_order.retain(|&h| h != hwnd);
        self.timers.retain(|t| t.hwnd != hwnd);
        self.dialogs.remove(&hwnd);

        if self.focus_hwnd == hwnd {
            self.focus_hwnd = 0;
        }
        if self.active_hwnd == hwnd {
            self.active_hwnd = self.z_order.last().copied().unwrap_or(0);
        }
        if self.foreground_hwnd == hwnd {
            self.foreground_hwnd = self.active_hwnd;
        }
        if self.capture_hwnd == hwnd {
            self.capture_hwnd = 0;
        }
        if self.clipboard.owner == Some(hwnd) {
            self.clipboard.owner = None;
        }
        if self.clipboard.opened_by == Some(hwnd) {
            self.clipboard.opened_by = None;
        }

        true
    }

    pub fn is_window(&self, hwnd: u32) -> bool {
        self.windows.contains_key(&hwnd)
    }

    pub fn get_window(&self, hwnd: u32) -> Option<&WindowRecord> {
        self.windows.get(&hwnd)
    }

    pub fn get_window_mut(&mut self, hwnd: u32) -> Option<&mut WindowRecord> {
        self.windows.get_mut(&hwnd)
    }

    pub fn set_parent(&mut self, hwnd: u32, new_parent: u32) -> Option<u32> {
        if hwnd == 0 || hwnd == self.desktop_hwnd || hwnd == new_parent {
            return None;
        }
        let target_parent = if new_parent == 0 {
            self.desktop_hwnd
        } else {
            new_parent
        };
        if !self.windows.contains_key(&hwnd) || !self.windows.contains_key(&target_parent) {
            return None;
        }

        let old_parent = self.windows.get(&hwnd)?.parent;
        if let Some(old_p) = self.windows.get_mut(&old_parent) {
            old_p.children.retain(|&h| h != hwnd);
        }
        if let Some(new_p) = self.windows.get_mut(&target_parent) {
            new_p.children.push(hwnd);
        }
        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.parent = target_parent;
        }

        if old_parent == self.desktop_hwnd && target_parent != self.desktop_hwnd {
            self.z_order.retain(|&h| h != hwnd);
        } else if old_parent != self.desktop_hwnd && target_parent == self.desktop_hwnd {
            self.insert_top_level_z(hwnd);
        }
        Some(old_parent)
    }

    pub fn set_window_pos(
        &mut self,
        hwnd: u32,
        insert_after: i32,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> bool {
        let Some(rec) = self.windows.get_mut(&hwnd) else {
            return false;
        };

        let mut moved = false;
        let mut resized = false;
        let new_x = if (flags & SWP_NOMOVE) != 0 {
            rec.rect.left
        } else {
            moved = true;
            x
        };
        let new_y = if (flags & SWP_NOMOVE) != 0 {
            rec.rect.top
        } else {
            moved = true;
            y
        };
        let new_w = if (flags & SWP_NOSIZE) != 0 {
            rec.rect.width()
        } else {
            resized = true;
            cx.max(0)
        };
        let new_h = if (flags & SWP_NOSIZE) != 0 {
            rec.rect.height()
        } else {
            resized = true;
            cy.max(0)
        };

        rec.rect = Rect::from_xywh(new_x, new_y, new_w, new_h);
        if (flags & SWP_SHOWWINDOW) != 0 {
            rec.visible = true;
            rec.style |= WS_VISIBLE;
        } else if (flags & SWP_HIDEWINDOW) != 0 {
            rec.visible = false;
            rec.style &= !WS_VISIBLE;
        }
        let is_top_level = rec.parent == self.desktop_hwnd;

        if (flags & SWP_NOZORDER) == 0 && is_top_level {
            match insert_after {
                HWND_TOPMOST => {
                    if let Some(w) = self.windows.get_mut(&hwnd) {
                        w.ex_style |= WS_EX_TOPMOST;
                    }
                    self.z_order.retain(|&h| h != hwnd);
                    self.z_order.push(hwnd);
                }
                HWND_NOTOPMOST => {
                    if let Some(w) = self.windows.get_mut(&hwnd) {
                        w.ex_style &= !WS_EX_TOPMOST;
                    }
                    self.insert_top_level_z(hwnd);
                }
                HWND_TOP => {
                    self.insert_top_level_z(hwnd);
                }
                HWND_BOTTOM => {
                    self.z_order.retain(|&h| h != hwnd);
                    self.z_order.insert(0, hwnd);
                }
                other if other > 0 => {
                    let target = other as u32;
                    self.z_order.retain(|&h| h != hwnd);
                    if let Some(pos) = self.z_order.iter().position(|&h| h == target) {
                        self.z_order.insert(pos, hwnd);
                    } else {
                        self.z_order.push(hwnd);
                    }
                }
                _ => {}
            }
        }

        if moved {
            let lparam = ((new_y as u16 as usize) << 16 | (new_x as u16 as usize)) as isize;
            let _ = self.send_message(hwnd, WM_MOVE, 0, lparam);
        }
        if resized {
            let lparam = ((new_h as u16 as usize) << 16 | (new_w as u16 as usize)) as isize;
            let _ = self.send_message(hwnd, WM_SIZE, 0, lparam);
        }
        if (flags & SWP_NOACTIVATE) == 0 && (flags & SWP_SHOWWINDOW) != 0 && is_top_level {
            self.set_active_window(hwnd);
        }
        true
    }

    pub fn move_window(&mut self, hwnd: u32, x: i32, y: i32, width: i32, height: i32) -> bool {
        self.set_window_pos(hwnd, 0, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE)
    }

    pub fn show_window(&mut self, hwnd: u32, cmd: i32) -> bool {
        let Some(rec) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        let was_visible = rec.visible;
        let mut activate = false;

        match cmd {
            SW_HIDE => {
                rec.visible = false;
                rec.style &= !WS_VISIBLE;
            }
            SW_SHOW | SW_SHOWNORMAL | SW_SHOWNOACTIVATE | SW_SHOWNA => {
                rec.visible = true;
                rec.minimized = false;
                rec.style |= WS_VISIBLE;
                rec.style &= !WS_MINIMIZE;
                activate = matches!(cmd, SW_SHOW | SW_SHOWNORMAL);
            }
            SW_MINIMIZE | SW_SHOWMINIMIZED | SW_SHOWMINNOACTIVE => {
                rec.visible = true;
                rec.minimized = true;
                rec.maximized = false;
                rec.style |= WS_VISIBLE | WS_MINIMIZE;
                rec.style &= !WS_MAXIMIZE;
            }
            SW_SHOWMAXIMIZED => {
                if !rec.maximized {
                    rec.normal_rect = rec.rect;
                }
                rec.visible = true;
                rec.minimized = false;
                rec.maximized = true;
                rec.rect = Rect::from_xywh(0, 0, self.screen_width, self.screen_height);
                rec.style |= WS_VISIBLE | WS_MAXIMIZE;
                rec.style &= !WS_MINIMIZE;
                activate = true;
            }
            SW_RESTORE => {
                rec.visible = true;
                rec.minimized = false;
                if rec.maximized {
                    rec.rect = rec.normal_rect;
                    rec.maximized = false;
                }
                rec.style |= WS_VISIBLE;
                rec.style &= !(WS_MINIMIZE | WS_MAXIMIZE);
                activate = true;
            }
            _ => {}
        }

        let now_visible = rec.visible;
        let is_top_level = rec.parent == self.desktop_hwnd;
        let _ = self.send_message(hwnd, WM_SHOWWINDOW, usize::from(now_visible), 0);
        if activate && is_top_level {
            self.set_active_window(hwnd);
        }
        was_visible
    }

    pub fn enable_window(&mut self, hwnd: u32, enable: bool) -> bool {
        let Some(rec) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        let was_disabled = !rec.enabled;
        rec.enabled = enable;
        if enable {
            rec.style &= !WS_DISABLED;
        } else {
            rec.style |= WS_DISABLED;
        }
        let _ = self.send_message(hwnd, WM_ENABLE, usize::from(enable), 0);
        was_disabled
    }

    pub fn set_window_text(&mut self, hwnd: u32, text: &str) -> bool {
        if let Some(rec) = self.windows.get_mut(&hwnd) {
            rec.title = text.to_string();
            let _ = self.send_message(hwnd, WM_SETTEXT, 0, 0);
            true
        } else {
            false
        }
    }

    pub fn get_window_text(&self, hwnd: u32) -> Option<&str> {
        self.windows.get(&hwnd).map(|w| w.title.as_str())
    }

    pub fn get_window_rect(&self, hwnd: u32) -> Option<Rect> {
        self.windows.get(&hwnd).map(|w| w.rect)
    }

    pub fn get_client_rect(&self, hwnd: u32) -> Option<Rect> {
        let w = self.windows.get(&hwnd)?;
        let (bx, by, caption) = self.non_client_insets(w.style);
        let cw = (w.rect.width() - bx * 2).max(0);
        let ch = (w.rect.height() - by * 2 - caption).max(0);
        Some(Rect::from_xywh(0, 0, cw, ch))
    }

    fn non_client_insets(&self, style: u32) -> (i32, i32, i32) {
        let border = if (style & WS_THICKFRAME) != 0 {
            self.get_system_metrics(SM_CXFRAME)
        } else if (style & WS_DLGFRAME) != 0 {
            self.get_system_metrics(SM_CXDLGFRAME)
        } else if (style & WS_BORDER) != 0 {
            self.get_system_metrics(SM_CXBORDER)
        } else {
            0
        };
        let caption = if (style & WS_CAPTION) == WS_CAPTION {
            self.get_system_metrics(SM_CYCAPTION)
        } else {
            0
        };
        (border, border, caption)
    }

    pub fn client_to_screen(&self, hwnd: u32, pt: Point) -> Option<Point> {
        let w = self.windows.get(&hwnd)?;
        let (bx, by, caption) = self.non_client_insets(w.style);
        Some(Point::new(
            w.rect.left + bx + pt.x,
            w.rect.top + by + caption + pt.y,
        ))
    }

    pub fn screen_to_client(&self, hwnd: u32, pt: Point) -> Option<Point> {
        let w = self.windows.get(&hwnd)?;
        let (bx, by, caption) = self.non_client_insets(w.style);
        Some(Point::new(
            pt.x - (w.rect.left + bx),
            pt.y - (w.rect.top + by + caption),
        ))
    }

    pub fn invalidate_rect(&mut self, hwnd: u32, rect: Option<Rect>) -> bool {
        let Some(client) = self.get_client_rect(hwnd) else {
            return false;
        };
        let target = rect.unwrap_or(client);
        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.invalid_rect = Some(match w.invalid_rect {
                Some(existing) => existing.union(target),
                None => target,
            });
            true
        } else {
            false
        }
    }

    pub fn validate_rect(&mut self, hwnd: u32) -> bool {
        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.invalid_rect = None;
            true
        } else {
            false
        }
    }

    pub fn z_order(&self) -> &[u32] {
        &self.z_order
    }

    pub fn enum_windows(&self) -> Vec<u32> {
        self.z_order.clone()
    }

    pub fn enum_child_windows(&self, parent: u32) -> Vec<u32> {
        self.windows
            .get(&parent)
            .map(|w| w.children.clone())
            .unwrap_or_default()
    }

    pub fn find_window(&self, class_name: Option<&str>, title: Option<&str>) -> Option<u32> {
        for &hwnd in self.z_order.iter().rev() {
            let Some(w) = self.windows.get(&hwnd) else {
                continue;
            };
            if let Some(c) = class_name {
                if !w.class_name.eq_ignore_ascii_case(c) {
                    continue;
                }
            }
            if let Some(t) = title {
                if w.title != t {
                    continue;
                }
            }
            return Some(hwnd);
        }
        None
    }

    // -----------------------------------------------------------------------
    // Hit-testing
    // -----------------------------------------------------------------------

    pub fn window_from_point(&self, pt: Point) -> u32 {
        for &hwnd in self.z_order.iter().rev() {
            if let Some(hit) = self.hit_test_subtree(hwnd, pt) {
                return hit;
            }
        }
        self.desktop_hwnd
    }

    fn hit_test_subtree(&self, hwnd: u32, screen_pt: Point) -> Option<u32> {
        let w = self.windows.get(&hwnd)?;
        if !w.visible || w.minimized || !w.rect.contains_point(screen_pt) {
            return None;
        }
        // Check children in reverse creation/Z order (top-most child first).
        if let Some(client_pt) = self.screen_to_client(hwnd, screen_pt) {
            for &child in w.children.iter().rev() {
                if let Some(c) = self.windows.get(&child) {
                    if c.visible && !c.minimized && c.rect.contains_point(client_pt) {
                        return Some(self.hit_test_child_local(child, client_pt).unwrap_or(child));
                    }
                }
            }
        }
        Some(hwnd)
    }

    fn hit_test_child_local(&self, hwnd: u32, parent_local_pt: Point) -> Option<u32> {
        let w = self.windows.get(&hwnd)?;
        if !w.visible || w.minimized || !w.rect.contains_point(parent_local_pt) {
            return None;
        }
        let child_local = Point::new(
            parent_local_pt.x - w.rect.left,
            parent_local_pt.y - w.rect.top,
        );
        for &child in w.children.iter().rev() {
            if let Some(hit) = self.hit_test_child_local(child, child_local) {
                return Some(hit);
            }
        }
        Some(hwnd)
    }

    pub fn child_window_from_point(&self, parent: u32, client_pt: Point) -> Option<u32> {
        let p = self.windows.get(&parent)?;
        for &child in p.children.iter().rev() {
            if let Some(c) = self.windows.get(&child) {
                if c.visible && !c.minimized && c.rect.contains_point(client_pt) {
                    return Some(child);
                }
            }
        }
        Some(parent)
    }

    // -----------------------------------------------------------------------
    // Focus, active, foreground, and mouse capture
    // -----------------------------------------------------------------------

    pub fn set_focus(&mut self, hwnd: u32) -> u32 {
        let prev = self.focus_hwnd;
        if hwnd != 0 && !self.windows.contains_key(&hwnd) {
            return prev;
        }
        if prev != hwnd {
            if prev != 0 {
                let _ = self.send_message(prev, WM_KILLFOCUS, hwnd as usize, 0);
            }
            self.focus_hwnd = hwnd;
            if hwnd != 0 {
                let _ = self.send_message(hwnd, WM_SETFOCUS, prev as usize, 0);
            }
        }
        prev
    }

    pub fn get_focus(&self) -> u32 {
        self.focus_hwnd
    }

    pub fn set_active_window(&mut self, hwnd: u32) -> u32 {
        let prev = self.active_hwnd;
        if hwnd != 0 && !self.windows.contains_key(&hwnd) {
            return prev;
        }
        if prev != hwnd {
            if prev != 0 {
                let _ = self.send_message(prev, WM_ACTIVATE, 0, hwnd as isize);
            }
            self.active_hwnd = hwnd;
            self.foreground_hwnd = hwnd;
            if hwnd != 0 {
                if self.windows.get(&hwnd).is_some_and(|w| w.parent == self.desktop_hwnd) {
                    self.insert_top_level_z(hwnd);
                }
                let _ = self.send_message(hwnd, WM_ACTIVATE, 1, prev as isize);
                self.set_focus(hwnd);
            }
        }
        prev
    }

    pub fn get_active_window(&self) -> u32 {
        self.active_hwnd
    }

    pub fn set_foreground_window(&mut self, hwnd: u32) -> bool {
        if !self.windows.contains_key(&hwnd) {
            return false;
        }
        self.set_active_window(hwnd);
        true
    }

    pub fn get_foreground_window(&self) -> u32 {
        self.foreground_hwnd
    }

    pub fn set_capture(&mut self, hwnd: u32) -> u32 {
        let prev = self.capture_hwnd;
        if hwnd != 0 && !self.windows.contains_key(&hwnd) {
            return prev;
        }
        if prev != hwnd {
            self.capture_hwnd = hwnd;
            if prev != 0 {
                let _ = self.send_message(prev, WM_CAPTURECHANGED, 0, hwnd as isize);
            }
        }
        prev
    }

    pub fn get_capture(&self) -> u32 {
        self.capture_hwnd
    }

    pub fn release_capture(&mut self) -> bool {
        let prev = self.capture_hwnd;
        self.capture_hwnd = 0;
        if prev != 0 {
            let _ = self.send_message(prev, WM_CAPTURECHANGED, 0, 0);
            true
        } else {
            false
        }
    }

    // -----------------------------------------------------------------------
    // Per-thread message queues
    // -----------------------------------------------------------------------

    pub fn post_message(&mut self, hwnd: u32, message: u32, wparam: usize, lparam: isize) -> bool {
        if hwnd == HWND_BROADCAST {
            let targets = self.z_order.clone();
            for target in targets {
                self.post_message(target, message, wparam, lparam);
            }
            return true;
        }

        let thread_id = if hwnd == 0 {
            1
        } else if let Some(w) = self.windows.get(&hwnd) {
            w.thread_id
        } else {
            return false;
        };

        let msg = Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: self.tick_ms,
            pt: self.cursor_pos,
        };
        self.queues.entry(thread_id).or_default().posted.push_back(msg);
        true
    }

    pub fn post_thread_message(
        &mut self,
        thread_id: u32,
        message: u32,
        wparam: usize,
        lparam: isize,
    ) -> bool {
        let msg = Msg {
            hwnd: 0,
            message,
            wparam,
            lparam,
            time: self.tick_ms,
            pt: self.cursor_pos,
        };
        self.queues.entry(thread_id).or_default().posted.push_back(msg);
        true
    }

    pub fn post_quit_message(&mut self, thread_id: u32, exit_code: usize) {
        let q = self.queues.entry(thread_id).or_default();
        q.quit_posted = true;
        q.quit_code = exit_code;
    }

    /// Synchronously dispatch a message to a window (default window procedure).
    pub fn send_message(&mut self, hwnd: u32, message: u32, wparam: usize, lparam: isize) -> isize {
        if !self.windows.contains_key(&hwnd) {
            return 0;
        }
        let msg = Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: self.tick_ms,
            pt: self.cursor_pos,
        };
        self.sent_log.push(msg);

        match message {
            WM_CLOSE => {
                self.destroy_window(hwnd);
                0
            }
            _ => 0,
        }
    }

    pub fn sent_messages(&self) -> &[Msg] {
        &self.sent_log
    }

    pub fn clear_sent_messages(&mut self) {
        self.sent_log.clear();
    }

    pub fn peek_message(
        &mut self,
        thread_id: u32,
        hwnd_filter: u32,
        msg_min: u32,
        msg_max: u32,
        remove_flags: u32,
    ) -> Option<Msg> {
        let remove = (remove_flags & PM_REMOVE) != 0;
        let matches = |m: &Msg| -> bool {
            let hwnd_ok = hwnd_filter == 0 || m.hwnd == hwnd_filter;
            let range_ok = (msg_min == 0 && msg_max == 0)
                || (m.message >= msg_min && (msg_max == 0 || m.message <= msg_max));
            hwnd_ok && range_ok
        };

        if let Some(q) = self.queues.get_mut(&thread_id) {
            if let Some(pos) = q.posted.iter().position(matches) {
                return if remove {
                    q.posted.remove(pos)
                } else {
                    q.posted.get(pos).copied()
                };
            }
            if q.quit_posted {
                let quit = Msg {
                    hwnd: 0,
                    message: WM_QUIT,
                    wparam: q.quit_code,
                    lparam: 0,
                    time: self.tick_ms,
                    pt: self.cursor_pos,
                };
                if matches(&quit) {
                    if remove {
                        q.quit_posted = false;
                    }
                    return Some(quit);
                }
            }
        }

        // Synthesize low-priority WM_PAINT for any invalidated window on this thread.
        let paint_hwnd = self
            .windows
            .values()
            .find(|w| {
                w.thread_id == thread_id
                    && w.visible
                    && w.invalid_rect.is_some()
                    && (hwnd_filter == 0 || w.hwnd == hwnd_filter)
            })
            .map(|w| w.hwnd);

        if let Some(hwnd) = paint_hwnd {
            let paint = Msg {
                hwnd,
                message: WM_PAINT,
                wparam: 0,
                lparam: 0,
                time: self.tick_ms,
                pt: self.cursor_pos,
            };
            if matches(&paint) {
                if remove {
                    if let Some(w) = self.windows.get_mut(&hwnd) {
                        w.invalid_rect = None;
                    }
                }
                return Some(paint);
            }
        }

        None
    }

    /// Pop the next message for `thread_id`. Returns `Some((msg, true))` for
    /// normal messages, `Some((msg, false))` for `WM_QUIT`, or `None` if empty.
    pub fn get_message(
        &mut self,
        thread_id: u32,
        hwnd_filter: u32,
        msg_min: u32,
        msg_max: u32,
    ) -> Option<(Msg, bool)> {
        let msg = self.peek_message(thread_id, hwnd_filter, msg_min, msg_max, PM_REMOVE)?;
        Some((msg, msg.message != WM_QUIT))
    }

    /// Translate `WM_KEYDOWN` virtual key codes into a `WM_CHAR` message and
    /// post it to the window's thread queue.
    pub fn translate_message(&mut self, msg: &Msg) -> Option<Msg> {
        if msg.message != WM_KEYDOWN {
            return None;
        }
        let ch: Option<u32> = match msg.wparam {
            VK_BACK => Some(0x08),
            VK_TAB => Some(0x09),
            VK_RETURN => Some(0x0D),
            VK_ESCAPE => Some(0x1B),
            VK_SPACE => Some(0x20),
            0x30..=0x39 => Some(msg.wparam as u32), // '0'..'9'
            0x41..=0x5A => Some((msg.wparam as u32) + 32), // 'a'..'z'
            _ => None,
        };
        let code = ch?;
        let char_msg = Msg {
            hwnd: msg.hwnd,
            message: WM_CHAR,
            wparam: code as usize,
            lparam: msg.lparam,
            time: msg.time,
            pt: msg.pt,
        };
        self.post_message(char_msg.hwnd, char_msg.message, char_msg.wparam, char_msg.lparam);
        Some(char_msg)
    }

    // -----------------------------------------------------------------------
    // Timers
    // -----------------------------------------------------------------------

    pub fn set_timer(&mut self, hwnd: u32, id: usize, elapse_ms: u32, now_ms: u64) -> usize {
        let clamped = elapse_ms.max(10);
        let thread_id = self.windows.get(&hwnd).map_or(1, |w| w.thread_id);
        let timer_id = if id == 0 {
            self.timers.len() + 1
        } else {
            id
        };
        if let Some(existing) = self
            .timers
            .iter_mut()
            .find(|t| t.hwnd == hwnd && t.id == timer_id)
        {
            existing.elapse_ms = clamped;
            existing.next_fire_ms = now_ms.saturating_add(clamped as u64);
        } else {
            self.timers.push(TimerEntry {
                hwnd,
                id: timer_id,
                elapse_ms: clamped,
                next_fire_ms: now_ms.saturating_add(clamped as u64),
                thread_id,
            });
        }
        timer_id
    }

    pub fn kill_timer(&mut self, hwnd: u32, id: usize) -> bool {
        let before = self.timers.len();
        self.timers.retain(|t| !(t.hwnd == hwnd && t.id == id));
        self.timers.len() != before
    }

    pub fn tick_timers(&mut self, now_ms: u64) -> usize {
        let mut fired = 0;
        let mut due = Vec::new();
        for t in &mut self.timers {
            if now_ms >= t.next_fire_ms {
                t.next_fire_ms = now_ms.saturating_add(t.elapse_ms as u64);
                due.push((t.thread_id, t.hwnd, t.id));
                fired += 1;
            }
        }
        for (thread_id, hwnd, id) in due {
            let msg = Msg {
                hwnd,
                message: WM_TIMER,
                wparam: id,
                lparam: 0,
                time: now_ms as u32,
                pt: self.cursor_pos,
            };
            self.queues.entry(thread_id).or_default().posted.push_back(msg);
        }
        fired
    }

    // -----------------------------------------------------------------------
    // Menus
    // -----------------------------------------------------------------------

    pub fn create_menu(&mut self) -> u32 {
        self.alloc_menu(false)
    }

    pub fn create_popup_menu(&mut self) -> u32 {
        self.alloc_menu(true)
    }

    fn alloc_menu(&mut self, is_popup: bool) -> u32 {
        let hmenu = self.next_hmenu;
        self.next_hmenu = self.next_hmenu.wrapping_add(4);
        self.menus.insert(
            hmenu,
            Menu {
                hmenu,
                is_popup,
                items: Vec::new(),
            },
        );
        hmenu
    }

    pub fn append_menu(&mut self, hmenu: u32, flags: u32, id_or_submenu: u32, text: &str) -> bool {
        let Some(menu) = self.menus.get_mut(&hmenu) else {
            return false;
        };
        let submenu = if (flags & MF_POPUP) != 0 {
            Some(id_or_submenu)
        } else {
            None
        };
        menu.items.push(MenuItem {
            id: id_or_submenu,
            text: text.to_string(),
            flags,
            submenu,
        });
        true
    }

    pub fn delete_menu(&mut self, hmenu: u32, id: u32) -> bool {
        let Some(menu) = self.menus.get_mut(&hmenu) else {
            return false;
        };
        let before = menu.items.len();
        menu.items.retain(|item| item.id != id);
        menu.items.len() != before
    }

    pub fn destroy_menu(&mut self, hmenu: u32) -> bool {
        self.menus.remove(&hmenu).is_some()
    }

    pub fn get_menu_obj(&self, hmenu: u32) -> Option<&Menu> {
        self.menus.get(&hmenu)
    }

    pub fn set_menu(&mut self, hwnd: u32, hmenu: u32) -> bool {
        if hmenu != 0 && !self.menus.contains_key(&hmenu) {
            return false;
        }
        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.menu = hmenu;
            true
        } else {
            false
        }
    }

    pub fn get_menu(&self, hwnd: u32) -> u32 {
        self.windows.get(&hwnd).map_or(0, |w| w.menu)
    }

    pub fn check_menu_item(&mut self, hmenu: u32, id: u32, checked: bool) -> bool {
        let Some(menu) = self.menus.get_mut(&hmenu) else {
            return false;
        };
        if let Some(item) = menu.items.iter_mut().find(|i| i.id == id) {
            if checked {
                item.flags |= MF_CHECKED;
            } else {
                item.flags &= !MF_CHECKED;
            }
            true
        } else {
            false
        }
    }

    pub fn enable_menu_item(&mut self, hmenu: u32, id: u32, enabled: bool) -> bool {
        let Some(menu) = self.menus.get_mut(&hmenu) else {
            return false;
        };
        if let Some(item) = menu.items.iter_mut().find(|i| i.id == id) {
            if enabled {
                item.flags &= !(MF_GRAYED | MF_DISABLED);
            } else {
                item.flags |= MF_GRAYED | MF_DISABLED;
            }
            true
        } else {
            false
        }
    }

    // -----------------------------------------------------------------------
    // Dialogs
    // -----------------------------------------------------------------------

    pub fn create_dialog(
        &mut self,
        template: &DialogTemplate,
        parent: u32,
        thread_id: u32,
    ) -> Option<u32> {
        let dlg_hwnd = self.create_window(CreateWindowParams {
            class_name: "#32770".to_string(),
            title: template.title.clone(),
            style: template.style | WS_VISIBLE | WS_CAPTION | WS_DLGFRAME,
            ex_style: template.ex_style,
            x: template.rect.left,
            y: template.rect.top,
            width: template.rect.width(),
            height: template.rect.height(),
            parent,
            menu: 0,
            thread_id,
            control_id: 0,
        })?;

        for item in &template.items {
            let _ = self.create_window(CreateWindowParams {
                class_name: item.class_name.clone(),
                title: item.text.clone(),
                style: item.style | WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                x: item.rect.left,
                y: item.rect.top,
                width: item.rect.width(),
                height: item.rect.height(),
                parent: dlg_hwnd,
                menu: 0,
                thread_id,
                control_id: item.control_id,
            });
        }

        self.dialogs.insert(
            dlg_hwnd,
            DialogState {
                ended: false,
                result: 0,
            },
        );
        let _ = self.send_message(dlg_hwnd, WM_INITDIALOG, 0, 0);
        Some(dlg_hwnd)
    }

    pub fn end_dialog(&mut self, dlg_hwnd: u32, result: i32) -> bool {
        if let Some(state) = self.dialogs.get_mut(&dlg_hwnd) {
            state.ended = true;
            state.result = result;
            true
        } else {
            false
        }
    }

    pub fn dialog_result(&self, dlg_hwnd: u32) -> Option<i32> {
        self.dialogs
            .get(&dlg_hwnd)
            .and_then(|s| s.ended.then_some(s.result))
    }

    pub fn get_dlg_item(&self, dlg_hwnd: u32, control_id: i32) -> Option<u32> {
        let dlg = self.windows.get(&dlg_hwnd)?;
        dlg.children
            .iter()
            .copied()
            .find(|&ch| self.windows.get(&ch).is_some_and(|w| w.control_id == control_id))
    }

    pub fn set_dlg_item_text(&mut self, dlg_hwnd: u32, control_id: i32, text: &str) -> bool {
        let Some(item_hwnd) = self.get_dlg_item(dlg_hwnd, control_id) else {
            return false;
        };
        self.set_window_text(item_hwnd, text)
    }

    pub fn get_dlg_item_text(&self, dlg_hwnd: u32, control_id: i32) -> Option<&str> {
        let item_hwnd = self.get_dlg_item(dlg_hwnd, control_id)?;
        self.get_window_text(item_hwnd)
    }

    /// Headless default `MessageBox` response matching Win32 default button semantics.
    pub fn message_box(&mut self, _owner: u32, _text: &str, _caption: &str, flags: u32) -> i32 {
        match flags & 0x0F {
            MB_OK | MB_OKCANCEL => IDOK,
            MB_YESNO | MB_YESNOCANCEL => IDYES,
            _ => IDOK,
        }
    }

    // -----------------------------------------------------------------------
    // Clipboard
    // -----------------------------------------------------------------------

    pub fn open_clipboard(&mut self, hwnd: u32) -> bool {
        if self.clipboard.opened_by.is_some() && self.clipboard.opened_by != Some(hwnd) {
            return false;
        }
        self.clipboard.opened_by = Some(hwnd);
        true
    }

    pub fn close_clipboard(&mut self) -> bool {
        if self.clipboard.opened_by.is_some() {
            self.clipboard.opened_by = None;
            true
        } else {
            false
        }
    }

    pub fn empty_clipboard(&mut self) -> bool {
        let Some(opener) = self.clipboard.opened_by else {
            return false;
        };
        self.clipboard.formats.clear();
        self.clipboard.owner = Some(opener);
        true
    }

    pub fn set_clipboard_data(&mut self, format: u32, data: Vec<u8>) -> bool {
        if self.clipboard.opened_by.is_none() {
            return false;
        }
        self.clipboard.formats.insert(format, data);
        true
    }

    pub fn get_clipboard_data(&self, format: u32) -> Option<&[u8]> {
        if self.clipboard.opened_by.is_none() {
            return None;
        }
        self.clipboard.formats.get(&format).map(Vec::as_slice)
    }

    pub fn is_clipboard_format_available(&self, format: u32) -> bool {
        self.clipboard.formats.contains_key(&format)
    }

    // -----------------------------------------------------------------------
    // Era-accurate GetSystemMetrics
    // -----------------------------------------------------------------------

    pub fn get_system_metrics(&self, index: i32) -> i32 {
        Self::get_system_metrics_for_era(self.era, self.screen_width, self.screen_height, index)
    }

    pub fn get_system_metrics_for_era(
        era: WindowsEra,
        screen_w: i32,
        screen_h: i32,
        index: i32,
    ) -> i32 {
        match index {
            SM_CXSCREEN | SM_CXVIRTUALSCREEN => screen_w,
            SM_CYSCREEN | SM_CYVIRTUALSCREEN => screen_h,
            SM_CXFULLSCREEN => screen_w,
            SM_CYFULLSCREEN => (screen_h - Self::taskbar_height(era)).max(0),
            SM_CXVSCROLL | SM_CYHSCROLL | SM_CYVTHUMB | SM_CXHTHUMB => match era {
                WindowsEra::Win31 => 16,
                WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => 16,
                WindowsEra::WinXp | WindowsEra::WinVista | WindowsEra::Win7 | WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => 17,
            },
            SM_CYCAPTION => match era {
                WindowsEra::Win31 => 19,
                WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => 19,
                WindowsEra::WinXp => 26,
                WindowsEra::WinVista | WindowsEra::Win7 => 22,
                WindowsEra::Win81 | WindowsEra::Win10 => 23,
                WindowsEra::Win11 => 24,
            },
            SM_CYSMCAPTION => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => 16,
                _ => 22,
            },
            SM_CXBORDER | SM_CYBORDER => 1,
            SM_CXDLGFRAME | SM_CYDLGFRAME => 3,
            SM_CXFRAME | SM_CYFRAME => match era {
                WindowsEra::Win31 => 3,
                WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 | WindowsEra::WinXp => 4,
                WindowsEra::WinVista | WindowsEra::Win7 => 8,
                WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => 4,
            },
            SM_CXPADDEDBORDER => match era {
                WindowsEra::WinVista | WindowsEra::Win7 | WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => 4,
                _ => 0,
            },
            SM_CYMENU => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => 19,
                _ => 20,
            },
            SM_CXSIZE | SM_CYSIZE => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => 18,
                WindowsEra::WinXp => 25,
                WindowsEra::WinVista | WindowsEra::Win7 => 35,
                WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => 36,
            },
            SM_CXICON | SM_CYICON => 32,
            SM_CXSMICON | SM_CYSMICON => 16,
            SM_CXCURSOR | SM_CYCURSOR => 32,
            SM_CXEDGE | SM_CYEDGE => 2,
            SM_CXMIN => 112,
            SM_CYMIN => 27,
            SM_CXDOUBLECLK | SM_CYDOUBLECLK => 4,
            SM_MOUSEPRESENT | SM_CMONITORS => 1,
            _ => 0,
        }
    }

    const fn taskbar_height(era: WindowsEra) -> i32 {
        match era {
            WindowsEra::Win31 => 0,
            WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => 28,
            WindowsEra::WinXp => 30,
            WindowsEra::WinVista | WindowsEra::Win7 | WindowsEra::Win81 | WindowsEra::Win10 => 40,
            WindowsEra::Win11 => 48,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::WS_OVERLAPPEDWINDOW;

    #[test]
    fn class_registration_and_window_tree() {
        let mut wm = WindowManager::new(WindowsEra::WinXp, 1280, 720);
        let atom = wm.register_class("MyAppClass", 0, 0x1000, 0, 1);
        assert!(atom.is_some());
        assert!(wm.register_class("myappclass", 0, 0, 0, 1).is_none());

        let parent = wm
            .create_window(CreateWindowParams {
                class_name: "MyAppClass".into(),
                title: "Main".into(),
                style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                x: 100,
                y: 80,
                width: 400,
                height: 300,
                ..Default::default()
            })
            .unwrap();

        let child = wm
            .create_window(CreateWindowParams {
                class_name: "BUTTON".into(),
                title: "OK".into(),
                style: WS_CHILD | WS_VISIBLE,
                x: 20,
                y: 20,
                width: 80,
                height: 24,
                parent,
                control_id: IDOK,
                ..Default::default()
            })
            .unwrap();

        assert_eq!(wm.enum_child_windows(parent), vec![child]);
        assert_eq!(wm.find_window(Some("MyAppClass"), Some("Main")), Some(parent));

        // Hit-test inside child button (accounting for parent frame + caption)
        let screen_pt = wm.client_to_screen(parent, Point::new(30, 30)).unwrap();
        assert_eq!(wm.window_from_point(screen_pt), child);

        // Destroying parent destroys child too
        assert!(wm.destroy_window(parent));
        assert!(!wm.is_window(parent));
        assert!(!wm.is_window(child));
        assert!(wm.unregister_class("MyAppClass"));
    }

    #[test]
    fn z_order_and_topmost_hit_testing() {
        let mut wm = WindowManager::new(WindowsEra::Win7, 1024, 768);
        wm.register_class("Box", 0, 0, 0, 0);

        let w1 = wm
            .create_window(CreateWindowParams {
                class_name: "Box".into(),
                title: "One".into(),
                style: WS_VISIBLE,
                x: 50,
                y: 50,
                width: 200,
                height: 200,
                ..Default::default()
            })
            .unwrap();
        let w2 = wm
            .create_window(CreateWindowParams {
                class_name: "Box".into(),
                title: "Two".into(),
                style: WS_VISIBLE,
                x: 100,
                y: 100,
                width: 200,
                height: 200,
                ..Default::default()
            })
            .unwrap();

        assert_eq!(wm.window_from_point(Point::new(150, 150)), w2);
        wm.set_window_pos(w1, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        assert_eq!(wm.window_from_point(Point::new(150, 150)), w1);
        wm.set_window_pos(w1, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        assert_eq!(wm.window_from_point(Point::new(150, 150)), w2);
    }

    #[test]
    fn message_queue_translate_and_timers() {
        let mut wm = WindowManager::new(WindowsEra::WinXp, 800, 600);
        wm.register_class("MsgWin", 0, 0, 0, 0);
        let hwnd = wm
            .create_window(CreateWindowParams {
                class_name: "MsgWin".into(),
                title: "Queue".into(),
                style: WS_VISIBLE,
                thread_id: 7,
                ..Default::default()
            })
            .unwrap();

        wm.post_message(hwnd, WM_KEYDOWN, 0x41, 0); // 'A'
        let (msg, cont) = wm.get_message(7, 0, 0, 0).unwrap();
        assert!(cont);
        assert_eq!(msg.message, WM_KEYDOWN);
        let translated = wm.translate_message(&msg).unwrap();
        assert_eq!(translated.message, WM_CHAR);
        assert_eq!(translated.wparam, b'a' as usize);

        let (ch_msg, _) = wm.get_message(7, 0, 0, 0).unwrap();
        assert_eq!(ch_msg.message, WM_CHAR);

        // Timer firing
        let tid = wm.set_timer(hwnd, 42, 50, 100);
        assert_eq!(tid, 42);
        assert_eq!(wm.tick_timers(140), 0);
        assert_eq!(wm.tick_timers(160), 1);
        let (tmsg, _) = wm.get_message(7, 0, 0, 0).unwrap();
        assert_eq!(tmsg.message, WM_TIMER);
        assert_eq!(tmsg.wparam, 42);
        assert!(wm.kill_timer(hwnd, 42));

        // Quit message
        wm.post_quit_message(7, 0);
        let (qmsg, cont_quit) = wm.get_message(7, 0, 0, 0).unwrap();
        assert_eq!(qmsg.message, WM_QUIT);
        assert!(!cont_quit);
    }

    #[test]
    fn menus_dialogs_clipboard_and_system_metrics() {
        let mut wm = WindowManager::new(WindowsEra::Win11, 1920, 1080);

        // Menu
        let hmenu = wm.create_menu();
        assert!(wm.append_menu(hmenu, MF_STRING, 100, "&Open"));
        assert!(wm.check_menu_item(hmenu, 100, true));
        assert_eq!(wm.get_menu_obj(hmenu).unwrap().items[0].flags & MF_CHECKED, MF_CHECKED);

        // Dialog
        let tmpl = DialogTemplate {
            title: "About".into(),
            style: WS_VISIBLE,
            ex_style: 0,
            rect: Rect::from_xywh(10, 10, 300, 180),
            items: vec![DialogItem {
                control_id: IDOK,
                class_name: "BUTTON".into(),
                text: "OK".into(),
                style: WS_VISIBLE,
                rect: Rect::from_xywh(100, 120, 80, 24),
            }],
        };
        let dlg = wm.create_dialog(&tmpl, 0, 1).unwrap();
        assert_eq!(wm.get_dlg_item_text(dlg, IDOK), Some("OK"));
        assert!(wm.set_dlg_item_text(dlg, IDOK, "Close"));
        assert_eq!(wm.get_dlg_item_text(dlg, IDOK), Some("Close"));
        assert!(wm.end_dialog(dlg, IDOK));
        assert_eq!(wm.dialog_result(dlg), Some(IDOK));

        // Clipboard
        assert!(wm.open_clipboard(dlg));
        assert!(wm.empty_clipboard());
        assert!(wm.set_clipboard_data(CF_TEXT, b"hello\0".to_vec()));
        assert!(wm.is_clipboard_format_available(CF_TEXT));
        assert_eq!(wm.get_clipboard_data(CF_TEXT), Some(&b"hello\0"[..]));
        assert!(wm.close_clipboard());

        // Era metrics
        assert_eq!(wm.get_system_metrics(SM_CXSCREEN), 1920);
        assert_eq!(wm.get_system_metrics(SM_CYFULLSCREEN), 1080 - 48);
        assert_eq!(
            WindowManager::get_system_metrics_for_era(WindowsEra::Win95, 800, 600, SM_CYCAPTION),
            19
        );
        assert_eq!(
            WindowManager::get_system_metrics_for_era(WindowsEra::WinXp, 800, 600, SM_CYCAPTION),
            26
        );
        assert_eq!(
            WindowManager::get_system_metrics_for_era(WindowsEra::Win7, 800, 600, SM_CXPADDEDBORDER),
            4
        );
    }
}
