//! `CoreMessaging.dll` and `twinapi.appcore.dll` runtime for vibeOS.
//!
//! Implements `DispatcherQueueController`, `DispatcherQueue` (priority
//! scheduling, timers, event pumping, clean shutdown), `CoreWindow`,
//! `CoreDispatcher`, `CoreApplicationView`, and `ApplicationView`.
//!
//! All timer scheduling uses explicit monotonic millisecond timestamps (`u64`)
//! so execution is deterministic and safe on `wasm32-unknown-unknown`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BinaryHeap, VecDeque};

use super::{E_INVALIDARG, HResult, RO_E_CLOSED, S_OK};

/// Priority level for items queued on a `DispatcherQueue`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(i32)]
pub enum DispatcherQueuePriority {
    Low = -10,
    Normal = 0,
    High = 10,
}

/// Identifier for a timer created via `DispatcherQueue::create_timer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct TimerId(pub u64);

struct QueuedTask {
    priority: DispatcherQueuePriority,
    seq: u64,
    callback: Box<dyn FnOnce()>,
}

impl PartialEq for QueuedTask {
    fn eq(&self, other: &Self) -> bool {
        self.priority == other.priority && self.seq == other.seq
    }
}

impl Eq for QueuedTask {}

impl PartialOrd for QueuedTask {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for QueuedTask {
    fn cmp(&self, other: &Self) -> Ordering {
        // Higher priority comes first; lower sequence number comes first (FIFO).
        self.priority
            .cmp(&other.priority)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

struct DispatcherTimerEntry {
    interval_ms: u64,
    is_repeating: bool,
    is_running: bool,
    next_fire_ms: u64,
    fire_count: u64,
    callback: Box<dyn FnMut()>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QueueState {
    Running,
    ShuttingDown,
    Shutdown,
}

/// `Windows.System.DispatcherQueue` (`CoreMessaging.dll`).
pub struct DispatcherQueue {
    thread_id: u32,
    state: QueueState,
    next_seq: u64,
    next_timer_id: u64,
    tasks: BinaryHeap<QueuedTask>,
    timers: BTreeMap<TimerId, DispatcherTimerEntry>,
}

impl Default for DispatcherQueue {
    fn default() -> Self {
        Self::new(1)
    }
}

impl DispatcherQueue {
    /// Creates a new `DispatcherQueue` bound to `thread_id`.
    pub fn new(thread_id: u32) -> Self {
        Self {
            thread_id,
            state: QueueState::Running,
            next_seq: 1,
            next_timer_id: 1,
            tasks: BinaryHeap::new(),
            timers: BTreeMap::new(),
        }
    }

    /// Returns the logical owner thread ID of this queue.
    pub const fn thread_id(&self) -> u32 {
        self.thread_id
    }

    /// Returns `true` if `current_thread_id` matches the queue's owner thread.
    pub const fn has_thread_access(&self, current_thread_id: u32) -> bool {
        self.thread_id == current_thread_id
    }

    /// Returns `true` once `shutdown_queue` has completed.
    pub const fn is_shutdown(&self) -> bool {
        matches!(self.state, QueueState::Shutdown)
    }

    /// Returns the number of pending work items currently in the queue.
    pub fn pending_count(&self) -> usize {
        self.tasks.len()
    }

    /// Enqueues a work item at `DispatcherQueuePriority::Normal`.
    pub fn try_enqueue(&mut self, callback: Box<dyn FnOnce()>) -> bool {
        self.try_enqueue_with_priority(DispatcherQueuePriority::Normal, callback)
    }

    /// Enqueues a work item at the specified `priority`.
    /// Returns `false` if the queue is shutting down or shut down.
    pub fn try_enqueue_with_priority(
        &mut self,
        priority: DispatcherQueuePriority,
        callback: Box<dyn FnOnce()>,
    ) -> bool {
        if self.state != QueueState::Running {
            return false;
        }
        let seq = self.next_seq;
        self.next_seq += 1;
        self.tasks.push(QueuedTask {
            priority,
            seq,
            callback,
        });
        true
    }

    /// Creates a timer attached to this `DispatcherQueue`.
    /// The timer starts stopped until `start_timer` is called.
    pub fn create_timer(
        &mut self,
        interval_ms: u64,
        is_repeating: bool,
        callback: Box<dyn FnMut()>,
    ) -> Result<TimerId, HResult> {
        if self.state != QueueState::Running {
            return Err(RO_E_CLOSED);
        }
        if interval_ms == 0 {
            return Err(E_INVALIDARG);
        }
        let id = TimerId(self.next_timer_id);
        self.next_timer_id += 1;
        self.timers.insert(
            id,
            DispatcherTimerEntry {
                interval_ms,
                is_repeating,
                is_running: false,
                next_fire_ms: 0,
                fire_count: 0,
                callback,
            },
        );
        Ok(id)
    }

    /// Starts (or restarts) a timer relative to `now_ms`.
    pub fn start_timer(&mut self, timer_id: TimerId, now_ms: u64) -> Result<(), HResult> {
        if self.state != QueueState::Running {
            return Err(RO_E_CLOSED);
        }
        let entry = self.timers.get_mut(&timer_id).ok_or(E_INVALIDARG)?;
        entry.is_running = true;
        entry.next_fire_ms = now_ms.saturating_add(entry.interval_ms);
        Ok(())
    }

    /// Stops a running timer without destroying it.
    pub fn stop_timer(&mut self, timer_id: TimerId) -> Result<(), HResult> {
        let entry = self.timers.get_mut(&timer_id).ok_or(E_INVALIDARG)?;
        entry.is_running = false;
        Ok(())
    }

    /// Returns how many times `timer_id` has fired so far.
    pub fn timer_fire_count(&self, timer_id: TimerId) -> Option<u64> {
        self.timers.get(&timer_id).map(|t| t.fire_count)
    }

    /// Executes pending queued callbacks in priority/FIFO order and fires any
    /// timers due at or before `now_ms`. Returns total callbacks executed.
    pub fn pump_events(&mut self, now_ms: u64) -> usize {
        if self.state == QueueState::Shutdown {
            return 0;
        }
        let mut executed = 0usize;

        // 1. Drain currently queued work items in priority order.
        while let Some(task) = self.tasks.pop() {
            (task.callback)();
            executed += 1;
        }

        // 2. Fire due timers in deterministic TimerId order.
        let due_ids: Vec<TimerId> = self
            .timers
            .iter()
            .filter_map(|(&id, t)| {
                if t.is_running && now_ms >= t.next_fire_ms {
                    Some(id)
                } else {
                    None
                }
            })
            .collect();

        for id in due_ids {
            if let Some(entry) = self.timers.get_mut(&id) {
                if !entry.is_running || now_ms < entry.next_fire_ms {
                    continue;
                }
                (entry.callback)();
                entry.fire_count += 1;
                executed += 1;
                if entry.is_repeating {
                    entry.next_fire_ms = now_ms.saturating_add(entry.interval_ms);
                } else {
                    entry.is_running = false;
                }
            }
        }

        executed
    }

    /// Pumps at most one pending work item (or one due timer if no work item is
    /// queued). Returns `true` if one item was dispatched.
    pub fn pump_one(&mut self, now_ms: u64) -> bool {
        if self.state == QueueState::Shutdown {
            return false;
        }
        if let Some(task) = self.tasks.pop() {
            (task.callback)();
            return true;
        }
        let due_id = self.timers.iter().find_map(|(&id, t)| {
            if t.is_running && now_ms >= t.next_fire_ms {
                Some(id)
            } else {
                None
            }
        });
        if let Some(id) = due_id
            && let Some(entry) = self.timers.get_mut(&id)
        {
            (entry.callback)();
            entry.fire_count += 1;
            if entry.is_repeating {
                entry.next_fire_ms = now_ms.saturating_add(entry.interval_ms);
            } else {
                entry.is_running = false;
            }
            return true;
        }
        false
    }

    /// Shuts down the queue: stops all timers, drains remaining queued work
    /// items, and rejects any subsequent `try_enqueue` calls.
    pub fn shutdown_queue(&mut self) {
        if self.state == QueueState::Shutdown {
            return;
        }
        self.state = QueueState::ShuttingDown;
        for entry in self.timers.values_mut() {
            entry.is_running = false;
        }
        while let Some(task) = self.tasks.pop() {
            (task.callback)();
        }
        self.timers.clear();
        self.state = QueueState::Shutdown;
    }
}

/// `Windows.System.DispatcherQueueController` (`CoreMessaging.dll`).
pub struct DispatcherQueueController {
    dedicated_thread: bool,
    queue: DispatcherQueue,
}

impl DispatcherQueueController {
    /// `CreateDispatcherQueueController` with `DQTYPE_THREAD_DEDICATED`.
    pub fn create_on_dedicated_thread() -> Self {
        Self {
            dedicated_thread: true,
            queue: DispatcherQueue::new(2),
        }
    }

    /// `CreateDispatcherQueueController` with `DQTYPE_THREAD_CURRENT`.
    pub fn create_on_current_thread(thread_id: u32) -> Self {
        Self {
            dedicated_thread: false,
            queue: DispatcherQueue::new(thread_id),
        }
    }

    /// Returns `true` if the controller was created on a dedicated thread.
    pub const fn is_dedicated_thread(&self) -> bool {
        self.dedicated_thread
    }

    /// Returns a shared reference to the owned `DispatcherQueue`.
    pub const fn dispatcher_queue(&self) -> &DispatcherQueue {
        &self.queue
    }

    /// Returns a mutable reference to the owned `DispatcherQueue`.
    pub fn dispatcher_queue_mut(&mut self) -> &mut DispatcherQueue {
        &mut self.queue
    }

    /// `DispatcherQueueController::ShutdownQueueAsync`: drains and shuts down
    /// the owned `DispatcherQueue`.
    pub fn shutdown_queue_async(&mut self) -> HResult {
        self.queue.shutdown_queue();
        S_OK
    }
}

/// 2D rectangle in DIPs (`Windows.Foundation.Rect`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RectF {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl RectF {
    pub const fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

/// 2D size in DIPs (`Windows.Foundation.Size`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SizeF {
    pub width: f32,
    pub height: f32,
}

impl SizeF {
    pub const fn new(width: f32, height: f32) -> Self {
        Self { width, height }
    }
}

/// `Windows.UI.Core.CoreWindowActivationState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreWindowActivationState {
    CodeActivated,
    Deactivated,
    PointerActivated,
}

/// `Windows.UI.Core.CoreProcessEventsOption`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreProcessEventsOption {
    ProcessOneAndAllPending,
    ProcessOneIfPresent,
    ProcessUntilQuit,
    ProcessAllIfPresent,
}

/// Events produced by `CoreWindow` (`twinapi.appcore.dll`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CoreWindowEvent {
    Activated(CoreWindowActivationState),
    VisibilityChanged(bool),
    SizeChanged(SizeF),
    FocusChanged(bool),
    Closed,
}

/// `Windows.UI.Core.CoreDispatcher` (`twinapi.appcore.dll`).
pub struct CoreDispatcher {
    queue: DispatcherQueue,
    pending_events: VecDeque<CoreWindowEvent>,
    processed_events: Vec<CoreWindowEvent>,
    should_exit: bool,
}

impl Default for CoreDispatcher {
    fn default() -> Self {
        Self::new(1)
    }
}

impl CoreDispatcher {
    pub fn new(thread_id: u32) -> Self {
        Self {
            queue: DispatcherQueue::new(thread_id),
            pending_events: VecDeque::new(),
            processed_events: Vec::new(),
            should_exit: false,
        }
    }

    /// Returns a mutable reference to the underlying `DispatcherQueue`.
    pub fn queue_mut(&mut self) -> &mut DispatcherQueue {
        &mut self.queue
    }

    /// Returns a shared reference to the underlying `DispatcherQueue`.
    pub const fn queue(&self) -> &DispatcherQueue {
        &self.queue
    }

    /// Posts a `CoreWindowEvent` onto the dispatcher event queue.
    pub fn post_event(&mut self, event: CoreWindowEvent) {
        self.pending_events.push_back(event);
    }

    /// Signals `ProcessUntilQuit` loops to stop.
    pub fn stop_process_events(&mut self) {
        self.should_exit = true;
    }

    /// Returns `true` if `stop_process_events` was requested.
    pub const fn should_exit(&self) -> bool {
        self.should_exit
    }

    /// `CoreDispatcher::ProcessEvents`: dispatches pending window events and
    /// queued callbacks according to `option`. Returns total items processed.
    pub fn process_events(&mut self, option: CoreProcessEventsOption, now_ms: u64) -> usize {
        let mut count = 0usize;
        match option {
            CoreProcessEventsOption::ProcessOneIfPresent => {
                if let Some(ev) = self.pending_events.pop_front() {
                    if matches!(ev, CoreWindowEvent::Closed) {
                        self.should_exit = true;
                    }
                    self.processed_events.push(ev);
                    count += 1;
                } else if self.queue.pump_one(now_ms) {
                    count += 1;
                }
            }
            CoreProcessEventsOption::ProcessAllIfPresent
            | CoreProcessEventsOption::ProcessOneAndAllPending => {
                while let Some(ev) = self.pending_events.pop_front() {
                    if matches!(ev, CoreWindowEvent::Closed) {
                        self.should_exit = true;
                    }
                    self.processed_events.push(ev);
                    count += 1;
                }
                count += self.queue.pump_events(now_ms);
            }
            CoreProcessEventsOption::ProcessUntilQuit => {
                // Drain until empty or quit is signaled (non-blocking for deterministic/wasm runs).
                while !self.should_exit {
                    let mut progressed = false;
                    if let Some(ev) = self.pending_events.pop_front() {
                        if matches!(ev, CoreWindowEvent::Closed) {
                            self.should_exit = true;
                        }
                        self.processed_events.push(ev);
                        count += 1;
                        progressed = true;
                    }
                    if !self.should_exit && self.queue.pump_one(now_ms) {
                        count += 1;
                        progressed = true;
                    }
                    if !progressed {
                        break;
                    }
                }
            }
        }
        count
    }

    /// Drains and returns all events that have been dispatched by `process_events`.
    pub fn take_processed_events(&mut self) -> Vec<CoreWindowEvent> {
        std::mem::take(&mut self.processed_events)
    }

    /// Returns the count of pending undispatched window events.
    pub fn pending_event_count(&self) -> usize {
        self.pending_events.len()
    }
}

/// `Windows.UI.Core.CoreWindow` (`twinapi.appcore.dll`).
pub struct CoreWindow {
    bounds: RectF,
    visible: bool,
    has_focus: bool,
    activation_state: CoreWindowActivationState,
    closed: bool,
    dispatcher: CoreDispatcher,
}

impl Default for CoreWindow {
    fn default() -> Self {
        Self::new(RectF::new(0.0, 0.0, 1024.0, 768.0))
    }
}

impl CoreWindow {
    pub fn new(bounds: RectF) -> Self {
        Self {
            bounds,
            visible: false,
            has_focus: false,
            activation_state: CoreWindowActivationState::Deactivated,
            closed: false,
            dispatcher: CoreDispatcher::new(1),
        }
    }

    /// Activates the window (`CoreWindow::Activate`), making it visible and
    /// focused and queueing activation/visibility/focus events.
    pub fn activate(&mut self) {
        if self.closed {
            return;
        }
        self.activation_state = CoreWindowActivationState::CodeActivated;
        self.dispatcher
            .post_event(CoreWindowEvent::Activated(self.activation_state));
        if !self.visible {
            self.visible = true;
            self.dispatcher
                .post_event(CoreWindowEvent::VisibilityChanged(true));
        }
        if !self.has_focus {
            self.has_focus = true;
            self.dispatcher
                .post_event(CoreWindowEvent::FocusChanged(true));
        }
    }

    /// Deactivates the window and removes focus.
    pub fn deactivate(&mut self) {
        if self.closed {
            return;
        }
        self.activation_state = CoreWindowActivationState::Deactivated;
        self.dispatcher
            .post_event(CoreWindowEvent::Activated(self.activation_state));
        if self.has_focus {
            self.has_focus = false;
            self.dispatcher
                .post_event(CoreWindowEvent::FocusChanged(false));
        }
    }

    /// Updates window visibility and posts `VisibilityChanged` on state change.
    pub fn set_visible(&mut self, visible: bool) {
        if self.closed || self.visible == visible {
            return;
        }
        self.visible = visible;
        self.dispatcher
            .post_event(CoreWindowEvent::VisibilityChanged(visible));
    }

    /// Updates keyboard focus and posts `FocusChanged` on state change.
    pub fn set_focus(&mut self, focused: bool) {
        if self.closed || self.has_focus == focused {
            return;
        }
        self.has_focus = focused;
        self.dispatcher
            .post_event(CoreWindowEvent::FocusChanged(focused));
    }

    /// Updates window bounds and posts `SizeChanged` when width or height changes.
    pub fn set_bounds(&mut self, bounds: RectF) {
        if self.closed {
            return;
        }
        let size_changed = (self.bounds.width - bounds.width).abs() > f32::EPSILON
            || (self.bounds.height - bounds.height).abs() > f32::EPSILON;
        self.bounds = bounds;
        if size_changed {
            self.dispatcher.post_event(CoreWindowEvent::SizeChanged(
                SizeF::new(bounds.width, bounds.height),
            ));
        }
    }

    /// Closes the window, posts `Closed`, and stops the dispatcher.
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.visible = false;
        self.has_focus = false;
        self.activation_state = CoreWindowActivationState::Deactivated;
        self.dispatcher.post_event(CoreWindowEvent::Closed);
        self.dispatcher.stop_process_events();
    }

    pub const fn bounds(&self) -> RectF {
        self.bounds
    }

    pub const fn is_visible(&self) -> bool {
        self.visible
    }

    pub const fn has_focus(&self) -> bool {
        self.has_focus
    }

    pub const fn is_closed(&self) -> bool {
        self.closed
    }

    pub const fn activation_state(&self) -> CoreWindowActivationState {
        self.activation_state
    }

    pub const fn dispatcher(&self) -> &CoreDispatcher {
        &self.dispatcher
    }

    pub fn dispatcher_mut(&mut self) -> &mut CoreDispatcher {
        &mut self.dispatcher
    }
}

/// `Windows.UI.ViewManagement.ApplicationView` (`twinapi.appcore.dll`).
#[derive(Debug, Clone)]
pub struct ApplicationView {
    pub id: i32,
    pub title: String,
    pub min_size: SizeF,
    pub max_size: SizeF,
    pub visible_bounds: RectF,
    pub is_full_screen: bool,
}

impl ApplicationView {
    pub fn new(id: i32, initial_bounds: RectF) -> Self {
        Self {
            id,
            title: String::new(),
            min_size: SizeF::new(192.0, 48.0),
            max_size: SizeF::new(7680.0, 4320.0),
            visible_bounds: initial_bounds,
            is_full_screen: false,
        }
    }

    /// `ApplicationView::SetPreferredMinSize`.
    pub fn set_preferred_min_size(&mut self, min_size: SizeF) {
        if min_size.width.is_finite()
            && min_size.height.is_finite()
            && min_size.width >= 192.0
            && min_size.height >= 48.0
        {
            self.min_size = min_size;
        }
    }

    /// `ApplicationView::TryResizeView`: attempts to resize `window` and this
    /// view to `desired_size`. Returns `false` if the window is closed or the
    /// size is outside `[min_size, max_size]`.
    pub fn try_resize_view(&mut self, desired_size: SizeF, window: &mut CoreWindow) -> bool {
        if window.is_closed() {
            return false;
        }
        if !desired_size.width.is_finite() || !desired_size.height.is_finite() {
            return false;
        }
        if desired_size.width < self.min_size.width
            || desired_size.height < self.min_size.height
            || desired_size.width > self.max_size.width
            || desired_size.height > self.max_size.height
        {
            return false;
        }
        let cur = window.bounds();
        let next = RectF::new(cur.x, cur.y, desired_size.width, desired_size.height);
        window.set_bounds(next);
        self.visible_bounds = next;
        true
    }
}

/// `Windows.ApplicationModel.Core.CoreApplicationView` (`twinapi.appcore.dll`).
pub struct CoreApplicationView {
    pub id: i32,
    pub is_main: bool,
    pub is_hosted: bool,
    pub core_window: CoreWindow,
    pub application_view: ApplicationView,
}

impl CoreApplicationView {
    pub fn new(id: i32, is_main: bool) -> Self {
        let initial_bounds = RectF::new(0.0, 0.0, 1024.0, 768.0);
        Self {
            id,
            is_main,
            is_hosted: false,
            core_window: CoreWindow::new(initial_bounds),
            application_view: ApplicationView::new(id, initial_bounds),
        }
    }

    /// Convenience wrapper invoking `ApplicationView::try_resize_view` on this
    /// view's `CoreWindow`.
    pub fn try_resize_view(&mut self, desired_size: SizeF) -> bool {
        self.application_view
            .try_resize_view(desired_size, &mut self.core_window)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn dispatcher_queue_priority_fifo_timers_and_shutdown() {
        let mut ctrl = DispatcherQueueController::create_on_current_thread(7);
        assert!(!ctrl.is_dedicated_thread());
        assert!(ctrl.dispatcher_queue().has_thread_access(7));
        assert!(!ctrl.dispatcher_queue().has_thread_access(99));

        let order: Rc<RefCell<Vec<&'static str>>> = Rc::new(RefCell::new(Vec::new()));
        let dq = ctrl.dispatcher_queue_mut();

        let o = Rc::clone(&order);
        assert!(dq.try_enqueue_with_priority(
            DispatcherQueuePriority::Normal,
            Box::new(move || o.borrow_mut().push("n1")),
        ));
        let o = Rc::clone(&order);
        assert!(dq.try_enqueue_with_priority(
            DispatcherQueuePriority::Low,
            Box::new(move || o.borrow_mut().push("l1")),
        ));
        let o = Rc::clone(&order);
        assert!(dq.try_enqueue_with_priority(
            DispatcherQueuePriority::High,
            Box::new(move || o.borrow_mut().push("h1")),
        ));
        let o = Rc::clone(&order);
        assert!(dq.try_enqueue(Box::new(move || o.borrow_mut().push("n2"))));
        let o = Rc::clone(&order);
        assert!(dq.try_enqueue_with_priority(
            DispatcherQueuePriority::High,
            Box::new(move || o.borrow_mut().push("h2")),
        ));

        let o = Rc::clone(&order);
        let tid = dq
            .create_timer(50, true, Box::new(move || o.borrow_mut().push("tick")))
            .unwrap();
        dq.start_timer(tid, 100).unwrap();

        // Pump at 120ms: tasks run in priority+FIFO order, timer not due yet.
        assert_eq!(dq.pump_events(120), 5);
        assert_eq!(*order.borrow(), vec!["h1", "h2", "n1", "n2", "l1"]);
        assert_eq!(dq.timer_fire_count(tid), Some(0));

        // Pump at 150ms: repeating timer fires once and reschedules to 200ms.
        assert_eq!(dq.pump_events(150), 1);
        assert_eq!(dq.timer_fire_count(tid), Some(1));
        assert_eq!(dq.pump_events(199), 0);
        assert_eq!(dq.pump_events(200), 1);
        assert_eq!(dq.timer_fire_count(tid), Some(2));

        // Enqueue one final item and shut down; shutdown drains it and rejects new items.
        let o = Rc::clone(&order);
        assert!(dq.try_enqueue(Box::new(move || o.borrow_mut().push("final"))));
        dq.shutdown_queue();
        assert!(dq.is_shutdown());
        assert_eq!(order.borrow().last(), Some(&"final"));
        assert!(!dq.try_enqueue(Box::new(|| {})));
    }

    #[test]
    fn core_window_dispatcher_and_application_view_resize() {
        let mut view = CoreApplicationView::new(42, true);
        assert!(view.is_main);
        assert!(!view.core_window.is_visible());

        view.core_window.activate();
        assert!(view.core_window.is_visible());
        assert!(view.core_window.has_focus());
        assert_eq!(
            view.core_window.activation_state(),
            CoreWindowActivationState::CodeActivated
        );

        // Reject too-small resize, accept valid resize.
        assert!(!view.try_resize_view(SizeF::new(50.0, 50.0)));
        assert!(view.try_resize_view(SizeF::new(1440.0, 900.0)));
        assert_eq!(view.core_window.bounds().width, 1440.0);
        assert_eq!(view.application_view.visible_bounds.height, 900.0);

        let processed = view
            .core_window
            .dispatcher_mut()
            .process_events(CoreProcessEventsOption::ProcessAllIfPresent, 0);
        assert_eq!(processed, 4);

        let events = view.core_window.dispatcher_mut().take_processed_events();
        assert_eq!(
            events,
            vec![
                CoreWindowEvent::Activated(CoreWindowActivationState::CodeActivated),
                CoreWindowEvent::VisibilityChanged(true),
                CoreWindowEvent::FocusChanged(true),
                CoreWindowEvent::SizeChanged(SizeF::new(1440.0, 900.0)),
            ]
        );

        view.core_window.close();
        assert!(!view.try_resize_view(SizeF::new(800.0, 600.0)));
    }
}
