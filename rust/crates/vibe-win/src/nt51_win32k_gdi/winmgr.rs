//! NT 5.1 Win32k Window Manager and Message Queue
//! (`ntuser/kernel/{createw,swp,visrgn,paint,input,sendmsg,focusact,capture}.c`).
//!
//! Implements:
//! - Window tree (`CreateWindowEx`, `DestroyWindow`) and Z-order management (`SetWindowPos`
//!   with `HWND_TOP`, `HWND_BOTTOM`, `HWND_TOPMOST`, `HWND_NOTOPMOST`, and sibling anchors).
//! - Visible clipping regions (`CalcVisRgn`) with parent clipping, `WS_CLIPSIBLINGS`,
//!   `WS_CLIPCHILDREN`, and per-window `hrgnClip`.
//! - Dirty update region accumulation (`InvalidateRect`, `ValidateRect`) and `BeginPaint`/`EndPaint`.
//! - Thread message queue (`SendMessage`, `PostMessage`, `PeekMessage`, `GetMessage`, timers)
//!   with NT 5.1 priority ordering: sent -> posted -> `QS_PAINT` -> `QS_TIMER`.
//! - Input state (`SetFocus`, `SetActiveWindow`, `SetCapture`, `ReleaseCapture`).

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use super::rgnobj::{CombineMode, PointL, RectL, RgnObj};

// Window styles (`winuser.h`).
pub const WS_OVERLAPPED: u32 = 0x0000_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;

// Extended window styles.
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;

// `SetWindowPos` flags.
pub const SWP_NOSIZE: u32 = 0x0001;
pub const SWP_NOMOVE: u32 = 0x0002;
pub const SWP_NOZORDER: u32 = 0x0004;
pub const SWP_NOREDRAW: u32 = 0x0008;
pub const SWP_NOACTIVATE: u32 = 0x0010;
pub const SWP_SHOWWINDOW: u32 = 0x0040;
pub const SWP_HIDEWINDOW: u32 = 0x0080;

// Window messages.
pub const WM_NULL: u32 = 0x0000;
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_WINDOWPOSCHANGED: u32 = 0x0047;
pub const WM_NCPAINT: u32 = 0x0085;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_CAPTURECHANGED: u32 = 0x0215;
pub const WM_USER: u32 = 0x0400;

// `WM_ACTIVATE` wParam values.
pub const WA_INACTIVE: usize = 0;
pub const WA_ACTIVE: usize = 1;

// `PeekMessage` removal flags.
pub const PM_NOREMOVE: u32 = 0x0000;
pub const PM_REMOVE: u32 = 0x0001;

// Queue status wake bits (`QS_*`).
pub const QS_KEY: u32 = 0x0001;
pub const QS_MOUSEMOVE: u32 = 0x0002;
pub const QS_MOUSEBUTTON: u32 = 0x0004;
pub const QS_POSTMESSAGE: u32 = 0x0008;
pub const QS_TIMER: u32 = 0x0010;
pub const QS_PAINT: u32 = 0x0020;
pub const QS_SENDMESSAGE: u32 = 0x0040;
pub const QS_ALLINPUT: u32 =
    QS_KEY | QS_MOUSEMOVE | QS_MOUSEBUTTON | QS_POSTMESSAGE | QS_TIMER | QS_PAINT | QS_SENDMESSAGE;

/// Special desktop root handle.
pub const HWND_DESKTOP: Hwnd = Hwnd(1);

/// Opaque window handle (`HWND`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Hwnd(pub u32);

impl Hwnd {
    pub const NULL: Self = Self(0);

    pub const fn is_null(self) -> bool {
        self.0 == 0
    }
}

/// Z-order placement target for `SetWindowPos` (`ntuser/kernel/swp.c`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HwndInsertAfter {
    /// Places the window at the top of the Z-order (respecting topmost band).
    Top,
    /// Places the window at the bottom of the Z-order.
    Bottom,
    /// Places the window above all non-topmost windows and sets `WS_EX_TOPMOST`.
    Topmost,
    /// Clears `WS_EX_TOPMOST` and places the window below all topmost windows.
    NotTopmost,
    /// Places the window immediately after the specified sibling handle.
    After(Hwnd),
}

/// Errors returned by window manager operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinMgrError {
    InvalidWindow,
    InvalidParent,
    CannotDestroyDesktop,
    AlreadyInPaint,
    NotInPaint,
}

/// Win32 `MSG` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Msg {
    pub hwnd: Hwnd,
    pub message: u32,
    pub wparam: usize,
    pub lparam: isize,
    pub time: u32,
    pub pt: PointL,
}

/// Win32 `PAINTSTRUCT` returned by `BeginPaint`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaintStruct {
    pub hdc: u32,
    pub f_erase: bool,
    pub rc_paint: RectL,
    pub f_restore: bool,
    pub f_inc_update: bool,
}

/// Parameters for `CreateWindowEx`.
#[derive(Debug, Clone)]
pub struct CreateWindowParams {
    pub ex_style: u32,
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub parent: Option<Hwnd>,
}

impl CreateWindowParams {
    pub fn new(
        class_name: impl Into<String>,
        title: impl Into<String>,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> Self {
        Self {
            ex_style: 0,
            class_name: class_name.into(),
            title: title.into(),
            style,
            x,
            y,
            width,
            height,
            parent: None,
        }
    }

    pub fn with_ex_style(mut self, ex_style: u32) -> Self {
        self.ex_style = ex_style;
        self
    }

    pub fn with_parent(mut self, parent: Hwnd) -> Self {
        self.parent = Some(parent);
        self
    }
}

/// Per-window kernel record (`WND` / `PWND`).
#[derive(Debug, Clone)]
pub struct WindowRecord {
    pub hwnd: Hwnd,
    pub class_name: String,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub parent: Option<Hwnd>,
    /// Children ordered front-to-back (index 0 is highest in Z-order).
    pub children: Vec<Hwnd>,
    /// Outer window rectangle in screen coordinates.
    pub rc_window: RectL,
    /// Client rectangle in screen coordinates.
    pub rc_client: RectL,
    /// Optional per-window clipping region (`hrgnClip`) in screen coordinates.
    pub clip_rgn: Option<RgnObj>,
    /// Accumulated dirty update region (`hrgnUpdate`) in screen coordinates.
    pub update_rgn: RgnObj,
    pub erase_bkgnd: bool,
    pub send_ncpaint: bool,
    pub in_paint: bool,
    pub active_paint_hdc: u32,
}

impl WindowRecord {
    pub const fn is_visible(&self) -> bool {
        (self.style & WS_VISIBLE) != 0
    }

    pub const fn is_topmost(&self) -> bool {
        (self.ex_style & WS_EX_TOPMOST) != 0
    }

    pub const fn is_disabled(&self) -> bool {
        (self.style & WS_DISABLED) != 0
    }

    pub const fn is_child(&self) -> bool {
        (self.style & WS_CHILD) != 0
    }
}

/// Per-thread timer entry (`TIMER`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimerEntry {
    pub hwnd: Hwnd,
    pub id: usize,
    pub interval_ms: u32,
    pub next_fire_ms: u32,
    pub fired: bool,
}

/// NT 5.1 Win32k Window Manager and Thread Message Queue.
#[derive(Debug)]
pub struct WindowManager {
    windows: BTreeMap<Hwnd, WindowRecord>,
    next_hwnd: u32,
    next_hdc: u32,
    now_ms: u32,
    cursor_pt: PointL,
    focus_hwnd: Option<Hwnd>,
    active_hwnd: Option<Hwnd>,
    capture_hwnd: Option<Hwnd>,
    sent_queue: VecDeque<Msg>,
    posted_queue: VecDeque<Msg>,
    timers: Vec<TimerEntry>,
    quit_posted: bool,
    quit_code: usize,
    wake_bits: u32,
}

impl WindowManager {
    /// Creates a new window manager with a desktop root window of `desktop_width x desktop_height`.
    pub fn new(desktop_width: i32, desktop_height: i32) -> Self {
        let mut windows = BTreeMap::new();
        let desktop_rect = RectL::new(0, 0, desktop_width.max(0), desktop_height.max(0));
        windows.insert(
            HWND_DESKTOP,
            WindowRecord {
                hwnd: HWND_DESKTOP,
                class_name: String::from("#32769"),
                title: String::from("Desktop"),
                style: WS_VISIBLE | WS_CLIPCHILDREN,
                ex_style: 0,
                parent: None,
                children: Vec::new(),
                rc_window: desktop_rect,
                rc_client: desktop_rect,
                clip_rgn: None,
                update_rgn: RgnObj::new_empty(),
                erase_bkgnd: false,
                send_ncpaint: false,
                in_paint: false,
                active_paint_hdc: 0,
            },
        );
        Self {
            windows,
            next_hwnd: 2,
            next_hdc: 0x1000,
            now_ms: 0,
            cursor_pt: PointL::new(0, 0),
            focus_hwnd: None,
            active_hwnd: None,
            capture_hwnd: None,
            sent_queue: VecDeque::new(),
            posted_queue: VecDeque::new(),
            timers: Vec::new(),
            quit_posted: false,
            quit_code: 0,
            wake_bits: 0,
        }
    }

    pub fn window(&self, hwnd: Hwnd) -> Option<&WindowRecord> {
        self.windows.get(&hwnd)
    }

    pub fn focus_window(&self) -> Option<Hwnd> {
        self.focus_hwnd
    }

    pub fn active_window(&self) -> Option<Hwnd> {
        self.active_hwnd
    }

    pub fn capture_window(&self) -> Option<Hwnd> {
        self.capture_hwnd
    }

    pub fn wake_bits(&self) -> u32 {
        self.wake_bits
    }

    pub fn current_time_ms(&self) -> u32 {
        self.now_ms
    }

    pub fn set_cursor_pos(&mut self, pt: PointL) {
        self.cursor_pt = pt;
    }

    /// Returns the front-to-back Z-order slice of children under `parent`.
    pub fn z_order(&self, parent: Hwnd) -> Option<&[Hwnd]> {
        self.windows.get(&parent).map(|w| w.children.as_slice())
    }

    /// Creates a new window (`xxxCreateWindowEx` in `ntuser/kernel/createw.c`).
    pub fn create_window_ex(&mut self, params: CreateWindowParams) -> Result<Hwnd, WinMgrError> {
        let parent_hwnd = params.parent.unwrap_or(HWND_DESKTOP);
        let parent_origin = {
            let parent = self
                .windows
                .get(&parent_hwnd)
                .ok_or(WinMgrError::InvalidParent)?;
            if (params.style & WS_CHILD) != 0 {
                PointL::new(parent.rc_client.left, parent.rc_client.top)
            } else {
                PointL::new(0, 0)
            }
        };

        let hwnd = Hwnd(self.next_hwnd);
        self.next_hwnd = self.next_hwnd.wrapping_add(1).max(2);

        let left = parent_origin.x + params.x;
        let top = parent_origin.y + params.y;
        let rc_window = RectL::new(
            left,
            top,
            left + params.width.max(0),
            top + params.height.max(0),
        );
        let rc_client = compute_client_rect(rc_window, params.style);
        let visible = (params.style & WS_VISIBLE) != 0;
        let topmost = (params.ex_style & WS_EX_TOPMOST) != 0;

        let update_rgn = if visible && !rc_client.is_empty() {
            RgnObj::from_rect(rc_client)
        } else {
            RgnObj::new_empty()
        };

        let rec = WindowRecord {
            hwnd,
            class_name: params.class_name,
            title: params.title,
            style: params.style,
            ex_style: params.ex_style,
            parent: Some(parent_hwnd),
            children: Vec::new(),
            rc_window,
            rc_client,
            clip_rgn: None,
            update_rgn,
            erase_bkgnd: visible,
            send_ncpaint: visible,
            in_paint: false,
            active_paint_hdc: 0,
        };

        self.windows.insert(hwnd, rec);
        self.insert_into_z_order(parent_hwnd, hwnd, if topmost {
            HwndInsertAfter::Topmost
        } else {
            HwndInsertAfter::Top
        });

        self.enqueue_sent(hwnd, WM_CREATE, 0, 0);
        if visible {
            self.enqueue_sent(hwnd, WM_SHOWWINDOW, 1, 0);
        }
        self.recompute_paint_wake_bit();
        Ok(hwnd)
    }

    /// Destroys a window and its descendants (`xxxDestroyWindow` in `ntuser/kernel/createw.c`).
    pub fn destroy_window(&mut self, hwnd: Hwnd) -> Result<(), WinMgrError> {
        if hwnd == HWND_DESKTOP {
            return Err(WinMgrError::CannotDestroyDesktop);
        }
        if !self.windows.contains_key(&hwnd) {
            return Err(WinMgrError::InvalidWindow);
        }

        // Destroy children first (bottom-up cleanup).
        let children = self.windows[&hwnd].children.clone();
        for child in children {
            let _ = self.destroy_window(child);
        }

        let parent = self.windows[&hwnd].parent;
        let old_rect = self.windows[&hwnd].rc_window;
        let was_visible = self.windows[&hwnd].is_visible();

        // Clear focus / active / capture if they point to this window.
        if self.capture_hwnd == Some(hwnd) {
            self.capture_hwnd = None;
        }
        if self.focus_hwnd == Some(hwnd) {
            self.focus_hwnd = parent.filter(|&p| p != HWND_DESKTOP);
        }
        if self.active_hwnd == Some(hwnd) {
            self.active_hwnd = parent.filter(|&p| p != HWND_DESKTOP);
        }

        self.enqueue_sent(hwnd, WM_DESTROY, 0, 0);

        if let Some(p) = parent {
            if let Some(p_rec) = self.windows.get_mut(&p) {
                p_rec.children.retain(|&c| c != hwnd);
            }
        }

        self.timers.retain(|t| t.hwnd != hwnd);
        self.windows.remove(&hwnd);

        // Invalidate the exposed region on the parent and siblings beneath.
        if was_visible && !old_rect.is_empty() {
            if let Some(p) = parent {
                let exposed = RgnObj::from_rect(old_rect);
                self.invalidate_exposed_area(p, &exposed);
            }
        }

        self.recompute_paint_wake_bit();
        self.recompute_timer_wake_bit();
        Ok(())
    }

    /// Moves, resizes, shows/hides, or changes Z-order of a window (`xxxSetWindowPos` in `swp.c`).
    pub fn set_window_pos(
        &mut self,
        hwnd: Hwnd,
        insert_after: HwndInsertAfter,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> Result<(), WinMgrError> {
        if hwnd == HWND_DESKTOP || !self.windows.contains_key(&hwnd) {
            return Err(WinMgrError::InvalidWindow);
        }

        let parent_hwnd = self.windows[&hwnd].parent.unwrap_or(HWND_DESKTOP);
        let old_rect = self.windows[&hwnd].rc_window;
        let old_visible = self.windows[&hwnd].is_visible();

        // 1. Z-order update.
        if (flags & SWP_NOZORDER) == 0 {
            match insert_after {
                HwndInsertAfter::Topmost => {
                    if let Some(w) = self.windows.get_mut(&hwnd) {
                        w.ex_style |= WS_EX_TOPMOST;
                    }
                }
                HwndInsertAfter::NotTopmost => {
                    if let Some(w) = self.windows.get_mut(&hwnd) {
                        w.ex_style &= !WS_EX_TOPMOST;
                    }
                }
                _ => {}
            }
            self.insert_into_z_order(parent_hwnd, hwnd, insert_after);
        }

        // 2. Geometry update.
        let parent_origin = {
            let p = &self.windows[&parent_hwnd];
            if self.windows[&hwnd].is_child() {
                PointL::new(p.rc_client.left, p.rc_client.top)
            } else {
                PointL::new(0, 0)
            }
        };

        let (new_rect, dx, dy, moved, resized) = {
            let w = self.windows.get_mut(&hwnd).unwrap();
            let cur = w.rc_window;
            let new_left = if (flags & SWP_NOMOVE) != 0 {
                cur.left
            } else {
                parent_origin.x + x
            };
            let new_top = if (flags & SWP_NOMOVE) != 0 {
                cur.top
            } else {
                parent_origin.y + y
            };
            let new_w = if (flags & SWP_NOSIZE) != 0 {
                cur.width()
            } else {
                cx.max(0)
            };
            let new_h = if (flags & SWP_NOSIZE) != 0 {
                cur.height()
            } else {
                cy.max(0)
            };
            let nr = RectL::new(new_left, new_top, new_left + new_w, new_top + new_h);
            let dx = nr.left - cur.left;
            let dy = nr.top - cur.top;
            let moved = dx != 0 || dy != 0;
            let resized = nr.width() != cur.width() || nr.height() != cur.height();
            w.rc_window = nr;
            w.rc_client = compute_client_rect(nr, w.style);
            if moved {
                let _ = w.update_rgn.offset_rgn(dx, dy);
                if let Some(ref mut cr) = w.clip_rgn {
                    let _ = cr.offset_rgn(dx, dy);
                }
            }
            if (flags & SWP_SHOWWINDOW) != 0 {
                w.style |= WS_VISIBLE;
            }
            if (flags & SWP_HIDEWINDOW) != 0 {
                w.style &= !WS_VISIBLE;
            }
            (nr, dx, dy, moved, resized)
        };

        // Shift child windows when the parent moves.
        if moved {
            self.offset_descendants(hwnd, dx, dy);
        }

        let new_visible = self.windows[&hwnd].is_visible();

        // 3. Invalidation unless SWP_NOREDRAW.
        if (flags & SWP_NOREDRAW) == 0 {
            if old_visible && (moved || resized || !new_visible) {
                let old_rgn = RgnObj::from_rect(old_rect);
                let new_rgn = if new_visible {
                    RgnObj::from_rect(new_rect)
                } else {
                    RgnObj::new_empty()
                };
                let mut exposed = RgnObj::new_empty();
                exposed.combine_rgn(&old_rgn, &new_rgn, CombineMode::Diff);
                if !exposed.is_empty() {
                    self.invalidate_exposed_area(parent_hwnd, &exposed);
                }
            }
            if new_visible && (resized || !old_visible || (flags & SWP_NOZORDER) == 0) {
                let _ = self.invalidate_rect(hwnd, None, true);
            }
        }

        // 4. Activation unless SWP_NOACTIVATE.
        if (flags & SWP_NOACTIVATE) == 0 && new_visible && !self.windows[&hwnd].is_child() {
            let _ = self.set_active_window(Some(hwnd));
        }

        // 5. Notifications.
        self.enqueue_sent(hwnd, WM_WINDOWPOSCHANGED, 0, 0);
        if moved {
            let lparam = ((new_rect.left as u16 as usize) | ((new_rect.top as u16 as usize) << 16))
                as isize;
            self.enqueue_sent(hwnd, WM_MOVE, 0, lparam);
        }
        if resized {
            let rc_c = self.windows[&hwnd].rc_client;
            let lparam =
                ((rc_c.width() as u16 as usize) | ((rc_c.height() as u16 as usize) << 16)) as isize;
            self.enqueue_sent(hwnd, WM_SIZE, 0, lparam);
        }
        if old_visible != new_visible {
            self.enqueue_sent(hwnd, WM_SHOWWINDOW, usize::from(new_visible), 0);
        }

        self.recompute_paint_wake_bit();
        Ok(())
    }

    /// Sets or clears a window's custom clipping region (`SetWindowRgn`).
    pub fn set_window_rgn(&mut self, hwnd: Hwnd, rgn: Option<RgnObj>) -> Result<(), WinMgrError> {
        let w = self
            .windows
            .get_mut(&hwnd)
            .ok_or(WinMgrError::InvalidWindow)?;
        w.clip_rgn = rgn;
        Ok(())
    }

    /// Computes the visible clipping region (`CalcVisRgn` / `CalcWindowVisRgn` in `visrgn.c`)
    /// in screen coordinates.
    pub fn calc_vis_rgn(&self, hwnd: Hwnd, client: bool) -> RgnObj {
        let Some(w) = self.windows.get(&hwnd) else {
            return RgnObj::new_empty();
        };
        if !self.is_effectively_visible(hwnd) {
            return RgnObj::new_empty();
        }

        // Start with the window's client or window rectangle, intersected with hrgnClip.
        let base_rect = if client { w.rc_client } else { w.rc_window };
        let mut vis = RgnObj::from_rect(base_rect);
        if let Some(ref clip) = w.clip_rgn {
            let mut next = RgnObj::new_empty();
            next.combine_rgn(&vis, clip, CombineMode::And);
            vis = next;
        }
        if vis.is_empty() {
            return vis;
        }

        // Walk ancestors: intersect with each ancestor's client rect and subtract
        // visible siblings above the child in Z-order (when WS_CLIPSIBLINGS or top-level).
        let mut cur = hwnd;
        while let Some(parent_hwnd) = self.windows.get(&cur).and_then(|r| r.parent) {
            let Some(parent) = self.windows.get(&parent_hwnd) else {
                break;
            };
            let parent_client = RgnObj::from_rect(parent.rc_client);
            let mut clipped = RgnObj::new_empty();
            clipped.combine_rgn(&vis, &parent_client, CombineMode::And);
            vis = clipped;
            if vis.is_empty() {
                return vis;
            }

            let cur_rec = &self.windows[&cur];
            let clip_siblings =
                parent_hwnd == HWND_DESKTOP || (cur_rec.style & WS_CLIPSIBLINGS) != 0;
            if clip_siblings {
                for &sib_hwnd in &parent.children {
                    if sib_hwnd == cur {
                        break; // Reached ourselves; remaining siblings are below us in Z-order.
                    }
                    if let Some(sib) = self.windows.get(&sib_hwnd) {
                        if sib.is_visible() {
                            let sib_rgn = self.window_outer_rgn(sib);
                            let mut next = RgnObj::new_empty();
                            next.combine_rgn(&vis, &sib_rgn, CombineMode::Diff);
                            vis = next;
                            if vis.is_empty() {
                                return vis;
                            }
                        }
                    }
                }
            }
            cur = parent_hwnd;
        }

        // If WS_CLIPCHILDREN is set, subtract visible direct children.
        if (w.style & WS_CLIPCHILDREN) != 0 {
            for &child_hwnd in &w.children {
                if let Some(child) = self.windows.get(&child_hwnd) {
                    if child.is_visible() {
                        let child_rgn = self.window_outer_rgn(child);
                        let mut next = RgnObj::new_empty();
                        next.combine_rgn(&vis, &child_rgn, CombineMode::Diff);
                        vis = next;
                        if vis.is_empty() {
                            return vis;
                        }
                    }
                }
            }
        }

        vis
    }

    /// Accumulates a dirty rectangle into the window's update region (`InvalidateRect`).
    ///
    /// `rect` is in client coordinates; `None` invalidates the entire client area.
    pub fn invalidate_rect(
        &mut self,
        hwnd: Hwnd,
        rect: Option<RectL>,
        erase: bool,
    ) -> Result<(), WinMgrError> {
        let rc_screen = {
            let w = self
                .windows
                .get(&hwnd)
                .ok_or(WinMgrError::InvalidWindow)?;
            match rect {
                None => w.rc_client,
                Some(r) => r
                    .normalized()
                    .offset(w.rc_client.left, w.rc_client.top)
                    .intersect(w.rc_client),
            }
        };
        let rgn = RgnObj::from_rect(rc_screen);
        self.invalidate_rgn_screen(hwnd, &rgn, erase)
    }

    /// Accumulates a client-coordinate region into the window's update region (`InvalidateRgn`).
    pub fn invalidate_rgn(
        &mut self,
        hwnd: Hwnd,
        rgn: &RgnObj,
        erase: bool,
    ) -> Result<(), WinMgrError> {
        let mut screen_rgn = rgn.clone();
        let origin = {
            let w = self
                .windows
                .get(&hwnd)
                .ok_or(WinMgrError::InvalidWindow)?;
            PointL::new(w.rc_client.left, w.rc_client.top)
        };
        let _ = screen_rgn.offset_rgn(origin.x, origin.y);
        self.invalidate_rgn_screen(hwnd, &screen_rgn, erase)
    }

    /// Subtracts a client-coordinate rectangle from the window's update region (`ValidateRect`).
    ///
    /// `None` validates the entire client area.
    pub fn validate_rect(&mut self, hwnd: Hwnd, rect: Option<RectL>) -> Result<(), WinMgrError> {
        let w = self
            .windows
            .get_mut(&hwnd)
            .ok_or(WinMgrError::InvalidWindow)?;
        match rect {
            None => {
                w.update_rgn.set_empty();
                w.erase_bkgnd = false;
            }
            Some(r) => {
                let rc_screen = r.normalized().offset(w.rc_client.left, w.rc_client.top);
                let sub = RgnObj::from_rect(rc_screen);
                let mut next = RgnObj::new_empty();
                next.combine_rgn(&w.update_rgn, &sub, CombineMode::Diff);
                w.update_rgn = next;
                if w.update_rgn.is_empty() {
                    w.erase_bkgnd = false;
                }
            }
        }
        self.recompute_paint_wake_bit();
        Ok(())
    }

    /// Begins painting a window (`xxxBeginPaint` in `ntuser/kernel/paint.c`).
    ///
    /// Validates `hrgnUpdate`, computes client-relative `rc_paint` clipped to `CalcVisRgn`,
    /// emits `WM_NCPAINT` / `WM_ERASEBKGND` when flagged, and updates `QS_PAINT`.
    pub fn begin_paint(&mut self, hwnd: Hwnd) -> Result<PaintStruct, WinMgrError> {
        let (rc_client, update_rgn, send_nc, send_erase) = {
            let w = self
                .windows
                .get(&hwnd)
                .ok_or(WinMgrError::InvalidWindow)?;
            if w.in_paint {
                return Err(WinMgrError::AlreadyInPaint);
            }
            (
                w.rc_client,
                w.update_rgn.clone(),
                w.send_ncpaint,
                w.erase_bkgnd,
            )
        };

        let vis = self.calc_vis_rgn(hwnd, true);
        let mut paint_rgn = RgnObj::new_empty();
        paint_rgn.combine_rgn(&update_rgn, &vis, CombineMode::And);

        let hdc = self.next_hdc;
        self.next_hdc = self.next_hdc.wrapping_add(1).max(0x1000);

        if send_nc {
            self.enqueue_sent(hwnd, WM_NCPAINT, 1, 0);
        }

        let rc_paint_screen = paint_rgn.bounds();
        let rc_paint_client = if rc_paint_screen.is_empty() {
            RectL::EMPTY
        } else {
            rc_paint_screen.offset(-rc_client.left, -rc_client.top)
        };

        if let Some(w) = self.windows.get_mut(&hwnd) {
            w.update_rgn.set_empty();
            w.send_ncpaint = false;
            w.erase_bkgnd = false;
            w.in_paint = true;
            w.active_paint_hdc = hdc;
        }

        let f_erase = send_erase && !rc_paint_client.is_empty();
        if f_erase {
            self.enqueue_sent(hwnd, WM_ERASEBKGND, hdc as usize, 0);
        }

        self.recompute_paint_wake_bit();

        Ok(PaintStruct {
            hdc,
            f_erase,
            rc_paint: rc_paint_client,
            f_restore: false,
            f_inc_update: false,
        })
    }

    /// Completes painting (`xxxEndPaint` in `ntuser/kernel/paint.c`).
    pub fn end_paint(&mut self, hwnd: Hwnd, ps: &PaintStruct) -> Result<(), WinMgrError> {
        let w = self
            .windows
            .get_mut(&hwnd)
            .ok_or(WinMgrError::InvalidWindow)?;
        if !w.in_paint || w.active_paint_hdc != ps.hdc {
            return Err(WinMgrError::NotInPaint);
        }
        w.in_paint = false;
        w.active_paint_hdc = 0;
        self.recompute_paint_wake_bit();
        Ok(())
    }

    /// Queues a synchronous/inter-thread sent message (`QS_SENDMESSAGE`).
    pub fn send_message(&mut self, hwnd: Hwnd, message: u32, wparam: usize, lparam: isize) {
        self.enqueue_sent(hwnd, message, wparam, lparam);
    }

    /// Posts an asynchronous message to the thread's posted queue (`PostMessage`, `QS_POSTMESSAGE`).
    pub fn post_message(&mut self, hwnd: Hwnd, message: u32, wparam: usize, lparam: isize) {
        self.posted_queue.push_back(Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: self.now_ms,
            pt: self.cursor_pt,
        });
        self.wake_bits |= QS_POSTMESSAGE;
    }

    /// Posts `WM_QUIT` with `exit_code` (`PostQuitMessage`).
    pub fn post_quit_message(&mut self, exit_code: usize) {
        self.quit_posted = true;
        self.quit_code = exit_code;
        self.wake_bits |= QS_POSTMESSAGE;
    }

    /// Installs or updates a periodic timer (`SetTimer`).
    pub fn set_timer(&mut self, hwnd: Hwnd, id: usize, interval_ms: u32) -> usize {
        let interval = interval_ms.max(1);
        let next_fire = self.now_ms.wrapping_add(interval);
        if let Some(existing) = self
            .timers
            .iter_mut()
            .find(|t| t.hwnd == hwnd && t.id == id)
        {
            existing.interval_ms = interval;
            existing.next_fire_ms = next_fire;
            existing.fired = false;
        } else {
            self.timers.push(TimerEntry {
                hwnd,
                id,
                interval_ms: interval,
                next_fire_ms: next_fire,
                fired: false,
            });
        }
        self.recompute_timer_wake_bit();
        id
    }

    /// Removes a timer (`KillTimer`).
    pub fn kill_timer(&mut self, hwnd: Hwnd, id: usize) -> bool {
        let before = self.timers.len();
        self.timers.retain(|t| !(t.hwnd == hwnd && t.id == id));
        self.recompute_timer_wake_bit();
        self.timers.len() != before
    }

    /// Advances the virtual system tick clock and marks expired timers (`QS_TIMER`).
    pub fn advance_time(&mut self, delta_ms: u32) {
        self.now_ms = self.now_ms.wrapping_add(delta_ms);
        for timer in &mut self.timers {
            if !timer.fired && self.now_ms.wrapping_sub(timer.next_fire_ms) < 0x8000_0000 {
                timer.fired = true;
            }
        }
        self.recompute_timer_wake_bit();
    }

    /// Inspects or removes the next highest-priority message (`xxxInternalGetMessage` / `PeekMessage`).
    ///
    /// Exact NT 5.1 priority order:
    /// 1. Sent messages (`QS_SENDMESSAGE`)
    /// 2. Posted messages (`QS_POSTMESSAGE`, including `WM_QUIT` after posted queue drains)
    /// 3. Synthesized `WM_PAINT` (`QS_PAINT`)
    /// 4. Synthesized `WM_TIMER` (`QS_TIMER`)
    pub fn peek_message(
        &mut self,
        hwnd_filter: Option<Hwnd>,
        msg_min: u32,
        msg_max: u32,
        remove_flags: u32,
    ) -> Option<Msg> {
        let remove = (remove_flags & PM_REMOVE) != 0;

        // 1. Sent messages (highest priority: QS_SENDMESSAGE).
        if let Some(pos) = self
            .sent_queue
            .iter()
            .position(|m| msg_matches(m, hwnd_filter, msg_min, msg_max))
        {
            let msg = if remove {
                self.sent_queue.remove(pos).unwrap()
            } else {
                self.sent_queue[pos]
            };
            if self.sent_queue.is_empty() {
                self.wake_bits &= !QS_SENDMESSAGE;
            }
            return Some(msg);
        }

        // 2. Posted messages (QS_POSTMESSAGE).
        if let Some(pos) = self
            .posted_queue
            .iter()
            .position(|m| msg_matches(m, hwnd_filter, msg_min, msg_max))
        {
            let msg = if remove {
                self.posted_queue.remove(pos).unwrap()
            } else {
                self.posted_queue[pos]
            };
            if self.posted_queue.is_empty() && !self.quit_posted {
                self.wake_bits &= !QS_POSTMESSAGE;
            }
            return Some(msg);
        }

        // WM_QUIT is delivered once the posted queue is empty.
        if self.quit_posted && msg_range_matches(WM_QUIT, msg_min, msg_max) {
            let msg = Msg {
                hwnd: Hwnd::NULL,
                message: WM_QUIT,
                wparam: self.quit_code,
                lparam: 0,
                time: self.now_ms,
                pt: self.cursor_pt,
            };
            if remove {
                self.quit_posted = false;
                if self.posted_queue.is_empty() {
                    self.wake_bits &= !QS_POSTMESSAGE;
                }
            }
            return Some(msg);
        }

        // 3. Synthesized WM_PAINT (QS_PAINT).
        if msg_range_matches(WM_PAINT, msg_min, msg_max) {
            if let Some(paint_hwnd) = self.find_paint_window(hwnd_filter) {
                return Some(Msg {
                    hwnd: paint_hwnd,
                    message: WM_PAINT,
                    wparam: 0,
                    lparam: 0,
                    time: self.now_ms,
                    pt: self.cursor_pt,
                });
            }
        }

        // 4. Synthesized WM_TIMER (QS_TIMER).
        if msg_range_matches(WM_TIMER, msg_min, msg_max) {
            if let Some(idx) = self.timers.iter().position(|t| {
                t.fired && hwnd_filter.map_or(true, |f| f == t.hwnd)
            }) {
                let timer = &mut self.timers[idx];
                let msg = Msg {
                    hwnd: timer.hwnd,
                    message: WM_TIMER,
                    wparam: timer.id,
                    lparam: 0,
                    time: self.now_ms,
                    pt: self.cursor_pt,
                };
                if remove {
                    timer.fired = false;
                    timer.next_fire_ms = self.now_ms.wrapping_add(timer.interval_ms);
                    self.recompute_timer_wake_bit();
                }
                return Some(msg);
            }
        }

        None
    }

    /// Removes and returns the next highest-priority message (`GetMessage`).
    pub fn get_message(
        &mut self,
        hwnd_filter: Option<Hwnd>,
        msg_min: u32,
        msg_max: u32,
    ) -> Option<Msg> {
        self.peek_message(hwnd_filter, msg_min, msg_max, PM_REMOVE)
    }

    /// Sets keyboard focus (`xxxSetFocus` in `ntuser/kernel/focusact.c`).
    ///
    /// Sends `WM_KILLFOCUS` to the previous focus window and `WM_SETFOCUS` to the new one.
    pub fn set_focus(&mut self, hwnd: Option<Hwnd>) -> Result<Option<Hwnd>, WinMgrError> {
        if let Some(h) = hwnd {
            let w = self.windows.get(&h).ok_or(WinMgrError::InvalidWindow)?;
            if w.is_disabled() {
                return Ok(self.focus_hwnd);
            }
        }
        let prev = self.focus_hwnd;
        if prev == hwnd {
            return Ok(prev);
        }
        self.focus_hwnd = hwnd;
        if let Some(old_h) = prev {
            self.enqueue_sent(old_h, WM_KILLFOCUS, hwnd.map_or(0, |h| h.0 as usize), 0);
        }
        if let Some(new_h) = hwnd {
            self.enqueue_sent(new_h, WM_SETFOCUS, prev.map_or(0, |h| h.0 as usize), 0);
        }
        Ok(prev)
    }

    /// Sets the active top-level window (`xxxSetActiveWindow` in `ntuser/kernel/focusact.c`).
    ///
    /// Sends `WM_ACTIVATE(WA_INACTIVE)` to the old active window and `WM_ACTIVATE(WA_ACTIVE)`
    /// to the new one, and moves focus to the newly activated window.
    pub fn set_active_window(&mut self, hwnd: Option<Hwnd>) -> Result<Option<Hwnd>, WinMgrError> {
        if let Some(h) = hwnd {
            let w = self.windows.get(&h).ok_or(WinMgrError::InvalidWindow)?;
            if w.is_disabled() || w.is_child() {
                return Ok(self.active_hwnd);
            }
        }
        let prev = self.active_hwnd;
        if prev == hwnd {
            return Ok(prev);
        }
        self.active_hwnd = hwnd;
        if let Some(old_h) = prev {
            self.enqueue_sent(
                old_h,
                WM_ACTIVATE,
                WA_INACTIVE,
                hwnd.map_or(0, |h| h.0 as isize),
            );
        }
        if let Some(new_h) = hwnd {
            self.enqueue_sent(
                new_h,
                WM_ACTIVATE,
                WA_ACTIVE,
                prev.map_or(0, |h| h.0 as isize),
            );
            let _ = self.set_focus(Some(new_h));
        } else {
            let _ = self.set_focus(None);
        }
        Ok(prev)
    }

    /// Captures mouse input to `hwnd` (`xxxSetCapture` in `ntuser/kernel/capture.c`).
    pub fn set_capture(&mut self, hwnd: Hwnd) -> Result<Option<Hwnd>, WinMgrError> {
        if !self.windows.contains_key(&hwnd) {
            return Err(WinMgrError::InvalidWindow);
        }
        let prev = self.capture_hwnd;
        if prev == Some(hwnd) {
            return Ok(prev);
        }
        self.capture_hwnd = Some(hwnd);
        if let Some(old_h) = prev {
            self.enqueue_sent(old_h, WM_CAPTURECHANGED, 0, hwnd.0 as isize);
        }
        Ok(prev)
    }

    /// Releases mouse capture (`xxxReleaseCapture` in `ntuser/kernel/capture.c`).
    pub fn release_capture(&mut self) -> bool {
        if let Some(old_h) = self.capture_hwnd.take() {
            self.enqueue_sent(old_h, WM_CAPTURECHANGED, 0, 0);
            true
        } else {
            false
        }
    }

    // --- Internal helpers ---

    fn enqueue_sent(&mut self, hwnd: Hwnd, message: u32, wparam: usize, lparam: isize) {
        self.sent_queue.push_back(Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: self.now_ms,
            pt: self.cursor_pt,
        });
        self.wake_bits |= QS_SENDMESSAGE;
    }

    fn insert_into_z_order(
        &mut self,
        parent_hwnd: Hwnd,
        hwnd: Hwnd,
        insert_after: HwndInsertAfter,
    ) {
        let is_topmost = self.windows.get(&hwnd).map_or(false, |w| w.is_topmost());

        // Snapshot topmost flags of siblings before mutating parent.children.
        let sibling_list = self
            .windows
            .get(&parent_hwnd)
            .map(|p| p.children.clone())
            .unwrap_or_default();
        let mut children: Vec<Hwnd> = sibling_list
            .into_iter()
            .filter(|&c| c != hwnd)
            .collect();

        let first_non_topmost = children
            .iter()
            .position(|c| !self.windows.get(c).map_or(false, |w| w.is_topmost()))
            .unwrap_or(children.len());

        let idx = match insert_after {
            HwndInsertAfter::Topmost => 0,
            HwndInsertAfter::NotTopmost => first_non_topmost,
            HwndInsertAfter::Top => {
                if is_topmost {
                    0
                } else {
                    first_non_topmost
                }
            }
            HwndInsertAfter::Bottom => {
                if is_topmost {
                    first_non_topmost
                } else {
                    children.len()
                }
            }
            HwndInsertAfter::After(target) => {
                if let Some(pos) = children.iter().position(|&c| c == target) {
                    let desired = pos + 1;
                    if is_topmost {
                        desired.min(first_non_topmost)
                    } else {
                        desired.max(first_non_topmost)
                    }
                } else if is_topmost {
                    0
                } else {
                    first_non_topmost
                }
            }
        };

        children.insert(idx, hwnd);
        if let Some(parent) = self.windows.get_mut(&parent_hwnd) {
            parent.children = children;
        }
    }

    fn offset_descendants(&mut self, parent: Hwnd, dx: i32, dy: i32) {
        let children = self
            .windows
            .get(&parent)
            .map(|w| w.children.clone())
            .unwrap_or_default();
        for child in children {
            if let Some(c) = self.windows.get_mut(&child) {
                if c.is_child() {
                    c.rc_window = c.rc_window.offset(dx, dy);
                    c.rc_client = c.rc_client.offset(dx, dy);
                    let _ = c.update_rgn.offset_rgn(dx, dy);
                    if let Some(ref mut cr) = c.clip_rgn {
                        let _ = cr.offset_rgn(dx, dy);
                    }
                }
            }
            self.offset_descendants(child, dx, dy);
        }
    }

    fn invalidate_rgn_screen(
        &mut self,
        hwnd: Hwnd,
        rgn: &RgnObj,
        erase: bool,
    ) -> Result<(), WinMgrError> {
        let w = self
            .windows
            .get_mut(&hwnd)
            .ok_or(WinMgrError::InvalidWindow)?;
        if rgn.is_empty() || w.rc_client.is_empty() {
            return Ok(());
        }
        let client_rgn = RgnObj::from_rect(w.rc_client);
        let mut clipped = RgnObj::new_empty();
        clipped.combine_rgn(rgn, &client_rgn, CombineMode::And);
        if clipped.is_empty() {
            return Ok(());
        }
        let mut combined = RgnObj::new_empty();
        combined.combine_rgn(&w.update_rgn, &clipped, CombineMode::Or);
        w.update_rgn = combined;
        if erase {
            w.erase_bkgnd = true;
        }
        self.recompute_paint_wake_bit();
        Ok(())
    }

    fn invalidate_exposed_area(&mut self, parent: Hwnd, exposed: &RgnObj) {
        let _ = self.invalidate_rgn_screen(parent, exposed, true);
        let children = self
            .windows
            .get(&parent)
            .map(|w| w.children.clone())
            .unwrap_or_default();
        for child in children {
            if self.windows.get(&child).map_or(false, |w| w.is_visible()) {
                let _ = self.invalidate_rgn_screen(child, exposed, true);
            }
        }
    }

    fn is_effectively_visible(&self, hwnd: Hwnd) -> bool {
        let mut cur = Some(hwnd);
        while let Some(h) = cur {
            let Some(w) = self.windows.get(&h) else {
                return false;
            };
            if !w.is_visible() {
                return false;
            }
            cur = w.parent;
        }
        true
    }

    fn window_outer_rgn(&self, w: &WindowRecord) -> RgnObj {
        let base = RgnObj::from_rect(w.rc_window);
        if let Some(ref clip) = w.clip_rgn {
            let mut out = RgnObj::new_empty();
            out.combine_rgn(&base, clip, CombineMode::And);
            out
        } else {
            base
        }
    }

    fn find_paint_window(&self, hwnd_filter: Option<Hwnd>) -> Option<Hwnd> {
        for (&hwnd, w) in &self.windows {
            if hwnd == HWND_DESKTOP {
                continue;
            }
            if let Some(filter) = hwnd_filter {
                if hwnd != filter {
                    continue;
                }
            }
            if !w.in_paint && !w.update_rgn.is_empty() && self.is_effectively_visible(hwnd) {
                return Some(hwnd);
            }
        }
        None
    }

    fn recompute_paint_wake_bit(&mut self) {
        if self.find_paint_window(None).is_some() {
            self.wake_bits |= QS_PAINT;
        } else {
            self.wake_bits &= !QS_PAINT;
        }
    }

    fn recompute_timer_wake_bit(&mut self) {
        if self.timers.iter().any(|t| t.fired) {
            self.wake_bits |= QS_TIMER;
        } else {
            self.wake_bits &= !QS_TIMER;
        }
    }
}

fn compute_client_rect(rc_window: RectL, style: u32) -> RectL {
    if rc_window.is_empty() {
        return RectL::EMPTY;
    }
    let has_caption = (style & WS_CAPTION) == WS_CAPTION;
    let has_border = (style & WS_BORDER) != 0;
    let border = if has_border || has_caption { 1 } else { 0 };
    let caption = if has_caption { 20 } else { 0 };
    let left = rc_window.left + border;
    let top = rc_window.top + border + caption;
    let right = rc_window.right - border;
    let bottom = rc_window.bottom - border;
    if left >= right || top >= bottom {
        RectL::EMPTY
    } else {
        RectL::new(left, top, right, bottom)
    }
}

#[inline]
fn msg_range_matches(message: u32, msg_min: u32, msg_max: u32) -> bool {
    if msg_min == 0 && msg_max == 0 {
        true
    } else {
        message >= msg_min && message <= msg_max
    }
}

#[inline]
fn msg_matches(msg: &Msg, hwnd_filter: Option<Hwnd>, msg_min: u32, msg_max: u32) -> bool {
    let hwnd_ok = hwnd_filter.map_or(true, |f| msg.hwnd == f);
    hwnd_ok && msg_range_matches(msg.message, msg_min, msg_max)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::rgnobj::{COMPLEXREGION, SIMPLEREGION};

    #[test]
    fn z_order_topmost_and_notopmost_bands() {
        let mut wm = WindowManager::new(800, 600);
        let w1 = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "W1", WS_VISIBLE, 0, 0, 200, 200,
            ))
            .unwrap();
        let w2 = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "W2", WS_VISIBLE, 50, 50, 200, 200,
            ))
            .unwrap();
        let w3 = wm
            .create_window_ex(
                CreateWindowParams::new("App", "Top", WS_VISIBLE, 100, 100, 100, 100)
                    .with_ex_style(WS_EX_TOPMOST),
            )
            .unwrap();

        // Topmost w3 stays above w2 and w1.
        assert_eq!(wm.z_order(HWND_DESKTOP), Some(&[w3, w2, w1][..]));

        // Moving w1 to HWND_TOP places it at top of non-topmost band (below w3, above w2).
        wm.set_window_pos(
            w1,
            HwndInsertAfter::Top,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .unwrap();
        assert_eq!(wm.z_order(HWND_DESKTOP), Some(&[w3, w1, w2][..]));

        // Demoting w3 with HWND_NOTOPMOST clears WS_EX_TOPMOST and moves it to top of normal band.
        wm.set_window_pos(
            w3,
            HwndInsertAfter::NotTopmost,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .unwrap();
        assert!(!wm.window(w3).unwrap().is_topmost());

        // Sending w3 to HWND_BOTTOM puts it at the back.
        wm.set_window_pos(
            w3,
            HwndInsertAfter::Bottom,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .unwrap();
        assert_eq!(wm.z_order(HWND_DESKTOP), Some(&[w1, w2, w3][..]));
    }

    #[test]
    fn vis_rgn_parent_child_and_sibling_clipping() {
        let mut wm = WindowManager::new(400, 300);
        let back = wm
            .create_window_ex(CreateWindowParams::new(
                "App",
                "Back",
                WS_VISIBLE | WS_CLIPCHILDREN,
                0,
                0,
                200,
                200,
            ))
            .unwrap();
        let child = wm
            .create_window_ex(
                CreateWindowParams::new(
                    "Btn",
                    "OK",
                    WS_VISIBLE | WS_CHILD | WS_CLIPSIBLINGS,
                    10,
                    10,
                    50,
                    50,
                )
                .with_parent(back),
            )
            .unwrap();
        let front = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "Front", WS_VISIBLE, 100, 0, 200, 200,
            ))
            .unwrap();

        // Back window is clipped by front sibling ([100,200)x[0,200)) AND by child ([10,60)x[10,60)).
        let vis_back = wm.calc_vis_rgn(back, true);
        assert_eq!(vis_back.complexity(), COMPLEXREGION);
        assert!(vis_back.pt_in_region(5, 5));
        assert!(!vis_back.pt_in_region(20, 20)); // clipped by WS_CLIPCHILDREN
        assert!(!vis_back.pt_in_region(150, 50)); // clipped by front sibling

        // Child is fully visible inside back's uncovered left half.
        let vis_child = wm.calc_vis_rgn(child, true);
        assert_eq!(vis_child.complexity(), SIMPLEREGION);
        assert_eq!(vis_child.bounds(), RectL::new(10, 10, 60, 60));

        // Destroying front uncovers back's right half.
        wm.destroy_window(front).unwrap();
        let vis_after = wm.calc_vis_rgn(back, true);
        assert!(vis_after.pt_in_region(150, 50));
    }

    #[test]
    fn message_queue_priority_and_wm_paint_invalidation() {
        let mut wm = WindowManager::new(640, 480);
        let w = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "Main", WS_VISIBLE, 10, 20, 200, 100,
            ))
            .unwrap();

        // Drain initial creation/show sent messages.
        while let Some(m) = wm.get_message(None, 0, 0) {
            if m.message == WM_PAINT {
                let ps = wm.begin_paint(w).unwrap();
                wm.end_paint(w, &ps).unwrap();
                // Drain WM_NCPAINT / WM_ERASEBKGND emitted by begin_paint.
                while wm.peek_message(None, 0, 0, PM_NOREMOVE).map(|x| x.message)
                    != None
                {
                    let _ = wm.get_message(None, 0, 0);
                }
                break;
            }
        }

        // Now queue all four priority classes simultaneously:
        // 1. Timer (lowest)
        wm.set_timer(w, 42, 50);
        wm.advance_time(60);
        // 2. Dirty paint region (QS_PAINT)
        wm.invalidate_rect(w, Some(RectL::new(5, 5, 25, 25)), true)
            .unwrap();
        wm.invalidate_rect(w, Some(RectL::new(20, 20, 40, 40)), false)
            .unwrap();
        // 3. Posted message (QS_POSTMESSAGE)
        wm.post_message(w, WM_USER + 2, 2, 0);
        // 4. Sent message (highest: QS_SENDMESSAGE)
        wm.send_message(w, WM_USER + 1, 1, 0);

        // Must dequeue in strict NT 5.1 order: sent -> posted -> WM_PAINT -> WM_TIMER.
        let m1 = wm.get_message(None, 0, 0).unwrap();
        assert_eq!(m1.message, WM_USER + 1);

        let m2 = wm.get_message(None, 0, 0).unwrap();
        assert_eq!(m2.message, WM_USER + 2);

        let m3 = wm.get_message(None, 0, 0).unwrap();
        assert_eq!(m3.message, WM_PAINT);
        let ps = wm.begin_paint(w).unwrap();
        assert!(ps.f_erase);
        assert_eq!(ps.rc_paint, RectL::new(5, 5, 40, 40));
        wm.end_paint(w, &ps).unwrap();

        // BeginPaint sent WM_ERASEBKGND (higher priority than timer).
        let m_erase = wm.get_message(None, 0, 0).unwrap();
        assert_eq!(m_erase.message, WM_ERASEBKGND);

        // Finally WM_TIMER fires.
        let m4 = wm.get_message(None, 0, 0).unwrap();
        assert_eq!(m4.message, WM_TIMER);
        assert_eq!(m4.wparam, 42);

        // Queue is now empty.
        assert!(wm.get_message(None, 0, 0).is_none());
    }

    #[test]
    fn validate_rect_clears_partial_dirty_region() {
        let mut wm = WindowManager::new(320, 240);
        let w = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "V", WS_VISIBLE, 0, 0, 100, 100,
            ))
            .unwrap();
        wm.validate_rect(w, None).unwrap();
        assert_eq!(wm.wake_bits() & QS_PAINT, 0);

        wm.invalidate_rect(w, Some(RectL::new(0, 0, 50, 50)), false)
            .unwrap();
        wm.validate_rect(w, Some(RectL::new(0, 0, 25, 50))).unwrap();
        let ps = wm.begin_paint(w).unwrap();
        assert_eq!(ps.rc_paint, RectL::new(25, 0, 50, 50));
        wm.end_paint(w, &ps).unwrap();
    }

    #[test]
    fn focus_active_and_capture_transitions() {
        let mut wm = WindowManager::new(640, 480);
        let w1 = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "One", WS_VISIBLE, 0, 0, 100, 100,
            ))
            .unwrap();
        let w2 = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "Two", WS_VISIBLE, 120, 0, 100, 100,
            ))
            .unwrap();
        // Validate initial paint regions and drain create/show messages.
        wm.validate_rect(w1, None).unwrap();
        wm.validate_rect(w2, None).unwrap();
        while wm.get_message(None, 0, 0).is_some() {}

        assert_eq!(wm.set_active_window(Some(w1)).unwrap(), None);
        assert_eq!(wm.active_window(), Some(w1));
        assert_eq!(wm.focus_window(), Some(w1));

        assert_eq!(wm.set_active_window(Some(w2)).unwrap(), Some(w1));
        assert_eq!(wm.active_window(), Some(w2));
        assert_eq!(wm.focus_window(), Some(w2));

        assert_eq!(wm.set_capture(w1).unwrap(), None);
        assert_eq!(wm.capture_window(), Some(w1));
        assert_eq!(wm.set_capture(w2).unwrap(), Some(w1));
        assert!(wm.release_capture());
        assert_eq!(wm.capture_window(), None);

        // Verify WM_ACTIVATE, WM_KILLFOCUS, WM_SETFOCUS, and WM_CAPTURECHANGED were sent.
        let mut seen = Vec::new();
        while let Some(m) = wm.get_message(None, 0, 0) {
            if m.message == WM_PAINT {
                break;
            }
            seen.push((m.hwnd, m.message));
        }
        assert!(seen.contains(&(w1, WM_ACTIVATE)));
        assert!(seen.contains(&(w2, WM_ACTIVATE)));
        assert!(seen.contains(&(w1, WM_KILLFOCUS)));
        assert!(seen.contains(&(w2, WM_SETFOCUS)));
        assert!(seen.contains(&(w1, WM_CAPTURECHANGED)));
        assert!(seen.contains(&(w2, WM_CAPTURECHANGED)));
    }
}
