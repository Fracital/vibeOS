//! Windows 10/11 ConPTY and ANSI VT100 escape sequence parser.
//!
//! Implements a streaming state machine (`Ground`, `Escape`, `CsiEntry`,
//! `CsiParam`, `OscString`, etc.) that applies cursor movement, erase, scroll,
//! SGR attributes (16-color, 256-color, 24-bit RGB), and OSC 0/2 window title
//! updates directly to a [`ConsoleScreenBuffer`].

use super::conhost::{
    BACKGROUND_BLUE, BACKGROUND_GREEN, BACKGROUND_INTENSITY, BACKGROUND_RED,
    COMMON_LVB_REVERSE_VIDEO, COMMON_LVB_UNDERSCORE, ConsoleScreenBuffer, FOREGROUND_BLUE,
    FOREGROUND_GREEN, FOREGROUND_INTENSITY, FOREGROUND_RED, WIN32_CONSOLE_PALETTE,
};
use super::{Coord, RgbColor};

/// VT100/ANSI parser state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VtState {
    Ground,
    Escape,
    CsiEntry,
    CsiParam,
    CsiIntermediate,
    CsiIgnore,
    OscString,
    OscEscape,
}

/// Side effects collected while feeding a string into [`Vt100Parser`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VtFeedResult {
    /// Window titles set by OSC 0 or OSC 2 sequences in order of arrival.
    pub title_updates: Vec<String>,
    /// Number of BEL (`0x07`) characters seen in `Ground` state.
    pub bell_count: u32,
}

/// Converts an xterm-256 color index (`0..=255`) into an [`RgbColor`].
pub const fn xterm_256_to_rgb(index: u8) -> RgbColor {
    if index < 16 {
        // Map ANSI color index (0..15) to Win32 BGR nibble order.
        let win_idx = ansi_index_to_win32_nibble(index);
        return WIN32_CONSOLE_PALETTE[win_idx as usize];
    }
    if index < 232 {
        // 6x6x6 color cube.
        let v = index - 16;
        let r_idx = v / 36;
        let g_idx = (v % 36) / 6;
        let b_idx = v % 6;
        const LEVELS: [u8; 6] = [0, 95, 135, 175, 215, 255];
        return RgbColor::new(
            LEVELS[r_idx as usize],
            LEVELS[g_idx as usize],
            LEVELS[b_idx as usize],
        );
    }
    // 24-step grayscale ramp (232..=255).
    let gray = 8 + (index - 232) * 10;
    RgbColor::new(gray, gray, gray)
}

/// Converts standard ANSI color index (`0..=15`: black, red, green, yellow, blue,
/// magenta, cyan, white, plus bright variants) to a Win32 4-bit BGR+I nibble.
pub const fn ansi_index_to_win32_nibble(ansi: u8) -> u16 {
    let base = match ansi & 0x07 {
        0 => 0,
        1 => FOREGROUND_RED,
        2 => FOREGROUND_GREEN,
        3 => FOREGROUND_RED | FOREGROUND_GREEN,
        4 => FOREGROUND_BLUE,
        5 => FOREGROUND_RED | FOREGROUND_BLUE,
        6 => FOREGROUND_GREEN | FOREGROUND_BLUE,
        _ => FOREGROUND_RED | FOREGROUND_GREEN | FOREGROUND_BLUE,
    };
    if (ansi & 0x08) != 0 {
        base | FOREGROUND_INTENSITY
    } else {
        base
    }
}

/// Converts standard ANSI color index (`0..=15`) to Win32 background attribute bits.
pub const fn ansi_index_to_win32_bg(ansi: u8) -> u16 {
    let base = match ansi & 0x07 {
        0 => 0,
        1 => BACKGROUND_RED,
        2 => BACKGROUND_GREEN,
        3 => BACKGROUND_RED | BACKGROUND_GREEN,
        4 => BACKGROUND_BLUE,
        5 => BACKGROUND_RED | BACKGROUND_BLUE,
        6 => BACKGROUND_GREEN | BACKGROUND_BLUE,
        _ => BACKGROUND_RED | BACKGROUND_GREEN | BACKGROUND_BLUE,
    };
    if (ansi & 0x08) != 0 {
        base | BACKGROUND_INTENSITY
    } else {
        base
    }
}

/// Streaming ANSI/VT100 escape sequence parser for ConPTY and `conhost.exe`.
#[derive(Debug, Clone)]
pub struct Vt100Parser {
    state: VtState,
    params: Vec<u16>,
    current_param: Option<u16>,
    private_marker: Option<u8>,
    osc_buffer: String,
    saved_cursor: Option<Coord>,
}

impl Default for Vt100Parser {
    fn default() -> Self {
        Self::new()
    }
}

impl Vt100Parser {
    /// Creates a new VT100 parser in the `Ground` state.
    pub fn new() -> Self {
        Self {
            state: VtState::Ground,
            params: Vec::new(),
            current_param: None,
            private_marker: None,
            osc_buffer: String::new(),
            saved_cursor: None,
        }
    }

    /// Resets the parser state machine to `Ground`.
    pub fn reset(&mut self) {
        self.state = VtState::Ground;
        self.params.clear();
        self.current_param = None;
        self.private_marker = None;
        self.osc_buffer.clear();
        self.saved_cursor = None;
    }

    /// Returns the current parser state.
    pub fn state(&self) -> VtState {
        self.state
    }

    /// Feeds a UTF-8 string into the parser and applies operations to `buf`.
    pub fn feed_str(&mut self, input: &str, buf: &mut ConsoleScreenBuffer) -> VtFeedResult {
        let mut result = VtFeedResult::default();
        for ch in input.chars() {
            self.feed_char(ch, buf, &mut result);
        }
        result
    }

    /// Feeds raw bytes (ASCII / Latin-1 fallback for non-UTF8 streams) into the parser.
    pub fn feed_bytes(&mut self, bytes: &[u8], buf: &mut ConsoleScreenBuffer) -> VtFeedResult {
        let text = String::from_utf8_lossy(bytes);
        self.feed_str(&text, buf)
    }

    fn feed_char(
        &mut self,
        ch: char,
        buf: &mut ConsoleScreenBuffer,
        result: &mut VtFeedResult,
    ) {
        match self.state {
            VtState::Ground => match ch {
                '\x1b' => {
                    self.state = VtState::Escape;
                }
                '\x07' => {
                    result.bell_count += 1;
                }
                _ => {
                    buf.put_char(ch, true, true);
                }
            },
            VtState::Escape => match ch {
                '[' => {
                    self.params.clear();
                    self.current_param = None;
                    self.private_marker = None;
                    self.state = VtState::CsiEntry;
                }
                ']' => {
                    self.osc_buffer.clear();
                    self.state = VtState::OscString;
                }
                '7' => {
                    self.saved_cursor = Some(buf.cursor);
                    self.state = VtState::Ground;
                }
                '8' => {
                    if let Some(pos) = self.saved_cursor {
                        buf.set_cursor_position(pos);
                    }
                    self.state = VtState::Ground;
                }
                'D' => {
                    buf.line_feed();
                    self.state = VtState::Ground;
                }
                'M' => {
                    buf.reverse_index();
                    self.state = VtState::Ground;
                }
                'c' => {
                    buf.reset_attributes();
                    buf.scroll_top = 0;
                    buf.scroll_bottom = buf.height.saturating_sub(1);
                    buf.erase_in_display(2);
                    buf.set_cursor_position(Coord::new(0, 0));
                    self.saved_cursor = None;
                    self.state = VtState::Ground;
                }
                _ => {
                    self.state = VtState::Ground;
                }
            },
            VtState::CsiEntry => match ch {
                '?' | '>' | '=' | '<' => {
                    self.private_marker = Some(ch as u8);
                    self.state = VtState::CsiParam;
                }
                '0'..='9' => {
                    self.current_param = Some((ch as u16) - ('0' as u16));
                    self.state = VtState::CsiParam;
                }
                ';' => {
                    self.params.push(0);
                    self.state = VtState::CsiParam;
                }
                '\x20'..='\x2f' => {
                    self.state = VtState::CsiIntermediate;
                }
                '\x40'..='\x7e' => {
                    self.dispatch_csi(ch, buf);
                    self.state = VtState::Ground;
                }
                '\x1b' => {
                    self.state = VtState::Escape;
                }
                _ => {
                    self.state = VtState::CsiIgnore;
                }
            },
            VtState::CsiParam => match ch {
                '0'..='9' => {
                    let digit = (ch as u16) - ('0' as u16);
                    let val = self
                        .current_param
                        .unwrap_or(0)
                        .saturating_mul(10)
                        .saturating_add(digit);
                    self.current_param = Some(val);
                }
                ';' | ':' => {
                    self.params.push(self.current_param.unwrap_or(0));
                    self.current_param = None;
                }
                '\x20'..='\x2f' => {
                    if let Some(v) = self.current_param.take() {
                        self.params.push(v);
                    }
                    self.state = VtState::CsiIntermediate;
                }
                '\x40'..='\x7e' => {
                    if let Some(v) = self.current_param.take() {
                        self.params.push(v);
                    }
                    self.dispatch_csi(ch, buf);
                    self.state = VtState::Ground;
                }
                '\x1b' => {
                    self.state = VtState::Escape;
                }
                _ => {
                    self.state = VtState::CsiIgnore;
                }
            },
            VtState::CsiIntermediate => match ch {
                '\x20'..='\x2f' => {}
                '\x40'..='\x7e' => {
                    self.dispatch_csi(ch, buf);
                    self.state = VtState::Ground;
                }
                '\x1b' => {
                    self.state = VtState::Escape;
                }
                _ => {
                    self.state = VtState::CsiIgnore;
                }
            },
            VtState::CsiIgnore => match ch {
                '\x40'..='\x7e' => {
                    self.state = VtState::Ground;
                }
                '\x1b' => {
                    self.state = VtState::Escape;
                }
                _ => {}
            },
            VtState::OscString => match ch {
                '\x07' => {
                    self.dispatch_osc(result);
                    self.state = VtState::Ground;
                }
                '\x1b' => {
                    self.state = VtState::OscEscape;
                }
                _ => {
                    // Guard against unbounded OSC payloads.
                    if self.osc_buffer.len() < 4096 {
                        self.osc_buffer.push(ch);
                    }
                }
            },
            VtState::OscEscape => match ch {
                '\\' => {
                    self.dispatch_osc(result);
                    self.state = VtState::Ground;
                }
                _ => {
                    // Interrupted OSC; re-enter Escape handling for this char.
                    self.osc_buffer.clear();
                    self.state = VtState::Escape;
                    self.feed_char(ch, buf, result);
                }
            },
        }
    }

    fn param_or(&self, idx: usize, default: u16) -> u16 {
        match self.params.get(idx).copied() {
            Some(0) | None => default,
            Some(v) => v,
        }
    }

    fn param_raw(&self, idx: usize, default: u16) -> u16 {
        self.params.get(idx).copied().unwrap_or(default)
    }

    fn dispatch_osc(&mut self, result: &mut VtFeedResult) {
        if let Some((code, payload)) = self.osc_buffer.split_once(';') {
            if code == "0" || code == "2" {
                result.title_updates.push(payload.to_string());
            }
        }
        self.osc_buffer.clear();
    }

    fn dispatch_csi(&mut self, final_ch: char, buf: &mut ConsoleScreenBuffer) {
        if self.private_marker == Some(b'?') {
            match final_ch {
                'h' => {
                    if self.params.contains(&25) {
                        buf.cursor_visible = true;
                    }
                }
                'l' => {
                    if self.params.contains(&25) {
                        buf.cursor_visible = false;
                    }
                }
                _ => {}
            }
            return;
        }

        match final_ch {
            // CUU: Cursor Up
            'A' => {
                let n = self.param_or(0, 1) as i16;
                let min_y = buf.scroll_top as i16;
                let target_y = if buf.cursor.y >= min_y {
                    (buf.cursor.y - n).max(min_y)
                } else {
                    (buf.cursor.y - n).max(0)
                };
                buf.set_cursor_position(Coord::new(buf.cursor.x, target_y));
            }
            // CUD: Cursor Down
            'B' => {
                let n = self.param_or(0, 1) as i16;
                let max_y = buf.scroll_bottom as i16;
                let target_y = if buf.cursor.y <= max_y {
                    (buf.cursor.y + n).min(max_y)
                } else {
                    (buf.cursor.y + n).min((buf.height - 1) as i16)
                };
                buf.set_cursor_position(Coord::new(buf.cursor.x, target_y));
            }
            // CUF: Cursor Forward
            'C' => {
                let n = self.param_or(0, 1) as i16;
                buf.set_cursor_position(Coord::new(buf.cursor.x.saturating_add(n), buf.cursor.y));
            }
            // CUB: Cursor Backward
            'D' => {
                let n = self.param_or(0, 1) as i16;
                buf.set_cursor_position(Coord::new(buf.cursor.x.saturating_sub(n), buf.cursor.y));
            }
            // CNL: Cursor Next Line
            'E' => {
                let n = self.param_or(0, 1) as i16;
                buf.set_cursor_position(Coord::new(0, buf.cursor.y.saturating_add(n)));
            }
            // CPL: Cursor Previous Line
            'F' => {
                let n = self.param_or(0, 1) as i16;
                buf.set_cursor_position(Coord::new(0, buf.cursor.y.saturating_sub(n)));
            }
            // CHA: Cursor Horizontal Absolute (1-based)
            'G' => {
                let col = self.param_or(0, 1).saturating_sub(1) as i16;
                buf.set_cursor_position(Coord::new(col, buf.cursor.y));
            }
            // VPA: Vertical Position Absolute (1-based)
            'd' => {
                let row = self.param_or(0, 1).saturating_sub(1) as i16;
                buf.set_cursor_position(Coord::new(buf.cursor.x, row));
            }
            // CUP / HVP: Cursor Position (1-based row;col)
            'H' | 'f' => {
                let row = self.param_or(0, 1).saturating_sub(1) as i16;
                let col = self.param_or(1, 1).saturating_sub(1) as i16;
                buf.set_cursor_position(Coord::new(col, row));
            }
            // ED: Erase in Display
            'J' => {
                let mode = self.param_raw(0, 0);
                buf.erase_in_display(mode);
            }
            // EL: Erase in Line
            'K' => {
                let mode = self.param_raw(0, 0);
                buf.erase_in_line(mode);
            }
            // SU: Scroll Up
            'S' => {
                let n = self.param_or(0, 1);
                let top = buf.scroll_top;
                let bottom = buf.scroll_bottom;
                buf.scroll_up(n, top, bottom);
            }
            // SD: Scroll Down
            'T' => {
                let n = self.param_or(0, 1);
                let top = buf.scroll_top;
                let bottom = buf.scroll_bottom;
                buf.scroll_down(n, top, bottom);
            }
            // DECSTBM: Set Top and Bottom Margins (1-based)
            'r' => {
                let top = self.param_or(0, 1).saturating_sub(1);
                let bottom = self.param_or(1, buf.height).saturating_sub(1).min(buf.height - 1);
                if top < bottom {
                    buf.scroll_top = top;
                    buf.scroll_bottom = bottom;
                } else {
                    buf.scroll_top = 0;
                    buf.scroll_bottom = buf.height - 1;
                }
                buf.set_cursor_position(Coord::new(0, 0));
            }
            // SCP: Save Cursor Position
            's' => {
                self.saved_cursor = Some(buf.cursor);
            }
            // RCP: Restore Cursor Position
            'u' => {
                if let Some(pos) = self.saved_cursor {
                    buf.set_cursor_position(pos);
                }
            }
            // SGR: Select Graphic Rendition
            'm' => {
                self.apply_sgr(buf);
            }
            _ => {}
        }
    }

    fn apply_sgr(&self, buf: &mut ConsoleScreenBuffer) {
        if self.params.is_empty() {
            buf.reset_attributes();
            return;
        }
        let mut i = 0;
        while i < self.params.len() {
            let p = self.params[i];
            match p {
                0 => buf.reset_attributes(),
                1 => {
                    buf.current_bold = true;
                    buf.current_attributes |= FOREGROUND_INTENSITY;
                }
                4 => {
                    buf.current_underline = true;
                    buf.current_attributes |= COMMON_LVB_UNDERSCORE;
                }
                7 => {
                    buf.current_reverse = true;
                    buf.current_attributes |= COMMON_LVB_REVERSE_VIDEO;
                }
                22 => {
                    buf.current_bold = false;
                    buf.current_attributes &= !FOREGROUND_INTENSITY;
                }
                24 => {
                    buf.current_underline = false;
                    buf.current_attributes &= !COMMON_LVB_UNDERSCORE;
                }
                27 => {
                    buf.current_reverse = false;
                    buf.current_attributes &= !COMMON_LVB_REVERSE_VIDEO;
                }
                30..=37 => {
                    let fg = ansi_index_to_win32_nibble((p - 30) as u8);
                    let intensity = if buf.current_bold {
                        FOREGROUND_INTENSITY
                    } else {
                        0
                    };
                    buf.current_attributes = (buf.current_attributes & !0x000F) | fg | intensity;
                    buf.current_fg_rgb = None;
                }
                38 => {
                    if let Some((rgb, consumed)) = parse_extended_color(&self.params[i + 1..]) {
                        buf.current_fg_rgb = Some(rgb);
                        i += consumed;
                    }
                }
                39 => {
                    buf.current_attributes = (buf.current_attributes & !0x000F)
                        | FOREGROUND_RED
                        | FOREGROUND_GREEN
                        | FOREGROUND_BLUE;
                    buf.current_fg_rgb = None;
                }
                40..=47 => {
                    let bg = ansi_index_to_win32_bg((p - 40) as u8);
                    buf.current_attributes = (buf.current_attributes & !0x00F0) | bg;
                    buf.current_bg_rgb = None;
                }
                48 => {
                    if let Some((rgb, consumed)) = parse_extended_color(&self.params[i + 1..]) {
                        buf.current_bg_rgb = Some(rgb);
                        i += consumed;
                    }
                }
                49 => {
                    buf.current_attributes &= !0x00F0;
                    buf.current_bg_rgb = None;
                }
                90..=97 => {
                    let fg = ansi_index_to_win32_nibble(((p - 90) as u8) | 0x08);
                    buf.current_attributes = (buf.current_attributes & !0x000F) | fg;
                    buf.current_fg_rgb = None;
                }
                100..=107 => {
                    let bg = ansi_index_to_win32_bg(((p - 100) as u8) | 0x08);
                    buf.current_attributes = (buf.current_attributes & !0x00F0) | bg;
                    buf.current_bg_rgb = None;
                }
                _ => {}
            }
            i += 1;
        }
    }
}

/// Parses `5;n` (256-color) or `2;r;g;b` (24-bit truecolor) following SGR `38` or `48`.
/// Returns `(RgbColor, extra_params_consumed)`.
fn parse_extended_color(rest: &[u16]) -> Option<(RgbColor, usize)> {
    match rest.first().copied() {
        Some(5) => {
            let idx = *rest.get(1)? as u8;
            Some((xterm_256_to_rgb(idx), 2))
        }
        Some(2) => {
            let r = (*rest.get(1)?).min(255) as u8;
            let g = (*rest.get(2)?).min(255) as u8;
            let b = (*rest.get(3)?).min(255) as u8;
            Some((RgbColor::new(r, g, b), 4))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_movement_cup_hvp_and_relative() {
        let mut buf = ConsoleScreenBuffer::new(20, 10, 10);
        let mut parser = Vt100Parser::new();

        // CUP to row 3, col 5 (1-based => (4, 2))
        parser.feed_str("\x1b[3;5HX", &mut buf);
        assert_eq!(buf.cell(4, 2).unwrap().ch, 'X');
        assert_eq!(buf.cursor, Coord::new(5, 2));

        // CUU 2, CUB 3 => (2, 0)
        parser.feed_str("\x1b[2A\x1b[3DY", &mut buf);
        assert_eq!(buf.cell(2, 0).unwrap().ch, 'Y');

        // CUD 1, CUF 2 => (5, 1)
        parser.feed_str("\x1b[1B\x1b[2CZ", &mut buf);
        assert_eq!(buf.cell(5, 1).unwrap().ch, 'Z');

        // HVP to row 4, col 1 => (0, 3)
        parser.feed_str("\x1b[4;1fW", &mut buf);
        assert_eq!(buf.cell(0, 3).unwrap().ch, 'W');
    }

    #[test]
    fn erase_in_line_and_display() {
        let mut buf = ConsoleScreenBuffer::new(12, 3, 10);
        let mut parser = Vt100Parser::new();

        parser.feed_str("0123456789\r\nABCDEFGHIJ\r\nklmnopqrst", &mut buf);
        // Move to row 2, col 5 (0-based: (4, 1)), erase to end of line.
        parser.feed_str("\x1b[2;5H\x1b[K", &mut buf);
        assert_eq!(buf.row_text_trimmed(1), "ABCD");

        // Erase from start of line to cursor on row 1, col 4 (0-based: (3, 0)).
        parser.feed_str("\x1b[1;4H\x1b[1K", &mut buf);
        assert_eq!(buf.row_text_trimmed(0), "    456789");

        // Erase entire screen.
        parser.feed_str("\x1b[2J", &mut buf);
        assert_eq!(buf.row_text_trimmed(0), "");
        assert_eq!(buf.row_text_trimmed(1), "");
        assert_eq!(buf.row_text_trimmed(2), "");
    }

    #[test]
    fn scroll_up_and_down() {
        let mut buf = ConsoleScreenBuffer::new(6, 4, 10);
        let mut parser = Vt100Parser::new();

        parser.feed_str("ROW0\r\nROW1\r\nROW2\r\nROW3", &mut buf);
        parser.feed_str("\x1b[2S", &mut buf);
        assert_eq!(buf.row_text_trimmed(0), "ROW2");
        assert_eq!(buf.row_text_trimmed(1), "ROW3");
        assert_eq!(buf.row_text_trimmed(2), "");
        assert_eq!(buf.row_text_trimmed(3), "");

        parser.feed_str("\x1b[1T", &mut buf);
        assert_eq!(buf.row_text_trimmed(0), "");
        assert_eq!(buf.row_text_trimmed(1), "ROW2");
        assert_eq!(buf.row_text_trimmed(2), "ROW3");
    }

    #[test]
    fn sgr_16_256_and_truecolor_rgb() {
        let mut buf = ConsoleScreenBuffer::new(20, 4, 10);
        let mut parser = Vt100Parser::new();

        // Bold + underline + reverse + red fg (31) + blue bg (44)
        parser.feed_str("\x1b[1;4;7;31;44mA", &mut buf);
        let a = buf.cell(0, 0).unwrap();
        assert_eq!(a.ch, 'A');
        assert!(a.bold);
        assert!(a.underline);
        assert!(a.reverse);
        assert_eq!(
            a.attributes & 0x00FF,
            FOREGROUND_RED | FOREGROUND_INTENSITY | BACKGROUND_BLUE
        );

        // 256-color fg (index 196 = bright red 255,0,0) and bg (index 21 = 0,0,255)
        parser.feed_str("\x1b[0;38;5;196;48;5;21mB", &mut buf);
        let b = buf.cell(1, 0).unwrap();
        assert_eq!(b.fg_rgb, Some(RgbColor::new(255, 0, 0)));
        assert_eq!(b.bg_rgb, Some(RgbColor::new(0, 0, 255)));

        // 24-bit RGB truecolor fg & bg
        parser.feed_str("\x1b[38;2;12;34;56;48;2;200;150;100mC", &mut buf);
        let c = buf.cell(2, 0).unwrap();
        assert_eq!(c.fg_rgb, Some(RgbColor::new(12, 34, 56)));
        assert_eq!(c.bg_rgb, Some(RgbColor::new(200, 150, 100)));

        // Reset
        parser.feed_str("\x1b[0mD", &mut buf);
        let d = buf.cell(3, 0).unwrap();
        assert_eq!(d.fg_rgb, None);
        assert_eq!(d.bg_rgb, None);
        assert!(!d.bold);
        assert!(!d.underline);
        assert!(!d.reverse);
    }

    #[test]
    fn osc_0_and_2_window_title_updates_bel_and_st() {
        let mut buf = ConsoleScreenBuffer::new(20, 4, 10);
        let mut parser = Vt100Parser::new();

        // OSC 0 terminated by BEL, then OSC 2 terminated by ST (ESC \)
        let res = parser.feed_str(
            "\x1b]0;First Title\x07Hello\x1b]2;Second Title\x1b\\World",
            &mut buf,
        );
        assert_eq!(res.title_updates, vec!["First Title", "Second Title"]);
        assert_eq!(buf.row_text_trimmed(0), "HelloWorld");
    }

    #[test]
    fn streaming_split_across_chunks() {
        let mut buf = ConsoleScreenBuffer::new(20, 4, 10);
        let mut parser = Vt100Parser::new();

        parser.feed_str("\x1b[38;2;10;", &mut buf);
        assert_eq!(parser.state(), VtState::CsiParam);
        parser.feed_str("20;30mHi", &mut buf);
        assert_eq!(parser.state(), VtState::Ground);
        assert_eq!(buf.cell(0, 0).unwrap().ch, 'H');
        assert_eq!(buf.cell(0, 0).unwrap().fg_rgb, Some(RgbColor::new(10, 20, 30)));
    }
}
