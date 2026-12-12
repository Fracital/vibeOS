//! `ctfmon.exe`: Text Services Framework (TSF), Input Method Editor (IME),
//! and Keyboard Layout Manager.
//!
//! Provides Win32-compatible keyboard layout tables (`0x0409` US English,
//! `0x0809` UK, `0x0407` German, `0x040C` French, `0x0411` Japanese, and more),
//! `ActivateKeyboardLayout`, `GetKeyboardLayoutList`, dead-key composition,
//! IME pre-edit state, and taskbar language indicator state (`EN`/`DE`/`FR`/`JP`).

use std::collections::BTreeMap;

/// Win32 `ActivateKeyboardLayout` sentinel for cycling to the next installed layout.
pub const HKL_NEXT: u32 = 1;
/// Win32 `ActivateKeyboardLayout` sentinel for cycling to the previous installed layout.
pub const HKL_PREV: u32 = 0;

/// Win32 `KLF_*` keyboard layout flags.
pub const KLF_ACTIVATE: u32 = 0x0000_0001;
pub const KLF_SUBSTITUTE_OK: u32 = 0x0000_0002;
pub const KLF_REORDER: u32 = 0x0000_0008;
pub const KLF_REPLACELANG: u32 = 0x0000_0010;
pub const KLF_NOTELLSHELL: u32 = 0x0000_0080;
pub const KLF_SETFORPROCESS: u32 = 0x0000_0100;

/// Metadata for a Windows keyboard layout (`HKL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardLayoutInfo {
    /// 32-bit Windows HKL (`(device_id << 16) | lang_id`).
    pub hkl: u32,
    pub lang_id: u16,
    pub layout_id: u16,
    pub bcp47: &'static str,
    pub display_name: &'static str,
    /// Two-letter taskbar language indicator code (`EN`, `DE`, `FR`, `JP`, ...).
    pub indicator_code: &'static str,
    pub ime_required: bool,
    pub has_dead_keys: bool,
    pub rtl: bool,
}

/// Built-in table of standard Windows keyboard layouts.
pub fn builtin_keyboard_layouts() -> &'static [KeyboardLayoutInfo] {
    &[
        KeyboardLayoutInfo {
            hkl: 0x0409_0409,
            lang_id: 0x0409,
            layout_id: 0x0409,
            bcp47: "en-US",
            display_name: "English (United States) - US",
            indicator_code: "EN",
            ime_required: false,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0809_0809,
            lang_id: 0x0809,
            layout_id: 0x0809,
            bcp47: "en-GB",
            display_name: "English (United Kingdom) - UK",
            indicator_code: "EN",
            ime_required: false,
            has_dead_keys: true,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0407_0407,
            lang_id: 0x0407,
            layout_id: 0x0407,
            bcp47: "de-DE",
            display_name: "German (Germany) - QWERTZ",
            indicator_code: "DE",
            ime_required: false,
            has_dead_keys: true,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x040C_040C,
            lang_id: 0x040C,
            layout_id: 0x040C,
            bcp47: "fr-FR",
            display_name: "French (France) - AZERTY",
            indicator_code: "FR",
            ime_required: false,
            has_dead_keys: true,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0411_0411,
            lang_id: 0x0411,
            layout_id: 0x0411,
            bcp47: "ja-JP",
            display_name: "Japanese (Japan) - Microsoft IME",
            indicator_code: "JP",
            ime_required: true,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x040A_040A,
            lang_id: 0x040A,
            layout_id: 0x040A,
            bcp47: "es-ES",
            display_name: "Spanish (Spain)",
            indicator_code: "ES",
            ime_required: false,
            has_dead_keys: true,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0410_0410,
            lang_id: 0x0410,
            layout_id: 0x0410,
            bcp47: "it-IT",
            display_name: "Italian (Italy)",
            indicator_code: "IT",
            ime_required: false,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0416_0416,
            lang_id: 0x0416,
            layout_id: 0x0416,
            bcp47: "pt-BR",
            display_name: "Portuguese (Brazil) - ABNT",
            indicator_code: "PT",
            ime_required: false,
            has_dead_keys: true,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0419_0419,
            lang_id: 0x0419,
            layout_id: 0x0419,
            bcp47: "ru-RU",
            display_name: "Russian (Russia)",
            indicator_code: "RU",
            ime_required: false,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0412_0412,
            lang_id: 0x0412,
            layout_id: 0x0412,
            bcp47: "ko-KR",
            display_name: "Korean (Korea) - Microsoft IME",
            indicator_code: "KO",
            ime_required: true,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0804_0804,
            lang_id: 0x0804,
            layout_id: 0x0804,
            bcp47: "zh-CN",
            display_name: "Chinese (Simplified, PRC) - Pinyin IME",
            indicator_code: "ZH",
            ime_required: true,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0404_0404,
            lang_id: 0x0404,
            layout_id: 0x0404,
            bcp47: "zh-TW",
            display_name: "Chinese (Traditional, Taiwan) - Bopomofo IME",
            indicator_code: "ZH",
            ime_required: true,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0001_0409,
            lang_id: 0x0409,
            layout_id: 0x0001,
            bcp47: "en-US",
            display_name: "English (United States) - Dvorak",
            indicator_code: "EN",
            ime_required: false,
            has_dead_keys: false,
            rtl: false,
        },
        KeyboardLayoutInfo {
            hkl: 0x0002_0409,
            lang_id: 0x0409,
            layout_id: 0x0002,
            bcp47: "en-US",
            display_name: "English (United States) - International",
            indicator_code: "EN",
            ime_required: false,
            has_dead_keys: true,
            rtl: false,
        },
    ]
}

/// Resolves a layout by full 32-bit HKL or low 16-bit LANGID (for example `0x0409` -> `0x04090409`).
pub fn lookup_layout(hkl_or_lang: u32) -> Option<KeyboardLayoutInfo> {
    let layouts = builtin_keyboard_layouts();
    if let Some(found) = layouts.iter().find(|l| l.hkl == hkl_or_lang) {
        return Some(*found);
    }
    let low = (hkl_or_lang & 0xFFFF) as u16;
    layouts.iter().find(|l| l.lang_id == low).copied()
}

/// Result of feeding a character through the dead-key composer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeyCompositionOutput {
    /// Character(s) ready to be committed to the focused edit control.
    Committed(String),
    /// A dead-key accent is buffered and waiting for the base character.
    PendingDeadKey(char),
}

/// Dead-key accent composition state machine used by European and US-International layouts.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct DeadKeyComposer {
    pending: Option<char>,
}

impl DeadKeyComposer {
    pub fn new() -> Self {
        Self { pending: None }
    }

    pub fn pending(&self) -> Option<char> {
        self.pending
    }

    pub fn reset(&mut self) {
        self.pending = None;
    }

    pub fn is_dead_key(ch: char) -> bool {
        matches!(ch, '\'' | '`' | '^' | '~' | '"' | '\u{00B4}' | '\u{00A8}')
    }

    /// Processes an incoming key character and returns either a pending dead key or committed text.
    pub fn feed(&mut self, ch: char) -> KeyCompositionOutput {
        if let Some(dead) = self.pending.take() {
            if ch == ' ' {
                return KeyCompositionOutput::Committed(dead.to_string());
            }
            if ch == dead {
                return KeyCompositionOutput::Committed(dead.to_string());
            }
            if let Some(composed) = compose_dead_pair(dead, ch) {
                return KeyCompositionOutput::Committed(composed.to_string());
            }
            let mut fallback = String::with_capacity(2);
            fallback.push(dead);
            fallback.push(ch);
            return KeyCompositionOutput::Committed(fallback);
        }

        if Self::is_dead_key(ch) {
            self.pending = Some(ch);
            KeyCompositionOutput::PendingDeadKey(ch)
        } else {
            KeyCompositionOutput::Committed(ch.to_string())
        }
    }
}

fn compose_dead_pair(dead: char, base: char) -> Option<char> {
    match (dead, base) {
        // Acute accent (' or ´)
        ('\'' | '\u{00B4}', 'a') => Some('á'),
        ('\'' | '\u{00B4}', 'e') => Some('é'),
        ('\'' | '\u{00B4}', 'i') => Some('í'),
        ('\'' | '\u{00B4}', 'o') => Some('ó'),
        ('\'' | '\u{00B4}', 'u') => Some('ú'),
        ('\'' | '\u{00B4}', 'y') => Some('ý'),
        ('\'' | '\u{00B4}', 'c') => Some('ç'),
        ('\'' | '\u{00B4}', 'A') => Some('Á'),
        ('\'' | '\u{00B4}', 'E') => Some('É'),
        ('\'' | '\u{00B4}', 'I') => Some('Í'),
        ('\'' | '\u{00B4}', 'O') => Some('Ó'),
        ('\'' | '\u{00B4}', 'U') => Some('Ú'),
        ('\'' | '\u{00B4}', 'Y') => Some('Ý'),
        ('\'' | '\u{00B4}', 'C') => Some('Ç'),
        // Grave accent (`)
        ('`', 'a') => Some('à'),
        ('`', 'e') => Some('è'),
        ('`', 'i') => Some('ì'),
        ('`', 'o') => Some('ò'),
        ('`', 'u') => Some('ù'),
        ('`', 'A') => Some('À'),
        ('`', 'E') => Some('È'),
        ('`', 'I') => Some('Ì'),
        ('`', 'O') => Some('Ò'),
        ('`', 'U') => Some('Ù'),
        // Circumflex (^)
        ('^', 'a') => Some('â'),
        ('^', 'e') => Some('ê'),
        ('^', 'i') => Some('î'),
        ('^', 'o') => Some('ô'),
        ('^', 'u') => Some('û'),
        ('^', 'A') => Some('Â'),
        ('^', 'E') => Some('Ê'),
        ('^', 'I') => Some('Î'),
        ('^', 'O') => Some('Ô'),
        ('^', 'U') => Some('Û'),
        // Tilde (~)
        ('~', 'a') => Some('ã'),
        ('~', 'n') => Some('ñ'),
        ('~', 'o') => Some('õ'),
        ('~', 'A') => Some('Ã'),
        ('~', 'N') => Some('Ñ'),
        ('~', 'O') => Some('Õ'),
        // Diaeresis / umlaut (" or ¨)
        ('"' | '\u{00A8}', 'a') => Some('ä'),
        ('"' | '\u{00A8}', 'e') => Some('ë'),
        ('"' | '\u{00A8}', 'i') => Some('ï'),
        ('"' | '\u{00A8}', 'o') => Some('ö'),
        ('"' | '\u{00A8}', 'u') => Some('ü'),
        ('"' | '\u{00A8}', 'y') => Some('ÿ'),
        ('"' | '\u{00A8}', 'A') => Some('Ä'),
        ('"' | '\u{00A8}', 'E') => Some('Ë'),
        ('"' | '\u{00A8}', 'I') => Some('Ï'),
        ('"' | '\u{00A8}', 'O') => Some('Ö'),
        ('"' | '\u{00A8}', 'U') => Some('Ü'),
        _ => None,
    }
}

/// Active IME input conversion mode for East Asian layouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImeMode {
    Direct,
    Hiragana,
    Katakana,
    Hangul,
    Pinyin,
}

impl ImeMode {
    pub const fn short_label(self) -> &'static str {
        match self {
            Self::Direct => "A",
            Self::Hiragana => "あ",
            Self::Katakana => "カ",
            Self::Hangul => "가",
            Self::Pinyin => "中",
        }
    }
}

/// TSF / IME pre-edit composition buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImeCompositionState {
    pub mode: ImeMode,
    pub preedit: String,
    pub candidates: Vec<String>,
    pub selected_candidate: usize,
}

impl Default for ImeCompositionState {
    fn default() -> Self {
        Self {
            mode: ImeMode::Direct,
            preedit: String::new(),
            candidates: Vec::new(),
            selected_candidate: 0,
        }
    }
}

impl ImeCompositionState {
    pub fn push_char(&mut self, ch: char) {
        self.preedit.push(ch);
    }

    pub fn set_candidates(&mut self, candidates: Vec<String>) {
        self.candidates = candidates;
        self.selected_candidate = 0;
    }

    pub fn commit(&mut self) -> String {
        let committed = if !self.candidates.is_empty() {
            let idx = self.selected_candidate.min(self.candidates.len() - 1);
            self.candidates[idx].clone()
        } else {
            self.preedit.clone()
        };
        self.preedit.clear();
        self.candidates.clear();
        self.selected_candidate = 0;
        committed
    }

    pub fn cancel(&mut self) {
        self.preedit.clear();
        self.candidates.clear();
        self.selected_candidate = 0;
    }
}

/// Snapshot of the taskbar language indicator (`EN` / `DE` / `FR` / `JP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LanguageBarState {
    pub active_hkl: u32,
    pub indicator_code: String,
    pub bcp47: String,
    pub tooltip: String,
    pub ime_active: bool,
    pub ime_mode_label: String,
    pub visible: bool,
    pub docked_in_taskbar: bool,
    pub available_count: usize,
}

/// `ctfmon.exe` Text Services Framework and keyboard layout manager.
pub struct CtfmonManager {
    installed: Vec<KeyboardLayoutInfo>,
    active_index: usize,
    thread_layouts: BTreeMap<u32, u32>,
    dead_keys: DeadKeyComposer,
    ime: ImeCompositionState,
    docked_in_taskbar: bool,
}

impl CtfmonManager {
    /// Creates a `ctfmon.exe` manager preloaded with US English, UK, German, French, and Japanese.
    pub fn new_default() -> Self {
        Self::with_layouts(&[
            0x0409_0409,
            0x0809_0809,
            0x0407_0407,
            0x040C_040C,
            0x0411_0411,
        ])
    }

    /// Creates a `ctfmon.exe` manager with the specified HKL or LANGID list.
    pub fn with_layouts(hkls: &[u32]) -> Self {
        let mut installed = Vec::new();
        for &code in hkls {
            if let Some(info) = lookup_layout(code) {
                if !installed.iter().any(|existing: &KeyboardLayoutInfo| existing.hkl == info.hkl) {
                    installed.push(info);
                }
            }
        }
        if installed.is_empty() {
            installed.push(builtin_keyboard_layouts()[0]);
        }
        let mut mgr = Self {
            installed,
            active_index: 0,
            thread_layouts: BTreeMap::new(),
            dead_keys: DeadKeyComposer::new(),
            ime: ImeCompositionState::default(),
            docked_in_taskbar: true,
        };
        mgr.sync_ime_mode();
        mgr
    }

    /// Win32 `LoadKeyboardLayoutW`: loads a layout by 8-hex-digit name (e.g. `"00000407"`).
    pub fn load_keyboard_layout_name(&mut self, klid: &str, flags: u32) -> Option<u32> {
        let parsed = u32::from_str_radix(klid.trim(), 16).ok()?;
        self.load_keyboard_layout(parsed, flags)
    }

    /// Loads a keyboard layout into the installed list and optionally activates it (`KLF_ACTIVATE`).
    pub fn load_keyboard_layout(&mut self, hkl_or_lang: u32, flags: u32) -> Option<u32> {
        let info = lookup_layout(hkl_or_lang)?;
        if !self.installed.iter().any(|l| l.hkl == info.hkl) {
            self.installed.push(info);
        }
        if flags & KLF_ACTIVATE != 0 {
            self.activate_keyboard_layout(info.hkl, flags);
        }
        Some(info.hkl)
    }

    /// Win32 `UnloadKeyboardLayout`: removes an installed layout (never removes the last layout).
    pub fn unload_keyboard_layout(&mut self, hkl: u32) -> bool {
        if self.installed.len() <= 1 {
            return false;
        }
        if let Some(pos) = self.installed.iter().position(|l| l.hkl == hkl) {
            self.installed.remove(pos);
            if self.active_index >= self.installed.len() {
                self.active_index = 0;
            }
            self.dead_keys.reset();
            self.sync_ime_mode();
            true
        } else {
            false
        }
    }

    /// Win32 `ActivateKeyboardLayout`: activates a specific HKL (or `HKL_NEXT` / `HKL_PREV`)
    /// and returns the previous active HKL.
    pub fn activate_keyboard_layout(&mut self, hkl: u32, flags: u32) -> u32 {
        let prev = self.active_layout().hkl;
        let len = self.installed.len();
        if len == 0 {
            return prev;
        }

        let target_idx = if hkl == HKL_NEXT {
            Some((self.active_index + 1) % len)
        } else if hkl == HKL_PREV {
            Some((self.active_index + len - 1) % len)
        } else if let Some(pos) = self.installed.iter().position(|l| l.hkl == hkl) {
            Some(pos)
        } else {
            // Also accept a 16-bit LANGID match (e.g. 0x0407 -> 0x04070407).
            let low = (hkl & 0xFFFF) as u16;
            self.installed.iter().position(|l| l.lang_id == low)
        };

        if let Some(idx) = target_idx {
            if flags & KLF_REORDER != 0 && idx != 0 {
                let item = self.installed.remove(idx);
                self.installed.insert(0, item);
                self.active_index = 0;
            } else {
                self.active_index = idx;
            }
            self.dead_keys.reset();
            self.sync_ime_mode();
        }
        prev
    }

    /// Win32 `GetKeyboardLayoutList`: returns all installed HKLs in order.
    pub fn get_keyboard_layout_list(&self) -> Vec<u32> {
        self.installed.iter().map(|l| l.hkl).collect()
    }

    /// Win32 `GetKeyboardLayout`: returns the layout for `thread_id` (0 = active thread).
    pub fn get_keyboard_layout(&self, thread_id: u32) -> u32 {
        if thread_id != 0 {
            if let Some(&hkl) = self.thread_layouts.get(&thread_id) {
                return hkl;
            }
        }
        self.active_layout().hkl
    }

    /// Assigns a thread-specific keyboard layout override.
    pub fn set_thread_layout(&mut self, thread_id: u32, hkl: u32) -> bool {
        if let Some(info) = lookup_layout(hkl) {
            self.thread_layouts.insert(thread_id, info.hkl);
            true
        } else {
            false
        }
    }

    /// Win32 `GetKeyboardLayoutNameW`: returns the 8-hex-digit layout name (e.g. `"00000409"`).
    pub fn get_keyboard_layout_name(&self) -> String {
        format!("{:08X}", self.active_layout().lang_id as u32)
    }

    pub fn active_layout(&self) -> KeyboardLayoutInfo {
        self.installed[self.active_index]
    }

    /// Handles `Alt+Shift` or `Win+Space` layout cycling hotkey.
    pub fn cycle_next_layout(&mut self) -> KeyboardLayoutInfo {
        self.activate_keyboard_layout(HKL_NEXT, KLF_ACTIVATE);
        self.active_layout()
    }

    /// Processes a typed character through the active layout's dead-key composer.
    pub fn process_key_char(&mut self, ch: char) -> KeyCompositionOutput {
        if self.active_layout().has_dead_keys {
            self.dead_keys.feed(ch)
        } else {
            KeyCompositionOutput::Committed(ch.to_string())
        }
    }

    pub fn ime_state(&self) -> &ImeCompositionState {
        &self.ime
    }

    pub fn ime_state_mut(&mut self) -> &mut ImeCompositionState {
        &mut self.ime
    }

    /// Returns the taskbar language indicator state (`EN`/`DE`/`FR`/`JP`).
    pub fn language_bar_state(&self) -> LanguageBarState {
        let active = self.active_layout();
        LanguageBarState {
            active_hkl: active.hkl,
            indicator_code: active.indicator_code.to_string(),
            bcp47: active.bcp47.to_string(),
            tooltip: active.display_name.to_string(),
            ime_active: active.ime_required,
            ime_mode_label: self.ime.mode.short_label().to_string(),
            visible: self.installed.len() > 1 || active.ime_required,
            docked_in_taskbar: self.docked_in_taskbar,
            available_count: self.installed.len(),
        }
    }

    fn sync_ime_mode(&mut self) {
        let active = self.active_layout();
        self.ime.cancel();
        self.ime.mode = match active.lang_id {
            0x0411 => ImeMode::Hiragana,
            0x0412 => ImeMode::Hangul,
            0x0804 | 0x0404 => ImeMode::Pinyin,
            _ => ImeMode::Direct,
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyboard_layout_list_and_activation_cycle() {
        let mut ctf = CtfmonManager::new_default();
        let list = ctf.get_keyboard_layout_list();
        assert_eq!(list.len(), 5);
        assert_eq!(ctf.get_keyboard_layout(0), 0x0409_0409);
        assert_eq!(ctf.get_keyboard_layout_name(), "00000409");
        assert_eq!(ctf.language_bar_state().indicator_code, "EN");

        let prev = ctf.activate_keyboard_layout(0x0407_0407, KLF_ACTIVATE);
        assert_eq!(prev, 0x0409_0409);
        assert_eq!(ctf.language_bar_state().indicator_code, "DE");

        ctf.activate_keyboard_layout(0x040C, KLF_ACTIVATE);
        assert_eq!(ctf.language_bar_state().indicator_code, "FR");

        ctf.activate_keyboard_layout(0x0411, KLF_ACTIVATE);
        let bar = ctf.language_bar_state();
        assert_eq!(bar.indicator_code, "JP");
        assert!(bar.ime_active);
        assert_eq!(bar.ime_mode_label, "あ");

        // Cycle wraps back to US English.
        let next = ctf.cycle_next_layout();
        assert_eq!(next.hkl, 0x0409_0409);
    }

    #[test]
    fn dead_key_composition_handles_accents_and_fallbacks() {
        let mut ctf = CtfmonManager::with_layouts(&[0x040C_040C]); // French has dead keys
        assert_eq!(
            ctf.process_key_char('^'),
            KeyCompositionOutput::PendingDeadKey('^')
        );
        assert_eq!(
            ctf.process_key_char('e'),
            KeyCompositionOutput::Committed("ê".to_string())
        );

        assert_eq!(
            ctf.process_key_char('\''),
            KeyCompositionOutput::PendingDeadKey('\'')
        );
        assert_eq!(
            ctf.process_key_char('c'),
            KeyCompositionOutput::Committed("ç".to_string())
        );

        // Non-composable pair emits both characters.
        assert_eq!(
            ctf.process_key_char('~'),
            KeyCompositionOutput::PendingDeadKey('~')
        );
        assert_eq!(
            ctf.process_key_char('x'),
            KeyCompositionOutput::Committed("~x".to_string())
        );

        // Dead key followed by space emits standalone accent.
        assert_eq!(
            ctf.process_key_char('"'),
            KeyCompositionOutput::PendingDeadKey('"')
        );
        assert_eq!(
            ctf.process_key_char(' '),
            KeyCompositionOutput::Committed("\"".to_string())
        );
    }

    #[test]
    fn load_unload_and_ime_commit_flow() {
        let mut ctf = CtfmonManager::with_layouts(&[0x0409_0409]);
        assert!(!ctf.unload_keyboard_layout(0x0409_0409)); // cannot unload last layout

        let loaded = ctf
            .load_keyboard_layout_name("00000411", KLF_ACTIVATE)
            .expect("Japanese layout should load");
        assert_eq!(loaded, 0x0411_0411);
        assert_eq!(ctf.get_keyboard_layout_list().len(), 2);

        ctf.ime_state_mut().push_char('n');
        ctf.ime_state_mut().push_char('i');
        ctf.ime_state_mut()
            .set_candidates(vec!["に".to_string(), "二".to_string()]);
        assert_eq!(ctf.ime_state_mut().commit(), "に");

        assert!(ctf.unload_keyboard_layout(0x0411_0411));
        assert_eq!(ctf.get_keyboard_layout(0), 0x0409_0409);
    }
}
