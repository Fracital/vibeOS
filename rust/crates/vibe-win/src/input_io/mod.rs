//! Complete zero-dependency Rust Input & I/O Subsystem for vibeOS.
//!
//! Modules:
//! - [`keyboard`]: `keyboard.dll`, `kbdus.dll`, `kbdclass.sys` (PS/2 Set 1/Set 2, USB HID 0x07,
//!   256-byte sync/async state, LEDs, dead-key composition, `MapVirtualKeyEx`, `ToUnicodeEx`,
//!   `GetKeyNameText`, and `SendInput` with exact `lParam` bitfields).
//! - [`mouse_i8042`]: `mouse.dll`, `mouclass.sys`, `i8042prt.sys`, and the Single-Cursor
//!   Synchronizer (PS/2 keyboard + IntelliMouse 3/4-byte packets, packet-aligned overflow eviction,
//!   1:1 linear pointer engine, aspect-ratio viewport mapper, and strict single-cursor policy).
//! - [`hid_rawinput`]: `hidparse.sys`, Win32 Raw Input (`WM_INPUT`), `dinput8.dll`, and
//!   `xinput1_4.dll` (binary HID Report Descriptor parser, Raw Input manager, DirectInput8
//!   devices, and XInput 4-controller rumble & deadzone engine).

pub mod hid_rawinput;
pub mod keyboard;
pub mod mouse_i8042;

pub use hid_rawinput::{
    DI_OK, DIERR_INVALIDPARAM, DIERR_NOTACQUIRED, DIERR_OBJECTNOTFOUND, DIGDD_PEEK,
    DISCL_BACKGROUND, DISCL_EXCLUSIVE, DISCL_FOREGROUND, DISCL_NONEXCLUSIVE, DiDeviceGuid,
    DiDeviceObjectData, DiDeviceState, DiJoyState2, DiMouseState2, DirectInput8,
    ERROR_DEVICE_NOT_CONNECTED, ERROR_SUCCESS, HID_USAGE_GENERIC_GAMEPAD,
    HID_USAGE_GENERIC_JOYSTICK, HID_USAGE_GENERIC_KEYBOARD, HID_USAGE_GENERIC_MOUSE,
    HID_USAGE_GENERIC_POINTER, HID_USAGE_GENERIC_WHEEL, HID_USAGE_GENERIC_X, HID_USAGE_GENERIC_Y,
    HID_USAGE_GENERIC_Z, HID_USAGE_PAGE_BUTTON, HID_USAGE_PAGE_GENERIC, HID_USAGE_PAGE_KEYBOARD,
    HID_USAGE_PAGE_LED, HidCollectionNode, HidError, HidReportDescriptor, HidReportKind, HidpButtonCaps,
    HidpCaps, HidpValueCaps, ParsedHidReport, RI_KEY_BREAK, RI_KEY_E0, RI_KEY_E1, RI_KEY_MAKE,
    RI_MOUSE_LEFT_BUTTON_DOWN, RI_MOUSE_LEFT_BUTTON_UP, RI_MOUSE_MIDDLE_BUTTON_DOWN,
    RI_MOUSE_MIDDLE_BUTTON_UP, RI_MOUSE_RIGHT_BUTTON_DOWN, RI_MOUSE_RIGHT_BUTTON_UP,
    RI_MOUSE_WHEEL, RIDEV_CAPTUREMOUSE, RIDEV_INPUTSINK, RIDEV_NOHOTKEYS, RIDEV_NOLEGACY,
    RIDEV_PAGEONLY, RIDEV_REMOVE, RIM_TYPEHID, RIM_TYPEKEYBOARD, RIM_TYPEMOUSE, RawHid,
    RawInputData, RawInputDataCmd, RawInputDevice, RawInputDeviceInfo, RawInputDeviceInfoCmd,
    RawInputDeviceListEntry, RawInputError, RawInputHeader, RawInputManager, RawInputPacket,
    RawInputPayload, RawKeyboard, RawMouse, RegisteredPhysicalDevice, WM_INPUT,
    XINPUT_GAMEPAD_A, XINPUT_GAMEPAD_B, XINPUT_GAMEPAD_BACK, XINPUT_GAMEPAD_DPAD_DOWN,
    XINPUT_GAMEPAD_DPAD_LEFT, XINPUT_GAMEPAD_DPAD_RIGHT, XINPUT_GAMEPAD_DPAD_UP,
    XINPUT_GAMEPAD_LEFT_SHOULDER, XINPUT_GAMEPAD_LEFT_THUMB, XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE,
    XINPUT_GAMEPAD_RIGHT_SHOULDER, XINPUT_GAMEPAD_RIGHT_THUMB, XINPUT_GAMEPAD_RIGHT_THUMB_DEADZONE,
    XINPUT_GAMEPAD_START, XINPUT_GAMEPAD_TRIGGER_THRESHOLD, XINPUT_GAMEPAD_X, XINPUT_GAMEPAD_Y,
    XInputBatteryInfo, XInputCapabilities, XInputGamepad, XInputManager, XInputState,
    XInputVibration, XUSER_MAX_COUNT, hidp_get_caps, hidp_parse_input_report,
    normalize_thumbstick, normalize_trigger,
};
pub use keyboard::{
    DecodedKeyEvent, DeadAccent, HKL_US_ENGLISH, HKL_US_INTERNATIONAL, KEY_BREAK, KEY_E0, KEY_E1,
    KEY_MAKE, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, KEYEVENTF_UNICODE,
    KeyboardInput, KeyboardInputData, KeyboardLeds, KeyboardMessage, KeyboardState, MapVkType,
    Ps2Set1Decoder, Ps2Set2Decoder, ToUnicodeResult, VK_0, VK_1, VK_2, VK_3, VK_4, VK_5, VK_6,
    VK_7, VK_8, VK_9, VK_A, VK_ADD, VK_APPS, VK_B, VK_BACK, VK_BROWSER_BACK,
    VK_BROWSER_FAVORITES, VK_BROWSER_FORWARD, VK_BROWSER_HOME, VK_BROWSER_REFRESH,
    VK_BROWSER_SEARCH, VK_BROWSER_STOP, VK_C, VK_CANCEL, VK_CAPITAL, VK_CLEAR, VK_CONTROL, VK_D,
    VK_DECIMAL, VK_DELETE, VK_DIVIDE, VK_DOWN, VK_E, VK_END, VK_ESCAPE, VK_EXECUTE, VK_F, VK_F1,
    VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_F10, VK_F11, VK_F12, VK_F13,
    VK_F14, VK_F15, VK_F16, VK_F17, VK_F18, VK_F19, VK_F20, VK_F21, VK_F22, VK_F23, VK_F24, VK_G,
    VK_H, VK_HELP, VK_HOME, VK_I, VK_INSERT, VK_J, VK_K, VK_L, VK_LAUNCH_APP1, VK_LAUNCH_APP2,
    VK_LAUNCH_MAIL, VK_LAUNCH_MEDIA_SELECT, VK_LBUTTON, VK_LCONTROL, VK_LEFT, VK_LMENU, VK_LSHIFT,
    VK_LWIN, VK_M, VK_MBUTTON, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK,
    VK_MEDIA_STOP, VK_MENU, VK_MULTIPLY, VK_N, VK_NEXT, VK_NUMLOCK, VK_NUMPAD0, VK_NUMPAD1,
    VK_NUMPAD2, VK_NUMPAD3, VK_NUMPAD4, VK_NUMPAD5, VK_NUMPAD6, VK_NUMPAD7, VK_NUMPAD8, VK_NUMPAD9,
    VK_O, VK_OEM_1, VK_OEM_2, VK_OEM_3, VK_OEM_4, VK_OEM_5, VK_OEM_6, VK_OEM_7, VK_OEM_8,
    VK_OEM_102, VK_OEM_COMMA, VK_OEM_MINUS, VK_OEM_PERIOD, VK_OEM_PLUS, VK_P, VK_PACKET, VK_PAUSE,
    VK_PRINT, VK_PRIOR, VK_Q, VK_R, VK_RBUTTON, VK_RCONTROL, VK_RETURN, VK_RIGHT, VK_RMENU,
    VK_RSHIFT, VK_RWIN, VK_S, VK_SCROLL, VK_SELECT, VK_SEPARATOR, VK_SHIFT, VK_SLEEP, VK_SNAPSHOT,
    VK_SPACE, VK_SUBTRACT, VK_T, VK_TAB, VK_U, VK_UP, VK_V, VK_VOLUME_DOWN, VK_VOLUME_MUTE,
    VK_VOLUME_UP, VK_W, VK_X, VK_XBUTTON1, VK_XBUTTON2, VK_Y, VK_Z, WM_CHAR, WM_DEADCHAR,
    WM_KEYDOWN, WM_KEYUP, WM_SYSCHAR, WM_SYSDEADCHAR, WM_SYSKEYDOWN, WM_SYSKEYUP, hid_usage_to_vk,
    ps2_set1_to_vk, ps2_set2_to_set1, ps2_set2_to_vk, vk_to_hid_usage, vk_to_ps2_set1,
};
pub use mouse_i8042::{
    CursorOwner, I8042_CCB_DISABLE_AUX, I8042_CCB_DISABLE_KBD, I8042_CCB_IRQ1, I8042_CCB_IRQ12,
    I8042_CCB_SYS, I8042_CCB_TRANSLATE, I8042_STAT_A2, I8042_STAT_AUX_OBF, I8042_STAT_IBF,
    I8042_STAT_OBF, I8042_STAT_PARITY, I8042_STAT_SYS, I8042_STAT_TIMEOUT, I8042Controller,
    MK_CONTROL, MK_LBUTTON, MK_MBUTTON, MK_RBUTTON, MK_SHIFT, MK_XBUTTON1, MK_XBUTTON2,
    MouseButton, MouseButtons, MouseCursorEngine, MouseInputData, MouseMessage, PS2_ACK,
    PS2_RESEND, PS2_SELF_TEST_OK, Ps2MouseMode, Ps2MousePacket, SingleCursorPolicy,
    ViewportMapper, ViewportRect, WHEEL_DELTA, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP,
    WM_MBUTTONDBLCLK, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL,
    WM_RBUTTONDBLCLK, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_XBUTTONDBLCLK, WM_XBUTTONDOWN,
    WM_XBUTTONUP, XBUTTON1, XBUTTON2,
};

/// Unified Input & I/O subsystem facade combining keyboard, i8042/mouse/single-cursor,
/// Raw Input, DirectInput 8, and XInput 1.4.
#[derive(Debug, Clone)]
pub struct InputIoSubsystem {
    pub keyboard: KeyboardState,
    pub i8042: I8042Controller,
    pub mouse: MouseCursorEngine,
    pub raw_input: RawInputManager,
    pub direct_input: DirectInput8,
    pub xinput: XInputManager,
}

impl InputIoSubsystem {
    pub fn new(host_width: f64, host_height: f64, guest_width: u32, guest_height: u32) -> Self {
        Self {
            keyboard: KeyboardState::new(),
            i8042: I8042Controller::new(),
            mouse: MouseCursorEngine::new(host_width, host_height, guest_width, guest_height),
            raw_input: RawInputManager::new(),
            direct_input: DirectInput8::new(),
            xinput: XInputManager::new(),
        }
    }

    /// Feeds a USB HID keyboard usage press/release through `KeyboardState`, `I8042Controller`,
    /// `DirectInput8`, and `RawInputManager`, returning the resulting Win32 keyboard messages.
    pub fn dispatch_hid_key(
        &mut self,
        hid_usage: u8,
        down: bool,
        timestamp_ms: u32,
    ) -> Vec<KeyboardMessage> {
        let vk = hid_usage_to_vk(hid_usage);
        if vk == 0 {
            return Vec::new();
        }
        let (scan, ext) = vk_to_ps2_set1(vk);
        let mut flags = 0u32;
        if ext {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if !down {
            flags |= KEYEVENTF_KEYUP;
        }
        let msgs = self.keyboard.send_input_keyboard(&[KeyboardInput {
            vk: vk as u16,
            scan: scan as u16,
            flags,
            time: timestamp_ms,
            extra_info: 0,
        }]);

        // Mirror to i8042 PS/2 Set 1 output buffer.
        if ext {
            self.i8042.inject_keyboard_byte(0xE0);
        }
        self.i8042
            .inject_keyboard_byte(if down { scan } else { scan | 0x80 });

        // Mirror to DirectInput8 keyboard devices.
        self.direct_input
            .push_keyboard_event(scan, down, timestamp_ms);

        // Mirror to Raw Input if a keyboard device handle exists.
        if let Some(kbd_dev) = self
            .raw_input
            .get_raw_input_device_list()
            .into_iter()
            .find(|d| d.device_type == RIM_TYPEKEYBOARD)
        {
            let mut ri_flags = if down { RI_KEY_MAKE } else { RI_KEY_BREAK };
            if ext {
                ri_flags |= RI_KEY_E0;
            }
            self.raw_input.post_raw_input(
                kbd_dev.device_handle,
                RawInputPayload::Keyboard(RawKeyboard {
                    make_code: scan as u16,
                    flags: ri_flags,
                    reserved: 0,
                    vkey: vk as u16,
                    message: if down { WM_KEYDOWN } else { WM_KEYUP },
                    extra_information: 0,
                }),
            );
        }

        msgs
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn end_to_end_hid_key_reaches_win32_i8042_dinput_and_rawinput() {
        let mut sub = InputIoSubsystem::new(1280.0, 720.0, 800, 600);
        let di_kbd = sub.direct_input.create_device(DiDeviceGuid::SysKeyboard);
        assert_eq!(sub.direct_input.acquire(di_kbd), DI_OK);

        // Press Shift (HID 0xE1) then 'a' (HID 0x04) -> produces 'A'
        let _ = sub.dispatch_hid_key(0xE1, true, 10);
        let msgs = sub.dispatch_hid_key(0x04, true, 20);
        assert!(msgs.iter().any(|m| m.msg == WM_KEYDOWN && m.wparam == VK_A as u32));
        assert!(msgs.iter().any(|m| m.msg == WM_CHAR && m.wparam == 'A' as u32));

        // i8042 received Shift make (0x2A) and A make (0x1E)
        assert_eq!(sub.i8042.read_data(), Some(0x2A));
        assert_eq!(sub.i8042.read_data(), Some(0x1E));

        // DirectInput8 sees DIK_A (0x1E) pressed
        if let Ok(DiDeviceState::Keyboard(state)) = sub.direct_input.get_device_state(di_kbd) {
            assert_eq!(state[0x1E], 0x80);
            assert_eq!(state[0x2A], 0x80);
        } else {
            panic!("expected DirectInput8 keyboard state");
        }

        // Raw Input recorded both events (packet handle 2 is VK_A)
        let raw = sub
            .raw_input
            .get_raw_input_data(2, RawInputDataCmd::Input)
            .unwrap();
        match raw {
            RawInputData::Input(pkt) => {
                assert_eq!(pkt.header.device_type, RIM_TYPEKEYBOARD);
                match pkt.payload {
                    RawInputPayload::Keyboard(rk) => {
                        assert_eq!(rk.vkey, VK_A as u16);
                        assert_eq!(rk.make_code, 0x1E);
                    }
                    _ => panic!("expected keyboard payload"),
                }
            }
            _ => panic!("expected full packet"),
        }
    }

    #[test]
    fn end_to_end_mouse_single_cursor_and_i8042_explorer_pipeline() {
        let mut sub = InputIoSubsystem::new(1600.0, 900.0, 1024, 768);

        // Upgrade i8042 mouse to IntelliMouse Explorer (200-100-80 then 200-200-80) and enable.
        for &(c, v) in &[
            (0xF3u8, 200u8),
            (0xF3, 100),
            (0xF3, 80),
            (0xF3, 200),
            (0xF3, 200),
            (0xF3, 80),
        ] {
            sub.i8042.write_command(0xD4);
            sub.i8042.write_data(c);
            assert_eq!(sub.i8042.read_data(), Some(PS2_ACK));
            sub.i8042.write_command(0xD4);
            sub.i8042.write_data(v);
            assert_eq!(sub.i8042.read_data(), Some(PS2_ACK));
        }
        sub.i8042.write_command(0xD4);
        sub.i8042.write_data(0xF4);
        assert_eq!(sub.i8042.read_data(), Some(PS2_ACK));
        assert_eq!(sub.i8042.mouse_mode, Ps2MouseMode::IntelliMouseExplorer);

        // Move inside letterboxed viewport -> GuestOnly cursor, invariant holds.
        let m = sub.mouse.move_host_absolute(800.0, 450.0);
        assert_eq!(m.msg, WM_MOUSEMOVE);
        assert_eq!(sub.mouse.policy.owner(), CursorOwner::GuestOnly);
        assert!(sub.mouse.policy.invariant_holds());

        // Inject relative packet into i8042 and decode back.
        let pkt = Ps2MousePacket::from_screen_delta(
            MouseButtons {
                left: true,
                x2: true,
                ..Default::default()
            },
            10,
            -5,
            2,
        );
        assert!(sub.i8042.inject_mouse_packet(pkt));
        let wire = [
            sub.i8042.read_data().unwrap(),
            sub.i8042.read_data().unwrap(),
            sub.i8042.read_data().unwrap(),
            sub.i8042.read_data().unwrap(),
        ];
        let decoded = Ps2MousePacket::decode(&wire, Ps2MouseMode::IntelliMouseExplorer).unwrap();
        assert_eq!(decoded.dx, 10);
        assert_eq!(decoded.dy_screen(), -5);
        assert_eq!(decoded.dz, 2);
        assert!(decoded.buttons.left && decoded.buttons.x2);
    }

    #[test]
    fn end_to_end_xinput_4_controllers_and_hid_report_parsing() {
        let mut sub = InputIoSubsystem::new(800.0, 600.0, 800, 600);
        for slot in 0..4u32 {
            sub.xinput.update_gamepad(
                slot,
                XInputGamepad {
                    buttons: XINPUT_GAMEPAD_START | XINPUT_GAMEPAD_A,
                    right_trigger: 200,
                    thumb_lx: 16384,
                    thumb_ly: 0,
                    ..Default::default()
                },
            );
            sub.xinput
                .xinput_set_state(
                    slot,
                    XInputVibration {
                        left_motor_speed: 10000 * (slot as u16 + 1),
                        right_motor_speed: 5000,
                    },
                )
                .unwrap();
            let state = sub.xinput.xinput_get_state(slot).unwrap();
            assert_eq!(state.packet_number, 1);
            assert!(state.gamepad.buttons & XINPUT_GAMEPAD_A != 0);
        }

        // Verify HID descriptor parsing end-to-end.
        let desc = HidReportDescriptor::parse(&HidReportDescriptor::standard_mouse_descriptor())
            .unwrap();
        let caps = hidp_get_caps(&desc);
        assert_eq!(caps.input_report_byte_length, 4);
        let parsed = hidp_parse_input_report(&desc, &[0x02, 5, 0xFB, 1]).unwrap();
        assert_eq!(parsed.pressed_buttons, vec![(HID_USAGE_PAGE_BUTTON, 2)]);
        assert_eq!(parsed.values[0].2, 5);
        assert_eq!(parsed.values[1].2, -5);
        assert_eq!(parsed.values[2].2, 1);
    }
}
