//! Per-thread Win32 message queue, coalesced timer wheel, and hook chain.
//!
//! Models the exact `win32k` retrieval priority order used by `user32.dll`:
//! 1. Sent messages (`SendMessageW`, `SendMessageTimeoutW`, `SendNotifyMessageW`)
//! 2. Posted FIFO messages (`PostMessageW`, `PostThreadMessageW`, `PostQuitMessage`)
//! 3. Input messages (`WM_MOUSEMOVE` coalescing, `WM_KEY*`, `WM_MOUSEWHEEL`, mouse buttons)
//! 4. Synthesized `WM_PAINT` (only when a window's update region is non-empty)
//! 5. Synthesized `WM_TIMER` (coalesced per `(hwnd, id)` with zero duplicate floods)

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

pub type Hwnd = u64;
pub type Hhook = u64;
pub type Hinstance = u64;
pub type ThreadId = u32;
pub type WParam = usize;
pub type LParam = isize;
pub type LResult = isize;

/// 2D integer point matching Win32 `POINT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Win32 queued message structure matching `MSG`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Msg {
    pub hwnd: Hwnd,
    pub message: u32,
    pub wparam: WParam,
    pub lparam: LParam,
    pub time: u32,
    pub pt: Point,
}

// Common Win32 window messages.
pub const WM_NULL: u32 = 0x0000;
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_ENABLE: u32 = 0x000A;
pub const WM_SETREDRAW: u32 = 0x000B;
pub const WM_SETTEXT: u32 = 0x000C;
pub const WM_GETTEXT: u32 = 0x000D;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_WINDOWPOSCHANGING: u32 = 0x0046;
pub const WM_WINDOWPOSCHANGED: u32 = 0x0047;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_DEADCHAR: u32 = 0x0103;
pub const WM_SYSKEYDOWN: u32 = 0x0104;
pub const WM_SYSKEYUP: u32 = 0x0105;
pub const WM_SYSCHAR: u32 = 0x0106;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_MBUTTONDOWN: u32 = 0x0207;
pub const WM_MBUTTONUP: u32 = 0x0208;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_MOUSEHWHEEL: u32 = 0x020E;
pub const WM_USER: u32 = 0x0400;
pub const WM_APP: u32 = 0x8000;
pub const REGISTERED_MSG_MIN: u32 = 0xC000;
pub const REGISTERED_MSG_MAX: u32 = 0xFFFF;

// PeekMessageW removal flags.
pub const PM_NOREMOVE: u32 = 0x0000;
pub const PM_REMOVE: u32 = 0x0001;
pub const PM_NOYIELD: u32 = 0x0002;

// Queue status wake masks (GetQueueStatus).
pub const QS_KEY: u32 = 0x0001;
pub const QS_MOUSEMOVE: u32 = 0x0002;
pub const QS_MOUSEBUTTON: u32 = 0x0004;
pub const QS_POSTMESSAGE: u32 = 0x0008;
pub const QS_TIMER: u32 = 0x0010;
pub const QS_PAINT: u32 = 0x0020;
pub const QS_SENDMESSAGE: u32 = 0x0040;
pub const QS_HOTKEY: u32 = 0x0080;
pub const QS_ALLPOSTMESSAGE: u32 = 0x0100;
pub const QS_RAWINPUT: u32 = 0x0400;
pub const QS_MOUSE: u32 = QS_MOUSEMOVE | QS_MOUSEBUTTON;
pub const QS_INPUT: u32 = QS_MOUSE | QS_KEY | QS_RAWINPUT;
pub const QS_ALLEVENTS: u32 = QS_INPUT | QS_POSTMESSAGE | QS_TIMER | QS_PAINT | QS_HOTKEY;
pub const QS_ALLINPUT: u32 = QS_ALLEVENTS | QS_SENDMESSAGE;

// SendMessageTimeoutW flags.
pub const SMTO_NORMAL: u32 = 0x0000;
pub const SMTO_BLOCK: u32 = 0x0001;
pub const SMTO_ABORTIFHUNG: u32 = 0x0002;
pub const SMTO_NOTIMEOUTIFNOTHUNG: u32 = 0x0008;
pub const SMTO_ERRORONEXIT: u32 = 0x0020;

// SetWindowsHookExW hook identifiers.
pub const WH_GETMESSAGE: i32 = 3;
pub const WH_CALLWNDPROC: i32 = 4;
pub const WH_CBT: i32 = 5;
pub const WH_SHELL: i32 = 10;
pub const WH_KEYBOARD_LL: i32 = 13;
pub const WH_MOUSE_LL: i32 = 14;
pub const HC_ACTION: i32 = 0;

/// Checks if a message matches Win32 `PeekMessageW` / `GetMessageW` hwnd and message range filters.
#[inline]
pub fn msg_matches_filter(msg: &Msg, hwnd_filter: Hwnd, msg_min: u32, msg_max: u32) -> bool {
    if hwnd_filter != 0 && msg.hwnd != hwnd_filter {
        return false;
    }
    if msg_min == 0 && msg_max == 0 {
        return true;
    }
    msg.message >= msg_min && msg.message <= msg_max
}

/// Returns the `QS_*` flag corresponding to an input message.
#[inline]
pub fn input_msg_qs_flag(message: u32) -> u32 {
    match message {
        WM_MOUSEMOVE => QS_MOUSEMOVE,
        WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP | WM_MBUTTONDOWN
        | WM_MBUTTONUP | WM_MOUSEWHEEL | WM_MOUSEHWHEEL => QS_MOUSEBUTTON,
        WM_KEYDOWN | WM_KEYUP | WM_CHAR | WM_DEADCHAR | WM_SYSKEYDOWN | WM_SYSKEYUP
        | WM_SYSCHAR => QS_KEY,
        _ => QS_INPUT,
    }
}

/// Single timer entry stored in `CoalescedTimerWheel`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimerEntry {
    pub hwnd: Hwnd,
    pub id: usize,
    pub interval_ms: u32,
    pub next_fire_ms: u64,
    pub timer_proc: usize,
    pub ready: bool,
}

/// Coalesced per-thread timer wheel.
///
/// Keyed by `(hwnd, id)` so advancing time by any delta marks each elapsed timer
/// ready at most once, preventing duplicate `WM_TIMER` floods.
#[derive(Debug, Clone, Default)]
pub struct CoalescedTimerWheel {
    now_ms: u64,
    next_auto_id: usize,
    order: Vec<(Hwnd, usize)>,
    timers: HashMap<(Hwnd, usize), TimerEntry>,
}

impl CoalescedTimerWheel {
    pub fn new() -> Self {
        Self {
            now_ms: 0,
            next_auto_id: 1,
            order: Vec::new(),
            timers: HashMap::new(),
        }
    }

    pub fn now_ms(&self) -> u64 {
        self.now_ms
    }

    /// Implements Win32 `SetTimer`.
    ///
    /// Minimum effective interval is clamped to 10 ms when 0 is passed, matching Win32
    /// `USER_TIMER_MINIMUM`, while explicit non-zero values are preserved for deterministic tests.
    pub fn set_timer(
        &mut self,
        hwnd: Hwnd,
        n_id_event: usize,
        u_elapse_ms: u32,
        timer_proc: usize,
    ) -> usize {
        let id = if hwnd == 0 && n_id_event == 0 {
            let allocated = self.next_auto_id.max(1);
            self.next_auto_id = allocated.wrapping_add(1).max(1);
            allocated
        } else {
            n_id_event
        };
        let effective_ms = u_elapse_ms.max(10);
        let key = (hwnd, id);
        let entry = TimerEntry {
            hwnd,
            id,
            interval_ms: effective_ms,
            next_fire_ms: self.now_ms.saturating_add(u64::from(effective_ms)),
            timer_proc,
            ready: false,
        };
        if !self.timers.contains_key(&key) {
            self.order.push(key);
        }
        self.timers.insert(key, entry);
        id
    }

    /// Implements Win32 `KillTimer`.
    pub fn kill_timer(&mut self, hwnd: Hwnd, u_id_event: usize) -> bool {
        let key = (hwnd, u_id_event);
        if self.timers.remove(&key).is_some() {
            self.order.retain(|k| k != &key);
            true
        } else {
            false
        }
    }

    /// Advances the timer clock by `elapsed_ms` and coalesces expired timers.
    ///
    /// Returns the number of distinct timers that transitioned to ready.
    pub fn advance_ms(&mut self, elapsed_ms: u64) -> usize {
        self.now_ms = self.now_ms.saturating_add(elapsed_ms);
        let mut newly_ready = 0usize;
        for entry in self.timers.values_mut() {
            if self.now_ms >= entry.next_fire_ms {
                if !entry.ready {
                    entry.ready = true;
                    newly_ready += 1;
                }
                let interval = u64::from(entry.interval_ms.max(1));
                let behind = self.now_ms - entry.next_fire_ms;
                let steps = (behind / interval) + 1;
                entry.next_fire_ms = entry.next_fire_ms.saturating_add(steps * interval);
            }
        }
        newly_ready
    }

    pub fn has_ready(&self) -> bool {
        self.timers.values().any(|t| t.ready)
    }

    pub fn len(&self) -> usize {
        self.timers.len()
    }

    pub fn is_empty(&self) -> bool {
        self.timers.is_empty()
    }

    /// Synthesizes the next ready `WM_TIMER` matching the filter.
    pub fn peek_ready(
        &mut self,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
        remove: bool,
        cursor_pt: Point,
    ) -> Option<Msg> {
        if !(msg_min == 0 && msg_max == 0) && !(WM_TIMER >= msg_min && WM_TIMER <= msg_max) {
            return None;
        }
        let now_u32 = self.now_ms as u32;
        for &key in &self.order {
            if let Some(entry) = self.timers.get_mut(&key) {
                if !entry.ready {
                    continue;
                }
                if hwnd_filter != 0 && entry.hwnd != hwnd_filter {
                    continue;
                }
                let msg = Msg {
                    hwnd: entry.hwnd,
                    message: WM_TIMER,
                    wparam: entry.id,
                    lparam: entry.timer_proc as LParam,
                    time: now_u32,
                    pt: cursor_pt,
                };
                if remove {
                    entry.ready = false;
                }
                return Some(msg);
            }
        }
        None
    }
}

/// Callback signature for Win32 hooks registered with `SetWindowsHookExW`.
///
/// The final argument is a `CallNextHookEx` continuation closure so hooks can
/// chain into downstream hooks or short-circuit delivery.
pub type HookCallback = Arc<
    dyn Fn(i32, WParam, LParam, &mut dyn FnMut(i32, WParam, LParam) -> LResult) -> LResult
        + Send
        + Sync,
>;

#[derive(Clone)]
struct HookEntry {
    handle: Hhook,
    thread_id: ThreadId,
    callback: HookCallback,
}

/// Manages Win32 hook chains (`WH_CALLWNDPROC`, `WH_GETMESSAGE`, `WH_KEYBOARD_LL`,
/// `WH_MOUSE_LL`, `WH_SHELL`, `WH_CBT`).
#[derive(Default)]
pub struct HookTable {
    next_handle: Hhook,
    chains: HashMap<i32, Vec<HookEntry>>,
}

impl HookTable {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            chains: HashMap::new(),
        }
    }

    pub fn is_supported_hook(id_hook: i32) -> bool {
        matches!(
            id_hook,
            WH_CALLWNDPROC | WH_GETMESSAGE | WH_KEYBOARD_LL | WH_MOUSE_LL | WH_SHELL | WH_CBT
        )
    }

    /// Implements `SetWindowsHookExW`. New hooks are inserted at the head of the chain (LIFO).
    pub fn set_windows_hook_ex_w(
        &mut self,
        id_hook: i32,
        callback: HookCallback,
        thread_id: ThreadId,
    ) -> Hhook {
        if !Self::is_supported_hook(id_hook) {
            return 0;
        }
        let handle = self.next_handle.max(1);
        self.next_handle = handle.wrapping_add(1).max(1);
        let entry = HookEntry {
            handle,
            thread_id,
            callback,
        };
        self.chains.entry(id_hook).or_default().insert(0, entry);
        handle
    }

    /// Implements `UnhookWindowsHookEx`.
    pub fn unhook_windows_hook_ex(&mut self, hhook: Hhook) -> bool {
        if hhook == 0 {
            return false;
        }
        for chain in self.chains.values_mut() {
            if let Some(pos) = chain.iter().position(|e| e.handle == hhook) {
                chain.remove(pos);
                return true;
            }
        }
        false
    }

    /// Invokes all hooks registered for `id_hook` matching `thread_id` (thread-local or global).
    pub fn invoke(
        &self,
        id_hook: i32,
        thread_id: ThreadId,
        n_code: i32,
        wparam: WParam,
        lparam: LParam,
    ) -> LResult {
        let Some(chain) = self.chains.get(&id_hook) else {
            return 0;
        };
        let matching: Vec<HookCallback> = chain
            .iter()
            .filter(|e| e.thread_id == 0 || e.thread_id == thread_id)
            .map(|e| Arc::clone(&e.callback))
            .collect();
        Self::run_slice(&matching, n_code, wparam, lparam)
    }

    /// Implements `CallNextHookEx` starting after `hhook` in its hook chain.
    pub fn call_next_hook_ex(
        &self,
        hhook: Hhook,
        n_code: i32,
        wparam: WParam,
        lparam: LParam,
    ) -> LResult {
        if hhook == 0 {
            return 0;
        }
        for chain in self.chains.values() {
            if let Some(pos) = chain.iter().position(|e| e.handle == hhook) {
                let rest: Vec<HookCallback> = chain[pos + 1..]
                    .iter()
                    .map(|e| Arc::clone(&e.callback))
                    .collect();
                return Self::run_slice(&rest, n_code, wparam, lparam);
            }
        }
        0
    }

    pub fn hook_count(&self, id_hook: i32) -> usize {
        self.chains.get(&id_hook).map_or(0, Vec::len)
    }

    fn run_slice(
        hooks: &[HookCallback],
        n_code: i32,
        wparam: WParam,
        lparam: LParam,
    ) -> LResult {
        let Some((first, rest)) = hooks.split_first() else {
            return 0;
        };
        let mut next = |nc: i32, wp: WParam, lp: LParam| -> LResult {
            Self::run_slice(rest, nc, wp, lp)
        };
        (first)(n_code, wparam, lparam, &mut next)
    }
}

/// Per-thread Win32 message queue implementing exact `win32k` priority semantics.
#[derive(Debug, Clone)]
pub struct ThreadMessageQueue {
    pub thread_id: ThreadId,
    sent_queue: VecDeque<Msg>,
    posted_queue: VecDeque<Msg>,
    quit_pending: Option<i32>,
    input_queue: VecDeque<Msg>,
    paint_dirty_hwnds: Vec<Hwnd>,
    timers: CoalescedTimerWheel,
    cursor_pt: Point,
    changed_qs: u32,
}

impl ThreadMessageQueue {
    pub fn new(thread_id: ThreadId) -> Self {
        Self {
            thread_id,
            sent_queue: VecDeque::new(),
            posted_queue: VecDeque::new(),
            quit_pending: None,
            input_queue: VecDeque::new(),
            paint_dirty_hwnds: Vec::new(),
            timers: CoalescedTimerWheel::new(),
            cursor_pt: Point::default(),
            changed_qs: 0,
        }
    }

    pub fn set_cursor_pos(&mut self, pt: Point) {
        self.cursor_pt = pt;
    }

    pub fn timers(&self) -> &CoalescedTimerWheel {
        &self.timers
    }

    pub fn timers_mut(&mut self) -> &mut CoalescedTimerWheel {
        &mut self.timers
    }

    /// Enqueues a high-priority sent message (`SendMessageW` / `SendMessageTimeoutW` / `SendNotifyMessageW`).
    pub fn enqueue_sent(&mut self, mut msg: Msg) {
        if msg.time == 0 {
            msg.time = self.timers.now_ms() as u32;
        }
        self.sent_queue.push_back(msg);
        self.changed_qs |= QS_SENDMESSAGE;
    }

    /// Enqueues a posted FIFO message (`PostMessageW` / `PostThreadMessageW`).
    pub fn post_message(&mut self, hwnd: Hwnd, message: u32, wparam: WParam, lparam: LParam) -> bool {
        let msg = Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: self.timers.now_ms() as u32,
            pt: self.cursor_pt,
        };
        self.posted_queue.push_back(msg);
        self.changed_qs |= QS_POSTMESSAGE | QS_ALLPOSTMESSAGE;
        true
    }

    /// Sets the per-thread quit flag (`PostQuitMessage`).
    pub fn post_quit_message(&mut self, exit_code: i32) {
        self.quit_pending = Some(exit_code);
        self.changed_qs |= QS_POSTMESSAGE;
    }

    /// Enqueues a hardware input message (`WM_MOUSEMOVE`, `WM_KEY*`, `WM_MOUSEWHEEL`, mouse buttons).
    ///
    /// Consecutive `WM_MOUSEMOVE` messages for the same HWND are coalesced in place
    /// so only the newest pointer coordinates are retained.
    pub fn push_input(&mut self, hwnd: Hwnd, message: u32, wparam: WParam, lparam: LParam, pt: Point) {
        self.cursor_pt = pt;
        let now = self.timers.now_ms() as u32;
        if message == WM_MOUSEMOVE {
            if let Some(last) = self.input_queue.back_mut() {
                if last.message == WM_MOUSEMOVE && last.hwnd == hwnd {
                    last.wparam = wparam;
                    last.lparam = lparam;
                    last.time = now;
                    last.pt = pt;
                    self.changed_qs |= QS_MOUSEMOVE;
                    return;
                }
            }
        }
        self.input_queue.push_back(Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: now,
            pt,
        });
        self.changed_qs |= input_msg_qs_flag(message);
    }

    /// Marks `hwnd` as having a non-empty update region for synthesized `WM_PAINT`.
    pub fn mark_paint_dirty(&mut self, hwnd: Hwnd) {
        if hwnd != 0 && !self.paint_dirty_hwnds.contains(&hwnd) {
            self.paint_dirty_hwnds.push(hwnd);
            self.changed_qs |= QS_PAINT;
        }
    }

    /// Clears `hwnd` from the synthesized `WM_PAINT` list (called on `BeginPaint`/`ValidateRect`).
    pub fn clear_paint_dirty(&mut self, hwnd: Hwnd) {
        self.paint_dirty_hwnds.retain(|&h| h != hwnd);
    }

    pub fn set_timer(
        &mut self,
        hwnd: Hwnd,
        n_id_event: usize,
        u_elapse_ms: u32,
        timer_proc: usize,
    ) -> usize {
        self.timers.set_timer(hwnd, n_id_event, u_elapse_ms, timer_proc)
    }

    pub fn kill_timer(&mut self, hwnd: Hwnd, u_id_event: usize) -> bool {
        self.timers.kill_timer(hwnd, u_id_event)
    }

    pub fn advance_timers_ms(&mut self, elapsed_ms: u64) -> usize {
        let count = self.timers.advance_ms(elapsed_ms);
        if count > 0 {
            self.changed_qs |= QS_TIMER;
        }
        count
    }

    /// Computes current `QS_*` bits present in this thread's queue.
    pub fn current_qs_flags(&self) -> u32 {
        let mut bits = 0u32;
        if !self.sent_queue.is_empty() {
            bits |= QS_SENDMESSAGE;
        }
        if !self.posted_queue.is_empty() || self.quit_pending.is_some() {
            bits |= QS_POSTMESSAGE | QS_ALLPOSTMESSAGE;
        }
        for m in &self.input_queue {
            bits |= input_msg_qs_flag(m.message);
        }
        if !self.paint_dirty_hwnds.is_empty() {
            bits |= QS_PAINT;
        }
        if self.timers.has_ready() {
            bits |= QS_TIMER;
        }
        bits
    }

    /// Implements `GetQueueStatus`: high word = current bits, low word = new bits since last check.
    pub fn get_queue_status(&mut self, flags: u32) -> u32 {
        let current = self.current_qs_flags() & flags;
        let changed = self.changed_qs & flags;
        self.changed_qs &= !flags;
        (current << 16) | changed
    }

    /// Implements `PeekMessageW` following exact Win32 priority:
    /// Sent -> Posted -> Quit -> Input -> Synthesized `WM_PAINT` -> Synthesized `WM_TIMER`.
    pub fn peek_message_w(
        &mut self,
        out_msg: &mut Msg,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
        remove_msg: u32,
    ) -> bool {
        let remove = (remove_msg & PM_REMOVE) != 0;

        // 1. Sent messages (highest priority).
        if let Some(pos) = self
            .sent_queue
            .iter()
            .position(|m| msg_matches_filter(m, hwnd_filter, msg_min, msg_max))
        {
            let msg = if remove {
                self.sent_queue.remove(pos).unwrap()
            } else {
                self.sent_queue[pos]
            };
            *out_msg = msg;
            self.changed_qs &= !QS_SENDMESSAGE;
            return true;
        }

        // 2. Posted FIFO messages.
        if let Some(pos) = self
            .posted_queue
            .iter()
            .position(|m| msg_matches_filter(m, hwnd_filter, msg_min, msg_max))
        {
            let msg = if remove {
                self.posted_queue.remove(pos).unwrap()
            } else {
                self.posted_queue[pos]
            };
            *out_msg = msg;
            self.changed_qs &= !(QS_POSTMESSAGE | QS_ALLPOSTMESSAGE);
            return true;
        }

        // 2b. Pending PostQuitMessage (delivered once posted queue is drained).
        if let Some(exit_code) = self.quit_pending {
            let quit_msg = Msg {
                hwnd: 0,
                message: WM_QUIT,
                wparam: exit_code as usize,
                lparam: 0,
                time: self.timers.now_ms() as u32,
                pt: self.cursor_pt,
            };
            if msg_matches_filter(&quit_msg, hwnd_filter, msg_min, msg_max) {
                if remove {
                    self.quit_pending = None;
                }
                *out_msg = quit_msg;
                self.changed_qs &= !QS_POSTMESSAGE;
                return true;
            }
        }

        // 3. Hardware input messages (with WM_MOUSEMOVE already coalesced on insert).
        if let Some(pos) = self
            .input_queue
            .iter()
            .position(|m| msg_matches_filter(m, hwnd_filter, msg_min, msg_max))
        {
            let msg = if remove {
                self.input_queue.remove(pos).unwrap()
            } else {
                self.input_queue[pos]
            };
            *out_msg = msg;
            self.changed_qs &= !input_msg_qs_flag(msg.message);
            return true;
        }

        // 4. Synthesized WM_PAINT (only when update region is non-empty).
        // Note: WM_PAINT remains pending until BeginPaint/ValidateRect clears the update region.
        if (msg_min == 0 && msg_max == 0) || (WM_PAINT >= msg_min && WM_PAINT <= msg_max) {
            if let Some(&dirty_hwnd) = self
                .paint_dirty_hwnds
                .iter()
                .find(|&&h| hwnd_filter == 0 || h == hwnd_filter)
            {
                *out_msg = Msg {
                    hwnd: dirty_hwnd,
                    message: WM_PAINT,
                    wparam: 0,
                    lparam: 0,
                    time: self.timers.now_ms() as u32,
                    pt: self.cursor_pt,
                };
                self.changed_qs &= !QS_PAINT;
                return true;
            }
        }

        // 5. Synthesized WM_TIMER (coalesced per (hwnd, id)).
        if let Some(timer_msg) =
            self.timers
                .peek_ready(hwnd_filter, msg_min, msg_max, remove, self.cursor_pt)
        {
            *out_msg = timer_msg;
            self.changed_qs &= !QS_TIMER;
            return true;
        }

        false
    }

    /// Implements `GetMessageW`: returns `1` for a regular message, `0` for `WM_QUIT`,
    /// or `-1` if no message is available in this non-blocking simulation.
    pub fn get_message_w(
        &mut self,
        out_msg: &mut Msg,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
    ) -> i32 {
        if self.peek_message_w(out_msg, hwnd_filter, msg_min, msg_max, PM_REMOVE) {
            if out_msg.message == WM_QUIT {
                0
            } else {
                1
            }
        } else {
            -1
        }
    }

    /// Implements `TranslateMessage`: converts virtual-key `WM_KEYDOWN`/`WM_SYSKEYDOWN`
    /// into a posted `WM_CHAR`/`WM_SYSCHAR`.
    pub fn translate_message(&mut self, msg: &Msg) -> bool {
        let char_msg = match msg.message {
            WM_KEYDOWN => WM_CHAR,
            WM_SYSKEYDOWN => WM_SYSCHAR,
            _ => return false,
        };
        let vk = msg.wparam as u32;
        let ch = match vk {
            0x08 | 0x09 | 0x0D | 0x1B | 0x20 => vk, // Backspace, Tab, Enter, Esc, Space
            0x30..=0x39 => vk,                      // '0'..'9'
            0x41..=0x5A => vk + 0x20,               // 'a'..'z' (unshifted default)
            _ => return false,
        };
        self.post_message(msg.hwnd, char_msg, ch as WParam, msg.lparam);
        true
    }

    /// Implements `WaitMessage` (deterministic non-blocking check).
    pub fn wait_message(&self) -> bool {
        self.current_qs_flags() != 0
    }
}

/// Multi-thread message hub owning per-thread queues, registered window messages, and hooks.
#[derive(Default)]
pub struct MessageQueueHub {
    queues: HashMap<ThreadId, ThreadMessageQueue>,
    registered_msgs: HashMap<String, u32>,
    next_registered_msg: u32,
    hooks: HookTable,
}

impl MessageQueueHub {
    pub fn new() -> Self {
        Self {
            queues: HashMap::new(),
            registered_msgs: HashMap::new(),
            next_registered_msg: REGISTERED_MSG_MIN,
            hooks: HookTable::new(),
        }
    }

    pub fn thread_queue(&mut self, thread_id: ThreadId) -> &mut ThreadMessageQueue {
        self.queues
            .entry(thread_id)
            .or_insert_with(|| ThreadMessageQueue::new(thread_id))
    }

    pub fn thread_queue_ref(&self, thread_id: ThreadId) -> Option<&ThreadMessageQueue> {
        self.queues.get(&thread_id)
    }

    pub fn hooks(&self) -> &HookTable {
        &self.hooks
    }

    pub fn hooks_mut(&mut self) -> &mut HookTable {
        &mut self.hooks
    }

    /// Implements `RegisterWindowMessageW`.
    pub fn register_window_message_w(&mut self, name: &str) -> u32 {
        if name.is_empty() {
            return 0;
        }
        if let Some(&id) = self.registered_msgs.get(name) {
            return id;
        }
        if self.next_registered_msg > REGISTERED_MSG_MAX {
            return 0;
        }
        let id = self.next_registered_msg;
        self.next_registered_msg += 1;
        self.registered_msgs.insert(name.to_string(), id);
        id
    }

    /// Implements `SendMessageW`: invokes `WH_CALLWNDPROC` and delivers synchronously via `wndproc`.
    pub fn send_message_w<F>(
        &mut self,
        target_thread: ThreadId,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
        mut wndproc: F,
    ) -> LResult
    where
        F: FnMut(Hwnd, u32, WParam, LParam) -> LResult,
    {
        let _ = self
            .hooks
            .invoke(WH_CALLWNDPROC, target_thread, HC_ACTION, 0, message as LParam);
        wndproc(hwnd, message, wparam, lparam)
    }

    /// Implements `SendMessageTimeoutW`. Returns `Some(lresult)` or `None` if hung with `SMTO_ABORTIFHUNG`.
    #[allow(clippy::too_many_arguments)]
    pub fn send_message_timeout_w<F>(
        &mut self,
        target_thread: ThreadId,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
        flags: u32,
        timeout_ms: u32,
        target_hung: bool,
        wndproc: F,
    ) -> Option<LResult>
    where
        F: FnMut(Hwnd, u32, WParam, LParam) -> LResult,
    {
        let _ = timeout_ms;
        if target_hung && (flags & SMTO_ABORTIFHUNG) != 0 {
            return None;
        }
        Some(self.send_message_w(target_thread, hwnd, message, wparam, lparam, wndproc))
    }

    /// Implements `SendNotifyMessageW`: queues a sent message on `target_thread` without blocking.
    pub fn send_notify_message_w(
        &mut self,
        target_thread: ThreadId,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
    ) -> bool {
        let q = self.thread_queue(target_thread);
        q.enqueue_sent(Msg {
            hwnd,
            message,
            wparam,
            lparam,
            time: 0,
            pt: q.cursor_pt,
        });
        true
    }

    /// Implements `PostMessageW`.
    pub fn post_message_w(
        &mut self,
        target_thread: ThreadId,
        hwnd: Hwnd,
        message: u32,
        wparam: WParam,
        lparam: LParam,
    ) -> bool {
        self.thread_queue(target_thread)
            .post_message(hwnd, message, wparam, lparam)
    }

    /// Implements `PostThreadMessageW` (`hwnd == 0`).
    pub fn post_thread_message_w(
        &mut self,
        target_thread: ThreadId,
        message: u32,
        wparam: WParam,
        lparam: LParam,
    ) -> bool {
        self.thread_queue(target_thread)
            .post_message(0, message, wparam, lparam)
    }

    /// Implements `PostQuitMessage`.
    pub fn post_quit_message(&mut self, thread_id: ThreadId, exit_code: i32) {
        self.thread_queue(thread_id).post_quit_message(exit_code);
    }

    /// Implements `PeekMessageW` and invokes `WH_GETMESSAGE` when removing a message.
    pub fn peek_message_w(
        &mut self,
        thread_id: ThreadId,
        out_msg: &mut Msg,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
        remove_msg: u32,
    ) -> bool {
        let found = self
            .thread_queue(thread_id)
            .peek_message_w(out_msg, hwnd_filter, msg_min, msg_max, remove_msg);
        if found && (remove_msg & PM_REMOVE) != 0 {
            let _ = self.hooks.invoke(
                WH_GETMESSAGE,
                thread_id,
                HC_ACTION,
                PM_REMOVE as WParam,
                out_msg.message as LParam,
            );
        }
        found
    }

    /// Implements `GetMessageW` and invokes `WH_GETMESSAGE`.
    pub fn get_message_w(
        &mut self,
        thread_id: ThreadId,
        out_msg: &mut Msg,
        hwnd_filter: Hwnd,
        msg_min: u32,
        msg_max: u32,
    ) -> i32 {
        let rc = self
            .thread_queue(thread_id)
            .get_message_w(out_msg, hwnd_filter, msg_min, msg_max);
        if rc >= 0 {
            let _ = self.hooks.invoke(
                WH_GETMESSAGE,
                thread_id,
                HC_ACTION,
                PM_REMOVE as WParam,
                out_msg.message as LParam,
            );
        }
        rc
    }

    /// Implements `TranslateMessage`.
    pub fn translate_message(&mut self, thread_id: ThreadId, msg: &Msg) -> bool {
        self.thread_queue(thread_id).translate_message(msg)
    }

    /// Implements `DispatchMessageW`.
    pub fn dispatch_message_w<F>(&self, msg: &Msg, mut wndproc: F) -> LResult
    where
        F: FnMut(Hwnd, u32, WParam, LParam) -> LResult,
    {
        wndproc(msg.hwnd, msg.message, msg.wparam, msg.lparam)
    }

    /// Implements `WaitMessage`.
    pub fn wait_message(&self, thread_id: ThreadId) -> bool {
        self.queues
            .get(&thread_id)
            .is_some_and(ThreadMessageQueue::wait_message)
    }

    /// Implements `GetQueueStatus`.
    pub fn get_queue_status(&mut self, thread_id: ThreadId, flags: u32) -> u32 {
        self.thread_queue(thread_id).get_queue_status(flags)
    }

    /// Implements `SetTimer`.
    pub fn set_timer(
        &mut self,
        thread_id: ThreadId,
        hwnd: Hwnd,
        n_id_event: usize,
        u_elapse_ms: u32,
        timer_proc: usize,
    ) -> usize {
        self.thread_queue(thread_id)
            .set_timer(hwnd, n_id_event, u_elapse_ms, timer_proc)
    }

    /// Implements `KillTimer`.
    pub fn kill_timer(&mut self, thread_id: ThreadId, hwnd: Hwnd, u_id_event: usize) -> bool {
        self.thread_queue(thread_id).kill_timer(hwnd, u_id_event)
    }

    /// Advances all thread timer wheels by `elapsed_ms`.
    pub fn advance_all_timers_ms(&mut self, elapsed_ms: u64) -> usize {
        let mut total = 0usize;
        for q in self.queues.values_mut() {
            total += q.advance_timers_ms(elapsed_ms);
        }
        total
    }

    /// Implements `SetWindowsHookExW`.
    pub fn set_windows_hook_ex_w(
        &mut self,
        id_hook: i32,
        callback: HookCallback,
        thread_id: ThreadId,
    ) -> Hhook {
        self.hooks.set_windows_hook_ex_w(id_hook, callback, thread_id)
    }

    /// Implements `UnhookWindowsHookEx`.
    pub fn unhook_windows_hook_ex(&mut self, hhook: Hhook) -> bool {
        self.hooks.unhook_windows_hook_ex(hhook)
    }

    /// Implements `CallNextHookEx`.
    pub fn call_next_hook_ex(
        &self,
        hhook: Hhook,
        n_code: i32,
        wparam: WParam,
        lparam: LParam,
    ) -> LResult {
        self.hooks.call_next_hook_ex(hhook, n_code, wparam, lparam)
    }
}
