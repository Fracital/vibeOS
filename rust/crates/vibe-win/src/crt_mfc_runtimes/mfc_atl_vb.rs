//! Zero-dependency safe Rust implementation of classic Windows application
//! framework runtimes:
//! - `mfc42.dll` / `mfc42u.dll` (`Mfc42Runtime`): `CObject` RTTI
//!   (`CRuntimeClass`), copy-on-write refcounted `CString`, `CWnd` and
//!   `AFX_MSGMAP` (`ON_COMMAND`, `ON_WM_PAINT`, `ON_WM_SIZE`), `CDocument` /
//!   `CView` / `CDocTemplate`, and `CWinApp` lifecycle.
//! - `atl.dll` / `atl100.dll` (`AtlRuntime`): `CComModule`, `CComObjectRootEx`
//!   COM aggregation, `IDispatch` dual-interface lookup, and `CWindowImpl`
//!   window procedure thunking.
//! - `msvbvm60.dll` (`Vb6Runtime`): `ThunRTMain`, `rtcMsgBox`, `rtcFileLen`,
//!   `rtcMidCharVar`, `rtcLeftCharVar`, `rtcRightCharVar`, `rtcInStr`,
//!   `rtcStrConv`, `__vbaVarAdd`, `__vbaVarCat`, and `__vbaStrCmp`.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

// ===========================================================================
// Part 1: MFC 4.2 Runtime (mfc42.dll / mfc42u.dll)
// ===========================================================================

// Win32 window message constants used by AFX_MSGMAP.
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const CN_COMMAND: u32 = 0;

/// MFC RTTI descriptor (`CRuntimeClass`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CRuntimeClass {
    pub class_name: String,
    pub object_size: usize,
    pub schema: u32,
    pub base_class: Option<String>,
}

/// Base MFC object with runtime class identity (`CObject`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CObject {
    pub object_id: u64,
    pub class_name: String,
}

impl CObject {
    /// Checks MFC RTTI inheritance (`CObject::IsKindOf`).
    pub fn is_kind_of(&self, runtime: &Mfc42Runtime, target_class: &str) -> bool {
        runtime.is_derived_from(&self.class_name, target_class)
    }
}

#[derive(Debug, Clone)]
struct CStringData {
    data: Vec<u16>,
    alloc_len: usize,
}

/// Refcounted copy-on-write UTF-16 string matching MFC 4.2 `CString`.
#[derive(Debug)]
pub struct CString {
    inner: Rc<RefCell<CStringData>>,
}

impl Clone for CString {
    /// Cloning a `CString` shares the underlying buffer and increments the
    /// reference count without allocating, matching MFC 4.2 COW semantics.
    fn clone(&self) -> Self {
        Self {
            inner: Rc::clone(&self.inner),
        }
    }
}

impl PartialEq for CString {
    fn eq(&self, other: &Self) -> bool {
        self.inner.borrow().data == other.inner.borrow().data
    }
}

impl Eq for CString {}

impl Default for CString {
    fn default() -> Self {
        Self::new("")
    }
}

impl CString {
    pub fn new(text: &str) -> Self {
        let data: Vec<u16> = text.encode_utf16().collect();
        let alloc_len = data.len();
        Self {
            inner: Rc::new(RefCell::new(CStringData { data, alloc_len })),
        }
    }

    pub fn from_utf16(units: &[u16]) -> Self {
        let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
        let data = units[..end].to_vec();
        let alloc_len = data.len();
        Self {
            inner: Rc::new(RefCell::new(CStringData { data, alloc_len })),
        }
    }

    /// Returns the current reference count of the shared `CStringData` block.
    pub fn ref_count(&self) -> usize {
        Rc::strong_count(&self.inner)
    }

    /// Detaches from a shared buffer before mutation (`CopyBeforeWrite`).
    fn copy_before_write(&mut self) {
        if Rc::strong_count(&self.inner) > 1 {
            let cloned = self.inner.borrow().clone();
            self.inner = Rc::new(RefCell::new(cloned));
        }
    }

    pub fn len(&self) -> usize {
        self.inner.borrow().data.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.borrow().data.is_empty()
    }

    pub fn as_str_owned(&self) -> String {
        String::from_utf16_lossy(&self.inner.borrow().data)
    }

    pub fn as_utf16(&self) -> Vec<u16> {
        let mut out = self.inner.borrow().data.clone();
        out.push(0);
        out
    }

    pub fn set_at(&mut self, index: usize, ch: char) -> bool {
        if index >= self.len() {
            return false;
        }
        self.copy_before_write();
        let mut buf = [0u16; 2];
        let encoded = ch.encode_utf16(&mut buf);
        self.inner.borrow_mut().data[index] = encoded[0];
        true
    }

    pub fn append(&mut self, suffix: &str) {
        if suffix.is_empty() {
            return;
        }
        self.copy_before_write();
        let mut inner = self.inner.borrow_mut();
        inner.data.extend(suffix.encode_utf16());
        if inner.data.len() > inner.alloc_len {
            inner.alloc_len = inner.data.len();
        }
    }

    pub fn make_upper(&mut self) {
        let upper = self.as_str_owned().to_uppercase();
        self.copy_before_write();
        let mut inner = self.inner.borrow_mut();
        inner.data = upper.encode_utf16().collect();
        inner.alloc_len = inner.alloc_len.max(inner.data.len());
    }

    pub fn make_lower(&mut self) {
        let lower = self.as_str_owned().to_lowercase();
        self.copy_before_write();
        let mut inner = self.inner.borrow_mut();
        inner.data = lower.encode_utf16().collect();
        inner.alloc_len = inner.alloc_len.max(inner.data.len());
    }

    pub fn trim(&mut self) {
        let trimmed = self.as_str_owned().trim().to_string();
        self.copy_before_write();
        let mut inner = self.inner.borrow_mut();
        inner.data = trimmed.encode_utf16().collect();
    }

    pub fn left(&self, count: usize) -> Self {
        let inner = self.inner.borrow();
        let take = count.min(inner.data.len());
        Self::from_utf16(&inner.data[..take])
    }

    pub fn right(&self, count: usize) -> Self {
        let inner = self.inner.borrow();
        let len = inner.data.len();
        let start = len.saturating_sub(count);
        Self::from_utf16(&inner.data[start..])
    }

    pub fn mid(&self, first: usize, count: Option<usize>) -> Self {
        let inner = self.inner.borrow();
        if first >= inner.data.len() {
            return Self::new("");
        }
        let end = match count {
            Some(c) => first.saturating_add(c).min(inner.data.len()),
            None => inner.data.len(),
        };
        Self::from_utf16(&inner.data[first..end])
    }

    pub fn find(&self, needle: &str) -> i32 {
        match self.as_str_owned().find(needle) {
            Some(byte_idx) => self.as_str_owned()[..byte_idx].encode_utf16().count() as i32,
            None => -1,
        }
    }
}

/// Entry in an MFC `AFX_MSGMAP_ENTRY` table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AfxMsgMapEntry {
    pub message: u32,
    pub code: u32,
    pub id: u32,
    pub last_id: u32,
    pub handler_name: String,
}

impl AfxMsgMapEntry {
    /// `ON_COMMAND(id, memberFxn)`
    pub fn on_command(id: u32, handler_name: impl Into<String>) -> Self {
        Self {
            message: WM_COMMAND,
            code: CN_COMMAND,
            id,
            last_id: id,
            handler_name: handler_name.into(),
        }
    }

    /// `ON_COMMAND_RANGE(id, idLast, memberFxn)`
    pub fn on_command_range(first_id: u32, last_id: u32, handler_name: impl Into<String>) -> Self {
        Self {
            message: WM_COMMAND,
            code: CN_COMMAND,
            id: first_id,
            last_id,
            handler_name: handler_name.into(),
        }
    }

    /// `ON_WM_PAINT()`
    pub fn on_wm_paint(handler_name: impl Into<String>) -> Self {
        Self {
            message: WM_PAINT,
            code: 0,
            id: 0,
            last_id: 0,
            handler_name: handler_name.into(),
        }
    }

    /// `ON_WM_SIZE()`
    pub fn on_wm_size(handler_name: impl Into<String>) -> Self {
        Self {
            message: WM_SIZE,
            code: 0,
            id: 0,
            last_id: 0,
            handler_name: handler_name.into(),
        }
    }

    /// `ON_MESSAGE(msg, memberFxn)`
    pub fn on_message(message: u32, handler_name: impl Into<String>) -> Self {
        Self {
            message,
            code: 0,
            id: 0,
            last_id: 0,
            handler_name: handler_name.into(),
        }
    }
}

/// Class message map (`AFX_MSGMAP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AfxMsgMap {
    pub class_name: String,
    pub base_class_name: Option<String>,
    pub entries: Vec<AfxMsgMapEntry>,
}

/// Record of a message successfully routed through an `AFX_MSGMAP`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchedMessage {
    pub target_class: String,
    pub handler_name: String,
    pub message: u32,
    pub wparam: usize,
    pub lparam: isize,
}

/// MFC window object (`CWnd`).
#[derive(Debug, Clone)]
pub struct CWnd {
    pub hwnd: u64,
    pub class_name: String,
    pub title: CString,
    pub width: i32,
    pub height: i32,
    pub visible: bool,
    pub parent_hwnd: Option<u64>,
    pub active_view_id: Option<u64>,
    pub dispatched_log: Vec<DispatchedMessage>,
}

/// MFC document object (`CDocument`).
#[derive(Debug, Clone)]
pub struct CDocument {
    pub doc_id: u64,
    pub class_name: String,
    pub title: CString,
    pub path_name: String,
    pub modified: bool,
    pub views: Vec<u64>,
    pub content: Vec<u8>,
    pub update_count: u32,
}

/// MFC view object (`CView`).
#[derive(Debug, Clone)]
pub struct CView {
    pub view_id: u64,
    pub hwnd: u64,
    pub class_name: String,
    pub doc_id: u64,
    pub last_hint: u32,
    pub update_notifications: u32,
    pub invalidated: bool,
}

/// MFC document template (`CSingleDocTemplate` / `CMultiDocTemplate`).
#[derive(Debug, Clone)]
pub struct CDocTemplate {
    pub template_id: u64,
    pub is_mdi: bool,
    pub resource_id: u32,
    pub doc_class: String,
    pub frame_class: String,
    pub view_class: String,
    pub file_ext: String,
    pub open_docs: Vec<u64>,
}

/// Lifecycle state of `CWinApp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CWinAppState {
    Uninitialized,
    Initialized,
    Running,
    Exited(i32),
}

/// MFC application singleton (`CWinApp`).
#[derive(Debug, Clone)]
pub struct CWinApp {
    pub app_name: CString,
    pub class_name: String,
    pub cmd_line: String,
    pub cmd_show: i32,
    pub main_wnd: Option<u64>,
    pub state: CWinAppState,
    pub doc_templates: Vec<u64>,
    pub lifecycle_log: Vec<String>,
}

/// Complete `mfc42.dll` / `mfc42u.dll` runtime environment.
#[derive(Debug)]
pub struct Mfc42Runtime {
    rtti: BTreeMap<String, CRuntimeClass>,
    msg_maps: BTreeMap<String, AfxMsgMap>,
    windows: BTreeMap<u64, CWnd>,
    documents: BTreeMap<u64, CDocument>,
    views: BTreeMap<u64, CView>,
    templates: BTreeMap<u64, CDocTemplate>,
    app: Option<CWinApp>,
    next_id: u64,
}

impl Default for Mfc42Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl Mfc42Runtime {
    pub fn new() -> Self {
        let mut rt = Self {
            rtti: BTreeMap::new(),
            msg_maps: BTreeMap::new(),
            windows: BTreeMap::new(),
            documents: BTreeMap::new(),
            views: BTreeMap::new(),
            templates: BTreeMap::new(),
            app: None,
            next_id: 1,
        };
        // Register the built-in MFC 4.2 class hierarchy.
        rt.register_class("CObject", 4, 0, None);
        rt.register_class("CCmdTarget", 32, 0, Some("CObject"));
        rt.register_class("CWnd", 64, 0, Some("CCmdTarget"));
        rt.register_class("CFrameWnd", 128, 0, Some("CWnd"));
        rt.register_class("CMDIFrameWnd", 144, 0, Some("CFrameWnd"));
        rt.register_class("CMDIChildWnd", 136, 0, Some("CFrameWnd"));
        rt.register_class("CView", 80, 0, Some("CWnd"));
        rt.register_class("CEditView", 96, 0, Some("CView"));
        rt.register_class("CDialog", 96, 0, Some("CWnd"));
        rt.register_class("CDocument", 72, 0, Some("CCmdTarget"));
        rt.register_class("CDocTemplate", 64, 0, Some("CCmdTarget"));
        rt.register_class("CSingleDocTemplate", 72, 0, Some("CDocTemplate"));
        rt.register_class("CMultiDocTemplate", 72, 0, Some("CDocTemplate"));
        rt.register_class("CWinThread", 112, 0, Some("CCmdTarget"));
        rt.register_class("CWinApp", 192, 0, Some("CWinThread"));
        rt
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// Registers a `CRuntimeClass` (`IMPLEMENT_DYNAMIC` / `IMPLEMENT_DYNCREATE`).
    pub fn register_class(
        &mut self,
        class_name: &str,
        object_size: usize,
        schema: u32,
        base_class: Option<&str>,
    ) {
        self.rtti.insert(
            class_name.to_string(),
            CRuntimeClass {
                class_name: class_name.to_string(),
                object_size,
                schema,
                base_class: base_class.map(str::to_string),
            },
        );
    }

    /// Instantiates a `CObject` handle for RTTI checks.
    pub fn create_object(&mut self, class_name: &str) -> Option<CObject> {
        if !self.rtti.contains_key(class_name) {
            return None;
        }
        Some(CObject {
            object_id: self.alloc_id(),
            class_name: class_name.to_string(),
        })
    }

    /// Returns true if `derived` equals or inherits from `base` in `CRuntimeClass`.
    pub fn is_derived_from(&self, derived: &str, base: &str) -> bool {
        let mut cursor = Some(derived);
        let mut depth = 0;
        while let Some(name) = cursor {
            if name == base {
                return true;
            }
            depth += 1;
            if depth > 64 {
                break;
            }
            cursor = self
                .rtti
                .get(name)
                .and_then(|c| c.base_class.as_deref());
        }
        false
    }

    /// Registers an `AFX_MSGMAP` for a class (`BEGIN_MESSAGE_MAP` / `END_MESSAGE_MAP`).
    pub fn register_msg_map(&mut self, map: AfxMsgMap) {
        self.msg_maps.insert(map.class_name.clone(), map);
    }

    /// Creates a `CWnd` instance and returns its synthetic `HWND`.
    pub fn create_window(
        &mut self,
        class_name: &str,
        title: &str,
        width: i32,
        height: i32,
        parent_hwnd: Option<u64>,
    ) -> u64 {
        let hwnd = 0x10000 + self.alloc_id();
        self.windows.insert(
            hwnd,
            CWnd {
                hwnd,
                class_name: class_name.to_string(),
                title: CString::new(title),
                width,
                height,
                visible: true,
                parent_hwnd,
                active_view_id: None,
                dispatched_log: Vec::new(),
            },
        );
        hwnd
    }

    pub fn get_window(&self, hwnd: u64) -> Option<&CWnd> {
        self.windows.get(&hwnd)
    }

    /// Finds a matching `AFX_MSGMAP` entry by walking `class_name` up its
    /// message map / RTTI chain.
    fn lookup_msg_handler(
        &self,
        start_class: &str,
        message: u32,
        wparam: usize,
    ) -> Option<(String, String)> {
        let cmd_id = (wparam & 0xFFFF) as u32;
        let cmd_code = ((wparam >> 16) & 0xFFFF) as u32;
        let mut cursor = Some(start_class.to_string());
        let mut depth = 0;
        while let Some(cls) = cursor {
            if let Some(map) = self.msg_maps.get(&cls) {
                for entry in &map.entries {
                    if entry.message != message {
                        continue;
                    }
                    if message == WM_COMMAND {
                        if entry.code == cmd_code && cmd_id >= entry.id && cmd_id <= entry.last_id {
                            return Some((cls, entry.handler_name.clone()));
                        }
                    } else {
                        return Some((cls, entry.handler_name.clone()));
                    }
                }
                cursor = map.base_class_name.clone().or_else(|| {
                    self.rtti.get(&cls).and_then(|r| r.base_class.clone())
                });
            } else {
                cursor = self.rtti.get(&cls).and_then(|r| r.base_class.clone());
            }
            depth += 1;
            if depth > 64 {
                break;
            }
        }
        None
    }

    /// Dispatches a Windows message through MFC `CWnd::WindowProc` and
    /// `AFX_MSGMAP`.
    ///
    /// For `WM_SIZE`, updates the window's stored dimensions from `lparam`.
    /// For `WM_COMMAND`, performs standard MFC command routing:
    /// active `CView` -> `CDocument` -> `CWnd` (frame) -> `CWinApp`.
    pub fn dispatch_window_message(
        &mut self,
        hwnd: u64,
        message: u32,
        wparam: usize,
        lparam: isize,
    ) -> Option<DispatchedMessage> {
        let (wnd_class, active_view_id) = {
            let wnd = self.windows.get_mut(&hwnd)?;
            if message == WM_SIZE {
                wnd.width = (lparam & 0xFFFF) as i16 as i32;
                wnd.height = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            }
            (wnd.class_name.clone(), wnd.active_view_id)
        };

        let matched = if message == WM_COMMAND {
            let mut found = None;
            if let Some(view_id) = active_view_id
                && let Some(view) = self.views.get(&view_id)
            {
                found = self.lookup_msg_handler(&view.class_name, message, wparam);
                if found.is_none()
                    && let Some(doc) = self.documents.get(&view.doc_id)
                {
                    found = self.lookup_msg_handler(&doc.class_name, message, wparam);
                }
            }
            if found.is_none() {
                found = self.lookup_msg_handler(&wnd_class, message, wparam);
            }
            if found.is_none()
                && let Some(app) = &self.app
            {
                found = self.lookup_msg_handler(&app.class_name, message, wparam);
            }
            found
        } else {
            self.lookup_msg_handler(&wnd_class, message, wparam)
        };

        let (target_class, handler_name) = matched?;
        let dispatched = DispatchedMessage {
            target_class,
            handler_name,
            message,
            wparam,
            lparam,
        };
        if let Some(wnd) = self.windows.get_mut(&hwnd) {
            wnd.dispatched_log.push(dispatched.clone());
        }
        Some(dispatched)
    }

    // -----------------------------------------------------------------------
    // Document / View / DocTemplate / CWinApp lifecycle
    // -----------------------------------------------------------------------

    /// Initializes the `CWinApp` singleton (`CWinApp::InitInstance`).
    pub fn init_app(&mut self, app_name: &str, class_name: &str, cmd_line: &str, cmd_show: i32) {
        let app = CWinApp {
            app_name: CString::new(app_name),
            class_name: class_name.to_string(),
            cmd_line: cmd_line.to_string(),
            cmd_show,
            main_wnd: None,
            state: CWinAppState::Initialized,
            doc_templates: Vec::new(),
            lifecycle_log: vec!["InitInstance".to_string()],
        };
        self.app = Some(app);
    }

    /// Adds a `CSingleDocTemplate` or `CMultiDocTemplate` (`CWinApp::AddDocTemplate`).
    pub fn add_doc_template(
        &mut self,
        is_mdi: bool,
        resource_id: u32,
        doc_class: &str,
        frame_class: &str,
        view_class: &str,
        file_ext: &str,
    ) -> u64 {
        let template_id = self.alloc_id();
        self.templates.insert(
            template_id,
            CDocTemplate {
                template_id,
                is_mdi,
                resource_id,
                doc_class: doc_class.to_string(),
                frame_class: frame_class.to_string(),
                view_class: view_class.to_string(),
                file_ext: file_ext.to_string(),
                open_docs: Vec::new(),
            },
        );
        if let Some(app) = &mut self.app {
            app.doc_templates.push(template_id);
        }
        template_id
    }

    /// Creates a new or opened `CDocument`, its frame `CWnd`, and its attached
    /// `CView` (`CDocTemplate::OpenDocumentFile`). Returns `(doc_id, frame_hwnd, view_id)`.
    pub fn open_document_file(
        &mut self,
        template_id: u64,
        path_name: Option<&str>,
    ) -> Option<(u64, u64, u64)> {
        let (doc_class, frame_class, view_class, is_mdi, existing_doc) = {
            let tmpl = self.templates.get(&template_id)?;
            (
                tmpl.doc_class.clone(),
                tmpl.frame_class.clone(),
                tmpl.view_class.clone(),
                tmpl.is_mdi,
                tmpl.open_docs.first().copied(),
            )
        };

        // SDI reuses the single existing document if one is already open.
        if !is_mdi
            && let Some(doc_id) = existing_doc
            && let Some(doc) = self.documents.get_mut(&doc_id)
        {
            doc.path_name = path_name.unwrap_or("").to_string();
            doc.title = CString::new(path_name.unwrap_or("Untitled"));
            doc.modified = false;
            let view_id = *doc.views.first()?;
            let view_hwnd = self.views.get(&view_id)?.hwnd;
            let frame_hwnd = self.windows.get(&view_hwnd)?.parent_hwnd.unwrap_or(view_hwnd);
            return Some((doc_id, frame_hwnd, view_id));
        }

        let doc_id = self.alloc_id();
        let title_str = path_name.unwrap_or("Untitled");
        let frame_hwnd = self.create_window(&frame_class, title_str, 800, 600, None);
        let view_hwnd = self.create_window(&view_class, "", 800, 600, Some(frame_hwnd));
        let view_id = self.alloc_id();

        self.views.insert(
            view_id,
            CView {
                view_id,
                hwnd: view_hwnd,
                class_name: view_class,
                doc_id,
                last_hint: 0,
                update_notifications: 0,
                invalidated: false,
            },
        );
        self.documents.insert(
            doc_id,
            CDocument {
                doc_id,
                class_name: doc_class,
                title: CString::new(title_str),
                path_name: path_name.unwrap_or("").to_string(),
                modified: false,
                views: vec![view_id],
                content: Vec::new(),
                update_count: 0,
            },
        );
        if let Some(frame) = self.windows.get_mut(&frame_hwnd) {
            frame.active_view_id = Some(view_id);
        }
        if let Some(tmpl) = self.templates.get_mut(&template_id) {
            tmpl.open_docs.push(doc_id);
        }
        if let Some(app) = &mut self.app
            && app.main_wnd.is_none()
        {
            app.main_wnd = Some(frame_hwnd);
        }

        Some((doc_id, frame_hwnd, view_id))
    }

    /// Attaches an additional splitter/secondary `CView` to an existing `CDocument`.
    pub fn attach_view(&mut self, doc_id: u64, view_class: &str, parent_hwnd: u64) -> Option<u64> {
        if !self.documents.contains_key(&doc_id) {
            return None;
        }
        let view_hwnd = self.create_window(view_class, "", 400, 300, Some(parent_hwnd));
        let view_id = self.alloc_id();
        self.views.insert(
            view_id,
            CView {
                view_id,
                hwnd: view_hwnd,
                class_name: view_class.to_string(),
                doc_id,
                last_hint: 0,
                update_notifications: 0,
                invalidated: false,
            },
        );
        if let Some(doc) = self.documents.get_mut(&doc_id) {
            doc.views.push(view_id);
        }
        Some(view_id)
    }

    /// Notifies all views attached to `doc_id` except `sender_view_id`
    /// (`CDocument::UpdateAllViews`). Returns the number of views updated.
    pub fn update_all_views(
        &mut self,
        doc_id: u64,
        sender_view_id: Option<u64>,
        hint: u32,
    ) -> usize {
        let view_ids = match self.documents.get_mut(&doc_id) {
            Some(doc) => {
                doc.modified = true;
                doc.update_count += 1;
                doc.views.clone()
            }
            None => return 0,
        };
        let mut updated = 0;
        for vid in view_ids {
            if Some(vid) == sender_view_id {
                continue;
            }
            if let Some(view) = self.views.get_mut(&vid) {
                view.last_hint = hint;
                view.update_notifications += 1;
                view.invalidated = true;
                updated += 1;
            }
        }
        updated
    }

    pub fn get_document(&self, doc_id: u64) -> Option<&CDocument> {
        self.documents.get(&doc_id)
    }

    pub fn get_view(&self, view_id: u64) -> Option<&CView> {
        self.views.get(&view_id)
    }

    /// Transitions `CWinApp` into `Run()`.
    pub fn run_app(&mut self) -> bool {
        let Some(app) = &mut self.app else {
            return false;
        };
        if app.state != CWinAppState::Initialized {
            return false;
        }
        app.state = CWinAppState::Running;
        app.lifecycle_log.push("Run".to_string());
        true
    }

    /// Executes `CWinApp::ExitInstance` and records the exit code.
    pub fn exit_app(&mut self, exit_code: i32) -> Option<i32> {
        let app = self.app.as_mut()?;
        app.state = CWinAppState::Exited(exit_code);
        app.lifecycle_log.push(format!("ExitInstance({exit_code})"));
        Some(exit_code)
    }

    pub fn app(&self) -> Option<&CWinApp> {
        self.app.as_ref()
    }
}

// ===========================================================================
// Part 2: ATL Runtime (atl.dll / atl100.dll)
// ===========================================================================

pub const S_OK: i32 = 0;
pub const E_NOINTERFACE: i32 = -2147467262; // 0x80004002
pub const CLASS_E_CLASSNOTAVAILABLE: i32 = -2147221231; // 0x80040111
pub const DISP_E_UNKNOWNNAME: i32 = -2147352570; // 0x80020006
pub const DISP_E_MEMBERNOTFOUND: i32 = -2147352573; // 0x80020003
pub const DISP_E_BADPARAMCOUNT: i32 = -2147352562; // 0x8002000E

pub const DISPATCH_METHOD: u16 = 0x1;
pub const DISPATCH_PROPERTYGET: u16 = 0x2;
pub const DISPATCH_PROPERTYPUT: u16 = 0x4;

/// 128-bit COM GUID used by `AtlRuntime`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AtlGuid(pub u32, pub u16, pub u16, pub [u8; 8]);

pub const IID_IUNKNOWN: AtlGuid = AtlGuid(0x0000_0000, 0x0000, 0x0000, [0xC0, 0, 0, 0, 0, 0, 0, 0x46]);
pub const IID_IDISPATCH: AtlGuid = AtlGuid(0x0002_0400, 0x0000, 0x0000, [0xC0, 0, 0, 0, 0, 0, 0, 0x46]);

/// Value passed through ATL `IDispatch::Invoke`.
#[derive(Debug, Clone, PartialEq)]
pub enum AtlVariant {
    Empty,
    I4(i32),
    R8(f64),
    Bool(bool),
    Bstr(String),
}

/// Interface map entry (`BEGIN_COM_MAP` / `COM_INTERFACE_ENTRY` /
/// `COM_INTERFACE_ENTRY_AGGREGATE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComInterfaceEntry {
    pub iid: AtlGuid,
    pub name: String,
    pub aggregated_inner_id: Option<u64>,
}

/// Dual-interface `IDispatch` method or property descriptor.
#[derive(Debug, Clone, PartialEq)]
pub struct DispatchMember {
    pub dispid: i32,
    pub name: String,
    pub is_property: bool,
    pub value: AtlVariant,
}

/// Class registration in `CComModule`.
#[derive(Debug, Clone)]
pub struct AtlClassSpec {
    pub clsid: AtlGuid,
    pub prog_id: String,
    pub interfaces: Vec<ComInterfaceEntry>,
    pub dispatch_members: Vec<DispatchMember>,
}

/// Instantiated `CComObject` / `CComAggObject` backed by `CComObjectRootEx`.
#[derive(Debug, Clone)]
pub struct AtlComObject {
    pub object_id: u64,
    pub clsid: AtlGuid,
    pub ref_count: u32,
    pub outer_unknown: Option<u64>,
    pub interfaces: Vec<ComInterfaceEntry>,
    pub dispatch_members: Vec<DispatchMember>,
}

/// ATL `CWindowImpl` / `CWndProcThunk` mapping a Win32 `HWND` to a C++ `this`
/// pointer and real window procedure name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AtlWndProcThunk {
    pub thunk_id: u64,
    pub hwnd: u64,
    pub this_ptr: u64,
    pub real_wndproc: String,
    pub dispatch_count: u32,
}

/// Complete `atl.dll` / `atl100.dll` runtime (`CComModule`, `CComObjectRootEx`,
/// `IDispatch`, and `CWindowImpl` thunking).
#[derive(Debug, Default)]
pub struct AtlRuntime {
    module_lock_count: u32,
    classes: BTreeMap<AtlGuid, AtlClassSpec>,
    objects: BTreeMap<u64, AtlComObject>,
    thunks: BTreeMap<u64, AtlWndProcThunk>,
    hwnd_to_thunk: BTreeMap<u64, u64>,
    next_id: u64,
}

impl AtlRuntime {
    pub fn new() -> Self {
        Self {
            module_lock_count: 0,
            classes: BTreeMap::new(),
            objects: BTreeMap::new(),
            thunks: BTreeMap::new(),
            hwnd_to_thunk: BTreeMap::new(),
            next_id: 1,
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// `CComModule::Lock`
    pub fn module_lock(&mut self) -> u32 {
        self.module_lock_count += 1;
        self.module_lock_count
    }

    /// `CComModule::Unlock`
    pub fn module_unlock(&mut self) -> u32 {
        self.module_lock_count = self.module_lock_count.saturating_sub(1);
        self.module_lock_count
    }

    /// `CComModule::GetLockCount`
    pub fn module_lock_count(&self) -> u32 {
        self.module_lock_count
    }

    /// Registers a COM coclass in `CComModule`.
    pub fn register_class(&mut self, spec: AtlClassSpec) {
        self.classes.insert(spec.clsid, spec);
    }

    /// Instantiates a registered COM class (`CComCoClass::CreateInstance`),
    /// optionally aggregated inside `outer_unknown` (`CComAggObject`).
    pub fn create_object(
        &mut self,
        clsid: AtlGuid,
        outer_unknown: Option<u64>,
    ) -> Result<u64, i32> {
        let spec = self
            .classes
            .get(&clsid)
            .cloned()
            .ok_or(CLASS_E_CLASSNOTAVAILABLE)?;
        let object_id = self.alloc_id();
        self.module_lock();
        self.objects.insert(
            object_id,
            AtlComObject {
                object_id,
                clsid,
                ref_count: 1,
                outer_unknown,
                interfaces: spec.interfaces,
                dispatch_members: spec.dispatch_members,
            },
        );
        Ok(object_id)
    }

    /// Attaches an aggregated inner object (`COM_INTERFACE_ENTRY_AGGREGATE`) to
    /// an outer COM object so `QueryInterface` on the outer resolves `iid` to
    /// the inner object.
    pub fn attach_aggregate(
        &mut self,
        outer_id: u64,
        iid: AtlGuid,
        name: impl Into<String>,
        inner_id: u64,
    ) -> bool {
        if !self.objects.contains_key(&inner_id) {
            return false;
        }
        let Some(outer) = self.objects.get_mut(&outer_id) else {
            return false;
        };
        outer.interfaces.push(ComInterfaceEntry {
            iid,
            name: name.into(),
            aggregated_inner_id: Some(inner_id),
        });
        if let Some(inner) = self.objects.get_mut(&inner_id) {
            inner.outer_unknown = Some(outer_id);
        }
        true
    }

    /// Non-delegating `CComObjectRootEx::InternalQueryInterface`.
    pub fn internal_query_interface(&mut self, obj_id: u64, iid: AtlGuid) -> Result<u64, i32> {
        if iid == IID_IUNKNOWN {
            let obj = self.objects.get_mut(&obj_id).ok_or(E_NOINTERFACE)?;
            obj.ref_count += 1;
            return Ok(obj_id);
        }
        let target = {
            let obj = self.objects.get(&obj_id).ok_or(E_NOINTERFACE)?;
            let mut resolved = None;
            for entry in &obj.interfaces {
                if entry.iid == iid {
                    resolved = Some(entry.aggregated_inner_id.unwrap_or(obj_id));
                    break;
                }
            }
            resolved
        };
        match target {
            Some(target_id) => {
                if let Some(t) = self.objects.get_mut(&target_id) {
                    t.ref_count += 1;
                }
                Ok(target_id)
            }
            None => Err(E_NOINTERFACE),
        }
    }

    /// Delegating `IUnknown::QueryInterface`: if `obj_id` is an aggregated
    /// inner object, delegates to its `outer_unknown`.
    pub fn query_interface(&mut self, obj_id: u64, iid: AtlGuid) -> Result<u64, i32> {
        let outer = self.objects.get(&obj_id).and_then(|o| o.outer_unknown);
        if let Some(outer_id) = outer {
            self.internal_query_interface(outer_id, iid)
        } else {
            self.internal_query_interface(obj_id, iid)
        }
    }

    /// `IUnknown::AddRef`
    pub fn add_ref(&mut self, obj_id: u64) -> u32 {
        let Some(obj) = self.objects.get_mut(&obj_id) else {
            return 0;
        };
        obj.ref_count += 1;
        obj.ref_count
    }

    /// `IUnknown::Release`
    pub fn release(&mut self, obj_id: u64) -> u32 {
        let remaining = {
            let Some(obj) = self.objects.get_mut(&obj_id) else {
                return 0;
            };
            obj.ref_count = obj.ref_count.saturating_sub(1);
            obj.ref_count
        };
        if remaining == 0 {
            self.objects.remove(&obj_id);
            self.module_unlock();
        }
        remaining
    }

    /// `IDispatchImpl::GetIDsOfNames` (case-insensitive dual-interface lookup).
    pub fn get_ids_of_names(&self, obj_id: u64, names: &[&str]) -> Result<Vec<i32>, i32> {
        let obj = self.objects.get(&obj_id).ok_or(E_NOINTERFACE)?;
        let mut dispids = Vec::with_capacity(names.len());
        let mut all_found = true;
        for name in names {
            if let Some(member) = obj
                .dispatch_members
                .iter()
                .find(|m| m.name.eq_ignore_ascii_case(name))
            {
                dispids.push(member.dispid);
            } else {
                dispids.push(-1);
                all_found = false;
            }
        }
        if all_found {
            Ok(dispids)
        } else {
            Err(DISP_E_UNKNOWNNAME)
        }
    }

    /// `IDispatchImpl::Invoke` for property get, property put, and method calls.
    pub fn invoke(
        &mut self,
        obj_id: u64,
        dispid: i32,
        flags: u16,
        args: &[AtlVariant],
    ) -> Result<AtlVariant, i32> {
        let obj = self.objects.get_mut(&obj_id).ok_or(E_NOINTERFACE)?;
        let member = obj
            .dispatch_members
            .iter_mut()
            .find(|m| m.dispid == dispid)
            .ok_or(DISP_E_MEMBERNOTFOUND)?;

        if (flags & DISPATCH_PROPERTYPUT) != 0 {
            let new_val = args.first().cloned().ok_or(DISP_E_BADPARAMCOUNT)?;
            member.value = new_val.clone();
            return Ok(new_val);
        }
        if (flags & DISPATCH_PROPERTYGET) != 0 {
            return Ok(member.value.clone());
        }
        if (flags & DISPATCH_METHOD) != 0 {
            if let Some(first) = args.first() {
                return Ok(first.clone());
            }
            return Ok(member.value.clone());
        }
        Err(DISP_E_MEMBERNOTFOUND)
    }

    // -----------------------------------------------------------------------
    // CWindowImpl thunking (CWndProcThunk / AtlThunk_InitData)
    // -----------------------------------------------------------------------

    /// Allocates a `CWndProcThunk` binding `this_ptr` to `real_wndproc`.
    pub fn create_window_thunk(&mut self, this_ptr: u64, real_wndproc: impl Into<String>) -> u64 {
        let thunk_id = self.alloc_id();
        self.thunks.insert(
            thunk_id,
            AtlWndProcThunk {
                thunk_id,
                hwnd: 0,
                this_ptr,
                real_wndproc: real_wndproc.into(),
                dispatch_count: 0,
            },
        );
        thunk_id
    }

    /// Subclasses/binds `hwnd` to `thunk_id` (`CWindowImplBaseT::StartWindowProc`).
    pub fn attach_thunk_to_hwnd(&mut self, thunk_id: u64, hwnd: u64) -> bool {
        let Some(thunk) = self.thunks.get_mut(&thunk_id) else {
            return false;
        };
        thunk.hwnd = hwnd;
        self.hwnd_to_thunk.insert(hwnd, thunk_id);
        true
    }

    /// Executes the thunk for `hwnd`, rewriting the first argument from `hwnd`
    /// to `this_ptr` and returning `(this_ptr, real_wndproc, dispatch_count)`.
    pub fn dispatch_via_thunk(&mut self, hwnd: u64) -> Option<(u64, String, u32)> {
        let thunk_id = *self.hwnd_to_thunk.get(&hwnd)?;
        let thunk = self.thunks.get_mut(&thunk_id)?;
        thunk.dispatch_count += 1;
        Some((
            thunk.this_ptr,
            thunk.real_wndproc.clone(),
            thunk.dispatch_count,
        ))
    }
}

// ===========================================================================
// Part 3: Visual Basic 6 Runtime (msvbvm60.dll)
// ===========================================================================

// VB6 MsgBox button / return constants.
pub const VB_OK: i32 = 1;
pub const VB_CANCEL: i32 = 2;
pub const VB_ABORT: i32 = 3;
pub const VB_RETRY: i32 = 4;
pub const VB_IGNORE: i32 = 5;
pub const VB_YES: i32 = 6;
pub const VB_NO: i32 = 7;

pub const VB_OK_ONLY: u32 = 0;
pub const VB_OK_CANCEL: u32 = 1;
pub const VB_YES_NO_CANCEL: u32 = 3;
pub const VB_YES_NO: u32 = 4;

// VB6 CompareMethod constants.
pub const VB_BINARY_COMPARE: i32 = 0;
pub const VB_TEXT_COMPARE: i32 = 1;

// VB6 VbStrConv constants.
pub const VB_UPPER_CASE: u32 = 1;
pub const VB_LOWER_CASE: u32 = 2;
pub const VB_PROPER_CASE: u32 = 3;

// VB6 runtime error numbers.
pub const VB_ERR_INVALID_PROCEDURE_CALL: i32 = 5;
pub const VB_ERR_TYPE_MISMATCH: i32 = 13;
pub const VB_ERR_FILE_NOT_FOUND: i32 = 53;

/// VB6 `VARIANT` value (`msvbvm60.dll`).
#[derive(Debug, Clone, PartialEq)]
pub enum VbVariant {
    Empty,
    Null,
    Integer(i16),
    Long(i32),
    Single(f32),
    Double(f64),
    String(String),
    Boolean(bool),
}

impl VbVariant {
    pub fn to_vb_string(&self) -> String {
        match self {
            VbVariant::Empty | VbVariant::Null => String::new(),
            VbVariant::Integer(v) => v.to_string(),
            VbVariant::Long(v) => v.to_string(),
            VbVariant::Single(v) => v.to_string(),
            VbVariant::Double(v) => v.to_string(),
            VbVariant::String(s) => s.clone(),
            VbVariant::Boolean(b) => if *b { "True" } else { "False" }.to_string(),
        }
    }

    fn to_f64(&self) -> Result<f64, i32> {
        match self {
            VbVariant::Empty => Ok(0.0),
            VbVariant::Integer(v) => Ok(*v as f64),
            VbVariant::Long(v) => Ok(*v as f64),
            VbVariant::Single(v) => Ok(*v as f64),
            VbVariant::Double(v) => Ok(*v),
            VbVariant::Boolean(b) => Ok(if *b { -1.0 } else { 0.0 }),
            VbVariant::String(s) => s.trim().parse::<f64>().map_err(|_| VB_ERR_TYPE_MISMATCH),
            VbVariant::Null => Err(VB_ERR_TYPE_MISMATCH),
        }
    }
}

/// Logged `rtcMsgBox` invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VbMsgBoxRecord {
    pub prompt: String,
    pub buttons: u32,
    pub title: String,
    pub response: i32,
}

/// Active VB6 project metadata initialized by `ThunRTMain`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vb6AppInfo {
    pub project_name: String,
    pub startup_form: String,
    pub running: bool,
    pub exit_code: i32,
}

/// Complete `msvbvm60.dll` runtime.
#[derive(Debug, Default)]
pub struct Vb6Runtime {
    pub app: Option<Vb6AppInfo>,
    pub msgbox_log: Vec<VbMsgBoxRecord>,
    next_msgbox_response: Option<i32>,
    virtual_files: BTreeMap<String, u64>,
}

impl Vb6Runtime {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a virtual file size for deterministic `rtcFileLen` lookups.
    pub fn register_virtual_file(&mut self, path: &str, size_bytes: u64) {
        self.virtual_files
            .insert(path.to_ascii_lowercase(), size_bytes);
    }

    /// Sets the button response returned by the next `rtcMsgBox` call.
    pub fn set_next_msgbox_response(&mut self, response: i32) {
        self.next_msgbox_response = Some(response);
    }

    /// Classic VB6 executable entry point (`ThunRTMain`).
    pub fn thun_rt_main(&mut self, project_name: &str, startup_form: &str) -> i32 {
        self.app = Some(Vb6AppInfo {
            project_name: project_name.to_string(),
            startup_form: startup_form.to_string(),
            running: true,
            exit_code: 0,
        });
        0
    }

    /// `rtcMsgBox`
    pub fn rtc_msg_box(&mut self, prompt: &str, buttons: u32, title: Option<&str>) -> i32 {
        let default_resp = match buttons & 0x0F {
            VB_YES_NO | VB_YES_NO_CANCEL => VB_YES,
            _ => VB_OK,
        };
        let response = self.next_msgbox_response.take().unwrap_or(default_resp);
        let resolved_title = title
            .map(str::to_string)
            .or_else(|| self.app.as_ref().map(|a| a.project_name.clone()))
            .unwrap_or_else(|| "VB6".to_string());
        self.msgbox_log.push(VbMsgBoxRecord {
            prompt: prompt.to_string(),
            buttons,
            title: resolved_title,
            response,
        });
        response
    }

    /// `rtcFileLen` (returns VB error 53 if not found).
    pub fn rtc_file_len(&self, path: &str) -> Result<i64, i32> {
        self.virtual_files
            .get(&path.to_ascii_lowercase())
            .map(|&sz| sz as i64)
            .ok_or(VB_ERR_FILE_NOT_FOUND)
    }

    /// `rtcMidCharVar` (`Mid$(s, start_1based, [length])`).
    pub fn rtc_mid_char_var(
        &self,
        input: &VbVariant,
        start_1based: i32,
        length: Option<i32>,
    ) -> Result<VbVariant, i32> {
        if start_1based < 1 {
            return Err(VB_ERR_INVALID_PROCEDURE_CALL);
        }
        if let Some(len) = length
            && len < 0
        {
            return Err(VB_ERR_INVALID_PROCEDURE_CALL);
        }
        if matches!(input, VbVariant::Null) {
            return Ok(VbVariant::Null);
        }
        let s = input.to_vb_string();
        let chars: Vec<char> = s.chars().collect();
        let start_idx = (start_1based - 1) as usize;
        if start_idx >= chars.len() {
            return Ok(VbVariant::String(String::new()));
        }
        let slice = match length {
            Some(len) => {
                let end = start_idx.saturating_add(len as usize).min(chars.len());
                &chars[start_idx..end]
            }
            None => &chars[start_idx..],
        };
        Ok(VbVariant::String(slice.iter().collect()))
    }

    /// `rtcLeftCharVar` (`Left$(s, length)`).
    pub fn rtc_left_char_var(&self, input: &VbVariant, length: i32) -> Result<VbVariant, i32> {
        if length < 0 {
            return Err(VB_ERR_INVALID_PROCEDURE_CALL);
        }
        if matches!(input, VbVariant::Null) {
            return Ok(VbVariant::Null);
        }
        let s = input.to_vb_string();
        let out: String = s.chars().take(length as usize).collect();
        Ok(VbVariant::String(out))
    }

    /// `rtcRightCharVar` (`Right$(s, length)`).
    pub fn rtc_right_char_var(&self, input: &VbVariant, length: i32) -> Result<VbVariant, i32> {
        if length < 0 {
            return Err(VB_ERR_INVALID_PROCEDURE_CALL);
        }
        if matches!(input, VbVariant::Null) {
            return Ok(VbVariant::Null);
        }
        let s = input.to_vb_string();
        let chars: Vec<char> = s.chars().collect();
        let start = chars.len().saturating_sub(length as usize);
        Ok(VbVariant::String(chars[start..].iter().collect()))
    }

    /// `rtcInStr` (`InStr([start], haystack, needle, [compare])`), 1-based result
    /// or 0 if not found.
    pub fn rtc_in_str(
        &self,
        start_1based: i32,
        haystack: &str,
        needle: &str,
        compare_mode: i32,
    ) -> Result<i32, i32> {
        if start_1based < 1 {
            return Err(VB_ERR_INVALID_PROCEDURE_CALL);
        }
        let hay_chars: Vec<char> = haystack.chars().collect();
        let start_idx = (start_1based - 1) as usize;
        if start_idx > hay_chars.len() {
            return Ok(0);
        }
        if needle.is_empty() {
            return Ok(start_1based);
        }
        let sub: String = hay_chars[start_idx..].iter().collect();
        let found_byte = if compare_mode == VB_TEXT_COMPARE {
            sub.to_lowercase().find(&needle.to_lowercase())
        } else {
            sub.find(needle)
        };
        match found_byte {
            Some(byte_pos) => {
                let char_offset = if compare_mode == VB_TEXT_COMPARE {
                    sub.to_lowercase()[..byte_pos].chars().count()
                } else {
                    sub[..byte_pos].chars().count()
                };
                Ok((start_idx + char_offset + 1) as i32)
            }
            None => Ok(0),
        }
    }

    /// `rtcStrConv` (`StrConv(s, conversion)`).
    pub fn rtc_str_conv(&self, input: &str, conversion: u32) -> String {
        match conversion & 0x03 {
            VB_UPPER_CASE => input.to_uppercase(),
            VB_LOWER_CASE => input.to_lowercase(),
            VB_PROPER_CASE => {
                let mut out = String::with_capacity(input.len());
                let mut start_word = true;
                for ch in input.chars() {
                    if ch.is_whitespace() {
                        start_word = true;
                        out.push(ch);
                    } else if start_word {
                        for up in ch.to_uppercase() {
                            out.push(up);
                        }
                        start_word = false;
                    } else {
                        for lo in ch.to_lowercase() {
                            out.push(lo);
                        }
                    }
                }
                out
            }
            _ => input.to_string(),
        }
    }

    /// `__vbaVarAdd` (VB6 `+` operator on `VARIANT`).
    pub fn vba_var_add(&self, lhs: &VbVariant, rhs: &VbVariant) -> Result<VbVariant, i32> {
        if matches!(lhs, VbVariant::Null) || matches!(rhs, VbVariant::Null) {
            return Ok(VbVariant::Null);
        }
        if let (VbVariant::String(a), VbVariant::String(b)) = (lhs, rhs) {
            return Ok(VbVariant::String(format!("{a}{b}")));
        }
        if let (VbVariant::Long(a), VbVariant::Long(b)) = (lhs, rhs) {
            if let Some(sum) = a.checked_add(*b) {
                return Ok(VbVariant::Long(sum));
            }
            return Ok(VbVariant::Double(*a as f64 + *b as f64));
        }
        if let (VbVariant::Integer(a), VbVariant::Integer(b)) = (lhs, rhs) {
            if let Some(sum) = a.checked_add(*b) {
                return Ok(VbVariant::Integer(sum));
            }
            return Ok(VbVariant::Long(*a as i32 + *b as i32));
        }
        let sum = lhs.to_f64()? + rhs.to_f64()?;
        Ok(VbVariant::Double(sum))
    }

    /// `__vbaVarCat` (VB6 `&` operator on `VARIANT`).
    pub fn vba_var_cat(&self, lhs: &VbVariant, rhs: &VbVariant) -> VbVariant {
        if matches!(lhs, VbVariant::Null) && matches!(rhs, VbVariant::Null) {
            return VbVariant::Null;
        }
        VbVariant::String(format!("{}{}", lhs.to_vb_string(), rhs.to_vb_string()))
    }

    /// `__vbaStrCmp` (binary lexicographic string comparison: -1, 0, 1).
    pub fn vba_str_cmp(&self, lhs: &str, rhs: &str) -> i32 {
        match lhs.cmp(rhs) {
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
            std::cmp::Ordering::Greater => 1,
        }
    }
}
