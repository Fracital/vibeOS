//! Win10/11 Core Input & Messaging DLLs:
//! - `textinputframework.dll`
//! - `inputhost.dll`
//! - `coremessaging.dll`
//! - `coreuicomponents.dll`

use std::collections::{BTreeMap, VecDeque};

use super::msaa_uia::{Point, Rect, E_FAIL, E_INVALIDARG};

// ============================================================================
// 5. textinputframework.dll (Core Text Input)
// ============================================================================

/// Expressive input panel kind triggered by Win+. / Win+; / Win+V.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExpressivePanelKind {
    None,
    Emoji,
    Kaomoji,
    Symbols,
    Gif,
    ClipboardHistory,
}

/// Touch keyboard visibility state tracked by `TextInputHost`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchKeyboardState {
    Hidden,
    DockedBottom,
    Floating,
    Split,
}

/// Active text editing session within `TextInputHost`.
#[derive(Debug, Clone)]
pub struct TextInputSession {
    pub session_id: u64,
    pub target_hwnd: u64,
    pub input_scope: String,
    pub buffer: String,
    pub composing_text: String,
    pub candidates: Vec<String>,
    pub predictions: Vec<String>,
    pub active: bool,
}

/// `textinputframework.dll` Core Text Input host.
#[derive(Debug, Clone)]
pub struct TextInputFrameworkDll {
    next_session_id: u64,
    sessions: BTreeMap<u64, TextInputSession>,
    active_session: Option<u64>,
    touch_keyboard_state: TouchKeyboardState,
    expressive_panel: ExpressivePanelKind,
    prediction_dictionary: Vec<String>,
}

impl Default for TextInputFrameworkDll {
    fn default() -> Self {
        Self::new()
    }
}

impl TextInputFrameworkDll {
    pub fn new() -> Self {
        Self {
            next_session_id: 1,
            sessions: BTreeMap::new(),
            active_session: None,
            touch_keyboard_state: TouchKeyboardState::Hidden,
            expressive_panel: ExpressivePanelKind::None,
            prediction_dictionary: vec![
                "hello".to_string(),
                "help".to_string(),
                "settings".to_string(),
                "system".to_string(),
                "windows".to_string(),
                "vibeos".to_string(),
            ],
        }
    }

    /// Creates and activates a `TextInputHost` session for a window.
    pub fn create_text_input_session(&mut self, target_hwnd: u64, input_scope: &str) -> u64 {
        let id = self.next_session_id;
        self.next_session_id += 1;
        if let Some(prev) = self.active_session {
            if let Some(s) = self.sessions.get_mut(&prev) {
                s.active = false;
            }
        }
        self.sessions.insert(
            id,
            TextInputSession {
                session_id: id,
                target_hwnd,
                input_scope: input_scope.to_string(),
                buffer: String::new(),
                composing_text: String::new(),
                candidates: Vec::new(),
                predictions: Vec::new(),
                active: true,
            },
        );
        self.active_session = Some(id);
        id
    }

    /// Updates composing text, refreshes text predictions, and populates candidate list.
    pub fn update_composition(
        &mut self,
        session_id: u64,
        composing: &str,
        candidates: Vec<String>,
    ) -> Result<Vec<String>, i32> {
        let lower = composing.to_ascii_lowercase();
        let predictions: Vec<String> = if lower.is_empty() {
            Vec::new()
        } else {
            self.prediction_dictionary
                .iter()
                .filter(|w| w.starts_with(&lower))
                .cloned()
                .collect()
        };
        let session = self.sessions.get_mut(&session_id).ok_or(E_INVALIDARG)?;
        session.composing_text = composing.to_string();
        session.candidates = candidates;
        session.predictions = predictions.clone();
        Ok(predictions)
    }

    /// Commits a candidate by index (or the raw composing text if `index` is None).
    pub fn commit_candidate(
        &mut self,
        session_id: u64,
        candidate_index: Option<usize>,
    ) -> Result<String, i32> {
        let session = self.sessions.get_mut(&session_id).ok_or(E_INVALIDARG)?;
        let committed = match candidate_index {
            Some(idx) => session
                .candidates
                .get(idx)
                .cloned()
                .ok_or(E_INVALIDARG)?,
            None => session.composing_text.clone(),
        };
        session.buffer.push_str(&committed);
        session.composing_text.clear();
        session.candidates.clear();
        session.predictions.clear();
        Ok(committed)
    }

    pub fn set_touch_keyboard_state(&mut self, state: TouchKeyboardState) {
        self.touch_keyboard_state = state;
    }

    pub fn touch_keyboard_state(&self) -> TouchKeyboardState {
        self.touch_keyboard_state
    }

    /// Triggers or dismisses the emoji / clipboard panel.
    pub fn trigger_expressive_panel(&mut self, panel: ExpressivePanelKind) {
        if self.expressive_panel == panel {
            self.expressive_panel = ExpressivePanelKind::None;
        } else {
            self.expressive_panel = panel;
        }
    }

    pub fn expressive_panel(&self) -> ExpressivePanelKind {
        self.expressive_panel
    }

    pub fn session(&self, session_id: u64) -> Option<&TextInputSession> {
        self.sessions.get(&session_id)
    }
}

// ============================================================================
// 6. inputhost.dll (InputHost / XAML Islands input routing)
// ============================================================================

/// Pointer device kind for `inputhost.dll` frame dispatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerDeviceKind {
    Mouse,
    Touch,
    Pen,
}

/// Pointer/pen/touch input frame dispatched through `InputHost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InputPointerFrame {
    pub frame_id: u64,
    pub pointer_id: u32,
    pub device_kind: PointerDeviceKind,
    pub position: Point,
    pub pressure: u32, // 0..=1024 for pen/touch
    pub in_contact: bool,
    pub barrel_button: bool,
    pub eraser: bool,
}

/// XAML Islands `InputSite` bound to a host HWND and visual bounds.
#[derive(Debug, Clone)]
pub struct InputSite {
    pub site_id: u64,
    pub host_hwnd: u64,
    pub island_id: u64,
    pub bounds: Rect,
    pub enabled: bool,
    pub has_focus: bool,
    pub received_frames: Vec<InputPointerFrame>,
}

/// `inputhost.dll` XAML Islands input router and pointer frame dispatcher.
#[derive(Debug, Clone)]
pub struct InputHostDll {
    next_site_id: u64,
    next_frame_id: u64,
    sites: BTreeMap<u64, InputSite>,
    focused_site: Option<u64>,
}

impl Default for InputHostDll {
    fn default() -> Self {
        Self::new()
    }
}

impl InputHostDll {
    pub fn new() -> Self {
        Self {
            next_site_id: 1,
            next_frame_id: 1,
            sites: BTreeMap::new(),
            focused_site: None,
        }
    }

    /// Creates a XAML Islands `InputSite` (`CreateInputSite`).
    pub fn create_input_site(
        &mut self,
        host_hwnd: u64,
        island_id: u64,
        bounds: Rect,
    ) -> Result<u64, i32> {
        if host_hwnd == 0 {
            return Err(E_INVALIDARG);
        }
        let id = self.next_site_id;
        self.next_site_id += 1;
        self.sites.insert(
            id,
            InputSite {
                site_id: id,
                host_hwnd,
                island_id,
                bounds,
                enabled: true,
                has_focus: false,
                received_frames: Vec::new(),
            },
        );
        Ok(id)
    }

    /// Moves XAML Islands keyboard focus to `site_id`.
    pub fn set_site_focus(&mut self, site_id: u64) -> Result<(), i32> {
        if !self.sites.contains_key(&site_id) {
            return Err(E_INVALIDARG);
        }
        if let Some(prev) = self.focused_site {
            if let Some(site) = self.sites.get_mut(&prev) {
                site.has_focus = false;
            }
        }
        if let Some(site) = self.sites.get_mut(&site_id) {
            site.has_focus = true;
        }
        self.focused_site = Some(site_id);
        Ok(())
    }

    /// Hit-tests `position` against enabled `InputSite` instances and routes the pointer frame.
    pub fn dispatch_pointer_frame(
        &mut self,
        host_hwnd: u64,
        pointer_id: u32,
        device_kind: PointerDeviceKind,
        position: Point,
        pressure: u32,
        in_contact: bool,
    ) -> Result<u64, i32> {
        let target_site_id = self
            .sites
            .values()
            .find(|s| s.host_hwnd == host_hwnd && s.enabled && s.bounds.contains(position))
            .map(|s| s.site_id)
            .ok_or(E_FAIL)?;

        let frame_id = self.next_frame_id;
        self.next_frame_id += 1;

        let frame = InputPointerFrame {
            frame_id,
            pointer_id,
            device_kind,
            position,
            pressure: pressure.min(1024),
            in_contact,
            barrel_button: false,
            eraser: false,
        };

        if let Some(site) = self.sites.get_mut(&target_site_id) {
            site.received_frames.push(frame);
        }
        Ok(target_site_id)
    }

    pub fn site(&self, site_id: u64) -> Option<&InputSite> {
        self.sites.get(&site_id)
    }

    pub fn focused_site(&self) -> Option<u64> {
        self.focused_site
    }
}

// ============================================================================
// 7. coremessaging.dll (CoreMessaging & DispatcherQueue)
// ============================================================================

/// `DISPATCHERQUEUE_THREAD_TYPE`
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatcherQueueThreadType {
    Dedicated = 1,
    Current = 2,
}

/// `DISPATCHERQUEUE_THREAD_APARTMENTTYPE`
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatcherQueueApartmentType {
    None = 0,
    Asta = 1,
    Sta = 2,
}

/// `DispatcherQueuePriority`
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DispatcherQueuePriority {
    Low = -10,
    Normal = 0,
    High = 10,
}

/// Queued work item on a `DispatcherQueue`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatcherWorkItem {
    pub item_id: u64,
    pub source_thread_id: u32,
    pub priority: DispatcherQueuePriority,
    pub label: String,
    pub payload: Vec<u8>,
}

/// ALPC port message pumped by `CoreMessaging`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcCoreMessage {
    pub port_name: String,
    pub sender_pid: u32,
    pub message_id: u32,
    pub body: Vec<u8>,
}

/// Controller + cross-thread queue created by `CreateDispatcherQueueController`.
#[derive(Debug, Clone)]
pub struct DispatcherQueueController {
    pub controller_id: u64,
    pub owner_thread_id: u32,
    pub thread_type: DispatcherQueueThreadType,
    pub apartment_type: DispatcherQueueApartmentType,
    pub shut_down: bool,
    pub high_queue: VecDeque<DispatcherWorkItem>,
    pub normal_queue: VecDeque<DispatcherWorkItem>,
    pub low_queue: VecDeque<DispatcherWorkItem>,
    pub processed_count: u64,
}

/// `coremessaging.dll` engine with `CreateDispatcherQueueController`,
/// `CoreMessagingRegistrar`, and ALPC-backed message pump.
#[derive(Debug, Clone)]
pub struct CoreMessagingDll {
    next_id: u64,
    controllers: BTreeMap<u64, DispatcherQueueController>,
    registrar_endpoints: BTreeMap<String, u64>,
    alpc_inbox: BTreeMap<String, VecDeque<AlpcCoreMessage>>,
}

impl Default for CoreMessagingDll {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreMessagingDll {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            controllers: BTreeMap::new(),
            registrar_endpoints: BTreeMap::new(),
            alpc_inbox: BTreeMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// `CreateDispatcherQueueController(options, dispatcherQueueController)`
    pub fn create_dispatcher_queue_controller(
        &mut self,
        owner_thread_id: u32,
        thread_type: DispatcherQueueThreadType,
        apartment_type: DispatcherQueueApartmentType,
    ) -> Result<u64, i32> {
        if owner_thread_id == 0 {
            return Err(E_INVALIDARG);
        }
        let id = self.alloc_id();
        self.controllers.insert(
            id,
            DispatcherQueueController {
                controller_id: id,
                owner_thread_id,
                thread_type,
                apartment_type,
                shut_down: false,
                high_queue: VecDeque::new(),
                normal_queue: VecDeque::new(),
                low_queue: VecDeque::new(),
                processed_count: 0,
            },
        );
        Ok(id)
    }

    /// `CoreMessagingRegistrar` endpoint registration bound to a dispatcher queue.
    pub fn register_endpoint(&mut self, endpoint_name: &str, controller_id: u64) -> Result<(), i32> {
        if endpoint_name.is_empty() || !self.controllers.contains_key(&controller_id) {
            return Err(E_INVALIDARG);
        }
        self.registrar_endpoints
            .insert(endpoint_name.to_string(), controller_id);
        self.alpc_inbox
            .entry(endpoint_name.to_string())
            .or_default();
        Ok(())
    }

    pub fn lookup_endpoint(&self, endpoint_name: &str) -> Option<u64> {
        self.registrar_endpoints.get(endpoint_name).copied()
    }

    /// Enqueues a cross-thread work item on the specified dispatcher queue.
    pub fn try_enqueue_with_priority(
        &mut self,
        controller_id: u64,
        source_thread_id: u32,
        priority: DispatcherQueuePriority,
        label: &str,
        payload: Vec<u8>,
    ) -> Result<u64, i32> {
        let item_id = self.alloc_id();
        let ctrl = self
            .controllers
            .get_mut(&controller_id)
            .ok_or(E_INVALIDARG)?;
        if ctrl.shut_down {
            return Err(E_FAIL);
        }
        let item = DispatcherWorkItem {
            item_id,
            source_thread_id,
            priority,
            label: label.to_string(),
            payload,
        };
        match priority {
            DispatcherQueuePriority::High => ctrl.high_queue.push_back(item),
            DispatcherQueuePriority::Normal => ctrl.normal_queue.push_back(item),
            DispatcherQueuePriority::Low => ctrl.low_queue.push_back(item),
        }
        Ok(item_id)
    }

    /// Pumps the highest-priority pending work item from a dispatcher queue.
    pub fn pump_next(&mut self, controller_id: u64) -> Result<Option<DispatcherWorkItem>, i32> {
        let ctrl = self
            .controllers
            .get_mut(&controller_id)
            .ok_or(E_INVALIDARG)?;
        let next = ctrl
            .high_queue
            .pop_front()
            .or_else(|| ctrl.normal_queue.pop_front())
            .or_else(|| ctrl.low_queue.pop_front());
        if next.is_some() {
            ctrl.processed_count += 1;
        }
        Ok(next)
    }

    /// Posts an ALPC message to a registered CoreMessaging endpoint.
    pub fn post_alpc_message(
        &mut self,
        port_name: &str,
        sender_pid: u32,
        message_id: u32,
        body: Vec<u8>,
    ) -> Result<(), i32> {
        let queue = self.alpc_inbox.get_mut(port_name).ok_or(E_INVALIDARG)?;
        queue.push_back(AlpcCoreMessage {
            port_name: port_name.to_string(),
            sender_pid,
            message_id,
            body,
        });
        Ok(())
    }

    /// Pumps the next ALPC message from a registered endpoint.
    pub fn pump_alpc_message(&mut self, port_name: &str) -> Result<Option<AlpcCoreMessage>, i32> {
        let queue = self.alpc_inbox.get_mut(port_name).ok_or(E_INVALIDARG)?;
        Ok(queue.pop_front())
    }

    /// `ShutdownQueueAsync`
    pub fn shutdown_controller(&mut self, controller_id: u64) -> Result<(), i32> {
        let ctrl = self
            .controllers
            .get_mut(&controller_id)
            .ok_or(E_INVALIDARG)?;
        ctrl.shut_down = true;
        Ok(())
    }

    pub fn controller(&self, controller_id: u64) -> Option<&DispatcherQueueController> {
        self.controllers.get(&controller_id)
    }
}

// ============================================================================
// 8. coreuicomponents.dll (CoreUIComponents)
// ============================================================================

/// System backdrop material managed by `coreuicomponents.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemBackdropKind {
    None,
    Acrylic,
    Mica,
    MicaAlt,
}

/// Visual node inside a `CoreUI` visual tree.
#[derive(Debug, Clone)]
pub struct CoreUiVisualNode {
    pub visual_id: u64,
    pub parent_id: Option<u64>,
    pub name: String,
    pub bounds: Rect,
    pub visible: bool,
    pub focusable: bool,
    pub children: Vec<u64>,
}

/// Instance created by `CoreUICreateEx`.
#[derive(Debug, Clone)]
pub struct CoreUiContext {
    pub context_id: u64,
    pub flags: u32,
    pub backdrop: SystemBackdropKind,
    pub focused_visual: Option<u64>,
    pub root_visual: u64,
    pub visuals: BTreeMap<u64, CoreUiVisualNode>,
}

/// `coreuicomponents.dll` runtime for visual tree input routing, backdrop, and focus.
#[derive(Debug, Clone)]
pub struct CoreUiComponentsDll {
    next_id: u64,
    contexts: BTreeMap<u64, CoreUiContext>,
}

impl Default for CoreUiComponentsDll {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreUiComponentsDll {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            contexts: BTreeMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// `CoreUICreateEx(flags, ppv)`
    pub fn core_ui_create_ex(&mut self, flags: u32, viewport: Rect) -> u64 {
        let context_id = self.alloc_id();
        let root_id = self.alloc_id();
        let mut visuals = BTreeMap::new();
        visuals.insert(
            root_id,
            CoreUiVisualNode {
                visual_id: root_id,
                parent_id: None,
                name: "CoreUIRoot".to_string(),
                bounds: viewport,
                visible: true,
                focusable: true,
                children: Vec::new(),
            },
        );
        self.contexts.insert(
            context_id,
            CoreUiContext {
                context_id,
                flags,
                backdrop: SystemBackdropKind::Mica,
                focused_visual: Some(root_id),
                root_visual: root_id,
                visuals,
            },
        );
        context_id
    }

    pub fn add_visual(
        &mut self,
        context_id: u64,
        parent_id: u64,
        name: &str,
        bounds: Rect,
        focusable: bool,
    ) -> Result<u64, i32> {
        let visual_id = self.alloc_id();
        let ctx = self.contexts.get_mut(&context_id).ok_or(E_INVALIDARG)?;
        if !ctx.visuals.contains_key(&parent_id) {
            return Err(E_INVALIDARG);
        }
        ctx.visuals.insert(
            visual_id,
            CoreUiVisualNode {
                visual_id,
                parent_id: Some(parent_id),
                name: name.to_string(),
                bounds,
                visible: true,
                focusable,
                children: Vec::new(),
            },
        );
        if let Some(parent) = ctx.visuals.get_mut(&parent_id) {
            parent.children.push(visual_id);
        }
        Ok(visual_id)
    }

    /// Hit-tests the visual tree from deepest child to root for input routing.
    pub fn route_input_hit_test(&self, context_id: u64, pt: Point) -> Result<u64, i32> {
        let ctx = self.contexts.get(&context_id).ok_or(E_INVALIDARG)?;
        fn dfs(ctx: &CoreUiContext, node_id: u64, pt: Point) -> Option<u64> {
            let node = ctx.visuals.get(&node_id)?;
            if !node.visible || !node.bounds.contains(pt) {
                return None;
            }
            for &child_id in node.children.iter().rev() {
                if let Some(hit) = dfs(ctx, child_id, pt) {
                    return Some(hit);
                }
            }
            Some(node_id)
        }
        dfs(ctx, ctx.root_visual, pt).ok_or(E_FAIL)
    }

    /// Sets focus via the CoreUI focus manager.
    pub fn set_focus(&mut self, context_id: u64, visual_id: u64) -> Result<(), i32> {
        let ctx = self.contexts.get_mut(&context_id).ok_or(E_INVALIDARG)?;
        let node = ctx.visuals.get(&visual_id).ok_or(E_INVALIDARG)?;
        if !node.visible || !node.focusable {
            return Err(E_FAIL);
        }
        ctx.focused_visual = Some(visual_id);
        Ok(())
    }

    pub fn set_system_backdrop(
        &mut self,
        context_id: u64,
        backdrop: SystemBackdropKind,
    ) -> Result<(), i32> {
        let ctx = self.contexts.get_mut(&context_id).ok_or(E_INVALIDARG)?;
        ctx.backdrop = backdrop;
        Ok(())
    }

    pub fn context(&self, context_id: u64) -> Option<&CoreUiContext> {
        self.contexts.get(&context_id)
    }
}
