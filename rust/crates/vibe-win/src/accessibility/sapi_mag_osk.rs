//! `sapi.dll` (Speech API), `magnification.dll`, and `osk.exe` (On-Screen Keyboard)
//! for vibeOS.
//!
//! Provides:
//! - [`SapiEngine`]: TTS voice catalog (`Microsoft David`, `Microsoft Zira`),
//!   SSML tag stripper, speech queue with async/purge/sync flags, and
//!   rate/volume/pitch controls.
//! - [`MagnificationEngine`]: `mag_initialize`, `mag_set_fullscreen_transform`
//!   (zoom and pan offset), and `mag_set_color_effect` (5x5 RGBA color matrix
//!   including invert, grayscale, protanopia, and deuteranopia filters).
//! - [`OskEngine`]: virtual QWERTY keyboard layout with Shift, CapsLock, AltGr,
//!   and NumPad sections emitting Win32 VK codes and Unicode characters.

use std::collections::VecDeque;

// SAPI5 SPEAKFLAGS constants (sapi.h).
pub const SPF_DEFAULT: u32 = 0;
pub const SPF_ASYNC: u32 = 1 << 0;
pub const SPF_PURGEBEFORESPEAK: u32 = 1 << 1;
pub const SPF_IS_FILENAME: u32 = 1 << 2;
pub const SPF_IS_XML: u32 = 1 << 3;
pub const SPF_IS_NOT_XML: u32 = 1 << 4;
pub const SPF_PERSIST_XML: u32 = 1 << 5;
pub const SPF_NLP_SPEAK_PUNC: u32 = 1 << 6;

// Win32 Virtual-Key codes used by the On-Screen Keyboard.
pub const VK_BACK: u16 = 0x08;
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_SHIFT: u16 = 0x10;
pub const VK_CONTROL: u16 = 0x11;
pub const VK_MENU: u16 = 0x12;
pub const VK_CAPITAL: u16 = 0x14;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_PRIOR: u16 = 0x21;
pub const VK_NEXT: u16 = 0x22;
pub const VK_END: u16 = 0x23;
pub const VK_HOME: u16 = 0x24;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_INSERT: u16 = 0x2D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_LWIN: u16 = 0x5B;
pub const VK_NUMPAD0: u16 = 0x60;
pub const VK_NUMPAD1: u16 = 0x61;
pub const VK_NUMPAD2: u16 = 0x62;
pub const VK_NUMPAD3: u16 = 0x63;
pub const VK_NUMPAD4: u16 = 0x64;
pub const VK_NUMPAD5: u16 = 0x65;
pub const VK_NUMPAD6: u16 = 0x66;
pub const VK_NUMPAD7: u16 = 0x67;
pub const VK_NUMPAD8: u16 = 0x68;
pub const VK_NUMPAD9: u16 = 0x69;
pub const VK_MULTIPLY: u16 = 0x6A;
pub const VK_ADD: u16 = 0x6B;
pub const VK_SUBTRACT: u16 = 0x6D;
pub const VK_DECIMAL: u16 = 0x6E;
pub const VK_DIVIDE: u16 = 0x6F;
pub const VK_NUMLOCK: u16 = 0x90;
pub const VK_LSHIFT: u16 = 0xA0;
pub const VK_RSHIFT: u16 = 0xA1;
pub const VK_LCONTROL: u16 = 0xA2;
pub const VK_RCONTROL: u16 = 0xA3;
pub const VK_LMENU: u16 = 0xA4;
pub const VK_RMENU: u16 = 0xA5;
pub const VK_OEM_1: u16 = 0xBA;
pub const VK_OEM_PLUS: u16 = 0xBB;
pub const VK_OEM_COMMA: u16 = 0xBC;
pub const VK_OEM_MINUS: u16 = 0xBD;
pub const VK_OEM_PERIOD: u16 = 0xBE;
pub const VK_OEM_2: u16 = 0xBF;
pub const VK_OEM_3: u16 = 0xC0;
pub const VK_OEM_4: u16 = 0xDB;
pub const VK_OEM_5: u16 = 0xDC;
pub const VK_OEM_6: u16 = 0xDD;
pub const VK_OEM_7: u16 = 0xDE;

/// Voice gender metadata in SAPI5.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceGender {
    Male,
    Female,
    Neutral,
}

/// Voice age metadata in SAPI5.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceAge {
    Child,
    Teen,
    Adult,
    Senior,
}

/// Entry in the SAPI5 TTS voice catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SapiVoice {
    pub id: String,
    pub name: String,
    pub culture: String,
    pub gender: VoiceGender,
    pub age: VoiceAge,
    pub vendor: String,
}

/// Lifecycle state of a queued or spoken SAPI utterance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UtteranceState {
    Queued,
    Speaking,
    Completed,
    Purged,
}

/// Utterance record managed by [`SapiEngine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SapiUtterance {
    pub stream_number: u64,
    pub voice_id: String,
    pub voice_name: String,
    pub raw_text: String,
    pub spoken_text: String,
    pub rate: i32,
    pub volume: u32,
    pub pitch: i32,
    pub flags: u32,
    pub state: UtteranceState,
}

/// Strips SSML/XML tags and decodes standard XML entities into plain spoken text.
pub fn strip_ssml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            // Skip XML comments <!-- ... -->
            if input[i..].starts_with("<!--") {
                if let Some(end) = input[i + 4..].find("-->") {
                    i += 4 + end + 3;
                    continue;
                } else {
                    break;
                }
            }
            // Skip XML tags <...>
            if let Some(rel_end) = input[i + 1..].find('>') {
                let tag = &input[i + 1..i + 1 + rel_end];
                // Preserve word boundary on <break/> or block tags when adjacent text has no space.
                let tag_lower = tag.trim().to_ascii_lowercase();
                if (tag_lower.starts_with("break")
                    || tag_lower.starts_with("p")
                    || tag_lower.starts_with("/p")
                    || tag_lower.starts_with("s")
                    || tag_lower.starts_with("/s"))
                    && !out.ends_with(' ')
                    && !out.is_empty()
                {
                    out.push(' ');
                }
                i += rel_end + 2;
                continue;
            }
        }

        if bytes[i] == b'&'
            && let Some(semi) = input[i + 1..].find(';')
        {
            let entity = &input[i + 1..i + 1 + semi];
            if let Some(decoded) = decode_xml_entity(entity) {
                out.push(decoded);
                i += semi + 2;
                continue;
            }
        }

        if let Some(ch) = input[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    // Collapse repeated whitespace while trimming leading/trailing spaces.
    let mut normalized = String::with_capacity(out.len());
    let mut last_was_space = true;
    for ch in out.chars() {
        if ch.is_whitespace() {
            if !last_was_space {
                normalized.push(' ');
                last_was_space = true;
            }
        } else {
            normalized.push(ch);
            last_was_space = false;
        }
    }
    if normalized.ends_with(' ') {
        normalized.pop();
    }
    normalized
}

fn decode_xml_entity(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16)
                .ok()
                .and_then(char::from_u32)
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

/// `sapi.dll` Text-to-Speech engine.
#[derive(Debug, Clone)]
pub struct SapiEngine {
    voices: Vec<SapiVoice>,
    active_voice_idx: usize,
    rate: i32,
    volume: u32,
    pitch: i32,
    paused: bool,
    next_stream_number: u64,
    current: Option<SapiUtterance>,
    queue: VecDeque<SapiUtterance>,
    history: Vec<SapiUtterance>,
}

impl Default for SapiEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SapiEngine {
    pub fn new() -> Self {
        let voices = vec![
            SapiVoice {
                id: r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Voices\Tokens\TTS_MS_EN-US_DAVID_11.0"
                    .to_string(),
                name: "Microsoft David".to_string(),
                culture: "en-US".to_string(),
                gender: VoiceGender::Male,
                age: VoiceAge::Adult,
                vendor: "Microsoft".to_string(),
            },
            SapiVoice {
                id: r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Voices\Tokens\TTS_MS_EN-US_ZIRA_11.0"
                    .to_string(),
                name: "Microsoft Zira".to_string(),
                culture: "en-US".to_string(),
                gender: VoiceGender::Female,
                age: VoiceAge::Adult,
                vendor: "Microsoft".to_string(),
            },
        ];
        Self {
            voices,
            active_voice_idx: 0,
            rate: 0,
            volume: 100,
            pitch: 0,
            paused: false,
            next_stream_number: 1,
            current: None,
            queue: VecDeque::new(),
            history: Vec::new(),
        }
    }

    pub fn voices(&self) -> &[SapiVoice] {
        &self.voices
    }

    pub fn active_voice(&self) -> &SapiVoice {
        &self.voices[self.active_voice_idx]
    }

    pub fn register_voice(&mut self, voice: SapiVoice) {
        self.voices.push(voice);
    }

    pub fn set_voice_by_name(&mut self, name: &str) -> bool {
        if let Some(idx) = self
            .voices
            .iter()
            .position(|v| v.name.eq_ignore_ascii_case(name))
        {
            self.active_voice_idx = idx;
            true
        } else {
            false
        }
    }

    pub fn set_voice_by_id(&mut self, id: &str) -> bool {
        if let Some(idx) = self.voices.iter().position(|v| v.id == id) {
            self.active_voice_idx = idx;
            true
        } else {
            false
        }
    }

    /// Speech rate clamped to SAPI range `-10..=10`.
    pub fn set_rate(&mut self, rate: i32) {
        self.rate = rate.clamp(-10, 10);
    }

    pub fn rate(&self) -> i32 {
        self.rate
    }

    /// Speech volume clamped to SAPI range `0..=100`.
    pub fn set_volume(&mut self, volume: u32) {
        self.volume = volume.min(100);
    }

    pub fn volume(&self) -> u32 {
        self.volume
    }

    /// Speech pitch clamped to `-10..=10`.
    pub fn set_pitch(&mut self, pitch: i32) {
        self.pitch = pitch.clamp(-10, 10);
    }

    pub fn pitch(&self) -> i32 {
        self.pitch
    }

    pub fn pause(&mut self) {
        self.paused = true;
    }

    pub fn resume(&mut self) {
        self.paused = false;
        if self.current.is_none()
            && let Some(mut next) = self.queue.pop_front()
        {
            next.state = UtteranceState::Speaking;
            self.current = Some(next);
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused
    }

    /// `ISpVoice::Speak`: enqueues or synchronously speaks text under SAPI flags.
    pub fn speak(&mut self, text: &str, flags: u32) -> u64 {
        if (flags & SPF_PURGEBEFORESPEAK) != 0 {
            if let Some(mut cur) = self.current.take() {
                cur.state = UtteranceState::Purged;
                self.history.push(cur);
            }
            while let Some(mut queued) = self.queue.pop_front() {
                queued.state = UtteranceState::Purged;
                self.history.push(queued);
            }
        }

        let stream_number = self.next_stream_number;
        self.next_stream_number += 1;

        let should_strip_ssml = if (flags & SPF_IS_NOT_XML) != 0 {
            false
        } else if (flags & SPF_IS_XML) != 0 {
            true
        } else {
            let trimmed = text.trim_start();
            trimmed.starts_with('<') && trimmed.contains('>')
        };

        let spoken_text = if should_strip_ssml {
            strip_ssml(text)
        } else {
            text.to_string()
        };

        let voice = self.active_voice().clone();
        let mut utterance = SapiUtterance {
            stream_number,
            voice_id: voice.id,
            voice_name: voice.name,
            raw_text: text.to_string(),
            spoken_text,
            rate: self.rate,
            volume: self.volume,
            pitch: self.pitch,
            flags,
            state: UtteranceState::Queued,
        };

        if (flags & SPF_ASYNC) == 0 {
            // Synchronous speak finishes prior async items first, then completes immediately.
            while self.step_next().is_some() {}
            utterance.state = UtteranceState::Completed;
            self.history.push(utterance);
        } else if self.current.is_none() && !self.paused {
            utterance.state = UtteranceState::Speaking;
            self.current = Some(utterance);
        } else {
            self.queue.push_back(utterance);
        }

        stream_number
    }

    /// Completes the currently speaking utterance and advances the async queue.
    pub fn step_next(&mut self) -> Option<SapiUtterance> {
        let mut finished = self.current.take()?;
        finished.state = UtteranceState::Completed;
        self.history.push(finished.clone());
        if !self.paused
            && let Some(mut next) = self.queue.pop_front()
        {
            next.state = UtteranceState::Speaking;
            self.current = Some(next);
        }
        Some(finished)
    }

    pub fn current_utterance(&self) -> Option<&SapiUtterance> {
        self.current.as_ref()
    }

    pub fn pending_count(&self) -> usize {
        self.queue.len() + usize::from(self.current.is_some())
    }

    pub fn history(&self) -> &[SapiUtterance] {
        &self.history
    }
}

/// 5x5 RGBA color transformation matrix (`MAGCOLOREFFECT`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MagColorEffect {
    pub matrix: [[f32; 5]; 5],
}

impl Default for MagColorEffect {
    fn default() -> Self {
        Self::identity()
    }
}

impl MagColorEffect {
    pub const fn identity() -> Self {
        Self {
            matrix: [
                [1.0, 0.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// Standard Windows Magnifier color inversion matrix.
    pub const fn invert() -> Self {
        Self {
            matrix: [
                [-1.0, 0.0, 0.0, 0.0, 0.0],
                [0.0, -1.0, 0.0, 0.0, 0.0],
                [0.0, 0.0, -1.0, 0.0, 0.0],
                [0.0, 0.0, 0.0, 1.0, 0.0],
                [1.0, 1.0, 1.0, 0.0, 1.0],
            ],
        }
    }

    /// Rec.709 grayscale color matrix.
    pub const fn grayscale() -> Self {
        Self {
            matrix: [
                [0.2126, 0.2126, 0.2126, 0.0, 0.0],
                [0.7152, 0.7152, 0.7152, 0.0, 0.0],
                [0.0722, 0.0722, 0.0722, 0.0, 0.0],
                [0.0, 0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// Protanopia (red-weak) color filter matrix.
    pub const fn protanopia() -> Self {
        Self {
            matrix: [
                [0.567, 0.558, 0.0, 0.0, 0.0],
                [0.433, 0.442, 0.242, 0.0, 0.0],
                [0.0, 0.0, 0.758, 0.0, 0.0],
                [0.0, 0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// Deuteranopia (green-weak) color filter matrix.
    pub const fn deuteranopia() -> Self {
        Self {
            matrix: [
                [0.625, 0.70, 0.0, 0.0, 0.0],
                [0.375, 0.30, 0.30, 0.0, 0.0],
                [0.0, 0.0, 0.70, 0.0, 0.0],
                [0.0, 0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// Applies the 5x5 row-vector matrix `[r, g, b, a, 1] * M` to an RGBA8 pixel.
    pub fn apply_rgba(&self, rgba: [u8; 4]) -> [u8; 4] {
        let src = [
            f32::from(rgba[0]) / 255.0,
            f32::from(rgba[1]) / 255.0,
            f32::from(rgba[2]) / 255.0,
            f32::from(rgba[3]) / 255.0,
            1.0,
        ];
        let mut out = [0u8; 4];
        for col in 0..4 {
            let mut acc = 0.0f32;
            for row in 0..5 {
                acc += src[row] * self.matrix[row][col];
            }
            out[col] = (acc.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        out
    }

    /// Applies the color matrix in place over a tightly packed RGBA8 buffer.
    pub fn apply_buffer(&self, pixels: &mut [u8]) {
        for chunk in pixels.chunks_exact_mut(4) {
            let transformed = self.apply_rgba([chunk[0], chunk[1], chunk[2], chunk[3]]);
            chunk.copy_from_slice(&transformed);
        }
    }
}

/// Fullscreen magnification transform parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MagTransform {
    pub mag_level: f32,
    pub x_offset: i32,
    pub y_offset: i32,
}

impl Default for MagTransform {
    fn default() -> Self {
        Self {
            mag_level: 1.0,
            x_offset: 0,
            y_offset: 0,
        }
    }
}

/// Errors returned by [`MagnificationEngine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MagError {
    NotInitialized,
    InvalidMagLevel,
}

/// `magnification.dll` fullscreen magnification and color effect engine.
#[derive(Debug, Clone)]
pub struct MagnificationEngine {
    initialized: bool,
    transform: MagTransform,
    color_effect: MagColorEffect,
    show_cursor: bool,
}

impl Default for MagnificationEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl MagnificationEngine {
    pub fn new() -> Self {
        Self {
            initialized: false,
            transform: MagTransform::default(),
            color_effect: MagColorEffect::identity(),
            show_cursor: true,
        }
    }

    /// `MagInitialize`.
    pub fn mag_initialize(&mut self) -> bool {
        self.initialized = true;
        true
    }

    /// `MagUninitialize`.
    pub fn mag_uninitialize(&mut self) -> bool {
        self.initialized = false;
        self.transform = MagTransform::default();
        self.color_effect = MagColorEffect::identity();
        true
    }

    pub fn is_initialized(&self) -> bool {
        self.initialized
    }

    /// `MagSetFullscreenTransform`: sets zoom factor (`1.0..=16.0`) and pan offset.
    pub fn mag_set_fullscreen_transform(
        &mut self,
        mag_level: f32,
        x_offset: i32,
        y_offset: i32,
    ) -> Result<(), MagError> {
        if !self.initialized {
            return Err(MagError::NotInitialized);
        }
        if !mag_level.is_finite() || !(1.0..=16.0).contains(&mag_level) {
            return Err(MagError::InvalidMagLevel);
        }
        self.transform = MagTransform {
            mag_level,
            x_offset,
            y_offset,
        };
        Ok(())
    }

    pub fn mag_get_fullscreen_transform(&self) -> Result<MagTransform, MagError> {
        if !self.initialized {
            return Err(MagError::NotInitialized);
        }
        Ok(self.transform)
    }

    /// `MagSetFullscreenColorEffect`: applies a 5x5 RGBA color matrix.
    pub fn mag_set_color_effect(&mut self, effect: MagColorEffect) -> Result<(), MagError> {
        if !self.initialized {
            return Err(MagError::NotInitialized);
        }
        self.color_effect = effect;
        Ok(())
    }

    pub fn mag_get_color_effect(&self) -> Result<MagColorEffect, MagError> {
        if !self.initialized {
            return Err(MagError::NotInitialized);
        }
        Ok(self.color_effect)
    }

    pub fn mag_show_system_cursor(&mut self, show: bool) -> Result<(), MagError> {
        if !self.initialized {
            return Err(MagError::NotInitialized);
        }
        self.show_cursor = show;
        Ok(())
    }

    pub fn system_cursor_visible(&self) -> bool {
        self.show_cursor
    }

    /// Maps a desktop coordinate into magnified viewport coordinates.
    pub fn screen_to_magnified(&self, x: f32, y: f32) -> (f32, f32) {
        (
            (x - self.transform.x_offset as f32) * self.transform.mag_level,
            (y - self.transform.y_offset as f32) * self.transform.mag_level,
        )
    }

    /// Maps a magnified viewport coordinate back into desktop coordinates.
    pub fn magnified_to_screen(&self, x: f32, y: f32) -> (f32, f32) {
        (
            (x / self.transform.mag_level) + self.transform.x_offset as f32,
            (y / self.transform.mag_level) + self.transform.y_offset as f32,
        )
    }

    pub fn transform_rgba_buffer(&self, pixels: &mut [u8]) -> Result<(), MagError> {
        if !self.initialized {
            return Err(MagError::NotInitialized);
        }
        self.color_effect.apply_buffer(pixels);
        Ok(())
    }
}

/// Section of the On-Screen Keyboard layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OskKeySection {
    Main,
    Navigation,
    NumPad,
}

/// Descriptor for a single virtual key on the On-Screen Keyboard.
#[derive(Debug, Clone, PartialEq)]
pub struct OskKey {
    pub id: String,
    pub row: u8,
    pub col: u8,
    pub width_units: f32,
    pub vk: u16,
    pub label: String,
    pub shift_label: Option<String>,
    pub altgr_label: Option<String>,
    pub is_modifier: bool,
    pub section: OskKeySection,
}

/// Active modifier state inside [`OskEngine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct OskModifiers {
    pub shift: bool,
    pub caps_lock: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub alt_gr: bool,
    pub num_lock: bool,
}

/// Key event emitted when an OSK key is pressed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OskKeyEvent {
    pub key_id: String,
    pub vk: u16,
    pub unicode: Option<char>,
    pub modifiers: OskModifiers,
}

/// `osk.exe` On-Screen Keyboard layout and VK/Unicode input emitter.
#[derive(Debug, Clone)]
pub struct OskEngine {
    keys: Vec<OskKey>,
    modifiers: OskModifiers,
    sticky_modifiers: bool,
    events: Vec<OskKeyEvent>,
}

impl Default for OskEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl OskEngine {
    pub fn new() -> Self {
        let mut engine = Self {
            keys: Vec::new(),
            modifiers: OskModifiers {
                num_lock: true,
                ..OskModifiers::default()
            },
            sticky_modifiers: true,
            events: Vec::new(),
        };
        engine.build_qwerty_layout();
        engine
    }

    fn push_key(
        &mut self,
        id: &str,
        row: u8,
        col: u8,
        width_units: f32,
        vk: u16,
        label: &str,
        shift_label: Option<&str>,
        altgr_label: Option<&str>,
        is_modifier: bool,
        section: OskKeySection,
    ) {
        self.keys.push(OskKey {
            id: id.to_string(),
            row,
            col,
            width_units,
            vk,
            label: label.to_string(),
            shift_label: shift_label.map(str::to_string),
            altgr_label: altgr_label.map(str::to_string),
            is_modifier,
            section,
        });
    }

    fn build_qwerty_layout(&mut self) {
        // Row 0: Esc, number row, Backspace, NumPad top row.
        self.push_key("Esc", 0, 0, 1.0, VK_ESCAPE, "Esc", None, None, false, OskKeySection::Main);
        let row0: &[(&str, u16, &str, &str, Option<&str>)] = &[
            ("Backquote", VK_OEM_3, "`", "~", None),
            ("Digit1", b'1' as u16, "1", "!", Some("¡")),
            ("Digit2", b'2' as u16, "2", "@", Some("²")),
            ("Digit3", b'3' as u16, "3", "#", Some("£")),
            ("Digit4", b'4' as u16, "4", "$", Some("€")),
            ("Digit5", b'5' as u16, "5", "%", Some("€")),
            ("Digit6", b'6' as u16, "6", "^", None),
            ("Digit7", b'7' as u16, "7", "&", None),
            ("Digit8", b'8' as u16, "8", "*", None),
            ("Digit9", b'9' as u16, "9", "(", None),
            ("Digit0", b'0' as u16, "0", ")", None),
            ("Minus", VK_OEM_MINUS, "-", "_", None),
            ("Equal", VK_OEM_PLUS, "=", "+", None),
        ];
        for (idx, &(id, vk, lbl, sh, ag)) in row0.iter().enumerate() {
            self.push_key(
                id,
                0,
                (idx + 1) as u8,
                1.0,
                vk,
                lbl,
                Some(sh),
                ag,
                false,
                OskKeySection::Main,
            );
        }
        self.push_key("Backspace", 0, 14, 2.0, VK_BACK, "Bksp", None, None, false, OskKeySection::Main);
        self.push_key("NumLock", 0, 15, 1.0, VK_NUMLOCK, "Num", None, None, true, OskKeySection::NumPad);
        self.push_key("NumpadDivide", 0, 16, 1.0, VK_DIVIDE, "/", None, None, false, OskKeySection::NumPad);
        self.push_key("NumpadMultiply", 0, 17, 1.0, VK_MULTIPLY, "*", None, None, false, OskKeySection::NumPad);
        self.push_key("NumpadSubtract", 0, 18, 1.0, VK_SUBTRACT, "-", None, None, false, OskKeySection::NumPad);

        // Row 1: Tab, QWERTYUIOP, brackets, backslash, NumPad 7-9 +.
        self.push_key("Tab", 1, 0, 1.5, VK_TAB, "Tab", None, None, false, OskKeySection::Main);
        let row1_alpha: &[(&str, u16, &str, &str, Option<&str>)] = &[
            ("KeyQ", b'Q' as u16, "q", "Q", None),
            ("KeyW", b'W' as u16, "w", "W", None),
            ("KeyE", b'E' as u16, "e", "E", Some("é")),
            ("KeyR", b'R' as u16, "r", "R", None),
            ("KeyT", b'T' as u16, "t", "T", None),
            ("KeyY", b'Y' as u16, "y", "Y", None),
            ("KeyU", b'U' as u16, "u", "U", Some("ú")),
            ("KeyI", b'I' as u16, "i", "I", Some("í")),
            ("KeyO", b'O' as u16, "o", "O", Some("ó")),
            ("KeyP", b'P' as u16, "p", "P", None),
            ("BracketLeft", VK_OEM_4, "[", "{", None),
            ("BracketRight", VK_OEM_6, "]", "}", None),
            ("Backslash", VK_OEM_5, "\\", "|", None),
        ];
        for (idx, &(id, vk, lbl, sh, ag)) in row1_alpha.iter().enumerate() {
            self.push_key(
                id,
                1,
                (idx + 1) as u8,
                1.0,
                vk,
                lbl,
                Some(sh),
                ag,
                false,
                OskKeySection::Main,
            );
        }
        self.push_key("Numpad7", 1, 14, 1.0, VK_NUMPAD7, "7", None, None, false, OskKeySection::NumPad);
        self.push_key("Numpad8", 1, 15, 1.0, VK_NUMPAD8, "8", None, None, false, OskKeySection::NumPad);
        self.push_key("Numpad9", 1, 16, 1.0, VK_NUMPAD9, "9", None, None, false, OskKeySection::NumPad);
        self.push_key("NumpadAdd", 1, 17, 1.0, VK_ADD, "+", None, None, false, OskKeySection::NumPad);

        // Row 2: CapsLock, ASDFGHJKL, ; ', Enter, NumPad 4-6.
        self.push_key("CapsLock", 2, 0, 1.75, VK_CAPITAL, "Caps", None, None, true, OskKeySection::Main);
        let row2_alpha: &[(&str, u16, &str, &str, Option<&str>)] = &[
            ("KeyA", b'A' as u16, "a", "A", Some("á")),
            ("KeyS", b'S' as u16, "s", "S", Some("ß")),
            ("KeyD", b'D' as u16, "d", "D", None),
            ("KeyF", b'F' as u16, "f", "F", None),
            ("KeyG", b'G' as u16, "g", "G", None),
            ("KeyH", b'H' as u16, "h", "H", None),
            ("KeyJ", b'J' as u16, "j", "J", None),
            ("KeyK", b'K' as u16, "k", "K", None),
            ("KeyL", b'L' as u16, "l", "L", None),
            ("Semicolon", VK_OEM_1, ";", ":", None),
            ("Quote", VK_OEM_7, "'", "\"", None),
        ];
        for (idx, &(id, vk, lbl, sh, ag)) in row2_alpha.iter().enumerate() {
            self.push_key(
                id,
                2,
                (idx + 1) as u8,
                1.0,
                vk,
                lbl,
                Some(sh),
                ag,
                false,
                OskKeySection::Main,
            );
        }
        self.push_key("Enter", 2, 12, 2.25, VK_RETURN, "Enter", None, None, false, OskKeySection::Main);
        self.push_key("Numpad4", 2, 13, 1.0, VK_NUMPAD4, "4", None, None, false, OskKeySection::NumPad);
        self.push_key("Numpad5", 2, 14, 1.0, VK_NUMPAD5, "5", None, None, false, OskKeySection::NumPad);
        self.push_key("Numpad6", 2, 15, 1.0, VK_NUMPAD6, "6", None, None, false, OskKeySection::NumPad);

        // Row 3: LShift, ZXCVBNM, , . /, RShift, NumPad 1-3 Enter.
        self.push_key("ShiftLeft", 3, 0, 2.25, VK_LSHIFT, "Shift", None, None, true, OskKeySection::Main);
        let row3_alpha: &[(&str, u16, &str, &str, Option<&str>)] = &[
            ("KeyZ", b'Z' as u16, "z", "Z", None),
            ("KeyX", b'X' as u16, "x", "X", None),
            ("KeyC", b'C' as u16, "c", "C", Some("©")),
            ("KeyV", b'V' as u16, "v", "V", None),
            ("KeyB", b'B' as u16, "b", "B", None),
            ("KeyN", b'N' as u16, "n", "N", Some("ñ")),
            ("KeyM", b'M' as u16, "m", "M", Some("µ")),
            ("Comma", VK_OEM_COMMA, ",", "<", None),
            ("Period", VK_OEM_PERIOD, ".", ">", None),
            ("Slash", VK_OEM_2, "/", "?", Some("¿")),
        ];
        for (idx, &(id, vk, lbl, sh, ag)) in row3_alpha.iter().enumerate() {
            self.push_key(
                id,
                3,
                (idx + 1) as u8,
                1.0,
                vk,
                lbl,
                Some(sh),
                ag,
                false,
                OskKeySection::Main,
            );
        }
        self.push_key("ShiftRight", 3, 11, 2.75, VK_RSHIFT, "Shift", None, None, true, OskKeySection::Main);
        self.push_key("Numpad1", 3, 12, 1.0, VK_NUMPAD1, "1", None, None, false, OskKeySection::NumPad);
        self.push_key("Numpad2", 3, 13, 1.0, VK_NUMPAD2, "2", None, None, false, OskKeySection::NumPad);
        self.push_key("Numpad3", 3, 14, 1.0, VK_NUMPAD3, "3", None, None, false, OskKeySection::NumPad);
        self.push_key("NumpadEnter", 3, 15, 1.0, VK_RETURN, "Enter", None, None, false, OskKeySection::NumPad);

        // Row 4: Ctrl, Win, Alt, Space, AltGr, RCtrl, arrows, NumPad 0 and Decimal.
        self.push_key("ControlLeft", 4, 0, 1.25, VK_LCONTROL, "Ctrl", None, None, true, OskKeySection::Main);
        self.push_key("MetaLeft", 4, 1, 1.25, VK_LWIN, "Win", None, None, true, OskKeySection::Main);
        self.push_key("AltLeft", 4, 2, 1.25, VK_LMENU, "Alt", None, None, true, OskKeySection::Main);
        self.push_key("Space", 4, 3, 6.25, VK_SPACE, " ", None, None, false, OskKeySection::Main);
        self.push_key("AltGr", 4, 4, 1.25, VK_RMENU, "AltGr", None, None, true, OskKeySection::Main);
        self.push_key("ControlRight", 4, 5, 1.25, VK_RCONTROL, "Ctrl", None, None, true, OskKeySection::Main);
        self.push_key("ArrowLeft", 4, 6, 1.0, VK_LEFT, "Left", None, None, false, OskKeySection::Navigation);
        self.push_key("ArrowUp", 4, 7, 1.0, VK_UP, "Up", None, None, false, OskKeySection::Navigation);
        self.push_key("ArrowDown", 4, 8, 1.0, VK_DOWN, "Down", None, None, false, OskKeySection::Navigation);
        self.push_key("ArrowRight", 4, 9, 1.0, VK_RIGHT, "Right", None, None, false, OskKeySection::Navigation);
        self.push_key("Numpad0", 4, 10, 2.0, VK_NUMPAD0, "0", None, None, false, OskKeySection::NumPad);
        self.push_key("NumpadDecimal", 4, 11, 1.0, VK_DECIMAL, ".", None, None, false, OskKeySection::NumPad);
    }

    pub fn keys(&self) -> &[OskKey] {
        &self.keys
    }

    pub fn keys_in_row(&self, row: u8) -> Vec<&OskKey> {
        self.keys.iter().filter(|k| k.row == row).collect()
    }

    pub fn find_key(&self, id: &str) -> Option<&OskKey> {
        self.keys.iter().find(|k| k.id == id)
    }

    pub fn modifiers(&self) -> OskModifiers {
        self.modifiers
    }

    pub fn set_sticky_modifiers(&mut self, sticky: bool) {
        self.sticky_modifiers = sticky;
    }

    /// Simulates pressing an OSK key by its layout ID, returning the emitted VK/Unicode event.
    pub fn press_key(&mut self, key_id: &str) -> Option<OskKeyEvent> {
        let key = self.keys.iter().find(|k| k.id == key_id)?.clone();

        if key.is_modifier {
            match key.vk {
                VK_LSHIFT | VK_RSHIFT | VK_SHIFT => self.modifiers.shift = !self.modifiers.shift,
                VK_CAPITAL => self.modifiers.caps_lock = !self.modifiers.caps_lock,
                VK_LCONTROL | VK_RCONTROL | VK_CONTROL => {
                    self.modifiers.ctrl = !self.modifiers.ctrl;
                }
                VK_LMENU | VK_MENU => self.modifiers.alt = !self.modifiers.alt,
                VK_RMENU => self.modifiers.alt_gr = !self.modifiers.alt_gr,
                VK_NUMLOCK => self.modifiers.num_lock = !self.modifiers.num_lock,
                _ => {}
            }
            let event = OskKeyEvent {
                key_id: key.id,
                vk: key.vk,
                unicode: None,
                modifiers: self.modifiers,
            };
            self.events.push(event.clone());
            return Some(event);
        }

        let (vk, unicode) = self.resolve_key_output(&key);
        let event = OskKeyEvent {
            key_id: key.id,
            vk,
            unicode,
            modifiers: self.modifiers,
        };
        self.events.push(event.clone());

        if self.sticky_modifiers {
            self.modifiers.shift = false;
            self.modifiers.ctrl = false;
            self.modifiers.alt = false;
            self.modifiers.alt_gr = false;
        }
        Some(event)
    }

    fn resolve_key_output(&self, key: &OskKey) -> (u16, Option<char>) {
        if key.section == OskKeySection::NumPad {
            return self.resolve_numpad(key);
        }
        if key.section == OskKeySection::Navigation {
            return (key.vk, None);
        }
        if self.modifiers.ctrl || self.modifiers.alt {
            return (key.vk, None);
        }

        match key.vk {
            VK_RETURN => return (VK_RETURN, Some('\n')),
            VK_TAB => return (VK_TAB, Some('\t')),
            VK_SPACE => return (VK_SPACE, Some(' ')),
            VK_BACK | VK_ESCAPE | VK_DELETE => return (key.vk, None),
            _ => {}
        }

        if self.modifiers.alt_gr
            && let Some(ag) = &key.altgr_label
            && let Some(ch) = ag.chars().next()
        {
            return (key.vk, Some(ch));
        }

        let is_alpha = (b'A' as u16..=b'Z' as u16).contains(&key.vk);
        let use_shift = if is_alpha {
            self.modifiers.shift ^ self.modifiers.caps_lock
        } else {
            self.modifiers.shift
        };

        let ch = if use_shift {
            key.shift_label
                .as_deref()
                .and_then(|s| s.chars().next())
                .or_else(|| key.label.chars().next())
        } else {
            key.label.chars().next()
        };
        (key.vk, ch)
    }

    fn resolve_numpad(&self, key: &OskKey) -> (u16, Option<char>) {
        match key.vk {
            VK_RETURN => (VK_RETURN, Some('\n')),
            VK_DIVIDE => (VK_DIVIDE, Some('/')),
            VK_MULTIPLY => (VK_MULTIPLY, Some('*')),
            VK_SUBTRACT => (VK_SUBTRACT, Some('-')),
            VK_ADD => (VK_ADD, Some('+')),
            VK_NUMPAD0..=VK_NUMPAD9 => {
                if self.modifiers.num_lock {
                    let digit = ((key.vk - VK_NUMPAD0) as u8 + b'0') as char;
                    (key.vk, Some(digit))
                } else {
                    let nav_vk = match key.vk {
                        VK_NUMPAD0 => VK_INSERT,
                        VK_NUMPAD1 => VK_END,
                        VK_NUMPAD2 => VK_DOWN,
                        VK_NUMPAD3 => VK_NEXT,
                        VK_NUMPAD4 => VK_LEFT,
                        VK_NUMPAD5 => key.vk,
                        VK_NUMPAD6 => VK_RIGHT,
                        VK_NUMPAD7 => VK_HOME,
                        VK_NUMPAD8 => VK_UP,
                        VK_NUMPAD9 => VK_PRIOR,
                        _ => key.vk,
                    };
                    (nav_vk, None)
                }
            }
            VK_DECIMAL => {
                if self.modifiers.num_lock {
                    (VK_DECIMAL, Some('.'))
                } else {
                    (VK_DELETE, None)
                }
            }
            _ => (key.vk, None),
        }
    }

    pub fn emitted_events(&self) -> &[OskKeyEvent] {
        &self.events
    }

    pub fn drain_events(&mut self) -> Vec<OskKeyEvent> {
        std::mem::take(&mut self.events)
    }

    /// Collects printable Unicode characters emitted so far into a string.
    pub fn collected_text(&self) -> String {
        self.events.iter().filter_map(|e| e.unicode).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sapi_voices_ssml_and_queue_flags() {
        let mut sapi = SapiEngine::new();
        assert_eq!(sapi.voices().len(), 2);
        assert_eq!(sapi.active_voice().name, "Microsoft David");
        assert!(sapi.set_voice_by_name("Microsoft Zira"));
        assert_eq!(sapi.active_voice().name, "Microsoft Zira");

        sapi.set_rate(15);
        assert_eq!(sapi.rate(), 10);
        sapi.set_volume(150);
        assert_eq!(sapi.volume(), 100);
        sapi.set_pitch(-20);
        assert_eq!(sapi.pitch(), -10);

        let ssml = r#"<speak version="1.0"><!-- note --><prosody rate="fast">Hello &amp; <break time="100ms"/>welcome!</prosody></speak>"#;
        assert_eq!(strip_ssml(ssml), "Hello & welcome!");

        sapi.speak("First async", SPF_ASYNC);
        sapi.speak("Second async", SPF_ASYNC);
        assert_eq!(sapi.pending_count(), 2);
        assert_eq!(
            sapi.current_utterance().unwrap().spoken_text,
            "First async"
        );

        // Purge replaces pending utterances.
        sapi.speak(ssml, SPF_ASYNC | SPF_PURGEBEFORESPEAK | SPF_IS_XML);
        assert_eq!(sapi.pending_count(), 1);
        assert_eq!(
            sapi.current_utterance().unwrap().spoken_text,
            "Hello & welcome!"
        );
        assert_eq!(
            sapi.history()
                .iter()
                .filter(|u| u.state == UtteranceState::Purged)
                .count(),
            2
        );

        // Sync speak completes pending async items and itself.
        sapi.speak("Sync done", SPF_DEFAULT);
        assert_eq!(sapi.pending_count(), 0);
        assert_eq!(sapi.history().last().unwrap().spoken_text, "Sync done");
        assert_eq!(
            sapi.history().last().unwrap().state,
            UtteranceState::Completed
        );
    }

    #[test]
    fn magnification_transform_and_color_effects() {
        let mut mag = MagnificationEngine::new();
        assert_eq!(
            mag.mag_set_fullscreen_transform(2.0, 10, 20),
            Err(MagError::NotInitialized)
        );
        assert!(mag.mag_initialize());
        assert_eq!(
            mag.mag_set_fullscreen_transform(0.5, 0, 0),
            Err(MagError::InvalidMagLevel)
        );
        mag.mag_set_fullscreen_transform(2.5, 100, 50).unwrap();
        let (mx, my) = mag.screen_to_magnified(120.0, 70.0);
        assert!((mx - 50.0).abs() < 1e-4);
        assert!((my - 50.0).abs() < 1e-4);
        let (sx, sy) = mag.magnified_to_screen(mx, my);
        assert!((sx - 120.0).abs() < 1e-4);
        assert!((sy - 70.0).abs() < 1e-4);

        mag.mag_set_color_effect(MagColorEffect::invert()).unwrap();
        let mut pixel = [255, 0, 128, 255];
        mag.transform_rgba_buffer(&mut pixel).unwrap();
        assert_eq!(pixel, [0, 255, 127, 255]);

        let gray = MagColorEffect::grayscale().apply_rgba([255, 255, 255, 255]);
        assert_eq!(gray, [255, 255, 255, 255]);

        let prot = MagColorEffect::protanopia().apply_rgba([255, 0, 0, 255]);
        assert_eq!(prot[3], 255);
        assert!(prot[1] > 100);

        let deut = MagColorEffect::deuteranopia().apply_rgba([0, 255, 0, 255]);
        assert_eq!(deut[3], 255);
        assert!(deut[0] > 80);
    }

    #[test]
    fn osk_qwerty_modifiers_altgr_and_numpad() {
        let mut osk = OskEngine::new();
        assert!(!osk.keys_in_row(0).is_empty());
        assert!(!osk.keys_in_row(4).is_empty());

        // Shift + H, then sticky shift clears for 'i'.
        osk.press_key("ShiftLeft").unwrap();
        assert_eq!(osk.press_key("KeyH").unwrap().unicode, Some('H'));
        assert_eq!(osk.press_key("KeyI").unwrap().unicode, Some('i'));

        // CapsLock toggles uppercase; Shift + CapsLock produces lowercase.
        osk.press_key("CapsLock").unwrap();
        assert_eq!(osk.press_key("KeyA").unwrap().unicode, Some('A'));
        osk.press_key("ShiftLeft").unwrap();
        assert_eq!(osk.press_key("KeyB").unwrap().unicode, Some('b'));
        osk.press_key("CapsLock").unwrap();

        // AltGr produces accented / currency characters.
        osk.press_key("AltGr").unwrap();
        assert_eq!(osk.press_key("Digit4").unwrap().unicode, Some('€'));
        osk.press_key("AltGr").unwrap();
        assert_eq!(osk.press_key("KeyN").unwrap().unicode, Some('ñ'));

        // NumPad with NumLock on vs off.
        assert_eq!(osk.press_key("Numpad7").unwrap().unicode, Some('7'));
        osk.press_key("NumLock").unwrap();
        let nav = osk.press_key("Numpad7").unwrap();
        assert_eq!(nav.vk, VK_HOME);
        assert_eq!(nav.unicode, None);

        assert_eq!(osk.collected_text(), "HiAb€ñ7");
    }
}
