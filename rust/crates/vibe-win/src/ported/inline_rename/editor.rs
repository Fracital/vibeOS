#![forbid(unsafe_code)]

//! 1:1 port of Windows NT 5.1 `ListView_OnEditLabel` / `SHRename` inline label
//! editing (`shell/comctl32/v6/lvicon.c` + `shell/shell32/path.c` +
//! `shell/shell32/shlexec.c`).
//!
//! Pure `core` + `alloc` implementation shared by both `vibe-box` and `vibe-wasm`.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

// PORT-REF: comctl32.dll:commctrl.h:LVM_EDITLABELW
pub const LVM_FIRST: u32 = 0x1000;
pub const LVM_EDITLABELA: u32 = LVM_FIRST + 23;
pub const LVM_GETEDITCONTROL: u32 = LVM_FIRST + 24;
pub const LVM_EDITLABELW: u32 = LVM_FIRST + 118;
pub const LVM_EDITLABEL: u32 = LVM_EDITLABELW;
pub const LVM_CANCELEDITLABEL: u32 = LVM_FIRST + 179;

// PORT-REF: comctl32.dll:commctrl.h:LVN_BEGINLABELEDITW
pub const LVN_FIRST: u32 = 0u32.wrapping_sub(100);
pub const LVN_BEGINLABELEDITA: u32 = LVN_FIRST.wrapping_sub(5);
pub const LVN_ENDLABELEDITA: u32 = LVN_FIRST.wrapping_sub(6);
pub const LVN_BEGINLABELEDITW: u32 = LVN_FIRST.wrapping_sub(75);
pub const LVN_ENDLABELEDITW: u32 = LVN_FIRST.wrapping_sub(76);
pub const LVN_BEGINLABELEDIT: u32 = LVN_BEGINLABELEDITW;
pub const LVN_ENDLABELEDIT: u32 = LVN_ENDLABELEDITW;

// PORT-REF: user32.dll:winuser.h:EM_SETSEL
pub const EM_GETSEL: u32 = 0x00B0;
pub const EM_SETSEL: u32 = 0x00B1;
pub const EM_LIMITTEXT: u32 = 0x00C5;
pub const EM_SHOWBALLOONTIP: u32 = 0x1503;
pub const EM_HIDEBALLOONTIP: u32 = 0x1504;

// PORT-REF: user32.dll:caret.c:GetCaretBlinkTime
/// Default Windows caret blink interval in milliseconds (`GetCaretBlinkTime()`).
pub const CARET_BLINK_MS: u32 = 530;

/// Default balloon tooltip display duration in milliseconds.
pub const BALLOON_TIMEOUT_MS: u32 = 5000;

/// Maximum single path component length on NTFS / FAT32.
pub const MAX_FILENAME_LEN: usize = 255;

// Win32 virtual key codes handled by the inline label editor.
pub const VK_BACK: u32 = 0x08;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_END: u32 = 0x23;
pub const VK_HOME: u32 = 0x24;
pub const VK_LEFT: u32 = 0x25;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_A: u32 = 0x41;
pub const VK_C: u32 = 0x43;
pub const VK_V: u32 = 0x56;
pub const VK_X: u32 = 0x58;
pub const VK_F2: u32 = 0x71;

/// Exact Windows Explorer balloon tooltip message for illegal filename characters.
// PORT-REF: shell32.dll:shell32.rc:IDS_INVALID_FILENAME_CHARS
pub const ILLEGAL_CHARS_TOOLTIP: &str =
    "A file name can't contain any of the following characters:\n\\ / : * ? \" < > |";

/// Exact Windows Shell message for reserved DOS device names (`CON`, `NUL`, etc.).
// PORT-REF: shell32.dll:path.c:PathCleanupSpec
pub const RESERVED_DEVICE_NAME_TOOLTIP: &str = "The specified device name is invalid.";

/// Exact Windows Shell message when a filename consists only of dots or spaces.
// PORT-REF: shell32.dll:path.c:PathCleanupSpec
pub const EMPTY_NAME_TOOLTIP: &str = "You must type a file name.";

/// Characters disallowed in Windows filenames.
pub const ILLEGAL_FILENAME_CHARS: [char; 9] = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];

/// Reserved DOS device names disallowed as filenames (with or without extensions).
pub const RESERVED_DOS_DEVICE_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

// Selection and era border colors in 0xAARRGGBB format.
pub const COLOR_WHITE: u32 = 0xFFFF_FFFF;
pub const COLOR_BLACK: u32 = 0xFF00_0000;
pub const COLOR_SELECTION_BG: u32 = 0xFF00_78D7;
pub const COLOR_CLASSIC_BORDER: u32 = 0xFF00_0000;
pub const COLOR_XP_BORDER: u32 = 0xFF7F_9DB9;
pub const COLOR_VISTA7_BORDER: u32 = 0xFF3C_7FB1;
pub const COLOR_WIN10_BORDER: u32 = 0xFF00_78D7;
pub const COLOR_WIN11_BORDER: u32 = 0xFF86_8686;
pub const COLOR_WIN11_ACCENT: u32 = 0xFF00_67C0;
pub const COLOR_WIN11_TEXT: u32 = 0xFF1A_1A1A;
pub const COLOR_BALLOON_BG: u32 = 0xFFFF_FFE1;
pub const COLOR_BALLOON_BORDER: u32 = 0xFF76_7676;

/// Rectangle in client coordinates (pixels).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RenameRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl RenameRect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(&self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(&self) -> i32 {
        self.y + self.height
    }

    pub const fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Modifier key state passed alongside `WM_KEYDOWN` or mouse events.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyModifiers {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

/// Windows visual style era for inline `Edit` box rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RenameThemeEra {
    Classic,
    Xp,
    Vista7,
    #[default]
    Win10,
    Win11,
}

/// Reason a candidate filename failed Windows validation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenameErrorKind {
    IllegalCharacters,
    ReservedDeviceName,
    EmptyName,
    TooLong,
}

/// Result of validating a candidate Windows filename.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenameValidationError {
    pub kind: RenameErrorKind,
    pub message: &'static str,
}

/// Active balloon tooltip state (`EM_SHOWBALLOONTIP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BalloonTip {
    pub title: String,
    pub message: String,
    pub remaining_ms: u32,
}

/// Outcome returned by inline rename input and lifecycle methods.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RenameOutcome {
    /// Edit session remains active with no commit or cancel.
    Active,
    /// User committed a valid new name (`Enter` or click outside).
    Committed { target_id: u64, new_name: String },
    /// User cancelled editing (`Escape` or empty revert); original name is untouched.
    Cancelled,
    /// Commit was rejected by Windows filename validation; edit stays open with balloon tip.
    InvalidName {
        kind: RenameErrorKind,
        message: &'static str,
    },
    /// User executed `Ctrl+C` or `Ctrl+X` with a non-empty selection.
    ClipboardWrite(String),
}

/// Era-matched draw call emitted by [`InlineRenameEditor::emit_draw_calls`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RenameDrawCall {
    FillRect {
        rect: RenameRect,
        color: u32,
    },
    FillRoundedRect {
        rect: RenameRect,
        radius: i32,
        color: u32,
    },
    StrokeRect {
        rect: RenameRect,
        color: u32,
        thickness: i32,
    },
    StrokeRoundedRect {
        rect: RenameRect,
        radius: i32,
        color: u32,
        thickness: i32,
    },
    DrawLine {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color: u32,
        thickness: i32,
    },
    DrawText {
        rect: RenameRect,
        text: String,
        color: u32,
        font_family: &'static str,
        font_size: i32,
    },
    BalloonTooltip {
        anchor_x: i32,
        anchor_y: i32,
        rect: RenameRect,
        title: String,
        message: String,
        bg_color: u32,
        border_color: u32,
        text_color: u32,
    },
}

/// Converts a Unicode scalar (character) index into a UTF-8 byte offset.
fn char_to_byte_idx(s: &str, char_idx: usize) -> usize {
    if char_idx == 0 {
        return 0;
    }
    s.char_indices()
        .nth(char_idx)
        .map(|(byte_idx, _)| byte_idx)
        .unwrap_or(s.len())
}

/// Returns the number of Unicode scalar values in `s`.
fn char_len(s: &str) -> usize {
    s.chars().count()
}

/// Computes the initial selection range `(anchor, caret)` for `LVN_BEGINLABELEDIT`.
///
/// For files with an extension (`is_file_with_ext == true`), selects only the
/// stem before the last `.` (excluding leading dotfiles such as `.gitignore`).
/// For folders and shortcuts (`is_file_with_ext == false`), selects the entire name.
// PORT-REF: comctl32.dll:lvicon.c:ListView_OnEditLabel
pub fn initial_selection_range(name: &str, is_file_with_ext: bool) -> (usize, usize) {
    let total = char_len(name);
    if !is_file_with_ext || total == 0 {
        return (0, total);
    }

    let mut last_dot_char_idx: Option<usize> = None;
    for (idx, ch) in name.chars().enumerate() {
        if ch == '.' {
            last_dot_char_idx = Some(idx);
        }
    }

    match last_dot_char_idx {
        Some(dot_idx) if dot_idx > 0 => (0, dot_idx),
        _ => (0, total),
    }
}

/// Returns true if `ch` is disallowed in a Windows filename.
// PORT-REF: shell32.dll:path.c:PathCleanupSpec
pub fn is_illegal_filename_char(ch: char) -> bool {
    (ch as u32) < 0x20 || ILLEGAL_FILENAME_CHARS.contains(&ch)
}

/// Returns true if `name` matches a reserved DOS device name (case-insensitive,
/// ignoring any extension after the first `.`).
// PORT-REF: shell32.dll:path.c:PathCleanupSpec
pub fn is_reserved_dos_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("");
    if stem.is_empty() || stem.len() > 4 {
        return false;
    }
    let upper = stem.to_ascii_uppercase();
    RESERVED_DOS_DEVICE_NAMES.contains(&upper.as_str())
}

/// Validates and normalizes a candidate filename according to Windows Shell rules.
///
/// Trims trailing dots and spaces, rejects illegal characters
/// (`\ / : * ? " < > |` and ASCII control chars), rejects reserved DOS device
/// names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`), and enforces
/// the 255-character component limit.
// PORT-REF: shell32.dll:shlexec.c:SHRename
pub fn validate_filename(raw: &str) -> Result<String, RenameValidationError> {
    if raw.chars().any(is_illegal_filename_char) {
        return Err(RenameValidationError {
            kind: RenameErrorKind::IllegalCharacters,
            message: ILLEGAL_CHARS_TOOLTIP,
        });
    }

    let trimmed = raw.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        return Err(RenameValidationError {
            kind: RenameErrorKind::EmptyName,
            message: EMPTY_NAME_TOOLTIP,
        });
    }

    if char_len(trimmed) > MAX_FILENAME_LEN {
        return Err(RenameValidationError {
            kind: RenameErrorKind::TooLong,
            message: "The file name would be too long for the destination folder.",
        });
    }

    if is_reserved_dos_device_name(trimmed) {
        return Err(RenameValidationError {
            kind: RenameErrorKind::ReservedDeviceName,
            message: RESERVED_DEVICE_NAME_TOOLTIP,
        });
    }

    Ok(trimmed.to_string())
}

/// Active inline rename session (`LVM_EDITLABEL` edit control state).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenameSession {
    pub target_id: u64,
    pub original_name: String,
    pub buffer: String,
    pub is_file_with_ext: bool,
    pub rect: RenameRect,
    /// Selection anchor as a character index in `buffer`.
    pub sel_anchor: usize,
    /// Caret position as a character index in `buffer`.
    pub caret: usize,
    /// Whether the blinking caret is currently visible.
    pub caret_visible: bool,
    /// Milliseconds accumulated since the last caret blink toggle.
    pub caret_elapsed_ms: u32,
    /// True while dragging a mouse selection inside `rect`.
    pub mouse_selecting: bool,
    /// Active validation balloon tooltip, if any.
    pub balloon_tip: Option<BalloonTip>,
}

impl RenameSession {
    /// Returns `(start, end)` character indices with `start <= end`.
    pub fn selection_bounds(&self) -> (usize, usize) {
        if self.sel_anchor <= self.caret {
            (self.sel_anchor, self.caret)
        } else {
            (self.caret, self.sel_anchor)
        }
    }

    /// Returns true if one or more characters are selected.
    pub fn has_selection(&self) -> bool {
        self.sel_anchor != self.caret
    }

    /// Returns the currently selected slice of `buffer`.
    pub fn selected_text(&self) -> &str {
        let (start, end) = self.selection_bounds();
        let b_start = char_to_byte_idx(&self.buffer, start);
        let b_end = char_to_byte_idx(&self.buffer, end);
        &self.buffer[b_start..b_end]
    }
}

/// Stateful inline rename controller for desktop icons and File Explorer items.
// PORT-REF: comctl32.dll:lvicon.c:ListView_EditWndProc
#[derive(Debug, Clone, Default)]
pub struct InlineRenameEditor {
    session: Option<RenameSession>,
    clipboard: String,
    /// Average glyph advance in pixels used for hit-testing and draw call geometry.
    char_width_px: i32,
}

impl InlineRenameEditor {
    /// Creates an idle inline rename editor.
    pub fn new() -> Self {
        Self {
            session: None,
            clipboard: String::new(),
            char_width_px: 7,
        }
    }

    /// Overrides the average character advance in pixels (clamped to `>= 4`).
    pub fn set_char_width_px(&mut self, width: i32) {
        self.char_width_px = width.max(4);
    }

    /// Returns true if an inline rename edit box is currently open.
    pub fn is_active(&self) -> bool {
        self.session.is_some()
    }

    /// Returns the active rename session, if any.
    pub fn session(&self) -> Option<&RenameSession> {
        self.session.as_ref()
    }

    /// Returns the internal clipboard contents.
    pub fn clipboard(&self) -> &str {
        &self.clipboard
    }

    /// Sets the internal clipboard contents (for syncing with host OS clipboard).
    pub fn set_clipboard(&mut self, text: impl Into<String>) {
        self.clipboard = text.into();
    }

    /// Begins an inline rename session (`LVM_EDITLABEL` / `F2` / Right-Click -> Rename).
    ///
    /// Automatically selects only the filename stem before the last `.` when
    /// `is_file_with_ext` is true, or the entire name for folders and shortcuts.
    // PORT-REF: comctl32.dll:lvicon.c:ListView_OnEditLabel
    pub fn begin_rename(
        &mut self,
        target_id: u64,
        current_name: &str,
        is_file_with_ext: bool,
        rect: RenameRect,
    ) {
        let (sel_anchor, caret) = initial_selection_range(current_name, is_file_with_ext);
        self.session = Some(RenameSession {
            target_id,
            original_name: current_name.to_string(),
            buffer: current_name.to_string(),
            is_file_with_ext,
            rect,
            sel_anchor,
            caret,
            caret_visible: true,
            caret_elapsed_ms: 0,
            mouse_selecting: false,
            balloon_tip: None,
        });
    }

    /// Updates the edit box bounding rectangle (e.g. after scroll or layout resize).
    pub fn set_rect(&mut self, rect: RenameRect) {
        if let Some(s) = self.session.as_mut() {
            s.rect = rect;
        }
    }

    /// Advances the caret blink timer (`530ms`) and balloon tooltip timeout.
    // PORT-REF: user32.dll:caret.c:GetCaretBlinkTime
    pub fn tick(&mut self, delta_ms: u32) {
        let Some(s) = self.session.as_mut() else {
            return;
        };

        if delta_ms > 0 {
            let total = s.caret_elapsed_ms.saturating_add(delta_ms);
            let toggles = total / CARET_BLINK_MS;
            if toggles % 2 == 1 {
                s.caret_visible = !s.caret_visible;
            }
            s.caret_elapsed_ms = total % CARET_BLINK_MS;
        }

        if let Some(tip) = s.balloon_tip.as_mut() {
            if delta_ms >= tip.remaining_ms {
                s.balloon_tip = None;
            } else {
                tip.remaining_ms -= delta_ms;
            }
        }
    }

    /// Inserts a printable character, replacing any active selection (`WM_CHAR`).
    // PORT-REF: comctl32.dll:lvicon.c:ListView_EditWndProc
    pub fn on_char(&mut self, ch: char) -> RenameOutcome {
        let Some(s) = self.session.as_mut() else {
            return RenameOutcome::Cancelled;
        };

        // Ignore control characters (Backspace/Enter/Escape/Ctrl chords are handled by on_key_down).
        if ch.is_control() {
            return RenameOutcome::Active;
        }

        s.balloon_tip = None;
        Self::replace_selection_with_char(s, ch);
        Self::reset_caret_blink(s);
        RenameOutcome::Active
    }

    /// Handles `WM_KEYDOWN` editing, navigation, clipboard shortcuts, Enter, and Escape.
    // PORT-REF: comctl32.dll:lvicon.c:ListView_EditWndProc
    pub fn on_key_down(&mut self, vk: u32, mods: KeyModifiers) -> RenameOutcome {
        if self.session.is_none() {
            return RenameOutcome::Cancelled;
        }

        // Ctrl shortcuts (without Alt).
        if mods.ctrl && !mods.alt {
            match vk {
                VK_A => {
                    if let Some(s) = self.session.as_mut() {
                        s.sel_anchor = 0;
                        s.caret = char_len(&s.buffer);
                        Self::reset_caret_blink(s);
                    }
                    return RenameOutcome::Active;
                }
                VK_C => {
                    let copied = self
                        .session
                        .as_ref()
                        .filter(|s| s.has_selection())
                        .map(|s| s.selected_text().to_string());
                    if let Some(text) = copied {
                        self.clipboard = text.clone();
                        return RenameOutcome::ClipboardWrite(text);
                    }
                    return RenameOutcome::Active;
                }
                VK_X => {
                    let cut = self.session.as_mut().and_then(|s| {
                        if !s.has_selection() {
                            return None;
                        }
                        let text = s.selected_text().to_string();
                        Self::delete_selection(s);
                        s.balloon_tip = None;
                        Self::reset_caret_blink(s);
                        Some(text)
                    });
                    if let Some(text) = cut {
                        self.clipboard = text.clone();
                        return RenameOutcome::ClipboardWrite(text);
                    }
                    return RenameOutcome::Active;
                }
                VK_V => {
                    let text = self.clipboard.clone();
                    return self.paste(&text);
                }
                _ => {}
            }
        }

        match vk {
            VK_RETURN => self.commit(),
            VK_ESCAPE => self.cancel(),
            VK_BACK => {
                if let Some(s) = self.session.as_mut() {
                    s.balloon_tip = None;
                    if s.has_selection() {
                        Self::delete_selection(s);
                    } else if s.caret > 0 {
                        let b_start = char_to_byte_idx(&s.buffer, s.caret - 1);
                        let b_end = char_to_byte_idx(&s.buffer, s.caret);
                        s.buffer.replace_range(b_start..b_end, "");
                        s.caret -= 1;
                        s.sel_anchor = s.caret;
                    }
                    Self::reset_caret_blink(s);
                }
                RenameOutcome::Active
            }
            VK_DELETE => {
                if let Some(s) = self.session.as_mut() {
                    s.balloon_tip = None;
                    let total = char_len(&s.buffer);
                    if s.has_selection() {
                        Self::delete_selection(s);
                    } else if s.caret < total {
                        let b_start = char_to_byte_idx(&s.buffer, s.caret);
                        let b_end = char_to_byte_idx(&s.buffer, s.caret + 1);
                        s.buffer.replace_range(b_start..b_end, "");
                    }
                    Self::reset_caret_blink(s);
                }
                RenameOutcome::Active
            }
            VK_LEFT => {
                if let Some(s) = self.session.as_mut() {
                    if mods.shift {
                        s.caret = s.caret.saturating_sub(1);
                    } else if s.has_selection() {
                        let (start, _) = s.selection_bounds();
                        s.caret = start;
                        s.sel_anchor = start;
                    } else {
                        s.caret = s.caret.saturating_sub(1);
                        s.sel_anchor = s.caret;
                    }
                    Self::reset_caret_blink(s);
                }
                RenameOutcome::Active
            }
            VK_RIGHT => {
                if let Some(s) = self.session.as_mut() {
                    let total = char_len(&s.buffer);
                    if mods.shift {
                        s.caret = (s.caret + 1).min(total);
                    } else if s.has_selection() {
                        let (_, end) = s.selection_bounds();
                        s.caret = end;
                        s.sel_anchor = end;
                    } else {
                        s.caret = (s.caret + 1).min(total);
                        s.sel_anchor = s.caret;
                    }
                    Self::reset_caret_blink(s);
                }
                RenameOutcome::Active
            }
            VK_HOME => {
                if let Some(s) = self.session.as_mut() {
                    s.caret = 0;
                    if !mods.shift {
                        s.sel_anchor = 0;
                    }
                    Self::reset_caret_blink(s);
                }
                RenameOutcome::Active
            }
            VK_END => {
                if let Some(s) = self.session.as_mut() {
                    let total = char_len(&s.buffer);
                    s.caret = total;
                    if !mods.shift {
                        s.sel_anchor = total;
                    }
                    Self::reset_caret_blink(s);
                }
                RenameOutcome::Active
            }
            _ => RenameOutcome::Active,
        }
    }

    /// Pastes text at the current caret, replacing any selection and stripping newlines.
    pub fn paste(&mut self, text: &str) -> RenameOutcome {
        let Some(s) = self.session.as_mut() else {
            return RenameOutcome::Cancelled;
        };

        let sanitized: String = text.chars().filter(|&c| c != '\r' && c != '\n').collect();
        if sanitized.is_empty() {
            return RenameOutcome::Active;
        }

        s.balloon_tip = None;
        if s.has_selection() {
            Self::delete_selection(s);
        }

        let current_len = char_len(&s.buffer);
        let available = MAX_FILENAME_LEN.saturating_sub(current_len);
        if available > 0 {
            let to_insert: String = sanitized.chars().take(available).collect();
            let inserted_chars = char_len(&to_insert);
            let byte_pos = char_to_byte_idx(&s.buffer, s.caret);
            s.buffer.insert_str(byte_pos, &to_insert);
            s.caret += inserted_chars;
            s.sel_anchor = s.caret;
        }

        Self::reset_caret_blink(s);
        RenameOutcome::Active
    }

    /// Handles mouse press: clicks outside commit the edit; clicks inside position the caret.
    // PORT-REF: comctl32.dll:lvicon.c:ListView_DismissEdit
    pub fn on_mouse_down(&mut self, x: i32, y: i32, mods: KeyModifiers) -> RenameOutcome {
        let Some(s) = self.session.as_ref() else {
            return RenameOutcome::Cancelled;
        };

        if !s.rect.contains(x, y) {
            return self.commit();
        }

        let char_w = self.char_width_px.max(4);
        if let Some(s) = self.session.as_mut() {
            let idx = Self::hit_test_char_index(s, x, char_w);
            s.caret = idx;
            if !mods.shift {
                s.sel_anchor = idx;
            }
            s.mouse_selecting = true;
            Self::reset_caret_blink(s);
        }

        RenameOutcome::Active
    }

    /// Extends selection while dragging inside the edit box.
    pub fn on_mouse_move(&mut self, x: i32, _y: i32) {
        let char_w = self.char_width_px.max(4);
        if let Some(s) = self.session.as_mut() {
            if s.mouse_selecting {
                s.caret = Self::hit_test_char_index(s, x, char_w);
                Self::reset_caret_blink(s);
            }
        }
    }

    /// Ends mouse drag selection.
    pub fn on_mouse_up(&mut self) {
        if let Some(s) = self.session.as_mut() {
            s.mouse_selecting = false;
        }
    }

    /// Commits on focus loss (`WM_KILLFOCUS`), matching `ListView_DismissEdit`.
    // PORT-REF: comctl32.dll:lvicon.c:ListView_DismissEdit
    pub fn on_focus_lost(&mut self) -> RenameOutcome {
        self.commit()
    }

    /// Validates and commits the current buffer (`Enter` / click outside / `WM_KILLFOCUS`).
    // PORT-REF: comctl32.dll:lvicon.c:ListView_DismissEdit
    pub fn commit(&mut self) -> RenameOutcome {
        let Some(s) = self.session.as_mut() else {
            return RenameOutcome::Cancelled;
        };

        // Clearing the entire edit box and pressing Enter reverts to the original name.
        if s.buffer.is_empty() {
            self.session = None;
            return RenameOutcome::Cancelled;
        }

        match validate_filename(&s.buffer) {
            Ok(new_name) => {
                let target_id = s.target_id;
                self.session = None;
                RenameOutcome::Committed {
                    target_id,
                    new_name,
                }
            }
            Err(err) => {
                s.balloon_tip = Some(BalloonTip {
                    title: String::new(),
                    message: err.message.to_string(),
                    remaining_ms: BALLOON_TIMEOUT_MS,
                });
                Self::reset_caret_blink(s);
                RenameOutcome::InvalidName {
                    kind: err.kind,
                    message: err.message,
                }
            }
        }
    }

    /// Cancels editing (`Escape` / `LVM_CANCELEDITLABEL`), leaving the original name untouched.
    // PORT-REF: comctl32.dll:lvicon.c:ListView_DismissEdit
    pub fn cancel(&mut self) -> RenameOutcome {
        self.session = None;
        RenameOutcome::Cancelled
    }

    /// Emits era-matched draw calls for the active inline `Edit` box, selection highlight,
    /// blinking caret, and optional validation balloon tooltip.
    pub fn emit_draw_calls(&self, era: RenameThemeEra) -> Vec<RenameDrawCall> {
        let Some(s) = self.session.as_ref() else {
            return Vec::new();
        };

        let mut calls = Vec::new();
        let rect = s.rect;
        let pad_x = 3;
        let pad_y = 2;
        let char_w = self.char_width_px.max(4);

        let (font_family, font_size, text_color) = match era {
            RenameThemeEra::Classic => ("MS Sans Serif", 11, COLOR_BLACK),
            RenameThemeEra::Xp => ("Tahoma", 11, COLOR_BLACK),
            RenameThemeEra::Vista7 => ("Segoe UI", 12, COLOR_BLACK),
            RenameThemeEra::Win10 => ("Segoe UI", 12, COLOR_BLACK),
            RenameThemeEra::Win11 => ("Segoe UI Variable", 12, COLOR_WIN11_TEXT),
        };

        // 1. Background and era-matched border.
        match era {
            RenameThemeEra::Classic => {
                calls.push(RenameDrawCall::FillRect {
                    rect,
                    color: COLOR_WHITE,
                });
                calls.push(RenameDrawCall::StrokeRect {
                    rect,
                    color: COLOR_CLASSIC_BORDER,
                    thickness: 1,
                });
            }
            RenameThemeEra::Xp => {
                calls.push(RenameDrawCall::FillRect {
                    rect,
                    color: COLOR_WHITE,
                });
                calls.push(RenameDrawCall::StrokeRect {
                    rect,
                    color: COLOR_XP_BORDER,
                    thickness: 1,
                });
            }
            RenameThemeEra::Vista7 => {
                calls.push(RenameDrawCall::FillRect {
                    rect,
                    color: COLOR_WHITE,
                });
                calls.push(RenameDrawCall::StrokeRect {
                    rect,
                    color: COLOR_VISTA7_BORDER,
                    thickness: 1,
                });
            }
            RenameThemeEra::Win10 => {
                calls.push(RenameDrawCall::FillRect {
                    rect,
                    color: COLOR_WHITE,
                });
                calls.push(RenameDrawCall::StrokeRect {
                    rect,
                    color: COLOR_WIN10_BORDER,
                    thickness: 1,
                });
            }
            RenameThemeEra::Win11 => {
                calls.push(RenameDrawCall::FillRoundedRect {
                    rect,
                    radius: 4,
                    color: COLOR_WHITE,
                });
                calls.push(RenameDrawCall::StrokeRoundedRect {
                    rect,
                    radius: 4,
                    color: COLOR_WIN11_BORDER,
                    thickness: 1,
                });
                // 2px Win 11 bottom accent bar (#0067C0).
                let accent_rect = RenameRect::new(
                    rect.x + 1,
                    (rect.bottom() - 2).max(rect.y),
                    (rect.width - 2).max(0),
                    2,
                );
                calls.push(RenameDrawCall::FillRect {
                    rect: accent_rect,
                    color: COLOR_WIN11_ACCENT,
                });
            }
        }

        let text_x = rect.x + pad_x;
        let text_y = rect.y + pad_y;
        let text_h = (rect.height - pad_y * 2).max(1);
        let max_text_right = (rect.right() - pad_x).max(text_x);

        // 2. Selection highlight (#0078D7) and text runs.
        let (sel_start, sel_end) = s.selection_bounds();
        if sel_start < sel_end {
            let sel_x = text_x + (sel_start as i32) * char_w;
            let sel_w = ((sel_end - sel_start) as i32) * char_w;
            let clamped_w = sel_w.min((max_text_right - sel_x).max(0));
            if clamped_w > 0 {
                calls.push(RenameDrawCall::FillRect {
                    rect: RenameRect::new(sel_x, text_y, clamped_w, text_h),
                    color: COLOR_SELECTION_BG,
                });
            }

            let b_start = char_to_byte_idx(&s.buffer, sel_start);
            let b_end = char_to_byte_idx(&s.buffer, sel_end);
            let prefix = &s.buffer[..b_start];
            let selected = &s.buffer[b_start..b_end];
            let suffix = &s.buffer[b_end..];

            if !prefix.is_empty() {
                calls.push(RenameDrawCall::DrawText {
                    rect: RenameRect::new(text_x, text_y, (sel_x - text_x).max(0), text_h),
                    text: prefix.to_string(),
                    color: text_color,
                    font_family,
                    font_size,
                });
            }
            if !selected.is_empty() {
                calls.push(RenameDrawCall::DrawText {
                    rect: RenameRect::new(sel_x, text_y, clamped_w, text_h),
                    text: selected.to_string(),
                    color: COLOR_WHITE,
                    font_family,
                    font_size,
                });
            }
            if !suffix.is_empty() {
                let suffix_x = sel_x + sel_w;
                let suffix_w = (max_text_right - suffix_x).max(0);
                calls.push(RenameDrawCall::DrawText {
                    rect: RenameRect::new(suffix_x, text_y, suffix_w, text_h),
                    text: suffix.to_string(),
                    color: text_color,
                    font_family,
                    font_size,
                });
            }
        } else if !s.buffer.is_empty() {
            calls.push(RenameDrawCall::DrawText {
                rect: RenameRect::new(text_x, text_y, (max_text_right - text_x).max(0), text_h),
                text: s.buffer.clone(),
                color: text_color,
                font_family,
                font_size,
            });
        }

        // 3. Blinking caret.
        if s.caret_visible {
            let caret_x = (text_x + (s.caret as i32) * char_w).min(max_text_right);
            calls.push(RenameDrawCall::DrawLine {
                x1: caret_x,
                y1: text_y,
                x2: caret_x,
                y2: text_y + text_h,
                color: COLOR_BLACK,
                thickness: 1,
            });
        }

        // 4. Validation balloon tooltip (EM_SHOWBALLOONTIP).
        if let Some(tip) = s.balloon_tip.as_ref() {
            let anchor_x = rect.x + (rect.width / 2);
            let anchor_y = rect.bottom();
            let tip_rect = RenameRect::new(rect.x, anchor_y + 6, 320, 48);
            calls.push(RenameDrawCall::BalloonTooltip {
                anchor_x,
                anchor_y,
                rect: tip_rect,
                title: tip.title.clone(),
                message: tip.message.clone(),
                bg_color: COLOR_BALLOON_BG,
                border_color: COLOR_BALLOON_BORDER,
                text_color: COLOR_BLACK,
            });
        }

        calls
    }

    fn delete_selection(s: &mut RenameSession) {
        let (start, end) = s.selection_bounds();
        if start == end {
            return;
        }
        let b_start = char_to_byte_idx(&s.buffer, start);
        let b_end = char_to_byte_idx(&s.buffer, end);
        s.buffer.replace_range(b_start..b_end, "");
        s.caret = start;
        s.sel_anchor = start;
    }

    fn replace_selection_with_char(s: &mut RenameSession, ch: char) {
        if s.has_selection() {
            Self::delete_selection(s);
        }
        if char_len(&s.buffer) >= MAX_FILENAME_LEN {
            return;
        }
        let byte_pos = char_to_byte_idx(&s.buffer, s.caret);
        s.buffer.insert(byte_pos, ch);
        s.caret += 1;
        s.sel_anchor = s.caret;
    }

    fn reset_caret_blink(s: &mut RenameSession) {
        s.caret_visible = true;
        s.caret_elapsed_ms = 0;
    }

    fn hit_test_char_index(s: &RenameSession, px: i32, char_w: i32) -> usize {
        let text_x = s.rect.x + 3;
        let rel = (px - text_x).max(0);
        let idx = ((rel + char_w / 2) / char_w) as usize;
        idx.min(char_len(&s.buffer))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_RECT: RenameRect = RenameRect::new(40, 120, 140, 22);

    #[test]
    fn begin_rename_selects_stem_only_for_files_with_extension() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(1, "notes.txt", true, SAMPLE_RECT);

        let s = editor.session().expect("session should be active");
        assert_eq!(s.selection_bounds(), (0, 5));
        assert_eq!(s.selected_text(), "notes");

        // Multi-dot filename selects everything before the last dot.
        editor.begin_rename(2, "backup.2026.tar.gz", true, SAMPLE_RECT);
        let s = editor.session().unwrap();
        assert_eq!(s.selected_text(), "backup.2026.tar");

        // Leading dotfile selects full name.
        editor.begin_rename(3, ".gitignore", true, SAMPLE_RECT);
        let s = editor.session().unwrap();
        assert_eq!(s.selected_text(), ".gitignore");

        // Folder / shortcut selects full name even if it contains a dot.
        editor.begin_rename(4, "Projects.v2", false, SAMPLE_RECT);
        let s = editor.session().unwrap();
        assert_eq!(s.selected_text(), "Projects.v2");
    }

    #[test]
    fn typing_replaces_selected_stem_preserving_extension() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(7, "notes.txt", true, SAMPLE_RECT);

        for ch in "todo".chars() {
            assert_eq!(editor.on_char(ch), RenameOutcome::Active);
        }

        assert_eq!(editor.session().unwrap().buffer, "todo.txt");
        let outcome = editor.on_key_down(VK_RETURN, KeyModifiers::default());
        assert_eq!(
            outcome,
            RenameOutcome::Committed {
                target_id: 7,
                new_name: "todo.txt".to_string(),
            }
        );
        assert!(!editor.is_active());
    }

    #[test]
    fn backspace_delete_and_navigation_with_shift_selection() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(10, "abcdef", false, SAMPLE_RECT);

        let none = KeyModifiers::default();
        let shift = KeyModifiers {
            shift: true,
            ..Default::default()
        };

        // Right collapses selection to end.
        editor.on_key_down(VK_RIGHT, none);
        assert_eq!(editor.session().unwrap().caret, 6);
        assert!(!editor.session().unwrap().has_selection());

        // Backspace removes 'f'.
        editor.on_key_down(VK_BACK, none);
        assert_eq!(editor.session().unwrap().buffer, "abcde");

        // Home moves to 0, Delete removes 'a'.
        editor.on_key_down(VK_HOME, none);
        editor.on_key_down(VK_DELETE, none);
        assert_eq!(editor.session().unwrap().buffer, "bcde");

        // Shift+Right x2 selects "bc", then typing 'X' replaces it.
        editor.on_key_down(VK_RIGHT, shift);
        editor.on_key_down(VK_RIGHT, shift);
        assert_eq!(editor.session().unwrap().selected_text(), "bc");
        editor.on_char('X');
        assert_eq!(editor.session().unwrap().buffer, "Xde");

        // End + Shift+Left selects 'e'.
        editor.on_key_down(VK_END, none);
        editor.on_key_down(VK_LEFT, shift);
        assert_eq!(editor.session().unwrap().selected_text(), "e");
    }

    #[test]
    fn clipboard_shortcuts_select_all_copy_cut_paste() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(20, "readme.md", true, SAMPLE_RECT);

        let ctrl = KeyModifiers {
            ctrl: true,
            ..Default::default()
        };

        // Ctrl+C copies stem "readme".
        assert_eq!(
            editor.on_key_down(VK_C, ctrl),
            RenameOutcome::ClipboardWrite("readme".to_string())
        );

        // Ctrl+A selects all "readme.md".
        editor.on_key_down(VK_A, ctrl);
        assert_eq!(editor.session().unwrap().selected_text(), "readme.md");

        // Ctrl+X cuts all.
        assert_eq!(
            editor.on_key_down(VK_X, ctrl),
            RenameOutcome::ClipboardWrite("readme.md".to_string())
        );
        assert_eq!(editor.session().unwrap().buffer, "");

        // Ctrl+V pastes "readme.md" back.
        editor.on_key_down(VK_V, ctrl);
        assert_eq!(editor.session().unwrap().buffer, "readme.md");
    }

    #[test]
    fn caret_blinks_at_530ms_windows_interval() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(1, "test.txt", true, SAMPLE_RECT);

        assert!(editor.session().unwrap().caret_visible);
        editor.tick(529);
        assert!(editor.session().unwrap().caret_visible);
        editor.tick(1);
        assert!(!editor.session().unwrap().caret_visible);
        editor.tick(530);
        assert!(editor.session().unwrap().caret_visible);
    }

    #[test]
    fn escape_cancels_leaving_original_untouched() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(42, "original.txt", true, SAMPLE_RECT);
        editor.on_char('x');
        assert_eq!(editor.session().unwrap().buffer, "x.txt");

        let outcome = editor.on_key_down(VK_ESCAPE, KeyModifiers::default());
        assert_eq!(outcome, RenameOutcome::Cancelled);
        assert!(!editor.is_active());
    }

    #[test]
    fn trims_trailing_dots_and_spaces_on_commit() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(5, "old", false, SAMPLE_RECT);
        for ch in "report.txt . . ".chars() {
            editor.on_char(ch);
        }

        // Click outside rect commits.
        let outcome = editor.on_mouse_down(5, 5, KeyModifiers::default());
        assert_eq!(
            outcome,
            RenameOutcome::Committed {
                target_id: 5,
                new_name: "report.txt".to_string(),
            }
        );
    }

    #[test]
    fn rejects_illegal_characters_with_exact_windows_balloon_message() {
        for bad in ILLEGAL_FILENAME_CHARS {
            let mut editor = InlineRenameEditor::new();
            editor.begin_rename(9, "doc.txt", true, SAMPLE_RECT);
            editor.on_char('a');
            editor.on_char(bad);
            editor.on_char('b');

            let outcome = editor.on_key_down(VK_RETURN, KeyModifiers::default());
            assert_eq!(
                outcome,
                RenameOutcome::InvalidName {
                    kind: RenameErrorKind::IllegalCharacters,
                    message: ILLEGAL_CHARS_TOOLTIP,
                }
            );
            // Edit stays open and balloon tooltip is populated.
            assert!(editor.is_active());
            let tip = editor
                .session()
                .unwrap()
                .balloon_tip
                .as_ref()
                .expect("balloon tip should be active");
            assert_eq!(
                tip.message,
                "A file name can't contain any of the following characters:\n\\ / : * ? \" < > |"
            );
        }
    }

    #[test]
    fn rejects_reserved_dos_device_names() {
        for name in ["CON", "con", "PRN.txt", "aux.log", "NUL", "COM1", "com9.dat", "LPT1", "lpt9"]
        {
            let err = validate_filename(name).expect_err("reserved DOS name must be rejected");
            assert_eq!(err.kind, RenameErrorKind::ReservedDeviceName);
        }

        // Non-reserved lookalikes are valid.
        for ok in ["COM0", "COM10", "LPT0", "LPT10", "CONSOLE.txt", "null.js"] {
            assert!(validate_filename(ok).is_ok(), "{ok} should be valid");
        }
    }

    #[test]
    fn emits_era_matched_draw_calls_and_balloon_tooltip() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(1, "notes.txt", true, SAMPLE_RECT);

        let classic = editor.emit_draw_calls(RenameThemeEra::Classic);
        assert!(classic.iter().any(|c| matches!(
            c,
            RenameDrawCall::StrokeRect {
                color: COLOR_CLASSIC_BORDER,
                thickness: 1,
                ..
            }
        )));
        assert!(classic.iter().any(|c| matches!(
            c,
            RenameDrawCall::FillRect {
                color: COLOR_SELECTION_BG,
                ..
            }
        )));
        assert!(classic
            .iter()
            .any(|c| matches!(c, RenameDrawCall::DrawLine { .. })));

        let xp = editor.emit_draw_calls(RenameThemeEra::Xp);
        assert!(xp.iter().any(|c| matches!(
            c,
            RenameDrawCall::StrokeRect {
                color: COLOR_XP_BORDER,
                thickness: 1,
                ..
            }
        )));

        let win10 = editor.emit_draw_calls(RenameThemeEra::Win10);
        assert!(win10.iter().any(|c| matches!(
            c,
            RenameDrawCall::StrokeRect {
                color: COLOR_WIN10_BORDER,
                thickness: 1,
                ..
            }
        )));

        let win11 = editor.emit_draw_calls(RenameThemeEra::Win11);
        assert!(win11.iter().any(|c| matches!(
            c,
            RenameDrawCall::StrokeRoundedRect {
                radius: 4,
                ..
            }
        )));
        assert!(win11.iter().any(|c| matches!(
            c,
            RenameDrawCall::FillRect {
                color: COLOR_WIN11_ACCENT,
                rect: RenameRect { height: 2, .. },
            }
        )));

        // Trigger validation error and verify balloon tooltip draw call is emitted.
        editor.on_char(':');
        let _ = editor.commit();
        let with_tip = editor.emit_draw_calls(RenameThemeEra::Win11);
        assert!(with_tip.iter().any(|c| matches!(
            c,
            RenameDrawCall::BalloonTooltip { message, .. } if message == ILLEGAL_CHARS_TOOLTIP
        )));
    }

    #[test]
    fn utf8_multibyte_filenames_edit_safely() {
        let mut editor = InlineRenameEditor::new();
        editor.begin_rename(99, "résumé.docx", true, SAMPLE_RECT);
        assert_eq!(editor.session().unwrap().selected_text(), "résumé");

        editor.on_key_down(VK_RIGHT, KeyModifiers::default());
        editor.on_key_down(VK_BACK, KeyModifiers::default());
        assert_eq!(editor.session().unwrap().buffer, "résum.docx");
    }
}
