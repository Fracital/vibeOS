//! Win32 Keyboard Layout, Dead-Key, and IME Composition Pipeline
//! (`ToUnicodeEx`, per-thread HKL management, `TranslateMessage`,
//! `ImmGetCompositionStringW`, and `ImmGetCandidateListW`).
//!
//! Bridges:
//! - `crate::input_io::keyboard` (virtual key constants, `ToUnicodeResult`, `MapVkType`)
//! - `crate::ui_dlls::imm32` (`ImmManager`, `ImcContext`, `CandidateList`, `GCS_*`, `WM_IME_*`)
//! - `crate::win32k::user32` (`WindowManager`, `Msg`, message posting)
//! - `crate::recomp` (`RecompDialogSpec`, `RecompControlSpec`, `RecompDialogTree`)

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::input_io::keyboard::{
    MapVkType, ToUnicodeResult, VK_0, VK_1, VK_2, VK_3, VK_4, VK_5, VK_6, VK_7, VK_8, VK_9, VK_A,
    VK_B, VK_BACK, VK_C, VK_CAPITAL, VK_CONTROL, VK_D, VK_DOWN, VK_E, VK_ESCAPE, VK_F, VK_G, VK_H,
    VK_I, VK_J, VK_K, VK_L, VK_LCONTROL, VK_LEFT, VK_LMENU, VK_LSHIFT, VK_M, VK_MENU, VK_N,
    VK_NEXT, VK_NUMLOCK, VK_NUMPAD0, VK_NUMPAD9, VK_O, VK_OEM_1, VK_OEM_102, VK_OEM_2, VK_OEM_3,
    VK_OEM_4, VK_OEM_5, VK_OEM_6, VK_OEM_7, VK_OEM_8, VK_OEM_COMMA, VK_OEM_MINUS, VK_OEM_PERIOD,
    VK_OEM_PLUS, VK_P, VK_PRIOR, VK_Q, VK_R, VK_RCONTROL, VK_RETURN, VK_RIGHT, VK_RMENU, VK_RSHIFT,
    VK_S, VK_SCROLL, VK_SHIFT, VK_SPACE, VK_T, VK_TAB, VK_U, VK_UP, VK_V, VK_W, VK_X, VK_Y, VK_Z,
    WM_CHAR, WM_DEADCHAR, WM_KEYDOWN, WM_SYSCHAR, WM_SYSDEADCHAR, WM_SYSKEYDOWN,
};
use crate::recomp::{DialogBaseUnits, RecompControlSpec, RecompDialogSpec, RecompDialogTree};
use crate::ui_dlls::imm32::{
    CandidateList, CompositionData, CompositionForm, Himc, Hwnd, ImmManager, ATTR_CONVERTED,
    ATTR_INPUT, ATTR_TARGET_CONVERTED, CPS_CANCEL, CPS_COMPLETE, GCS_COMPATTR, GCS_COMPCLAUSE,
    GCS_COMPREADSTR, GCS_COMPSTR, GCS_CURSORPOS, GCS_RESULTREADSTR, GCS_RESULTSTR, IME_CAND_READ,
    IME_CMODE_ALPHANUMERIC, IME_CMODE_KATAKANA, IME_CMODE_NATIVE, IMN_CHANGECANDIDATE,
    IMN_CLOSECANDIDATE, IMN_OPENCANDIDATE, NI_COMPOSITIONSTR, WM_IME_COMPOSITION,
    WM_IME_ENDCOMPOSITION, WM_IME_NOTIFY, WM_IME_STARTCOMPOSITION,
};
use crate::win32k::user32::{Msg, WindowManager};

// ============================================================================
// Win32 Constants: HKLs, KLF flags, Input Language Messages, IMM32 Errors
// ============================================================================

/// Standard Win32 HKL values (high word = device/layout ID, low word = LANGID).
pub const HKL_US: u32 = 0x0409_0409;
pub const HKL_US_INTERNATIONAL: u32 = 0x0002_0409;
pub const HKL_UK: u32 = 0x0809_0809;
pub const HKL_GERMAN: u32 = 0x0407_0407;
pub const HKL_FRENCH: u32 = 0x040C_040C;
pub const HKL_SPANISH: u32 = 0x0C0A_0C0A;
pub const HKL_JAPANESE: u32 = 0x0411_0411;
pub const HKL_KOREAN: u32 = 0x0412_0412;
pub const HKL_CHINESE_SIMPLIFIED: u32 = 0x0804_0804;
pub const HKL_RUSSIAN: u32 = 0x0419_0419;

/// Short 16-bit LANGID forms accepted by HKL lookup helpers.
pub const LANGID_US: u16 = 0x0409;
pub const LANGID_UK: u16 = 0x0809;
pub const LANGID_GERMAN: u16 = 0x0407;
pub const LANGID_FRENCH: u16 = 0x040C;
pub const LANGID_SPANISH: u16 = 0x0C0A;
pub const LANGID_JAPANESE: u16 = 0x0411;
pub const LANGID_KOREAN: u16 = 0x0412;
pub const LANGID_CHINESE_SIMPLIFIED: u16 = 0x0804;
pub const LANGID_RUSSIAN: u16 = 0x0419;

/// `ActivateKeyboardLayout` special HKL selectors.
pub const HKL_PREV: u32 = 0;
pub const HKL_NEXT: u32 = 1;

/// `LoadKeyboardLayoutW` / `ActivateKeyboardLayout` flags (`KLF_*`).
pub const KLF_ACTIVATE: u32 = 0x0000_0001;
pub const KLF_SUBSTITUTE_OK: u32 = 0x0000_0002;
pub const KLF_REORDER: u32 = 0x0000_0008;
pub const KLF_REPLACELANG: u32 = 0x0000_0010;
pub const KLF_NOTELLSHELL: u32 = 0x0000_0080;
pub const KLF_SETFORPROCESS: u32 = 0x0000_0100;
pub const KLF_RESET: u32 = 0x4000_0000;

/// Win32 input language change messages.
pub const WM_INPUTLANGCHANGEREQUEST: u32 = 0x0050;
pub const WM_INPUTLANGCHANGE: u32 = 0x0051;

/// `WM_INPUTLANGCHANGEREQUEST` `wParam` flags.
pub const INPUTLANGCHANGE_SYSCHARSET: usize = 0x0001;
pub const INPUTLANGCHANGE_FORWARD: usize = 0x0002;
pub const INPUTLANGCHANGE_BACKWARD: usize = 0x0004;

/// Win32 GDI charset identifiers passed in `WM_INPUTLANGCHANGE` `wParam`.
pub const ANSI_CHARSET: usize = 0;
pub const SHIFTJIS_CHARSET: usize = 128;
pub const HANGUL_CHARSET: usize = 129;
pub const GB2312_CHARSET: usize = 134;
pub const RUSSIAN_CHARSET: usize = 204;

/// `GetKeyboardLayoutNameW` buffer length including NUL terminator.
pub const KL_NAMELENGTH: usize = 9;

/// `ToUnicodeEx` `wFlags` bit 2: do not modify keyboard dead-key state (Windows 10 1607+).
pub const TOUNICODE_PRESERVE_STATE: u32 = 0x0004;

/// `ImmGetCompositionStringW` error return codes.
pub const IMM_ERROR_NODATA: i32 = -1;
pub const IMM_ERROR_GENERAL: i32 = -2;

/// Win32 `VK_KANA` / `VK_HANGUL` toggle virtual key (0x15).
pub const VK_KANA: u8 = 0x15;

/// Win32 `KEYBOARD_INDICATOR_PARAMETERS.LedFlags` (`IOCTL_KEYBOARD_SET_INDICATORS`).
pub const KEYBOARD_SCROLL_LOCK_ON: u16 = 0x0001;
pub const KEYBOARD_NUM_LOCK_ON: u16 = 0x0002;
pub const KEYBOARD_CAPS_LOCK_ON: u16 = 0x0004;
pub const KEYBOARD_KANA_LOCK_ON: u16 = 0x0008;

// ============================================================================
// Dead-Key Accent Engine (9 Accents + Complete Composition Tables)
// ============================================================================

/// Dead-key diacritic categories supported across Win32 keyboard layouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DeadKeyAccent {
    /// Acute accent (`´`, U+00B4).
    Acute,
    /// Grave accent (`` ` ``, U+0060).
    Grave,
    /// Circumflex accent (`^`, U+005E).
    Circumflex,
    /// Tilde (`~`, U+007E).
    Tilde,
    /// Diaeresis / umlaut (`¨`, U+00A8).
    Diaeresis,
    /// Caron / hacek (`ˇ`, U+02C7).
    Caron,
    /// Ring above (`°`, U+00B0).
    Ring,
    /// Cedilla (`¸`, U+00B8).
    Cedilla,
    /// Double acute (`˝`, U+02DD).
    DoubleAcute,
}

impl DeadKeyAccent {
    /// Spacing character emitted in `WM_DEADCHAR` and when combined with Space.
    pub const fn spacing_char(self) -> char {
        match self {
            Self::Acute => '\u{00B4}',
            Self::Grave => '`',
            Self::Circumflex => '^',
            Self::Tilde => '~',
            Self::Diaeresis => '\u{00A8}',
            Self::Caron => '\u{02C7}',
            Self::Ring => '\u{00B0}',
            Self::Cedilla => '\u{00B8}',
            Self::DoubleAcute => '\u{02DD}',
        }
    }

    /// ASCII fallback spacing character used by US-International when pressing dead key + space.
    pub const fn us_intl_spacing_char(self) -> char {
        match self {
            Self::Acute => '\'',
            Self::Grave => '`',
            Self::Circumflex => '^',
            Self::Tilde => '~',
            Self::Diaeresis => '"',
            other => other.spacing_char(),
        }
    }

    /// Unicode combining diacritical mark corresponding to this dead-key accent.
    pub const fn combining_mark(self) -> char {
        match self {
            Self::Acute => '\u{0301}',
            Self::Grave => '\u{0300}',
            Self::Circumflex => '\u{0302}',
            Self::Tilde => '\u{0303}',
            Self::Diaeresis => '\u{0308}',
            Self::Caron => '\u{030C}',
            Self::Ring => '\u{030A}',
            Self::Cedilla => '\u{0327}',
            Self::DoubleAcute => '\u{030B}',
        }
    }

    /// Maps a spacing dead-key character back to its `DeadKeyAccent` category.
    pub const fn from_spacing_char(ch: char) -> Option<Self> {
        match ch {
            '\u{00B4}' | '\'' => Some(Self::Acute),
            '`' => Some(Self::Grave),
            '^' => Some(Self::Circumflex),
            '~' => Some(Self::Tilde),
            '\u{00A8}' | '"' => Some(Self::Diaeresis),
            '\u{02C7}' => Some(Self::Caron),
            '\u{00B0}' => Some(Self::Ring),
            '\u{00B8}' => Some(Self::Cedilla),
            '\u{02DD}' => Some(Self::DoubleAcute),
            _ => None,
        }
    }

    /// Combines this dead-key accent with a base character.
    ///
    /// Returns `Some(composed)` if a precomposed Unicode character exists (or the spacing
    /// character when `base == ' '`), or `None` if the pair cannot be combined (in which
    /// case Win32 emits both the spacing accent and the base character).
    pub const fn compose(self, base: char, us_intl_mode: bool) -> Option<char> {
        if base == ' ' {
            return Some(if us_intl_mode {
                self.us_intl_spacing_char()
            } else {
                self.spacing_char()
            });
        }
        match (self, base) {
            // Acute
            (Self::Acute, 'a') => Some('á'),
            (Self::Acute, 'A') => Some('Á'),
            (Self::Acute, 'e') => Some('é'),
            (Self::Acute, 'E') => Some('É'),
            (Self::Acute, 'i') => Some('í'),
            (Self::Acute, 'I') => Some('Í'),
            (Self::Acute, 'o') => Some('ó'),
            (Self::Acute, 'O') => Some('Ó'),
            (Self::Acute, 'u') => Some('ú'),
            (Self::Acute, 'U') => Some('Ú'),
            (Self::Acute, 'y') => Some('ý'),
            (Self::Acute, 'Y') => Some('Ý'),
            (Self::Acute, 'c') => Some(if us_intl_mode { 'ç' } else { 'ć' }),
            (Self::Acute, 'C') => Some(if us_intl_mode { 'Ç' } else { 'Ć' }),
            (Self::Acute, 'n') => Some('ń'),
            (Self::Acute, 'N') => Some('Ń'),
            (Self::Acute, 's') => Some('ś'),
            (Self::Acute, 'S') => Some('Ś'),
            (Self::Acute, 'z') => Some('ź'),
            (Self::Acute, 'Z') => Some('Ź'),
            (Self::Acute, 'l') => Some('ĺ'),
            (Self::Acute, 'L') => Some('Ĺ'),
            (Self::Acute, 'r') => Some('ŕ'),
            (Self::Acute, 'R') => Some('Ŕ'),
            (Self::Acute, 'g') => Some('ǵ'),
            (Self::Acute, 'G') => Some('Ǵ'),
            (Self::Acute, 'k') => Some('ḱ'),
            (Self::Acute, 'K') => Some('Ḱ'),
            (Self::Acute, 'm') => Some('ḿ'),
            (Self::Acute, 'M') => Some('Ḿ'),
            (Self::Acute, 'p') => Some('ṕ'),
            (Self::Acute, 'P') => Some('Ṕ'),
            (Self::Acute, 'w') => Some('ẃ'),
            (Self::Acute, 'W') => Some('Ẃ'),

            // Grave
            (Self::Grave, 'a') => Some('à'),
            (Self::Grave, 'A') => Some('À'),
            (Self::Grave, 'e') => Some('è'),
            (Self::Grave, 'E') => Some('È'),
            (Self::Grave, 'i') => Some('ì'),
            (Self::Grave, 'I') => Some('Ì'),
            (Self::Grave, 'o') => Some('ò'),
            (Self::Grave, 'O') => Some('Ò'),
            (Self::Grave, 'u') => Some('ù'),
            (Self::Grave, 'U') => Some('Ù'),
            (Self::Grave, 'n') => Some('ǹ'),
            (Self::Grave, 'N') => Some('Ǹ'),
            (Self::Grave, 'w') => Some('ẁ'),
            (Self::Grave, 'W') => Some('Ẁ'),
            (Self::Grave, 'y') => Some('ỳ'),
            (Self::Grave, 'Y') => Some('Ỳ'),

            // Circumflex
            (Self::Circumflex, 'a') => Some('â'),
            (Self::Circumflex, 'A') => Some('Â'),
            (Self::Circumflex, 'e') => Some('ê'),
            (Self::Circumflex, 'E') => Some('Ê'),
            (Self::Circumflex, 'i') => Some('î'),
            (Self::Circumflex, 'I') => Some('Î'),
            (Self::Circumflex, 'o') => Some('ô'),
            (Self::Circumflex, 'O') => Some('Ô'),
            (Self::Circumflex, 'u') => Some('û'),
            (Self::Circumflex, 'U') => Some('Û'),
            (Self::Circumflex, 'c') => Some('ĉ'),
            (Self::Circumflex, 'C') => Some('Ĉ'),
            (Self::Circumflex, 'g') => Some('ĝ'),
            (Self::Circumflex, 'G') => Some('Ĝ'),
            (Self::Circumflex, 'h') => Some('ĥ'),
            (Self::Circumflex, 'H') => Some('Ĥ'),
            (Self::Circumflex, 'j') => Some('ĵ'),
            (Self::Circumflex, 'J') => Some('Ĵ'),
            (Self::Circumflex, 's') => Some('ŝ'),
            (Self::Circumflex, 'S') => Some('Ŝ'),
            (Self::Circumflex, 'w') => Some('ŵ'),
            (Self::Circumflex, 'W') => Some('Ŵ'),
            (Self::Circumflex, 'y') => Some('ŷ'),
            (Self::Circumflex, 'Y') => Some('Ŷ'),

            // Tilde
            (Self::Tilde, 'a') => Some('ã'),
            (Self::Tilde, 'A') => Some('Ã'),
            (Self::Tilde, 'n') => Some('ñ'),
            (Self::Tilde, 'N') => Some('Ñ'),
            (Self::Tilde, 'o') => Some('õ'),
            (Self::Tilde, 'O') => Some('Õ'),
            (Self::Tilde, 'i') => Some('ĩ'),
            (Self::Tilde, 'I') => Some('Ĩ'),
            (Self::Tilde, 'u') => Some('ũ'),
            (Self::Tilde, 'U') => Some('Ũ'),
            (Self::Tilde, 'e') => Some('ẽ'),
            (Self::Tilde, 'E') => Some('Ẽ'),
            (Self::Tilde, 'v') => Some('ṽ'),
            (Self::Tilde, 'V') => Some('Ṽ'),
            (Self::Tilde, 'y') => Some('ỹ'),
            (Self::Tilde, 'Y') => Some('Ỹ'),

            // Diaeresis / Umlaut
            (Self::Diaeresis, 'a') => Some('ä'),
            (Self::Diaeresis, 'A') => Some('Ä'),
            (Self::Diaeresis, 'e') => Some('ë'),
            (Self::Diaeresis, 'E') => Some('Ë'),
            (Self::Diaeresis, 'i') => Some('ï'),
            (Self::Diaeresis, 'I') => Some('Ï'),
            (Self::Diaeresis, 'o') => Some('ö'),
            (Self::Diaeresis, 'O') => Some('Ö'),
            (Self::Diaeresis, 'u') => Some('ü'),
            (Self::Diaeresis, 'U') => Some('Ü'),
            (Self::Diaeresis, 'y') => Some('ÿ'),
            (Self::Diaeresis, 'Y') => Some('Ÿ'),
            (Self::Diaeresis, 'h') => Some('ḧ'),
            (Self::Diaeresis, 'H') => Some('Ḧ'),
            (Self::Diaeresis, 't') => Some('ẗ'),
            (Self::Diaeresis, 'w') => Some('ẅ'),
            (Self::Diaeresis, 'W') => Some('Ẅ'),
            (Self::Diaeresis, 'x') => Some('ẍ'),
            (Self::Diaeresis, 'X') => Some('Ẍ'),

            // Caron / Hacek
            (Self::Caron, 'a') => Some('ǎ'),
            (Self::Caron, 'A') => Some('Ǎ'),
            (Self::Caron, 'c') => Some('č'),
            (Self::Caron, 'C') => Some('Č'),
            (Self::Caron, 'd') => Some('ď'),
            (Self::Caron, 'D') => Some('Ď'),
            (Self::Caron, 'e') => Some('ě'),
            (Self::Caron, 'E') => Some('Ě'),
            (Self::Caron, 'g') => Some('ǧ'),
            (Self::Caron, 'G') => Some('Ǧ'),
            (Self::Caron, 'h') => Some('ȟ'),
            (Self::Caron, 'H') => Some('Ȟ'),
            (Self::Caron, 'i') => Some('ǐ'),
            (Self::Caron, 'I') => Some('Ǐ'),
            (Self::Caron, 'j') => Some('ǰ'),
            (Self::Caron, 'k') => Some('ǩ'),
            (Self::Caron, 'K') => Some('Ǩ'),
            (Self::Caron, 'l') => Some('ľ'),
            (Self::Caron, 'L') => Some('Ľ'),
            (Self::Caron, 'n') => Some('ň'),
            (Self::Caron, 'N') => Some('Ň'),
            (Self::Caron, 'o') => Some('ǒ'),
            (Self::Caron, 'O') => Some('Ǒ'),
            (Self::Caron, 'r') => Some('ř'),
            (Self::Caron, 'R') => Some('Ř'),
            (Self::Caron, 's') => Some('š'),
            (Self::Caron, 'S') => Some('Š'),
            (Self::Caron, 't') => Some('ť'),
            (Self::Caron, 'T') => Some('Ť'),
            (Self::Caron, 'u') => Some('ǔ'),
            (Self::Caron, 'U') => Some('Ǔ'),
            (Self::Caron, 'z') => Some('ž'),
            (Self::Caron, 'Z') => Some('Ž'),

            // Ring above
            (Self::Ring, 'a') => Some('å'),
            (Self::Ring, 'A') => Some('Å'),
            (Self::Ring, 'u') => Some('ů'),
            (Self::Ring, 'U') => Some('Ů'),
            (Self::Ring, 'w') => Some('ẘ'),
            (Self::Ring, 'y') => Some('ẙ'),

            // Cedilla
            (Self::Cedilla, 'c') => Some('ç'),
            (Self::Cedilla, 'C') => Some('Ç'),
            (Self::Cedilla, 'd') => Some('ḑ'),
            (Self::Cedilla, 'D') => Some('Ḑ'),
            (Self::Cedilla, 'e') => Some('ȩ'),
            (Self::Cedilla, 'E') => Some('Ȩ'),
            (Self::Cedilla, 'h') => Some('ḩ'),
            (Self::Cedilla, 'H') => Some('Ḩ'),
            (Self::Cedilla, 's') => Some('ş'),
            (Self::Cedilla, 'S') => Some('Ş'),
            (Self::Cedilla, 't') => Some('ţ'),
            (Self::Cedilla, 'T') => Some('Ţ'),
            (Self::Cedilla, 'g') => Some('ģ'),
            (Self::Cedilla, 'G') => Some('Ģ'),
            (Self::Cedilla, 'k') => Some('ķ'),
            (Self::Cedilla, 'K') => Some('Ķ'),
            (Self::Cedilla, 'l') => Some('ļ'),
            (Self::Cedilla, 'L') => Some('Ļ'),
            (Self::Cedilla, 'n') => Some('ņ'),
            (Self::Cedilla, 'N') => Some('Ņ'),
            (Self::Cedilla, 'r') => Some('ŗ'),
            (Self::Cedilla, 'R') => Some('Ŗ'),

            // Double acute
            (Self::DoubleAcute, 'o') => Some('ő'),
            (Self::DoubleAcute, 'O') => Some('Ő'),
            (Self::DoubleAcute, 'u') => Some('ű'),
            (Self::DoubleAcute, 'U') => Some('Ű'),

            _ => None,
        }
    }
}

// ============================================================================
// Multi-Layout HKL Tables (10 Authentic Win32 Keyboard Layouts)
// ============================================================================

/// Result of looking up a single virtual key + modifier layer in a keyboard layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOutput {
    /// Emits a regular Unicode character.
    Char(char),
    /// Enters a dead-key state with the specified accent.
    Dead(DeadKeyAccent),
}

/// Active modifier state extracted from a 256-byte Win32 `lpKeyState` array.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ModifierState {
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub right_alt: bool,
    pub caps_lock: bool,
    pub num_lock: bool,
}

impl ModifierState {
    /// Extracts modifier flags from a 256-byte Win32 key state array.
    pub fn from_key_state(key_state: &[u8; 256]) -> Self {
        let shift = (key_state[VK_SHIFT as usize] & 0x80) != 0
            || (key_state[VK_LSHIFT as usize] & 0x80) != 0
            || (key_state[VK_RSHIFT as usize] & 0x80) != 0;
        let ctrl = (key_state[VK_CONTROL as usize] & 0x80) != 0
            || (key_state[VK_LCONTROL as usize] & 0x80) != 0
            || (key_state[VK_RCONTROL as usize] & 0x80) != 0;
        let left_alt = (key_state[VK_LMENU as usize] & 0x80) != 0;
        let right_alt = (key_state[VK_RMENU as usize] & 0x80) != 0;
        let alt = (key_state[VK_MENU as usize] & 0x80) != 0 || left_alt || right_alt;
        let caps_lock = (key_state[VK_CAPITAL as usize] & 0x01) != 0;
        let num_lock = (key_state[VK_NUMLOCK as usize] & 0x01) != 0;
        Self {
            shift,
            ctrl,
            alt,
            right_alt,
            caps_lock,
            num_lock,
        }
    }

    /// True when AltGr is active (`VK_RMENU` or `Ctrl + Alt`).
    pub const fn is_altgr(self) -> bool {
        self.right_alt || (self.ctrl && self.alt)
    }
}

/// Hardware/Win32 keyboard LED indicator state (`KEYBOARD_INDICATOR_PARAMETERS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyboardLedState {
    pub caps_lock: bool,
    pub num_lock: bool,
    pub scroll_lock: bool,
    pub kana_lock: bool,
}

impl KeyboardLedState {
    /// Reads LED indicator state from the toggle bits (`0x01`) of a Win32 `lpKeyState` array.
    pub fn from_key_state(key_state: &[u8; 256]) -> Self {
        Self {
            caps_lock: (key_state[VK_CAPITAL as usize] & 0x01) != 0,
            num_lock: (key_state[VK_NUMLOCK as usize] & 0x01) != 0,
            scroll_lock: (key_state[VK_SCROLL as usize] & 0x01) != 0,
            kana_lock: (key_state[VK_KANA as usize] & 0x01) != 0,
        }
    }

    /// Writes the toggle bits (`0x01`) for CapsLock, NumLock, ScrollLock, and KanaLock
    /// into a Win32 `lpKeyState` array while preserving key-down bits (`0x80`).
    pub fn apply_to_key_state(&self, key_state: &mut [u8; 256]) {
        let set_toggle = |slot: &mut u8, on: bool| {
            if on {
                *slot |= 0x01;
            } else {
                *slot &= !0x01;
            }
        };
        set_toggle(&mut key_state[VK_CAPITAL as usize], self.caps_lock);
        set_toggle(&mut key_state[VK_NUMLOCK as usize], self.num_lock);
        set_toggle(&mut key_state[VK_SCROLL as usize], self.scroll_lock);
        set_toggle(&mut key_state[VK_KANA as usize], self.kana_lock);
    }

    /// Returns the Win32 `KEYBOARD_INDICATOR_PARAMETERS.LedFlags` bitmask.
    pub const fn indicator_flags(self) -> u16 {
        let mut flags = 0u16;
        if self.scroll_lock {
            flags |= KEYBOARD_SCROLL_LOCK_ON;
        }
        if self.num_lock {
            flags |= KEYBOARD_NUM_LOCK_ON;
        }
        if self.caps_lock {
            flags |= KEYBOARD_CAPS_LOCK_ON;
        }
        if self.kana_lock {
            flags |= KEYBOARD_KANA_LOCK_ON;
        }
        flags
    }

    /// Returns the PS/2 Set LEDs (`0xED`) command byte:
    /// bit 0 = ScrollLock, bit 1 = NumLock, bit 2 = CapsLock.
    pub const fn ps2_led_byte(self) -> u8 {
        (self.indicator_flags() & 0x07) as u8
    }

    /// Processes a physical key-down / key-up event for lock keys and optional
    /// Shift-cancels-CapsLock (`KLF_SHIFTLOCK`), updating `key_state` and returning
    /// `true` if any LED indicator changed state.
    pub fn toggle_key_event(
        &mut self,
        vk: u8,
        key_down: bool,
        is_repeat: bool,
        key_state: &mut [u8; 256],
        shift_cancels_caps: bool,
    ) -> bool {
        let prev = *self;

        // Update the high bit (key-down state) for the virtual key.
        if key_down {
            key_state[vk as usize] |= 0x80;
        } else {
            key_state[vk as usize] &= !0x80;
        }

        // Toggle lock LEDs only on initial key-down (never on auto-repeat or key-up).
        if key_down && !is_repeat {
            match vk {
                VK_CAPITAL => {
                    self.caps_lock = !self.caps_lock;
                }
                VK_NUMLOCK => {
                    self.num_lock = !self.num_lock;
                }
                VK_SCROLL => {
                    self.scroll_lock = !self.scroll_lock;
                }
                VK_KANA => {
                    self.kana_lock = !self.kana_lock;
                }
                VK_SHIFT | VK_LSHIFT | VK_RSHIFT if shift_cancels_caps && self.caps_lock => {
                    self.caps_lock = false;
                }
                _ => {}
            }
        }

        self.apply_to_key_state(key_state);
        *self != prev
    }
}

/// Tracks Win32 `KLLF_ALTGR` physical vs synthetic `VK_LCONTROL` modifier state.
///
/// On Windows, pressing `VK_RMENU` (AltGr) on a layout with `has_altgr == true`
/// injects a synthetic `VK_LCONTROL` down into the thread key-state array and
/// clears it on `VK_RMENU` release (unless Left Ctrl is physically held).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AltGrState {
    pub left_ctrl_down: bool,
    pub right_ctrl_down: bool,
    pub left_alt_down: bool,
    pub right_alt_down: bool,
    pub synthetic_lctrl_active: bool,
}

impl AltGrState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Updates modifier slots in `key_state` for a physical key event, synthesizing
    /// `VK_LCONTROL` + `VK_CONTROL` when `VK_RMENU` is pressed on an AltGr layout.
    pub fn process_key_event(
        &mut self,
        vk: u8,
        key_down: bool,
        has_altgr: bool,
        key_state: &mut [u8; 256],
    ) {
        match vk {
            VK_LCONTROL => {
                self.left_ctrl_down = key_down;
                if key_down {
                    self.synthetic_lctrl_active = false;
                }
            }
            VK_RCONTROL => {
                self.right_ctrl_down = key_down;
            }
            VK_CONTROL => {
                self.left_ctrl_down = key_down;
                if !key_down {
                    self.right_ctrl_down = false;
                    self.synthetic_lctrl_active = false;
                }
            }
            VK_LMENU => {
                self.left_alt_down = key_down;
            }
            VK_RMENU => {
                self.right_alt_down = key_down;
                if has_altgr {
                    if key_down {
                        if !self.left_ctrl_down {
                            self.synthetic_lctrl_active = true;
                        }
                    } else {
                        self.synthetic_lctrl_active = false;
                    }
                } else if !key_down {
                    self.synthetic_lctrl_active = false;
                }
            }
            VK_MENU => {
                self.left_alt_down = key_down;
                if !key_down {
                    self.right_alt_down = false;
                    self.synthetic_lctrl_active = false;
                }
            }
            _ => return,
        }

        self.sync_key_state(key_state);
    }

    /// Releases synthetic `VK_LCONTROL` if the active layout switches to one without AltGr.
    pub fn on_layout_change(&mut self, has_altgr: bool, key_state: &mut [u8; 256]) {
        if !has_altgr && self.synthetic_lctrl_active {
            self.synthetic_lctrl_active = false;
            self.sync_key_state(key_state);
        }
    }

    /// True when AltGr is active via physical Right Alt or physical Ctrl+Alt.
    pub const fn is_active(&self, has_altgr: bool) -> bool {
        has_altgr
            && (self.right_alt_down
                || ((self.left_ctrl_down || self.right_ctrl_down)
                    && (self.left_alt_down || self.right_alt_down)))
    }

    fn sync_key_state(&self, key_state: &mut [u8; 256]) {
        let set_down = |slot: &mut u8, down: bool| {
            if down {
                *slot |= 0x80;
            } else {
                *slot &= !0x80;
            }
        };
        let lctrl_effective = self.left_ctrl_down || self.synthetic_lctrl_active;
        let any_ctrl = lctrl_effective || self.right_ctrl_down;
        let any_alt = self.left_alt_down || self.right_alt_down;

        set_down(&mut key_state[VK_LCONTROL as usize], lctrl_effective);
        set_down(&mut key_state[VK_RCONTROL as usize], self.right_ctrl_down);
        set_down(&mut key_state[VK_CONTROL as usize], any_ctrl);
        set_down(&mut key_state[VK_LMENU as usize], self.left_alt_down);
        set_down(&mut key_state[VK_RMENU as usize], self.right_alt_down);
        set_down(&mut key_state[VK_MENU as usize], any_alt);
    }
}

/// Supported Win32 keyboard layout identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LayoutKind {
    Us,
    UsInternational,
    Uk,
    German,
    French,
    Spanish,
    Japanese,
    Korean,
    ChineseSimplified,
    Russian,
}

/// Static metadata for a Win32 keyboard layout (`KBDTABLES` descriptor).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardLayoutInfo {
    pub kind: LayoutKind,
    pub hkl: u32,
    pub klid: &'static str,
    pub display_name: &'static str,
    pub language_name: &'static str,
    pub charset: usize,
    pub has_altgr: bool,
    pub is_ime: bool,
}

/// All 10 built-in Win32 keyboard layouts.
pub const BUILTIN_LAYOUTS: &[KeyboardLayoutInfo] = &[
    KeyboardLayoutInfo {
        kind: LayoutKind::Us,
        hkl: HKL_US,
        klid: "00000409",
        display_name: "US",
        language_name: "English (United States)",
        charset: ANSI_CHARSET,
        has_altgr: false,
        is_ime: false,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::UsInternational,
        hkl: HKL_US_INTERNATIONAL,
        klid: "00020409",
        display_name: "United States-International",
        language_name: "English (United States)",
        charset: ANSI_CHARSET,
        has_altgr: true,
        is_ime: false,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::Uk,
        hkl: HKL_UK,
        klid: "00000809",
        display_name: "United Kingdom",
        language_name: "English (United Kingdom)",
        charset: ANSI_CHARSET,
        has_altgr: true,
        is_ime: false,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::German,
        hkl: HKL_GERMAN,
        klid: "00000407",
        display_name: "German",
        language_name: "German (Germany)",
        charset: ANSI_CHARSET,
        has_altgr: true,
        is_ime: false,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::French,
        hkl: HKL_FRENCH,
        klid: "0000040C",
        display_name: "French",
        language_name: "French (France)",
        charset: ANSI_CHARSET,
        has_altgr: true,
        is_ime: false,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::Spanish,
        hkl: HKL_SPANISH,
        klid: "00000C0A",
        display_name: "Spanish",
        language_name: "Spanish (Spain)",
        charset: ANSI_CHARSET,
        has_altgr: true,
        is_ime: false,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::Japanese,
        hkl: HKL_JAPANESE,
        klid: "00000411",
        display_name: "Japanese (Microsoft IME)",
        language_name: "Japanese (Japan)",
        charset: SHIFTJIS_CHARSET,
        has_altgr: false,
        is_ime: true,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::Korean,
        hkl: HKL_KOREAN,
        klid: "00000412",
        display_name: "Korean (Microsoft IME)",
        language_name: "Korean (Korea)",
        charset: HANGUL_CHARSET,
        has_altgr: false,
        is_ime: true,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::ChineseSimplified,
        hkl: HKL_CHINESE_SIMPLIFIED,
        klid: "00000804",
        display_name: "Chinese (Simplified) - Microsoft Pinyin",
        language_name: "Chinese (Simplified, PRC)",
        charset: GB2312_CHARSET,
        has_altgr: false,
        is_ime: true,
    },
    KeyboardLayoutInfo {
        kind: LayoutKind::Russian,
        hkl: HKL_RUSSIAN,
        klid: "00000419",
        display_name: "Russian",
        language_name: "Russian (Russia)",
        charset: RUSSIAN_CHARSET,
        has_altgr: false,
        is_ime: false,
    },
];

/// Resolves a full 32-bit HKL or 16-bit LANGID to a canonical `KeyboardLayoutInfo`.
pub fn layout_info_from_hkl(hkl: u32) -> &'static KeyboardLayoutInfo {
    if let Some(exact) = BUILTIN_LAYOUTS.iter().find(|l| l.hkl == hkl) {
        return exact;
    }
    // Check US-International device ID variants (0x00020409, 0xF0010409).
    if (hkl & 0xFFFF) == LANGID_US as u32 && ((hkl >> 16) == 0x0002 || (hkl >> 16) == 0xF001) {
        return &BUILTIN_LAYOUTS[1];
    }
    let lang = (hkl & 0xFFFF) as u16;
    match lang {
        LANGID_US => &BUILTIN_LAYOUTS[0],
        LANGID_UK => &BUILTIN_LAYOUTS[2],
        LANGID_GERMAN => &BUILTIN_LAYOUTS[3],
        LANGID_FRENCH => &BUILTIN_LAYOUTS[4],
        LANGID_SPANISH => &BUILTIN_LAYOUTS[5],
        LANGID_JAPANESE => &BUILTIN_LAYOUTS[6],
        LANGID_KOREAN => &BUILTIN_LAYOUTS[7],
        LANGID_CHINESE_SIMPLIFIED => &BUILTIN_LAYOUTS[8],
        LANGID_RUSSIAN => &BUILTIN_LAYOUTS[9],
        _ => &BUILTIN_LAYOUTS[0],
    }
}

/// Resolves an 8-hex-digit KLID string (case-insensitive) to a `KeyboardLayoutInfo`.
pub fn layout_info_from_klid(klid: &str) -> Option<&'static KeyboardLayoutInfo> {
    let trimmed = klid.trim();
    if let Some(exact) = BUILTIN_LAYOUTS
        .iter()
        .find(|l| l.klid.eq_ignore_ascii_case(trimmed))
    {
        return Some(exact);
    }
    if let Ok(parsed) = u32::from_str_radix(trimmed.trim_start_matches("0x"), 16) {
        if let Some(by_hkl) = BUILTIN_LAYOUTS.iter().find(|l| l.hkl == parsed) {
            return Some(by_hkl);
        }
        let lang = (parsed & 0xFFFF) as u16;
        if lang == LANGID_US && (parsed >> 16) == 0x0002 {
            return Some(&BUILTIN_LAYOUTS[1]);
        }
        return BUILTIN_LAYOUTS
            .iter()
            .find(|l| (l.hkl & 0xFFFF) as u16 == lang);
    }
    None
}

// --- Per-layout VK lookup tables ---

fn us_base_char(vk: u8, shifted: bool) -> Option<char> {
    if (VK_A..=VK_Z).contains(&vk) {
        let ch = if shifted { vk } else { vk + 32 };
        return Some(ch as char);
    }
    let ch = if !shifted {
        match vk {
            VK_0 => '0',
            VK_1 => '1',
            VK_2 => '2',
            VK_3 => '3',
            VK_4 => '4',
            VK_5 => '5',
            VK_6 => '6',
            VK_7 => '7',
            VK_8 => '8',
            VK_9 => '9',
            VK_SPACE => ' ',
            VK_RETURN => '\r',
            VK_TAB => '\t',
            VK_BACK => '\x08',
            VK_ESCAPE => '\x1B',
            VK_OEM_1 => ';',
            VK_OEM_PLUS => '=',
            VK_OEM_COMMA => ',',
            VK_OEM_MINUS => '-',
            VK_OEM_PERIOD => '.',
            VK_OEM_2 => '/',
            VK_OEM_3 => '`',
            VK_OEM_4 => '[',
            VK_OEM_5 => '\\',
            VK_OEM_6 => ']',
            VK_OEM_7 => '\'',
            VK_OEM_102 => '\\',
            _ => return None,
        }
    } else {
        match vk {
            VK_0 => ')',
            VK_1 => '!',
            VK_2 => '@',
            VK_3 => '#',
            VK_4 => '$',
            VK_5 => '%',
            VK_6 => '^',
            VK_7 => '&',
            VK_8 => '*',
            VK_9 => '(',
            VK_SPACE => ' ',
            VK_RETURN => '\r',
            VK_TAB => '\t',
            VK_BACK => '\x08',
            VK_ESCAPE => '\x1B',
            VK_OEM_1 => ':',
            VK_OEM_PLUS => '+',
            VK_OEM_COMMA => '<',
            VK_OEM_MINUS => '_',
            VK_OEM_PERIOD => '>',
            VK_OEM_2 => '?',
            VK_OEM_3 => '~',
            VK_OEM_4 => '{',
            VK_OEM_5 => '|',
            VK_OEM_6 => '}',
            VK_OEM_7 => '"',
            VK_OEM_102 => '|',
            _ => return None,
        }
    };
    Some(ch)
}

fn lookup_us_intl(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let altgr = mods.is_altgr();
    let letter_shift = mods.shift ^ mods.caps_lock;
    if altgr {
        let ch = match (vk, letter_shift, mods.shift) {
            (VK_1, _, false) => '¡',
            (VK_1, _, true) => '¹',
            (VK_2, _, false) => '²',
            (VK_3, _, false) => '³',
            (VK_4, _, false) => '¤',
            (VK_4, _, true) => '£',
            (VK_5, _, false) => '€',
            (VK_6, _, false) => '¼',
            (VK_7, _, false) => '½',
            (VK_8, _, false) => '¾',
            (VK_9, _, false) => '\u{2018}',
            (VK_0, _, false) => '\u{2019}',
            (VK_OEM_MINUS, _, false) => '¥',
            (VK_OEM_PLUS, _, false) => '×',
            (VK_OEM_PLUS, _, true) => '÷',
            (VK_Q, false, _) => 'ä',
            (VK_Q, true, _) => 'Ä',
            (VK_W, false, _) => 'å',
            (VK_W, true, _) => 'Å',
            (VK_E, false, _) => 'é',
            (VK_E, true, _) => 'É',
            (VK_R, _, false) => '®',
            (VK_T, false, _) => 'þ',
            (VK_T, true, _) => 'Þ',
            (VK_Y, false, _) => 'ü',
            (VK_Y, true, _) => 'Ü',
            (VK_U, false, _) => 'ú',
            (VK_U, true, _) => 'Ú',
            (VK_I, false, _) => 'í',
            (VK_I, true, _) => 'Í',
            (VK_O, false, _) => 'ó',
            (VK_O, true, _) => 'Ó',
            (VK_P, false, _) => 'ö',
            (VK_P, true, _) => 'Ö',
            (VK_OEM_4, _, false) => '«',
            (VK_OEM_6, _, false) => '»',
            (VK_A, false, _) => 'á',
            (VK_A, true, _) => 'Á',
            (VK_S, false, _) => 'ß',
            (VK_S, true, _) => '§',
            (VK_D, false, _) => 'ð',
            (VK_D, true, _) => 'Ð',
            (VK_L, false, _) => 'ø',
            (VK_L, true, _) => 'Ø',
            (VK_OEM_1, _, false) => '¶',
            (VK_OEM_1, _, true) => '°',
            (VK_OEM_7, _, false) => '´',
            (VK_OEM_7, _, true) => '¨',
            (VK_Z, false, _) => 'æ',
            (VK_Z, true, _) => 'Æ',
            (VK_C, false, _) => '©',
            (VK_C, true, _) => '¢',
            (VK_N, false, _) => 'ñ',
            (VK_N, true, _) => 'Ñ',
            (VK_M, _, false) => 'µ',
            (VK_OEM_COMMA, false, _) => 'ç',
            (VK_OEM_COMMA, true, _) => 'Ç',
            (VK_OEM_2, _, false) => '¿',
            // Additional dead keys reachable via AltGr+Shift on US-Intl extensions
            (VK_OEM_3, _, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Caron)),
            (VK_OEM_3, _, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Ring)),
            (VK_OEM_5, _, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Cedilla)),
            (VK_OEM_5, _, true) => return Some(KeyOutput::Dead(DeadKeyAccent::DoubleAcute)),
            _ => return None,
        };
        return Some(KeyOutput::Char(ch));
    }

    // Dead keys on US-International
    match (vk, mods.shift) {
        (VK_OEM_7, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Acute)),
        (VK_OEM_7, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Diaeresis)),
        (VK_OEM_3, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Grave)),
        (VK_OEM_3, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Tilde)),
        (VK_6, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Circumflex)),
        _ => {}
    }

    let shifted = if (VK_A..=VK_Z).contains(&vk) {
        letter_shift
    } else {
        mods.shift
    };
    us_base_char(vk, shifted).map(KeyOutput::Char)
}

fn lookup_uk(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let altgr = mods.is_altgr();
    let letter_shift = mods.shift ^ mods.caps_lock;
    if altgr {
        let ch = match (vk, letter_shift) {
            (VK_4, _) => '€',
            (VK_OEM_3, _) => '¦',
            (VK_A, false) => 'á',
            (VK_A, true) => 'Á',
            (VK_E, false) => 'é',
            (VK_E, true) => 'É',
            (VK_I, false) => 'í',
            (VK_I, true) => 'Í',
            (VK_O, false) => 'ó',
            (VK_O, true) => 'Ó',
            (VK_U, false) => 'ú',
            (VK_U, true) => 'Ú',
            (VK_OEM_4, _) => return Some(KeyOutput::Dead(DeadKeyAccent::Acute)),
            (VK_OEM_6, _) => return Some(KeyOutput::Dead(DeadKeyAccent::Grave)),
            _ => return None,
        };
        return Some(KeyOutput::Char(ch));
    }

    match (vk, mods.shift) {
        (VK_2, true) => return Some(KeyOutput::Char('"')),
        (VK_3, true) => return Some(KeyOutput::Char('£')),
        (VK_OEM_8, false) => return Some(KeyOutput::Char('`')),
        (VK_OEM_8, true) => return Some(KeyOutput::Char('¬')),
        (VK_OEM_3, false) => return Some(KeyOutput::Char('\'')),
        (VK_OEM_3, true) => return Some(KeyOutput::Char('@')),
        (VK_OEM_7, false) => return Some(KeyOutput::Char('#')),
        (VK_OEM_7, true) => return Some(KeyOutput::Char('~')),
        (VK_OEM_5, false) => return Some(KeyOutput::Char('\\')),
        (VK_OEM_5, true) => return Some(KeyOutput::Char('|')),
        (VK_OEM_102, false) => return Some(KeyOutput::Char('\\')),
        (VK_OEM_102, true) => return Some(KeyOutput::Char('|')),
        _ => {}
    }

    let shifted = if (VK_A..=VK_Z).contains(&vk) {
        letter_shift
    } else {
        mods.shift
    };
    us_base_char(vk, shifted).map(KeyOutput::Char)
}

fn lookup_german(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let altgr = mods.is_altgr();
    let letter_shift = mods.shift ^ mods.caps_lock;
    if altgr {
        let ch = match (vk, mods.shift) {
            (VK_2, false) => '²',
            (VK_3, false) => '³',
            (VK_7, false) => '{',
            (VK_8, false) => '[',
            (VK_9, false) => ']',
            (VK_0, false) => '}',
            (VK_OEM_4, false) => '\\',
            (VK_Q, false) => '@',
            (VK_E, false) => '€',
            (VK_OEM_PLUS, false) => '~',
            (VK_M, false) => 'µ',
            (VK_OEM_102, false) => '|',
            (VK_OEM_6, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Caron)),
            (VK_OEM_6, true) => return Some(KeyOutput::Dead(DeadKeyAccent::DoubleAcute)),
            (VK_OEM_5, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Ring)),
            _ => return None,
        };
        return Some(KeyOutput::Char(ch));
    }

    // QWERTZ swap: Y <-> Z
    match vk {
        VK_Y => return Some(KeyOutput::Char(if letter_shift { 'Z' } else { 'z' })),
        VK_Z => return Some(KeyOutput::Char(if letter_shift { 'Y' } else { 'y' })),
        // German umlauts obey CapsLock + Shift
        VK_OEM_1 => return Some(KeyOutput::Char(if letter_shift { 'Ü' } else { 'ü' })),
        VK_OEM_3 => return Some(KeyOutput::Char(if letter_shift { 'Ö' } else { 'ö' })),
        VK_OEM_7 => return Some(KeyOutput::Char(if letter_shift { 'Ä' } else { 'ä' })),
        _ => {}
    }

    // German dead keys and punctuation
    match (vk, mods.shift) {
        (VK_OEM_5, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Circumflex)),
        (VK_OEM_5, true) => return Some(KeyOutput::Char('°')),
        (VK_OEM_6, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Acute)),
        (VK_OEM_6, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Grave)),
        (VK_2, true) => return Some(KeyOutput::Char('"')),
        (VK_3, true) => return Some(KeyOutput::Char('§')),
        (VK_6, true) => return Some(KeyOutput::Char('&')),
        (VK_7, true) => return Some(KeyOutput::Char('/')),
        (VK_8, true) => return Some(KeyOutput::Char('(')),
        (VK_9, true) => return Some(KeyOutput::Char(')')),
        (VK_0, true) => return Some(KeyOutput::Char('=')),
        (VK_OEM_4, false) => return Some(KeyOutput::Char('ß')),
        (VK_OEM_4, true) => return Some(KeyOutput::Char('?')),
        (VK_OEM_PLUS, false) => return Some(KeyOutput::Char('+')),
        (VK_OEM_PLUS, true) => return Some(KeyOutput::Char('*')),
        (VK_OEM_2, false) => return Some(KeyOutput::Char('#')),
        (VK_OEM_2, true) => return Some(KeyOutput::Char('\'')),
        (VK_OEM_COMMA, false) => return Some(KeyOutput::Char(',')),
        (VK_OEM_COMMA, true) => return Some(KeyOutput::Char(';')),
        (VK_OEM_PERIOD, false) => return Some(KeyOutput::Char('.')),
        (VK_OEM_PERIOD, true) => return Some(KeyOutput::Char(':')),
        (VK_OEM_MINUS, false) => return Some(KeyOutput::Char('-')),
        (VK_OEM_MINUS, true) => return Some(KeyOutput::Char('_')),
        (VK_OEM_102, false) => return Some(KeyOutput::Char('<')),
        (VK_OEM_102, true) => return Some(KeyOutput::Char('>')),
        _ => {}
    }

    let shifted = if (VK_A..=VK_Z).contains(&vk) {
        letter_shift
    } else {
        mods.shift
    };
    us_base_char(vk, shifted).map(KeyOutput::Char)
}

fn lookup_french(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let altgr = mods.is_altgr();
    let letter_shift = mods.shift ^ mods.caps_lock;
    if altgr {
        let ch = match (vk, mods.shift) {
            (VK_2, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Tilde)),
            (VK_3, false) => '#',
            (VK_4, false) => '{',
            (VK_5, false) => '[',
            (VK_6, false) => '|',
            (VK_7, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Grave)),
            (VK_8, false) => '\\',
            (VK_9, false) => '^',
            (VK_0, false) => '@',
            (VK_OEM_4, false) => ']',
            (VK_OEM_PLUS, false) => '}',
            (VK_E, false) => '€',
            (VK_OEM_1, false) => '¤',
            (VK_C, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Cedilla)),
            _ => return None,
        };
        return Some(KeyOutput::Char(ch));
    }

    // AZERTY letter swaps relative to QWERTY VK positions
    match vk {
        VK_Q => return Some(KeyOutput::Char(if letter_shift { 'A' } else { 'a' })),
        VK_A => return Some(KeyOutput::Char(if letter_shift { 'Q' } else { 'q' })),
        VK_W => return Some(KeyOutput::Char(if letter_shift { 'Z' } else { 'z' })),
        VK_Z => return Some(KeyOutput::Char(if letter_shift { 'W' } else { 'w' })),
        VK_OEM_1 => {
            // Position of ';' on US -> 'm'/'M' on French AZERTY
            return Some(KeyOutput::Char(if letter_shift { 'M' } else { 'm' }));
        }
        VK_M => {
            // Position of 'M' on US -> ','/'?' on French AZERTY
            return Some(KeyOutput::Char(if mods.shift { '?' } else { ',' }));
        }
        _ => {}
    }

    // French AZERTY top number row: CapsLock acts like Shift (CAPLOK) on Win32 kbdfra.dll
    let num_shifted = mods.shift ^ mods.caps_lock;
    match (vk, num_shifted) {
        (VK_1, false) => return Some(KeyOutput::Char('&')),
        (VK_1, true) => return Some(KeyOutput::Char('1')),
        (VK_2, false) => return Some(KeyOutput::Char('é')),
        (VK_2, true) => return Some(KeyOutput::Char('2')),
        (VK_3, false) => return Some(KeyOutput::Char('"')),
        (VK_3, true) => return Some(KeyOutput::Char('3')),
        (VK_4, false) => return Some(KeyOutput::Char('\'')),
        (VK_4, true) => return Some(KeyOutput::Char('4')),
        (VK_5, false) => return Some(KeyOutput::Char('(')),
        (VK_5, true) => return Some(KeyOutput::Char('5')),
        (VK_6, false) => return Some(KeyOutput::Char('-')),
        (VK_6, true) => return Some(KeyOutput::Char('6')),
        (VK_7, false) => return Some(KeyOutput::Char('è')),
        (VK_7, true) => return Some(KeyOutput::Char('7')),
        (VK_8, false) => return Some(KeyOutput::Char('_')),
        (VK_8, true) => return Some(KeyOutput::Char('8')),
        (VK_9, false) => return Some(KeyOutput::Char('ç')),
        (VK_9, true) => return Some(KeyOutput::Char('9')),
        (VK_0, false) => return Some(KeyOutput::Char('à')),
        (VK_0, true) => return Some(KeyOutput::Char('0')),
        _ => {}
    }

    // French dead keys and OEM keys
    match (vk, mods.shift) {
        (VK_OEM_6, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Circumflex)),
        (VK_OEM_6, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Diaeresis)),
        (VK_OEM_4, false) => return Some(KeyOutput::Char(')')),
        (VK_OEM_4, true) => return Some(KeyOutput::Char('°')),
        (VK_OEM_PLUS, false) => return Some(KeyOutput::Char('=')),
        (VK_OEM_PLUS, true) => return Some(KeyOutput::Char('+')),
        (VK_OEM_7, false) => return Some(KeyOutput::Char('²')),
        (VK_OEM_7, true) => return Some(KeyOutput::Char('²')),
        (VK_OEM_3, false) => return Some(KeyOutput::Char('ù')),
        (VK_OEM_3, true) => return Some(KeyOutput::Char('%')),
        (VK_OEM_5, false) => return Some(KeyOutput::Char('*')),
        (VK_OEM_5, true) => return Some(KeyOutput::Char('µ')),
        (VK_OEM_COMMA, false) => return Some(KeyOutput::Char(';')),
        (VK_OEM_COMMA, true) => return Some(KeyOutput::Char('.')),
        (VK_OEM_PERIOD, false) => return Some(KeyOutput::Char(':')),
        (VK_OEM_PERIOD, true) => return Some(KeyOutput::Char('/')),
        (VK_OEM_2, false) => return Some(KeyOutput::Char('!')),
        (VK_OEM_2, true) => return Some(KeyOutput::Char('§')),
        (VK_OEM_8, false) => return Some(KeyOutput::Char('$')),
        (VK_OEM_8, true) => return Some(KeyOutput::Char('£')),
        (VK_OEM_102, false) => return Some(KeyOutput::Char('<')),
        (VK_OEM_102, true) => return Some(KeyOutput::Char('>')),
        _ => {}
    }

    let shifted = if (VK_A..=VK_Z).contains(&vk) {
        letter_shift
    } else {
        mods.shift
    };
    us_base_char(vk, shifted).map(KeyOutput::Char)
}

fn lookup_spanish(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let altgr = mods.is_altgr();
    let letter_shift = mods.shift ^ mods.caps_lock;
    if altgr {
        let ch = match (vk, mods.shift) {
            (VK_OEM_5, false) => '\\',
            (VK_1, false) => '|',
            (VK_2, false) => '@',
            (VK_3, false) => '#',
            (VK_4, false) => '~',
            (VK_5, false) => '€',
            (VK_6, false) => '¬',
            (VK_E, false) => '€',
            (VK_OEM_1, false) => '[',
            (VK_OEM_PLUS, false) => ']',
            (VK_OEM_7, false) => '{',
            (VK_OEM_2, false) => '}',
            _ => return None,
        };
        return Some(KeyOutput::Char(ch));
    }

    // Spanish Ñ and Ç obey CapsLock + Shift
    match vk {
        VK_OEM_3 => return Some(KeyOutput::Char(if letter_shift { 'Ñ' } else { 'ñ' })),
        VK_OEM_2 => return Some(KeyOutput::Char(if letter_shift { 'Ç' } else { 'ç' })),
        _ => {}
    }

    match (vk, mods.shift) {
        (VK_OEM_1, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Grave)),
        (VK_OEM_1, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Circumflex)),
        (VK_OEM_7, false) => return Some(KeyOutput::Dead(DeadKeyAccent::Acute)),
        (VK_OEM_7, true) => return Some(KeyOutput::Dead(DeadKeyAccent::Diaeresis)),
        (VK_OEM_5, false) => return Some(KeyOutput::Char('º')),
        (VK_OEM_5, true) => return Some(KeyOutput::Char('ª')),
        (VK_2, true) => return Some(KeyOutput::Char('"')),
        (VK_3, true) => return Some(KeyOutput::Char('·')),
        (VK_6, true) => return Some(KeyOutput::Char('&')),
        (VK_7, true) => return Some(KeyOutput::Char('/')),
        (VK_8, true) => return Some(KeyOutput::Char('(')),
        (VK_9, true) => return Some(KeyOutput::Char(')')),
        (VK_0, true) => return Some(KeyOutput::Char('=')),
        (VK_OEM_4, false) => return Some(KeyOutput::Char('\'')),
        (VK_OEM_4, true) => return Some(KeyOutput::Char('?')),
        (VK_OEM_6, false) => return Some(KeyOutput::Char('¡')),
        (VK_OEM_6, true) => return Some(KeyOutput::Char('¿')),
        (VK_OEM_PLUS, false) => return Some(KeyOutput::Char('+')),
        (VK_OEM_PLUS, true) => return Some(KeyOutput::Char('*')),
        (VK_OEM_COMMA, false) => return Some(KeyOutput::Char(',')),
        (VK_OEM_COMMA, true) => return Some(KeyOutput::Char(';')),
        (VK_OEM_PERIOD, false) => return Some(KeyOutput::Char('.')),
        (VK_OEM_PERIOD, true) => return Some(KeyOutput::Char(':')),
        (VK_OEM_MINUS, false) => return Some(KeyOutput::Char('-')),
        (VK_OEM_MINUS, true) => return Some(KeyOutput::Char('_')),
        (VK_OEM_102, false) => return Some(KeyOutput::Char('<')),
        (VK_OEM_102, true) => return Some(KeyOutput::Char('>')),
        _ => {}
    }

    let shifted = if (VK_A..=VK_Z).contains(&vk) {
        letter_shift
    } else {
        mods.shift
    };
    us_base_char(vk, shifted).map(KeyOutput::Char)
}

fn lookup_japanese(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let letter_shift = mods.shift ^ mods.caps_lock;
    match (vk, mods.shift) {
        (VK_2, true) => return Some(KeyOutput::Char('"')),
        (VK_6, true) => return Some(KeyOutput::Char('&')),
        (VK_7, true) => return Some(KeyOutput::Char('\'')),
        (VK_8, true) => return Some(KeyOutput::Char('(')),
        (VK_9, true) => return Some(KeyOutput::Char(')')),
        (VK_0, true) => return Some(KeyOutput::Char('0')),
        (VK_OEM_MINUS, false) => return Some(KeyOutput::Char('-')),
        (VK_OEM_MINUS, true) => return Some(KeyOutput::Char('=')),
        (VK_OEM_7, false) => return Some(KeyOutput::Char('^')),
        (VK_OEM_7, true) => return Some(KeyOutput::Char('~')),
        (VK_OEM_5, false) => return Some(KeyOutput::Char('¥')),
        (VK_OEM_5, true) => return Some(KeyOutput::Char('|')),
        (VK_OEM_3, false) => return Some(KeyOutput::Char('@')),
        (VK_OEM_3, true) => return Some(KeyOutput::Char('`')),
        (VK_OEM_4, false) => return Some(KeyOutput::Char('[')),
        (VK_OEM_4, true) => return Some(KeyOutput::Char('{')),
        (VK_OEM_PLUS, false) => return Some(KeyOutput::Char(';')),
        (VK_OEM_PLUS, true) => return Some(KeyOutput::Char('+')),
        (VK_OEM_1, false) => return Some(KeyOutput::Char(':')),
        (VK_OEM_1, true) => return Some(KeyOutput::Char('*')),
        (VK_OEM_6, false) => return Some(KeyOutput::Char(']')),
        (VK_OEM_6, true) => return Some(KeyOutput::Char('}')),
        (VK_OEM_102, false) => return Some(KeyOutput::Char('\\')),
        (VK_OEM_102, true) => return Some(KeyOutput::Char('_')),
        _ => {}
    }
    let shifted = if (VK_A..=VK_Z).contains(&vk) {
        letter_shift
    } else {
        mods.shift
    };
    us_base_char(vk, shifted).map(KeyOutput::Char)
}

fn lookup_russian(vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    let letter_shift = mods.shift ^ mods.caps_lock;
    // Standard Russian JCUKEN (ЙЦУКЕН) mapping
    let cyr = match vk {
        VK_Q => ('й', 'Й'),
        VK_W => ('ц', 'Ц'),
        VK_E => ('у', 'У'),
        VK_R => ('к', 'К'),
        VK_T => ('е', 'Е'),
        VK_Y => ('н', 'Н'),
        VK_U => ('г', 'Г'),
        VK_I => ('ш', 'Ш'),
        VK_O => ('щ', 'Щ'),
        VK_P => ('з', 'З'),
        VK_OEM_4 => ('х', 'Х'),
        VK_OEM_6 => ('ъ', 'Ъ'),
        VK_A => ('ф', 'Ф'),
        VK_S => ('ы', 'Ы'),
        VK_D => ('в', 'В'),
        VK_F => ('а', 'А'),
        VK_G => ('п', 'П'),
        VK_H => ('р', 'Р'),
        VK_J => ('о', 'О'),
        VK_K => ('л', 'Л'),
        VK_L => ('д', 'Д'),
        VK_OEM_1 => ('ж', 'Ж'),
        VK_OEM_7 => ('э', 'Э'),
        VK_Z => ('я', 'Я'),
        VK_X => ('ч', 'Ч'),
        VK_C => ('с', 'С'),
        VK_V => ('м', 'М'),
        VK_B => ('и', 'И'),
        VK_N => ('т', 'Т'),
        VK_M => ('ь', 'Ь'),
        VK_OEM_COMMA => ('б', 'Б'),
        VK_OEM_PERIOD => ('ю', 'Ю'),
        VK_OEM_3 => ('ё', 'Ё'),
        _ => {
            // Non-letter keys on Russian layout
            let ch = match (vk, mods.shift) {
                (VK_2, true) => '"',
                (VK_3, true) => '№',
                (VK_4, true) => ';',
                (VK_5, true) => '%',
                (VK_6, true) => ':',
                (VK_7, true) => '?',
                (VK_OEM_2, false) => '.',
                (VK_OEM_2, true) => ',',
                (VK_OEM_5, false) => '\\',
                (VK_OEM_5, true) => '/',
                _ => return us_base_char(vk, mods.shift).map(KeyOutput::Char),
            };
            return Some(KeyOutput::Char(ch));
        }
    };
    Some(KeyOutput::Char(if letter_shift { cyr.1 } else { cyr.0 }))
}

/// Looks up a virtual key in a specific layout given the modifier state.
pub fn lookup_layout_key(layout: LayoutKind, vk: u8, mods: ModifierState) -> Option<KeyOutput> {
    match layout {
        LayoutKind::Us | LayoutKind::Korean | LayoutKind::ChineseSimplified => {
            let shifted = if (VK_A..=VK_Z).contains(&vk) {
                mods.shift ^ mods.caps_lock
            } else {
                mods.shift
            };
            us_base_char(vk, shifted).map(KeyOutput::Char)
        }
        LayoutKind::UsInternational => lookup_us_intl(vk, mods),
        LayoutKind::Uk => lookup_uk(vk, mods),
        LayoutKind::German => lookup_german(vk, mods),
        LayoutKind::French => lookup_french(vk, mods),
        LayoutKind::Spanish => lookup_spanish(vk, mods),
        LayoutKind::Japanese => lookup_japanese(vk, mods),
        LayoutKind::Russian => lookup_russian(vk, mods),
    }
}

// ============================================================================
// Multi-Layout Dead-Key State Machine + ToUnicodeEx
// ============================================================================

/// Stateful multi-layout `ToUnicodeEx` translator with dead-key support.
#[derive(Debug, Clone, Default)]
pub struct LayoutKeyTranslator {
    pending_dead_key: Option<(DeadKeyAccent, bool)>,
}

impl LayoutKeyTranslator {
    pub fn new() -> Self {
        Self {
            pending_dead_key: None,
        }
    }

    /// Returns the currently pending dead-key accent, if any.
    pub fn pending_dead_key(&self) -> Option<DeadKeyAccent> {
        self.pending_dead_key.map(|(accent, _)| accent)
    }

    /// Clears any pending dead-key state.
    pub fn clear_dead_key(&mut self) {
        self.pending_dead_key = None;
    }

    /// Full Win32 `ToUnicodeEx` supporting all 10 HKLs, Shift, CapsLock, AltGr,
    /// Shift+AltGr, 9 dead-key accents, and flag `0x0004` (`TOUNICODE_PRESERVE_STATE`).
    pub fn to_unicode_ex(
        &mut self,
        vk: u32,
        _scan_code: u32,
        key_state: &[u8; 256],
        flags: u32,
        hkl: u32,
    ) -> ToUnicodeResult {
        if vk > 0xFF {
            return ToUnicodeResult::None;
        }
        let vk = vk as u8;
        let preserve_state = (flags & TOUNICODE_PRESERVE_STATE) != 0;
        let mods = ModifierState::from_key_state(key_state);
        let info = layout_info_from_hkl(hkl);

        // Numpad digits when NumLock is active and no conflicting modifiers.
        if (VK_NUMPAD0..=VK_NUMPAD9).contains(&vk) {
            if mods.num_lock && !mods.shift && !mods.ctrl && !mods.alt {
                let digit = (b'0' + (vk - VK_NUMPAD0)) as char;
                return self.apply_dead_key(digit, preserve_state);
            }
            return ToUnicodeResult::None;
        }

        // Plain Ctrl (not AltGr) produces ASCII control characters.
        if mods.ctrl && !mods.alt && !mods.right_alt {
            let ctrl_ch = match vk {
                VK_A..=VK_Z => Some((vk - VK_A + 1) as char),
                VK_OEM_4 => Some('\x1B'),
                VK_OEM_5 => Some('\x1C'),
                VK_OEM_6 => Some('\x1D'),
                VK_BACK => Some('\x7F'),
                VK_RETURN => Some('\n'),
                _ => None,
            };
            if let Some(c) = ctrl_ch {
                if !preserve_state {
                    self.pending_dead_key = None;
                }
                return ToUnicodeResult::Chars(c.to_string());
            }
            return ToUnicodeResult::None;
        }

        // Left Alt alone (not AltGr) does not emit characters.
        if mods.alt && !mods.is_altgr() {
            return ToUnicodeResult::None;
        }

        // AltGr on layouts that do not define AltGr mappings produces nothing.
        if mods.is_altgr() && !info.has_altgr {
            return ToUnicodeResult::None;
        }

        let Some(output) = lookup_layout_key(info.kind, vk, mods) else {
            return ToUnicodeResult::None;
        };

        let us_intl_mode = info.kind == LayoutKind::UsInternational;

        match output {
            KeyOutput::Dead(accent) => {
                if let Some((prev_accent, prev_us_intl)) = self.pending_dead_key {
                    // Two consecutive dead keys: emit both spacing characters and clear state.
                    if !preserve_state {
                        self.pending_dead_key = None;
                    }
                    let mut out = String::with_capacity(2);
                    out.push(if prev_us_intl {
                        prev_accent.us_intl_spacing_char()
                    } else {
                        prev_accent.spacing_char()
                    });
                    out.push(if us_intl_mode {
                        accent.us_intl_spacing_char()
                    } else {
                        accent.spacing_char()
                    });
                    ToUnicodeResult::Chars(out)
                } else {
                    if !preserve_state {
                        self.pending_dead_key = Some((accent, us_intl_mode));
                    }
                    let dead_ch = if us_intl_mode {
                        accent.us_intl_spacing_char()
                    } else {
                        accent.spacing_char()
                    };
                    ToUnicodeResult::DeadKey(dead_ch)
                }
            }
            KeyOutput::Char(ch) => self.apply_dead_key(ch, preserve_state),
        }
    }

    fn apply_dead_key(&mut self, ch: char, preserve_state: bool) -> ToUnicodeResult {
        if let Some((accent, us_intl_mode)) = self.pending_dead_key {
            if !preserve_state {
                self.pending_dead_key = None;
            }
            if let Some(composed) = accent.compose(ch, us_intl_mode) {
                ToUnicodeResult::Chars(composed.to_string())
            } else {
                let mut s = String::with_capacity(2);
                s.push(if us_intl_mode {
                    accent.us_intl_spacing_char()
                } else {
                    accent.spacing_char()
                });
                s.push(ch);
                ToUnicodeResult::Chars(s)
            }
        } else {
            ToUnicodeResult::Chars(ch.to_string())
        }
    }

    /// Translates a sequence of `(vk, key_state)` presses under `hkl` into the resulting
    /// Unicode string, consuming dead-key compositions along the way.
    pub fn compose_sequence(&mut self, keys: &[(u32, [u8; 256])], hkl: u32) -> String {
        let mut out = String::new();
        for (vk, ks) in keys {
            if let ToUnicodeResult::Chars(s) = self.to_unicode_ex(*vk, 0, ks, 0, hkl) {
                out.push_str(&s);
            }
        }
        out
    }

    /// Layout-aware `MapVirtualKeyExW` supporting all 5 Win32 `MAPVK_*` translation modes:
    /// `VkToVsc`, `VscToVk`, `VkToChar` (sets bit 31 for dead keys), `VscToVkEx`, and `VkToVscEx`.
    pub fn map_virtual_key_ex(&self, code: u32, map_type: MapVkType, hkl: u32) -> u32 {
        let info = layout_info_from_hkl(hkl);
        match map_type {
            MapVkType::VkToChar => {
                if code > 0xFF {
                    return 0;
                }
                let vk = code as u8;
                match lookup_layout_key(info.kind, vk, ModifierState::default()) {
                    Some(KeyOutput::Char(c)) => c.to_uppercase().next().unwrap_or(c) as u32,
                    Some(KeyOutput::Dead(accent)) => {
                        let ch = if info.kind == LayoutKind::UsInternational {
                            accent.us_intl_spacing_char()
                        } else {
                            accent.spacing_char()
                        };
                        0x8000_0000 | (ch as u32)
                    }
                    None => 0,
                }
            }
            MapVkType::VkToVsc => {
                if code > 0xFF {
                    return 0;
                }
                vk_to_vsc_ex(code as u8, info.kind) & 0xFF
            }
            MapVkType::VkToVscEx => {
                if code > 0xFF {
                    return 0;
                }
                vk_to_vsc_ex(code as u8, info.kind)
            }
            MapVkType::VscToVk => vsc_to_vk_ex(code, info.kind, false) as u32,
            MapVkType::VscToVkEx => vsc_to_vk_ex(code, info.kind, true) as u32,
        }
    }
}

/// Maps a Win32 virtual key to its AT Set 1 scan code (with `0xE000` prefix for extended keys),
/// applying layout-specific swaps for German QWERTZ and French AZERTY.
fn vk_to_vsc_ex(vk: u8, layout: LayoutKind) -> u32 {
    let remapped = match layout {
        LayoutKind::German => match vk {
            VK_Y => VK_Z,
            VK_Z => VK_Y,
            other => other,
        },
        LayoutKind::French => match vk {
            VK_Q => VK_A,
            VK_A => VK_Q,
            VK_W => VK_Z,
            VK_Z => VK_W,
            VK_M => VK_OEM_1,
            VK_OEM_1 => VK_M,
            other => other,
        },
        _ => vk,
    };

    match remapped {
        VK_ESCAPE => 0x01,
        VK_1 => 0x02,
        VK_2 => 0x03,
        VK_3 => 0x04,
        VK_4 => 0x05,
        VK_5 => 0x06,
        VK_6 => 0x07,
        VK_7 => 0x08,
        VK_8 => 0x09,
        VK_9 => 0x0A,
        VK_0 => 0x0B,
        VK_OEM_MINUS => 0x0C,
        VK_OEM_PLUS => 0x0D,
        VK_BACK => 0x0E,
        VK_TAB => 0x0F,
        VK_Q => 0x10,
        VK_W => 0x11,
        VK_E => 0x12,
        VK_R => 0x13,
        VK_T => 0x14,
        VK_Y => 0x15,
        VK_U => 0x16,
        VK_I => 0x17,
        VK_O => 0x18,
        VK_P => 0x19,
        VK_OEM_4 => 0x1A,
        VK_OEM_6 => 0x1B,
        VK_RETURN => 0x1C,
        VK_CONTROL | VK_LCONTROL => 0x1D,
        VK_RCONTROL => 0xE01D,
        VK_A => 0x1E,
        VK_S => 0x1F,
        VK_D => 0x20,
        VK_F => 0x21,
        VK_G => 0x22,
        VK_H => 0x23,
        VK_J => 0x24,
        VK_K => 0x25,
        VK_L => 0x26,
        VK_OEM_1 => 0x27,
        VK_OEM_7 => 0x28,
        VK_OEM_3 => 0x29,
        VK_SHIFT | VK_LSHIFT => 0x2A,
        VK_OEM_5 => 0x2B,
        VK_Z => 0x2C,
        VK_X => 0x2D,
        VK_C => 0x2E,
        VK_V => 0x2F,
        VK_B => 0x30,
        VK_N => 0x31,
        VK_M => 0x32,
        VK_OEM_COMMA => 0x33,
        VK_OEM_PERIOD => 0x34,
        VK_OEM_2 => 0x35,
        VK_RSHIFT => 0x36,
        VK_MENU | VK_LMENU => 0x38,
        VK_RMENU => 0xE038,
        VK_SPACE => 0x39,
        VK_CAPITAL => 0x3A,
        VK_NUMLOCK => 0x45,
        VK_SCROLL => 0x46,
        VK_OEM_102 => 0x56,
        VK_UP => 0xE048,
        VK_DOWN => 0xE050,
        VK_LEFT => 0xE04B,
        VK_RIGHT => 0xE04D,
        VK_PRIOR => 0xE049,
        VK_NEXT => 0xE051,
        _ => 0,
    }
}

/// Maps an AT Set 1 scan code (optional `0xE0` prefix) back to a Win32 virtual key.
fn vsc_to_vk_ex(vsc: u32, layout: LayoutKind, distinguish_lr: bool) -> u8 {
    let base_vk = match vsc {
        0x01 => VK_ESCAPE,
        0x02 => VK_1,
        0x03 => VK_2,
        0x04 => VK_3,
        0x05 => VK_4,
        0x06 => VK_5,
        0x07 => VK_6,
        0x08 => VK_7,
        0x09 => VK_8,
        0x0A => VK_9,
        0x0B => VK_0,
        0x0C => VK_OEM_MINUS,
        0x0D => VK_OEM_PLUS,
        0x0E => VK_BACK,
        0x0F => VK_TAB,
        0x10 => VK_Q,
        0x11 => VK_W,
        0x12 => VK_E,
        0x13 => VK_R,
        0x14 => VK_T,
        0x15 => VK_Y,
        0x16 => VK_U,
        0x17 => VK_I,
        0x18 => VK_O,
        0x19 => VK_P,
        0x1A => VK_OEM_4,
        0x1B => VK_OEM_6,
        0x1C => VK_RETURN,
        0x1D => if distinguish_lr { VK_LCONTROL } else { VK_CONTROL },
        0xE01D => if distinguish_lr { VK_RCONTROL } else { VK_CONTROL },
        0x1E => VK_A,
        0x1F => VK_S,
        0x20 => VK_D,
        0x21 => VK_F,
        0x22 => VK_G,
        0x23 => VK_H,
        0x24 => VK_J,
        0x25 => VK_K,
        0x26 => VK_L,
        0x27 => VK_OEM_1,
        0x28 => VK_OEM_7,
        0x29 => VK_OEM_3,
        0x2A => if distinguish_lr { VK_LSHIFT } else { VK_SHIFT },
        0x2B => VK_OEM_5,
        0x2C => VK_Z,
        0x2D => VK_X,
        0x2E => VK_C,
        0x2F => VK_V,
        0x30 => VK_B,
        0x31 => VK_N,
        0x32 => VK_M,
        0x33 => VK_OEM_COMMA,
        0x34 => VK_OEM_PERIOD,
        0x35 => VK_OEM_2,
        0x36 => if distinguish_lr { VK_RSHIFT } else { VK_SHIFT },
        0x38 => if distinguish_lr { VK_LMENU } else { VK_MENU },
        0xE038 => if distinguish_lr { VK_RMENU } else { VK_MENU },
        0x39 => VK_SPACE,
        0x3A => VK_CAPITAL,
        0x45 => VK_NUMLOCK,
        0x46 => VK_SCROLL,
        0x56 => VK_OEM_102,
        0xE048 => VK_UP,
        0xE050 => VK_DOWN,
        0xE04B => VK_LEFT,
        0xE04D => VK_RIGHT,
        0xE049 => VK_PRIOR,
        0xE051 => VK_NEXT,
        _ => return 0,
    };

    match layout {
        LayoutKind::German => match base_vk {
            VK_Y => VK_Z,
            VK_Z => VK_Y,
            other => other,
        },
        LayoutKind::French => match base_vk {
            VK_Q => VK_A,
            VK_A => VK_Q,
            VK_W => VK_Z,
            VK_Z => VK_W,
            VK_M => VK_OEM_1,
            VK_OEM_1 => VK_M,
            other => other,
        },
        _ => base_vk,
    }
}

// ============================================================================
// Per-Thread HKL Management (Load/Unload/Activate/GetKeyboardLayout*)
// ============================================================================

/// Manages loaded keyboard layouts and per-thread active HKL assignments.
#[derive(Debug, Clone)]
pub struct KeyboardLayoutManager {
    /// Ordered list of loaded HKLs in the system/process.
    loaded_hkls: Vec<u32>,
    /// Per-thread active HKL (`thread_id -> HKL`).
    thread_hkls: BTreeMap<u32, u32>,
    /// Default thread ID used when `thread_id == 0`.
    current_thread_id: u32,
    /// System default HKL for new threads.
    default_hkl: u32,
}

impl Default for KeyboardLayoutManager {
    fn default() -> Self {
        Self::new()
    }
}

impl KeyboardLayoutManager {
    pub fn new() -> Self {
        let mut thread_hkls = BTreeMap::new();
        thread_hkls.insert(1, HKL_US);
        Self {
            loaded_hkls: vec![HKL_US],
            thread_hkls,
            current_thread_id: 1,
            default_hkl: HKL_US,
        }
    }

    /// Sets the current thread ID used when callers pass `thread_id == 0`.
    pub fn set_current_thread(&mut self, thread_id: u32) {
        self.current_thread_id = thread_id.max(1);
    }

    fn resolve_tid(&self, thread_id: u32) -> u32 {
        if thread_id == 0 {
            self.current_thread_id
        } else {
            thread_id
        }
    }

    /// Win32 `LoadKeyboardLayoutW(pwszKLID, Flags)`.
    ///
    /// Loads the layout identified by `klid` (8-hex-digit string such as `"00000407"` or
    /// `"00020409"`). If `KLF_ACTIVATE` is set, activates it on `thread_id` and emits
    /// `WM_INPUTLANGCHANGEREQUEST` and `WM_INPUTLANGCHANGE` on `wm` (when provided).
    pub fn load_keyboard_layout_w(
        &mut self,
        wm: Option<&mut WindowManager>,
        thread_id: u32,
        hwnd: u32,
        klid: &str,
        flags: u32,
    ) -> Option<u32> {
        let info = layout_info_from_klid(klid)?;
        let hkl = info.hkl;

        if (flags & KLF_REPLACELANG) != 0 {
            let target_lang = hkl & 0xFFFF;
            self.loaded_hkls.retain(|&existing| (existing & 0xFFFF) != target_lang);
        }

        if let Some(pos) = self.loaded_hkls.iter().position(|&x| x == hkl) {
            if (flags & KLF_REORDER) != 0 {
                self.loaded_hkls.remove(pos);
                self.loaded_hkls.insert(0, hkl);
            }
        } else if (flags & KLF_REORDER) != 0 {
            self.loaded_hkls.insert(0, hkl);
        } else {
            self.loaded_hkls.push(hkl);
        }

        if (flags & KLF_ACTIVATE) != 0 {
            self.activate_keyboard_layout(wm, thread_id, hwnd, hkl, flags);
        }

        Some(hkl)
    }

    /// Win32 `UnloadKeyboardLayout(hkl)`.
    ///
    /// Refuses to unload the last remaining layout or a layout still active on any thread
    /// unless it can fall back to another loaded layout on that thread.
    pub fn unload_keyboard_layout(&mut self, hkl: u32) -> bool {
        let canonical = layout_info_from_hkl(hkl).hkl;
        if self.loaded_hkls.len() <= 1 {
            return false;
        }
        let Some(pos) = self.loaded_hkls.iter().position(|&x| x == canonical) else {
            return false;
        };
        // Cannot unload if it is currently active on the current thread (Win32 rule).
        let active_current = self.get_keyboard_layout(0);
        if active_current == canonical {
            return false;
        }
        self.loaded_hkls.remove(pos);
        let fallback = self.loaded_hkls[0];
        if self.default_hkl == canonical {
            self.default_hkl = fallback;
        }
        for active in self.thread_hkls.values_mut() {
            if *active == canonical {
                *active = fallback;
            }
        }
        true
    }

    /// Win32 `ActivateKeyboardLayout(hkl, Flags)`.
    ///
    /// Supports `HKL_NEXT`, `HKL_PREV`, or an explicit loaded HKL. Emits
    /// `WM_INPUTLANGCHANGEREQUEST` and `WM_INPUTLANGCHANGE` to `hwnd` via `WindowManager`
    /// when `wm` is provided and `hwnd != 0`. Returns the previously active HKL.
    pub fn activate_keyboard_layout(
        &mut self,
        wm: Option<&mut WindowManager>,
        thread_id: u32,
        hwnd: u32,
        hkl: u32,
        flags: u32,
    ) -> Option<u32> {
        let tid = self.resolve_tid(thread_id);
        let prev = self.get_keyboard_layout(tid);

        let (target_hkl, req_flags) = if hkl == HKL_NEXT {
            let idx = self
                .loaded_hkls
                .iter()
                .position(|&x| x == prev)
                .unwrap_or(0);
            let next_idx = (idx + 1) % self.loaded_hkls.len();
            (
                self.loaded_hkls[next_idx],
                INPUTLANGCHANGE_FORWARD | INPUTLANGCHANGE_SYSCHARSET,
            )
        } else if hkl == HKL_PREV {
            let idx = self
                .loaded_hkls
                .iter()
                .position(|&x| x == prev)
                .unwrap_or(0);
            let prev_idx = if idx == 0 {
                self.loaded_hkls.len() - 1
            } else {
                idx - 1
            };
            (
                self.loaded_hkls[prev_idx],
                INPUTLANGCHANGE_BACKWARD | INPUTLANGCHANGE_SYSCHARSET,
            )
        } else {
            let canonical = layout_info_from_hkl(hkl).hkl;
            if !self.loaded_hkls.contains(&canonical) {
                return None;
            }
            (canonical, INPUTLANGCHANGE_SYSCHARSET)
        };

        if (flags & KLF_REORDER) != 0 {
            if let Some(pos) = self.loaded_hkls.iter().position(|&x| x == target_hkl) {
                self.loaded_hkls.remove(pos);
                self.loaded_hkls.insert(0, target_hkl);
            }
        }

        if (flags & KLF_SETFORPROCESS) != 0 {
            self.default_hkl = target_hkl;
            for active in self.thread_hkls.values_mut() {
                *active = target_hkl;
            }
        }
        self.thread_hkls.insert(tid, target_hkl);

        if let Some(wm) = wm {
            if hwnd != 0 {
                let charset = layout_info_from_hkl(target_hkl).charset;
                wm.post_message(
                    hwnd,
                    WM_INPUTLANGCHANGEREQUEST,
                    req_flags,
                    target_hkl as isize,
                );
                wm.post_message(
                    hwnd,
                    WM_INPUTLANGCHANGE,
                    charset,
                    target_hkl as isize,
                );
            }
        }

        Some(prev)
    }

    /// Win32 `GetKeyboardLayout(idThread)`.
    pub fn get_keyboard_layout(&self, thread_id: u32) -> u32 {
        let tid = self.resolve_tid(thread_id);
        self.thread_hkls
            .get(&tid)
            .copied()
            .unwrap_or(self.default_hkl)
    }

    /// Win32 `GetKeyboardLayoutList(nBuff, lpList)`.
    ///
    /// When `max_count == 0`, returns the total count of loaded HKLs in `.0` with an empty `Vec`.
    /// Otherwise copies up to `max_count` HKLs into the returned `Vec`.
    pub fn get_keyboard_layout_list(&self, max_count: usize) -> (usize, Vec<u32>) {
        if max_count == 0 {
            return (self.loaded_hkls.len(), Vec::new());
        }
        let slice = &self.loaded_hkls[..self.loaded_hkls.len().min(max_count)];
        (slice.len(), slice.to_vec())
    }

    /// Win32 `GetKeyboardLayoutNameW(pwszKLID)` returning the 8-hex-digit KLID for `thread_id`.
    pub fn get_keyboard_layout_name_w(&self, thread_id: u32) -> String {
        let hkl = self.get_keyboard_layout(thread_id);
        layout_info_from_hkl(hkl).klid.to_string()
    }
}

// ============================================================================
// IME Composition Engines: Japanese Romaji, Chinese Pinyin, Korean Hangul
// ============================================================================

/// Result of feeding a single keydown into an IME composition engine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImeKeyOutcome {
    /// Key was not consumed by the IME; fall through to standard layout translation.
    PassThrough,
    /// Composition state was updated (start/update composition, optional candidate list).
    Updated {
        started: bool,
        comp_str: String,
        comp_read_str: String,
        comp_attr: Vec<u8>,
        comp_clauses: Vec<u32>,
        cursor_pos: u32,
        candidates: Option<CandidateList>,
        flags: u32,
    },
    /// Composition committed a result string (and optionally ended or continued with remaining comp).
    Committed {
        result_str: String,
        result_read_str: String,
        remaining_comp: Option<String>,
        ended: bool,
    },
    /// Composition was cancelled (Escape / Backspace to empty).
    Cancelled,
}

// --- 1. Japanese Romaji-to-Hiragana / Katakana / Kanji Engine ---

const ROMAJI_TABLE: &[(&str, &str)] = &[
    // 3-letter sequences (yoon & special)
    ("kya", "きゃ"), ("kyu", "きゅ"), ("kyo", "きょ"),
    ("sha", "しゃ"), ("shu", "しゅ"), ("sho", "しょ"),
    ("sya", "しゃ"), ("syu", "しゅ"), ("syo", "しょ"),
    ("cha", "ちゃ"), ("chu", "ちゅ"), ("cho", "ちょ"),
    ("tya", "ちゃ"), ("tyu", "ちゅ"), ("tyo", "ちょ"),
    ("nya", "にゃ"), ("nyu", "にゅ"), ("nyo", "にょ"),
    ("hya", "ひゃ"), ("hyu", "ひゅ"), ("hyo", "ひょ"),
    ("mya", "みゃ"), ("myu", "みゅ"), ("myo", "みょ"),
    ("rya", "りゃ"), ("ryu", "りゅ"), ("ryo", "りょ"),
    ("gya", "ぎゃ"), ("gyu", "ぎゅ"), ("gyo", "ぎょ"),
    ("zya", "じゃ"), ("zyu", "じゅ"), ("zyo", "じょ"),
    ("jya", "じゃ"), ("jyu", "じゅ"), ("jyo", "じょ"),
    ("bya", "びゃ"), ("byu", "びゅ"), ("byo", "びょ"),
    ("pya", "ぴゃ"), ("pyu", "ぴゅ"), ("pyo", "ぴょ"),
    ("shi", "し"), ("chi", "ち"), ("tsu", "つ"),
    // 2-letter sequences
    ("ka", "か"), ("ki", "き"), ("ku", "く"), ("ke", "け"), ("ko", "こ"),
    ("sa", "さ"), ("si", "し"), ("su", "す"), ("se", "せ"), ("so", "そ"),
    ("ta", "た"), ("ti", "ち"), ("tu", "つ"), ("te", "て"), ("to", "と"),
    ("na", "な"), ("ni", "に"), ("nu", "ぬ"), ("ne", "ね"), ("no", "の"),
    ("ha", "は"), ("hi", "ひ"), ("hu", "ふ"), ("fu", "ふ"), ("he", "へ"), ("ho", "ほ"),
    ("ma", "ま"), ("mi", "み"), ("mu", "む"), ("me", "め"), ("mo", "も"),
    ("ya", "や"), ("yu", "ゆ"), ("yo", "よ"),
    ("ra", "ら"), ("ri", "り"), ("ru", "る"), ("re", "れ"), ("ro", "ろ"),
    ("wa", "わ"), ("wi", "ゐ"), ("we", "ゑ"), ("wo", "を"),
    ("ga", "が"), ("gi", "ぎ"), ("gu", "ぐ"), ("ge", "げ"), ("go", "ご"),
    ("za", "ざ"), ("zi", "じ"), ("ji", "じ"), ("zu", "ず"), ("ze", "ぜ"), ("zo", "ぞ"),
    ("da", "だ"), ("di", "ぢ"), ("du", "づ"), ("de", "で"), ("do", "ど"),
    ("ba", "ば"), ("bi", "び"), ("bu", "ぶ"), ("be", "べ"), ("bo", "ぼ"),
    ("pa", "ぱ"), ("pi", "ぴ"), ("pu", "ぷ"), ("pe", "ぺ"), ("po", "ぽ"),
    ("ja", "じゃ"), ("ju", "じゅ"), ("jo", "じょ"),
    ("nn", "ん"), ("n'", "ん"),
    // 1-letter vowels and punctuation
    ("a", "あ"), ("i", "い"), ("u", "う"), ("e", "え"), ("o", "お"),
    ("-", "ー"), (".", "。"), (",", "、"),
];

const KANJI_DICT: &[(&str, &[&str])] = &[
    ("にほん", &["日本", "二本", "にほん"]),
    ("にっぽん", &["日本", "にっぽん"]),
    ("とうきょう", &["東京", "とうきょう"]),
    ("かんじ", &["漢字", "感じ", "幹事", "かんじ"]),
    ("わたし", &["私", "渡し", "わたし"]),
    ("ありがとう", &["有難う", "ありがとう"]),
    ("こんにちは", &["今日は", "こんにちは"]),
    ("せかい", &["世界", "せかい"]),
    ("でんわ", &["電話", "でんわ"]),
    ("がっこう", &["学校", "がっこう"]),
    ("くるま", &["車", "くるま"]),
    ("みず", &["水", "みず"]),
    ("やま", &["山", "やま"]),
    ("かわ", &["川", "河", "皮", "かわ"]),
    ("ひと", &["人", "ひと"]),
    ("さくら", &["桜", "さくら"]),
    ("きょう", &["今日", "京", "強", "きょう"]),
    ("あした", &["明日", "あした"]),
    ("ねこ", &["猫", "ねこ"]),
    ("いぬ", &["犬", "いぬ"]),
    ("ほん", &["本", "ほん"]),
    ("き", &["木", "気", "黄", "き"]),
    ("ひ", &["日", "火", "灯", "ひ"]),
    ("つき", &["月", "突き", "つき"]),
];

fn hiragana_to_katakana(s: &str) -> String {
    s.chars()
        .map(|c| {
            let code = c as u32;
            if (0x3041..=0x3096).contains(&code) {
                char::from_u32(code + 0x60).unwrap_or(c)
            } else {
                c
            }
        })
        .collect()
}

fn is_romaji_prefix(buf: &str) -> bool {
    ROMAJI_TABLE.iter().any(|(k, _)| k.starts_with(buf))
}

fn lookup_romaji_exact(buf: &str) -> Option<&'static str> {
    ROMAJI_TABLE
        .iter()
        .find(|(k, _)| *k == buf)
        .map(|(_, v)| *v)
}

fn is_consonant_geminable(b: u8) -> bool {
    matches!(
        b,
        b'k' | b's' | b't' | b'h' | b'f' | b'm' | b'r' | b'w' | b'g' | b'z' | b'j' | b'd' | b'b' | b'p' | b'c'
    )
}

/// Deterministic Japanese Romaji-to-Hiragana / Katakana / Kanji IME state machine.
#[derive(Debug, Clone, Default)]
pub struct RomajiImeEngine {
    /// Converted kana reading (always stored in Hiragana for Kanji lookup).
    kana_buf: String,
    /// Trailing unconverted romaji prefix (e.g. `"k"`, `"sh"`, `"n"`).
    pending_romaji: String,
    /// Active conversion candidates when the user presses Space.
    candidates: Vec<String>,
    /// Currently selected candidate index when `converting == true`.
    selected: usize,
    /// Whether the user is in Kanji conversion mode.
    converting: bool,
    /// Katakana output mode (`IME_CMODE_KATAKANA`).
    katakana_mode: bool,
}

impl RomajiImeEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_katakana_mode(&mut self, katakana: bool) {
        self.katakana_mode = katakana;
    }

    pub fn is_composing(&self) -> bool {
        !self.kana_buf.is_empty() || !self.pending_romaji.is_empty()
    }

    pub fn clear(&mut self) {
        self.kana_buf.clear();
        self.pending_romaji.clear();
        self.candidates.clear();
        self.selected = 0;
        self.converting = false;
    }

    fn display_comp(&self) -> String {
        if self.converting {
            if let Some(cand) = self.candidates.get(self.selected) {
                return cand.clone();
            }
        }
        let mut s = if self.katakana_mode {
            hiragana_to_katakana(&self.kana_buf)
        } else {
            self.kana_buf.clone()
        };
        s.push_str(&self.pending_romaji);
        s
    }

    fn reading_str(&self) -> String {
        let mut s = self.kana_buf.clone();
        s.push_str(&self.pending_romaji);
        s
    }

    fn flush_trailing_n(&mut self) {
        if self.pending_romaji == "n" {
            self.kana_buf.push('ん');
            self.pending_romaji.clear();
        }
    }

    fn build_updated(&self, started: bool, include_candidates: bool) -> ImeKeyOutcome {
        let comp = self.display_comp();
        let read = self.reading_str();
        let len = comp.chars().count() as u32;
        let attr_val = if self.converting {
            ATTR_TARGET_CONVERTED
        } else {
            ATTR_INPUT
        };
        let comp_attr = vec![attr_val; len as usize];
        let comp_clauses = if len > 0 { vec![0, len] } else { Vec::new() };
        let cand_list = if include_candidates && self.converting && !self.candidates.is_empty() {
            let mut cl = CandidateList::new(IME_CAND_READ, self.candidates.clone());
            cl.selection = self.selected as u32;
            Some(cl)
        } else {
            None
        };
        ImeKeyOutcome::Updated {
            started,
            comp_str: comp,
            comp_read_str: read,
            comp_attr,
            comp_clauses,
            cursor_pos: len,
            candidates: cand_list,
            flags: GCS_COMPSTR | GCS_COMPREADSTR | GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS,
        }
    }

    pub fn handle_key(&mut self, vk: u8, mods: ModifierState) -> ImeKeyOutcome {
        if mods.ctrl || mods.alt {
            return ImeKeyOutcome::PassThrough;
        }
        let was_composing = self.is_composing();

        // Escape cancels composition
        if vk == VK_ESCAPE {
            if was_composing {
                self.clear();
                return ImeKeyOutcome::Cancelled;
            }
            return ImeKeyOutcome::PassThrough;
        }

        // Enter commits composition
        if vk == VK_RETURN {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            self.flush_trailing_n();
            let result = self.display_comp();
            let read = self.reading_str();
            self.clear();
            return ImeKeyOutcome::Committed {
                result_str: result,
                result_read_str: read,
                remaining_comp: None,
                ended: true,
            };
        }

        // Backspace edits composition or reverts conversion
        if vk == VK_BACK {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            if self.converting {
                self.converting = false;
                self.candidates.clear();
                self.selected = 0;
                return self.build_updated(false, false);
            }
            if !self.pending_romaji.is_empty() {
                self.pending_romaji.pop();
            } else {
                self.kana_buf.pop();
            }
            if !self.is_composing() {
                return ImeKeyOutcome::Cancelled;
            }
            return self.build_updated(false, false);
        }

        // Space triggers Kanji conversion or cycles to the next candidate
        if vk == VK_SPACE {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            self.flush_trailing_n();
            if !self.converting {
                let mut cands: Vec<String> = KANJI_DICT
                    .iter()
                    .find(|(k, _)| *k == self.kana_buf)
                    .map(|(_, list)| list.iter().map(|s| (*s).to_string()).collect())
                    .unwrap_or_default();
                let kata = hiragana_to_katakana(&self.kana_buf);
                if !cands.contains(&kata) && !kata.is_empty() {
                    cands.push(kata);
                }
                if !cands.contains(&self.kana_buf) && !self.kana_buf.is_empty() {
                    cands.push(self.kana_buf.clone());
                }
                self.candidates = cands;
                self.selected = 0;
                self.converting = true;
            } else if !self.candidates.is_empty() {
                self.selected = (self.selected + 1) % self.candidates.len();
            }
            return self.build_updated(false, true);
        }

        // Candidate navigation when converting
        if self.converting {
            if vk == VK_DOWN || vk == VK_RIGHT {
                if !self.candidates.is_empty() {
                    self.selected = (self.selected + 1) % self.candidates.len();
                }
                return self.build_updated(false, true);
            }
            if vk == VK_UP || vk == VK_LEFT {
                if !self.candidates.is_empty() {
                    self.selected = if self.selected == 0 {
                        self.candidates.len() - 1
                    } else {
                        self.selected - 1
                    };
                }
                return self.build_updated(false, true);
            }
            if (VK_1..=VK_9).contains(&vk) {
                let idx = (vk - VK_1) as usize;
                if idx < self.candidates.len() {
                    self.selected = idx;
                    let result = self.candidates[idx].clone();
                    let read = self.reading_str();
                    self.clear();
                    return ImeKeyOutcome::Committed {
                        result_str: result,
                        result_read_str: read,
                        remaining_comp: None,
                        ended: true,
                    };
                }
            }
        }

        // Letter / punctuation input for Romaji
        let ch = match vk {
            VK_A..=VK_Z => (vk + 32) as char,
            VK_OEM_MINUS if !mods.shift => '-',
            VK_OEM_PERIOD if !mods.shift => '.',
            VK_OEM_COMMA if !mods.shift => ',',
            _ => return ImeKeyOutcome::PassThrough,
        };

        // If currently converting and user types a new letter, auto-commit current selection first
        // and start a fresh composition with the new letter.
        if self.converting {
            let result = self.display_comp();
            let read = self.reading_str();
            self.clear();
            self.push_romaji_char(ch);
            return ImeKeyOutcome::Committed {
                result_str: result,
                result_read_str: read,
                remaining_comp: Some(self.display_comp()),
                ended: false,
            };
        }

        self.push_romaji_char(ch);
        self.build_updated(!was_composing, false)
    }

    fn push_romaji_char(&mut self, ch: char) {
        // Handle moraic 'n' before a non-vowel/non-y/non-n consonant (e.g. "nt" -> "ん" + "t")
        if self.pending_romaji == "n" && !matches!(ch, 'a' | 'i' | 'u' | 'e' | 'o' | 'y' | 'n' | '\'') {
            self.kana_buf.push('ん');
            self.pending_romaji.clear();
        }

        // Handle sokuon (geminated consonant: "kk" -> "っ" + "k", "tt" -> "っ" + "t")
        if self.pending_romaji.len() == 1 {
            let prev = self.pending_romaji.as_bytes()[0];
            if prev == ch as u8 && is_consonant_geminable(prev) {
                self.kana_buf.push('っ');
                return;
            }
        }

        self.pending_romaji.push(ch);

        if let Some(kana) = lookup_romaji_exact(&self.pending_romaji) {
            self.kana_buf.push_str(kana);
            self.pending_romaji.clear();
            return;
        }

        if !is_romaji_prefix(&self.pending_romaji) {
            // Keep only the newest character if it starts a valid romaji sequence.
            let last = ch.to_string();
            let rest = &self.pending_romaji[..self.pending_romaji.len() - ch.len_utf8()];
            self.kana_buf.push_str(rest);
            self.pending_romaji.clear();
            if let Some(kana) = lookup_romaji_exact(&last) {
                self.kana_buf.push_str(kana);
            } else if is_romaji_prefix(&last) {
                self.pending_romaji.push(ch);
            } else {
                self.kana_buf.push(ch);
            }
        }
    }
}

// --- 2. Chinese Simplified Pinyin-to-Hanzi Engine ---

const PINYIN_DICT: &[(&str, &[&str])] = &[
    ("nihao", &["你好", "拟好"]),
    ("zhongguo", &["中国", "忠国"]),
    ("beijing", &["北京", "背景"]),
    ("shanghai", &["上海", "伤害"]),
    ("xiexie", &["谢谢"]),
    ("shijie", &["世界", "视界"]),
    ("diannao", &["电脑"]),
    ("zhongwen", &["中文"]),
    ("pengyou", &["朋友"]),
    ("xuexi", &["学习"]),
    ("zhong", &["中", "种", "重", "终", "钟"]),
    ("guo", &["国", "果", "过", "锅"]),
    ("ni", &["你", "泥", "拟", "逆"]),
    ("hao", &["好", "号", "豪", "浩"]),
    ("wo", &["我", "握", "窝"]),
    ("shi", &["是", "时", "事", "市", "世", "十", "师"]),
    ("ren", &["人", "认", "任", "忍"]),
    ("da", &["大", "打", "达", "答"]),
    ("xiao", &["小", "笑", "校", "效"]),
    ("tian", &["天", "田", "甜", "添"]),
    ("shui", &["水", "睡", "税"]),
    ("shan", &["山", "善", "闪"]),
    ("hua", &["花", "话", "画", "华"]),
    ("xue", &["学", "雪", "血"]),
    ("ma", &["吗", "马", "妈", "码"]),
    ("de", &["的", "得", "地"]),
    ("bu", &["不", "部", "步", "布"]),
    ("yi", &["一", "以", "已", "意", "医", "衣", "艺", "义", "易", "益", "亿"]),
];

fn lookup_pinyin_candidates(pinyin: &str) -> Vec<String> {
    if pinyin.is_empty() {
        return Vec::new();
    }
    if let Some((_, list)) = PINYIN_DICT.iter().find(|(k, _)| *k == pinyin) {
        return list.iter().map(|s| (*s).to_string()).collect();
    }
    // Greedy longest-prefix syllable segmentation for multi-syllable input.
    let mut best_joined = String::new();
    let mut pos = 0usize;
    let mut matched_any = false;
    while pos < pinyin.len() {
        let mut found = None;
        for end in (pos + 1..=pinyin.len()).rev() {
            let sub = &pinyin[pos..end];
            if let Some((_, list)) = PINYIN_DICT.iter().find(|(k, _)| *k == sub) {
                found = Some((end, list[0]));
                break;
            }
        }
        if let Some((next_pos, hanzi)) = found {
            best_joined.push_str(hanzi);
            pos = next_pos;
            matched_any = true;
        } else {
            break;
        }
    }
    let mut out = Vec::new();
    if matched_any && pos == pinyin.len() {
        out.push(best_joined);
    }
    // Prefix matches for partial pinyin input
    for (k, list) in PINYIN_DICT {
        if k.starts_with(pinyin) {
            for &item in *list {
                let s = item.to_string();
                if !out.contains(&s) {
                    out.push(s);
                }
                if out.len() >= 18 {
                    return out;
                }
            }
        }
    }
    out
}

/// Deterministic Chinese Simplified Pinyin-to-Hanzi IME engine.
#[derive(Debug, Clone, Default)]
pub struct PinyinImeEngine {
    pinyin_buf: String,
    candidates: Vec<String>,
    selection: usize,
    page_start: usize,
    page_size: usize,
}

impl PinyinImeEngine {
    pub fn new() -> Self {
        Self {
            pinyin_buf: String::new(),
            candidates: Vec::new(),
            selection: 0,
            page_start: 0,
            page_size: 9,
        }
    }

    pub fn is_composing(&self) -> bool {
        !self.pinyin_buf.is_empty()
    }

    pub fn clear(&mut self) {
        self.pinyin_buf.clear();
        self.candidates.clear();
        self.selection = 0;
        self.page_start = 0;
    }

    fn refresh_candidates(&mut self) {
        self.candidates = lookup_pinyin_candidates(&self.pinyin_buf);
        self.selection = 0;
        self.page_start = 0;
    }

    fn build_updated(&self, started: bool) -> ImeKeyOutcome {
        let comp = self.pinyin_buf.clone();
        let len = comp.chars().count() as u32;
        let comp_attr = vec![ATTR_INPUT; len as usize];
        let comp_clauses = if len > 0 { vec![0, len] } else { Vec::new() };
        let cand_list = if !self.candidates.is_empty() {
            let mut cl = CandidateList::new(IME_CAND_READ, self.candidates.clone());
            cl.selection = self.selection as u32;
            cl.page_start = self.page_start as u32;
            cl.page_size = self.page_size.max(1) as u32;
            Some(cl)
        } else {
            None
        };
        ImeKeyOutcome::Updated {
            started,
            comp_str: comp.clone(),
            comp_read_str: comp,
            comp_attr,
            comp_clauses,
            cursor_pos: len,
            candidates: cand_list,
            flags: GCS_COMPSTR | GCS_COMPREADSTR | GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS,
        }
    }

    pub fn handle_key(&mut self, vk: u8, mods: ModifierState) -> ImeKeyOutcome {
        if mods.ctrl || mods.alt {
            return ImeKeyOutcome::PassThrough;
        }
        let was_composing = self.is_composing();

        if vk == VK_ESCAPE {
            if was_composing {
                self.clear();
                return ImeKeyOutcome::Cancelled;
            }
            return ImeKeyOutcome::PassThrough;
        }

        if vk == VK_BACK {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            self.pinyin_buf.pop();
            if self.pinyin_buf.is_empty() {
                self.clear();
                return ImeKeyOutcome::Cancelled;
            }
            self.refresh_candidates();
            return self.build_updated(false);
        }

        // Enter commits raw pinyin string
        if vk == VK_RETURN {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            let raw = self.pinyin_buf.clone();
            self.clear();
            return ImeKeyOutcome::Committed {
                result_str: raw.clone(),
                result_read_str: raw,
                remaining_comp: None,
                ended: true,
            };
        }

        // Space commits currently selected Hanzi candidate (or raw pinyin if no candidate)
        if vk == VK_SPACE {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            let chosen = self
                .candidates
                .get(self.selection)
                .cloned()
                .unwrap_or_else(|| self.pinyin_buf.clone());
            let read = self.pinyin_buf.clone();
            self.clear();
            return ImeKeyOutcome::Committed {
                result_str: chosen,
                result_read_str: read,
                remaining_comp: None,
                ended: true,
            };
        }

        // Digit 1..=9 selects candidate on current page
        if was_composing && (VK_1..=VK_9).contains(&vk) {
            let offset = (vk - VK_1) as usize;
            let idx = self.page_start + offset;
            if let Some(chosen) = self.candidates.get(idx).cloned() {
                let read = self.pinyin_buf.clone();
                self.clear();
                return ImeKeyOutcome::Committed {
                    result_str: chosen,
                    result_read_str: read,
                    remaining_comp: None,
                    ended: true,
                };
            }
        }

        // Paging with '=' / PageDown and '-' / PageUp
        if was_composing && (vk == VK_OEM_PLUS || vk == VK_NEXT) {
            let page = self.page_size.max(1);
            if self.page_start + page < self.candidates.len() {
                self.page_start += page;
                self.selection = self.page_start;
            }
            return self.build_updated(false);
        }
        if was_composing && (vk == VK_OEM_MINUS || vk == VK_PRIOR) {
            let page = self.page_size.max(1);
            self.page_start = self.page_start.saturating_sub(page);
            self.selection = self.page_start;
            return self.build_updated(false);
        }

        // Arrow selection
        if was_composing && (vk == VK_DOWN || vk == VK_RIGHT) {
            if !self.candidates.is_empty() {
                self.selection = (self.selection + 1) % self.candidates.len();
                let page = self.page_size.max(1);
                self.page_start = (self.selection / page) * page;
            }
            return self.build_updated(false);
        }
        if was_composing && (vk == VK_UP || vk == VK_LEFT) {
            if !self.candidates.is_empty() {
                self.selection = if self.selection == 0 {
                    self.candidates.len() - 1
                } else {
                    self.selection - 1
                };
                let page = self.page_size.max(1);
                self.page_start = (self.selection / page) * page;
            }
            return self.build_updated(false);
        }

        // Lowercase letters extend the pinyin reading buffer
        if (VK_A..=VK_Z).contains(&vk) && !mods.shift {
            self.pinyin_buf.push((vk + 32) as char);
            self.refresh_candidates();
            return self.build_updated(!was_composing);
        }

        ImeKeyOutcome::PassThrough
    }
}

// --- 3. Korean Hangul 2-Beolsik Jamo Composition Engine ---

/// Compatibility Jamo (U+3131..U+314E) for 19 Choseong indices (0..19).
const CHOSEONG_COMPAT: [char; 19] = [
    'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ',
    'ㅌ', 'ㅍ', 'ㅎ',
];

/// Compatibility Jamo (U+314F..U+3163) for 21 Jungseong indices (0..21).
const JUNGSEONG_COMPAT: [char; 21] = [
    'ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ',
    'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ',
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JamoInput {
    Consonant(u8), // choseong index 0..19
    Vowel(u8),     // jungseong index 0..21
}

/// Maps a Win32 VK + Shift to a KS X 5002 2-beolsik Hangul Jamo.
fn vk_to_2beolsik(vk: u8, shift: bool) -> Option<JamoInput> {
    use JamoInput::{Consonant, Vowel};
    let j = match (vk, shift) {
        // Consonants (left hand)
        (VK_R, false) => Consonant(0),  // ㄱ
        (VK_R, true) => Consonant(1),   // ㄲ
        (VK_S, _) => Consonant(2),      // ㄴ
        (VK_E, false) => Consonant(3),  // ㄷ
        (VK_E, true) => Consonant(4),   // ㄸ
        (VK_F, _) => Consonant(5),      // ㄹ
        (VK_A, _) => Consonant(6),      // ㅁ
        (VK_Q, false) => Consonant(7),  // ㅂ
        (VK_Q, true) => Consonant(8),   // ㅃ
        (VK_T, false) => Consonant(9),  // ㅅ
        (VK_T, true) => Consonant(10),  // ㅆ
        (VK_D, _) => Consonant(11),     // ㅇ
        (VK_W, false) => Consonant(12), // ㅈ
        (VK_W, true) => Consonant(13),  // ㅉ
        (VK_C, _) => Consonant(14),     // ㅊ
        (VK_Z, _) => Consonant(15),     // ㅋ
        (VK_X, _) => Consonant(16),     // ㅌ
        (VK_V, _) => Consonant(17),     // ㅍ
        (VK_G, _) => Consonant(18),     // ㅎ
        // Vowels (right hand)
        (VK_K, _) => Vowel(0),          // ㅏ
        (VK_O, false) => Vowel(1),      // ㅐ
        (VK_O, true) => Vowel(3),       // ㅒ
        (VK_I, _) => Vowel(2),          // ㅑ
        (VK_J, _) => Vowel(4),          // ㅓ
        (VK_P, false) => Vowel(5),      // ㅔ
        (VK_P, true) => Vowel(7),       // ㅖ
        (VK_U, _) => Vowel(6),          // ㅕ
        (VK_H, _) => Vowel(8),          // ㅗ
        (VK_Y, _) => Vowel(12),         // ㅛ
        (VK_N, _) => Vowel(13),         // ㅜ
        (VK_B, _) => Vowel(17),         // ㅠ
        (VK_M, _) => Vowel(18),         // ㅡ
        (VK_L, _) => Vowel(20),         // ㅣ
        _ => return None,
    };
    Some(j)
}

/// Converts a Choseong index (0..19) to a Jongseong index (1..27) if valid as a final consonant.
fn choseong_to_jongseong(cho: u8) -> Option<u8> {
    match cho {
        0 => Some(1),   // ㄱ
        1 => Some(2),   // ㄲ
        2 => Some(4),   // ㄴ
        3 => Some(7),   // ㄷ
        // 4 (ㄸ) cannot be jongseong
        5 => Some(8),   // ㄹ
        6 => Some(16),  // ㅁ
        7 => Some(17),  // ㅂ
        // 8 (ㅃ) cannot be jongseong
        9 => Some(19),  // ㅅ
        10 => Some(20), // ㅆ
        11 => Some(21), // ㅇ
        12 => Some(22), // ㅈ
        // 13 (ㅉ) cannot be jongseong
        14 => Some(23), // ㅊ
        15 => Some(24), // ㅋ
        16 => Some(25), // ㅌ
        17 => Some(26), // ㅍ
        18 => Some(27), // ㅎ
        _ => None,
    }
}

/// Converts a simple Jongseong index back to its Choseong index (for Dokkaebibul splitting).
fn jongseong_to_choseong(jong: u8) -> Option<u8> {
    match jong {
        1 => Some(0),   // ㄱ
        2 => Some(1),   // ㄲ
        4 => Some(2),   // ㄴ
        7 => Some(3),   // ㄷ
        8 => Some(5),   // ㄹ
        16 => Some(6),  // ㅁ
        17 => Some(7),  // ㅂ
        19 => Some(9),  // ㅅ
        20 => Some(10), // ㅆ
        21 => Some(11), // ㅇ
        22 => Some(12), // ㅈ
        23 => Some(14), // ㅊ
        24 => Some(15), // ㅋ
        25 => Some(16), // ㅌ
        26 => Some(17), // ㅍ
        27 => Some(18), // ㅎ
        _ => None,
    }
}

/// Combines two vowels into a compound Jungseong (e.g. ㅗ + ㅏ -> ㅘ).
fn combine_jungseong(first: u8, second: u8) -> Option<u8> {
    match (first, second) {
        (8, 0) => Some(9),   // ㅗ + ㅏ = ㅘ
        (8, 1) => Some(10),  // ㅗ + ㅐ = ㅙ
        (8, 20) => Some(11), // ㅗ + ㅣ = ㅚ
        (13, 4) => Some(14), // ㅜ + ㅓ = ㅝ
        (13, 5) => Some(15), // ㅜ + ㅔ = ㅞ
        (13, 20) => Some(16),// ㅜ + ㅣ = ㅟ
        (18, 20) => Some(19),// ㅡ + ㅣ = ㅢ
        _ => None,
    }
}

/// Decomposes a compound Jungseong back to its first vowel (for Backspace).
fn split_jungseong(jung: u8) -> Option<u8> {
    match jung {
        9 | 10 | 11 => Some(8),  // ㅘ/ㅙ/ㅚ -> ㅗ
        14 | 15 | 16 => Some(13),// ㅝ/ㅞ/ㅟ -> ㅜ
        19 => Some(18),          // ㅢ -> ㅡ
        _ => None,
    }
}

/// Combines a simple Jongseong with a second Choseong into a compound Jongseong (e.g. ㄹ + ㄱ -> ㄺ).
fn combine_jongseong(jong: u8, cho2: u8) -> Option<u8> {
    match (jong, cho2) {
        (1, 9) => Some(3),   // ㄱ + ㅅ = ㄳ
        (4, 12) => Some(5),  // ㄴ + ㅈ = ㄵ
        (4, 18) => Some(6),  // ㄴ + ㅎ = ㄶ
        (8, 0) => Some(9),   // ㄹ + ㄱ = ㄺ
        (8, 6) => Some(10),  // ㄹ + ㅁ = ㄻ
        (8, 7) => Some(11),  // ㄹ + ㅂ = ㄼ
        (8, 9) => Some(12),  // ㄹ + ㅅ = ㄽ
        (8, 16) => Some(13), // ㄹ + ㅌ = ㄾ
        (8, 17) => Some(14), // ㄹ + ㅍ = ㄿ
        (8, 18) => Some(15), // ㄹ + ㅎ = ㅀ
        (17, 9) => Some(18), // ㅂ + ㅅ = ㅄ
        _ => None,
    }
}

/// Splits a compound Jongseong into `(remaining_jongseong, trailing_choseong)`.
fn split_jongseong(jong: u8) -> Option<(u8, u8)> {
    match jong {
        3 => Some((1, 9)),   // ㄳ -> ㄱ, ㅅ
        5 => Some((4, 12)),  // ㄵ -> ㄴ, ㅈ
        6 => Some((4, 18)),  // ㄶ -> ㄴ, ㅎ
        9 => Some((8, 0)),   // ㄺ -> ㄹ, ㄱ
        10 => Some((8, 6)),  // ㄻ -> ㄹ, ㅁ
        11 => Some((8, 7)),  // ㄼ -> ㄹ, ㅂ
        12 => Some((8, 9)),  // ㄽ -> ㄹ, ㅅ
        13 => Some((8, 16)), // ㄾ -> ㄹ, ㅌ
        14 => Some((8, 17)), // ㄿ -> ㄹ, ㅍ
        15 => Some((8, 18)), // ㅀ -> ㄹ, ㅎ
        18 => Some((17, 9)), // ㅄ -> ㅂ, ㅅ
        _ => None,
    }
}

fn compose_hangul_syllable(cho: u8, jung: u8, jong: u8) -> char {
    let code = 0xAC00 + (((cho as u32) * 21) + (jung as u32)) * 28 + (jong as u32);
    char::from_u32(code).unwrap_or('\u{AC00}')
}

/// Deterministic Korean 2-Beolsik Hangul Jamo composition automaton.
#[derive(Debug, Clone, Default)]
pub struct HangulImeEngine {
    cho: Option<u8>,
    jung: Option<u8>,
    jong: Option<u8>,
}

impl HangulImeEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_composing(&self) -> bool {
        self.cho.is_some() || self.jung.is_some()
    }

    pub fn clear(&mut self) {
        self.cho = None;
        self.jung = None;
        self.jong = None;
    }

    /// Renders the current in-progress Hangul syllable or standalone Jamo.
    pub fn current_char(&self) -> Option<char> {
        match (self.cho, self.jung, self.jong) {
            (Some(c), Some(v), j) => Some(compose_hangul_syllable(c, v, j.unwrap_or(0))),
            (Some(c), None, _) => Some(CHOSEONG_COMPAT[c as usize]),
            (None, Some(v), _) => Some(JUNGSEONG_COMPAT[v as usize]),
            (None, None, _) => None,
        }
    }

    fn build_updated(&self, started: bool) -> ImeKeyOutcome {
        let s = self
            .current_char()
            .map(|c| c.to_string())
            .unwrap_or_default();
        let len = s.chars().count() as u32;
        ImeKeyOutcome::Updated {
            started,
            comp_str: s.clone(),
            comp_read_str: s,
            comp_attr: vec![ATTR_INPUT; len as usize],
            comp_clauses: if len > 0 { vec![0, len] } else { Vec::new() },
            cursor_pos: len,
            candidates: None,
            flags: GCS_COMPSTR | GCS_COMPREADSTR | GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS,
        }
    }

    pub fn handle_key(&mut self, vk: u8, mods: ModifierState) -> ImeKeyOutcome {
        if mods.ctrl || mods.alt {
            return ImeKeyOutcome::PassThrough;
        }
        let was_composing = self.is_composing();

        if vk == VK_ESCAPE {
            if was_composing {
                self.clear();
                return ImeKeyOutcome::Cancelled;
            }
            return ImeKeyOutcome::PassThrough;
        }

        if vk == VK_BACK {
            if !was_composing {
                return ImeKeyOutcome::PassThrough;
            }
            if let Some(j) = self.jong {
                if let Some((rem, _)) = split_jongseong(j) {
                    self.jong = Some(rem);
                } else {
                    self.jong = None;
                }
            } else if let Some(v) = self.jung {
                if let Some(base_v) = split_jungseong(v) {
                    self.jung = Some(base_v);
                } else {
                    self.jung = None;
                }
            } else {
                self.cho = None;
            }

            if !self.is_composing() {
                return ImeKeyOutcome::Cancelled;
            }
            return self.build_updated(false);
        }

        let Some(jamo) = vk_to_2beolsik(vk, mods.shift) else {
            // Non-Hangul key (Space, Enter, punctuation) commits any active syllable first.
            if was_composing {
                let committed = self
                    .current_char()
                    .map(|c| c.to_string())
                    .unwrap_or_default();
                self.clear();
                return ImeKeyOutcome::Committed {
                    result_str: committed.clone(),
                    result_read_str: committed,
                    remaining_comp: None,
                    ended: true,
                };
            }
            return ImeKeyOutcome::PassThrough;
        };

        match jamo {
            JamoInput::Consonant(c) => match (self.cho, self.jung, self.jong) {
                (None, None, _) => {
                    self.cho = Some(c);
                    self.build_updated(true)
                }
                (Some(_), None, _) => {
                    // Previous standalone consonant commits, new consonant starts composition.
                    let committed = self.current_char().unwrap().to_string();
                    self.cho = Some(c);
                    self.jung = None;
                    self.jong = None;
                    ImeKeyOutcome::Committed {
                        result_str: committed.clone(),
                        result_read_str: committed,
                        remaining_comp: self.current_char().map(|ch| ch.to_string()),
                        ended: false,
                    }
                }
                (None, Some(_), _) => {
                    // Previous standalone vowel commits, new consonant starts composition.
                    let committed = self.current_char().unwrap().to_string();
                    self.cho = Some(c);
                    self.jung = None;
                    self.jong = None;
                    ImeKeyOutcome::Committed {
                        result_str: committed.clone(),
                        result_read_str: committed,
                        remaining_comp: self.current_char().map(|ch| ch.to_string()),
                        ended: false,
                    }
                }
                (Some(_), Some(_), None) => {
                    if let Some(j) = choseong_to_jongseong(c) {
                        self.jong = Some(j);
                        self.build_updated(false)
                    } else {
                        // Consonant cannot be jongseong (ㄸ/ㅃ/ㅉ): commit and start new syllable.
                        let committed = self.current_char().unwrap().to_string();
                        self.cho = Some(c);
                        self.jung = None;
                        self.jong = None;
                        ImeKeyOutcome::Committed {
                            result_str: committed.clone(),
                            result_read_str: committed,
                            remaining_comp: self.current_char().map(|ch| ch.to_string()),
                            ended: false,
                        }
                    }
                }
                (Some(_), Some(_), Some(j)) => {
                    if let Some(comp_j) = combine_jongseong(j, c) {
                        self.jong = Some(comp_j);
                        self.build_updated(false)
                    } else {
                        let committed = self.current_char().unwrap().to_string();
                        self.cho = Some(c);
                        self.jung = None;
                        self.jong = None;
                        ImeKeyOutcome::Committed {
                            result_str: committed.clone(),
                            result_read_str: committed,
                            remaining_comp: self.current_char().map(|ch| ch.to_string()),
                            ended: false,
                        }
                    }
                }
            },
            JamoInput::Vowel(v) => match (self.cho, self.jung, self.jong) {
                (None, None, _) => {
                    self.jung = Some(v);
                    self.build_updated(true)
                }
                (Some(_), None, _) => {
                    self.jung = Some(v);
                    self.build_updated(false)
                }
                (None, Some(prev_v), _) => {
                    if let Some(comb) = combine_jungseong(prev_v, v) {
                        self.jung = Some(comb);
                        self.build_updated(false)
                    } else {
                        let committed = self.current_char().unwrap().to_string();
                        self.cho = None;
                        self.jung = Some(v);
                        self.jong = None;
                        ImeKeyOutcome::Committed {
                            result_str: committed.clone(),
                            result_read_str: committed,
                            remaining_comp: self.current_char().map(|ch| ch.to_string()),
                            ended: false,
                        }
                    }
                }
                (Some(_), Some(prev_v), None) => {
                    if let Some(comb) = combine_jungseong(prev_v, v) {
                        self.jung = Some(comb);
                        self.build_updated(false)
                    } else {
                        let committed = self.current_char().unwrap().to_string();
                        self.cho = None;
                        self.jung = Some(v);
                        self.jong = None;
                        ImeKeyOutcome::Committed {
                            result_str: committed.clone(),
                            result_read_str: committed,
                            remaining_comp: self.current_char().map(|ch| ch.to_string()),
                            ended: false,
                        }
                    }
                }
                (Some(prev_c), Some(prev_v), Some(prev_j)) => {
                    // Dokkaebibul (jongseong splitting): move trailing consonant to next choseong.
                    let (committed_char, next_cho) =
                        if let Some((rem_j, trail_cho)) = split_jongseong(prev_j) {
                            (compose_hangul_syllable(prev_c, prev_v, rem_j), trail_cho)
                        } else {
                            let trail_cho = jongseong_to_choseong(prev_j).unwrap_or(0);
                            (compose_hangul_syllable(prev_c, prev_v, 0), trail_cho)
                        };
                    self.cho = Some(next_cho);
                    self.jung = Some(v);
                    self.jong = None;
                    let committed = committed_char.to_string();
                    ImeKeyOutcome::Committed {
                        result_str: committed.clone(),
                        result_read_str: committed,
                        remaining_comp: self.current_char().map(|ch| ch.to_string()),
                        ended: false,
                    }
                }
            },
        }
    }
}

/// Active per-context IME composition engine variant.
#[derive(Debug, Clone)]
pub enum ActiveImeEngine {
    Japanese(RomajiImeEngine),
    Chinese(PinyinImeEngine),
    Korean(HangulImeEngine),
}

impl ActiveImeEngine {
    pub fn for_layout(kind: LayoutKind) -> Option<Self> {
        match kind {
            LayoutKind::Japanese => Some(Self::Japanese(RomajiImeEngine::new())),
            LayoutKind::ChineseSimplified => Some(Self::Chinese(PinyinImeEngine::new())),
            LayoutKind::Korean => Some(Self::Korean(HangulImeEngine::new())),
            _ => None,
        }
    }

    pub fn matches_layout(&self, kind: LayoutKind) -> bool {
        matches!(
            (self, kind),
            (Self::Japanese(_), LayoutKind::Japanese)
                | (Self::Chinese(_), LayoutKind::ChineseSimplified)
                | (Self::Korean(_), LayoutKind::Korean)
        )
    }

    pub fn handle_key(&mut self, vk: u8, mods: ModifierState, conversion_mode: u32) -> ImeKeyOutcome {
        match self {
            Self::Japanese(eng) => {
                eng.set_katakana_mode((conversion_mode & IME_CMODE_KATAKANA) != 0);
                eng.handle_key(vk, mods)
            }
            Self::Chinese(eng) => eng.handle_key(vk, mods),
            Self::Korean(eng) => eng.handle_key(vk, mods),
        }
    }

    pub fn clear(&mut self) {
        match self {
            Self::Japanese(eng) => eng.clear(),
            Self::Chinese(eng) => eng.clear(),
            Self::Korean(eng) => eng.clear(),
        }
    }
}

// ============================================================================
// IMM32 UTF-16LE Buffer Queries & C-ABI CANDIDATELIST Serialization
// ============================================================================

/// Win32 `ImmGetCompositionStringW(hIMC, dwIndex, lpBuf, dwBufLen)`.
///
/// - When `out_buf` is `None` (`dwBufLen == 0`), returns the required byte size (or integer
///   offset for `GCS_CURSORPOS` / `GCS_DELTASTART`).
/// - When `out_buf` is `Some(buf)`, writes UTF-16LE bytes (for string indices), attribute
///   bytes (for `GCS_COMPATTR`), or little-endian `u32` UTF-16 offsets (for `GCS_COMPCLAUSE`),
///   returning the number of bytes written.
pub fn imm_get_composition_string_w(
    imm: &ImmManager,
    himc: Himc,
    index: u32,
    out_buf: Option<&mut [u8]>,
) -> i32 {
    let Some(data) = imm.imm_get_composition_string(himc, index) else {
        return IMM_ERROR_GENERAL;
    };

    match data {
        CompositionData::CursorPos(v) | CompositionData::DeltaStart(v) => v as i32,
        CompositionData::Text(s) => {
            let mut bytes = Vec::with_capacity(s.len() * 2);
            for unit in s.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
            match out_buf {
                None => bytes.len() as i32,
                Some(buf) => {
                    let n = buf.len().min(bytes.len());
                    buf[..n].copy_from_slice(&bytes[..n]);
                    n as i32
                }
            }
        }
        CompositionData::Attributes(attrs) => match out_buf {
            None => attrs.len() as i32,
            Some(buf) => {
                let n = buf.len().min(attrs.len());
                buf[..n].copy_from_slice(&attrs[..n]);
                n as i32
            }
        },
        CompositionData::Clauses(clauses) => {
            let mut bytes = Vec::with_capacity(clauses.len() * 4);
            for c in clauses {
                bytes.extend_from_slice(&c.to_le_bytes());
            }
            match out_buf {
                None => bytes.len() as i32,
                Some(buf) => {
                    let n = buf.len().min(bytes.len());
                    buf[..n].copy_from_slice(&bytes[..n]);
                    n as i32
                }
            }
        }
    }
}

/// Serializes a `CandidateList` into the exact Win32 C-ABI `CANDIDATELIST` UTF-16LE wire format.
///
/// Layout:
/// - `0x00`: `dwSize: u32`
/// - `0x04`: `dwStyle: u32`
/// - `0x08`: `dwCount: u32`
/// - `0x0C`: `dwSelection: u32`
/// - `0x10`: `dwPageStart: u32`
/// - `0x14`: `dwPageSize: u32`
/// - `0x18`: `dwOffset: [u32; max(1, dwCount)]`
/// - string payload: NUL-terminated UTF-16LE candidate strings
pub fn serialize_candidate_list_w(list: &CandidateList) -> Vec<u8> {
    let count = list.candidates.len();
    let offset_slots = count.max(1);
    let header_size = 24 + offset_slots * 4;

    let mut offsets = Vec::with_capacity(offset_slots);
    let mut string_bytes = Vec::new();
    for cand in &list.candidates {
        offsets.push((header_size + string_bytes.len()) as u32);
        for unit in cand.encode_utf16() {
            string_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        string_bytes.extend_from_slice(&0u16.to_le_bytes());
    }
    if count == 0 {
        offsets.push(0);
    }

    let total_size = (header_size + string_bytes.len()) as u32;
    let mut out = Vec::with_capacity(total_size as usize);
    out.extend_from_slice(&total_size.to_le_bytes());
    out.extend_from_slice(&list.style.to_le_bytes());
    out.extend_from_slice(&(count as u32).to_le_bytes());
    out.extend_from_slice(&list.selection.to_le_bytes());
    out.extend_from_slice(&list.page_start.to_le_bytes());
    out.extend_from_slice(&list.page_size.to_le_bytes());
    for off in offsets {
        out.extend_from_slice(&off.to_le_bytes());
    }
    out.extend_from_slice(&string_bytes);
    out
}

/// Win32 `ImmGetCandidateListW(hIMC, deIndex, lpCandList, dwBufLen)`.
///
/// Returns the required byte size when `out_buf` is `None`, or bytes written when `Some`.
/// Returns `0` if `himc` or `list_index` is invalid.
pub fn imm_get_candidate_list_w(
    imm: &ImmManager,
    himc: Himc,
    list_index: usize,
    out_buf: Option<&mut [u8]>,
) -> u32 {
    let Some(list) = imm.imm_get_candidate_list(himc, list_index) else {
        return 0;
    };
    let wire = serialize_candidate_list_w(list);
    match out_buf {
        None => wire.len() as u32,
        Some(buf) => {
            if buf.len() < wire.len() {
                return 0;
            }
            buf[..wire.len()].copy_from_slice(&wire);
            wire.len() as u32
        }
    }
}

/// Decoded representation of a binary Win32 `CANDIDATELIST` buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCandidateListW {
    pub size: u32,
    pub style: u32,
    pub count: u32,
    pub selection: u32,
    pub page_start: u32,
    pub page_size: u32,
    pub candidates: Vec<String>,
}

/// Parses a Win32 binary `CANDIDATELIST` UTF-16LE buffer back into structured fields.
pub fn parse_candidate_list_w(buf: &[u8]) -> Option<ParsedCandidateListW> {
    if buf.len() < 28 {
        return None;
    }
    let read_u32 = |off: usize| -> Option<u32> {
        let slice = buf.get(off..off + 4)?;
        Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
    };
    let size = read_u32(0)?;
    let style = read_u32(4)?;
    let count = read_u32(8)?;
    let selection = read_u32(12)?;
    let page_start = read_u32(16)?;
    let page_size = read_u32(20)?;

    let mut candidates = Vec::with_capacity(count as usize);
    for i in 0..count as usize {
        let str_off = read_u32(24 + i * 4)? as usize;
        if str_off >= buf.len() {
            return None;
        }
        let mut units = Vec::new();
        let mut cur = str_off;
        while cur + 1 < buf.len() {
            let u = u16::from_le_bytes([buf[cur], buf[cur + 1]]);
            if u == 0 {
                break;
            }
            units.push(u);
            cur += 2;
        }
        candidates.push(String::from_utf16_lossy(&units));
    }

    Some(ParsedCandidateListW {
        size,
        style,
        count,
        selection,
        page_start,
        page_size,
        candidates,
    })
}

// ============================================================================
// Unified Win32 Keyboard Layout, Dead-Key & IME Pipeline
// ============================================================================

/// Bridges `KeyboardLayoutManager`, `LayoutKeyTranslator`, `ImmManager`, per-window IME
/// composition engines, hardware LED/AltGr state, and `WindowManager::translate_message`.
#[derive(Debug)]
pub struct KbdImePipeline {
    pub layouts: KeyboardLayoutManager,
    pub translator: LayoutKeyTranslator,
    pub imm: ImmManager,
    /// Hardware/Win32 keyboard LED indicator state (CapsLock, NumLock, ScrollLock, Kana).
    pub led_state: KeyboardLedState,
    /// Win32 `KLLF_ALTGR` physical vs synthetic `VK_LCONTROL` state tracker.
    pub altgr_state: AltGrState,
    /// When true, pressing Shift while CapsLock is active clears CapsLock (`KLF_SHIFTLOCK`).
    shift_cancels_caps_lock: bool,
    /// Per-HIMC active IME engine state.
    engines: BTreeMap<Himc, ActiveImeEngine>,
    /// Per-HIMC most recent composition attribute bytes (for CJK underline rendering).
    comp_attrs: BTreeMap<Himc, Vec<u8>>,
    /// Per-HIMC most recent composition clause boundaries (for CJK clause rendering).
    comp_clauses: BTreeMap<Himc, Vec<u32>>,
}

impl Default for KbdImePipeline {
    fn default() -> Self {
        Self::new()
    }
}

impl KbdImePipeline {
    pub fn new() -> Self {
        Self {
            layouts: KeyboardLayoutManager::new(),
            translator: LayoutKeyTranslator::new(),
            imm: ImmManager::new(),
            led_state: KeyboardLedState::default(),
            altgr_state: AltGrState::new(),
            shift_cancels_caps_lock: false,
            engines: BTreeMap::new(),
            comp_attrs: BTreeMap::new(),
            comp_clauses: BTreeMap::new(),
        }
    }

    // --- LED Indicator & AltGr Key-Event Management ---

    /// Returns the current CapsLock / NumLock / ScrollLock / Kana LED state.
    pub fn led_state(&self) -> KeyboardLedState {
        self.led_state
    }

    /// Configures whether pressing Shift cancels an active CapsLock state.
    pub fn set_shift_cancels_caps_lock(&mut self, enabled: bool) {
        self.shift_cancels_caps_lock = enabled;
    }

    /// Synchronizes `self.led_state` from an external 256-byte Win32 `lpKeyState` array.
    pub fn sync_leds_from_key_state(&mut self, key_state: &[u8; 256]) {
        self.led_state = KeyboardLedState::from_key_state(key_state);
    }

    /// Processes a physical key-down / key-up event, updating lock LEDs (`VK_CAPITAL`,
    /// `VK_NUMLOCK`, `VK_SCROLL`, `VK_KANA`) and Win32 AltGr synthetic `VK_LCONTROL`
    /// state in `key_state` according to the active thread HKL.
    pub fn process_key_event(
        &mut self,
        thread_id: u32,
        vk: u8,
        key_down: bool,
        is_repeat: bool,
        key_state: &mut [u8; 256],
    ) -> KeyboardLedState {
        let hkl = self.layouts.get_keyboard_layout(thread_id);
        let has_altgr = layout_info_from_hkl(hkl).has_altgr;

        self.led_state.toggle_key_event(
            vk,
            key_down,
            is_repeat,
            key_state,
            self.shift_cancels_caps_lock,
        );
        self.altgr_state
            .process_key_event(vk, key_down, has_altgr, key_state);
        self.led_state
    }

    // --- Per-thread HKL APIs ---

    pub fn load_keyboard_layout_w(
        &mut self,
        wm: Option<&mut WindowManager>,
        thread_id: u32,
        hwnd: u32,
        klid: &str,
        flags: u32,
    ) -> Option<u32> {
        self.layouts
            .load_keyboard_layout_w(wm, thread_id, hwnd, klid, flags)
    }

    pub fn unload_keyboard_layout(&mut self, hkl: u32) -> bool {
        self.layouts.unload_keyboard_layout(hkl)
    }

    pub fn activate_keyboard_layout(
        &mut self,
        wm: Option<&mut WindowManager>,
        thread_id: u32,
        hwnd: u32,
        hkl: u32,
        flags: u32,
    ) -> Option<u32> {
        let prev = self
            .layouts
            .activate_keyboard_layout(wm, thread_id, hwnd, hkl, flags)?;
        // Switching layouts resets any pending dead key.
        self.translator.clear_dead_key();
        Some(prev)
    }

    pub fn get_keyboard_layout(&self, thread_id: u32) -> u32 {
        self.layouts.get_keyboard_layout(thread_id)
    }

    pub fn get_keyboard_layout_list(&self, max_count: usize) -> (usize, Vec<u32>) {
        self.layouts.get_keyboard_layout_list(max_count)
    }

    pub fn get_keyboard_layout_name_w(&self, thread_id: u32) -> String {
        self.layouts.get_keyboard_layout_name_w(thread_id)
    }

    // --- ToUnicodeEx / MapVirtualKeyEx ---

    pub fn to_unicode_ex(
        &mut self,
        vk: u32,
        scan_code: u32,
        key_state: &[u8; 256],
        flags: u32,
        hkl: u32,
    ) -> ToUnicodeResult {
        self.translator
            .to_unicode_ex(vk, scan_code, key_state, flags, hkl)
    }

    // --- IMM32 Context & Buffer Query APIs ---

    pub fn imm_get_context(&mut self, hwnd: Hwnd) -> Option<Himc> {
        self.imm.imm_get_context(hwnd)
    }

    pub fn imm_release_context(&mut self, hwnd: Hwnd, himc: Himc) -> bool {
        self.imm.imm_release_context(hwnd, himc)
    }

    pub fn imm_set_open_status(&mut self, himc: Himc, open: bool) -> bool {
        if !open {
            if let Some(eng) = self.engines.get_mut(&himc) {
                eng.clear();
            }
        }
        self.imm.imm_set_open_status(himc, open)
    }

    pub fn imm_get_open_status(&self, himc: Himc) -> bool {
        self.imm.imm_get_open_status(himc)
    }

    pub fn imm_set_conversion_status(&mut self, himc: Himc, conversion: u32, sentence: u32) -> bool {
        self.imm.imm_set_conversion_status(himc, conversion, sentence)
    }

    pub fn imm_get_composition_string_w(
        &self,
        himc: Himc,
        index: u32,
        out_buf: Option<&mut [u8]>,
    ) -> i32 {
        imm_get_composition_string_w(&self.imm, himc, index, out_buf)
    }

    pub fn imm_get_candidate_list_w(
        &self,
        himc: Himc,
        list_index: usize,
        out_buf: Option<&mut [u8]>,
    ) -> u32 {
        imm_get_candidate_list_w(&self.imm, himc, list_index, out_buf)
    }

    pub fn imm_set_composition_window(&mut self, himc: Himc, form: CompositionForm) -> bool {
        self.imm.imm_set_composition_window(himc, form)
    }

    pub fn imm_get_composition_window(&self, himc: Himc) -> Option<CompositionForm> {
        self.imm.imm_get_composition_window(himc)
    }

    /// Computes the screen-clamped CJK composition bar and candidate popup layout for `himc`.
    pub fn compute_ime_popup_layout(
        &self,
        himc: Himc,
        thread_id: u32,
        viewport_w: i32,
        viewport_h: i32,
    ) -> ImePopupLayout {
        compute_ime_popup_layout(self, himc, thread_id, viewport_w, viewport_h)
    }

    /// Renders the CJK composition bar and candidate popup into an ARGB32 pixel surface.
    pub fn render_ime_popup(
        &self,
        himc: Himc,
        thread_id: u32,
        viewport_w: i32,
        viewport_h: i32,
        palette: &ImePopupPalette,
    ) -> ImePopupSurface {
        let layout = self.compute_ime_popup_layout(himc, thread_id, viewport_w, viewport_h);
        render_ime_popup(&layout, palette)
    }

    /// Handles a mouse click at `(x, y)` against the active CJK IME candidate popup,
    /// committing a clicked candidate row or turning candidate pages and posting the
    /// resulting Win32 IME/character messages to `wm`.
    pub fn handle_ime_popup_click(
        &mut self,
        wm: &mut WindowManager,
        thread_id: u32,
        hwnd: u32,
        himc: Himc,
        x: i32,
        y: i32,
        viewport_w: i32,
        viewport_h: i32,
    ) -> Vec<Msg> {
        let layout = self.compute_ime_popup_layout(himc, thread_id, viewport_w, viewport_h);
        let hit = hit_test_ime_popup(&layout, x, y);
        let synthetic_msg = Msg {
            hwnd,
            message: WM_KEYDOWN,
            wparam: 0,
            lparam: 1,
            time: 0,
            ..Msg::default()
        };
        let none = ModifierState::default();
        let conv_mode = self
            .imm
            .context(himc)
            .map(|c| c.conversion_mode)
            .unwrap_or(IME_CMODE_NATIVE);

        match hit {
            ImePopupHit::CandidateRow(global_idx) => {
                let page_start = self
                    .imm
                    .imm_get_candidate_list(himc, 0)
                    .map(|cl| cl.page_start as usize)
                    .unwrap_or(0);
                let offset = global_idx.saturating_sub(page_start);
                if offset < 9 {
                    let vk = VK_1 + offset as u8;
                    if let Some(eng) = self.engines.get_mut(&himc) {
                        let outcome = eng.handle_key(vk, none, conv_mode);
                        if !matches!(outcome, ImeKeyOutcome::PassThrough) {
                            return self.apply_ime_outcome(wm, &synthetic_msg, himc, outcome);
                        }
                    }
                }
                Vec::new()
            }
            ImePopupHit::NextPage => {
                if let Some(eng) = self.engines.get_mut(&himc) {
                    let outcome = eng.handle_key(VK_NEXT, none, conv_mode);
                    if !matches!(outcome, ImeKeyOutcome::PassThrough) {
                        return self.apply_ime_outcome(wm, &synthetic_msg, himc, outcome);
                    }
                }
                Vec::new()
            }
            ImePopupHit::PrevPage => {
                if let Some(eng) = self.engines.get_mut(&himc) {
                    let outcome = eng.handle_key(VK_PRIOR, none, conv_mode);
                    if !matches!(outcome, ImeKeyOutcome::PassThrough) {
                        return self.apply_ime_outcome(wm, &synthetic_msg, himc, outcome);
                    }
                }
                Vec::new()
            }
            ImePopupHit::CompBar | ImePopupHit::None => Vec::new(),
        }
    }

    /// Full Win32 `TranslateMessage` wired with multi-layout `ToUnicodeEx`, dead-key
    /// `WM_DEADCHAR`/`WM_SYSDEADCHAR` dispatch, and live `ImmManager` IME composition
    /// (`WM_IME_STARTCOMPOSITION`, `WM_IME_COMPOSITION`, `WM_IME_NOTIFY`,
    /// `WM_IME_ENDCOMPOSITION`, `WM_CHAR`).
    ///
    /// Posts all generated messages to `wm` and returns them in emission order.
    pub fn translate_message(
        &mut self,
        wm: &mut WindowManager,
        thread_id: u32,
        msg: &Msg,
        key_state: &[u8; 256],
    ) -> Vec<Msg> {
        let is_sys = match msg.message {
            WM_KEYDOWN => false,
            WM_SYSKEYDOWN => true,
            _ => return Vec::new(),
        };

        let vk = (msg.wparam & 0xFF) as u8;
        let scan_code = ((msg.lparam >> 16) & 0xFF) as u32;
        let hkl = self.layouts.get_keyboard_layout(thread_id);
        let layout_info = layout_info_from_hkl(hkl);
        let mods = ModifierState::from_key_state(key_state);

        // Route through IME when active layout is an IME layout, message is WM_KEYDOWN,
        // and the window has an open HIMC in native conversion mode.
        if !is_sys && layout_info.is_ime && msg.hwnd != 0 {
            if let Some(himc) = self.imm.imm_get_context(msg.hwnd as Hwnd) {
                let (is_open, conv_mode) = self
                    .imm
                    .context(himc)
                    .map(|c| (c.open, c.conversion_mode))
                    .unwrap_or((false, IME_CMODE_ALPHANUMERIC));
                self.imm.imm_release_context(msg.hwnd as Hwnd, himc);

                if is_open && (conv_mode & IME_CMODE_NATIVE) != 0 {
                    let needs_engine = self
                        .engines
                        .get(&himc)
                        .map(|e| !e.matches_layout(layout_info.kind))
                        .unwrap_or(true);
                    if needs_engine {
                        if let Some(eng) = ActiveImeEngine::for_layout(layout_info.kind) {
                            self.engines.insert(himc, eng);
                        }
                    }

                    if let Some(eng) = self.engines.get_mut(&himc) {
                        let outcome = eng.handle_key(vk, mods, conv_mode);
                        if !matches!(outcome, ImeKeyOutcome::PassThrough) {
                            return self.apply_ime_outcome(wm, msg, himc, outcome);
                        }
                    }
                }
            }
        }

        // Standard keyboard layout + dead-key translation.
        let result = self
            .translator
            .to_unicode_ex(vk as u32, scan_code, key_state, 0, hkl);
        let mut emitted = Vec::new();
        // On Win32, AltGr on an AltGr-capable layout always emits WM_CHAR/WM_DEADCHAR,
        // never WM_SYSCHAR/WM_SYSDEADCHAR (so menu mnemonics are not triggered).
        let effective_sys = is_sys && !(mods.is_altgr() && layout_info.has_altgr);

        match result {
            ToUnicodeResult::None => {}
            ToUnicodeResult::DeadKey(dead_ch) => {
                let dead_msg_id = if effective_sys { WM_SYSDEADCHAR } else { WM_DEADCHAR };
                let out = Msg {
                    hwnd: msg.hwnd,
                    message: dead_msg_id,
                    wparam: dead_ch as usize,
                    lparam: msg.lparam,
                    time: msg.time,
                    pt: msg.pt,
                };
                wm.post_message(out.hwnd, out.message, out.wparam, out.lparam);
                emitted.push(out);
            }
            ToUnicodeResult::Chars(text) => {
                let char_msg_id = if effective_sys { WM_SYSCHAR } else { WM_CHAR };
                for unit in text.encode_utf16() {
                    let out = Msg {
                        hwnd: msg.hwnd,
                        message: char_msg_id,
                        wparam: unit as usize,
                        lparam: msg.lparam,
                        time: msg.time,
                        pt: msg.pt,
                    };
                    wm.post_message(out.hwnd, out.message, out.wparam, out.lparam);
                    emitted.push(out);
                }
            }
        }

        emitted
    }

    fn apply_ime_outcome(
        &mut self,
        wm: &mut WindowManager,
        src_msg: &Msg,
        himc: Himc,
        outcome: ImeKeyOutcome,
    ) -> Vec<Msg> {
        let mut emitted = Vec::new();
        let hwnd = src_msg.hwnd;

        let mut emit = |message: u32, wparam: usize, lparam: isize| {
            let m = Msg {
                hwnd,
                message,
                wparam,
                lparam,
                time: src_msg.time,
                pt: src_msg.pt,
            };
            wm.post_message(m.hwnd, m.message, m.wparam, m.lparam);
            emitted.push(m);
        };

        match outcome {
            ImeKeyOutcome::PassThrough => {}
            ImeKeyOutcome::Updated {
                started,
                comp_str,
                comp_read_str,
                comp_attr,
                comp_clauses,
                cursor_pos,
                candidates,
                flags,
            } => {
                let was_cand_visible = self
                    .imm
                    .imm_get_candidate_list(himc, 0)
                    .map(|l| l.visible)
                    .unwrap_or(false);

                self.comp_attrs.insert(himc, comp_attr.clone());
                self.comp_clauses.insert(himc, comp_clauses);

                self.imm.imm_set_composition_string(
                    himc,
                    GCS_COMPSTR | GCS_COMPREADSTR,
                    Some(&comp_str),
                    Some(&comp_read_str),
                );
                self.imm.imm_set_cursor_pos(himc, cursor_pos);

                // If attrs indicate converted target, reflect that in ImmManager
                if comp_attr.iter().any(|&a| a == ATTR_TARGET_CONVERTED || a == ATTR_CONVERTED) {
                    if let Some(cl) = candidates.as_ref() {
                        self.imm.imm_set_candidate_list(himc, 0, cl.clone());
                    }
                } else if let Some(cl) = candidates.as_ref() {
                    self.imm.imm_set_candidate_list(himc, 0, cl.clone());
                } else if was_cand_visible {
                    self.imm
                        .imm_set_candidate_list(himc, 0, CandidateList::default());
                }

                // Drain ImmManager internal events so they stay synchronized
                let _ = self.imm.drain_events();

                if started {
                    emit(WM_IME_STARTCOMPOSITION, 0, 0);
                }
                emit(WM_IME_COMPOSITION, 0, flags as isize);

                if candidates.is_some() {
                    if !was_cand_visible {
                        emit(WM_IME_NOTIFY, IMN_OPENCANDIDATE as usize, 1);
                    }
                    emit(WM_IME_NOTIFY, IMN_CHANGECANDIDATE as usize, 1);
                } else if was_cand_visible {
                    emit(WM_IME_NOTIFY, IMN_CLOSECANDIDATE as usize, 1);
                }
            }
            ImeKeyOutcome::Committed {
                result_str,
                result_read_str,
                remaining_comp,
                ended,
            } => {
                let was_cand_visible = self
                    .imm
                    .imm_get_candidate_list(himc, 0)
                    .map(|l| l.visible)
                    .unwrap_or(false);

                self.imm.imm_set_composition_string(
                    himc,
                    GCS_RESULTSTR | GCS_RESULTREADSTR,
                    Some(&result_str),
                    Some(&result_read_str),
                );

                if ended {
                    self.comp_attrs.remove(&himc);
                    self.comp_clauses.remove(&himc);
                    self.imm
                        .imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_COMPLETE, 0);
                    // Preserve result_str for ImmGetCompositionStringW(GCS_RESULTSTR) queries
                    self.imm.imm_set_composition_string(
                        himc,
                        GCS_RESULTSTR | GCS_RESULTREADSTR,
                        Some(&result_str),
                        Some(&result_read_str),
                    );
                } else if let Some(rem) = remaining_comp.as_deref() {
                    let rem_len = rem.chars().count();
                    self.comp_attrs.insert(himc, vec![ATTR_INPUT; rem_len]);
                    self.comp_clauses
                        .insert(himc, if rem_len > 0 { vec![0, rem_len as u32] } else { Vec::new() });
                    self.imm.imm_set_composition_string(
                        himc,
                        GCS_COMPSTR | GCS_COMPREADSTR,
                        Some(rem),
                        Some(rem),
                    );
                }
                let _ = self.imm.drain_events();

                if was_cand_visible {
                    emit(WM_IME_NOTIFY, IMN_CLOSECANDIDATE as usize, 1);
                }
                let mut lparam = GCS_RESULTSTR | GCS_RESULTREADSTR;
                if remaining_comp.is_some() {
                    lparam |= GCS_COMPSTR | GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS;
                }
                emit(WM_IME_COMPOSITION, 0, lparam as isize);
                if ended {
                    emit(WM_IME_ENDCOMPOSITION, 0, 0);
                }
                for unit in result_str.encode_utf16() {
                    emit(WM_CHAR, unit as usize, src_msg.lparam);
                }
            }
            ImeKeyOutcome::Cancelled => {
                self.comp_attrs.remove(&himc);
                self.comp_clauses.remove(&himc);
                let was_cand_visible = self
                    .imm
                    .imm_get_candidate_list(himc, 0)
                    .map(|l| l.visible)
                    .unwrap_or(false);
                self.imm
                    .imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_CANCEL, 0);
                let _ = self.imm.drain_events();
                if was_cand_visible {
                    emit(WM_IME_NOTIFY, IMN_CLOSECANDIDATE as usize, 1);
                }
                emit(WM_IME_ENDCOMPOSITION, 0, 0);
            }
        }

        emitted
    }
}

// ============================================================================
// CJK Composition Bar & Candidate Popup Layout, Hit-Testing, and ARGB32 Renderer
// ============================================================================

/// Visual underline style for an IME composition clause (`ATTR_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImeUnderlineStyle {
    /// Dotted 1px underline for unconverted input (`ATTR_INPUT`).
    Dotted,
    /// Thin 1px solid underline for converted non-target clauses (`ATTR_CONVERTED`).
    ThinSolid,
    /// Thick 2px solid underline for the active target conversion clause (`ATTR_TARGET_CONVERTED`).
    ThickSolid,
}

/// A single styled clause span within the active composition string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImeClauseSpan {
    pub start_char: usize,
    pub end_char: usize,
    pub underline: ImeUnderlineStyle,
    pub selected: bool,
}

/// Screen-space rectangle for IME popup elements.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImePopupRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl ImePopupRect {
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x
            && px < self.x.saturating_add(self.width)
            && py >= self.y
            && py < self.y.saturating_add(self.height)
    }

    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.width)
    }

    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.height)
    }
}

/// Layout geometry for a single visible row in the IME candidate popup window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImeCandidateRowLayout {
    /// Zero-based index into the full candidate list.
    pub index: usize,
    /// 1-based hotkey digit displayed beside the candidate (`1`..=`9`).
    pub display_number: u32,
    pub text: String,
    pub rect: ImePopupRect,
    pub selected: bool,
}

/// Computed screen-clamped geometry for the CJK composition bar and candidate popup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImePopupLayout {
    pub visible: bool,
    pub comp_rect: ImePopupRect,
    pub comp_text: String,
    pub reading_text: String,
    pub cursor_pos: u32,
    pub clauses: Vec<ImeClauseSpan>,
    pub cand_rect: Option<ImePopupRect>,
    pub candidate_rows: Vec<ImeCandidateRowLayout>,
    pub page_index: u32,
    pub page_count: u32,
    pub prev_page_rect: Option<ImePopupRect>,
    pub next_page_rect: Option<ImePopupRect>,
    pub mode_badge: &'static str,
}

/// Result of hit-testing a pointer coordinate against an `ImePopupLayout`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImePopupHit {
    None,
    CompBar,
    /// Global candidate index into `CandidateList::candidates`.
    CandidateRow(usize),
    PrevPage,
    NextPage,
}

/// Color palette (ARGB32 `0xAARRGGBB`) for rendering the Win32 IME popup windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImePopupPalette {
    pub bg: u32,
    pub border: u32,
    pub shadow: u32,
    pub badge_bg: u32,
    pub badge_fg: u32,
    pub text: u32,
    pub reading_text: u32,
    pub caret: u32,
    pub underline_input: u32,
    pub underline_converted: u32,
    pub underline_target: u32,
    pub selected_bg: u32,
    pub selected_fg: u32,
    pub number_fg: u32,
    pub footer_bg: u32,
    pub footer_fg: u32,
}

impl Default for ImePopupPalette {
    fn default() -> Self {
        Self {
            bg: 0xFFFF_FFFF,
            border: 0xFF7F_9DB9,
            shadow: 0xFFA0_A0A0,
            badge_bg: 0xFF31_6AC5,
            badge_fg: 0xFFFF_FFFF,
            text: 0xFF00_0000,
            reading_text: 0xFF66_6666,
            caret: 0xFF00_0000,
            underline_input: 0xFF40_4040,
            underline_converted: 0xFF31_6AC5,
            underline_target: 0xFF00_0080,
            selected_bg: 0xFF31_6AC5,
            selected_fg: 0xFFFF_FFFF,
            number_fg: 0xFF55_5555,
            footer_bg: 0xFFF0_F0F0,
            footer_fg: 0xFF33_3333,
        }
    }
}

/// Rendered ARGB32 (`0xAARRGGBB`) surface for an IME composition/candidate popup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImePopupSurface {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u32>,
}

impl ImePopupSurface {
    pub fn new(origin_x: i32, origin_y: i32, width: u32, height: u32, clear_color: u32) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            origin_x,
            origin_y,
            width,
            height,
            pixels: vec![clear_color; len],
        }
    }

    pub fn pixel(&self, x: u32, y: u32) -> Option<u32> {
        if x >= self.width || y >= self.height {
            return None;
        }
        self.pixels
            .get((y as usize) * (self.width as usize) + (x as usize))
            .copied()
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: u32) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        if let Some(slot) = self.pixels.get_mut(idx) {
            *slot = color;
        }
    }

    pub fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: u32) {
        if w <= 0 || h <= 0 {
            return;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = x.saturating_add(w).min(self.width as i32);
        let y1 = y.saturating_add(h).min(self.height as i32);
        for py in y0..y1 {
            let row = (py as usize) * (self.width as usize);
            for px in x0..x1 {
                self.pixels[row + px as usize] = color;
            }
        }
    }

    pub fn draw_rect_border(&mut self, x: i32, y: i32, w: i32, h: i32, color: u32) {
        if w <= 0 || h <= 0 {
            return;
        }
        self.fill_rect(x, y, w, 1, color);
        self.fill_rect(x, y + h - 1, w, 1, color);
        self.fill_rect(x, y, 1, h, color);
        self.fill_rect(x + w - 1, y, 1, h, color);
    }

    pub fn draw_dotted_hline(&mut self, x: i32, y: i32, w: i32, color: u32) {
        for dx in (0..w).step_by(2) {
            self.set_pixel(x + dx, y, color);
        }
    }
}

fn char_display_width_px(ch: char) -> i32 {
    if ch.is_ascii() {
        7
    } else {
        13
    }
}

fn text_display_width_px(s: &str) -> i32 {
    s.chars().map(char_display_width_px).sum()
}

fn mode_badge_for_layout(kind: LayoutKind, conversion_mode: u32) -> &'static str {
    if (conversion_mode & IME_CMODE_NATIVE) == 0 {
        return "A";
    }
    match kind {
        LayoutKind::Japanese => {
            if (conversion_mode & IME_CMODE_KATAKANA) != 0 {
                "ア"
            } else {
                "あ"
            }
        }
        LayoutKind::ChineseSimplified => "中",
        LayoutKind::Korean => "한",
        _ => "A",
    }
}

fn build_clause_spans(comp_len: usize, attrs: &[u8], clauses: &[u32]) -> Vec<ImeClauseSpan> {
    if comp_len == 0 {
        return Vec::new();
    }
    let style_for = |attr: u8| -> (ImeUnderlineStyle, bool) {
        match attr {
            ATTR_TARGET_CONVERTED => (ImeUnderlineStyle::ThickSolid, true),
            ATTR_CONVERTED => (ImeUnderlineStyle::ThinSolid, false),
            _ => (ImeUnderlineStyle::Dotted, false),
        }
    };

    if clauses.len() >= 2 {
        let mut out = Vec::new();
        for pair in clauses.windows(2) {
            let start = (pair[0] as usize).min(comp_len);
            let end = (pair[1] as usize).min(comp_len);
            if end > start {
                let attr = attrs.get(start).copied().unwrap_or(ATTR_INPUT);
                let (underline, selected) = style_for(attr);
                out.push(ImeClauseSpan {
                    start_char: start,
                    end_char: end,
                    underline,
                    selected,
                });
            }
        }
        if !out.is_empty() {
            return out;
        }
    }

    let attr = attrs.first().copied().unwrap_or(ATTR_INPUT);
    let (underline, selected) = style_for(attr);
    vec![ImeClauseSpan {
        start_char: 0,
        end_char: comp_len,
        underline,
        selected,
    }]
}

/// Computes the screen-clamped CJK composition bar and candidate popup layout for `himc`.
pub fn compute_ime_popup_layout(
    pipeline: &KbdImePipeline,
    himc: Himc,
    thread_id: u32,
    viewport_w: i32,
    viewport_h: i32,
) -> ImePopupLayout {
    let vp_w = viewport_w.max(120);
    let vp_h = viewport_h.max(80);
    let hkl = pipeline.get_keyboard_layout(thread_id);
    let layout_kind = layout_info_from_hkl(hkl).kind;

    let Some(ctx) = pipeline.imm.context(himc) else {
        return ImePopupLayout {
            visible: false,
            comp_rect: ImePopupRect::default(),
            comp_text: String::new(),
            reading_text: String::new(),
            cursor_pos: 0,
            clauses: Vec::new(),
            cand_rect: None,
            candidate_rows: Vec::new(),
            page_index: 0,
            page_count: 0,
            prev_page_rect: None,
            next_page_rect: None,
            mode_badge: "A",
        };
    };

    let mode_badge = mode_badge_for_layout(layout_kind, ctx.conversion_mode);
    let comp_text = ctx.comp_str.clone();
    let reading_text = ctx.comp_read_str.clone();
    if !ctx.composing || comp_text.is_empty() {
        return ImePopupLayout {
            visible: false,
            comp_rect: ImePopupRect::default(),
            comp_text: String::new(),
            reading_text: String::new(),
            cursor_pos: 0,
            clauses: Vec::new(),
            cand_rect: None,
            candidate_rows: Vec::new(),
            page_index: 0,
            page_count: 0,
            prev_page_rect: None,
            next_page_rect: None,
            mode_badge,
        };
    }

    let badge_w = 22;
    let pad_x = 6;
    let comp_h = 24;
    let comp_w = (badge_w + pad_x * 2 + text_display_width_px(&comp_text) + 12)
        .max(76)
        .min(vp_w);

    let anchor_x = ctx.composition_form.current_pos.x.max(0);
    let anchor_y = ctx.composition_form.current_pos.y.max(0);
    let comp_x = anchor_x.min((vp_w - comp_w).max(0));
    let comp_y = anchor_y.min((vp_h - comp_h).max(0));
    let comp_rect = ImePopupRect {
        x: comp_x,
        y: comp_y,
        width: comp_w,
        height: comp_h,
    };

    let comp_char_len = comp_text.chars().count();
    let attrs = pipeline
        .comp_attrs
        .get(&himc)
        .map(Vec::as_slice)
        .unwrap_or(&ctx.comp_attr);
    let clauses_raw = pipeline
        .comp_clauses
        .get(&himc)
        .map(Vec::as_slice)
        .unwrap_or(&ctx.comp_clauses);
    let clauses = build_clause_spans(comp_char_len, attrs, clauses_raw);

    let mut cand_rect = None;
    let mut candidate_rows = Vec::new();
    let mut page_index = 0u32;
    let mut page_count = 0u32;
    let mut prev_page_rect = None;
    let mut next_page_rect = None;

    if let Some(cl) = ctx.candidate_lists.first() {
        if cl.visible && !cl.candidates.is_empty() {
            let page_size = cl.page_size.max(1) as usize;
            let total = cl.candidates.len();
            let page_start = (cl.page_start as usize).min(total.saturating_sub(1));
            let page_end = (page_start + page_size).min(total);
            let page_slice = &cl.candidates[page_start..page_end];

            page_index = (page_start / page_size) as u32;
            page_count = total.div_ceil(page_size) as u32;

            let row_h = 20;
            let footer_h = 18;
            let border = 2;
            let max_text_w = page_slice
                .iter()
                .map(|s| text_display_width_px(s))
                .max()
                .unwrap_or(24);
            let cand_w = (24 + max_text_w + 16).max(116).min(vp_w);
            let cand_h = border * 2 + (page_slice.len() as i32) * row_h + footer_h;

            let cand_x = comp_x.min((vp_w - cand_w).max(0));
            // Place below composition bar unless it would overflow the bottom edge; flip above if needed.
            let below_y = comp_rect.bottom() + 2;
            let cand_y = if below_y + cand_h <= vp_h {
                below_y
            } else {
                (comp_rect.y - cand_h - 2).max(0)
            };

            let crect = ImePopupRect {
                x: cand_x,
                y: cand_y,
                width: cand_w,
                height: cand_h,
            };

            for (offset, text) in page_slice.iter().enumerate() {
                let global_idx = page_start + offset;
                candidate_rows.push(ImeCandidateRowLayout {
                    index: global_idx,
                    display_number: (offset + 1) as u32,
                    text: text.clone(),
                    rect: ImePopupRect {
                        x: cand_x + border,
                        y: cand_y + border + (offset as i32) * row_h,
                        width: cand_w - border * 2,
                        height: row_h,
                    },
                    selected: global_idx == cl.selection as usize,
                });
            }

            let footer_y = cand_y + cand_h - border - footer_h;
            prev_page_rect = Some(ImePopupRect {
                x: cand_x + border + 2,
                y: footer_y + 1,
                width: 18,
                height: footer_h - 2,
            });
            next_page_rect = Some(ImePopupRect {
                x: cand_x + cand_w - border - 20,
                y: footer_y + 1,
                width: 18,
                height: footer_h - 2,
            });
            cand_rect = Some(crect);
        }
    }

    ImePopupLayout {
        visible: true,
        comp_rect,
        comp_text,
        reading_text,
        cursor_pos: ctx.cursor_pos.min(comp_char_len as u32),
        clauses,
        cand_rect,
        candidate_rows,
        page_index,
        page_count,
        prev_page_rect,
        next_page_rect,
        mode_badge,
    }
}

/// Hit-tests a screen-space `(x, y)` coordinate against an `ImePopupLayout`.
pub fn hit_test_ime_popup(layout: &ImePopupLayout, x: i32, y: i32) -> ImePopupHit {
    if !layout.visible {
        return ImePopupHit::None;
    }
    if let Some(prev) = layout.prev_page_rect {
        if prev.contains(x, y) {
            return ImePopupHit::PrevPage;
        }
    }
    if let Some(next) = layout.next_page_rect {
        if next.contains(x, y) {
            return ImePopupHit::NextPage;
        }
    }
    for row in &layout.candidate_rows {
        if row.rect.contains(x, y) {
            return ImePopupHit::CandidateRow(row.index);
        }
    }
    if layout.comp_rect.contains(x, y) {
        return ImePopupHit::CompBar;
    }
    ImePopupHit::None
}

/// Renders IME popup text into an ARGB32 (`0xAARRGGBB`) `ImePopupSurface` via
/// `crate::ported::text_render::draw_text_rgba32` (host TrueType when registered,
/// shared fallback otherwise).
fn draw_ime_text(surface: &mut ImePopupSurface, x: i32, y: i32, text: &str, color: u32) {
    let alpha = ((color >> 24) & 0xFF) as u8;
    if text.is_empty() || surface.width == 0 || surface.height == 0 || alpha == 0 {
        return;
    }

    let surf_w = surface.width as i32;
    let surf_h = surface.height as i32;
    if x >= surf_w {
        return;
    }

    let style = crate::ported::text_render::TextStyle::regular(11.0);
    let text_w = crate::ported::text_render::measure_text_px(text, style).max(1);
    let band_x0 = (x - 2).clamp(0, surf_w);
    let band_x1 = (x + text_w + 4).clamp(band_x0, surf_w);
    let band_y0 = (y - 3).clamp(0, surf_h);
    let band_y1 = (y + 18).clamp(band_y0, surf_h);
    let local_w = (band_x1 - band_x0) as usize;
    let local_h = (band_y1 - band_y0) as usize;
    if local_w == 0 || local_h == 0 {
        return;
    }

    let stride = surface.width as usize;
    let mut rgba_band = vec![0u8; local_w * local_h * 4];
    for ly in 0..local_h {
        let fy = (band_y0 as usize) + ly;
        let row_src = fy * stride;
        let row_dst = ly * local_w * 4;
        for lx in 0..local_w {
            let fx = (band_x0 as usize) + lx;
            let px = surface.pixels.get(row_src + fx).copied().unwrap_or(0);
            let off = row_dst + lx * 4;
            rgba_band[off] = ((px >> 16) & 0xFF) as u8;
            rgba_band[off + 1] = ((px >> 8) & 0xFF) as u8;
            rgba_band[off + 2] = (px & 0xFF) as u8;
            rgba_band[off + 3] = ((px >> 24) & 0xFF) as u8;
        }
    }

    let fg = [
        ((color >> 16) & 0xFF) as u8,
        ((color >> 8) & 0xFF) as u8,
        (color & 0xFF) as u8,
        alpha,
    ];
    crate::ported::text_render::draw_text_rgba32(
        &mut rgba_band,
        local_w,
        x - band_x0,
        y - band_y0,
        text,
        fg,
        style,
        (surf_w - band_x0).max(0),
    );

    for ly in 0..local_h {
        let fy = (band_y0 as usize) + ly;
        let row_dst = fy * stride;
        let row_src = ly * local_w * 4;
        for lx in 0..local_w {
            let fx = (band_x0 as usize) + lx;
            if let Some(slot) = surface.pixels.get_mut(row_dst + fx) {
                let off = row_src + lx * 4;
                let r = rgba_band[off] as u32;
                let g = rgba_band[off + 1] as u32;
                let b = rgba_band[off + 2] as u32;
                let a = rgba_band[off + 3] as u32;
                *slot = (a << 24) | (r << 16) | (g << 8) | b;
            }
        }
    }
}

/// Renders the CJK composition bar and candidate popup into an ARGB32 `ImePopupSurface`.
pub fn render_ime_popup(layout: &ImePopupLayout, palette: &ImePopupPalette) -> ImePopupSurface {
    if !layout.visible {
        return ImePopupSurface::new(0, 0, 0, 0, 0);
    }

    let mut min_x = layout.comp_rect.x;
    let mut min_y = layout.comp_rect.y;
    let mut max_x = layout.comp_rect.right();
    let mut max_y = layout.comp_rect.bottom();

    if let Some(cr) = layout.cand_rect {
        min_x = min_x.min(cr.x);
        min_y = min_y.min(cr.y);
        max_x = max_x.max(cr.right());
        max_y = max_y.max(cr.bottom());
    }

    let surf_w = (max_x - min_x).max(1) as u32;
    let surf_h = (max_y - min_y).max(1) as u32;
    let mut surface = ImePopupSurface::new(min_x, min_y, surf_w, surf_h, 0x0000_0000);

    // 1. Render composition bar
    let cx = layout.comp_rect.x - min_x;
    let cy = layout.comp_rect.y - min_y;
    let cw = layout.comp_rect.width;
    let ch = layout.comp_rect.height;

    surface.fill_rect(cx, cy, cw, ch, palette.bg);
    surface.draw_rect_border(cx, cy, cw, ch, palette.border);

    // Mode badge on the left edge ("あ", "ア", "中", "한", "A")
    surface.fill_rect(cx + 1, cy + 1, 20, ch - 2, palette.badge_bg);
    draw_ime_text(&mut surface, cx + 4, cy + 5, layout.mode_badge, palette.badge_fg);

    // Composition text + clause underlines + caret
    let text_x0 = cx + 25;
    let text_y = cy + 5;
    let chars: Vec<char> = layout.comp_text.chars().collect();
    let mut char_x_offsets = Vec::with_capacity(chars.len() + 1);
    let mut cur_x = text_x0;
    for &c in &chars {
        char_x_offsets.push(cur_x);
        cur_x += char_display_width_px(c);
    }
    char_x_offsets.push(cur_x);

    draw_ime_text(&mut surface, text_x0, text_y, &layout.comp_text, palette.text);

    for span in &layout.clauses {
        let sx = char_x_offsets.get(span.start_char).copied().unwrap_or(text_x0);
        let ex = char_x_offsets.get(span.end_char).copied().unwrap_or(cur_x);
        let uw = (ex - sx).max(1);
        let uy = cy + ch - 4;
        match span.underline {
            ImeUnderlineStyle::Dotted => {
                surface.draw_dotted_hline(sx, uy, uw, palette.underline_input);
            }
            ImeUnderlineStyle::ThinSolid => {
                surface.fill_rect(sx, uy, uw, 1, palette.underline_converted);
            }
            ImeUnderlineStyle::ThickSolid => {
                surface.fill_rect(sx, uy - 1, uw, 2, palette.underline_target);
            }
        }
    }

    let caret_x = char_x_offsets
        .get(layout.cursor_pos as usize)
        .copied()
        .unwrap_or(cur_x);
    surface.fill_rect(caret_x, cy + 4, 1, ch - 8, palette.caret);

    // 2. Render candidate popup if visible
    if let Some(cr) = layout.cand_rect {
        let lx = cr.x - min_x;
        let ly = cr.y - min_y;
        surface.fill_rect(lx, ly, cr.width, cr.height, palette.bg);
        surface.draw_rect_border(lx, ly, cr.width, cr.height, palette.border);

        for row in &layout.candidate_rows {
            let rx = row.rect.x - min_x;
            let ry = row.rect.y - min_y;
            let (fg, num_fg) = if row.selected {
                surface.fill_rect(rx, ry, row.rect.width, row.rect.height, palette.selected_bg);
                (palette.selected_fg, palette.selected_fg)
            } else {
                (palette.text, palette.number_fg)
            };
            let num_label = format!("{}.", row.display_number);
            draw_ime_text(&mut surface, rx + 4, ry + 6, &num_label, num_fg);
            draw_ime_text(&mut surface, rx + 22, ry + 3, &row.text, fg);
        }

        // Footer bar with "< 1/2 >" pagination indicator
        let footer_h = 18;
        let fy = ly + cr.height - 2 - footer_h;
        surface.fill_rect(lx + 1, fy, cr.width - 2, footer_h, palette.footer_bg);
        surface.fill_rect(lx + 1, fy, cr.width - 2, 1, palette.border);

        if let Some(prev) = layout.prev_page_rect {
            draw_ime_text(
                &mut surface,
                prev.x - min_x + 5,
                prev.y - min_y + 4,
                "<",
                palette.footer_fg,
            );
        }
        let page_label = format!("{}/{}", layout.page_index + 1, layout.page_count.max(1));
        let label_w = text_display_width_px(&page_label);
        let center_x = lx + (cr.width - label_w) / 2;
        draw_ime_text(&mut surface, center_x, fy + 5, &page_label, palette.footer_fg);

        if let Some(next) = layout.next_page_rect {
            draw_ime_text(
                &mut surface,
                next.x - min_x + 6,
                next.y - min_y + 4,
                ">",
                palette.footer_fg,
            );
        }
    }

    surface
}

// ============================================================================
// Authentic Win32 `input.dll` Dialog Specs & Command Handler
// ============================================================================

pub const IDD_TEXT_SERVICES_SETTINGS: u32 = 1000;
pub const IDC_DEFAULT_LANG_COMBO: u32 = 1001;
pub const IDC_INSTALLED_SERVICES_LIST: u32 = 1002;
pub const IDC_BTN_ADD_LAYOUT: u32 = 1003;
pub const IDC_BTN_REMOVE_LAYOUT: u32 = 1004;
pub const IDC_BTN_PROPERTIES: u32 = 1005;
pub const IDC_BTN_LANGUAGE_BAR: u32 = 1006;
pub const IDC_BTN_KEY_SETTINGS: u32 = 1007;
pub const IDC_BTN_OK: u32 = 1;
pub const IDC_BTN_CANCEL: u32 = 2;
pub const IDC_BTN_APPLY: u32 = 12321;

pub const IDD_ADD_INPUT_LANGUAGE: u32 = 1010;
pub const IDC_ADD_LANG_COMBO: u32 = 1011;
pub const IDC_ADD_KBD_COMBO: u32 = 1012;

/// Authentic `input.dll` "Text Services and Input Languages" Settings dialog spec.
pub const TEXT_SERVICES_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TEXT_SERVICES_SETTINGS,
    title: "Text Services and Input Languages",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: &[
        RecompControlSpec {
            id: 1100,
            class_name: "BUTTON",
            text: "Default input language",
            style: 0x5000_0007, // BS_GROUPBOX | WS_CHILD | WS_VISIBLE
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 238,
            cy: 46,
        },
        RecompControlSpec {
            id: 1101,
            class_name: "STATIC",
            text: "Select one of the installed input languages to use when you start your computer:",
            style: 0x5000_0000,
            ex_style: 0,
            x: 14,
            y: 18,
            cx: 224,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DEFAULT_LANG_COMBO,
            class_name: "COMBOBOX",
            text: "English (United States) - US",
            style: 0x5021_0003,
            ex_style: 0,
            x: 14,
            y: 35,
            cx: 224,
            cy: 14,
        },
        RecompControlSpec {
            id: 1102,
            class_name: "BUTTON",
            text: "Installed services",
            style: 0x5000_0007,
            ex_style: 0,
            x: 7,
            y: 58,
            cx: 238,
            cy: 108,
        },
        RecompControlSpec {
            id: IDC_INSTALLED_SERVICES_LIST,
            class_name: "SysTreeView32",
            text: "",
            style: 0x5021_0027,
            ex_style: 0x0000_0200,
            x: 14,
            y: 70,
            cx: 162,
            cy: 88,
        },
        RecompControlSpec {
            id: IDC_BTN_ADD_LAYOUT,
            class_name: "BUTTON",
            text: "A&dd...",
            style: 0x5001_0000,
            ex_style: 0,
            x: 182,
            y: 70,
            cx: 56,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_REMOVE_LAYOUT,
            class_name: "BUTTON",
            text: "&Remove",
            style: 0x5001_0000,
            ex_style: 0,
            x: 182,
            y: 88,
            cx: 56,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_PROPERTIES,
            class_name: "BUTTON",
            text: "&Properties...",
            style: 0x5001_0000,
            ex_style: 0,
            x: 182,
            y: 106,
            cx: 56,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_LANGUAGE_BAR,
            class_name: "BUTTON",
            text: "Language &Bar...",
            style: 0x5001_0000,
            ex_style: 0,
            x: 14,
            y: 174,
            cx: 72,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_KEY_SETTINGS,
            class_name: "BUTTON",
            text: "&Key Settings...",
            style: 0x5001_0000,
            ex_style: 0,
            x: 92,
            y: 174,
            cx: 72,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_OK,
            class_name: "BUTTON",
            text: "OK",
            style: 0x5001_0001,
            ex_style: 0,
            x: 84,
            y: 197,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_CANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: 0x5001_0000,
            ex_style: 0,
            x: 140,
            y: 197,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_APPLY,
            class_name: "BUTTON",
            text: "&Apply",
            style: 0x5001_0000,
            ex_style: 0,
            x: 196,
            y: 197,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Authentic `input.dll` "Add Input Language" child dialog spec.
pub const ADD_INPUT_LANGUAGE_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADD_INPUT_LANGUAGE,
    title: "Add Input Language",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 210,
    cy: 96,
    controls: &[
        RecompControlSpec {
            id: 1110,
            class_name: "STATIC",
            text: "&Input language:",
            style: 0x5000_0000,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 196,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_ADD_LANG_COMBO,
            class_name: "COMBOBOX",
            text: "German (Germany)",
            style: 0x5021_0003,
            ex_style: 0,
            x: 7,
            y: 18,
            cx: 196,
            cy: 14,
        },
        RecompControlSpec {
            id: 1111,
            class_name: "STATIC",
            text: "&Keyboard layout/IME:",
            style: 0x5000_0000,
            ex_style: 0,
            x: 7,
            y: 38,
            cx: 196,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_ADD_KBD_COMBO,
            class_name: "COMBOBOX",
            text: "German",
            style: 0x5021_0003,
            ex_style: 0,
            x: 7,
            y: 49,
            cx: 196,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_OK,
            class_name: "BUTTON",
            text: "OK",
            style: 0x5001_0001,
            ex_style: 0,
            x: 99,
            y: 75,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_BTN_CANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: 0x5001_0000,
            ex_style: 0,
            x: 153,
            y: 75,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Live controller for the "Text Services and Input Languages" settings dialog.
#[derive(Debug, Clone)]
pub struct InputLangDialogController {
    pub tree: RecompDialogTree,
    pub pending_add_klid: Option<String>,
    pub selected_hkl: u32,
    pub closed_with_ok: Option<bool>,
    pub language_bar_visible: bool,
    pub shift_cancels_caps_lock: bool,
    pub active_subdialog: Option<&'static str>,
}

impl InputLangDialogController {
    pub fn open(pipeline: &KbdImePipeline, base_hwnd: u32) -> Self {
        let tree = RecompDialogTree::from_spec(
            &TEXT_SERVICES_DIALOG_SPEC,
            base_hwnd,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let active = pipeline.get_keyboard_layout(0);
        let mut ctrl = Self {
            tree,
            pending_add_klid: None,
            selected_hkl: active,
            closed_with_ok: None,
            language_bar_visible: true,
            shift_cancels_caps_lock: pipeline.shift_cancels_caps_lock,
            active_subdialog: None,
        };
        ctrl.sync_from_pipeline(pipeline);
        ctrl
    }

    pub fn sync_from_pipeline(&mut self, pipeline: &KbdImePipeline) {
        let active = pipeline.get_keyboard_layout(0);
        let active_info = layout_info_from_hkl(active);
        let label = format!("{} - {}", active_info.language_name, active_info.display_name);
        self.tree.set_dlg_item_text(IDC_DEFAULT_LANG_COMBO, label);

        let (_, list) = pipeline.get_keyboard_layout_list(64);
        let summary: Vec<String> = list
            .iter()
            .map(|&hkl| {
                let info = layout_info_from_hkl(hkl);
                format!("{} [{}]", info.display_name, info.klid)
            })
            .collect();
        self.tree
            .set_dlg_item_text(IDC_INSTALLED_SERVICES_LIST, summary.join("; "));
    }

    /// Processes a `WM_COMMAND` button click in the settings dialog.
    pub fn handle_command(
        &mut self,
        control_id: u32,
        pipeline: &mut KbdImePipeline,
        wm: Option<&mut WindowManager>,
        target_hwnd: u32,
    ) -> bool {
        match control_id {
            IDC_BTN_ADD_LAYOUT => {
                if let Some(klid) = self.pending_add_klid.take() {
                    if let Some(hkl) =
                        pipeline.load_keyboard_layout_w(wm, 0, target_hwnd, &klid, 0)
                    {
                        self.selected_hkl = hkl;
                        self.sync_from_pipeline(pipeline);
                        return true;
                    }
                }
                false
            }
            IDC_BTN_REMOVE_LAYOUT => {
                let removed = pipeline.unload_keyboard_layout(self.selected_hkl);
                if removed {
                    self.selected_hkl = pipeline.get_keyboard_layout(0);
                    self.sync_from_pipeline(pipeline);
                }
                removed
            }
            IDC_BTN_PROPERTIES => {
                let info = layout_info_from_hkl(self.selected_hkl);
                self.active_subdialog = Some(if info.is_ime {
                    "IME Properties"
                } else {
                    "Keyboard Layout Properties"
                });
                true
            }
            IDC_BTN_LANGUAGE_BAR => {
                self.language_bar_visible = !self.language_bar_visible;
                self.active_subdialog = Some("Language Bar Settings");
                true
            }
            IDC_BTN_KEY_SETTINGS => {
                self.shift_cancels_caps_lock = !self.shift_cancels_caps_lock;
                pipeline.set_shift_cancels_caps_lock(self.shift_cancels_caps_lock);
                self.active_subdialog = Some("Advanced Key Settings");
                true
            }
            IDC_BTN_APPLY => {
                let ok = pipeline
                    .activate_keyboard_layout(wm, 0, target_hwnd, self.selected_hkl, KLF_REORDER)
                    .is_some();
                if ok {
                    self.sync_from_pipeline(pipeline);
                }
                ok
            }
            IDC_BTN_OK => {
                let _ = pipeline.activate_keyboard_layout(
                    wm,
                    0,
                    target_hwnd,
                    self.selected_hkl,
                    KLF_REORDER,
                );
                self.sync_from_pipeline(pipeline);
                self.closed_with_ok = Some(true);
                true
            }
            IDC_BTN_CANCEL => {
                self.closed_with_ok = Some(false);
                true
            }
            _ => false,
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::win32k::user32::{CreateWindowParams, WindowManager};

    fn make_key_state(mods: &[u8], toggles: &[u8]) -> [u8; 256] {
        let mut ks = [0u8; 256];
        for &vk in mods {
            ks[vk as usize] |= 0x80;
        }
        for &vk in toggles {
            ks[vk as usize] |= 0x01;
        }
        ks
    }

    fn make_wm_and_window() -> (WindowManager, u32) {
        let mut wm = WindowManager::default();
        wm.register_class("EditTest", 0, 0x1000, 0, 0);
        let hwnd = wm
            .create_window(CreateWindowParams {
                class_name: "EditTest".to_string(),
                title: "Test".to_string(),
                width: 400,
                height: 300,
                thread_id: 1,
                ..CreateWindowParams::default()
            })
            .expect("create_window");
        (wm, hwnd)
    }

    fn keydown_msg(hwnd: u32, vk: u8) -> Msg {
        Msg {
            hwnd,
            message: WM_KEYDOWN,
            wparam: vk as usize,
            lparam: 1,
            time: 100,
            ..Msg::default()
        }
    }

    fn syskeydown_msg(hwnd: u32, vk: u8) -> Msg {
        Msg {
            hwnd,
            message: WM_SYSKEYDOWN,
            wparam: vk as usize,
            lparam: 1,
            time: 100,
            ..Msg::default()
        }
    }

    #[test]
    fn all_ten_builtin_layouts_resolve_by_hkl_and_klid() {
        assert_eq!(BUILTIN_LAYOUTS.len(), 10);
        for info in BUILTIN_LAYOUTS {
            assert_eq!(layout_info_from_hkl(info.hkl).kind, info.kind);
            assert_eq!(layout_info_from_klid(info.klid).unwrap().hkl, info.hkl);
        }
        // Short 16-bit LANGID forms
        assert_eq!(layout_info_from_hkl(0x0407).kind, LayoutKind::German);
        assert_eq!(layout_info_from_hkl(0x040C).kind, LayoutKind::French);
        assert_eq!(layout_info_from_hkl(0x0C0A).kind, LayoutKind::Spanish);
        assert_eq!(layout_info_from_hkl(0x0411).kind, LayoutKind::Japanese);
        assert_eq!(layout_info_from_hkl(0x0412).kind, LayoutKind::Korean);
        assert_eq!(layout_info_from_hkl(0x0804).kind, LayoutKind::ChineseSimplified);
        assert_eq!(layout_info_from_hkl(0x0419).kind, LayoutKind::Russian);
    }

    #[test]
    fn german_qwertz_shift_capslock_altgr_and_dead_keys() {
        let mut tr = LayoutKeyTranslator::new();
        let none = make_key_state(&[], &[]);
        let shift = make_key_state(&[VK_SHIFT], &[]);
        let caps = make_key_state(&[], &[VK_CAPITAL]);
        let altgr = make_key_state(&[VK_RMENU], &[]);
        let ctrl_alt = make_key_state(&[VK_CONTROL, VK_MENU], &[]);

        // QWERTZ swap
        assert_eq!(tr.to_unicode_ex(VK_Y as u32, 0, &none, 0, HKL_GERMAN), ToUnicodeResult::Chars("z".into()));
        assert_eq!(tr.to_unicode_ex(VK_Z as u32, 0, &shift, 0, HKL_GERMAN), ToUnicodeResult::Chars("Y".into()));
        assert_eq!(tr.to_unicode_ex(VK_OEM_1 as u32, 0, &none, 0, HKL_GERMAN), ToUnicodeResult::Chars("ü".into()));
        assert_eq!(tr.to_unicode_ex(VK_OEM_1 as u32, 0, &caps, 0, HKL_GERMAN), ToUnicodeResult::Chars("Ü".into()));

        // AltGr via VK_RMENU and via Ctrl+Alt
        assert_eq!(tr.to_unicode_ex(VK_Q as u32, 0, &altgr, 0, HKL_GERMAN), ToUnicodeResult::Chars("@".into()));
        assert_eq!(tr.to_unicode_ex(VK_E as u32, 0, &ctrl_alt, 0, HKL_GERMAN), ToUnicodeResult::Chars("€".into()));
        assert_eq!(tr.to_unicode_ex(VK_7 as u32, 0, &altgr, 0, HKL_GERMAN), ToUnicodeResult::Chars("{".into()));
        assert_eq!(tr.to_unicode_ex(VK_OEM_4 as u32, 0, &altgr, 0, HKL_GERMAN), ToUnicodeResult::Chars("\\".into()));

        // German acute dead key + e -> é
        assert_eq!(tr.to_unicode_ex(VK_OEM_6 as u32, 0, &none, 0, HKL_GERMAN), ToUnicodeResult::DeadKey('´'));
        assert_eq!(tr.to_unicode_ex(VK_E as u32, 0, &none, 0, HKL_GERMAN), ToUnicodeResult::Chars("é".into()));
    }

    #[test]
    fn french_azerty_capslock_numbers_altgr_and_dead_circumflex() {
        let mut tr = LayoutKeyTranslator::new();
        let none = make_key_state(&[], &[]);
        let caps = make_key_state(&[], &[VK_CAPITAL]);
        let altgr = make_key_state(&[VK_RMENU], &[]);

        assert_eq!(tr.to_unicode_ex(VK_Q as u32, 0, &none, 0, HKL_FRENCH), ToUnicodeResult::Chars("a".into()));
        assert_eq!(tr.to_unicode_ex(VK_A as u32, 0, &none, 0, HKL_FRENCH), ToUnicodeResult::Chars("q".into()));
        assert_eq!(tr.to_unicode_ex(VK_2 as u32, 0, &none, 0, HKL_FRENCH), ToUnicodeResult::Chars("é".into()));
        // CapsLock produces digits on French AZERTY
        assert_eq!(tr.to_unicode_ex(VK_2 as u32, 0, &caps, 0, HKL_FRENCH), ToUnicodeResult::Chars("2".into()));
        assert_eq!(tr.to_unicode_ex(VK_E as u32, 0, &altgr, 0, HKL_FRENCH), ToUnicodeResult::Chars("€".into()));

        // Circumflex dead key + e -> ê
        assert_eq!(tr.to_unicode_ex(VK_OEM_6 as u32, 0, &none, 0, HKL_FRENCH), ToUnicodeResult::DeadKey('^'));
        assert_eq!(tr.to_unicode_ex(VK_E as u32, 0, &none, 0, HKL_FRENCH), ToUnicodeResult::Chars("ê".into()));
    }

    #[test]
    fn uk_spanish_russian_japanese_layouts() {
        let mut tr = LayoutKeyTranslator::new();
        let none = make_key_state(&[], &[]);
        let shift = make_key_state(&[VK_SHIFT], &[]);
        let altgr = make_key_state(&[VK_RMENU], &[]);

        // UK
        assert_eq!(tr.to_unicode_ex(VK_3 as u32, 0, &shift, 0, HKL_UK), ToUnicodeResult::Chars("£".into()));
        assert_eq!(tr.to_unicode_ex(VK_4 as u32, 0, &altgr, 0, HKL_UK), ToUnicodeResult::Chars("€".into()));

        // Spanish
        assert_eq!(tr.to_unicode_ex(VK_OEM_3 as u32, 0, &none, 0, HKL_SPANISH), ToUnicodeResult::Chars("ñ".into()));
        assert_eq!(tr.to_unicode_ex(VK_OEM_6 as u32, 0, &shift, 0, HKL_SPANISH), ToUnicodeResult::Chars("¿".into()));

        // Russian JCUKEN
        assert_eq!(tr.to_unicode_ex(VK_Q as u32, 0, &none, 0, HKL_RUSSIAN), ToUnicodeResult::Chars("й".into()));
        assert_eq!(tr.to_unicode_ex(VK_W as u32, 0, &shift, 0, HKL_RUSSIAN), ToUnicodeResult::Chars("Ц".into()));
        assert_eq!(tr.to_unicode_ex(VK_OEM_3 as u32, 0, &none, 0, HKL_RUSSIAN), ToUnicodeResult::Chars("ё".into()));

        // Japanese JIS punctuation
        assert_eq!(tr.to_unicode_ex(VK_OEM_5 as u32, 0, &none, 0, HKL_JAPANESE), ToUnicodeResult::Chars("¥".into()));
        assert_eq!(tr.to_unicode_ex(VK_OEM_3 as u32, 0, &none, 0, HKL_JAPANESE), ToUnicodeResult::Chars("@".into()));
    }

    #[test]
    fn all_nine_dead_key_accents_and_preserve_state_flag() {
        let mut tr = LayoutKeyTranslator::new();
        let none = make_key_state(&[], &[]);
        let altgr = make_key_state(&[VK_RMENU], &[]);
        let shift_altgr = make_key_state(&[VK_SHIFT, VK_RMENU], &[]);

        // Verify all 9 accents compose accurately
        assert_eq!(DeadKeyAccent::Acute.compose('e', false), Some('é'));
        assert_eq!(DeadKeyAccent::Grave.compose('a', false), Some('à'));
        assert_eq!(DeadKeyAccent::Circumflex.compose('o', false), Some('ô'));
        assert_eq!(DeadKeyAccent::Tilde.compose('n', false), Some('ñ'));
        assert_eq!(DeadKeyAccent::Diaeresis.compose('u', false), Some('ü'));
        assert_eq!(DeadKeyAccent::Caron.compose('c', false), Some('č'));
        assert_eq!(DeadKeyAccent::Ring.compose('a', false), Some('å'));
        assert_eq!(DeadKeyAccent::Cedilla.compose('c', false), Some('ç'));
        assert_eq!(DeadKeyAccent::DoubleAcute.compose('o', false), Some('ő'));

        // Live Caron via German AltGr + VK_OEM_6 + C -> č
        assert_eq!(tr.to_unicode_ex(VK_OEM_6 as u32, 0, &altgr, 0, HKL_GERMAN), ToUnicodeResult::DeadKey('ˇ'));
        // Query with TOUNICODE_PRESERVE_STATE (0x0004): returns composed 'č' without clearing dead key
        assert_eq!(
            tr.to_unicode_ex(VK_C as u32, 0, &none, TOUNICODE_PRESERVE_STATE, HKL_GERMAN),
            ToUnicodeResult::Chars("č".into())
        );
        assert_eq!(tr.pending_dead_key(), Some(DeadKeyAccent::Caron));
        // Now consume without flag: clears dead key
        assert_eq!(tr.to_unicode_ex(VK_S as u32, 0, &none, 0, HKL_GERMAN), ToUnicodeResult::Chars("š".into()));
        assert_eq!(tr.pending_dead_key(), None);

        // Live DoubleAcute via German Shift+AltGr + VK_OEM_6 + O -> ő
        assert_eq!(tr.to_unicode_ex(VK_OEM_6 as u32, 0, &shift_altgr, 0, HKL_GERMAN), ToUnicodeResult::DeadKey('˝'));
        assert_eq!(tr.to_unicode_ex(VK_O as u32, 0, &none, 0, HKL_GERMAN), ToUnicodeResult::Chars("ő".into()));

        // Uncombinable dead key + consonant emits both spacing char and base char
        assert_eq!(tr.to_unicode_ex(VK_OEM_7 as u32, 0, &none, 0, HKL_US_INTERNATIONAL), ToUnicodeResult::DeadKey('\''));
        assert_eq!(tr.to_unicode_ex(VK_B as u32, 0, &none, 0, HKL_US_INTERNATIONAL), ToUnicodeResult::Chars("'b".into()));
    }

    #[test]
    fn dead_key_emits_wm_deadchar_and_wm_sysdeadchar() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00020409", KLF_ACTIVATE);
        let none = make_key_state(&[], &[]);

        let msgs1 = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_OEM_7), &none);
        assert_eq!(msgs1.len(), 1);
        assert_eq!(msgs1[0].message, WM_DEADCHAR);
        assert_eq!(msgs1[0].wparam, '\'' as usize);

        let msgs2 = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_E), &none);
        assert_eq!(msgs2.len(), 1);
        assert_eq!(msgs2[0].message, WM_CHAR);
        assert_eq!(msgs2[0].wparam, 'é' as usize);

        // WM_SYSKEYDOWN with dead key emits WM_SYSDEADCHAR
        let msgs3 = pipe.translate_message(&mut wm, 1, &syskeydown_msg(hwnd, VK_OEM_3), &none);
        assert_eq!(msgs3.len(), 1);
        assert_eq!(msgs3[0].message, WM_SYSDEADCHAR);
    }

    #[test]
    fn per_thread_hkl_apis_and_inputlangchange_messages() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();

        assert_eq!(pipe.get_keyboard_layout(1), HKL_US);
        assert_eq!(pipe.get_keyboard_layout_name_w(1), "00000409");

        let hkl_de = pipe
            .load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000407", KLF_ACTIVATE)
            .expect("load DE");
        assert_eq!(hkl_de, HKL_GERMAN);
        assert_eq!(pipe.get_keyboard_layout(1), HKL_GERMAN);
        assert_eq!(pipe.get_keyboard_layout_name_w(1), "00000407");

        // Thread 2 still has default US layout
        assert_eq!(pipe.get_keyboard_layout(2), HKL_US);

        // Verify WM_INPUTLANGCHANGEREQUEST and WM_INPUTLANGCHANGE were posted to WindowManager
        let mut found_req = false;
        let mut found_chg = false;
        while let Some(m) = wm.peek_message(1, 0, 0, 0, 1) {
            if m.message == WM_INPUTLANGCHANGEREQUEST && m.lparam == HKL_GERMAN as isize {
                found_req = true;
            }
            if m.message == WM_INPUTLANGCHANGE && m.lparam == HKL_GERMAN as isize {
                found_chg = true;
            }
        }
        assert!(found_req);
        assert!(found_chg);

        // List & cycle with HKL_NEXT
        let (count, list) = pipe.get_keyboard_layout_list(0);
        assert_eq!(count, 2);
        assert!(list.is_empty());
        let (count2, list2) = pipe.get_keyboard_layout_list(8);
        assert_eq!(count2, 2);
        assert_eq!(list2, vec![HKL_US, HKL_GERMAN]);

        let prev = pipe
            .activate_keyboard_layout(Some(&mut wm), 1, hwnd, HKL_NEXT, 0)
            .unwrap();
        assert_eq!(prev, HKL_GERMAN);
        assert_eq!(pipe.get_keyboard_layout(1), HKL_US);

        // Unload DE now that it is no longer active on thread 1
        assert!(pipe.unload_keyboard_layout(HKL_GERMAN));
        assert_eq!(pipe.get_keyboard_layout_list(0).0, 1);
        // Cannot unload last remaining layout
        assert!(!pipe.unload_keyboard_layout(HKL_US));
    }

    #[test]
    fn japanese_romaji_kanji_ime_pipeline_and_utf16_queries() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000411", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        let none = make_key_state(&[], &[]);

        // Type "nihonn" -> "にほん"
        let mut saw_start = false;
        for vk in [VK_N, VK_I, VK_H, VK_O, VK_N, VK_N] {
            let msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
            if msgs.iter().any(|m| m.message == WM_IME_STARTCOMPOSITION) {
                saw_start = true;
            }
        }
        assert!(saw_start);

        // Query ImmGetCompositionStringW(GCS_COMPSTR) in UTF-16LE
        let byte_len = pipe.imm_get_composition_string_w(himc, GCS_COMPSTR, None);
        assert_eq!(byte_len, 6); // 3 UTF-16 code units ("にほん")
        let mut buf = vec![0u8; byte_len as usize];
        assert_eq!(pipe.imm_get_composition_string_w(himc, GCS_COMPSTR, Some(&mut buf)), 6);
        let units: Vec<u16> = buf.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        assert_eq!(String::from_utf16(&units).unwrap(), "にほん");

        // Press Space to convert to Kanji candidates ("日本", "二本", "にほん", "ニホン")
        let conv_msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_SPACE), &none);
        assert!(conv_msgs.iter().any(|m| m.message == WM_IME_NOTIFY && m.wparam == IMN_OPENCANDIDATE as usize));

        // Query ImmGetCandidateListW binary layout
        let cand_size = pipe.imm_get_candidate_list_w(himc, 0, None);
        assert!(cand_size >= 28);
        let mut cand_buf = vec![0u8; cand_size as usize];
        assert_eq!(pipe.imm_get_candidate_list_w(himc, 0, Some(&mut cand_buf)), cand_size);
        let parsed = parse_candidate_list_w(&cand_buf).expect("parse CANDIDATELIST");
        assert_eq!(parsed.candidates[0], "日本");
        assert_eq!(parsed.selection, 0);

        // Press Enter to commit "日本"
        let commit_msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_RETURN), &none);
        assert!(commit_msgs.iter().any(|m| m.message == WM_IME_COMPOSITION && (m.lparam as u32 & GCS_RESULTSTR) != 0));
        assert!(commit_msgs.iter().any(|m| m.message == WM_IME_ENDCOMPOSITION));
        let chars: Vec<char> = commit_msgs
            .iter()
            .filter(|m| m.message == WM_CHAR)
            .map(|m| char::from_u32(m.wparam as u32).unwrap())
            .collect();
        assert_eq!(chars, vec!['日', '本']);

        // Verify GCS_RESULTSTR query returns "日本"
        let res_len = pipe.imm_get_composition_string_w(himc, GCS_RESULTSTR, None);
        let mut res_buf = vec![0u8; res_len as usize];
        pipe.imm_get_composition_string_w(himc, GCS_RESULTSTR, Some(&mut res_buf));
        let res_u16: Vec<u16> = res_buf.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        assert_eq!(String::from_utf16(&res_u16).unwrap(), "日本");

        assert!(pipe.imm_release_context(hwnd as Hwnd, himc));
    }

    #[test]
    fn chinese_pinyin_hanzi_ime_and_candidate_selection() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000804", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        let none = make_key_state(&[], &[]);

        for vk in [VK_N, VK_I, VK_H, VK_A, VK_O] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }

        // Candidate list should have "你好" first
        let sz = pipe.imm_get_candidate_list_w(himc, 0, None);
        let mut buf = vec![0u8; sz as usize];
        pipe.imm_get_candidate_list_w(himc, 0, Some(&mut buf));
        let parsed = parse_candidate_list_w(&buf).unwrap();
        assert_eq!(parsed.candidates[0], "你好");

        // Select candidate 1 with VK_1
        let msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_1), &none);
        let chars: Vec<char> = msgs
            .iter()
            .filter(|m| m.message == WM_CHAR)
            .map(|m| char::from_u32(m.wparam as u32).unwrap())
            .collect();
        assert_eq!(chars, vec!['你', '好']);
    }

    #[test]
    fn korean_hangul_2beolsik_composition_dokkaebibul_and_backspace() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000412", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        let none = make_key_state(&[], &[]);

        // Type "한글" = g(ㅎ) k(ㅏ) s(ㄴ) r(ㄱ) m(ㅡ) f(ㄹ)
        let mut committed_chars = Vec::new();
        for vk in [VK_G, VK_K, VK_S, VK_R, VK_M, VK_F, VK_RETURN] {
            let msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
            for m in msgs {
                if m.message == WM_CHAR {
                    committed_chars.push(char::from_u32(m.wparam as u32).unwrap());
                }
            }
        }
        assert_eq!(committed_chars, vec!['한', '글']);

        // Test Dokkaebibul with compound jongseong:
        // e(ㄷ) k(ㅏ) f(ㄹ) r(ㄱ) -> "닭", then k(ㅏ) splits ㄹ/ㄱ -> commits "달" and composes "가"!
        let mut split_chars = Vec::new();
        for vk in [VK_E, VK_K, VK_F, VK_R, VK_K, VK_RETURN] {
            let msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
            for m in msgs {
                if m.message == WM_CHAR {
                    split_chars.push(char::from_u32(m.wparam as u32).unwrap());
                }
            }
        }
        assert_eq!(split_chars, vec!['달', '가']);

        // Test step-by-step Backspace decomposition on "닭" -> "달" -> "다" -> "ㄷ" -> cancelled
        for vk in [VK_E, VK_K, VK_F, VK_R] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }
        let query_comp = |p: &KbdImePipeline| -> String {
            let n = p.imm_get_composition_string_w(himc, GCS_COMPSTR, None);
            let mut b = vec![0u8; n.max(0) as usize];
            p.imm_get_composition_string_w(himc, GCS_COMPSTR, Some(&mut b));
            let u: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16(&u).unwrap()
        };
        assert_eq!(query_comp(&pipe), "닭");
        pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_BACK), &none);
        assert_eq!(query_comp(&pipe), "달");
        pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_BACK), &none);
        assert_eq!(query_comp(&pipe), "다");
        pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_BACK), &none);
        assert_eq!(query_comp(&pipe), "ㄷ");
        let end_msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_BACK), &none);
        assert!(end_msgs.iter().any(|m| m.message == WM_IME_ENDCOMPOSITION));
    }

    #[test]
    fn input_lang_settings_dialog_add_apply_remove() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        let mut dlg = InputLangDialogController::open(&pipe, 0x5000);

        assert_eq!(dlg.tree.title, "Text Services and Input Languages");
        dlg.pending_add_klid = Some("0000040C".to_string());
        assert!(dlg.handle_command(IDC_BTN_ADD_LAYOUT, &mut pipe, Some(&mut wm), hwnd));
        assert_eq!(dlg.selected_hkl, HKL_FRENCH);

        assert!(dlg.handle_command(IDC_BTN_APPLY, &mut pipe, Some(&mut wm), hwnd));
        assert_eq!(pipe.get_keyboard_layout(0), HKL_FRENCH);
        assert!(dlg
            .tree
            .get_dlg_item_text(IDC_DEFAULT_LANG_COMBO)
            .unwrap()
            .contains("French"));

        // Switch back to US and remove French
        dlg.selected_hkl = HKL_US;
        assert!(dlg.handle_command(IDC_BTN_APPLY, &mut pipe, Some(&mut wm), hwnd));
        dlg.selected_hkl = HKL_FRENCH;
        assert!(dlg.handle_command(IDC_BTN_REMOVE_LAYOUT, &mut pipe, Some(&mut wm), hwnd));
        assert_eq!(pipe.get_keyboard_layout_list(0).0, 1);
    }

    #[test]
    fn imm_composition_attrs_clauses_cursor_and_invalid_himc() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000411", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        let none = make_key_state(&[], &[]);

        // Type "gakkou" -> "がっこう" (tests sokuon gemination 'kk' -> 'っk')
        for vk in [VK_G, VK_A, VK_K, VK_K, VK_O, VK_U] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }

        // GCS_CURSORPOS returns character count (4)
        assert_eq!(pipe.imm_get_composition_string_w(himc, GCS_CURSORPOS, None), 4);

        // GCS_COMPATTR returns 4 bytes of ATTR_INPUT
        let attr_len = pipe.imm_get_composition_string_w(himc, GCS_COMPATTR, None);
        assert_eq!(attr_len, 4);
        let mut attrs = vec![0u8; attr_len as usize];
        assert_eq!(pipe.imm_get_composition_string_w(himc, GCS_COMPATTR, Some(&mut attrs)), 4);
        assert_eq!(attrs, vec![ATTR_INPUT; 4]);

        // GCS_COMPCLAUSE returns [0u32, 4u32] in little-endian (8 bytes)
        let clause_len = pipe.imm_get_composition_string_w(himc, GCS_COMPCLAUSE, None);
        assert_eq!(clause_len, 8);
        let mut cbuf = vec![0u8; clause_len as usize];
        assert_eq!(pipe.imm_get_composition_string_w(himc, GCS_COMPCLAUSE, Some(&mut cbuf)), 8);
        let c0 = u32::from_le_bytes([cbuf[0], cbuf[1], cbuf[2], cbuf[3]]);
        let c1 = u32::from_le_bytes([cbuf[4], cbuf[5], cbuf[6], cbuf[7]]);
        assert_eq!((c0, c1), (0, 4));

        // Invalid HIMC returns IMM_ERROR_GENERAL
        assert_eq!(pipe.imm_get_composition_string_w(0xDEAD_BEEF, GCS_COMPSTR, None), IMM_ERROR_GENERAL);
        assert_eq!(pipe.imm_get_candidate_list_w(0xDEAD_BEEF, 0, None), 0);

        // Escape cancels composition cleanly
        let esc_msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_ESCAPE), &none);
        assert!(esc_msgs.iter().any(|m| m.message == WM_IME_ENDCOMPOSITION));
    }

    #[test]
    fn japanese_katakana_mode_and_pinyin_paging_and_segmentation() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000411", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        pipe.imm_set_conversion_status(himc, IME_CMODE_NATIVE | IME_CMODE_KATAKANA, 0);
        let none = make_key_state(&[], &[]);

        // Type "sakura" in Katakana mode -> "サクラ"
        for vk in [VK_S, VK_A, VK_K, VK_U, VK_R, VK_A] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }
        let msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_RETURN), &none);
        let kata: String = msgs
            .iter()
            .filter(|m| m.message == WM_CHAR)
            .map(|m| char::from_u32(m.wparam as u32).unwrap())
            .collect();
        assert_eq!(kata, "サクラ");

        // Switch to Chinese Pinyin and test paging on "yi" (11 candidates, page size 9)
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000804", KLF_ACTIVATE);
        pipe.imm_set_conversion_status(himc, IME_CMODE_NATIVE, 0);
        for vk in [VK_Y, VK_I] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }
        // Page forward with '+'
        pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_OEM_PLUS), &none);
        let sz = pipe.imm_get_candidate_list_w(himc, 0, None);
        let mut buf = vec![0u8; sz as usize];
        pipe.imm_get_candidate_list_w(himc, 0, Some(&mut buf));
        let parsed = parse_candidate_list_w(&buf).unwrap();
        assert_eq!(parsed.page_start, 9);
        assert_eq!(parsed.selection, 9);
        // Commit 1st item on page 2 ("益") with VK_1
        let p2_msgs = pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_1), &none);
        let chosen: String = p2_msgs
            .iter()
            .filter(|m| m.message == WM_CHAR)
            .map(|m| char::from_u32(m.wparam as u32).unwrap())
            .collect();
        assert_eq!(chosen, "益");
    }

    #[test]
    fn map_virtual_key_ex_dead_bit_ctrl_chars_and_numpad() {
        let mut tr = LayoutKeyTranslator::new();
        // MapVirtualKeyEx returns bit 31 set for dead keys on German layout
        let de_acute = tr.map_virtual_key_ex(VK_OEM_6 as u32, MapVkType::VkToChar, HKL_GERMAN);
        assert_ne!(de_acute & 0x8000_0000, 0);
        assert_eq!(de_acute & 0xFFFF, '´' as u32);

        // Plain Ctrl+C -> 0x03
        let ctrl = make_key_state(&[VK_CONTROL], &[]);
        assert_eq!(
            tr.to_unicode_ex(VK_C as u32, 0, &ctrl, 0, HKL_US),
            ToUnicodeResult::Chars("\x03".into())
        );

        // Numpad with NumLock on
        let num = make_key_state(&[], &[VK_NUMLOCK]);
        assert_eq!(
            tr.to_unicode_ex((VK_NUMPAD0 + 7) as u32, 0, &num, 0, HKL_US),
            ToUnicodeResult::Chars("7".into())
        );
        // Numpad with NumLock off
        let none = make_key_state(&[], &[]);
        assert_eq!(
            tr.to_unicode_ex((VK_NUMPAD0 + 7) as u32, 0, &none, 0, HKL_US),
            ToUnicodeResult::None
        );
    }

    #[test]
    fn klf_setforprocess_and_hkl_prev_cycling() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000407", 0);
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000419", 0);

        // Set Russian for entire process
        pipe.activate_keyboard_layout(
            Some(&mut wm),
            1,
            hwnd,
            HKL_RUSSIAN,
            KLF_SETFORPROCESS,
        );
        assert_eq!(pipe.get_keyboard_layout(1), HKL_RUSSIAN);
        assert_eq!(pipe.get_keyboard_layout(99), HKL_RUSSIAN);

        // HKL_PREV cycles backwards from Russian -> German
        let prev = pipe
            .activate_keyboard_layout(Some(&mut wm), 1, hwnd, HKL_PREV, 0)
            .unwrap();
        assert_eq!(prev, HKL_RUSSIAN);
        assert_eq!(pipe.get_keyboard_layout(1), HKL_GERMAN);
    }

    #[test]
    fn extended_dead_keys_combining_marks_and_full_map_virtual_key_ex() {
        let mut tr = LayoutKeyTranslator::new();
        let none = make_key_state(&[], &[]);

        // Extended dead-key compositions and round-trip helpers
        assert_eq!(DeadKeyAccent::Acute.compose('g', false), Some('ǵ'));
        assert_eq!(DeadKeyAccent::Grave.compose('y', false), Some('ỳ'));
        assert_eq!(DeadKeyAccent::Tilde.compose('e', false), Some('ẽ'));
        assert_eq!(DeadKeyAccent::Diaeresis.compose('w', false), Some('ẅ'));
        assert_eq!(DeadKeyAccent::Caron.compose('a', false), Some('ǎ'));
        assert_eq!(DeadKeyAccent::Ring.compose('w', false), Some('ẘ'));
        assert_eq!(DeadKeyAccent::Cedilla.compose('e', false), Some('ȩ'));
        assert_eq!(DeadKeyAccent::Acute.combining_mark(), '\u{0301}');
        assert_eq!(DeadKeyAccent::from_spacing_char('´'), Some(DeadKeyAccent::Acute));
        assert_eq!(DeadKeyAccent::from_spacing_char('ˇ'), Some(DeadKeyAccent::Caron));

        // Sequence helper: US-Intl acute + e + acute + acute -> "é''"
        let seq = tr.compose_sequence(
            &[
                (VK_OEM_7 as u32, none),
                (VK_E as u32, none),
                (VK_OEM_7 as u32, none),
                (VK_OEM_7 as u32, none),
            ],
            HKL_US_INTERNATIONAL,
        );
        assert_eq!(seq, "é''");

        // MapVirtualKeyExW: VkToVsc / VkToVscEx / VscToVk / VscToVkEx
        assert_eq!(tr.map_virtual_key_ex(VK_Y as u32, MapVkType::VkToVsc, HKL_US), 0x15);
        assert_eq!(tr.map_virtual_key_ex(VK_Y as u32, MapVkType::VkToVsc, HKL_GERMAN), 0x2C);
        assert_eq!(tr.map_virtual_key_ex(0x2C, MapVkType::VscToVk, HKL_GERMAN), VK_Y as u32);
        assert_eq!(tr.map_virtual_key_ex(VK_Q as u32, MapVkType::VkToVsc, HKL_FRENCH), 0x1E);
        assert_eq!(tr.map_virtual_key_ex(0x1E, MapVkType::VscToVk, HKL_FRENCH), VK_Q as u32);

        // Extended AltGr (VK_RMENU) scan code 0xE038
        assert_eq!(tr.map_virtual_key_ex(VK_RMENU as u32, MapVkType::VkToVscEx, HKL_GERMAN), 0xE038);
        assert_eq!(tr.map_virtual_key_ex(VK_RMENU as u32, MapVkType::VkToVsc, HKL_GERMAN), 0x38);
        assert_eq!(tr.map_virtual_key_ex(0xE038, MapVkType::VscToVkEx, HKL_GERMAN), VK_RMENU as u32);
        assert_eq!(tr.map_virtual_key_ex(0xE038, MapVkType::VscToVk, HKL_GERMAN), VK_MENU as u32);
    }

    #[test]
    fn altgr_synthetic_lctrl_and_syskeydown_emits_wm_char() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000407", KLF_ACTIVATE);

        let mut ks = [0u8; 256];
        // Press physical Right Alt (AltGr) on German layout -> synthesizes VK_LCONTROL + VK_CONTROL
        pipe.process_key_event(1, VK_RMENU, true, false, &mut ks);
        assert!(pipe.altgr_state.synthetic_lctrl_active);
        assert_ne!(ks[VK_LCONTROL as usize] & 0x80, 0);
        assert_ne!(ks[VK_RMENU as usize] & 0x80, 0);

        // Even if delivered as WM_SYSKEYDOWN, AltGr on German emits WM_CHAR ('€'), not WM_SYSCHAR
        let msgs = pipe.translate_message(&mut wm, 1, &syskeydown_msg(hwnd, VK_E), &ks);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].message, WM_CHAR);
        assert_eq!(msgs[0].wparam, '€' as usize);

        // Release Right Alt -> clears synthetic VK_LCONTROL cleanly
        pipe.process_key_event(1, VK_RMENU, false, false, &mut ks);
        assert!(!pipe.altgr_state.synthetic_lctrl_active);
        assert_eq!(ks[VK_LCONTROL as usize] & 0x80, 0);
        assert_eq!(ks[VK_CONTROL as usize] & 0x80, 0);

        // Switching away from an AltGr layout while AltGr is held releases synthetic VK_LCONTROL
        pipe.process_key_event(1, VK_RMENU, true, false, &mut ks);
        assert!(pipe.altgr_state.synthetic_lctrl_active);
        pipe.altgr_state.on_layout_change(false, &mut ks);
        assert!(!pipe.altgr_state.synthetic_lctrl_active);
        assert_eq!(ks[VK_LCONTROL as usize] & 0x80, 0);
    }

    #[test]
    fn capslock_numlock_scrolllock_led_state_and_repeat_suppression() {
        let mut pipe = KbdImePipeline::new();
        let mut ks = [0u8; 256];

        assert_eq!(pipe.led_state().indicator_flags(), 0);
        assert_eq!(pipe.led_state().ps2_led_byte(), 0);

        // Initial CapsLock keydown toggles LED ON
        let leds = pipe.process_key_event(1, VK_CAPITAL, true, false, &mut ks);
        assert!(leds.caps_lock);
        assert_eq!(leds.indicator_flags(), KEYBOARD_CAPS_LOCK_ON);
        assert_eq!(leds.ps2_led_byte(), 0x04);
        assert_eq!(ks[VK_CAPITAL as usize], 0x81);

        // Key-repeat must NOT flip CapsLock off
        let leds_rep = pipe.process_key_event(1, VK_CAPITAL, true, true, &mut ks);
        assert!(leds_rep.caps_lock);

        // Key-up clears down bit (0x80) but preserves toggle bit (0x01)
        let leds_up = pipe.process_key_event(1, VK_CAPITAL, false, false, &mut ks);
        assert!(leds_up.caps_lock);
        assert_eq!(ks[VK_CAPITAL as usize], 0x01);

        // NumLock + ScrollLock + KanaLock
        pipe.process_key_event(1, VK_NUMLOCK, true, false, &mut ks);
        pipe.process_key_event(1, VK_SCROLL, true, false, &mut ks);
        let all = pipe.process_key_event(1, VK_KANA, true, false, &mut ks);
        assert_eq!(
            all.indicator_flags(),
            KEYBOARD_CAPS_LOCK_ON | KEYBOARD_NUM_LOCK_ON | KEYBOARD_SCROLL_LOCK_ON | KEYBOARD_KANA_LOCK_ON
        );
        assert_eq!(all.ps2_led_byte(), 0x07);

        // Shift-cancels-CapsLock mode
        pipe.set_shift_cancels_caps_lock(true);
        let after_shift = pipe.process_key_event(1, VK_LSHIFT, true, false, &mut ks);
        assert!(!after_shift.caps_lock);
        assert_eq!(ks[VK_CAPITAL as usize] & 0x01, 0);
    }

    #[test]
    fn cjk_composition_popup_layout_rendering_flip_and_click_commit() {
        use crate::ui_dlls::imm32::ImmPoint;

        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000411", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        pipe.imm_set_composition_window(
            himc,
            CompositionForm {
                style: 0x0002,
                current_pos: ImmPoint { x: 40, y: 30 },
                ..CompositionForm::default()
            },
        );
        let none = make_key_state(&[], &[]);

        // Type "nihonn" -> "にほん" (ATTR_INPUT dotted underline)
        for vk in [VK_N, VK_I, VK_H, VK_O, VK_N, VK_N] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }
        let layout_in = pipe.compute_ime_popup_layout(himc, 1, 640, 480);
        assert!(layout_in.visible);
        assert_eq!(layout_in.mode_badge, "あ");
        assert_eq!(layout_in.comp_text, "にほん");
        assert_eq!(layout_in.clauses[0].underline, ImeUnderlineStyle::Dotted);
        assert!(layout_in.cand_rect.is_none());

        // Press Space to enter Kanji conversion -> candidate popup + thick target underline
        pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_SPACE), &none);
        let layout_conv = pipe.compute_ime_popup_layout(himc, 1, 640, 480);
        assert_eq!(layout_conv.clauses[0].underline, ImeUnderlineStyle::ThickSolid);
        let cand_rect = layout_conv.cand_rect.expect("candidate popup rect");
        assert!(cand_rect.y > layout_conv.comp_rect.y);
        assert!(layout_conv.candidate_rows.len() >= 2);
        assert!(layout_conv.candidate_rows[0].selected);

        // Render ARGB32 surface and verify real pixels (border, highlight, glyph ink)
        let palette = ImePopupPalette::default();
        let surf = render_ime_popup(&layout_conv, &palette);
        assert!(surf.width > 0 && surf.height > 0);
        assert!(surf.pixels.contains(&palette.border));
        assert!(surf.pixels.contains(&palette.selected_bg));
        assert!(surf.pixels.contains(&palette.underline_target));
        assert!(surf.pixels.contains(&palette.badge_bg));

        // Near bottom edge of viewport: candidate popup flips ABOVE composition bar
        pipe.imm_set_composition_window(
            himc,
            CompositionForm {
                style: 0x0002,
                current_pos: ImmPoint { x: 40, y: 450 },
                ..CompositionForm::default()
            },
        );
        let layout_flip = pipe.compute_ime_popup_layout(himc, 1, 640, 480);
        assert!(layout_flip.cand_rect.unwrap().y < layout_flip.comp_rect.y);

        // Switch to Chinese Pinyin ("yi" -> 11 candidates, 2 pages) and test hit-testing + click commit
        pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, VK_ESCAPE), &none);
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000804", KLF_ACTIVATE);
        pipe.imm_set_composition_window(
            himc,
            CompositionForm {
                style: 0x0002,
                current_pos: ImmPoint { x: 20, y: 20 },
                ..CompositionForm::default()
            },
        );
        for vk in [VK_Y, VK_I] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }
        let zh_layout = pipe.compute_ime_popup_layout(himc, 1, 640, 480);
        assert_eq!(zh_layout.mode_badge, "中");
        assert_eq!(zh_layout.page_count, 2);
        assert_eq!(zh_layout.page_index, 0);

        // Click NextPage arrow -> advances to page 2
        let next_r = zh_layout.next_page_rect.unwrap();
        assert_eq!(
            hit_test_ime_popup(&zh_layout, next_r.x + 2, next_r.y + 2),
            ImePopupHit::NextPage
        );
        pipe.handle_ime_popup_click(&mut wm, 1, hwnd, himc, next_r.x + 2, next_r.y + 2, 640, 480);
        let zh_page2 = pipe.compute_ime_popup_layout(himc, 1, 640, 480);
        assert_eq!(zh_page2.page_index, 1);

        // Click first candidate row on page 2 ("益") -> commits via WM_CHAR
        let row0 = &zh_page2.candidate_rows[0];
        let click_msgs = pipe.handle_ime_popup_click(
            &mut wm,
            1,
            hwnd,
            himc,
            row0.rect.x + 4,
            row0.rect.y + 4,
            640,
            480,
        );
        let committed: String = click_msgs
            .iter()
            .filter(|m| m.message == WM_CHAR)
            .map(|m| char::from_u32(m.wparam as u32).unwrap())
            .collect();
        assert_eq!(committed, "益");
    }

    #[test]
    fn input_lang_dialog_subdialog_buttons_wire_correctly() {
        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        let mut dlg = InputLangDialogController::open(&pipe, 0x5000);

        assert!(dlg.handle_command(IDC_BTN_PROPERTIES, &mut pipe, Some(&mut wm), hwnd));
        assert_eq!(dlg.active_subdialog, Some("Keyboard Layout Properties"));

        assert!(dlg.language_bar_visible);
        assert!(dlg.handle_command(IDC_BTN_LANGUAGE_BAR, &mut pipe, Some(&mut wm), hwnd));
        assert!(!dlg.language_bar_visible);

        assert!(!dlg.shift_cancels_caps_lock);
        assert!(dlg.handle_command(IDC_BTN_KEY_SETTINGS, &mut pipe, Some(&mut wm), hwnd));
        assert!(dlg.shift_cancels_caps_lock);
    }

    #[test]
    fn render_ime_popup_invokes_host_truetype_text_renderer() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        static MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            max_x: i32,
        ) {
            DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
            let h = (buf.len() / (stride_px * 4)) as i32;
            let span = (text.chars().count() as i32 * 6).min((max_x - x).max(0));
            for dx in 0..span {
                let px = x + dx;
                let py = y + 2;
                if px >= 0 && px < stride_px as i32 && py >= 0 && py < h {
                    let off = ((py as usize) * stride_px + (px as usize)) * 4;
                    buf[off..off + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
            (text.chars().count() as i32) * 6
        }

        DRAW_CALLS.store(0, Ordering::SeqCst);
        MEASURE_CALLS.store(0, Ordering::SeqCst);

        use crate::ui_dlls::imm32::ImmPoint;

        let (mut wm, hwnd) = make_wm_and_window();
        let mut pipe = KbdImePipeline::new();
        pipe.load_keyboard_layout_w(Some(&mut wm), 1, hwnd, "00000411", KLF_ACTIVATE);
        let himc = pipe.imm_get_context(hwnd as Hwnd).unwrap();
        pipe.imm_set_open_status(himc, true);
        pipe.imm_set_composition_window(
            himc,
            CompositionForm {
                style: 0x0002,
                current_pos: ImmPoint { x: 40, y: 40 },
                ..CompositionForm::default()
            },
        );
        let none = make_key_state(&[], &[]);
        for vk in [VK_N, VK_I, VK_H, VK_O, VK_N, VK_SPACE] {
            pipe.translate_message(&mut wm, 1, &keydown_msg(hwnd, vk), &none);
        }
        let layout = pipe.compute_ime_popup_layout(himc, 1, 640, 480);

        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let palette = ImePopupPalette::default();
        let surf = render_ime_popup(&layout, &palette);

        assert!(surf.width > 0 && surf.height > 0);
        assert!(
            DRAW_CALLS.load(Ordering::SeqCst) >= 5,
            "expected host TrueType draw_text_rgba32 calls for badge, composition, candidates, and footer"
        );
        assert!(
            MEASURE_CALLS.load(Ordering::SeqCst) >= 5,
            "expected host TrueType measure_text_px calls"
        );
        assert!(surf.pixels.contains(&palette.text));
    }
}
