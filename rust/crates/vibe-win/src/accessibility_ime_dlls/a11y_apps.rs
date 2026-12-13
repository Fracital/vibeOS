//! Built-in Windows Accessibility Applications:
//! - `osk.exe` (On-Screen Keyboard)
//! - `narrator.exe` (Windows Narrator)
//! - `magnify.exe` (Windows Magnifier)

use std::collections::VecDeque;

use super::msaa_uia::{
    Point, Rect, UiaEventRecord, UiaProviderNode, UiaVariant, UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID,
    UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID, UIA_CONTROL_TYPE_PROPERTY_ID,
    UIA_INVOKE_INVOKED_EVENT_ID, UIA_NAME_PROPERTY_ID, UIA_VALUE_VALUE_PROPERTY_ID,
};

// ============================================================================
// 12. osk.exe (On-Screen Keyboard)
// ============================================================================

/// OSK input activation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OskInputMode {
    Click,
    Hover { dwell_ms: u32 },
    Scan { interval_ms: u32 },
}

/// Sticky modifier state on `osk.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct OskModifierState {
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub win: bool,
    pub caps_lock: bool,
}

/// A virtual key button in the OSK layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OskVirtualKey {
    pub vk_code: u16,
    pub label: String,
    pub shifted_label: String,
    pub row: u8,
    pub col: u8,
    pub is_modifier: bool,
}

/// Injected key event emitted by `osk.exe` (analogous to `SendInput`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InjectedKeyEvent {
    pub vk_code: u16,
    pub modifiers: OskModifierState,
    pub output_char: Option<char>,
}

/// `osk.exe` On-Screen Keyboard engine.
#[derive(Debug, Clone)]
pub struct OskExe {
    visible: bool,
    mode: OskInputMode,
    modifiers: OskModifierState,
    keys: Vec<OskVirtualKey>,
    scan_index: usize,
    injected_events: Vec<InjectedKeyEvent>,
}

impl Default for OskExe {
    fn default() -> Self {
        Self::new()
    }
}

impl OskExe {
    pub fn new() -> Self {
        let keys = vec![
            OskVirtualKey {
                vk_code: 0x10,
                label: "Shift".to_string(),
                shifted_label: "Shift".to_string(),
                row: 3,
                col: 0,
                is_modifier: true,
            },
            OskVirtualKey {
                vk_code: 0x11,
                label: "Ctrl".to_string(),
                shifted_label: "Ctrl".to_string(),
                row: 4,
                col: 0,
                is_modifier: true,
            },
            OskVirtualKey {
                vk_code: 0x12,
                label: "Alt".to_string(),
                shifted_label: "Alt".to_string(),
                row: 4,
                col: 2,
                is_modifier: true,
            },
            OskVirtualKey {
                vk_code: 0x5B,
                label: "Win".to_string(),
                shifted_label: "Win".to_string(),
                row: 4,
                col: 1,
                is_modifier: true,
            },
            OskVirtualKey {
                vk_code: 0x14,
                label: "Caps".to_string(),
                shifted_label: "Caps".to_string(),
                row: 2,
                col: 0,
                is_modifier: true,
            },
            OskVirtualKey {
                vk_code: 0x41,
                label: "a".to_string(),
                shifted_label: "A".to_string(),
                row: 2,
                col: 1,
                is_modifier: false,
            },
            OskVirtualKey {
                vk_code: 0x42,
                label: "b".to_string(),
                shifted_label: "B".to_string(),
                row: 3,
                col: 5,
                is_modifier: false,
            },
            OskVirtualKey {
                vk_code: 0x20,
                label: " ".to_string(),
                shifted_label: " ".to_string(),
                row: 4,
                col: 3,
                is_modifier: false,
            },
            OskVirtualKey {
                vk_code: 0x0D,
                label: "Enter".to_string(),
                shifted_label: "Enter".to_string(),
                row: 2,
                col: 12,
                is_modifier: false,
            },
        ];

        Self {
            visible: false,
            mode: OskInputMode::Click,
            modifiers: OskModifierState::default(),
            keys,
            scan_index: 0,
            injected_events: Vec::new(),
        }
    }

    pub fn set_visible(&mut self, visible: bool) {
        self.visible = visible;
    }

    pub fn is_visible(&self) -> bool {
        self.visible
    }

    pub fn set_mode(&mut self, mode: OskInputMode) {
        self.mode = mode;
    }

    pub fn mode(&self) -> OskInputMode {
        self.mode
    }

    pub fn modifiers(&self) -> OskModifierState {
        self.modifiers
    }

    /// Advances the highlight cursor in Scan mode and returns the focused virtual key.
    pub fn scan_step(&mut self) -> Option<&OskVirtualKey> {
        if self.keys.is_empty() {
            return None;
        }
        self.scan_index = (self.scan_index + 1) % self.keys.len();
        self.keys.get(self.scan_index)
    }

    /// Activates the currently highlighted key in Scan mode.
    pub fn activate_scanned_key(&mut self) -> Option<InjectedKeyEvent> {
        let vk = self.keys.get(self.scan_index)?.vk_code;
        self.press_key(vk)
    }

    /// Presses a virtual key on the On-Screen Keyboard.
    /// Modifier keys toggle sticky state; non-modifier keys inject an event and
    /// release one-shot sticky modifiers (Shift/Ctrl/Alt/Win, preserving CapsLock).
    pub fn press_key(&mut self, vk_code: u16) -> Option<InjectedKeyEvent> {
        match vk_code {
            0x10 => {
                self.modifiers.shift = !self.modifiers.shift;
                return None;
            }
            0x11 => {
                self.modifiers.ctrl = !self.modifiers.ctrl;
                return None;
            }
            0x12 => {
                self.modifiers.alt = !self.modifiers.alt;
                return None;
            }
            0x5B => {
                self.modifiers.win = !self.modifiers.win;
                return None;
            }
            0x14 => {
                self.modifiers.caps_lock = !self.modifiers.caps_lock;
                return None;
            }
            _ => {}
        }

        let key = self.keys.iter().find(|k| k.vk_code == vk_code)?;
        let uppercase = self.modifiers.shift ^ self.modifiers.caps_lock;
        let text = if uppercase {
            &key.shifted_label
        } else {
            &key.label
        };
        let output_char = if text.chars().count() == 1 {
            text.chars().next()
        } else {
            None
        };

        let event = InjectedKeyEvent {
            vk_code,
            modifiers: self.modifiers,
            output_char,
        };
        self.injected_events.push(event.clone());

        // Release one-shot sticky modifiers after key injection.
        self.modifiers.shift = false;
        self.modifiers.ctrl = false;
        self.modifiers.alt = false;
        self.modifiers.win = false;

        Some(event)
    }

    pub fn injected_events(&self) -> &[InjectedKeyEvent] {
        &self.injected_events
    }

    pub fn keys(&self) -> &[OskVirtualKey] {
        &self.keys
    }
}

// ============================================================================
// 13. narrator.exe (Windows Narrator)
// ============================================================================

/// Narrator verbosity level (1 = minimal, 5 = full details).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum NarratorVerbosity {
    TextOnly = 1,
    SomeControlDetails = 2,
    AllControlDetails = 3,
    SomeTextDetails = 4,
    AllTextDetails = 5,
}

/// Speech priority for the Narrator speech queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeechPriority {
    Normal,
    Interrupt,
}

/// Queued speech utterance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpeechUtterance {
    pub text: String,
    pub priority: SpeechPriority,
}

/// `narrator.exe` screen reader engine.
#[derive(Debug, Clone)]
pub struct NarratorExe {
    running: bool,
    verbosity: NarratorVerbosity,
    scan_mode: bool,
    speech_rate: i32,   // -10..=10
    speech_volume: u8,  // 0..=100
    speech_queue: VecDeque<SpeechUtterance>,
    spoken_history: Vec<String>,
    scan_cursor: usize,
}

impl Default for NarratorExe {
    fn default() -> Self {
        Self::new()
    }
}

impl NarratorExe {
    pub fn new() -> Self {
        Self {
            running: false,
            verbosity: NarratorVerbosity::SomeControlDetails,
            scan_mode: false,
            speech_rate: 0,
            speech_volume: 100,
            speech_queue: VecDeque::new(),
            spoken_history: Vec::new(),
            scan_cursor: 0,
        }
    }

    pub fn start(&mut self) {
        self.running = true;
        self.enqueue_speech("Starting Narrator", SpeechPriority::Interrupt);
    }

    pub fn stop(&mut self) {
        self.enqueue_speech("Exiting Narrator", SpeechPriority::Interrupt);
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    pub fn set_verbosity(&mut self, level: NarratorVerbosity) {
        self.verbosity = level;
    }

    pub fn verbosity(&self) -> NarratorVerbosity {
        self.verbosity
    }

    pub fn set_scan_mode(&mut self, enabled: bool) {
        self.scan_mode = enabled;
        self.scan_cursor = 0;
        let msg = if enabled { "Scan on" } else { "Scan off" };
        self.enqueue_speech(msg, SpeechPriority::Interrupt);
    }

    pub fn is_scan_mode(&self) -> bool {
        self.scan_mode
    }

    pub fn set_speech_rate(&mut self, rate: i32) {
        self.speech_rate = rate.clamp(-10, 10);
    }

    pub fn speech_rate(&self) -> i32 {
        self.speech_rate
    }

    pub fn set_speech_volume(&mut self, volume: u8) {
        self.speech_volume = volume.min(100);
    }

    pub fn speech_volume(&self) -> u8 {
        self.speech_volume
    }

    /// Enqueues speech; `SpeechPriority::Interrupt` clears pending utterances first.
    pub fn enqueue_speech(&mut self, text: &str, priority: SpeechPriority) {
        if priority == SpeechPriority::Interrupt {
            self.speech_queue.clear();
        }
        self.speech_queue.push_back(SpeechUtterance {
            text: text.to_string(),
            priority,
        });
    }

    /// Pops and speaks the next queued utterance.
    pub fn speak_next(&mut self) -> Option<String> {
        let item = self.speech_queue.pop_front()?;
        self.spoken_history.push(item.text.clone());
        Some(item.text)
    }

    /// Formats and enqueues speech for a UIA event + provider node.
    pub fn handle_uia_event(&mut self, event: &UiaEventRecord, node: &UiaProviderNode) {
        if !self.running {
            return;
        }
        let name = match node.properties.get(&UIA_NAME_PROPERTY_ID) {
            Some(UiaVariant::String(s)) => s.as_str(),
            _ => "unnamed element",
        };
        let control_type = match node.properties.get(&UIA_CONTROL_TYPE_PROPERTY_ID) {
            Some(UiaVariant::I32(ct)) => *ct,
            _ => 0,
        };

        let phrase = match event.event_id {
            UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID => {
                if self.verbosity >= NarratorVerbosity::AllControlDetails {
                    format!("{name}, control type {control_type}, focused")
                } else {
                    format!("{name}, focused")
                }
            }
            UIA_INVOKE_INVOKED_EVENT_ID => format!("{name}, activated"),
            UIA_AUTOMATION_PROPERTY_CHANGED_EVENT_ID => {
                if event.property_id == Some(UIA_VALUE_VALUE_PROPERTY_ID) {
                    if let Some(UiaVariant::String(val)) = &event.new_value {
                        format!("{name}, value {val}")
                    } else {
                        format!("{name}, updated")
                    }
                } else {
                    format!("{name}, changed")
                }
            }
            _ => format!("{name}, event {}", event.event_id),
        };

        let prio = if event.event_id == UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID {
            SpeechPriority::Interrupt
        } else {
            SpeechPriority::Normal
        };
        self.enqueue_speech(&phrase, prio);
    }

    /// Steps through a flat list of element names in Scan Mode.
    pub fn scan_next(&mut self, elements: &[&str]) -> Option<String> {
        if !self.scan_mode || elements.is_empty() {
            return None;
        }
        let idx = self.scan_cursor % elements.len();
        self.scan_cursor = (idx + 1) % elements.len();
        let text = elements[idx].to_string();
        self.enqueue_speech(&text, SpeechPriority::Interrupt);
        Some(text)
    }

    pub fn pending_count(&self) -> usize {
        self.speech_queue.len()
    }

    pub fn spoken_history(&self) -> &[String] {
        &self.spoken_history
    }
}

// ============================================================================
// 14. magnify.exe (Windows Magnifier)
// ============================================================================

pub const MAGNIFY_MIN_ZOOM_PERCENT: u32 = 100;
pub const MAGNIFY_MAX_ZOOM_PERCENT: u32 = 1600;

/// Magnifier presentation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MagnifierMode {
    FullScreen,
    Lens,
    Docked,
}

/// Edge used when `MagnifierMode::Docked` is active.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MagnifierDockEdge {
    Top,
    Bottom,
    Left,
    Right,
}

/// Tracking toggles matching Windows Magnifier settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MagnifierTracking {
    pub follow_mouse: bool,
    pub follow_keyboard_focus: bool,
    pub follow_text_insertion: bool,
    pub follow_narrator_cursor: bool,
}

impl Default for MagnifierTracking {
    fn default() -> Self {
        Self {
            follow_mouse: true,
            follow_keyboard_focus: true,
            follow_text_insertion: true,
            follow_narrator_cursor: true,
        }
    }
}

/// `magnify.exe` Windows Magnifier engine.
#[derive(Debug, Clone)]
pub struct MagnifyExe {
    running: bool,
    zoom_percent: u32, // 100..=1600
    zoom_increment: u32,
    mode: MagnifierMode,
    dock_edge: MagnifierDockEdge,
    lens_width: i32,
    lens_height: i32,
    color_inversion: bool,
    tracking: MagnifierTracking,
    screen_width: i32,
    screen_height: i32,
    focus_point: Point,
}

impl Default for MagnifyExe {
    fn default() -> Self {
        Self::new(1920, 1080)
    }
}

impl MagnifyExe {
    pub fn new(screen_width: i32, screen_height: i32) -> Self {
        Self {
            running: false,
            zoom_percent: 200,
            zoom_increment: 100,
            mode: MagnifierMode::FullScreen,
            dock_edge: MagnifierDockEdge::Top,
            lens_width: 400,
            lens_height: 240,
            color_inversion: false,
            tracking: MagnifierTracking::default(),
            screen_width: screen_width.max(1),
            screen_height: screen_height.max(1),
            focus_point: Point {
                x: screen_width / 2,
                y: screen_height / 2,
            },
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// Sets zoom factor clamped to 100%-1600%.
    pub fn set_zoom_percent(&mut self, percent: u32) -> u32 {
        self.zoom_percent = percent.clamp(MAGNIFY_MIN_ZOOM_PERCENT, MAGNIFY_MAX_ZOOM_PERCENT);
        self.zoom_percent
    }

    pub fn zoom_percent(&self) -> u32 {
        self.zoom_percent
    }

    /// Zooms in (Win + Plus).
    pub fn zoom_in(&mut self) -> u32 {
        self.set_zoom_percent(self.zoom_percent.saturating_add(self.zoom_increment))
    }

    /// Zooms out (Win + Minus).
    pub fn zoom_out(&mut self) -> u32 {
        self.set_zoom_percent(self.zoom_percent.saturating_sub(self.zoom_increment))
    }

    pub fn set_mode(&mut self, mode: MagnifierMode) {
        self.mode = mode;
    }

    pub fn mode(&self) -> MagnifierMode {
        self.mode
    }

    pub fn set_dock_edge(&mut self, edge: MagnifierDockEdge) {
        self.dock_edge = edge;
    }

    pub fn dock_edge(&self) -> MagnifierDockEdge {
        self.dock_edge
    }

    pub fn set_lens_size(&mut self, width: i32, height: i32) {
        self.lens_width = width.clamp(100, self.screen_width);
        self.lens_height = height.clamp(100, self.screen_height);
    }

    /// Toggles color inversion (Ctrl + Alt + I).
    pub fn toggle_color_inversion(&mut self) -> bool {
        self.color_inversion = !self.color_inversion;
        self.color_inversion
    }

    pub fn color_inversion(&self) -> bool {
        self.color_inversion
    }

    /// Applies color inversion to an ARGB pixel when enabled (preserving alpha).
    pub fn transform_pixel(&self, argb: u32) -> u32 {
        if self.color_inversion {
            (argb & 0xFF00_0000) | (!argb & 0x00FF_FFFF)
        } else {
            argb
        }
    }

    /// Updates tracked focus point from mouse movement.
    pub fn track_mouse(&mut self, pt: Point) {
        if self.tracking.follow_mouse {
            self.focus_point = Point {
                x: pt.x.clamp(0, self.screen_width),
                y: pt.y.clamp(0, self.screen_height),
            };
        }
    }

    /// Updates tracked focus point from keyboard focus or text caret.
    pub fn track_focus(&mut self, pt: Point) {
        if self.tracking.follow_keyboard_focus {
            self.focus_point = Point {
                x: pt.x.clamp(0, self.screen_width),
                y: pt.y.clamp(0, self.screen_height),
            };
        }
    }

    /// Computes the source viewport rectangle on the desktop for the current zoom and focus point.
    pub fn source_viewport(&self) -> Rect {
        let (view_w, view_h) = match self.mode {
            MagnifierMode::FullScreen => (
                (self.screen_width * 100 / self.zoom_percent as i32).max(1),
                (self.screen_height * 100 / self.zoom_percent as i32).max(1),
            ),
            MagnifierMode::Lens => (
                (self.lens_width * 100 / self.zoom_percent as i32).max(1),
                (self.lens_height * 100 / self.zoom_percent as i32).max(1),
            ),
            MagnifierMode::Docked => {
                let dock_w = match self.dock_edge {
                    MagnifierDockEdge::Top | MagnifierDockEdge::Bottom => self.screen_width,
                    MagnifierDockEdge::Left | MagnifierDockEdge::Right => self.screen_width / 4,
                };
                let dock_h = match self.dock_edge {
                    MagnifierDockEdge::Top | MagnifierDockEdge::Bottom => self.screen_height / 4,
                    MagnifierDockEdge::Left | MagnifierDockEdge::Right => self.screen_height,
                };
                (
                    (dock_w * 100 / self.zoom_percent as i32).max(1),
                    (dock_h * 100 / self.zoom_percent as i32).max(1),
                )
            }
        };

        let half_w = view_w / 2;
        let half_h = view_h / 2;
        let max_left = (self.screen_width - view_w).max(0);
        let max_top = (self.screen_height - view_h).max(0);
        let left = (self.focus_point.x - half_w).clamp(0, max_left);
        let top = (self.focus_point.y - half_h).clamp(0, max_top);
        Rect::new(left, top, left + view_w, top + view_h)
    }
}
