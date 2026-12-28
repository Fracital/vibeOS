/*
 * Modern Windows uiautomationcore.dll core ported to standalone C for
 * wasm32-freestanding.
 *
 * Specification origins (Windows UI Automation SDK headers):
 *   - UIAutomationCore.h:
 *       TreeScope enum, StructureChangeType enum, UIA_E_* error HRESULTs,
 *       node/tree navigation and event raising contracts.
 *   - UIAutomationClient.h:
 *       UIA_ControlTypeIds (50000..50040), UIA_PatternIds (10000..10034),
 *       UIA_PropertyIds (30000..30046 and selected modern IDs),
 *       UIA_EventIds (20000..20022).
 *   - winerror.h:
 *       S_OK, S_FALSE, E_FAIL, E_INVALIDARG, E_OUTOFMEMORY, E_POINTER,
 *       E_NOINTERFACE, E_NOTIMPL.
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef uint32_t HRESULT;

/* ---- Standard and UIA HRESULT codes (winerror.h, UIAutomationCore.h) ---- */

#define S_OK                                 0x00000000u
#define S_FALSE                              0x00000001u
#define E_NOTIMPL                            0x80004001u
#define E_NOINTERFACE                        0x80004002u
#define E_POINTER                            0x80004003u
#define E_FAIL                               0x80004005u
#define E_OUTOFMEMORY                        0x8007000Eu
#define E_INVALIDARG                         0x80070057u

#define UIA_E_ELEMENTNOTENABLED              0x80040200u
#define UIA_E_ELEMENTNOTAVAILABLE            0x80040201u
#define UIA_E_NOCLICKABLEPOINT               0x80040202u
#define UIA_E_PROXYASSEMBLYNOTLOADED         0x80040203u
#define UIA_E_NOTSUPPORTED                   0x80040204u
#define UIA_E_TIMEOUT                        0x80131505u
#define UIA_E_INVALIDOPERATION               0x80131509u

/* ---- TreeScope flags (UIAutomationCore.h) ---- */

#define UIA_TREESCOPE_NONE                   0x00u
#define UIA_TREESCOPE_ELEMENT                0x01u
#define UIA_TREESCOPE_CHILDREN               0x02u
#define UIA_TREESCOPE_DESCENDANTS            0x04u
#define UIA_TREESCOPE_PARENT                 0x08u
#define UIA_TREESCOPE_ANCESTORS              0x10u
#define UIA_TREESCOPE_SUBTREE                (UIA_TREESCOPE_ELEMENT | UIA_TREESCOPE_CHILDREN | UIA_TREESCOPE_DESCENDANTS)

/* ---- StructureChangeType (UIAutomationCore.h) ---- */

#define UIA_STRUCTURE_CHILD_ADDED            0u
#define UIA_STRUCTURE_CHILD_REMOVED          1u
#define UIA_STRUCTURE_CHILDREN_INVALIDATED   2u
#define UIA_STRUCTURE_CHILDREN_BULK_ADDED    3u
#define UIA_STRUCTURE_CHILDREN_BULK_REMOVED  4u
#define UIA_STRUCTURE_CHILDREN_REORDERED     5u

/* ---- UIA_ControlTypeIds (UIAutomationClient.h) ---- */

#define UIA_BUTTON_CONTROL_TYPE_ID           50000u
#define UIA_CALENDAR_CONTROL_TYPE_ID         50001u
#define UIA_CHECKBOX_CONTROL_TYPE_ID         50002u
#define UIA_COMBOBOX_CONTROL_TYPE_ID         50003u
#define UIA_EDIT_CONTROL_TYPE_ID             50004u
#define UIA_HYPERLINK_CONTROL_TYPE_ID        50005u
#define UIA_IMAGE_CONTROL_TYPE_ID            50006u
#define UIA_LISTITEM_CONTROL_TYPE_ID         50007u
#define UIA_LIST_CONTROL_TYPE_ID             50008u
#define UIA_MENU_CONTROL_TYPE_ID             50009u
#define UIA_MENUBAR_CONTROL_TYPE_ID          50010u
#define UIA_MENUITEM_CONTROL_TYPE_ID         50011u
#define UIA_PROGRESSBAR_CONTROL_TYPE_ID      50012u
#define UIA_RADIOBUTTON_CONTROL_TYPE_ID      50013u
#define UIA_SCROLLBAR_CONTROL_TYPE_ID        50014u
#define UIA_SLIDER_CONTROL_TYPE_ID           50015u
#define UIA_SPINNER_CONTROL_TYPE_ID          50016u
#define UIA_STATUSBAR_CONTROL_TYPE_ID        50017u
#define UIA_TAB_CONTROL_TYPE_ID              50018u
#define UIA_TABITEM_CONTROL_TYPE_ID          50019u
#define UIA_TEXT_CONTROL_TYPE_ID             50020u
#define UIA_TOOLBAR_CONTROL_TYPE_ID          50021u
#define UIA_TOOLTIP_CONTROL_TYPE_ID          50022u
#define UIA_TREE_CONTROL_TYPE_ID             50023u
#define UIA_TREEITEM_CONTROL_TYPE_ID         50024u
#define UIA_CUSTOM_CONTROL_TYPE_ID           50025u
#define UIA_GROUP_CONTROL_TYPE_ID            50026u
#define UIA_THUMB_CONTROL_TYPE_ID            50027u
#define UIA_DATAGRID_CONTROL_TYPE_ID         50028u
#define UIA_DATAITEM_CONTROL_TYPE_ID         50029u
#define UIA_DOCUMENT_CONTROL_TYPE_ID         50030u
#define UIA_SPLITBUTTON_CONTROL_TYPE_ID      50031u
#define UIA_WINDOW_CONTROL_TYPE_ID           50032u
#define UIA_PANE_CONTROL_TYPE_ID             50033u
#define UIA_HEADER_CONTROL_TYPE_ID           50034u
#define UIA_HEADERITEM_CONTROL_TYPE_ID       50035u
#define UIA_TABLE_CONTROL_TYPE_ID            50036u
#define UIA_TITLEBAR_CONTROL_TYPE_ID         50037u
#define UIA_SEPARATOR_CONTROL_TYPE_ID        50038u
#define UIA_SEMANTICZOOM_CONTROL_TYPE_ID     50039u
#define UIA_APPBAR_CONTROL_TYPE_ID           50040u

/* ---- UIA_PatternIds (UIAutomationClient.h) ---- */

#define UIA_INVOKE_PATTERN_ID                10000u
#define UIA_SELECTION_PATTERN_ID             10001u
#define UIA_VALUE_PATTERN_ID                 10002u
#define UIA_RANGEVALUE_PATTERN_ID            10003u
#define UIA_SCROLL_PATTERN_ID                10004u
#define UIA_EXPANDCOLLAPSE_PATTERN_ID        10005u
#define UIA_GRID_PATTERN_ID                  10006u
#define UIA_GRIDITEM_PATTERN_ID              10007u
#define UIA_MULTIPLEVIEW_PATTERN_ID          10008u
#define UIA_WINDOW_PATTERN_ID                10009u
#define UIA_SELECTIONITEM_PATTERN_ID         10010u
#define UIA_DOCK_PATTERN_ID                  10011u
#define UIA_TABLE_PATTERN_ID                 10012u
#define UIA_TABLEITEM_PATTERN_ID             10013u
#define UIA_TEXT_PATTERN_ID                  10014u
#define UIA_TOGGLE_PATTERN_ID                10015u
#define UIA_TRANSFORM_PATTERN_ID             10016u
#define UIA_SCROLLITEM_PATTERN_ID            10017u
#define UIA_LEGACYIACCESSIBLE_PATTERN_ID     10018u
#define UIA_ITEMCONTAINER_PATTERN_ID         10019u
#define UIA_VIRTUALIZEDITEM_PATTERN_ID       10020u
#define UIA_SYNCHRONIZEDINPUT_PATTERN_ID     10021u
#define UIA_OBJECTMODEL_PATTERN_ID           10022u
#define UIA_ANNOTATION_PATTERN_ID            10023u
#define UIA_TEXT_PATTERN2_ID                 10024u
#define UIA_STYLES_PATTERN_ID                10025u
#define UIA_SPREADSHEET_PATTERN_ID           10026u
#define UIA_SPREADSHEETITEM_PATTERN_ID       10027u
#define UIA_TRANSFORM_PATTERN2_ID            10028u
#define UIA_TEXTCHILD_PATTERN_ID             10029u
#define UIA_DRAG_PATTERN_ID                  10030u
#define UIA_DROPTARGET_PATTERN_ID            10031u
#define UIA_TEXTEDIT_PATTERN_ID              10032u
#define UIA_CUSTOMNAVIGATION_PATTERN_ID      10033u
#define UIA_SELECTION_PATTERN2_ID            10034u

/* ---- UIA_PropertyIds (UIAutomationClient.h) ---- */

#define UIA_RUNTIME_ID_PROPERTY_ID           30000u
#define UIA_BOUNDING_RECTANGLE_PROPERTY_ID   30001u
#define UIA_PROCESS_ID_PROPERTY_ID           30002u
#define UIA_CONTROL_TYPE_PROPERTY_ID         30003u
#define UIA_LOCALIZED_CONTROL_TYPE_PROP_ID   30004u
#define UIA_NAME_PROPERTY_ID                 30005u
#define UIA_ACCELERATOR_KEY_PROPERTY_ID      30006u
#define UIA_ACCESS_KEY_PROPERTY_ID           30007u
#define UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID   30008u
#define UIA_IS_KEYBOARD_FOCUSABLE_PROP_ID    30009u
#define UIA_IS_ENABLED_PROPERTY_ID           30010u
#define UIA_AUTOMATION_ID_PROPERTY_ID        30011u
#define UIA_CLASS_NAME_PROPERTY_ID           30012u
#define UIA_HELP_TEXT_PROPERTY_ID            30013u
#define UIA_CLICKABLE_POINT_PROPERTY_ID      30014u
#define UIA_CULTURE_PROPERTY_ID              30015u
#define UIA_IS_CONTROL_ELEMENT_PROPERTY_ID   30016u
#define UIA_IS_CONTENT_ELEMENT_PROPERTY_ID   30017u
#define UIA_LABELED_BY_PROPERTY_ID           30018u
#define UIA_IS_PASSWORD_PROPERTY_ID          30019u
#define UIA_NATIVE_WINDOW_HANDLE_PROP_ID     30020u
#define UIA_ITEM_TYPE_PROPERTY_ID            30021u
#define UIA_IS_OFFSCREEN_PROPERTY_ID         30022u
#define UIA_ORIENTATION_PROPERTY_ID          30023u
#define UIA_FRAMEWORK_ID_PROPERTY_ID         30024u
#define UIA_IS_REQUIRED_FOR_FORM_PROP_ID     30025u
#define UIA_ITEM_STATUS_PROPERTY_ID          30026u
#define UIA_IS_DOCK_PATTERN_AVAIL_PROP_ID    30027u
#define UIA_IS_EXPANDCOLLAPSE_AVAIL_PROP_ID  30028u
#define UIA_IS_GRIDITEM_AVAIL_PROP_ID        30029u
#define UIA_IS_GRID_PATTERN_AVAIL_PROP_ID    30030u
#define UIA_IS_INVOKE_PATTERN_AVAIL_PROP_ID  30031u
#define UIA_IS_MULTIPLEVIEW_AVAIL_PROP_ID    30032u
#define UIA_IS_RANGEVALUE_AVAIL_PROP_ID      30033u
#define UIA_IS_SCROLL_PATTERN_AVAIL_PROP_ID  30034u
#define UIA_IS_SCROLLITEM_AVAIL_PROP_ID      30035u
#define UIA_IS_SELECTIONITEM_AVAIL_PROP_ID   30036u
#define UIA_IS_SELECTION_AVAIL_PROP_ID       30037u
#define UIA_IS_TABLE_PATTERN_AVAIL_PROP_ID   30038u
#define UIA_IS_TABLEITEM_AVAIL_PROP_ID       30039u
#define UIA_IS_TEXT_PATTERN_AVAIL_PROP_ID    30040u
#define UIA_IS_TOGGLE_PATTERN_AVAIL_PROP_ID  30041u
#define UIA_IS_TRANSFORM_AVAIL_PROP_ID       30042u
#define UIA_IS_VALUE_PATTERN_AVAIL_PROP_ID   30043u
#define UIA_IS_WINDOW_PATTERN_AVAIL_PROP_ID  30044u
#define UIA_VALUE_VALUE_PROPERTY_ID          30045u
#define UIA_VALUE_IS_READONLY_PROPERTY_ID    30046u
#define UIA_ARIA_ROLE_PROPERTY_ID            30101u
#define UIA_ARIA_PROPERTIES_PROPERTY_ID      30102u
#define UIA_PROVIDER_DESCRIPTION_PROP_ID     30107u
#define UIA_FULL_DESCRIPTION_PROPERTY_ID     30159u

/* ---- UIA_EventIds (UIAutomationClient.h) ---- */

#define UIA_TOOLTIP_OPENED_EVENT_ID          20000u
#define UIA_TOOLTIP_CLOSED_EVENT_ID          20001u
#define UIA_STRUCTURE_CHANGED_EVENT_ID       20002u
#define UIA_MENU_OPENED_EVENT_ID             20003u
#define UIA_AUTOMATION_PROP_CHANGED_EVENT_ID 20004u
#define UIA_AUTOMATION_FOCUS_CHANGED_EVID    20005u
#define UIA_ASYNC_CONTENT_LOADED_EVENT_ID    20006u
#define UIA_MENU_CLOSED_EVENT_ID             20007u
#define UIA_LAYOUT_INVALIDATED_EVENT_ID      20008u
#define UIA_INVOKE_INVOKED_EVENT_ID          20009u
#define UIA_SELITEM_ADDED_EVENT_ID           20010u
#define UIA_SELITEM_REMOVED_EVENT_ID         20011u
#define UIA_SELITEM_SELECTED_EVENT_ID        20012u
#define UIA_SELECTION_INVALIDATED_EVENT_ID   20013u
#define UIA_TEXT_SEL_CHANGED_EVENT_ID        20014u
#define UIA_TEXT_CHANGED_EVENT_ID            20015u
#define UIA_WINDOW_OPENED_EVENT_ID           20016u
#define UIA_WINDOW_CLOSED_EVENT_ID           20017u
#define UIA_MENU_MODE_START_EVENT_ID         20018u
#define UIA_MENU_MODE_END_EVENT_ID           20019u
#define UIA_INPUT_REACHED_TARGET_EVENT_ID    20020u
#define UIA_INPUT_REACHED_OTHER_EVENT_ID     20021u
#define UIA_INPUT_DISCARDED_EVENT_ID         20022u

/* ---- Node flag bits for UiaNodeSetFlags / UiaNodeGetFlags ---- */

#define UIA_FLAG_ENABLED                     0x01u
#define UIA_FLAG_OFFSCREEN                   0x02u
#define UIA_FLAG_FOCUSABLE                   0x04u
#define UIA_FLAG_HAS_FOCUS                   0x08u
#define UIA_FLAG_IS_CONTROL                  0x10u
#define UIA_FLAG_IS_CONTENT                  0x20u
#define UIA_FLAG_IS_PASSWORD                 0x40u

/* ---- Static pool limits ---- */

#define UIA_MAX_NODES                        128u
#define UIA_MAX_NAME                         64u
#define UIA_MAX_AUTOID                       32u
#define UIA_EVENT_QUEUE_CAP                  64u
#define UIA_SCRATCH_SIZE                     1024u

/* ---- Lookup tables ---- */

typedef struct {
    UINT32 id;
    const char *name;
} UiaIdNameEntry;

static const UiaIdNameEntry g_control_types[] = {
    { UIA_BUTTON_CONTROL_TYPE_ID,       "Button" },
    { UIA_CALENDAR_CONTROL_TYPE_ID,     "Calendar" },
    { UIA_CHECKBOX_CONTROL_TYPE_ID,     "CheckBox" },
    { UIA_COMBOBOX_CONTROL_TYPE_ID,     "ComboBox" },
    { UIA_EDIT_CONTROL_TYPE_ID,         "Edit" },
    { UIA_HYPERLINK_CONTROL_TYPE_ID,    "Hyperlink" },
    { UIA_IMAGE_CONTROL_TYPE_ID,        "Image" },
    { UIA_LISTITEM_CONTROL_TYPE_ID,     "ListItem" },
    { UIA_LIST_CONTROL_TYPE_ID,         "List" },
    { UIA_MENU_CONTROL_TYPE_ID,         "Menu" },
    { UIA_MENUBAR_CONTROL_TYPE_ID,      "MenuBar" },
    { UIA_MENUITEM_CONTROL_TYPE_ID,     "MenuItem" },
    { UIA_PROGRESSBAR_CONTROL_TYPE_ID,  "ProgressBar" },
    { UIA_RADIOBUTTON_CONTROL_TYPE_ID,  "RadioButton" },
    { UIA_SCROLLBAR_CONTROL_TYPE_ID,    "ScrollBar" },
    { UIA_SLIDER_CONTROL_TYPE_ID,       "Slider" },
    { UIA_SPINNER_CONTROL_TYPE_ID,      "Spinner" },
    { UIA_STATUSBAR_CONTROL_TYPE_ID,    "StatusBar" },
    { UIA_TAB_CONTROL_TYPE_ID,          "Tab" },
    { UIA_TABITEM_CONTROL_TYPE_ID,      "TabItem" },
    { UIA_TEXT_CONTROL_TYPE_ID,         "Text" },
    { UIA_TOOLBAR_CONTROL_TYPE_ID,      "ToolBar" },
    { UIA_TOOLTIP_CONTROL_TYPE_ID,      "ToolTip" },
    { UIA_TREE_CONTROL_TYPE_ID,         "Tree" },
    { UIA_TREEITEM_CONTROL_TYPE_ID,     "TreeItem" },
    { UIA_CUSTOM_CONTROL_TYPE_ID,       "Custom" },
    { UIA_GROUP_CONTROL_TYPE_ID,        "Group" },
    { UIA_THUMB_CONTROL_TYPE_ID,        "Thumb" },
    { UIA_DATAGRID_CONTROL_TYPE_ID,     "DataGrid" },
    { UIA_DATAITEM_CONTROL_TYPE_ID,     "DataItem" },
    { UIA_DOCUMENT_CONTROL_TYPE_ID,     "Document" },
    { UIA_SPLITBUTTON_CONTROL_TYPE_ID,  "SplitButton" },
    { UIA_WINDOW_CONTROL_TYPE_ID,       "Window" },
    { UIA_PANE_CONTROL_TYPE_ID,         "Pane" },
    { UIA_HEADER_CONTROL_TYPE_ID,       "Header" },
    { UIA_HEADERITEM_CONTROL_TYPE_ID,   "HeaderItem" },
    { UIA_TABLE_CONTROL_TYPE_ID,        "Table" },
    { UIA_TITLEBAR_CONTROL_TYPE_ID,     "TitleBar" },
    { UIA_SEPARATOR_CONTROL_TYPE_ID,    "Separator" },
    { UIA_SEMANTICZOOM_CONTROL_TYPE_ID, "SemanticZoom" },
    { UIA_APPBAR_CONTROL_TYPE_ID,       "AppBar" }
};

static const UiaIdNameEntry g_patterns[] = {
    { UIA_INVOKE_PATTERN_ID,            "Invoke" },
    { UIA_SELECTION_PATTERN_ID,         "Selection" },
    { UIA_VALUE_PATTERN_ID,             "Value" },
    { UIA_RANGEVALUE_PATTERN_ID,        "RangeValue" },
    { UIA_SCROLL_PATTERN_ID,            "Scroll" },
    { UIA_EXPANDCOLLAPSE_PATTERN_ID,    "ExpandCollapse" },
    { UIA_GRID_PATTERN_ID,              "Grid" },
    { UIA_GRIDITEM_PATTERN_ID,          "GridItem" },
    { UIA_MULTIPLEVIEW_PATTERN_ID,      "MultipleView" },
    { UIA_WINDOW_PATTERN_ID,            "Window" },
    { UIA_SELECTIONITEM_PATTERN_ID,     "SelectionItem" },
    { UIA_DOCK_PATTERN_ID,              "Dock" },
    { UIA_TABLE_PATTERN_ID,             "Table" },
    { UIA_TABLEITEM_PATTERN_ID,         "TableItem" },
    { UIA_TEXT_PATTERN_ID,              "Text" },
    { UIA_TOGGLE_PATTERN_ID,            "Toggle" },
    { UIA_TRANSFORM_PATTERN_ID,         "Transform" },
    { UIA_SCROLLITEM_PATTERN_ID,        "ScrollItem" },
    { UIA_LEGACYIACCESSIBLE_PATTERN_ID, "LegacyIAccessible" },
    { UIA_ITEMCONTAINER_PATTERN_ID,     "ItemContainer" },
    { UIA_VIRTUALIZEDITEM_PATTERN_ID,   "VirtualizedItem" },
    { UIA_SYNCHRONIZEDINPUT_PATTERN_ID, "SynchronizedInput" },
    { UIA_OBJECTMODEL_PATTERN_ID,       "ObjectModel" },
    { UIA_ANNOTATION_PATTERN_ID,        "Annotation" },
    { UIA_TEXT_PATTERN2_ID,             "Text2" },
    { UIA_STYLES_PATTERN_ID,            "Styles" },
    { UIA_SPREADSHEET_PATTERN_ID,       "Spreadsheet" },
    { UIA_SPREADSHEETITEM_PATTERN_ID,   "SpreadsheetItem" },
    { UIA_TRANSFORM_PATTERN2_ID,        "Transform2" },
    { UIA_TEXTCHILD_PATTERN_ID,         "TextChild" },
    { UIA_DRAG_PATTERN_ID,              "Drag" },
    { UIA_DROPTARGET_PATTERN_ID,        "DropTarget" },
    { UIA_TEXTEDIT_PATTERN_ID,          "TextEdit" },
    { UIA_CUSTOMNAVIGATION_PATTERN_ID,  "CustomNavigation" },
    { UIA_SELECTION_PATTERN2_ID,        "Selection2" }
};

static const UiaIdNameEntry g_properties[] = {
    { UIA_RUNTIME_ID_PROPERTY_ID,           "RuntimeId" },
    { UIA_BOUNDING_RECTANGLE_PROPERTY_ID,   "BoundingRectangle" },
    { UIA_PROCESS_ID_PROPERTY_ID,           "ProcessId" },
    { UIA_CONTROL_TYPE_PROPERTY_ID,         "ControlType" },
    { UIA_LOCALIZED_CONTROL_TYPE_PROP_ID,   "LocalizedControlType" },
    { UIA_NAME_PROPERTY_ID,                 "Name" },
    { UIA_ACCELERATOR_KEY_PROPERTY_ID,      "AcceleratorKey" },
    { UIA_ACCESS_KEY_PROPERTY_ID,           "AccessKey" },
    { UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID,   "HasKeyboardFocus" },
    { UIA_IS_KEYBOARD_FOCUSABLE_PROP_ID,    "IsKeyboardFocusable" },
    { UIA_IS_ENABLED_PROPERTY_ID,           "IsEnabled" },
    { UIA_AUTOMATION_ID_PROPERTY_ID,        "AutomationId" },
    { UIA_CLASS_NAME_PROPERTY_ID,           "ClassName" },
    { UIA_HELP_TEXT_PROPERTY_ID,            "HelpText" },
    { UIA_CLICKABLE_POINT_PROPERTY_ID,      "ClickablePoint" },
    { UIA_CULTURE_PROPERTY_ID,              "Culture" },
    { UIA_IS_CONTROL_ELEMENT_PROPERTY_ID,   "IsControlElement" },
    { UIA_IS_CONTENT_ELEMENT_PROPERTY_ID,   "IsContentElement" },
    { UIA_LABELED_BY_PROPERTY_ID,           "LabeledBy" },
    { UIA_IS_PASSWORD_PROPERTY_ID,          "IsPassword" },
    { UIA_NATIVE_WINDOW_HANDLE_PROP_ID,     "NativeWindowHandle" },
    { UIA_ITEM_TYPE_PROPERTY_ID,            "ItemType" },
    { UIA_IS_OFFSCREEN_PROPERTY_ID,         "IsOffscreen" },
    { UIA_ORIENTATION_PROPERTY_ID,          "Orientation" },
    { UIA_FRAMEWORK_ID_PROPERTY_ID,         "FrameworkId" },
    { UIA_IS_REQUIRED_FOR_FORM_PROP_ID,     "IsRequiredForForm" },
    { UIA_ITEM_STATUS_PROPERTY_ID,          "ItemStatus" },
    { UIA_IS_DOCK_PATTERN_AVAIL_PROP_ID,    "IsDockPatternAvailable" },
    { UIA_IS_EXPANDCOLLAPSE_AVAIL_PROP_ID,  "IsExpandCollapsePatternAvailable" },
    { UIA_IS_GRIDITEM_AVAIL_PROP_ID,        "IsGridItemPatternAvailable" },
    { UIA_IS_GRID_PATTERN_AVAIL_PROP_ID,    "IsGridPatternAvailable" },
    { UIA_IS_INVOKE_PATTERN_AVAIL_PROP_ID,  "IsInvokePatternAvailable" },
    { UIA_IS_MULTIPLEVIEW_AVAIL_PROP_ID,    "IsMultipleViewPatternAvailable" },
    { UIA_IS_RANGEVALUE_AVAIL_PROP_ID,      "IsRangeValuePatternAvailable" },
    { UIA_IS_SCROLL_PATTERN_AVAIL_PROP_ID,  "IsScrollPatternAvailable" },
    { UIA_IS_SCROLLITEM_AVAIL_PROP_ID,      "IsScrollItemPatternAvailable" },
    { UIA_IS_SELECTIONITEM_AVAIL_PROP_ID,   "IsSelectionItemPatternAvailable" },
    { UIA_IS_SELECTION_AVAIL_PROP_ID,       "IsSelectionPatternAvailable" },
    { UIA_IS_TABLE_PATTERN_AVAIL_PROP_ID,   "IsTablePatternAvailable" },
    { UIA_IS_TABLEITEM_AVAIL_PROP_ID,       "IsTableItemPatternAvailable" },
    { UIA_IS_TEXT_PATTERN_AVAIL_PROP_ID,    "IsTextPatternAvailable" },
    { UIA_IS_TOGGLE_PATTERN_AVAIL_PROP_ID,  "IsTogglePatternAvailable" },
    { UIA_IS_TRANSFORM_AVAIL_PROP_ID,       "IsTransformPatternAvailable" },
    { UIA_IS_VALUE_PATTERN_AVAIL_PROP_ID,   "IsValuePatternAvailable" },
    { UIA_IS_WINDOW_PATTERN_AVAIL_PROP_ID,  "IsWindowPatternAvailable" },
    { UIA_VALUE_VALUE_PROPERTY_ID,          "ValueValue" },
    { UIA_VALUE_IS_READONLY_PROPERTY_ID,    "ValueIsReadOnly" },
    { UIA_ARIA_ROLE_PROPERTY_ID,            "AriaRole" },
    { UIA_ARIA_PROPERTIES_PROPERTY_ID,      "AriaProperties" },
    { UIA_PROVIDER_DESCRIPTION_PROP_ID,     "ProviderDescription" },
    { UIA_FULL_DESCRIPTION_PROPERTY_ID,     "FullDescription" }
};

static const UiaIdNameEntry g_events[] = {
    { UIA_TOOLTIP_OPENED_EVENT_ID,          "ToolTipOpened" },
    { UIA_TOOLTIP_CLOSED_EVENT_ID,          "ToolTipClosed" },
    { UIA_STRUCTURE_CHANGED_EVENT_ID,       "StructureChanged" },
    { UIA_MENU_OPENED_EVENT_ID,             "MenuOpened" },
    { UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, "AutomationPropertyChanged" },
    { UIA_AUTOMATION_FOCUS_CHANGED_EVID,    "AutomationFocusChanged" },
    { UIA_ASYNC_CONTENT_LOADED_EVENT_ID,    "AsyncContentLoaded" },
    { UIA_MENU_CLOSED_EVENT_ID,             "MenuClosed" },
    { UIA_LAYOUT_INVALIDATED_EVENT_ID,      "LayoutInvalidated" },
    { UIA_INVOKE_INVOKED_EVENT_ID,          "InvokeInvoked" },
    { UIA_SELITEM_ADDED_EVENT_ID,           "SelectionItemAddedToSelection" },
    { UIA_SELITEM_REMOVED_EVENT_ID,         "SelectionItemRemovedFromSelection" },
    { UIA_SELITEM_SELECTED_EVENT_ID,        "SelectionItemSelected" },
    { UIA_SELECTION_INVALIDATED_EVENT_ID,   "SelectionInvalidated" },
    { UIA_TEXT_SEL_CHANGED_EVENT_ID,        "TextSelectionChanged" },
    { UIA_TEXT_CHANGED_EVENT_ID,            "TextChanged" },
    { UIA_WINDOW_OPENED_EVENT_ID,           "WindowOpened" },
    { UIA_WINDOW_CLOSED_EVENT_ID,           "WindowClosed" },
    { UIA_MENU_MODE_START_EVENT_ID,         "MenuModeStart" },
    { UIA_MENU_MODE_END_EVENT_ID,           "MenuModeEnd" },
    { UIA_INPUT_REACHED_TARGET_EVENT_ID,    "InputReachedTarget" },
    { UIA_INPUT_REACHED_OTHER_EVENT_ID,     "InputReachedOtherElement" },
    { UIA_INPUT_DISCARDED_EVENT_ID,         "InputDiscarded" }
};

#define ARRAY_LEN(a) ((UINT32)(sizeof(a) / sizeof((a)[0])))

/* ---- Static node pool and event queue ---- */

typedef struct {
    BYTE     used;
    BYTE     flags;
    WORD     reserved;
    UINT32   handle;
    UINT32   runtime_id;
    UINT32   control_type;
    UINT32   hwnd;
    UINT32   pid;
    uint64_t pattern_mask;
    INT32    x;
    INT32    y;
    INT32    width;
    INT32    height;
    INT32    parent;
    INT32    first_child;
    INT32    last_child;
    INT32    prev_sibling;
    INT32    next_sibling;
    BYTE     name[UIA_MAX_NAME];
    BYTE     automation_id[UIA_MAX_AUTOID];
} UiaNode;

typedef struct {
    UINT32 event_id;
    UINT32 node_handle;
    UINT32 property_id;
    INT32  old_val;
    INT32  new_val;
    UINT32 seq;
} UiaEventRecord;

static UiaNode        g_nodes[UIA_MAX_NODES];
static UiaEventRecord g_events_q[UIA_EVENT_QUEUE_CAP];
static BYTE           g_scratch[UIA_SCRATCH_SIZE];

static UINT32 g_initialized = 0u;
static BYTE   g_clients_listening = 1u;
static UINT32 g_next_gen = 1u;
static UINT32 g_next_runtime_id = 1u;
static UINT32 g_root_handle = 0u;
static UINT32 g_focused_handle = 0u;
static UINT32 g_ev_head = 0u;
static UINT32 g_ev_count = 0u;
static UINT32 g_ev_seq = 1u;

/* ---- Freestanding byte/string helpers ---- */

static void uia_zero(void *dst, UINT32 n) {
    BYTE *p = (BYTE *)dst;
    for (UINT32 i = 0u; i < n; ++i) {
        p[i] = 0u;
    }
}

static UINT32 uia_str_len_b(const BYTE *s, UINT32 max_len) {
    UINT32 n = 0u;
    while (n < max_len && s[n] != 0u) {
        ++n;
    }
    return n;
}

static UINT32 uia_str_len_c(const char *s) {
    UINT32 n = 0u;
    while (s[n] != '\0') {
        ++n;
    }
    return n;
}

static void uia_str_copy_b(BYTE *dst, UINT32 dst_cap, const BYTE *src) {
    if (dst_cap == 0u) {
        return;
    }
    if (src == 0) {
        dst[0] = 0u;
        return;
    }
    UINT32 i = 0u;
    while (i + 1u < dst_cap && src[i] != 0u) {
        dst[i] = src[i];
        ++i;
    }
    dst[i] = 0u;
}

static BYTE uia_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static INT32 uia_str_eq_ci(const BYTE *a, const BYTE *b, UINT32 max_len) {
    for (UINT32 i = 0u; i < max_len; ++i) {
        BYTE ca = uia_ascii_lower(a[i]);
        BYTE cb = uia_ascii_lower(b[i]);
        if (ca != cb) {
            return 0;
        }
        if (ca == 0u) {
            return 1;
        }
    }
    return 1;
}

static INT32 uia_str_eq_exact(const BYTE *a, const BYTE *b, UINT32 max_len) {
    for (UINT32 i = 0u; i < max_len; ++i) {
        if (a[i] != b[i]) {
            return 0;
        }
        if (a[i] == 0u) {
            return 1;
        }
    }
    return 1;
}

static const char *uia_lookup_name(const UiaIdNameEntry *tbl, UINT32 count, UINT32 id) {
    for (UINT32 i = 0u; i < count; ++i) {
        if (tbl[i].id == id) {
            return tbl[i].name;
        }
    }
    return 0;
}

static UINT32 uia_copy_cstr_out(const char *src, BYTE *dst, UINT32 dst_cap) {
    if (src == 0) {
        if (dst != 0 && dst_cap > 0u) {
            dst[0] = 0u;
        }
        return 0u;
    }
    UINT32 len = uia_str_len_c(src);
    if (dst != 0 && dst_cap > 0u) {
        UINT32 copy = len < (dst_cap - 1u) ? len : (dst_cap - 1u);
        for (UINT32 i = 0u; i < copy; ++i) {
            dst[i] = (BYTE)src[i];
        }
        dst[copy] = 0u;
    }
    return len;
}

/* ---- Handle <-> pool slot mapping ---- */

/*
 * Handle encoding: upper 24 bits = generation (non-zero), lower 8 bits = slot + 1.
 * Avoids stale handle aliasing after destroy + reuse.
 */
static UINT32 uia_make_handle(INT32 slot) {
    UINT32 gen = g_next_gen++;
    if (g_next_gen > 0x00FFFFFFu) {
        g_next_gen = 1u;
    }
    return (gen << 8) | ((UINT32)(slot + 1) & 0xFFu);
}

static INT32 uia_resolve_handle(UINT32 handle) {
    if (handle == 0u) {
        return -1;
    }
    UINT32 slot_plus_one = handle & 0xFFu;
    if (slot_plus_one == 0u || slot_plus_one > UIA_MAX_NODES) {
        return -1;
    }
    INT32 slot = (INT32)(slot_plus_one - 1u);
    if (!g_nodes[slot].used || g_nodes[slot].handle != handle) {
        return -1;
    }
    return slot;
}

/* ---- Event queue helpers ---- */

static void uia_push_event(UINT32 event_id, UINT32 node_handle, UINT32 prop_id,
                           INT32 old_val, INT32 new_val) {
    if (!g_clients_listening) {
        return;
    }
    UINT32 idx;
    if (g_ev_count < UIA_EVENT_QUEUE_CAP) {
        idx = (g_ev_head + g_ev_count) % UIA_EVENT_QUEUE_CAP;
        ++g_ev_count;
    } else {
        /* Overwrite oldest event when ring is full. */
        idx = g_ev_head;
        g_ev_head = (g_ev_head + 1u) % UIA_EVENT_QUEUE_CAP;
    }
    g_events_q[idx].event_id = event_id;
    g_events_q[idx].node_handle = node_handle;
    g_events_q[idx].property_id = prop_id;
    g_events_q[idx].old_val = old_val;
    g_events_q[idx].new_val = new_val;
    g_events_q[idx].seq = g_ev_seq++;
}

/* ---- Internal tree detach helper ---- */

static void uia_detach_slot(INT32 slot) {
    INT32 parent = g_nodes[slot].parent;
    if (parent < 0) {
        return;
    }
    INT32 prev = g_nodes[slot].prev_sibling;
    INT32 next = g_nodes[slot].next_sibling;
    if (prev >= 0) {
        g_nodes[prev].next_sibling = next;
    } else {
        g_nodes[parent].first_child = next;
    }
    if (next >= 0) {
        g_nodes[next].prev_sibling = prev;
    } else {
        g_nodes[parent].last_child = prev;
    }
    UINT32 parent_handle = g_nodes[parent].handle;
    g_nodes[slot].parent = -1;
    g_nodes[slot].prev_sibling = -1;
    g_nodes[slot].next_sibling = -1;
    uia_push_event(UIA_STRUCTURE_CHANGED_EVENT_ID, parent_handle,
                   0u, (INT32)UIA_STRUCTURE_CHILD_REMOVED, (INT32)g_nodes[slot].handle);
}

static INT32 uia_is_ancestor_or_self(INT32 candidate, INT32 node) {
    INT32 cur = node;
    UINT32 guard = 0u;
    while (cur >= 0 && guard < UIA_MAX_NODES) {
        if (cur == candidate) {
            return 1;
        }
        cur = g_nodes[cur].parent;
        ++guard;
    }
    return 0;
}

static void uia_destroy_subtree(INT32 slot) {
    INT32 child = g_nodes[slot].first_child;
    while (child >= 0) {
        INT32 next = g_nodes[child].next_sibling;
        uia_destroy_subtree(child);
        child = next;
    }
    UINT32 h = g_nodes[slot].handle;
    if (g_focused_handle == h) {
        g_focused_handle = 0u;
    }
    if (g_root_handle == h) {
        g_root_handle = 0u;
    }
    uia_zero(&g_nodes[slot], (UINT32)sizeof(UiaNode));
    g_nodes[slot].parent = -1;
    g_nodes[slot].first_child = -1;
    g_nodes[slot].last_child = -1;
    g_nodes[slot].prev_sibling = -1;
    g_nodes[slot].next_sibling = -1;
}

/* ---- Internal pattern bit mapping ---- */

static UINT32 uia_pattern_avail_prop_to_id(UINT32 prop_id) {
    switch (prop_id) {
    case UIA_IS_DOCK_PATTERN_AVAIL_PROP_ID:   return UIA_DOCK_PATTERN_ID;
    case UIA_IS_EXPANDCOLLAPSE_AVAIL_PROP_ID: return UIA_EXPANDCOLLAPSE_PATTERN_ID;
    case UIA_IS_GRIDITEM_AVAIL_PROP_ID:       return UIA_GRIDITEM_PATTERN_ID;
    case UIA_IS_GRID_PATTERN_AVAIL_PROP_ID:   return UIA_GRID_PATTERN_ID;
    case UIA_IS_INVOKE_PATTERN_AVAIL_PROP_ID: return UIA_INVOKE_PATTERN_ID;
    case UIA_IS_MULTIPLEVIEW_AVAIL_PROP_ID:   return UIA_MULTIPLEVIEW_PATTERN_ID;
    case UIA_IS_RANGEVALUE_AVAIL_PROP_ID:     return UIA_RANGEVALUE_PATTERN_ID;
    case UIA_IS_SCROLL_PATTERN_AVAIL_PROP_ID: return UIA_SCROLL_PATTERN_ID;
    case UIA_IS_SCROLLITEM_AVAIL_PROP_ID:     return UIA_SCROLLITEM_PATTERN_ID;
    case UIA_IS_SELECTIONITEM_AVAIL_PROP_ID:  return UIA_SELECTIONITEM_PATTERN_ID;
    case UIA_IS_SELECTION_AVAIL_PROP_ID:      return UIA_SELECTION_PATTERN_ID;
    case UIA_IS_TABLE_PATTERN_AVAIL_PROP_ID:  return UIA_TABLE_PATTERN_ID;
    case UIA_IS_TABLEITEM_AVAIL_PROP_ID:      return UIA_TABLEITEM_PATTERN_ID;
    case UIA_IS_TEXT_PATTERN_AVAIL_PROP_ID:   return UIA_TEXT_PATTERN_ID;
    case UIA_IS_TOGGLE_PATTERN_AVAIL_PROP_ID: return UIA_TOGGLE_PATTERN_ID;
    case UIA_IS_TRANSFORM_AVAIL_PROP_ID:      return UIA_TRANSFORM_PATTERN_ID;
    case UIA_IS_VALUE_PATTERN_AVAIL_PROP_ID:  return UIA_VALUE_PATTERN_ID;
    case UIA_IS_WINDOW_PATTERN_AVAIL_PROP_ID: return UIA_WINDOW_PATTERN_ID;
    default:                                  return 0u;
    }
}

/* ---- Internal predicate search over TreeScope ---- */

typedef struct {
    UINT32 kind;      /* 1=controlType, 2=nameCI, 3=automationId, 4=pattern */
    UINT32 val;
    const BYTE *str;
} UiaMatchSpec;

static INT32 uia_node_matches(INT32 slot, const UiaMatchSpec *spec) {
    const UiaNode *n = &g_nodes[slot];
    switch (spec->kind) {
    case 1u:
        return n->control_type == spec->val;
    case 2u:
        return uia_str_eq_ci(n->name, spec->str, UIA_MAX_NAME);
    case 3u:
        return uia_str_eq_exact(n->automation_id, spec->str, UIA_MAX_AUTOID);
    case 4u:
        if (spec->val < UIA_INVOKE_PATTERN_ID || spec->val >= UIA_INVOKE_PATTERN_ID + 64u) {
            return 0;
        }
        return ((n->pattern_mask >> (spec->val - UIA_INVOKE_PATTERN_ID)) & 1ull) != 0ull;
    default:
        return 0;
    }
}

static UINT32 uia_collect_descendants(INT32 slot, const UiaMatchSpec *spec,
                                      UINT32 *out, UINT32 cap, UINT32 found,
                                      UINT32 depth_guard) {
    if (depth_guard >= UIA_MAX_NODES || found >= cap) {
        return found;
    }
    INT32 child = g_nodes[slot].first_child;
    while (child >= 0 && found < cap) {
        if (uia_node_matches(child, spec)) {
            out[found++] = g_nodes[child].handle;
            if (found >= cap) {
                break;
            }
        }
        found = uia_collect_descendants(child, spec, out, cap, found, depth_guard + 1u);
        child = g_nodes[child].next_sibling;
    }
    return found;
}

static UINT32 uia_search_scope(INT32 root_slot, UINT32 scope, const UiaMatchSpec *spec,
                               UINT32 *out, UINT32 cap) {
    if (cap == 0u || root_slot < 0) {
        return 0u;
    }
    UINT32 found = 0u;

    if ((scope & UIA_TREESCOPE_ELEMENT) != 0u && found < cap) {
        if (uia_node_matches(root_slot, spec)) {
            out[found++] = g_nodes[root_slot].handle;
        }
    }
    if ((scope & UIA_TREESCOPE_DESCENDANTS) != 0u && found < cap) {
        found = uia_collect_descendants(root_slot, spec, out, cap, found, 0u);
    } else if ((scope & UIA_TREESCOPE_CHILDREN) != 0u && found < cap) {
        INT32 child = g_nodes[root_slot].first_child;
        UINT32 guard = 0u;
        while (child >= 0 && found < cap && guard < UIA_MAX_NODES) {
            if (uia_node_matches(child, spec)) {
                out[found++] = g_nodes[child].handle;
            }
            child = g_nodes[child].next_sibling;
            ++guard;
        }
    }
    if ((scope & UIA_TREESCOPE_ANCESTORS) != 0u && found < cap) {
        INT32 anc = g_nodes[root_slot].parent;
        UINT32 guard = 0u;
        while (anc >= 0 && found < cap && guard < UIA_MAX_NODES) {
            if (uia_node_matches(anc, spec)) {
                out[found++] = g_nodes[anc].handle;
            }
            anc = g_nodes[anc].parent;
            ++guard;
        }
    } else if ((scope & UIA_TREESCOPE_PARENT) != 0u && found < cap) {
        INT32 parent = g_nodes[root_slot].parent;
        if (parent >= 0 && uia_node_matches(parent, spec)) {
            out[found++] = g_nodes[parent].handle;
        }
    }
    return found;
}

/* ---- Internal hit-test helper (deepest visible on-screen node) ---- */

static INT32 uia_point_in_node(INT32 slot, INT32 px, INT32 py) {
    const UiaNode *n = &g_nodes[slot];
    if ((n->flags & UIA_FLAG_OFFSCREEN) != 0u) {
        return 0;
    }
    if (n->width <= 0 || n->height <= 0) {
        return 0;
    }
    INT32 right = n->x + n->width;
    INT32 bottom = n->y + n->height;
    return (px >= n->x && px < right && py >= n->y && py < bottom) ? 1 : 0;
}

static INT32 uia_hittest_subtree(INT32 slot, INT32 px, INT32 py, UINT32 depth_guard) {
    if (depth_guard >= UIA_MAX_NODES) {
        return -1;
    }
    /* Visit children in reverse Z-order (last child is top-most). */
    INT32 child = g_nodes[slot].last_child;
    UINT32 guard = 0u;
    while (child >= 0 && guard < UIA_MAX_NODES) {
        INT32 hit = uia_hittest_subtree(child, px, py, depth_guard + 1u);
        if (hit >= 0) {
            return hit;
        }
        child = g_nodes[child].prev_sibling;
        ++guard;
    }
    if (uia_point_in_node(slot, px, py)) {
        return slot;
    }
    return -1;
}

/* ---- Public Exports: lifecycle ---- */

WASM_EXPORT HRESULT UiaCoreReset(void) {
    uia_zero(g_nodes, (UINT32)sizeof(g_nodes));
    for (UINT32 i = 0u; i < UIA_MAX_NODES; ++i) {
        g_nodes[i].parent = -1;
        g_nodes[i].first_child = -1;
        g_nodes[i].last_child = -1;
        g_nodes[i].prev_sibling = -1;
        g_nodes[i].next_sibling = -1;
    }
    uia_zero(g_events_q, (UINT32)sizeof(g_events_q));
    uia_zero(g_scratch, (UINT32)sizeof(g_scratch));
    g_next_gen = 1u;
    g_next_runtime_id = 1u;
    g_root_handle = 0u;
    g_focused_handle = 0u;
    g_ev_head = 0u;
    g_ev_count = 0u;
    g_ev_seq = 1u;
    g_clients_listening = 1u;
    g_initialized = 1u;
    return S_OK;
}

WASM_EXPORT HRESULT UiaCoreInit(void) {
    if (!g_initialized) {
        return UiaCoreReset();
    }
    return S_OK;
}

WASM_EXPORT UINT32 UiaCoreGetVersion(void) {
    /* Encodes UI Automation core ABI version 7.2 (Windows 10/11). */
    return 0x00070002u;
}

WASM_EXPORT BYTE UiaClientsAreListening(void) {
    return g_clients_listening ? 1u : 0u;
}

WASM_EXPORT void UiaSetClientsListening(BYTE listening) {
    g_clients_listening = listening ? 1u : 0u;
}

WASM_EXPORT BYTE *UiaGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT UINT32 UiaGetScratchBufferSize(void) {
    return UIA_SCRATCH_SIZE;
}

/* ---- Public Exports: lookup tables ---- */

WASM_EXPORT UINT32 UiaGetControlTypeCount(void) {
    return ARRAY_LEN(g_control_types);
}

WASM_EXPORT BYTE UiaIsValidControlTypeId(UINT32 control_type_id) {
    return uia_lookup_name(g_control_types, ARRAY_LEN(g_control_types), control_type_id) != 0 ? 1u : 0u;
}

WASM_EXPORT UINT32 UiaLookupControlTypeName(UINT32 control_type_id, BYTE *out_buf, UINT32 out_cap) {
    return uia_copy_cstr_out(
        uia_lookup_name(g_control_types, ARRAY_LEN(g_control_types), control_type_id),
        out_buf, out_cap);
}

WASM_EXPORT UINT32 UiaGetControlTypeIdByName(const BYTE *name) {
    if (name == 0) {
        return 0u;
    }
    for (UINT32 i = 0u; i < ARRAY_LEN(g_control_types); ++i) {
        if (uia_str_eq_ci(name, (const BYTE *)g_control_types[i].name, UIA_MAX_NAME)) {
            return g_control_types[i].id;
        }
    }
    return 0u;
}

WASM_EXPORT UINT32 UiaGetPatternCount(void) {
    return ARRAY_LEN(g_patterns);
}

WASM_EXPORT BYTE UiaIsValidPatternId(UINT32 pattern_id) {
    return uia_lookup_name(g_patterns, ARRAY_LEN(g_patterns), pattern_id) != 0 ? 1u : 0u;
}

WASM_EXPORT UINT32 UiaLookupPatternName(UINT32 pattern_id, BYTE *out_buf, UINT32 out_cap) {
    return uia_copy_cstr_out(
        uia_lookup_name(g_patterns, ARRAY_LEN(g_patterns), pattern_id),
        out_buf, out_cap);
}

WASM_EXPORT UINT32 UiaGetPropertyCount(void) {
    return ARRAY_LEN(g_properties);
}

WASM_EXPORT BYTE UiaIsValidPropertyId(UINT32 property_id) {
    return uia_lookup_name(g_properties, ARRAY_LEN(g_properties), property_id) != 0 ? 1u : 0u;
}

WASM_EXPORT UINT32 UiaLookupPropertyName(UINT32 property_id, BYTE *out_buf, UINT32 out_cap) {
    return uia_copy_cstr_out(
        uia_lookup_name(g_properties, ARRAY_LEN(g_properties), property_id),
        out_buf, out_cap);
}

WASM_EXPORT BYTE UiaIsValidEventId(UINT32 event_id) {
    return uia_lookup_name(g_events, ARRAY_LEN(g_events), event_id) != 0 ? 1u : 0u;
}

WASM_EXPORT UINT32 UiaLookupEventName(UINT32 event_id, BYTE *out_buf, UINT32 out_cap) {
    return uia_copy_cstr_out(
        uia_lookup_name(g_events, ARRAY_LEN(g_events), event_id),
        out_buf, out_cap);
}

/* ---- Public Exports: node pool and tree ---- */

WASM_EXPORT UINT32 UiaNodeCreate(UINT32 control_type_id, UINT32 parent_handle) {
    if (!g_initialized) {
        UiaCoreReset();
    }
    if (!UiaIsValidControlTypeId(control_type_id)) {
        return 0u;
    }
    INT32 parent_slot = -1;
    if (parent_handle != 0u) {
        parent_slot = uia_resolve_handle(parent_handle);
        if (parent_slot < 0) {
            return 0u;
        }
    }
    INT32 slot = -1;
    for (UINT32 i = 0u; i < UIA_MAX_NODES; ++i) {
        if (!g_nodes[i].used) {
            slot = (INT32)i;
            break;
        }
    }
    if (slot < 0) {
        return 0u;
    }
    UiaNode *n = &g_nodes[slot];
    uia_zero(n, (UINT32)sizeof(UiaNode));
    n->used = 1u;
    n->flags = UIA_FLAG_ENABLED | UIA_FLAG_IS_CONTROL | UIA_FLAG_IS_CONTENT;
    n->handle = uia_make_handle(slot);
    n->runtime_id = g_next_runtime_id++;
    n->control_type = control_type_id;
    n->parent = -1;
    n->first_child = -1;
    n->last_child = -1;
    n->prev_sibling = -1;
    n->next_sibling = -1;

    if (parent_slot >= 0) {
        n->parent = parent_slot;
        INT32 last = g_nodes[parent_slot].last_child;
        if (last >= 0) {
            g_nodes[last].next_sibling = slot;
            n->prev_sibling = last;
            g_nodes[parent_slot].last_child = slot;
        } else {
            g_nodes[parent_slot].first_child = slot;
            g_nodes[parent_slot].last_child = slot;
        }
        uia_push_event(UIA_STRUCTURE_CHANGED_EVENT_ID, g_nodes[parent_slot].handle,
                       0u, (INT32)UIA_STRUCTURE_CHILD_ADDED, (INT32)n->handle);
    } else if (g_root_handle == 0u) {
        g_root_handle = n->handle;
    }
    return n->handle;
}

WASM_EXPORT HRESULT UiaNodeDestroy(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    uia_detach_slot(slot);
    uia_destroy_subtree(slot);
    return S_OK;
}

WASM_EXPORT HRESULT UiaNodeAppendChild(UINT32 parent_handle, UINT32 child_handle) {
    INT32 parent_slot = uia_resolve_handle(parent_handle);
    INT32 child_slot = uia_resolve_handle(child_handle);
    if (parent_slot < 0 || child_slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (uia_is_ancestor_or_self(child_slot, parent_slot)) {
        return E_INVALIDARG;
    }
    uia_detach_slot(child_slot);
    g_nodes[child_slot].parent = parent_slot;
    INT32 last = g_nodes[parent_slot].last_child;
    if (last >= 0) {
        g_nodes[last].next_sibling = child_slot;
        g_nodes[child_slot].prev_sibling = last;
        g_nodes[parent_slot].last_child = child_slot;
    } else {
        g_nodes[parent_slot].first_child = child_slot;
        g_nodes[parent_slot].last_child = child_slot;
    }
    if (g_root_handle == child_handle) {
        g_root_handle = 0u;
    }
    uia_push_event(UIA_STRUCTURE_CHANGED_EVENT_ID, parent_handle,
                   0u, (INT32)UIA_STRUCTURE_CHILD_ADDED, (INT32)child_handle);
    return S_OK;
}

WASM_EXPORT HRESULT UiaNodeDetach(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    uia_detach_slot(slot);
    return S_OK;
}

WASM_EXPORT UINT32 UiaNodeGetParent(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0 || g_nodes[slot].parent < 0) {
        return 0u;
    }
    return g_nodes[g_nodes[slot].parent].handle;
}

WASM_EXPORT UINT32 UiaNodeGetFirstChild(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0 || g_nodes[slot].first_child < 0) {
        return 0u;
    }
    return g_nodes[g_nodes[slot].first_child].handle;
}

WASM_EXPORT UINT32 UiaNodeGetLastChild(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0 || g_nodes[slot].last_child < 0) {
        return 0u;
    }
    return g_nodes[g_nodes[slot].last_child].handle;
}

WASM_EXPORT UINT32 UiaNodeGetNextSibling(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0 || g_nodes[slot].next_sibling < 0) {
        return 0u;
    }
    return g_nodes[g_nodes[slot].next_sibling].handle;
}

WASM_EXPORT UINT32 UiaNodeGetPrevSibling(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0 || g_nodes[slot].prev_sibling < 0) {
        return 0u;
    }
    return g_nodes[g_nodes[slot].prev_sibling].handle;
}

WASM_EXPORT UINT32 UiaNodeGetCount(void) {
    UINT32 count = 0u;
    for (UINT32 i = 0u; i < UIA_MAX_NODES; ++i) {
        if (g_nodes[i].used) {
            ++count;
        }
    }
    return count;
}

WASM_EXPORT UINT32 UiaNodeGetRoot(void) {
    if (g_root_handle != 0u && uia_resolve_handle(g_root_handle) >= 0) {
        return g_root_handle;
    }
    for (UINT32 i = 0u; i < UIA_MAX_NODES; ++i) {
        if (g_nodes[i].used && g_nodes[i].parent < 0) {
            g_root_handle = g_nodes[i].handle;
            return g_root_handle;
        }
    }
    return 0u;
}

/* ---- Public Exports: node properties ---- */

WASM_EXPORT HRESULT UiaNodeSetName(UINT32 handle, const BYTE *name) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    uia_str_copy_b(g_nodes[slot].name, UIA_MAX_NAME, name);
    uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                   UIA_NAME_PROPERTY_ID, 0, (INT32)uia_str_len_b(g_nodes[slot].name, UIA_MAX_NAME));
    return S_OK;
}

WASM_EXPORT UINT32 UiaNodeGetName(UINT32 handle, BYTE *out_buf, UINT32 out_cap) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        if (out_buf != 0 && out_cap > 0u) {
            out_buf[0] = 0u;
        }
        return 0u;
    }
    UINT32 len = uia_str_len_b(g_nodes[slot].name, UIA_MAX_NAME);
    if (out_buf != 0 && out_cap > 0u) {
        uia_str_copy_b(out_buf, out_cap, g_nodes[slot].name);
    }
    return len;
}

WASM_EXPORT HRESULT UiaNodeSetAutomationId(UINT32 handle, const BYTE *auto_id) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    uia_str_copy_b(g_nodes[slot].automation_id, UIA_MAX_AUTOID, auto_id);
    uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                   UIA_AUTOMATION_ID_PROPERTY_ID, 0,
                   (INT32)uia_str_len_b(g_nodes[slot].automation_id, UIA_MAX_AUTOID));
    return S_OK;
}

WASM_EXPORT UINT32 UiaNodeGetAutomationId(UINT32 handle, BYTE *out_buf, UINT32 out_cap) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        if (out_buf != 0 && out_cap > 0u) {
            out_buf[0] = 0u;
        }
        return 0u;
    }
    UINT32 len = uia_str_len_b(g_nodes[slot].automation_id, UIA_MAX_AUTOID);
    if (out_buf != 0 && out_cap > 0u) {
        uia_str_copy_b(out_buf, out_cap, g_nodes[slot].automation_id);
    }
    return len;
}

WASM_EXPORT HRESULT UiaNodeSetBounds(UINT32 handle, INT32 x, INT32 y, INT32 width, INT32 height) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (width < 0 || height < 0) {
        return E_INVALIDARG;
    }
    g_nodes[slot].x = x;
    g_nodes[slot].y = y;
    g_nodes[slot].width = width;
    g_nodes[slot].height = height;
    uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                   UIA_BOUNDING_RECTANGLE_PROPERTY_ID, 0, 1);
    return S_OK;
}

WASM_EXPORT HRESULT UiaNodeGetBounds(UINT32 handle, INT32 *out_rect4) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (out_rect4 == 0) {
        return E_POINTER;
    }
    out_rect4[0] = g_nodes[slot].x;
    out_rect4[1] = g_nodes[slot].y;
    out_rect4[2] = g_nodes[slot].width;
    out_rect4[3] = g_nodes[slot].height;
    return S_OK;
}

WASM_EXPORT HRESULT UiaNodeSetControlType(UINT32 handle, UINT32 control_type_id) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (!UiaIsValidControlTypeId(control_type_id)) {
        return E_INVALIDARG;
    }
    UINT32 old_ct = g_nodes[slot].control_type;
    g_nodes[slot].control_type = control_type_id;
    if (old_ct != control_type_id) {
        uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                       UIA_CONTROL_TYPE_PROPERTY_ID, (INT32)old_ct, (INT32)control_type_id);
    }
    return S_OK;
}

WASM_EXPORT UINT32 UiaNodeGetControlType(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return 0u;
    }
    return g_nodes[slot].control_type;
}

WASM_EXPORT HRESULT UiaNodeSetFlags(UINT32 handle, BYTE flags) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    BYTE old_flags = g_nodes[slot].flags;
    /* Preserve HAS_FOCUS bit; focus changes go through UiaNodeSetFocus/ClearFocus. */
    BYTE next_flags = (BYTE)((flags & (BYTE)(~UIA_FLAG_HAS_FOCUS)) | (old_flags & UIA_FLAG_HAS_FOCUS));
    g_nodes[slot].flags = next_flags;
    if ((old_flags & UIA_FLAG_ENABLED) != (next_flags & UIA_FLAG_ENABLED)) {
        uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                       UIA_IS_ENABLED_PROPERTY_ID,
                       (old_flags & UIA_FLAG_ENABLED) ? 1 : 0,
                       (next_flags & UIA_FLAG_ENABLED) ? 1 : 0);
    }
    if ((old_flags & UIA_FLAG_OFFSCREEN) != (next_flags & UIA_FLAG_OFFSCREEN)) {
        uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                       UIA_IS_OFFSCREEN_PROPERTY_ID,
                       (old_flags & UIA_FLAG_OFFSCREEN) ? 1 : 0,
                       (next_flags & UIA_FLAG_OFFSCREEN) ? 1 : 0);
    }
    return S_OK;
}

WASM_EXPORT BYTE UiaNodeGetFlags(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return 0u;
    }
    return g_nodes[slot].flags;
}

WASM_EXPORT HRESULT UiaNodeSetPatterns(UINT32 handle, UINT32 mask_lo, UINT32 mask_hi) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    g_nodes[slot].pattern_mask = ((uint64_t)mask_hi << 32) | (uint64_t)mask_lo;
    return S_OK;
}

WASM_EXPORT BYTE UiaNodeHasPattern(UINT32 handle, UINT32 pattern_id) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return 0u;
    }
    if (pattern_id < UIA_INVOKE_PATTERN_ID || pattern_id >= UIA_INVOKE_PATTERN_ID + 64u) {
        return 0u;
    }
    return ((g_nodes[slot].pattern_mask >> (pattern_id - UIA_INVOKE_PATTERN_ID)) & 1ull) != 0ull ? 1u : 0u;
}

WASM_EXPORT HRESULT UiaNodeSetHwnd(UINT32 handle, UINT32 hwnd, UINT32 pid) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    g_nodes[slot].hwnd = hwnd;
    g_nodes[slot].pid = pid;
    return S_OK;
}

WASM_EXPORT UINT32 UiaNodeGetHwnd(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return 0u;
    }
    return g_nodes[slot].hwnd;
}

WASM_EXPORT HRESULT UiaNodeGetIntProperty(UINT32 handle, UINT32 property_id, INT32 *out_val) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (out_val == 0) {
        return E_POINTER;
    }
    const UiaNode *n = &g_nodes[slot];
    switch (property_id) {
    case UIA_RUNTIME_ID_PROPERTY_ID:         *out_val = (INT32)n->runtime_id; return S_OK;
    case UIA_PROCESS_ID_PROPERTY_ID:         *out_val = (INT32)n->pid; return S_OK;
    case UIA_CONTROL_TYPE_PROPERTY_ID:       *out_val = (INT32)n->control_type; return S_OK;
    case UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID: *out_val = (n->flags & UIA_FLAG_HAS_FOCUS) ? 1 : 0; return S_OK;
    case UIA_IS_KEYBOARD_FOCUSABLE_PROP_ID:  *out_val = (n->flags & UIA_FLAG_FOCUSABLE) ? 1 : 0; return S_OK;
    case UIA_IS_ENABLED_PROPERTY_ID:         *out_val = (n->flags & UIA_FLAG_ENABLED) ? 1 : 0; return S_OK;
    case UIA_IS_CONTROL_ELEMENT_PROPERTY_ID: *out_val = (n->flags & UIA_FLAG_IS_CONTROL) ? 1 : 0; return S_OK;
    case UIA_IS_CONTENT_ELEMENT_PROPERTY_ID: *out_val = (n->flags & UIA_FLAG_IS_CONTENT) ? 1 : 0; return S_OK;
    case UIA_IS_PASSWORD_PROPERTY_ID:        *out_val = (n->flags & UIA_FLAG_IS_PASSWORD) ? 1 : 0; return S_OK;
    case UIA_NATIVE_WINDOW_HANDLE_PROP_ID:   *out_val = (INT32)n->hwnd; return S_OK;
    case UIA_IS_OFFSCREEN_PROPERTY_ID:       *out_val = (n->flags & UIA_FLAG_OFFSCREEN) ? 1 : 0; return S_OK;
    default: {
        UINT32 pat_id = uia_pattern_avail_prop_to_id(property_id);
        if (pat_id != 0u) {
            *out_val = UiaNodeHasPattern(handle, pat_id) ? 1 : 0;
            return S_OK;
        }
        return UIA_E_NOTSUPPORTED;
    }
    }
}

WASM_EXPORT HRESULT UiaNodeGetClickablePoint(UINT32 handle, INT32 *out_xy2) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (out_xy2 == 0) {
        return E_POINTER;
    }
    const UiaNode *n = &g_nodes[slot];
    if ((n->flags & UIA_FLAG_OFFSCREEN) != 0u || n->width <= 0 || n->height <= 0) {
        return UIA_E_NOCLICKABLEPOINT;
    }
    out_xy2[0] = n->x + n->width / 2;
    out_xy2[1] = n->y + n->height / 2;
    return S_OK;
}

/* ---- Public Exports: focus ---- */

WASM_EXPORT HRESULT UiaNodeSetFocus(UINT32 handle) {
    INT32 slot = uia_resolve_handle(handle);
    if (slot < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if ((g_nodes[slot].flags & UIA_FLAG_ENABLED) == 0u) {
        return UIA_E_ELEMENTNOTENABLED;
    }
    if ((g_nodes[slot].flags & UIA_FLAG_FOCUSABLE) == 0u) {
        return UIA_E_INVALIDOPERATION;
    }
    if (g_focused_handle == handle) {
        return S_OK;
    }
    UINT32 prev_handle = g_focused_handle;
    INT32 prev_slot = uia_resolve_handle(prev_handle);
    if (prev_slot >= 0) {
        g_nodes[prev_slot].flags &= (BYTE)(~UIA_FLAG_HAS_FOCUS);
        uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, prev_handle,
                       UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID, 1, 0);
    }
    g_focused_handle = handle;
    g_nodes[slot].flags |= UIA_FLAG_HAS_FOCUS;
    uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle,
                   UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID, 0, 1);
    uia_push_event(UIA_AUTOMATION_FOCUS_CHANGED_EVID, handle,
                   0u, (INT32)prev_handle, (INT32)handle);
    return S_OK;
}

WASM_EXPORT UINT32 UiaGetFocusedNode(void) {
    if (uia_resolve_handle(g_focused_handle) < 0) {
        g_focused_handle = 0u;
    }
    return g_focused_handle;
}

WASM_EXPORT HRESULT UiaNodeClearFocus(void) {
    if (g_focused_handle == 0u) {
        return S_OK;
    }
    UINT32 prev_handle = g_focused_handle;
    INT32 prev_slot = uia_resolve_handle(prev_handle);
    if (prev_slot >= 0) {
        g_nodes[prev_slot].flags &= (BYTE)(~UIA_FLAG_HAS_FOCUS);
        uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, prev_handle,
                       UIA_HAS_KEYBOARD_FOCUS_PROPERTY_ID, 1, 0);
    }
    g_focused_handle = 0u;
    uia_push_event(UIA_AUTOMATION_FOCUS_CHANGED_EVID, 0u, 0u, (INT32)prev_handle, 0);
    return S_OK;
}

/* ---- Public Exports: TreeScope search ---- */

WASM_EXPORT UINT32 UiaFindFirstByControlType(UINT32 root_handle, UINT32 scope, UINT32 control_type_id) {
    INT32 slot = uia_resolve_handle(root_handle);
    if (slot < 0) {
        return 0u;
    }
    UiaMatchSpec spec = { 1u, control_type_id, 0 };
    UINT32 found = 0u;
    return uia_search_scope(slot, scope, &spec, &found, 1u) > 0u ? found : 0u;
}

WASM_EXPORT UINT32 UiaFindAllByControlType(UINT32 root_handle, UINT32 scope, UINT32 control_type_id,
                                           UINT32 *out_handles, UINT32 out_cap) {
    INT32 slot = uia_resolve_handle(root_handle);
    if (slot < 0 || out_handles == 0 || out_cap == 0u) {
        return 0u;
    }
    UiaMatchSpec spec = { 1u, control_type_id, 0 };
    return uia_search_scope(slot, scope, &spec, out_handles, out_cap);
}

WASM_EXPORT UINT32 UiaFindFirstByName(UINT32 root_handle, UINT32 scope, const BYTE *name) {
    INT32 slot = uia_resolve_handle(root_handle);
    if (slot < 0 || name == 0) {
        return 0u;
    }
    UiaMatchSpec spec = { 2u, 0u, name };
    UINT32 found = 0u;
    return uia_search_scope(slot, scope, &spec, &found, 1u) > 0u ? found : 0u;
}

WASM_EXPORT UINT32 UiaFindFirstByAutomationId(UINT32 root_handle, UINT32 scope, const BYTE *auto_id) {
    INT32 slot = uia_resolve_handle(root_handle);
    if (slot < 0 || auto_id == 0) {
        return 0u;
    }
    UiaMatchSpec spec = { 3u, 0u, auto_id };
    UINT32 found = 0u;
    return uia_search_scope(slot, scope, &spec, &found, 1u) > 0u ? found : 0u;
}

WASM_EXPORT UINT32 UiaFindAllByPattern(UINT32 root_handle, UINT32 scope, UINT32 pattern_id,
                                       UINT32 *out_handles, UINT32 out_cap) {
    INT32 slot = uia_resolve_handle(root_handle);
    if (slot < 0 || out_handles == 0 || out_cap == 0u) {
        return 0u;
    }
    UiaMatchSpec spec = { 4u, pattern_id, 0 };
    return uia_search_scope(slot, scope, &spec, out_handles, out_cap);
}

/* ---- Public Exports: hit testing ---- */

WASM_EXPORT UINT32 UiaHitTest(UINT32 root_handle, INT32 px, INT32 py) {
    INT32 slot = uia_resolve_handle(root_handle);
    if (slot < 0) {
        return 0u;
    }
    INT32 hit = uia_hittest_subtree(slot, px, py, 0u);
    return hit >= 0 ? g_nodes[hit].handle : 0u;
}

WASM_EXPORT UINT32 UiaElementFromPoint(INT32 px, INT32 py) {
    UINT32 root = UiaNodeGetRoot();
    if (root == 0u) {
        return 0u;
    }
    return UiaHitTest(root, px, py);
}

/* ---- Public Exports: event queue ---- */

WASM_EXPORT HRESULT UiaRaiseAutomationEvent(UINT32 handle, UINT32 event_id) {
    if (uia_resolve_handle(handle) < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (!UiaIsValidEventId(event_id)) {
        return E_INVALIDARG;
    }
    uia_push_event(event_id, handle, 0u, 0, 0);
    return S_OK;
}

WASM_EXPORT HRESULT UiaRaisePropertyChangedEvent(UINT32 handle, UINT32 property_id,
                                                 INT32 old_val, INT32 new_val) {
    if (uia_resolve_handle(handle) < 0) {
        return UIA_E_ELEMENTNOTAVAILABLE;
    }
    if (!UiaIsValidPropertyId(property_id)) {
        return E_INVALIDARG;
    }
    uia_push_event(UIA_AUTOMATION_PROP_CHANGED_EVENT_ID, handle, property_id, old_val, new_val);
    return S_OK;
}

WASM_EXPORT UINT32 UiaEventQueueCount(void) {
    return g_ev_count;
}

WASM_EXPORT HRESULT UiaEventQueuePop(UINT32 *out_rec6) {
    if (out_rec6 == 0) {
        return E_POINTER;
    }
    if (g_ev_count == 0u) {
        return S_FALSE;
    }
    const UiaEventRecord *rec = &g_events_q[g_ev_head];
    out_rec6[0] = rec->event_id;
    out_rec6[1] = rec->node_handle;
    out_rec6[2] = rec->property_id;
    out_rec6[3] = (UINT32)rec->old_val;
    out_rec6[4] = (UINT32)rec->new_val;
    out_rec6[5] = rec->seq;
    g_ev_head = (g_ev_head + 1u) % UIA_EVENT_QUEUE_CAP;
    --g_ev_count;
    return S_OK;
}

WASM_EXPORT void UiaEventQueueClear(void) {
    g_ev_head = 0u;
    g_ev_count = 0u;
}
