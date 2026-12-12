//! Windows Accessibility Subsystems for vibeOS.
//!
//! Submodules:
//! - [`uia_msaa`]: `uiautomationcore.dll` UI Automation tree, control types,
//!   patterns (`Invoke`, `Value`, `Toggle`, `Selection`, `Scroll`), composable
//!   conditions, and event subscriptions, plus `oleacc.dll` MSAA `IAccessible`
//!   node table.
//! - [`sapi_mag_osk`]: `sapi.dll` Speech API TTS voice catalog and SSML queue,
//!   `magnification.dll` fullscreen zoom and 5x5 color matrix effects, and
//!   `osk.exe` On-Screen Keyboard layout and VK/Unicode emitter.
//!
//! Zero external crate dependencies; compiles cleanly for both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod sapi_mag_osk;
pub mod uia_msaa;

pub use sapi_mag_osk::{
    MagColorEffect, MagError, MagTransform, MagnificationEngine, OskEngine, OskKey, OskKeyEvent,
    OskKeySection, OskModifiers, SPF_ASYNC, SPF_DEFAULT, SPF_IS_FILENAME, SPF_IS_NOT_XML,
    SPF_IS_XML, SPF_NLP_SPEAK_PUNC, SPF_PERSIST_XML, SPF_PURGEBEFORESPEAK, SapiEngine,
    SapiUtterance, SapiVoice, UtteranceState, VK_ADD, VK_BACK, VK_CAPITAL, VK_CONTROL, VK_DECIMAL,
    VK_DELETE, VK_DIVIDE, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_INSERT, VK_LCONTROL, VK_LEFT,
    VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_MULTIPLY, VK_NEXT, VK_NUMLOCK, VK_NUMPAD0,
    VK_NUMPAD1, VK_NUMPAD2, VK_NUMPAD3, VK_NUMPAD4, VK_NUMPAD5, VK_NUMPAD6, VK_NUMPAD7, VK_NUMPAD8,
    VK_NUMPAD9, VK_OEM_1, VK_OEM_2, VK_OEM_3, VK_OEM_4, VK_OEM_5, VK_OEM_6, VK_OEM_7, VK_OEM_COMMA,
    VK_OEM_MINUS, VK_OEM_PERIOD, VK_OEM_PLUS, VK_PRIOR, VK_RCONTROL, VK_RETURN, VK_RIGHT, VK_RMENU,
    VK_RSHIFT, VK_SHIFT, VK_SPACE, VK_SUBTRACT, VK_TAB, VK_UP, VoiceAge, VoiceGender, strip_ssml,
};
pub use uia_msaa::{
    AccessibleId, AccessibleNode, AccessibleNodeSpec, CHILDID_SELF, Hwnd, InvokePattern, MsaaError,
    MsaaRect, OBJID_CLIENT, OBJID_MENU, OBJID_SYSMENU, OBJID_TITLEBAR, OBJID_WINDOW, OleAcc,
    ROLE_SYSTEM_CHECKBUTTON, ROLE_SYSTEM_CLIENT, ROLE_SYSTEM_COMBOBOX, ROLE_SYSTEM_DIALOG,
    ROLE_SYSTEM_LIST, ROLE_SYSTEM_LISTITEM, ROLE_SYSTEM_MENUBAR, ROLE_SYSTEM_MENUITEM,
    ROLE_SYSTEM_MENUPOPUP, ROLE_SYSTEM_OUTLINE, ROLE_SYSTEM_OUTLINEITEM, ROLE_SYSTEM_PAGETAB,
    ROLE_SYSTEM_PAGETABLIST, ROLE_SYSTEM_PUSHBUTTON, ROLE_SYSTEM_RADIOBUTTON,
    ROLE_SYSTEM_SCROLLBAR, ROLE_SYSTEM_SLIDER, ROLE_SYSTEM_STATICTEXT, ROLE_SYSTEM_TEXT,
    ROLE_SYSTEM_TITLEBAR, ROLE_SYSTEM_TOOLBAR, ROLE_SYSTEM_WINDOW, STATE_SYSTEM_CHECKED,
    STATE_SYSTEM_COLLAPSED, STATE_SYSTEM_DEFAULT, STATE_SYSTEM_EXPANDED, STATE_SYSTEM_FOCUSABLE,
    STATE_SYSTEM_FOCUSED, STATE_SYSTEM_HOTTRACKED, STATE_SYSTEM_INVISIBLE, STATE_SYSTEM_MIXED,
    STATE_SYSTEM_NORMAL, STATE_SYSTEM_OFFSCREEN, STATE_SYSTEM_PRESSED, STATE_SYSTEM_READONLY,
    STATE_SYSTEM_SELECTABLE, STATE_SYSTEM_SELECTED, STATE_SYSTEM_UNAVAILABLE, ScrollAmount,
    ScrollPattern, SelectionItemPattern, SelectionPattern, TogglePattern, ToggleState, TreeScope,
    UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID, UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID,
    UIA_BUTTON_CONTROL_TYPE_ID, UIA_CHECKBOX_CONTROL_TYPE_ID, UIA_COMBOBOX_CONTROL_TYPE_ID,
    UIA_CUSTOM_CONTROL_TYPE_ID, UIA_DOCUMENT_CONTROL_TYPE_ID, UIA_EDIT_CONTROL_TYPE_ID,
    UIA_INVOKE_PATTERN_ID, UIA_INVOKED_EVENT_ID, UIA_LIST_CONTROL_TYPE_ID,
    UIA_LISTITEM_CONTROL_TYPE_ID, UIA_MENU_CLOSED_EVENT_ID, UIA_MENU_CONTROL_TYPE_ID,
    UIA_MENU_OPENED_EVENT_ID, UIA_MENUITEM_CONTROL_TYPE_ID, UIA_PANE_CONTROL_TYPE_ID,
    UIA_RADIOBUTTON_CONTROL_TYPE_ID, UIA_SCROLL_PATTERN_ID, UIA_SCROLLBAR_CONTROL_TYPE_ID,
    UIA_SELECTION_ITEM_PATTERN_ID, UIA_SELECTION_ITEM_SELECTED_EVENT_ID, UIA_SELECTION_PATTERN_ID,
    UIA_SLIDER_CONTROL_TYPE_ID, UIA_STRUCTURE_CHANGED_EVENT_ID, UIA_TAB_CONTROL_TYPE_ID,
    UIA_TABITEM_CONTROL_TYPE_ID, UIA_TEXT_CHANGED_EVENT_ID, UIA_TEXT_CONTROL_TYPE_ID,
    UIA_TOGGLE_PATTERN_ID, UIA_TOOLBAR_CONTROL_TYPE_ID, UIA_TREE_CONTROL_TYPE_ID,
    UIA_TREEITEM_CONTROL_TYPE_ID, UIA_VALUE_PATTERN_ID, UIA_WINDOW_CLOSED_EVENT_ID,
    UIA_WINDOW_CONTROL_TYPE_ID, UIA_WINDOW_OPENED_EVENT_ID, UiaAutomationEvent, UiaCondition,
    UiaControlType, UiaElement, UiaElementId, UiaElementSpec, UiaError, UiaEventSubscription,
    UiaPatterns, UiaPropertyId, UiaPropertyValue, UiaRect, UiAutomationCore, ValuePattern,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn narrator_magnifier_and_osk_accessibility_pipeline() {
        let mut uia = UiAutomationCore::new();
        let root = uia.root_id();

        let dialog = uia
            .add_element(
                root,
                UiaElementSpec::new(UiaControlType::Window, "Run")
                    .with_automation_id("RunDialog")
                    .with_hwnd(0x9001)
                    .with_rect(UiaRect::new(200.0, 200.0, 400.0, 200.0)),
            )
            .unwrap();

        let edit = uia
            .add_element(
                dialog,
                UiaElementSpec::new(UiaControlType::Edit, "Open")
                    .with_automation_id("RunEdit")
                    .with_hwnd(0x9002)
                    .with_rect(UiaRect::new(260.0, 260.0, 300.0, 24.0))
                    .with_patterns(UiaPatterns {
                        value: Some(ValuePattern::default()),
                        ..UiaPatterns::default()
                    }),
            )
            .unwrap();

        let ok_btn = uia
            .add_element(
                dialog,
                UiaElementSpec::new(UiaControlType::Button, "OK")
                    .with_automation_id("RunOk")
                    .with_rect(UiaRect::new(400.0, 340.0, 80.0, 28.0))
                    .with_patterns(UiaPatterns {
                        invoke: Some(InvokePattern::default()),
                        ..UiaPatterns::default()
                    }),
            )
            .unwrap();

        // Subscribe to focus events and announce focused elements via SAPI.
        let focus_sub = uia
            .add_automation_event_handler(
                UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID,
                dialog,
                TreeScope::Subtree,
            )
            .unwrap();

        uia.set_focus(edit).unwrap();
        let events = uia.take_events(focus_sub).unwrap();
        assert_eq!(events.len(), 1);
        let focused = uia.get_element(events[0].element_id).unwrap();

        let mut sapi = SapiEngine::new();
        sapi.set_voice_by_name("Microsoft Zira");
        sapi.speak(
            &format!("<speak>Focused <emphasis>{}</emphasis> edit box</speak>", focused.name),
            SPF_DEFAULT | SPF_IS_XML,
        );
        assert_eq!(
            sapi.history().last().unwrap().spoken_text,
            "Focused Open edit box"
        );

        // Type "cmd" via the On-Screen Keyboard into the UIA Edit element.
        let mut osk = OskEngine::new();
        osk.press_key("KeyC").unwrap();
        osk.press_key("KeyM").unwrap();
        osk.press_key("KeyD").unwrap();
        uia.set_value(edit, osk.collected_text()).unwrap();
        assert_eq!(uia.get_value(edit).unwrap(), "cmd");

        // Mirror the UIA dialog into MSAA and verify point/window queries.
        let mut oleacc = OleAcc::new();
        let msaa_dialog = oleacc.import_from_uia(&uia, dialog).unwrap();
        assert_eq!(oleacc.acc_name(msaa_dialog).unwrap(), "Run");
        assert_eq!(
            oleacc.accessible_object_from_window(0x9002, OBJID_CLIENT),
            oleacc.accessible_object_from_point(270, 270)
        );

        // Center the Magnifier on the OK button and apply an invert filter.
        let mut mag = MagnificationEngine::new();
        assert!(mag.mag_initialize());
        let ok_rect = uia.get_element(ok_btn).unwrap().bounding_rect;
        mag.mag_set_fullscreen_transform(2.0, ok_rect.left as i32, ok_rect.top as i32)
            .unwrap();
        mag.mag_set_color_effect(MagColorEffect::invert()).unwrap();
        let (mx, my) = mag.screen_to_magnified(ok_rect.left as f32, ok_rect.top as f32);
        assert!((mx - 0.0).abs() < 1e-4 && (my - 0.0).abs() < 1e-4);

        assert_eq!(uia.invoke(ok_btn).unwrap(), 1);
    }
}
