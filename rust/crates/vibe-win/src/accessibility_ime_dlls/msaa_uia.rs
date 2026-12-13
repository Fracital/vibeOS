//! `oleacc.dll` (Microsoft Active Accessibility / MSAA) and
//! `uiautomationcore.dll` (Windows UI Automation) state machines and APIs.

use std::collections::{BTreeMap, BTreeSet};

// ============================================================================
// Common Win32 / COM result & geometry types for Accessibility
// ============================================================================

pub const S_OK: i32 = 0x0000_0000;
pub const S_FALSE: i32 = 0x0000_0001;
pub const E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const E_NOINTERFACE: i32 = -2147467262; // 0x80004002
pub const E_FAIL: i32 = -2147467259; // 0x80004005
pub const E_POINTER: i32 = -2147467261; // 0x80004003
pub const UIA_E_ELEMENTNOTAVAILABLE: i32 = -2147220991; // 0x80040201
pub const UIA_E_NOTSUPPORTED: i32 = -2147220990; // 0x80040202

/// Standard Win32 point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

/// Standard Win32 rectangle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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

    pub fn contains(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }

    pub fn width(&self) -> i32 {
        (self.right - self.left).max(0)
    }

    pub fn height(&self) -> i32 {
        (self.bottom - self.top).max(0)
    }
}

// ============================================================================
// 1. oleacc.dll (MSAA)
// ============================================================================

/// Standard MSAA object identifiers (`OBJID_*`).
pub const OBJID_WINDOW: i32 = 0x0000_0000;
pub const OBJID_SYSMENU: i32 = -1;
pub const OBJID_TITLEBAR: i32 = -2;
pub const OBJID_MENU: i32 = -3;
pub const OBJID_CLIENT: i32 = -4;
pub const OBJID_VSCROLL: i32 = -5;
pub const OBJID_HSCROLL: i32 = -6;
pub const OBJID_SIZEGRIP: i32 = -7;
pub const OBJID_CARET: i32 = -8;
pub const OBJID_CURSOR: i32 = -9;
pub const OBJID_ALERT: i32 = -10;
pub const OBJID_SOUND: i32 = -11;
pub const OBJID_NATIVEOM: i32 = -16;

/// MSAA roles (`ROLE_SYSTEM_*`).
pub const ROLE_SYSTEM_TITLEBAR: u32 = 0x01;
pub const ROLE_SYSTEM_MENUBAR: u32 = 0x02;
pub const ROLE_SYSTEM_SCROLLBAR: u32 = 0x03;
pub const ROLE_SYSTEM_GRIP: u32 = 0x04;
pub const ROLE_SYSTEM_WINDOW: u32 = 0x09;
pub const ROLE_SYSTEM_CLIENT: u32 = 0x0A;
pub const ROLE_SYSTEM_MENUPOPUP: u32 = 0x0B;
pub const ROLE_SYSTEM_MENUITEM: u32 = 0x0C;
pub const ROLE_SYSTEM_TOOLTIP: u32 = 0x0D;
pub const ROLE_SYSTEM_APPLICATION: u32 = 0x0E;
pub const ROLE_SYSTEM_DOCUMENT: u32 = 0x0F;
pub const ROLE_SYSTEM_PANE: u32 = 0x10;
pub const ROLE_SYSTEM_DIALOG: u32 = 0x12;
pub const ROLE_SYSTEM_TOOLBAR: u32 = 0x16;
pub const ROLE_SYSTEM_STATUSBAR: u32 = 0x17;
pub const ROLE_SYSTEM_TABLE: u32 = 0x18;
pub const ROLE_SYSTEM_LIST: u32 = 0x21;
pub const ROLE_SYSTEM_LISTITEM: u32 = 0x22;
pub const ROLE_SYSTEM_OUTLINE: u32 = 0x23;
pub const ROLE_SYSTEM_OUTLINEITEM: u32 = 0x24;
pub const ROLE_SYSTEM_PAGETAB: u32 = 0x25;
pub const ROLE_SYSTEM_STATICTEXT: u32 = 0x29;
pub const ROLE_SYSTEM_TEXT: u32 = 0x2A;
pub const ROLE_SYSTEM_PUSHBUTTON: u32 = 0x2B;
pub const ROLE_SYSTEM_CHECKBUTTON: u32 = 0x2C;
pub const ROLE_SYSTEM_RADIOBUTTON: u32 = 0x2D;
pub const ROLE_SYSTEM_COMBOBOX: u32 = 0x2E;
pub const ROLE_SYSTEM_PROGRESSBAR: u32 = 0x30;
pub const ROLE_SYSTEM_SLIDER: u32 = 0x33;

/// MSAA state bitflags (`STATE_SYSTEM_*`).
pub const STATE_SYSTEM_NORMAL: u32 = 0x0000_0000;
pub const STATE_SYSTEM_UNAVAILABLE: u32 = 0x0000_0001;
pub const STATE_SYSTEM_SELECTED: u32 = 0x0000_0002;
pub const STATE_SYSTEM_FOCUSED: u32 = 0x0000_0004;
pub const STATE_SYSTEM_PRESSED: u32 = 0x0000_0008;
pub const STATE_SYSTEM_CHECKED: u32 = 0x0000_0010;
pub const STATE_SYSTEM_MIXED: u32 = 0x0000_0020;
pub const STATE_SYSTEM_READONLY: u32 = 0x0000_0040;
pub const STATE_SYSTEM_HOTTRACKED: u32 = 0x0000_0080;
pub const STATE_SYSTEM_DEFAULT: u32 = 0x0000_0100;
pub const STATE_SYSTEM_EXPANDED: u32 = 0x0000_0200;
pub const STATE_SYSTEM_COLLAPSED: u32 = 0x0000_0400;
pub const STATE_SYSTEM_BUSY: u32 = 0x0000_0800;
pub const STATE_SYSTEM_INVISIBLE: u32 = 0x0000_8000;
pub const STATE_SYSTEM_OFFSCREEN: u32 = 0x0001_0000;
pub const STATE_SYSTEM_SIZEABLE: u32 = 0x0002_0000;
pub const STATE_SYSTEM_MOVEABLE: u32 = 0x0004_0000;
pub const STATE_SYSTEM_FOCUSABLE: u32 = 0x0010_0000;
pub const STATE_SYSTEM_SELECTABLE: u32 = 0x0020_0000;
pub const STATE_SYSTEM_LINKED: u32 = 0x0040_0000;

/// Represents an `IAccessible` object in `oleacc.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessibleObject {
    pub object_id: u64,
    pub hwnd: u64,
    pub obj_id: i32,
    pub child_id: i32,
    pub name: String,
    pub value: String,
    pub description: String,
    pub role: u32,
    pub state: u32,
    pub bounds: Rect,
    pub default_action: String,
    pub children: Vec<u64>,
}

/// Marshaled LRESULT token produced by `LresultFromObject`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarshaledAccessible {
    pub lresult: isize,
    pub riid: String,
    pub wparam: usize,
    pub object_id: u64,
}

/// `oleacc.dll` engine implementing MSAA lookup, marshaling, and role/state text APIs.
#[derive(Debug, Clone)]
pub struct OleAccDll {
    next_object_id: u64,
    next_lresult: isize,
    objects: BTreeMap<u64, AccessibleObject>,
    hwnd_index: BTreeMap<(u64, i32), u64>,
    marshaled: BTreeMap<isize, MarshaledAccessible>,
}

impl Default for OleAccDll {
    fn default() -> Self {
        Self::new()
    }
}

impl OleAccDll {
    pub fn new() -> Self {
        Self {
            next_object_id: 1,
            next_lresult: 0x1000,
            objects: BTreeMap::new(),
            hwnd_index: BTreeMap::new(),
            marshaled: BTreeMap::new(),
        }
    }

    /// Registers an accessible object for a window and `OBJID_*`.
    pub fn register_object(&mut self, mut obj: AccessibleObject) -> u64 {
        let id = self.next_object_id;
        self.next_object_id += 1;
        obj.object_id = id;
        self.hwnd_index.insert((obj.hwnd, obj.obj_id), id);
        self.objects.insert(id, obj);
        id
    }

    /// `CreateStdAccessibleObject(hwnd, idObject, riid, ppvObject)`
    pub fn create_std_accessible_object(
        &mut self,
        hwnd: u64,
        obj_id: i32,
        name: &str,
        bounds: Rect,
    ) -> Result<u64, i32> {
        if hwnd == 0 {
            return Err(E_INVALIDARG);
        }
        let role = match obj_id {
            OBJID_WINDOW => ROLE_SYSTEM_WINDOW,
            OBJID_TITLEBAR => ROLE_SYSTEM_TITLEBAR,
            OBJID_MENU | OBJID_SYSMENU => ROLE_SYSTEM_MENUBAR,
            OBJID_VSCROLL | OBJID_HSCROLL => ROLE_SYSTEM_SCROLLBAR,
            OBJID_SIZEGRIP => ROLE_SYSTEM_GRIP,
            _ => ROLE_SYSTEM_CLIENT,
        };
        let obj = AccessibleObject {
            object_id: 0,
            hwnd,
            obj_id,
            child_id: 0,
            name: name.to_string(),
            value: String::new(),
            description: String::new(),
            role,
            state: STATE_SYSTEM_FOCUSABLE,
            bounds,
            default_action: String::new(),
            children: Vec::new(),
        };
        Ok(self.register_object(obj))
    }

    /// `AccessibleObjectFromWindow(hwnd, dwId, riid, ppvObject)`
    pub fn accessible_object_from_window(
        &self,
        hwnd: u64,
        obj_id: i32,
    ) -> Result<&AccessibleObject, i32> {
        let id = self
            .hwnd_index
            .get(&(hwnd, obj_id))
            .ok_or(E_FAIL)?;
        self.objects.get(id).ok_or(E_FAIL)
    }

    /// `AccessibleObjectFromPoint(ptScreen, ppacc, pvarChild)`
    /// Returns the smallest (most specific) visible object containing `pt`.
    pub fn accessible_object_from_point(
        &self,
        pt: Point,
    ) -> Result<(&AccessibleObject, i32), i32> {
        let mut best: Option<&AccessibleObject> = None;
        let mut best_area: i64 = i64::MAX;

        for obj in self.objects.values() {
            if (obj.state & STATE_SYSTEM_INVISIBLE) != 0 {
                continue;
            }
            if obj.bounds.contains(pt) {
                let area = i64::from(obj.bounds.width()) * i64::from(obj.bounds.height());
                if area <= best_area {
                    best_area = area;
                    best = Some(obj);
                }
            }
        }

        match best {
            Some(obj) => Ok((obj, obj.child_id)),
            None => Err(E_FAIL),
        }
    }

    /// `AccessibleObjectFromEvent(hwnd, dwId, dwChildId, ppacc, pvarChild)`
    pub fn accessible_object_from_event(
        &self,
        hwnd: u64,
        obj_id: i32,
        child_id: i32,
    ) -> Result<(&AccessibleObject, i32), i32> {
        let obj = self.accessible_object_from_window(hwnd, obj_id)?;
        Ok((obj, child_id))
    }

    /// `LresultFromObject(riid, wParam, pAcc)`
    pub fn lresult_from_object(
        &mut self,
        riid: &str,
        wparam: usize,
        object_id: u64,
    ) -> Result<isize, i32> {
        if !self.objects.contains_key(&object_id) {
            return Err(E_INVALIDARG);
        }
        let token = self.next_lresult;
        self.next_lresult += 1;
        self.marshaled.insert(
            token,
            MarshaledAccessible {
                lresult: token,
                riid: riid.to_string(),
                wparam,
                object_id,
            },
        );
        Ok(token)
    }

    /// `ObjectFromLresult(lResult, riid, wParam, ppvObject)`
    /// Consumes the marshaled token (matching COM `WM_GETOBJECT` single-unmarshal semantics).
    pub fn object_from_lresult(
        &mut self,
        lresult: isize,
        riid: &str,
    ) -> Result<AccessibleObject, i32> {
        let entry = self.marshaled.remove(&lresult).ok_or(E_INVALIDARG)?;
        if !entry.riid.eq_ignore_ascii_case(riid) {
            return Err(E_NOINTERFACE);
        }
        self.objects
            .get(&entry.object_id)
            .cloned()
            .ok_or(E_FAIL)
    }

    /// `WindowFromAccessibleObject(pacc, phwnd)`
    pub fn window_from_accessible_object(&self, object_id: u64) -> Result<u64, i32> {
        self.objects
            .get(&object_id)
            .map(|o| o.hwnd)
            .ok_or(E_INVALIDARG)
    }

    /// `GetRoleTextW(lRole, lpszRole, cchRoleMax)`
    pub fn get_role_text_w(role: u32) -> &'static str {
        match role {
            ROLE_SYSTEM_TITLEBAR => "title bar",
            ROLE_SYSTEM_MENUBAR => "menu bar",
            ROLE_SYSTEM_SCROLLBAR => "scroll bar",
            ROLE_SYSTEM_GRIP => "grip",
            ROLE_SYSTEM_WINDOW => "window",
            ROLE_SYSTEM_CLIENT => "client",
            ROLE_SYSTEM_MENUPOPUP => "popup menu",
            ROLE_SYSTEM_MENUITEM => "menu item",
            ROLE_SYSTEM_TOOLTIP => "tool tip",
            ROLE_SYSTEM_APPLICATION => "application",
            ROLE_SYSTEM_DOCUMENT => "document",
            ROLE_SYSTEM_PANE => "pane",
            ROLE_SYSTEM_DIALOG => "dialog",
            ROLE_SYSTEM_TOOLBAR => "tool bar",
            ROLE_SYSTEM_STATUSBAR => "status bar",
            ROLE_SYSTEM_TABLE => "table",
            ROLE_SYSTEM_LIST => "list",
            ROLE_SYSTEM_LISTITEM => "list item",
            ROLE_SYSTEM_OUTLINE => "outline",
            ROLE_SYSTEM_OUTLINEITEM => "outline item",
            ROLE_SYSTEM_PAGETAB => "page tab",
            ROLE_SYSTEM_STATICTEXT => "text",
            ROLE_SYSTEM_TEXT => "editable text",
            ROLE_SYSTEM_PUSHBUTTON => "push button",
            ROLE_SYSTEM_CHECKBUTTON => "check box",
            ROLE_SYSTEM_RADIOBUTTON => "radio button",
            ROLE_SYSTEM_COMBOBOX => "combo box",
            ROLE_SYSTEM_PROGRESSBAR => "progress bar",
            ROLE_SYSTEM_SLIDER => "slider",
            _ => "unknown",
        }
    }

    /// `GetStateTextW(dwStateBit, lpszStateBit, cchStateBitMax)`
    pub fn get_state_text_w(state_bit: u32) -> &'static str {
        match state_bit {
            STATE_SYSTEM_NORMAL => "normal",
            STATE_SYSTEM_UNAVAILABLE => "unavailable",
            STATE_SYSTEM_SELECTED => "selected",
            STATE_SYSTEM_FOCUSED => "focused",
            STATE_SYSTEM_PRESSED => "pressed",
            STATE_SYSTEM_CHECKED => "checked",
            STATE_SYSTEM_MIXED => "mixed",
            STATE_SYSTEM_READONLY => "read only",
            STATE_SYSTEM_HOTTRACKED => "hot tracked",
            STATE_SYSTEM_DEFAULT => "default",
            STATE_SYSTEM_EXPANDED => "expanded",
            STATE_SYSTEM_COLLAPSED => "collapsed",
            STATE_SYSTEM_BUSY => "busy",
            STATE_SYSTEM_INVISIBLE => "invisible",
            STATE_SYSTEM_OFFSCREEN => "offscreen",
            STATE_SYSTEM_SIZEABLE => "sizeable",
            STATE_SYSTEM_MOVEABLE => "moveable",
            STATE_SYSTEM_FOCUSABLE => "focusable",
            STATE_SYSTEM_SELECTABLE => "selectable",
            STATE_SYSTEM_LINKED => "linked",
            _ => "",
        }
    }

    pub fn object_count(&self) -> usize {
        self.objects.len()
    }
}

// ============================================================================
// 2. uiautomationcore.dll (UI Automation)
// ============================================================================

/// Standard UIA Property IDs (`UIA_*PropertyId`).
pub const UIA_RUNTIME_ID_PROPERTY_ID: i32 = 30000;
pub const UIA_BOUNDING_RECTANGLE_PROPERTY_ID: i32 = 30001;
pub const UIA_PROCESS_ID_PROPERTY_ID: i32 = 30002;
pub const UIA_CONTROL_TYPE_PROPERTY_ID: i32 = 30003;
pub const UIA_NAME_PROPERTY_ID: i32 = 30005;
pub const UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID: i32 = 30008;
pub const UIA_IS_KEYBOARD_FOCUSABLE_PROPERTY_ID: i32 = 30009;
pub const UIA_IS_ENABLED_PROPERTY_ID: i32 = 30010;
pub const UIA_AUTOMATION_ID_PROPERTY_ID: i32 = 30011;
pub const UIA_CLASS_NAME_PROPERTY_ID: i32 = 30012;
pub const UIA_NATIVE_WINDOW_HANDLE_PROPERTY_ID: i32 = 30020;
pub const UIA_VALUE_VALUE_PROPERTY_ID: i32 = 30045;
pub const UIA_TOGGLE_STATE_PROPERTY_ID: i32 = 30086;

/// Standard UIA Control Type IDs (`UIA_*ControlTypeId`).
pub const UIA_BUTTON_CONTROL_TYPE_ID: i32 = 50000;
pub const UIA_CHECKBOX_CONTROL_TYPE_ID: i32 = 50002;
pub const UIA_COMBOBOX_CONTROL_TYPE_ID: i32 = 50003;
pub const UIA_EDIT_CONTROL_TYPE_ID: i32 = 50004;
pub const UIA_LIST_CONTROL_TYPE_ID: i32 = 50008;
pub const UIA_MENU_CONTROL_TYPE_ID: i32 = 50009;
pub const UIA_TEXT_CONTROL_TYPE_ID: i32 = 50020;
pub const UIA_WINDOW_CONTROL_TYPE_ID: i32 = 50032;
pub const UIA_PANE_CONTROL_TYPE_ID: i32 = 50033;

/// Standard UIA Pattern IDs (`UIA_*PatternId`).
pub const UIA_INVOKE_PATTERN_ID: i32 = 10000;
pub const UIA_SELECTION_PATTERN_ID: i32 = 10001;
pub const UIA_VALUE_PATTERN_ID: i32 = 10002;
pub const UIA_RANGE_VALUE_PATTERN_ID: i32 = 10003;
pub const UIA_SCROLL_PATTERN_ID: i32 = 10004;
pub const UIA_EXPAND_COLLAPSE_PATTERN_ID: i32 = 10005;
pub const UIA_GRID_PATTERN_ID: i32 = 10006;
pub const UIA_WINDOW_PATTERN_ID: i32 = 10009;
pub const UIA_TEXT_PATTERN_ID: i32 = 10014;
pub const UIA_TOGGLE_PATTERN_ID: i32 = 10015;

/// Standard UIA Event IDs (`UIA_*EventId`).
pub const UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID: i32 = 20004;
pub const UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID: i32 = 20005;
pub const UIA_INVOKE_INVOKED_EVENT_ID: i32 = 20009;
pub const UIA_WINDOW_WINDOW_OPENED_EVENT_ID: i32 = 20016;
pub const UIA_WINDOW_WINDOW_CLOSED_EVENT_ID: i32 = 20017;

/// Variant-like property value returned by `UiaGetPropertyValue`.
#[derive(Debug, Clone, PartialEq)]
pub enum UiaVariant {
    Empty,
    Bool(bool),
    I32(i32),
    U64(u64),
    F64(f64),
    String(String),
    Rect(Rect),
    IntArray(Vec<i32>),
}

/// A UI Automation provider node.
#[derive(Debug, Clone)]
pub struct UiaProviderNode {
    pub node_id: u64,
    pub hwnd: u64,
    pub parent_id: Option<u64>,
    pub children: Vec<u64>,
    pub properties: BTreeMap<i32, UiaVariant>,
    pub supported_patterns: BTreeSet<i32>,
}

impl UiaProviderNode {
    pub fn new(node_id: u64, hwnd: u64, name: &str, control_type: i32) -> Self {
        let mut properties = BTreeMap::new();
        properties.insert(UIA_NAME_PROPERTY_ID, UiaVariant::String(name.to_string()));
        properties.insert(UIA_CONTROL_TYPE_PROPERTY_ID, UiaVariant::I32(control_type));
        properties.insert(UIA_NATIVE_WINDOW_HANDLE_PROPERTY_ID, UiaVariant::U64(hwnd));
        properties.insert(UIA_IS_ENABLED_PROPERTY_ID, UiaVariant::Bool(true));
        properties.insert(UIA_IS_KEYBOARD_FOCUSABLE_PROPERTY_ID, UiaVariant::Bool(true));
        properties.insert(UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID, UiaVariant::Bool(false));
        properties.insert(
            UIA_RUNTIME_ID_PROPERTY_ID,
            UiaVariant::IntArray(vec![42, node_id as i32]),
        );

        Self {
            node_id,
            hwnd,
            parent_id: None,
            children: Vec::new(),
            properties,
            supported_patterns: BTreeSet::new(),
        }
    }
}

/// Event record raised via `UiaRaiseAutomationEvent` or `UiaRaiseAutomationPropertyChangedEvent`.
#[derive(Debug, Clone, PartialEq)]
pub struct UiaEventRecord {
    pub event_id: i32,
    pub node_id: u64,
    pub property_id: Option<i32>,
    pub old_value: Option<UiaVariant>,
    pub new_value: Option<UiaVariant>,
}

/// Registered UIA client listener.
#[derive(Debug, Clone)]
pub struct UiaClientListener {
    pub listener_id: u64,
    pub event_ids: BTreeSet<i32>,
    pub property_ids: BTreeSet<i32>,
}

/// `uiautomationcore.dll` state machine and provider/pattern/event engine.
#[derive(Debug, Clone)]
pub struct UiAutomationCoreDll {
    next_node_id: u64,
    next_listener_id: u64,
    next_lresult: isize,
    nodes: BTreeMap<u64, UiaProviderNode>,
    hwnd_to_node: BTreeMap<u64, u64>,
    returned_providers: BTreeMap<isize, u64>,
    pattern_registry: BTreeMap<i32, String>,
    listeners: BTreeMap<u64, UiaClientListener>,
    event_log: Vec<UiaEventRecord>,
}

impl Default for UiAutomationCoreDll {
    fn default() -> Self {
        Self::new()
    }
}

impl UiAutomationCoreDll {
    pub fn new() -> Self {
        let mut pattern_registry = BTreeMap::new();
        pattern_registry.insert(UIA_INVOKE_PATTERN_ID, "InvokePattern".to_string());
        pattern_registry.insert(UIA_SELECTION_PATTERN_ID, "SelectionPattern".to_string());
        pattern_registry.insert(UIA_VALUE_PATTERN_ID, "ValuePattern".to_string());
        pattern_registry.insert(UIA_RANGE_VALUE_PATTERN_ID, "RangeValuePattern".to_string());
        pattern_registry.insert(UIA_SCROLL_PATTERN_ID, "ScrollPattern".to_string());
        pattern_registry.insert(
            UIA_EXPAND_COLLAPSE_PATTERN_ID,
            "ExpandCollapsePattern".to_string(),
        );
        pattern_registry.insert(UIA_GRID_PATTERN_ID, "GridPattern".to_string());
        pattern_registry.insert(UIA_WINDOW_PATTERN_ID, "WindowPattern".to_string());
        pattern_registry.insert(UIA_TEXT_PATTERN_ID, "TextPattern".to_string());
        pattern_registry.insert(UIA_TOGGLE_PATTERN_ID, "TogglePattern".to_string());

        Self {
            next_node_id: 1,
            next_listener_id: 1,
            next_lresult: 0x2000,
            nodes: BTreeMap::new(),
            hwnd_to_node: BTreeMap::new(),
            returned_providers: BTreeMap::new(),
            pattern_registry,
            listeners: BTreeMap::new(),
            event_log: Vec::new(),
        }
    }

    /// Registers a custom or standard pattern in the UIA pattern registry.
    pub fn register_pattern(&mut self, pattern_id: i32, name: &str) {
        self.pattern_registry.insert(pattern_id, name.to_string());
    }

    pub fn pattern_name(&self, pattern_id: i32) -> Option<&str> {
        self.pattern_registry.get(&pattern_id).map(|s| s.as_str())
    }

    /// `UiaHostProviderFromHwnd(hwnd, ppProvider)`
    /// Creates or retrieves the root host provider node for `hwnd`.
    pub fn uia_host_provider_from_hwnd(&mut self, hwnd: u64, name: &str) -> Result<u64, i32> {
        if hwnd == 0 {
            return Err(E_INVALIDARG);
        }
        if let Some(&existing) = self.hwnd_to_node.get(&hwnd) {
            return Ok(existing);
        }
        let id = self.next_node_id;
        self.next_node_id += 1;
        let mut node = UiaProviderNode::new(id, hwnd, name, UIA_WINDOW_CONTROL_TYPE_ID);
        node.supported_patterns.insert(UIA_WINDOW_PATTERN_ID);
        self.nodes.insert(id, node);
        self.hwnd_to_node.insert(hwnd, id);
        Ok(id)
    }

    /// Attaches a child provider node to an existing parent node.
    pub fn add_child_provider(
        &mut self,
        parent_id: u64,
        name: &str,
        control_type: i32,
        patterns: &[i32],
    ) -> Result<u64, i32> {
        let hwnd = self
            .nodes
            .get(&parent_id)
            .ok_or(UIA_E_ELEMENTNOTAVAILABLE)?
            .hwnd;
        let id = self.next_node_id;
        self.next_node_id += 1;
        let mut node = UiaProviderNode::new(id, hwnd, name, control_type);
        node.parent_id = Some(parent_id);
        for &pat in patterns {
            if self.pattern_registry.contains_key(&pat) {
                node.supported_patterns.insert(pat);
            }
        }
        self.nodes.insert(id, node);
        if let Some(parent) = self.nodes.get_mut(&parent_id) {
            parent.children.push(id);
        }
        Ok(id)
    }

    /// `UiaReturnRawElementProvider(hwnd, wParam, lParam, el)`
    pub fn uia_return_raw_element_provider(
        &mut self,
        hwnd: u64,
        _wparam: usize,
        _lparam: isize,
        node_id: u64,
    ) -> Result<isize, i32> {
        if hwnd == 0 || !self.nodes.contains_key(&node_id) {
            return Err(E_INVALIDARG);
        }
        let token = self.next_lresult;
        self.next_lresult += 1;
        self.returned_providers.insert(token, node_id);
        Ok(token)
    }

    /// `UiaNodeFromHandle(hwnd, phnode)`
    pub fn uia_node_from_handle(&self, hwnd: u64) -> Result<u64, i32> {
        self.hwnd_to_node
            .get(&hwnd)
            .copied()
            .ok_or(UIA_E_ELEMENTNOTAVAILABLE)
    }

    /// `UiaGetPropertyValue(hnode, propertyId, pValue)`
    pub fn uia_get_property_value(
        &self,
        node_id: u64,
        property_id: i32,
    ) -> Result<UiaVariant, i32> {
        let node = self
            .nodes
            .get(&node_id)
            .ok_or(UIA_E_ELEMENTNOTAVAILABLE)?;
        Ok(node
            .properties
            .get(&property_id)
            .cloned()
            .unwrap_or(UiaVariant::Empty))
    }

    /// Updates a property on a node and returns the previous value.
    pub fn set_property_value(
        &mut self,
        node_id: u64,
        property_id: i32,
        value: UiaVariant,
    ) -> Result<Option<UiaVariant>, i32> {
        let node = self
            .nodes
            .get_mut(&node_id)
            .ok_or(UIA_E_ELEMENTNOTAVAILABLE)?;
        Ok(node.properties.insert(property_id, value))
    }

    /// Registers a UIA client listener so `UiaClientsAreListening` returns true.
    pub fn add_client_listener(
        &mut self,
        event_ids: &[i32],
        property_ids: &[i32],
    ) -> u64 {
        let id = self.next_listener_id;
        self.next_listener_id += 1;
        self.listeners.insert(
            id,
            UiaClientListener {
                listener_id: id,
                event_ids: event_ids.iter().copied().collect(),
                property_ids: property_ids.iter().copied().collect(),
            },
        );
        id
    }

    pub fn remove_client_listener(&mut self, listener_id: u64) -> bool {
        self.listeners.remove(&listener_id).is_some()
    }

    /// `UiaClientsAreListening()`
    pub fn uia_clients_are_listening(&self) -> bool {
        !self.listeners.is_empty()
    }

    /// `UiaRaiseAutomationEvent(pProvider, id)`
    pub fn uia_raise_automation_event(
        &mut self,
        node_id: u64,
        event_id: i32,
    ) -> Result<usize, i32> {
        if !self.nodes.contains_key(&node_id) {
            return Err(UIA_E_ELEMENTNOTAVAILABLE);
        }
        let matched = self
            .listeners
            .values()
            .filter(|l| l.event_ids.is_empty() || l.event_ids.contains(&event_id))
            .count();
        if matched > 0 {
            self.event_log.push(UiaEventRecord {
                event_id,
                node_id,
                property_id: None,
                old_value: None,
                new_value: None,
            });
        }
        Ok(matched)
    }

    /// `UiaRaiseAutomationPropertyChangedEvent(pProvider, id, oldValue, newValue)`
    pub fn uia_raise_automation_property_changed_event(
        &mut self,
        node_id: u64,
        property_id: i32,
        old_value: UiaVariant,
        new_value: UiaVariant,
    ) -> Result<usize, i32> {
        self.set_property_value(node_id, property_id, new_value.clone())?;
        let matched = self
            .listeners
            .values()
            .filter(|l| l.property_ids.is_empty() || l.property_ids.contains(&property_id))
            .count();
        if matched > 0 {
            self.event_log.push(UiaEventRecord {
                event_id: UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID,
                node_id,
                property_id: Some(property_id),
                old_value: Some(old_value),
                new_value: Some(new_value),
            });
        }
        Ok(matched)
    }

    pub fn node(&self, node_id: u64) -> Option<&UiaProviderNode> {
        self.nodes.get(&node_id)
    }

    pub fn supports_pattern(&self, node_id: u64, pattern_id: i32) -> Result<bool, i32> {
        let node = self
            .nodes
            .get(&node_id)
            .ok_or(UIA_E_ELEMENTNOTAVAILABLE)?;
        if !self.pattern_registry.contains_key(&pattern_id) {
            return Err(UIA_E_NOTSUPPORTED);
        }
        Ok(node.supported_patterns.contains(&pattern_id))
    }

    pub fn event_log(&self) -> &[UiaEventRecord] {
        &self.event_log
    }
}
