//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the hottest `user32.dll`
//! windowing, message-pump, layout, timer, hook, DPI metrics, and multi-monitor APIs.
//!
//! Identified as top xrefs in IDA Pro 9.5 `explorer.exe` profiles.

#![forbid(unsafe_code)]

pub mod msg_queue;
pub mod window_tree;

pub use msg_queue::{
    CoalescedTimerWheel, Hhook, Hinstance, HookCallback, HookTable, Hwnd, LParam, LResult,
    MessageQueueHub, Msg, Point, ThreadId, ThreadMessageQueue, TimerEntry, WParam, HC_ACTION,
    PM_NOREMOVE, PM_NOYIELD, PM_REMOVE, QS_ALLEVENTS, QS_ALLINPUT, QS_ALLPOSTMESSAGE, QS_HOTKEY,
    QS_INPUT, QS_KEY, QS_MOUSE, QS_MOUSEBUTTON, QS_MOUSEMOVE, QS_PAINT, QS_POSTMESSAGE,
    QS_RAWINPUT, QS_SENDMESSAGE, QS_TIMER, REGISTERED_MSG_MAX, REGISTERED_MSG_MIN,
    SMTO_ABORTIFHUNG, SMTO_BLOCK, SMTO_ERRORONEXIT, SMTO_NORMAL, SMTO_NOTIMEOUTIFNOTHUNG, WH_CBT,
    WH_CALLWNDPROC, WH_GETMESSAGE, WH_KEYBOARD_LL, WH_MOUSE_LL, WH_SHELL, WM_ACTIVATE, WM_APP,
    WM_CHAR, WM_CLOSE, WM_COMMAND, WM_CREATE, WM_DEADCHAR, WM_DESTROY, WM_ENABLE, WM_ERASEBKGND,
    WM_GETTEXT, WM_KEYDOWN, WM_KEYUP, WM_KILLFOCUS, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN,
    WM_MBUTTONUP, WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_MOVE, WM_NOTIFY, WM_NULL,
    WM_PAINT, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SETFOCUS, WM_SETREDRAW, WM_SETTEXT,
    WM_SHOWWINDOW, WM_SIZE, WM_SYSCHAR, WM_SYSCOMMAND, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER,
    WM_USER, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING,
};
pub use window_tree::{
    adjust_window_rect_ex, adjust_window_rect_ex_for_dpi, calc_frame_insets, mul_div,
    CreateWindowParams, Hdwp, Hmonitor, MonitorInfo, PaintStruct, Rect, WindowNode, WindowTree,
    CWP_ALL, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE, CWP_SKIPTRANSPARENT, GWLP_HINSTANCE,
    GWLP_HWNDPARENT, GWLP_ID, GWLP_USERDATA, GWLP_WNDPROC, GWL_EXSTYLE, GWL_STYLE, HWND_BOTTOM,
    HWND_DESKTOP, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, MONITORINFOF_PRIMARY,
    MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, MONITOR_DEFAULTTOPRIMARY, RDW_ALLCHILDREN,
    RDW_ERASE, RDW_ERASENOW, RDW_FRAME, RDW_INTERNALPAINT, RDW_INVALIDATE, RDW_NOCHILDREN,
    RDW_NOERASE, RDW_NOFRAME, RDW_NOINTERNALPAINT, RDW_UPDATENOW, RDW_VALIDATE, SM_CMONITORS,
    SM_CXBORDER, SM_CXCURSOR, SM_CXDLGFRAME, SM_CXDOUBLECLK, SM_CXEDGE, SM_CXFRAME,
    SM_CXFULLSCREEN, SM_CXICON, SM_CXMIN, SM_CXMINTRACK, SM_CXPADDEDBORDER, SM_CXSCREEN, SM_CXSIZE,
    SM_CXSMICON, SM_CXSMSIZE, SM_CXVIRTUALSCREEN, SM_CXVSCROLL, SM_CYBORDER, SM_CYCAPTION,
    SM_CYCURSOR, SM_CYDLGFRAME, SM_CYDOUBLECLK, SM_CYEDGE, SM_CYFRAME, SM_CYFULLSCREEN, SM_CYHSCROLL,
    SM_CYICON, SM_CYMENU, SM_CYMIN, SM_CYMINTRACK, SM_CYSCREEN, SM_CYSIZE, SM_CYSMCAPTION,
    SM_CYSMICON, SM_CYSMSIZE, SM_CYVIRTUALSCREEN, SM_SAMEDISPLAYFORMAT, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN, SWP_FRAMECHANGED, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOCOPYBITS,
    SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOREDRAW, SWP_NOSENDCHANGING, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, SW_HIDE, SW_MINIMIZE, SW_RESTORE, SW_SHOW, SW_SHOWDEFAULT, SW_SHOWMAXIMIZED,
    SW_SHOWMINIMIZED, SW_SHOWMINNOACTIVE, SW_SHOWNA, SW_SHOWNOACTIVATE, SW_SHOWNORMAL, WS_BORDER,
    WS_CAPTION, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_DISABLED, WS_DLGFRAME,
    WS_EX_APPWINDOW, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_EX_WINDOWEDGE, WS_HSCROLL, WS_MAXIMIZE,
    WS_MAXIMIZEBOX, WS_MINIMIZE, WS_MINIMIZEBOX, WS_OVERLAPPED, WS_OVERLAPPEDWINDOW, WS_POPUP,
    WS_POPUPWINDOW, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE, WS_VSCROLL,
};

/// Unified `user32.dll` hot-path engine combining per-thread message queues, coalesced timers,
/// hooks, HWND tree, dirty-region tracking, layout batches, and multi-monitor services.
#[derive(Default)]
pub struct User32HotEngine {
    pub queues: MessageQueueHub,
    pub windows: WindowTree,
}

impl User32HotEngine {
    pub fn new() -> Self {
        Self {
            queues: MessageQueueHub::new(),
            windows: WindowTree::new(),
        }
    }

    fn sync_paint_dirty(&mut self, hwnd: Hwnd) {
        let Some(node) = self.windows.get_node(hwnd) else {
            return;
        };
        let tid = node.thread_id;
        let has_dirty =
            node.update_rect.as_ref().is_some_and(|r| !r.is_empty()) && self.windows.is_window_visible(hwnd);
        let q = self.queues.thread_queue(tid);
        if has_dirty {
            q.mark_paint_dirty(hwnd);
        } else {
            q.clear_paint_dirty(hwnd);
        }
    }

    pub fn create_window_ex_w(&mut self, params: CreateWindowParams<'_>) -> Hwnd {
        let hwnd = self.windows.create_window_ex_w(params);
        if hwnd != 0 {
            self.sync_paint_dirty(hwnd);
        }
        hwnd
    }

    pub fn destroy_window(&mut self, hwnd: Hwnd) -> bool {
        let mut to_clear = Vec::new();
        if let Some(node) = self.windows.get_node(hwnd) {
            to_clear.push((hwnd, node.thread_id));
            self.windows.enum_child_windows(hwnd, |child| {
                if let Some(cn) = self.windows.get_node(child) {
                    to_clear.push((child, cn.thread_id));
                }
                true
            });
        }
        let ok = self.windows.destroy_window(hwnd);
        if ok {
            for (h, tid) in to_clear {
                self.queues.thread_queue(tid).clear_paint_dirty(h);
            }
        }
        ok
    }

    pub fn show_window(&mut self, hwnd: Hwnd, cmd_show: i32) -> bool {
        let prev = self.windows.show_window(hwnd, cmd_show);
        self.sync_paint_dirty(hwnd);
        prev
    }

    pub fn invalidate_rect(&mut self, hwnd: Hwnd, rect: Option<Rect>, erase: bool) -> bool {
        let ok = self.windows.invalidate_rect(hwnd, rect, erase);
        if ok {
            self.sync_paint_dirty(hwnd);
        }
        ok
    }

    pub fn validate_rect(&mut self, hwnd: Hwnd, rect: Option<Rect>) -> bool {
        let ok = self.windows.validate_rect(hwnd, rect);
        if ok {
            self.sync_paint_dirty(hwnd);
        }
        ok
    }

    pub fn begin_paint(&mut self, hwnd: Hwnd) -> Option<PaintStruct> {
        let ps = self.windows.begin_paint(hwnd)?;
        self.sync_paint_dirty(hwnd);
        Some(ps)
    }

    pub fn end_paint(&mut self, hwnd: Hwnd, ps: &PaintStruct) -> bool {
        self.windows.end_paint(hwnd, ps)
    }

    pub fn redraw_window(&mut self, hwnd: Hwnd, rect: Option<Rect>, flags: u32) -> bool {
        let ok = self.windows.redraw_window(hwnd, rect, flags);
        if ok {
            self.sync_paint_dirty(hwnd);
        }
        ok
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_window_pos(
        &mut self,
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> bool {
        let ok = self
            .windows
            .set_window_pos(hwnd, hwnd_insert_after, x, y, cx, cy, flags);
        if ok {
            self.sync_paint_dirty(hwnd);
        }
        ok
    }

    pub fn move_window(
        &mut self,
        hwnd: Hwnd,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        repaint: bool,
    ) -> bool {
        let ok = self.windows.move_window(hwnd, x, y, width, height, repaint);
        if ok {
            self.sync_paint_dirty(hwnd);
        }
        ok
    }

    pub fn begin_defer_window_pos(&mut self, num_windows: usize) -> Hdwp {
        self.windows.begin_defer_window_pos(num_windows)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn defer_window_pos(
        &mut self,
        hdwp: Hdwp,
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> Hdwp {
        self.windows
            .defer_window_pos(hdwp, hwnd, hwnd_insert_after, x, y, cx, cy, flags)
    }

    pub fn end_defer_window_pos(&mut self, hdwp: Hdwp) -> bool {
        let ok = self.windows.end_defer_window_pos(hdwp);
        if ok {
            let mut all_hwnds = Vec::new();
            self.windows.enum_windows(|h| {
                all_hwnds.push(h);
                self.windows.enum_child_windows(h, |c| {
                    all_hwnds.push(c);
                    true
                });
                true
            });
            for h in all_hwnds {
                self.sync_paint_dirty(h);
            }
        }
        ok
    }

    pub fn post_message_w(
        &mut self,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
    ) -> bool {
        let tid = self
            .windows
            .get_node(hwnd)
            .map_or(1, |n| n.thread_id);
        self.queues
            .post_message_w(tid, hwnd, message, wparam, lparam)
    }

    pub fn send_notify_message_w(
        &mut self,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
    ) -> bool {
        let tid = self
            .windows
            .get_node(hwnd)
            .map_or(1, |n| n.thread_id);
        self.queues
            .send_notify_message_w(tid, hwnd, message, wparam, lparam)
    }

    pub fn send_message_w<F>(
        &mut self,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
        wndproc: F,
    ) -> LResult
    where
        F: FnMut(Hwnd, u32, WParam, LParam) -> LResult,
    {
        let tid = self
            .windows
            .get_node(hwnd)
            .map_or(1, |n| n.thread_id);
        self.queues
            .send_message_w(tid, hwnd, message, wparam, lparam, wndproc)
    }

    pub fn peek_message_w(
        &mut self,
        thread_id: ThreadId,
        out_msg: &mut Msg,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
        remove_msg: u32,
    ) -> bool {
        self.queues
            .peek_message_w(thread_id, out_msg, hwnd_filter, msg_min, msg_max, remove_msg)
    }

    pub fn get_message_w(
        &mut self,
        thread_id: ThreadId,
        out_msg: &mut Msg,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
    ) -> i32 {
        self.queues
            .get_message_w(thread_id, out_msg, hwnd_filter, msg_min, msg_max)
    }

    pub fn translate_message(&mut self, thread_id: ThreadId, msg: &Msg) -> bool {
        self.queues.translate_message(thread_id, msg)
    }

    pub fn dispatch_message_w<F>(&self, msg: &Msg, wndproc: F) -> LResult
    where
        F: FnMut(Hwnd, u32, WParam, LParam) -> LResult,
    {
        self.queues.dispatch_message_w(msg, wndproc)
    }

    pub fn set_timer(
        &mut self,
        hwnd: Hwnd,
        n_id_event: usize,
        u_elapse_ms: u32,
        timer_proc: usize,
    ) -> usize {
        let tid = self
            .windows
            .get_node(hwnd)
            .map_or(1, |n| n.thread_id);
        self.queues
            .set_timer(tid, hwnd, n_id_event, u_elapse_ms, timer_proc)
    }

    pub fn kill_timer(&mut self, hwnd: Hwnd, u_id_event: usize) -> bool {
        let tid = self
            .windows
            .get_node(hwnd)
            .map_or(1, |n| n.thread_id);
        self.queues.kill_timer(tid, hwnd, u_id_event)
    }

    pub fn advance_timers_ms(&mut self, elapsed_ms: u64) -> usize {
        self.queues.advance_all_timers_ms(elapsed_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn test_exact_win32_message_priority_order() {
        let mut engine = User32HotEngine::new();
        let mut params = CreateWindowParams::new("Shell_TrayWnd", "Taskbar");
        params.style = WS_POPUP | WS_VISIBLE;
        params.thread_id = 7;
        let hwnd = engine.create_window_ex_w(params);
        assert_ne!(hwnd, 0);

        // Clear initial paint, then enqueue all five priority classes in reverse order:
        // Timer -> Paint -> Input -> Post -> Send.
        let ps = engine.begin_paint(hwnd).unwrap();
        assert!(engine.end_paint(hwnd, &ps));

        // 5. Timer (lowest priority)
        let tid_timer = engine.set_timer(hwnd, 42, 50, 0);
        assert_eq!(tid_timer, 42);
        assert_eq!(engine.advance_timers_ms(200), 1);

        // 4. Paint (only when update region is non-empty)
        assert!(engine.invalidate_rect(hwnd, Some(Rect::new(0, 0, 20, 20)), true));

        // 3. Input
        engine
            .queues
            .thread_queue(7)
            .push_input(hwnd, WM_KEYDOWN, 0x41, 1, Point::new(10, 10));

        // 2. Posted FIFO
        assert!(engine.post_message_w(hwnd, WM_USER + 1, 100, 200));

        // 1. Sent (highest priority)
        assert!(engine.send_notify_message_w(hwnd, WM_USER + 99, 1, 2));

        let mut msg = Msg::default();

        // Expect 1: Sent
        assert_eq!(engine.get_message_w(7, &mut msg, 0, 0, 0), 1);
        assert_eq!(msg.message, WM_USER + 99);

        // Expect 2: Posted
        assert_eq!(engine.get_message_w(7, &mut msg, 0, 0, 0), 1);
        assert_eq!(msg.message, WM_USER + 1);

        // Expect 3: Input
        assert_eq!(engine.get_message_w(7, &mut msg, 0, 0, 0), 1);
        assert_eq!(msg.message, WM_KEYDOWN);

        // Expect 4: Synthesized WM_PAINT
        assert_eq!(engine.get_message_w(7, &mut msg, 0, 0, 0), 1);
        assert_eq!(msg.message, WM_PAINT);
        assert_eq!(msg.hwnd, hwnd);

        // WM_PAINT continues until BeginPaint clears the update region.
        assert!(engine.peek_message_w(7, &mut msg, 0, 0, 0, PM_NOREMOVE));
        assert_eq!(msg.message, WM_PAINT);
        let ps2 = engine.begin_paint(hwnd).unwrap();
        assert_eq!(ps2.rc_paint, Rect::new(0, 0, 20, 20));
        assert!(engine.end_paint(hwnd, &ps2));

        // Expect 5: Synthesized WM_TIMER
        assert_eq!(engine.get_message_w(7, &mut msg, 0, 0, 0), 1);
        assert_eq!(msg.message, WM_TIMER);
        assert_eq!(msg.wparam, 42);

        // Queue is now empty.
        assert!(!engine.peek_message_w(7, &mut msg, 0, 0, 0, PM_REMOVE));
    }

    #[test]
    fn test_wm_mousemove_coalescing_and_ordering() {
        let mut q = ThreadMessageQueue::new(1);
        let hwnd = 0x1004;

        // Burst of 50 mouse moves should coalesce into 1 with the latest coordinates.
        for i in 0..50 {
            let lparam = ((i * 2) << 16) | i;
            q.push_input(hwnd, WM_MOUSEMOVE, 0, lparam as LParam, Point::new(i, i * 2));
        }
        // Intervening click breaks coalescing for subsequent moves.
        q.push_input(hwnd, WM_LBUTTONDOWN, 1, 0, Point::new(49, 98));
        q.push_input(hwnd, WM_MOUSEMOVE, 1, 0, Point::new(60, 120));
        q.push_input(hwnd, WM_MOUSEMOVE, 1, 0, Point::new(75, 150));

        let mut msg = Msg::default();
        assert!(q.peek_message_w(&mut msg, 0, 0, 0, PM_REMOVE));
        assert_eq!(msg.message, WM_MOUSEMOVE);
        assert_eq!(msg.pt, Point::new(49, 98));

        assert!(q.peek_message_w(&mut msg, 0, 0, 0, PM_REMOVE));
        assert_eq!(msg.message, WM_LBUTTONDOWN);

        assert!(q.peek_message_w(&mut msg, 0, 0, 0, PM_REMOVE));
        assert_eq!(msg.message, WM_MOUSEMOVE);
        assert_eq!(msg.pt, Point::new(75, 150));

        assert!(!q.peek_message_w(&mut msg, 0, 0, 0, PM_REMOVE));
    }

    #[test]
    fn test_coalesced_timer_wheel_prevents_floods() {
        let mut hub = MessageQueueHub::new();
        let hwnd = 0x2000;
        assert_eq!(hub.set_timer(1, hwnd, 7, 16, 0xCAFE), 7);

        // Advance by 1600 ms (100 intervals) - must produce exactly 1 coalesced WM_TIMER.
        assert_eq!(hub.advance_all_timers_ms(1600), 1);

        let mut msg = Msg::default();
        assert!(hub.peek_message_w(1, &mut msg, 0, 0, 0, PM_REMOVE));
        assert_eq!(msg.message, WM_TIMER);
        assert_eq!(msg.wparam, 7);
        assert_eq!(msg.lparam, 0xCAFE as LParam);

        // No duplicate timer messages left in the queue.
        assert!(!hub.peek_message_w(1, &mut msg, 0, 0, 0, PM_REMOVE));

        // KillTimer stops further firings.
        assert!(hub.kill_timer(1, hwnd, 7));
        assert_eq!(hub.advance_all_timers_ms(100), 0);
        assert!(!hub.peek_message_w(1, &mut msg, 0, 0, 0, PM_REMOVE));
    }

    #[test]
    fn test_defer_window_pos_atomic_batch_and_dirty_union() {
        let mut engine = User32HotEngine::new();
        let mut p1 = CreateWindowParams::new("Pane", "Left");
        p1.style = WS_POPUP | WS_VISIBLE;
        p1.x = 10;
        p1.y = 20;
        p1.width = 100;
        p1.height = 100;
        let w1 = engine.create_window_ex_w(p1);

        let mut p2 = CreateWindowParams::new("Pane", "Right");
        p2.style = WS_POPUP | WS_VISIBLE;
        p2.x = 200;
        p2.y = 20;
        p2.width = 100;
        p2.height = 100;
        let w2 = engine.create_window_ex_w(p2);

        // Clear initial dirty rects.
        let _ = engine.begin_paint(w1);
        let _ = engine.begin_paint(w2);

        let hdwp = engine.begin_defer_window_pos(2);
        assert_ne!(hdwp, 0);
        assert_eq!(
            engine.defer_window_pos(hdwp, w1, HWND_TOP, 50, 40, 120, 120, 0),
            hdwp
        );
        assert_eq!(
            engine.defer_window_pos(hdwp, w2, w1, 250, 60, 150, 140, 0),
            hdwp
        );

        // Before EndDeferWindowPos, window positions must remain unchanged (atomic commit).
        assert_eq!(engine.windows.get_window_rect(w1), Some(Rect::new(10, 20, 110, 120)));
        assert_eq!(engine.windows.get_window_rect(w2), Some(Rect::new(200, 20, 300, 120)));

        assert!(engine.end_defer_window_pos(hdwp));

        // After commit, both windows moved and single unioned dirty rect covers old + new bounds.
        assert_eq!(engine.windows.get_window_rect(w1), Some(Rect::new(50, 40, 170, 160)));
        assert_eq!(engine.windows.get_window_rect(w2), Some(Rect::new(250, 60, 400, 200)));
        assert_eq!(
            engine.windows.last_batch_dirty_union(),
            Some(Rect::new(10, 20, 400, 200))
        );
        assert!(engine.windows.get_update_rect(w1, false).is_some());
        assert!(engine.windows.get_update_rect(w2, false).is_some());
    }

    #[test]
    fn test_map_window_points_and_adjust_window_rect_ex_for_dpi() {
        let mut tree = WindowTree::new();
        let mut parent_p = CreateWindowParams::new("MainWnd", "Host");
        parent_p.style = WS_OVERLAPPEDWINDOW | WS_VISIBLE;
        parent_p.x = 100;
        parent_p.y = 200;
        parent_p.width = 500;
        parent_p.height = 400;
        let parent = tree.create_window_ex_w(parent_p);

        let mut child_p = CreateWindowParams::new("Button", "OK");
        child_p.style = WS_CHILD | WS_VISIBLE;
        child_p.parent = parent;
        child_p.x = 30;
        child_p.y = 40;
        child_p.width = 80;
        child_p.height = 24;
        let child = tree.create_window_ex_w(child_p);

        // Map (5, 10) from child client to parent client -> (35, 50).
        let mut pts = [Point::new(5, 10)];
        let delta = tree.map_window_points(child, parent, &mut pts).unwrap();
        assert_eq!(delta, (30, 40));
        assert_eq!(pts[0], Point::new(35, 50));

        // Round-trip ClientToScreen / ScreenToClient on parent.
        let screen_pt = tree.client_to_screen(parent, Point::new(12, 18)).unwrap();
        assert_eq!(tree.screen_to_client(parent, screen_pt), Some(Point::new(12, 18)));

        // AdjustWindowRectExForDpi at 192 DPI (200%) doubles the 96 DPI frame insets.
        let mut r96 = Rect::new(0, 0, 800, 600);
        let mut r192 = Rect::new(0, 0, 800, 600);
        assert!(adjust_window_rect_ex(&mut r96, WS_OVERLAPPEDWINDOW, false, 0));
        assert!(adjust_window_rect_ex_for_dpi(&mut r192, WS_OVERLAPPEDWINDOW, false, 0, 192));
        assert_eq!(r192.left, r96.left * 2);
        assert_eq!(r192.top, r96.top * 2);
        assert_eq!(r192.right - 800, (r96.right - 800) * 2);
        assert_eq!(r192.bottom - 600, (r96.bottom - 600) * 2);
    }

    #[test]
    fn test_window_from_point_z_order_hit_testing() {
        let mut tree = WindowTree::new();

        let mut back_p = CreateWindowParams::new("Wnd", "Back");
        back_p.style = WS_POPUP | WS_VISIBLE;
        back_p.x = 0;
        back_p.y = 0;
        back_p.width = 300;
        back_p.height = 300;
        let back = tree.create_window_ex_w(back_p);

        let mut front_p = CreateWindowParams::new("Wnd", "Front");
        front_p.style = WS_POPUP | WS_VISIBLE;
        front_p.x = 50;
        front_p.y = 50;
        front_p.width = 200;
        front_p.height = 200;
        let front = tree.create_window_ex_w(front_p);

        let mut child_p = CreateWindowParams::new("Btn", "Child");
        child_p.style = WS_CHILD | WS_VISIBLE;
        child_p.parent = front;
        child_p.x = 20;
        child_p.y = 20;
        child_p.width = 60;
        child_p.height = 40;
        let child = tree.create_window_ex_w(child_p);

        // Front's child is hit at (80, 80).
        assert_eq!(tree.window_from_point(Point::new(80, 80)), child);
        // Front itself is hit at (200, 200).
        assert_eq!(tree.window_from_point(Point::new(200, 200)), front);
        // Back is hit outside front at (10, 10).
        assert_eq!(tree.window_from_point(Point::new(10, 10)), back);

        // Send front to bottom -> back now wins at (80, 80).
        assert!(tree.set_window_pos(front, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE));
        assert_eq!(tree.window_from_point(Point::new(80, 80)), back);

        // Promote front to HWND_TOPMOST -> front's child wins again.
        assert!(tree.set_window_pos(front, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE));
        assert_eq!(tree.window_from_point(Point::new(80, 80)), child);

        // ChildWindowFromPointEx respects CWP_SKIPDISABLED.
        assert!(!tree.enable_window(child, false));
        assert_eq!(
            tree.child_window_from_point_ex(front, Point::new(30, 30), CWP_SKIPDISABLED),
            front
        );
        assert_eq!(
            tree.child_window_from_point_ex(front, Point::new(30, 30), CWP_ALL),
            child
        );
    }

    #[test]
    fn test_system_metrics_for_dpi_and_window_props_and_find() {
        let mut tree = WindowTree::new();
        assert_eq!(tree.get_system_metrics(SM_CXSCREEN), 1920);
        assert_eq!(tree.get_system_metrics(SM_CYSCREEN), 1080);
        assert_eq!(tree.get_system_metrics_for_dpi(SM_CXICON, 96), 32);
        assert_eq!(tree.get_system_metrics_for_dpi(SM_CXICON, 144), 48);
        assert_eq!(tree.get_system_metrics_for_dpi(SM_CXICON, 192), 64);
        assert_eq!(tree.get_system_metrics_for_dpi(SM_CYCAPTION, 192), 46);

        let mut p = CreateWindowParams::new("ExplorerWClass", "Desktop");
        p.style = WS_OVERLAPPEDWINDOW | WS_VISIBLE;
        let hwnd = tree.create_window_ex_w(p);

        assert_eq!(tree.set_window_long_ptr_w(hwnd, GWLP_USERDATA, 0x1234), 0);
        assert_eq!(tree.get_window_long_ptr_w(hwnd, GWLP_USERDATA), 0x1234);

        assert!(tree.set_prop_w(hwnd, "ShellHookAtom", 99));
        assert_eq!(tree.get_prop_w(hwnd, "shellhookatom"), Some(99));
        assert_eq!(tree.remove_prop_w(hwnd, "SHELLHOOKATOM"), Some(99));
        assert_eq!(tree.get_prop_w(hwnd, "ShellHookAtom"), None);

        assert_eq!(tree.find_window_w(Some("explorerwclass"), Some("Desktop")), hwnd);
    }

    #[test]
    fn test_multi_monitor_apis() {
        let mut tree = WindowTree::new();
        tree.clear_monitors();
        let m1 = tree.add_monitor(
            Rect::new(0, 0, 1920, 1080),
            Rect::new(0, 0, 1920, 1040),
            true,
            96,
            "\\\\.\\DISPLAY1",
        );
        let m2 = tree.add_monitor(
            Rect::new(1920, 0, 4480, 1440),
            Rect::new(1920, 0, 4480, 1400),
            false,
            144,
            "\\\\.\\DISPLAY2",
        );

        assert_eq!(tree.get_system_metrics(SM_CMONITORS), 2);
        assert_eq!(tree.get_system_metrics(SM_CXVIRTUALSCREEN), 4480);
        assert_eq!(tree.get_system_metrics(SM_CYVIRTUALSCREEN), 1440);

        // Window straddling both monitors with larger area on m2 -> MonitorFromWindow returns m2.
        let mut p = CreateWindowParams::new("Wnd", "Span");
        p.style = WS_POPUP | WS_VISIBLE;
        p.x = 1820;
        p.y = 100;
        p.width = 400; // 100px on m1, 300px on m2
        p.height = 300;
        let hwnd = tree.create_window_ex_w(p);
        assert_eq!(tree.monitor_from_window(hwnd, MONITOR_DEFAULTTONULL), m2);

        let info2 = tree.get_monitor_info_w(m2).unwrap();
        assert_eq!(info2.dpi_x, 144);
        assert_eq!(info2.flags, 0);

        // Point outside all monitors: DEFAULTTONULL -> 0, DEFAULTTOPRIMARY -> m1, DEFAULTTONEAREST -> m2.
        let far_right = Point::new(5000, 200);
        assert_eq!(tree.monitor_from_point(far_right, MONITOR_DEFAULTTONULL), 0);
        assert_eq!(tree.monitor_from_point(far_right, MONITOR_DEFAULTTOPRIMARY), m1);
        assert_eq!(tree.monitor_from_point(far_right, MONITOR_DEFAULTTONEAREST), m2);

        let mut seen = Vec::new();
        assert!(tree.enum_display_monitors(None, |h, r| {
            seen.push((h, r));
            true
        }));
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].0, m1);
        assert_eq!(seen[1].0, m2);
    }

    #[test]
    fn test_hooks_translate_register_queue_status_and_quit() {
        let mut hub = MessageQueueHub::new();

        // RegisterWindowMessageW returns stable IDs in 0xC000..=0xFFFF.
        let m_a = hub.register_window_message_w("TaskbarCreated");
        let m_b = hub.register_window_message_w("TaskbarCreated");
        assert_eq!(m_a, m_b);
        assert!((REGISTERED_MSG_MIN..=REGISTERED_MSG_MAX).contains(&m_a));

        // LIFO hook chain execution with CallNextHookEx.
        let log = Arc::new(Mutex::new(Vec::<&'static str>::new()));
        let log1 = Arc::clone(&log);
        let h1 = hub.set_windows_hook_ex_w(
            WH_CALLWNDPROC,
            Arc::new(move |code, wp, lp, next| {
                log1.lock().unwrap().push("hook1");
                next(code, wp, lp) + 1
            }),
            1,
        );
        let log2 = Arc::clone(&log);
        let h2 = hub.set_windows_hook_ex_w(
            WH_CALLWNDPROC,
            Arc::new(move |code, wp, lp, next| {
                log2.lock().unwrap().push("hook2");
                next(code, wp, lp) + 10
            }),
            1,
        );
        assert_ne!(h1, 0);
        assert_ne!(h2, 0);

        let hook_res = hub.hooks().invoke(WH_CALLWNDPROC, 1, HC_ACTION, 0, 0);
        assert_eq!(hook_res, 11);
        assert_eq!(*log.lock().unwrap(), vec!["hook2", "hook1"]);
        assert!(hub.unhook_windows_hook_ex(h2));
        assert_eq!(hub.hooks().hook_count(WH_CALLWNDPROC), 1);

        // TranslateMessage converts WM_KEYDOWN 'A' (0x41) to posted WM_CHAR 'a' (0x61).
        let kd = Msg {
            hwnd: 0x3000,
            message: WM_KEYDOWN,
            wparam: 0x41,
            lparam: 1,
            time: 0,
            pt: Point::default(),
        };
        assert!(hub.translate_message(1, &kd));
        let qs = hub.get_queue_status(1, QS_ALLINPUT);
        assert_ne!((qs >> 16) & QS_POSTMESSAGE, 0);
        assert_ne!(qs & QS_POSTMESSAGE, 0);

        let mut out = Msg::default();
        assert_eq!(hub.get_message_w(1, &mut out, 0, 0, 0), 1);
        assert_eq!(out.message, WM_CHAR);
        assert_eq!(out.wparam, b'a' as usize);

        // PostQuitMessage causes GetMessageW to return 0 with WM_QUIT.
        hub.post_quit_message(1, 5);
        assert_eq!(hub.get_message_w(1, &mut out, 0, 0, 0), 0);
        assert_eq!(out.message, WM_QUIT);
        assert_eq!(out.wparam, 5);
    }
}
