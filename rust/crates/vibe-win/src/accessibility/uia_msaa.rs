//! `uiautomationcore.dll` (UI Automation) and `oleacc.dll` (MSAA) for vibeOS.
//!
//! Provides:
//! - [`UiAutomationCore`]: hierarchical [`UiaElement`] tree, control types,
//!   control patterns (`Invoke`, `Value`, `Toggle`, `Selection`, `Scroll`),
//!   composable [`UiaCondition`] queries (`find_first`, `find_all`), focus
//!   management, and event listener subscriptions (`uia_raise_automation_event`).
//! - [`OleAcc`]: MSAA `IAccessible` node table (`acc_name`, `acc_role`,
//!   `acc_state`, `acc_value`, `acc_do_default_action`,
//!   `accessible_object_from_window`, `accessible_object_from_point`).

use std::collections::BTreeMap;

/// Window handle used by UIA and MSAA APIs.
pub type Hwnd = u64;

/// Unique element identifier inside [`UiAutomationCore`].
pub type UiaElementId = u64;

/// Unique accessible object identifier inside [`OleAcc`].
pub type AccessibleId = u64;

// Standard UIA ControlType IDs (UIAutomationClient.h).
pub const UIA_BUTTON_CONTROL_TYPE_ID: u32 = 50000;
pub const UIA_CHECKBOX_CONTROL_TYPE_ID: u32 = 50002;
pub const UIA_COMBOBOX_CONTROL_TYPE_ID: u32 = 50003;
pub const UIA_EDIT_CONTROL_TYPE_ID: u32 = 50004;
pub const UIA_LISTITEM_CONTROL_TYPE_ID: u32 = 50007;
pub const UIA_LIST_CONTROL_TYPE_ID: u32 = 50008;
pub const UIA_MENU_CONTROL_TYPE_ID: u32 = 50009;
pub const UIA_MENUITEM_CONTROL_TYPE_ID: u32 = 50011;
pub const UIA_RADIOBUTTON_CONTROL_TYPE_ID: u32 = 50013;
pub const UIA_SCROLLBAR_CONTROL_TYPE_ID: u32 = 50014;
pub const UIA_SLIDER_CONTROL_TYPE_ID: u32 = 50015;
pub const UIA_TAB_CONTROL_TYPE_ID: u32 = 50018;
pub const UIA_TABITEM_CONTROL_TYPE_ID: u32 = 50019;
pub const UIA_TEXT_CONTROL_TYPE_ID: u32 = 50020;
pub const UIA_TOOLBAR_CONTROL_TYPE_ID: u32 = 50021;
pub const UIA_TREE_CONTROL_TYPE_ID: u32 = 50023;
pub const UIA_TREEITEM_CONTROL_TYPE_ID: u32 = 50024;
pub const UIA_CUSTOM_CONTROL_TYPE_ID: u32 = 50025;
pub const UIA_DOCUMENT_CONTROL_TYPE_ID: u32 = 50030;
pub const UIA_WINDOW_CONTROL_TYPE_ID: u32 = 50032;
pub const UIA_PANE_CONTROL_TYPE_ID: u32 = 50033;

// Standard UIA Pattern IDs.
pub const UIA_INVOKE_PATTERN_ID: u32 = 10000;
pub const UIA_SELECTION_PATTERN_ID: u32 = 10001;
pub const UIA_VALUE_PATTERN_ID: u32 = 10002;
pub const UIA_SCROLL_PATTERN_ID: u32 = 10004;
pub const UIA_SELECTION_ITEM_PATTERN_ID: u32 = 10010;
pub const UIA_TOGGLE_PATTERN_ID: u32 = 10015;

// Standard UIA Event IDs.
pub const UIA_STRUCTURE_CHANGED_EVENT_ID: u32 = 20002;
pub const UIA_MENU_OPENED_EVENT_ID: u32 = 20003;
pub const UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID: u32 = 20004;
pub const UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID: u32 = 20005;
pub const UIA_MENU_CLOSED_EVENT_ID: u32 = 20007;
pub const UIA_INVOKED_EVENT_ID: u32 = 20009;
pub const UIA_SELECTION_ITEM_SELECTED_EVENT_ID: u32 = 20012;
pub const UIA_TEXT_CHANGED_EVENT_ID: u32 = 20015;
pub const UIA_WINDOW_OPENED_EVENT_ID: u32 = 20016;
pub const UIA_WINDOW_CLOSED_EVENT_ID: u32 = 20017;

// Standard MSAA Object IDs (WinUser.h).
pub const OBJID_WINDOW: i32 = 0x0000_0000;
pub const OBJID_SYSMENU: i32 = -1;
pub const OBJID_TITLEBAR: i32 = -2;
pub const OBJID_MENU: i32 = -3;
pub const OBJID_CLIENT: i32 = -4;
pub const CHILDID_SELF: i32 = 0;

// Standard MSAA Role constants (oleacc.h).
pub const ROLE_SYSTEM_TITLEBAR: u32 = 0x01;
pub const ROLE_SYSTEM_MENUBAR: u32 = 0x02;
pub const ROLE_SYSTEM_SCROLLBAR: u32 = 0x03;
pub const ROLE_SYSTEM_WINDOW: u32 = 0x09;
pub const ROLE_SYSTEM_CLIENT: u32 = 0x0A;
pub const ROLE_SYSTEM_MENUPOPUP: u32 = 0x0B;
pub const ROLE_SYSTEM_MENUITEM: u32 = 0x0C;
pub const ROLE_SYSTEM_DIALOG: u32 = 0x12;
pub const ROLE_SYSTEM_TOOLBAR: u32 = 0x16;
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
pub const ROLE_SYSTEM_SLIDER: u32 = 0x33;
pub const ROLE_SYSTEM_PAGETABLIST: u32 = 0x3C;

// Standard MSAA State bitflags (oleacc.h).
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
pub const STATE_SYSTEM_INVISIBLE: u32 = 0x0000_8000;
pub const STATE_SYSTEM_OFFSCREEN: u32 = 0x0001_0000;
pub const STATE_SYSTEM_FOCUSABLE: u32 = 0x0010_0000;
pub const STATE_SYSTEM_SELECTABLE: u32 = 0x0020_0000;

/// UI Automation bounding rectangle in screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct UiaRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

impl UiaRect {
    pub const fn new(left: f64, top: f64, width: f64, height: f64) -> Self {
        Self {
            left,
            top,
            width,
            height,
        }
    }

    pub fn right(&self) -> f64 {
        self.left + self.width
    }

    pub fn bottom(&self) -> f64 {
        self.top + self.height
    }

    pub fn contains_point(&self, x: f64, y: f64) -> bool {
        self.width > 0.0
            && self.height > 0.0
            && x >= self.left
            && x < self.right()
            && y >= self.top
            && y < self.bottom()
    }
}

/// UI Automation control type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UiaControlType {
    Button,
    CheckBox,
    ComboBox,
    Edit,
    ListItem,
    List,
    Menu,
    MenuItem,
    RadioButton,
    ScrollBar,
    Slider,
    Tab,
    TabItem,
    Text,
    ToolBar,
    Tree,
    TreeItem,
    Custom,
    Document,
    Window,
    Pane,
}

impl UiaControlType {
    pub const fn id(self) -> u32 {
        match self {
            Self::Button => UIA_BUTTON_CONTROL_TYPE_ID,
            Self::CheckBox => UIA_CHECKBOX_CONTROL_TYPE_ID,
            Self::ComboBox => UIA_COMBOBOX_CONTROL_TYPE_ID,
            Self::Edit => UIA_EDIT_CONTROL_TYPE_ID,
            Self::ListItem => UIA_LISTITEM_CONTROL_TYPE_ID,
            Self::List => UIA_LIST_CONTROL_TYPE_ID,
            Self::Menu => UIA_MENU_CONTROL_TYPE_ID,
            Self::MenuItem => UIA_MENUITEM_CONTROL_TYPE_ID,
            Self::RadioButton => UIA_RADIOBUTTON_CONTROL_TYPE_ID,
            Self::ScrollBar => UIA_SCROLLBAR_CONTROL_TYPE_ID,
            Self::Slider => UIA_SLIDER_CONTROL_TYPE_ID,
            Self::Tab => UIA_TAB_CONTROL_TYPE_ID,
            Self::TabItem => UIA_TABITEM_CONTROL_TYPE_ID,
            Self::Text => UIA_TEXT_CONTROL_TYPE_ID,
            Self::ToolBar => UIA_TOOLBAR_CONTROL_TYPE_ID,
            Self::Tree => UIA_TREE_CONTROL_TYPE_ID,
            Self::TreeItem => UIA_TREEITEM_CONTROL_TYPE_ID,
            Self::Custom => UIA_CUSTOM_CONTROL_TYPE_ID,
            Self::Document => UIA_DOCUMENT_CONTROL_TYPE_ID,
            Self::Window => UIA_WINDOW_CONTROL_TYPE_ID,
            Self::Pane => UIA_PANE_CONTROL_TYPE_ID,
        }
    }

    pub const fn from_id(id: u32) -> Option<Self> {
        match id {
            UIA_BUTTON_CONTROL_TYPE_ID => Some(Self::Button),
            UIA_CHECKBOX_CONTROL_TYPE_ID => Some(Self::CheckBox),
            UIA_COMBOBOX_CONTROL_TYPE_ID => Some(Self::ComboBox),
            UIA_EDIT_CONTROL_TYPE_ID => Some(Self::Edit),
            UIA_LISTITEM_CONTROL_TYPE_ID => Some(Self::ListItem),
            UIA_LIST_CONTROL_TYPE_ID => Some(Self::List),
            UIA_MENU_CONTROL_TYPE_ID => Some(Self::Menu),
            UIA_MENUITEM_CONTROL_TYPE_ID => Some(Self::MenuItem),
            UIA_RADIOBUTTON_CONTROL_TYPE_ID => Some(Self::RadioButton),
            UIA_SCROLLBAR_CONTROL_TYPE_ID => Some(Self::ScrollBar),
            UIA_SLIDER_CONTROL_TYPE_ID => Some(Self::Slider),
            UIA_TAB_CONTROL_TYPE_ID => Some(Self::Tab),
            UIA_TABITEM_CONTROL_TYPE_ID => Some(Self::TabItem),
            UIA_TEXT_CONTROL_TYPE_ID => Some(Self::Text),
            UIA_TOOLBAR_CONTROL_TYPE_ID => Some(Self::ToolBar),
            UIA_TREE_CONTROL_TYPE_ID => Some(Self::Tree),
            UIA_TREEITEM_CONTROL_TYPE_ID => Some(Self::TreeItem),
            UIA_CUSTOM_CONTROL_TYPE_ID => Some(Self::Custom),
            UIA_DOCUMENT_CONTROL_TYPE_ID => Some(Self::Document),
            UIA_WINDOW_CONTROL_TYPE_ID => Some(Self::Window),
            UIA_PANE_CONTROL_TYPE_ID => Some(Self::Pane),
            _ => None,
        }
    }

    pub const fn to_msaa_role(self) -> u32 {
        match self {
            Self::Button => ROLE_SYSTEM_PUSHBUTTON,
            Self::CheckBox => ROLE_SYSTEM_CHECKBUTTON,
            Self::ComboBox => ROLE_SYSTEM_COMBOBOX,
            Self::Edit | Self::Document => ROLE_SYSTEM_TEXT,
            Self::ListItem => ROLE_SYSTEM_LISTITEM,
            Self::List => ROLE_SYSTEM_LIST,
            Self::Menu => ROLE_SYSTEM_MENUPOPUP,
            Self::MenuItem => ROLE_SYSTEM_MENUITEM,
            Self::RadioButton => ROLE_SYSTEM_RADIOBUTTON,
            Self::ScrollBar => ROLE_SYSTEM_SCROLLBAR,
            Self::Slider => ROLE_SYSTEM_SLIDER,
            Self::Tab => ROLE_SYSTEM_PAGETABLIST,
            Self::TabItem => ROLE_SYSTEM_PAGETAB,
            Self::Text => ROLE_SYSTEM_STATICTEXT,
            Self::ToolBar => ROLE_SYSTEM_TOOLBAR,
            Self::Tree => ROLE_SYSTEM_OUTLINE,
            Self::TreeItem => ROLE_SYSTEM_OUTLINEITEM,
            Self::Window => ROLE_SYSTEM_WINDOW,
            Self::Pane | Self::Custom => ROLE_SYSTEM_CLIENT,
        }
    }
}

/// UIA TogglePattern state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToggleState {
    Off = 0,
    On = 1,
    Indeterminate = 2,
}

impl ToggleState {
    pub const fn next(self) -> Self {
        match self {
            Self::Off => Self::On,
            Self::On => Self::Off,
            Self::Indeterminate => Self::On,
        }
    }
}

/// UIA ScrollPattern scroll increment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollAmount {
    LargeDecrement,
    SmallDecrement,
    NoAmount,
    LargeIncrement,
    SmallIncrement,
}

/// UIA InvokePattern state.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct InvokePattern {
    pub invoke_count: u64,
}

/// UIA ValuePattern state.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ValuePattern {
    pub value: String,
    pub is_read_only: bool,
}

/// UIA TogglePattern state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TogglePattern {
    pub state: ToggleState,
}

impl Default for TogglePattern {
    fn default() -> Self {
        Self {
            state: ToggleState::Off,
        }
    }
}

/// UIA SelectionPattern container state.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SelectionPattern {
    pub can_select_multiple: bool,
    pub is_selection_required: bool,
    pub selected_ids: Vec<UiaElementId>,
}

/// UIA SelectionItemPattern child state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SelectionItemPattern {
    pub is_selected: bool,
    pub selection_container: Option<UiaElementId>,
}

/// UIA ScrollPattern state (percentages in `0.0..=100.0`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollPattern {
    pub horizontal_percent: f64,
    pub vertical_percent: f64,
    pub horizontal_view_size: f64,
    pub vertical_view_size: f64,
    pub horizontally_scrollable: bool,
    pub vertically_scrollable: bool,
}

impl Default for ScrollPattern {
    fn default() -> Self {
        Self {
            horizontal_percent: 0.0,
            vertical_percent: 0.0,
            horizontal_view_size: 100.0,
            vertical_view_size: 100.0,
            horizontally_scrollable: false,
            vertically_scrollable: true,
        }
    }
}

/// Set of control patterns supported by a [`UiaElement`].
#[derive(Debug, Clone, PartialEq, Default)]
pub struct UiaPatterns {
    pub invoke: Option<InvokePattern>,
    pub value: Option<ValuePattern>,
    pub toggle: Option<TogglePattern>,
    pub selection: Option<SelectionPattern>,
    pub selection_item: Option<SelectionItemPattern>,
    pub scroll: Option<ScrollPattern>,
}

impl UiaPatterns {
    pub fn supports(&self, pattern_id: u32) -> bool {
        match pattern_id {
            UIA_INVOKE_PATTERN_ID => self.invoke.is_some(),
            UIA_VALUE_PATTERN_ID => self.value.is_some(),
            UIA_TOGGLE_PATTERN_ID => self.toggle.is_some(),
            UIA_SELECTION_PATTERN_ID => self.selection.is_some(),
            UIA_SELECTION_ITEM_PATTERN_ID => self.selection_item.is_some(),
            UIA_SCROLL_PATTERN_ID => self.scroll.is_some(),
            _ => false,
        }
    }
}

/// Node in the UI Automation element tree.
#[derive(Debug, Clone, PartialEq)]
pub struct UiaElement {
    pub id: UiaElementId,
    pub parent: Option<UiaElementId>,
    pub children: Vec<UiaElementId>,
    pub hwnd: Option<Hwnd>,
    pub control_type: UiaControlType,
    pub name: String,
    pub automation_id: String,
    pub class_name: String,
    pub help_text: String,
    pub bounding_rect: UiaRect,
    pub is_enabled: bool,
    pub is_offscreen: bool,
    pub is_keyboard_focusable: bool,
    pub has_keyboard_focus: bool,
    pub patterns: UiaPatterns,
}

/// Properties queryable by [`UiaCondition::PropertyCondition`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UiaPropertyId {
    ControlType,
    Name,
    AutomationId,
    ClassName,
    IsEnabled,
    IsOffscreen,
    HasKeyboardFocus,
    NativeWindowHandle,
    ValueValue,
    ToggleState,
    IsInvokePatternAvailable,
    IsValuePatternAvailable,
    IsTogglePatternAvailable,
    IsSelectionPatternAvailable,
    IsScrollPatternAvailable,
}

/// Typed property value used in UIA conditions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiaPropertyValue {
    ControlType(UiaControlType),
    Text(String),
    Bool(bool),
    Hwnd(Hwnd),
    ToggleState(ToggleState),
}

/// Composable query predicate for `find_first` and `find_all`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiaCondition {
    TrueCondition,
    FalseCondition,
    PropertyCondition {
        property: UiaPropertyId,
        value: UiaPropertyValue,
    },
    AndCondition(Vec<UiaCondition>),
    OrCondition(Vec<UiaCondition>),
    NotCondition(Box<UiaCondition>),
}

impl UiaCondition {
    pub fn property(property: UiaPropertyId, value: UiaPropertyValue) -> Self {
        Self::PropertyCondition { property, value }
    }

    pub fn and(conditions: Vec<UiaCondition>) -> Self {
        Self::AndCondition(conditions)
    }

    pub fn or(conditions: Vec<UiaCondition>) -> Self {
        Self::OrCondition(conditions)
    }

    pub fn negate(condition: UiaCondition) -> Self {
        Self::NotCondition(Box::new(condition))
    }

    pub fn matches(&self, elem: &UiaElement) -> bool {
        match self {
            Self::TrueCondition => true,
            Self::FalseCondition => false,
            Self::PropertyCondition { property, value } => match (property, value) {
                (UiaPropertyId::ControlType, UiaPropertyValue::ControlType(ct)) => {
                    elem.control_type == *ct
                }
                (UiaPropertyId::Name, UiaPropertyValue::Text(s)) => elem.name == *s,
                (UiaPropertyId::AutomationId, UiaPropertyValue::Text(s)) => {
                    elem.automation_id == *s
                }
                (UiaPropertyId::ClassName, UiaPropertyValue::Text(s)) => elem.class_name == *s,
                (UiaPropertyId::IsEnabled, UiaPropertyValue::Bool(b)) => elem.is_enabled == *b,
                (UiaPropertyId::IsOffscreen, UiaPropertyValue::Bool(b)) => elem.is_offscreen == *b,
                (UiaPropertyId::HasKeyboardFocus, UiaPropertyValue::Bool(b)) => {
                    elem.has_keyboard_focus == *b
                }
                (UiaPropertyId::NativeWindowHandle, UiaPropertyValue::Hwnd(h)) => {
                    elem.hwnd == Some(*h)
                }
                (UiaPropertyId::ValueValue, UiaPropertyValue::Text(s)) => {
                    elem.patterns.value.as_ref().is_some_and(|v| v.value == *s)
                }
                (UiaPropertyId::ToggleState, UiaPropertyValue::ToggleState(st)) => {
                    elem.patterns.toggle.as_ref().is_some_and(|t| t.state == *st)
                }
                (UiaPropertyId::IsInvokePatternAvailable, UiaPropertyValue::Bool(b)) => {
                    elem.patterns.invoke.is_some() == *b
                }
                (UiaPropertyId::IsValuePatternAvailable, UiaPropertyValue::Bool(b)) => {
                    elem.patterns.value.is_some() == *b
                }
                (UiaPropertyId::IsTogglePatternAvailable, UiaPropertyValue::Bool(b)) => {
                    elem.patterns.toggle.is_some() == *b
                }
                (UiaPropertyId::IsSelectionPatternAvailable, UiaPropertyValue::Bool(b)) => {
                    elem.patterns.selection.is_some() == *b
                }
                (UiaPropertyId::IsScrollPatternAvailable, UiaPropertyValue::Bool(b)) => {
                    elem.patterns.scroll.is_some() == *b
                }
                _ => false,
            },
            Self::AndCondition(list) => list.iter().all(|c| c.matches(elem)),
            Self::OrCondition(list) => list.iter().any(|c| c.matches(elem)),
            Self::NotCondition(inner) => !inner.matches(elem),
        }
    }
}

/// Traversal scope for UIA search and event subscriptions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TreeScope {
    Element,
    Children,
    Descendants,
    Subtree,
}

/// Event delivered to UIA subscribers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UiaAutomationEvent {
    pub sequence: u64,
    pub event_id: u32,
    pub element_id: UiaElementId,
    pub property_id: Option<UiaPropertyId>,
    pub detail: String,
}

/// Event listener subscription registered on [`UiAutomationCore`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UiaEventSubscription {
    pub subscription_id: u64,
    pub event_id: u32,
    pub scope_root: UiaElementId,
    pub scope: TreeScope,
    pub delivered: Vec<UiaAutomationEvent>,
}

/// Errors returned by [`UiAutomationCore`] operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiaError {
    ElementNotFound(UiaElementId),
    PatternNotSupported(u32),
    ReadOnly,
    ElementDisabled,
    InvalidArgument(&'static str),
    SubscriptionNotFound(u64),
}

/// Parameters for creating a new [`UiaElement`].
#[derive(Debug, Clone)]
pub struct UiaElementSpec {
    pub control_type: UiaControlType,
    pub name: String,
    pub automation_id: String,
    pub class_name: String,
    pub help_text: String,
    pub hwnd: Option<Hwnd>,
    pub bounding_rect: UiaRect,
    pub is_enabled: bool,
    pub is_offscreen: bool,
    pub is_keyboard_focusable: bool,
    pub patterns: UiaPatterns,
}

impl UiaElementSpec {
    pub fn new(control_type: UiaControlType, name: impl Into<String>) -> Self {
        Self {
            control_type,
            name: name.into(),
            automation_id: String::new(),
            class_name: String::new(),
            help_text: String::new(),
            hwnd: None,
            bounding_rect: UiaRect::default(),
            is_enabled: true,
            is_offscreen: false,
            is_keyboard_focusable: true,
            patterns: UiaPatterns::default(),
        }
    }

    pub fn with_automation_id(mut self, id: impl Into<String>) -> Self {
        self.automation_id = id.into();
        self
    }

    pub fn with_hwnd(mut self, hwnd: Hwnd) -> Self {
        self.hwnd = Some(hwnd);
        self
    }

    pub fn with_rect(mut self, rect: UiaRect) -> Self {
        self.bounding_rect = rect;
        self
    }

    pub fn with_patterns(mut self, patterns: UiaPatterns) -> Self {
        self.patterns = patterns;
        self
    }
}

/// `uiautomationcore.dll` core tree, pattern, and event runtime.
#[derive(Debug, Clone)]
pub struct UiAutomationCore {
    root_id: UiaElementId,
    next_element_id: UiaElementId,
    next_subscription_id: u64,
    next_event_seq: u64,
    focused_id: Option<UiaElementId>,
    elements: BTreeMap<UiaElementId, UiaElement>,
    subscriptions: BTreeMap<u64, UiaEventSubscription>,
    event_log: Vec<UiaAutomationEvent>,
}

impl Default for UiAutomationCore {
    fn default() -> Self {
        Self::new()
    }
}

impl UiAutomationCore {
    pub fn new() -> Self {
        let root_id = 1;
        let root = UiaElement {
            id: root_id,
            parent: None,
            children: Vec::new(),
            hwnd: Some(0x0001_0000),
            control_type: UiaControlType::Pane,
            name: "Desktop".to_string(),
            automation_id: "DesktopRoot".to_string(),
            class_name: "#32769".to_string(),
            help_text: String::new(),
            bounding_rect: UiaRect::new(0.0, 0.0, 1920.0, 1080.0),
            is_enabled: true,
            is_offscreen: false,
            is_keyboard_focusable: false,
            has_keyboard_focus: false,
            patterns: UiaPatterns::default(),
        };
        let mut elements = BTreeMap::new();
        elements.insert(root_id, root);
        Self {
            root_id,
            next_element_id: 2,
            next_subscription_id: 1,
            next_event_seq: 1,
            focused_id: None,
            elements,
            subscriptions: BTreeMap::new(),
            event_log: Vec::new(),
        }
    }

    pub fn root_id(&self) -> UiaElementId {
        self.root_id
    }

    pub fn add_element(
        &mut self,
        parent_id: UiaElementId,
        spec: UiaElementSpec,
    ) -> Result<UiaElementId, UiaError> {
        if !self.elements.contains_key(&parent_id) {
            return Err(UiaError::ElementNotFound(parent_id));
        }
        let id = self.next_element_id;
        self.next_element_id += 1;
        let elem = UiaElement {
            id,
            parent: Some(parent_id),
            children: Vec::new(),
            hwnd: spec.hwnd,
            control_type: spec.control_type,
            name: spec.name,
            automation_id: spec.automation_id,
            class_name: spec.class_name,
            help_text: spec.help_text,
            bounding_rect: spec.bounding_rect,
            is_enabled: spec.is_enabled,
            is_offscreen: spec.is_offscreen,
            is_keyboard_focusable: spec.is_keyboard_focusable,
            has_keyboard_focus: false,
            patterns: spec.patterns,
        };
        self.elements.insert(id, elem);
        if let Some(parent) = self.elements.get_mut(&parent_id) {
            parent.children.push(id);
        }
        self.uia_raise_automation_event(parent_id, UIA_STRUCTURE_CHANGED_EVENT_ID, "ChildAdded")?;
        Ok(id)
    }

    pub fn remove_element(&mut self, id: UiaElementId) -> Result<(), UiaError> {
        if id == self.root_id {
            return Err(UiaError::InvalidArgument("cannot remove desktop root"));
        }
        let parent_id = self
            .elements
            .get(&id)
            .ok_or(UiaError::ElementNotFound(id))?
            .parent;

        // Collect the entire subtree iteratively so descendants are cleaned up.
        let mut stack = vec![id];
        let mut to_remove = Vec::new();
        while let Some(cur) = stack.pop() {
            to_remove.push(cur);
            if let Some(elem) = self.elements.get(&cur) {
                for &child in &elem.children {
                    stack.push(child);
                }
            }
        }
        for rem in to_remove {
            self.elements.remove(&rem);
            if self.focused_id == Some(rem) {
                self.focused_id = None;
            }
        }
        if let Some(pid) = parent_id {
            if let Some(parent) = self.elements.get_mut(&pid) {
                parent.children.retain(|&c| c != id);
            }
            let _ = self.uia_raise_automation_event(
                pid,
                UIA_STRUCTURE_CHANGED_EVENT_ID,
                "ChildRemoved",
            );
        }
        Ok(())
    }

    pub fn get_element(&self, id: UiaElementId) -> Option<&UiaElement> {
        self.elements.get(&id)
    }

    pub fn get_element_mut(&mut self, id: UiaElementId) -> Option<&mut UiaElement> {
        self.elements.get_mut(&id)
    }

    pub fn element_from_handle(&self, hwnd: Hwnd) -> Option<UiaElementId> {
        self.elements
            .values()
            .find(|e| e.hwnd == Some(hwnd))
            .map(|e| e.id)
    }

    /// Returns the deepest visible element whose bounding rect contains `(x, y)`.
    pub fn element_from_point(&self, x: f64, y: f64) -> Option<UiaElementId> {
        self.hit_test_recursive(self.root_id, x, y)
    }

    fn hit_test_recursive(&self, id: UiaElementId, x: f64, y: f64) -> Option<UiaElementId> {
        let elem = self.elements.get(&id)?;
        if elem.is_offscreen {
            return None;
        }
        // Check children in reverse order so top-most siblings win.
        for &child_id in elem.children.iter().rev() {
            if let Some(hit) = self.hit_test_recursive(child_id, x, y) {
                return Some(hit);
            }
        }
        if elem.bounding_rect.contains_point(x, y) {
            Some(id)
        } else {
            None
        }
    }

    fn collect_candidates(&self, root_id: UiaElementId, scope: TreeScope) -> Vec<UiaElementId> {
        let mut out = Vec::new();
        let Some(root) = self.elements.get(&root_id) else {
            return out;
        };
        match scope {
            TreeScope::Element => out.push(root_id),
            TreeScope::Children => out.extend_from_slice(&root.children),
            TreeScope::Descendants => {
                self.collect_descendants(root_id, &mut out);
            }
            TreeScope::Subtree => {
                out.push(root_id);
                self.collect_descendants(root_id, &mut out);
            }
        }
        out
    }

    fn collect_descendants(&self, id: UiaElementId, out: &mut Vec<UiaElementId>) {
        if let Some(elem) = self.elements.get(&id) {
            for &child in &elem.children {
                out.push(child);
                self.collect_descendants(child, out);
            }
        }
    }

    pub fn find_first(
        &self,
        root_id: UiaElementId,
        scope: TreeScope,
        condition: &UiaCondition,
    ) -> Option<UiaElementId> {
        for id in self.collect_candidates(root_id, scope) {
            if let Some(elem) = self.elements.get(&id)
                && condition.matches(elem)
            {
                return Some(id);
            }
        }
        None
    }

    pub fn find_all(
        &self,
        root_id: UiaElementId,
        scope: TreeScope,
        condition: &UiaCondition,
    ) -> Vec<UiaElementId> {
        let mut matches = Vec::new();
        for id in self.collect_candidates(root_id, scope) {
            if let Some(elem) = self.elements.get(&id)
                && condition.matches(elem)
            {
                matches.push(id);
            }
        }
        matches
    }

    pub fn set_focus(&mut self, id: UiaElementId) -> Result<(), UiaError> {
        let elem = self
            .elements
            .get(&id)
            .ok_or(UiaError::ElementNotFound(id))?;
        if !elem.is_enabled {
            return Err(UiaError::ElementDisabled);
        }
        if !elem.is_keyboard_focusable {
            return Err(UiaError::InvalidArgument("element is not focusable"));
        }
        if let Some(prev) = self.focused_id
            && let Some(prev_elem) = self.elements.get_mut(&prev)
        {
            prev_elem.has_keyboard_focus = false;
        }
        if let Some(elem) = self.elements.get_mut(&id) {
            elem.has_keyboard_focus = true;
        }
        self.focused_id = Some(id);
        self.uia_raise_automation_event(id, UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID, "FocusChanged")?;
        Ok(())
    }

    pub fn focused_element(&self) -> Option<UiaElementId> {
        self.focused_id
    }

    /// InvokePattern::Invoke
    pub fn invoke(&mut self, id: UiaElementId) -> Result<u64, UiaError> {
        let count = {
            let elem = self
                .elements
                .get_mut(&id)
                .ok_or(UiaError::ElementNotFound(id))?;
            if !elem.is_enabled {
                return Err(UiaError::ElementDisabled);
            }
            let pat = elem
                .patterns
                .invoke
                .as_mut()
                .ok_or(UiaError::PatternNotSupported(UIA_INVOKE_PATTERN_ID))?;
            pat.invoke_count += 1;
            pat.invoke_count
        };
        self.uia_raise_automation_event(id, UIA_INVOKED_EVENT_ID, "Invoked")?;
        Ok(count)
    }

    /// ValuePattern::SetValue
    pub fn set_value(
        &mut self,
        id: UiaElementId,
        new_value: impl Into<String>,
    ) -> Result<(), UiaError> {
        let val = new_value.into();
        {
            let elem = self
                .elements
                .get_mut(&id)
                .ok_or(UiaError::ElementNotFound(id))?;
            if !elem.is_enabled {
                return Err(UiaError::ElementDisabled);
            }
            let pat = elem
                .patterns
                .value
                .as_mut()
                .ok_or(UiaError::PatternNotSupported(UIA_VALUE_PATTERN_ID))?;
            if pat.is_read_only {
                return Err(UiaError::ReadOnly);
            }
            pat.value = val.clone();
        }
        self.raise_property_changed(id, UiaPropertyId::ValueValue, val)?;
        Ok(())
    }

    /// ValuePattern::CurrentValue
    pub fn get_value(&self, id: UiaElementId) -> Result<&str, UiaError> {
        let elem = self
            .elements
            .get(&id)
            .ok_or(UiaError::ElementNotFound(id))?;
        let pat = elem
            .patterns
            .value
            .as_ref()
            .ok_or(UiaError::PatternNotSupported(UIA_VALUE_PATTERN_ID))?;
        Ok(&pat.value)
    }

    /// TogglePattern::Toggle
    pub fn toggle(&mut self, id: UiaElementId) -> Result<ToggleState, UiaError> {
        let new_state = {
            let elem = self
                .elements
                .get_mut(&id)
                .ok_or(UiaError::ElementNotFound(id))?;
            if !elem.is_enabled {
                return Err(UiaError::ElementDisabled);
            }
            let pat = elem
                .patterns
                .toggle
                .as_mut()
                .ok_or(UiaError::PatternNotSupported(UIA_TOGGLE_PATTERN_ID))?;
            pat.state = pat.state.next();
            pat.state
        };
        let label = match new_state {
            ToggleState::Off => "Off",
            ToggleState::On => "On",
            ToggleState::Indeterminate => "Indeterminate",
        };
        self.raise_property_changed(id, UiaPropertyId::ToggleState, label)?;
        Ok(new_state)
    }

    /// SelectionPattern / SelectionItemPattern: selects `item_id` within `container_id`.
    pub fn select_item(
        &mut self,
        container_id: UiaElementId,
        item_id: UiaElementId,
    ) -> Result<(), UiaError> {
        if !self.elements.contains_key(&item_id) {
            return Err(UiaError::ElementNotFound(item_id));
        }
        let prev_selected = {
            let container = self
                .elements
                .get_mut(&container_id)
                .ok_or(UiaError::ElementNotFound(container_id))?;
            if !container.is_enabled {
                return Err(UiaError::ElementDisabled);
            }
            let sel = container
                .patterns
                .selection
                .as_mut()
                .ok_or(UiaError::PatternNotSupported(UIA_SELECTION_PATTERN_ID))?;
            let cleared = if !sel.can_select_multiple {
                let old = sel.selected_ids.clone();
                sel.selected_ids.clear();
                old
            } else {
                Vec::new()
            };
            if !sel.selected_ids.contains(&item_id) {
                sel.selected_ids.push(item_id);
            }
            cleared
        };

        for old_id in prev_selected {
            if old_id != item_id
                && let Some(old_elem) = self.elements.get_mut(&old_id)
                && let Some(item_pat) = old_elem.patterns.selection_item.as_mut()
            {
                item_pat.is_selected = false;
            }
        }
        if let Some(item_elem) = self.elements.get_mut(&item_id) {
            let item_pat = item_elem
                .patterns
                .selection_item
                .get_or_insert(SelectionItemPattern {
                    is_selected: false,
                    selection_container: Some(container_id),
                });
            item_pat.is_selected = true;
            item_pat.selection_container = Some(container_id);
        }
        self.uia_raise_automation_event(item_id, UIA_SELECTION_ITEM_SELECTED_EVENT_ID, "Selected")?;
        Ok(())
    }

    pub fn get_selection(&self, container_id: UiaElementId) -> Result<&[UiaElementId], UiaError> {
        let container = self
            .elements
            .get(&container_id)
            .ok_or(UiaError::ElementNotFound(container_id))?;
        let sel = container
            .patterns
            .selection
            .as_ref()
            .ok_or(UiaError::PatternNotSupported(UIA_SELECTION_PATTERN_ID))?;
        Ok(&sel.selected_ids)
    }

    /// ScrollPattern::Scroll
    pub fn scroll(
        &mut self,
        id: UiaElementId,
        horizontal: ScrollAmount,
        vertical: ScrollAmount,
    ) -> Result<(f64, f64), UiaError> {
        let elem = self
            .elements
            .get_mut(&id)
            .ok_or(UiaError::ElementNotFound(id))?;
        let pat = elem
            .patterns
            .scroll
            .as_mut()
            .ok_or(UiaError::PatternNotSupported(UIA_SCROLL_PATTERN_ID))?;
        let step = |amt: ScrollAmount| -> f64 {
            match amt {
                ScrollAmount::LargeDecrement => -25.0,
                ScrollAmount::SmallDecrement => -5.0,
                ScrollAmount::NoAmount => 0.0,
                ScrollAmount::SmallIncrement => 5.0,
                ScrollAmount::LargeIncrement => 25.0,
            }
        };
        if pat.horizontally_scrollable {
            pat.horizontal_percent = (pat.horizontal_percent + step(horizontal)).clamp(0.0, 100.0);
        }
        if pat.vertically_scrollable {
            pat.vertical_percent = (pat.vertical_percent + step(vertical)).clamp(0.0, 100.0);
        }
        Ok((pat.horizontal_percent, pat.vertical_percent))
    }

    /// ScrollPattern::SetScrollPercent
    pub fn set_scroll_percent(
        &mut self,
        id: UiaElementId,
        horizontal: Option<f64>,
        vertical: Option<f64>,
    ) -> Result<(f64, f64), UiaError> {
        let elem = self
            .elements
            .get_mut(&id)
            .ok_or(UiaError::ElementNotFound(id))?;
        let pat = elem
            .patterns
            .scroll
            .as_mut()
            .ok_or(UiaError::PatternNotSupported(UIA_SCROLL_PATTERN_ID))?;
        if let Some(h) = horizontal
            && pat.horizontally_scrollable
        {
            pat.horizontal_percent = h.clamp(0.0, 100.0);
        }
        if let Some(v) = vertical
            && pat.vertically_scrollable
        {
            pat.vertical_percent = v.clamp(0.0, 100.0);
        }
        Ok((pat.horizontal_percent, pat.vertical_percent))
    }

    /// Registers an event listener for `event_id` scoped to `scope_root` and `scope`.
    pub fn add_automation_event_handler(
        &mut self,
        event_id: u32,
        scope_root: UiaElementId,
        scope: TreeScope,
    ) -> Result<u64, UiaError> {
        if !self.elements.contains_key(&scope_root) {
            return Err(UiaError::ElementNotFound(scope_root));
        }
        let sub_id = self.next_subscription_id;
        self.next_subscription_id += 1;
        self.subscriptions.insert(
            sub_id,
            UiaEventSubscription {
                subscription_id: sub_id,
                event_id,
                scope_root,
                scope,
                delivered: Vec::new(),
            },
        );
        Ok(sub_id)
    }

    pub fn remove_automation_event_handler(&mut self, subscription_id: u64) -> Result<(), UiaError> {
        self.subscriptions
            .remove(&subscription_id)
            .map(|_| ())
            .ok_or(UiaError::SubscriptionNotFound(subscription_id))
    }

    /// `UiaRaiseAutomationEvent`: dispatches an automation event to matching listeners.
    pub fn uia_raise_automation_event(
        &mut self,
        element_id: UiaElementId,
        event_id: u32,
        detail: impl Into<String>,
    ) -> Result<UiaAutomationEvent, UiaError> {
        self.dispatch_event(element_id, event_id, None, detail.into())
    }

    fn raise_property_changed(
        &mut self,
        element_id: UiaElementId,
        property_id: UiaPropertyId,
        detail: impl Into<String>,
    ) -> Result<UiaAutomationEvent, UiaError> {
        self.dispatch_event(
            element_id,
            UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID,
            Some(property_id),
            detail.into(),
        )
    }

    fn dispatch_event(
        &mut self,
        element_id: UiaElementId,
        event_id: u32,
        property_id: Option<UiaPropertyId>,
        detail: String,
    ) -> Result<UiaAutomationEvent, UiaError> {
        if !self.elements.contains_key(&element_id) {
            return Err(UiaError::ElementNotFound(element_id));
        }
        let event = UiaAutomationEvent {
            sequence: self.next_event_seq,
            event_id,
            element_id,
            property_id,
            detail,
        };
        self.next_event_seq += 1;
        self.event_log.push(event.clone());

        let matching_subs: Vec<u64> = self
            .subscriptions
            .values()
            .filter(|sub| {
                sub.event_id == event_id
                    && self.is_in_scope(sub.scope_root, sub.scope, element_id)
            })
            .map(|sub| sub.subscription_id)
            .collect();

        for sub_id in matching_subs {
            if let Some(sub) = self.subscriptions.get_mut(&sub_id) {
                sub.delivered.push(event.clone());
            }
        }
        Ok(event)
    }

    fn is_in_scope(
        &self,
        scope_root: UiaElementId,
        scope: TreeScope,
        target: UiaElementId,
    ) -> bool {
        match scope {
            TreeScope::Element => target == scope_root,
            TreeScope::Children => self
                .elements
                .get(&target)
                .is_some_and(|e| e.parent == Some(scope_root)),
            TreeScope::Descendants => target != scope_root && self.is_ancestor(scope_root, target),
            TreeScope::Subtree => target == scope_root || self.is_ancestor(scope_root, target),
        }
    }

    fn is_ancestor(&self, ancestor: UiaElementId, mut node: UiaElementId) -> bool {
        while let Some(elem) = self.elements.get(&node) {
            match elem.parent {
                Some(p) if p == ancestor => return true,
                Some(p) => node = p,
                None => return false,
            }
        }
        false
    }

    pub fn take_events(&mut self, subscription_id: u64) -> Result<Vec<UiaAutomationEvent>, UiaError> {
        let sub = self
            .subscriptions
            .get_mut(&subscription_id)
            .ok_or(UiaError::SubscriptionNotFound(subscription_id))?;
        Ok(std::mem::take(&mut sub.delivered))
    }

    pub fn event_log(&self) -> &[UiaAutomationEvent] {
        &self.event_log
    }
}

/// Integer screen rectangle used by MSAA `IAccessible::accLocation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MsaaRect {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

impl MsaaRect {
    pub const fn new(left: i32, top: i32, width: i32, height: i32) -> Self {
        Self {
            left,
            top,
            width,
            height,
        }
    }

    pub const fn contains_point(self, x: i32, y: i32) -> bool {
        self.width > 0
            && self.height > 0
            && x >= self.left
            && x < self.left.saturating_add(self.width)
            && y >= self.top
            && y < self.top.saturating_add(self.height)
    }
}

/// MSAA `IAccessible` node stored in [`OleAcc`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessibleNode {
    pub id: AccessibleId,
    pub hwnd: Option<Hwnd>,
    pub object_id: i32,
    pub parent: Option<AccessibleId>,
    pub children: Vec<AccessibleId>,
    pub name: String,
    pub role: u32,
    pub state: u32,
    pub value: String,
    pub description: String,
    pub default_action: String,
    pub location: MsaaRect,
    pub default_action_count: u64,
}

/// Parameters for registering a new MSAA `IAccessible` node.
#[derive(Debug, Clone)]
pub struct AccessibleNodeSpec {
    pub hwnd: Option<Hwnd>,
    pub object_id: i32,
    pub name: String,
    pub role: u32,
    pub state: u32,
    pub value: String,
    pub description: String,
    pub default_action: String,
    pub location: MsaaRect,
}

impl AccessibleNodeSpec {
    pub fn new(name: impl Into<String>, role: u32) -> Self {
        Self {
            hwnd: None,
            object_id: OBJID_CLIENT,
            name: name.into(),
            role,
            state: STATE_SYSTEM_FOCUSABLE,
            value: String::new(),
            description: String::new(),
            default_action: String::new(),
            location: MsaaRect::default(),
        }
    }

    pub fn with_hwnd(mut self, hwnd: Hwnd, object_id: i32) -> Self {
        self.hwnd = Some(hwnd);
        self.object_id = object_id;
        self
    }

    pub fn with_location(mut self, location: MsaaRect) -> Self {
        self.location = location;
        self
    }

    pub fn with_default_action(mut self, action: impl Into<String>) -> Self {
        self.default_action = action.into();
        self
    }
}

/// Errors returned by [`OleAcc`] MSAA calls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MsaaError {
    NotFound(AccessibleId),
    Unavailable,
    ReadOnly,
    NoDefaultAction,
}

/// `oleacc.dll` Microsoft Active Accessibility (`IAccessible`) table.
#[derive(Debug, Clone, Default)]
pub struct OleAcc {
    next_id: AccessibleId,
    nodes: BTreeMap<AccessibleId, AccessibleNode>,
    action_log: Vec<(AccessibleId, String)>,
}

impl OleAcc {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            nodes: BTreeMap::new(),
            action_log: Vec::new(),
        }
    }

    pub fn register_node(
        &mut self,
        parent: Option<AccessibleId>,
        spec: AccessibleNodeSpec,
    ) -> Result<AccessibleId, MsaaError> {
        if let Some(pid) = parent
            && !self.nodes.contains_key(&pid)
        {
            return Err(MsaaError::NotFound(pid));
        }
        let id = self.next_id;
        self.next_id += 1;
        let node = AccessibleNode {
            id,
            hwnd: spec.hwnd,
            object_id: spec.object_id,
            parent,
            children: Vec::new(),
            name: spec.name,
            role: spec.role,
            state: spec.state,
            value: spec.value,
            description: spec.description,
            default_action: spec.default_action,
            location: spec.location,
            default_action_count: 0,
        };
        self.nodes.insert(id, node);
        if let Some(pid) = parent
            && let Some(pnode) = self.nodes.get_mut(&pid)
        {
            pnode.children.push(id);
        }
        Ok(id)
    }

    pub fn get_node(&self, id: AccessibleId) -> Option<&AccessibleNode> {
        self.nodes.get(&id)
    }

    pub fn get_node_mut(&mut self, id: AccessibleId) -> Option<&mut AccessibleNode> {
        self.nodes.get_mut(&id)
    }

    pub fn acc_name(&self, id: AccessibleId) -> Result<&str, MsaaError> {
        self.nodes
            .get(&id)
            .map(|n| n.name.as_str())
            .ok_or(MsaaError::NotFound(id))
    }

    pub fn set_acc_name(&mut self, id: AccessibleId, name: impl Into<String>) -> Result<(), MsaaError> {
        let node = self.nodes.get_mut(&id).ok_or(MsaaError::NotFound(id))?;
        node.name = name.into();
        Ok(())
    }

    pub fn acc_role(&self, id: AccessibleId) -> Result<u32, MsaaError> {
        self.nodes
            .get(&id)
            .map(|n| n.role)
            .ok_or(MsaaError::NotFound(id))
    }

    pub fn acc_state(&self, id: AccessibleId) -> Result<u32, MsaaError> {
        self.nodes
            .get(&id)
            .map(|n| n.state)
            .ok_or(MsaaError::NotFound(id))
    }

    pub fn set_acc_state(&mut self, id: AccessibleId, state: u32) -> Result<(), MsaaError> {
        let node = self.nodes.get_mut(&id).ok_or(MsaaError::NotFound(id))?;
        node.state = state;
        Ok(())
    }

    pub fn acc_value(&self, id: AccessibleId) -> Result<&str, MsaaError> {
        self.nodes
            .get(&id)
            .map(|n| n.value.as_str())
            .ok_or(MsaaError::NotFound(id))
    }

    pub fn set_acc_value(
        &mut self,
        id: AccessibleId,
        value: impl Into<String>,
    ) -> Result<(), MsaaError> {
        let node = self.nodes.get_mut(&id).ok_or(MsaaError::NotFound(id))?;
        if (node.state & STATE_SYSTEM_UNAVAILABLE) != 0 {
            return Err(MsaaError::Unavailable);
        }
        if (node.state & STATE_SYSTEM_READONLY) != 0 {
            return Err(MsaaError::ReadOnly);
        }
        node.value = value.into();
        Ok(())
    }

    pub fn acc_location(&self, id: AccessibleId) -> Result<MsaaRect, MsaaError> {
        self.nodes
            .get(&id)
            .map(|n| n.location)
            .ok_or(MsaaError::NotFound(id))
    }

    /// `IAccessible::accDoDefaultAction`.
    pub fn acc_do_default_action(&mut self, id: AccessibleId) -> Result<u64, MsaaError> {
        let (count, action) = {
            let node = self.nodes.get_mut(&id).ok_or(MsaaError::NotFound(id))?;
            if (node.state & STATE_SYSTEM_UNAVAILABLE) != 0 {
                return Err(MsaaError::Unavailable);
            }
            if node.default_action.is_empty() {
                return Err(MsaaError::NoDefaultAction);
            }
            if node.role == ROLE_SYSTEM_CHECKBUTTON {
                node.state ^= STATE_SYSTEM_CHECKED;
            }
            node.default_action_count += 1;
            (node.default_action_count, node.default_action.clone())
        };
        self.action_log.push((id, action));
        Ok(count)
    }

    /// `AccessibleObjectFromWindow`: looks up the MSAA node bound to `(hwnd, object_id)`.
    pub fn accessible_object_from_window(
        &self,
        hwnd: Hwnd,
        object_id: i32,
    ) -> Option<AccessibleId> {
        self.nodes
            .values()
            .find(|n| n.hwnd == Some(hwnd) && n.object_id == object_id)
            .map(|n| n.id)
    }

    /// `AccessibleObjectFromPoint`: returns the deepest visible MSAA node at `(x, y)`.
    pub fn accessible_object_from_point(&self, x: i32, y: i32) -> Option<AccessibleId> {
        let roots: Vec<AccessibleId> = self
            .nodes
            .values()
            .filter(|n| n.parent.is_none())
            .map(|n| n.id)
            .collect();
        for root_id in roots.into_iter().rev() {
            if let Some(hit) = self.hit_test_node(root_id, x, y) {
                return Some(hit);
            }
        }
        None
    }

    fn hit_test_node(&self, id: AccessibleId, x: i32, y: i32) -> Option<AccessibleId> {
        let node = self.nodes.get(&id)?;
        if (node.state & (STATE_SYSTEM_INVISIBLE | STATE_SYSTEM_OFFSCREEN)) != 0 {
            return None;
        }
        for &child in node.children.iter().rev() {
            if let Some(hit) = self.hit_test_node(child, x, y) {
                return Some(hit);
            }
        }
        if node.location.contains_point(x, y) {
            Some(id)
        } else {
            None
        }
    }

    pub fn action_log(&self) -> &[(AccessibleId, String)] {
        &self.action_log
    }

    /// Mirrors a UIA element subtree into MSAA `IAccessible` nodes.
    pub fn import_from_uia(
        &mut self,
        uia: &UiAutomationCore,
        uia_root_id: UiaElementId,
    ) -> Result<AccessibleId, MsaaError> {
        self.import_uia_recursive(uia, uia_root_id, None)
    }

    fn import_uia_recursive(
        &mut self,
        uia: &UiAutomationCore,
        uia_id: UiaElementId,
        parent: Option<AccessibleId>,
    ) -> Result<AccessibleId, MsaaError> {
        let elem = uia.get_element(uia_id).ok_or(MsaaError::NotFound(uia_id))?;
        let mut state = STATE_SYSTEM_NORMAL;
        if !elem.is_enabled {
            state |= STATE_SYSTEM_UNAVAILABLE;
        }
        if elem.is_offscreen {
            state |= STATE_SYSTEM_OFFSCREEN;
        }
        if elem.is_keyboard_focusable {
            state |= STATE_SYSTEM_FOCUSABLE;
        }
        if elem.has_keyboard_focus {
            state |= STATE_SYSTEM_FOCUSED;
        }
        if let Some(toggle) = elem.patterns.toggle {
            match toggle.state {
                ToggleState::On => state |= STATE_SYSTEM_CHECKED,
                ToggleState::Indeterminate => state |= STATE_SYSTEM_MIXED,
                ToggleState::Off => {}
            }
        }
        if let Some(val) = &elem.patterns.value
            && val.is_read_only
        {
            state |= STATE_SYSTEM_READONLY;
        }

        let default_action = if elem.patterns.invoke.is_some() {
            "Press".to_string()
        } else if elem.patterns.toggle.is_some() {
            "Toggle".to_string()
        } else {
            String::new()
        };

        let spec = AccessibleNodeSpec {
            hwnd: elem.hwnd,
            object_id: OBJID_CLIENT,
            name: elem.name.clone(),
            role: elem.control_type.to_msaa_role(),
            state,
            value: elem
                .patterns
                .value
                .as_ref()
                .map(|v| v.value.clone())
                .unwrap_or_default(),
            description: elem.help_text.clone(),
            default_action,
            location: MsaaRect::new(
                elem.bounding_rect.left as i32,
                elem.bounding_rect.top as i32,
                elem.bounding_rect.width as i32,
                elem.bounding_rect.height as i32,
            ),
        };
        let acc_id = self.register_node(parent, spec)?;
        for &child_uia in &elem.children {
            self.import_uia_recursive(uia, child_uia, Some(acc_id))?;
        }
        Ok(acc_id)
    }

    /// `GetRoleTextW` string lookup.
    pub const fn role_text(role: u32) -> &'static str {
        match role {
            ROLE_SYSTEM_TITLEBAR => "title bar",
            ROLE_SYSTEM_MENUBAR => "menu bar",
            ROLE_SYSTEM_SCROLLBAR => "scroll bar",
            ROLE_SYSTEM_WINDOW => "window",
            ROLE_SYSTEM_CLIENT => "client",
            ROLE_SYSTEM_MENUPOPUP => "menu popup",
            ROLE_SYSTEM_MENUITEM => "menu item",
            ROLE_SYSTEM_DIALOG => "dialog",
            ROLE_SYSTEM_TOOLBAR => "tool bar",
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
            ROLE_SYSTEM_SLIDER => "slider",
            ROLE_SYSTEM_PAGETABLIST => "page tab list",
            _ => "unknown",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uia_tree_conditions_and_patterns() {
        let mut uia = UiAutomationCore::new();
        let root = uia.root_id();

        let win = uia
            .add_element(
                root,
                UiaElementSpec::new(UiaControlType::Window, "Notepad")
                    .with_automation_id("MainWindow")
                    .with_hwnd(0x2001)
                    .with_rect(UiaRect::new(100.0, 100.0, 800.0, 600.0)),
            )
            .unwrap();

        let btn_ok = uia
            .add_element(
                win,
                UiaElementSpec::new(UiaControlType::Button, "Save")
                    .with_automation_id("BtnSave")
                    .with_rect(UiaRect::new(120.0, 140.0, 80.0, 30.0))
                    .with_patterns(UiaPatterns {
                        invoke: Some(InvokePattern::default()),
                        ..UiaPatterns::default()
                    }),
            )
            .unwrap();

        let edit = uia
            .add_element(
                win,
                UiaElementSpec::new(UiaControlType::Edit, "Document")
                    .with_automation_id("DocEdit")
                    .with_rect(UiaRect::new(120.0, 180.0, 600.0, 400.0))
                    .with_patterns(UiaPatterns {
                        value: Some(ValuePattern {
                            value: "Initial".to_string(),
                            is_read_only: false,
                        }),
                        scroll: Some(ScrollPattern::default()),
                        ..UiaPatterns::default()
                    }),
            )
            .unwrap();

        let chk = uia
            .add_element(
                win,
                UiaElementSpec::new(UiaControlType::CheckBox, "Word Wrap")
                    .with_automation_id("ChkWrap")
                    .with_patterns(UiaPatterns {
                        toggle: Some(TogglePattern::default()),
                        ..UiaPatterns::default()
                    }),
            )
            .unwrap();

        let list = uia
            .add_element(
                win,
                UiaElementSpec::new(UiaControlType::List, "Recent Files")
                    .with_patterns(UiaPatterns {
                        selection: Some(SelectionPattern {
                            can_select_multiple: false,
                            is_selection_required: false,
                            selected_ids: Vec::new(),
                        }),
                        ..UiaPatterns::default()
                    }),
            )
            .unwrap();
        let item_a = uia
            .add_element(list, UiaElementSpec::new(UiaControlType::ListItem, "a.txt"))
            .unwrap();
        let item_b = uia
            .add_element(list, UiaElementSpec::new(UiaControlType::ListItem, "b.txt"))
            .unwrap();

        // Composable condition queries.
        let cond = UiaCondition::and(vec![
            UiaCondition::property(
                UiaPropertyId::ControlType,
                UiaPropertyValue::ControlType(UiaControlType::Button),
            ),
            UiaCondition::property(
                UiaPropertyId::Name,
                UiaPropertyValue::Text("Save".to_string()),
            ),
        ]);
        assert_eq!(uia.find_first(root, TreeScope::Subtree, &cond), Some(btn_ok));
        assert_eq!(uia.find_first(root, TreeScope::Children, &cond), None);

        let or_cond = UiaCondition::or(vec![
            UiaCondition::property(
                UiaPropertyId::AutomationId,
                UiaPropertyValue::Text("BtnSave".to_string()),
            ),
            UiaCondition::property(
                UiaPropertyId::AutomationId,
                UiaPropertyValue::Text("ChkWrap".to_string()),
            ),
        ]);
        assert_eq!(
            uia.find_all(win, TreeScope::Children, &or_cond),
            vec![btn_ok, chk]
        );

        let not_btn = UiaCondition::and(vec![
            UiaCondition::property(UiaPropertyId::IsEnabled, UiaPropertyValue::Bool(true)),
            UiaCondition::negate(UiaCondition::property(
                UiaPropertyId::ControlType,
                UiaPropertyValue::ControlType(UiaControlType::Button),
            )),
        ]);
        let non_buttons = uia.find_all(win, TreeScope::Children, &not_btn);
        assert!(!non_buttons.contains(&btn_ok));
        assert!(non_buttons.contains(&edit));

        // Events and pattern actions.
        let sub_invoke = uia
            .add_automation_event_handler(UIA_INVOKED_EVENT_ID, win, TreeScope::Subtree)
            .unwrap();
        assert_eq!(uia.invoke(btn_ok).unwrap(), 1);
        let events = uia.take_events(sub_invoke).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].element_id, btn_ok);

        uia.set_value(edit, "Hello vibeOS").unwrap();
        assert_eq!(uia.get_value(edit).unwrap(), "Hello vibeOS");

        assert_eq!(uia.toggle(chk).unwrap(), ToggleState::On);
        assert_eq!(uia.toggle(chk).unwrap(), ToggleState::Off);

        uia.select_item(list, item_a).unwrap();
        assert_eq!(uia.get_selection(list).unwrap(), &[item_a]);
        uia.select_item(list, item_b).unwrap();
        assert_eq!(uia.get_selection(list).unwrap(), &[item_b]);

        let (_, v) = uia
            .scroll(edit, ScrollAmount::NoAmount, ScrollAmount::LargeIncrement)
            .unwrap();
        assert!((v - 25.0).abs() < 1e-6);

        assert_eq!(uia.element_from_handle(0x2001), Some(win));
        assert_eq!(uia.element_from_point(150.0, 150.0), Some(btn_ok));
    }

    #[test]
    fn oleacc_msaa_queries_and_default_action() {
        let mut ole = OleAcc::new();
        let win = ole
            .register_node(
                None,
                AccessibleNodeSpec::new("Settings", ROLE_SYSTEM_WINDOW)
                    .with_hwnd(0x4001, OBJID_WINDOW)
                    .with_location(MsaaRect::new(0, 0, 640, 480)),
            )
            .unwrap();
        let chk = ole
            .register_node(
                Some(win),
                AccessibleNodeSpec::new("High Contrast", ROLE_SYSTEM_CHECKBUTTON)
                    .with_hwnd(0x4002, OBJID_CLIENT)
                    .with_location(MsaaRect::new(20, 40, 150, 24))
                    .with_default_action("Check"),
            )
            .unwrap();

        assert_eq!(
            ole.accessible_object_from_window(0x4001, OBJID_WINDOW),
            Some(win)
        );
        assert_eq!(ole.accessible_object_from_point(30, 50), Some(chk));
        assert_eq!(ole.acc_name(chk).unwrap(), "High Contrast");
        assert_eq!(ole.acc_role(chk).unwrap(), ROLE_SYSTEM_CHECKBUTTON);
        assert_eq!(OleAcc::role_text(ROLE_SYSTEM_CHECKBUTTON), "check box");

        assert_eq!(ole.acc_do_default_action(chk).unwrap(), 1);
        assert_ne!(ole.acc_state(chk).unwrap() & STATE_SYSTEM_CHECKED, 0);
        assert_eq!(ole.acc_do_default_action(chk).unwrap(), 2);
        assert_eq!(ole.acc_state(chk).unwrap() & STATE_SYSTEM_CHECKED, 0);
    }
}
