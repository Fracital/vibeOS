//! EDIT.COM / QBASIC line editor buffer and BASIC tokenizer.
//! Grounded in `/home/dev/src/dos-6.0/dosshell/shell/edit.c` (`editstruct` / `editline`),
//! `/home/dev/src/dos-6.0/dosshell/inc/edit.h`, and `/home/dev/src/dos-6.0/cmd/qbasic/edit.com`.

pub const MAX_LINES: usize = 64;
pub const MAX_LINE_LEN: usize = 128;

pub const TOK_EOF: u8 = 0;
pub const TOK_KEYWORD: u8 = 1;
pub const TOK_IDENT: u8 = 2;
pub const TOK_NUMBER: u8 = 3;
pub const TOK_STRING: u8 = 4;
pub const TOK_OPERATOR: u8 = 5;
pub const TOK_PUNCT: u8 = 6;

const QBASIC_KEYWORDS: &[&[u8]] = &[
    b"PRINT", b"LET", b"IF", b"THEN", b"ELSE", b"ELSEIF", b"ENDIF", b"FOR", b"TO", b"STEP",
    b"NEXT", b"WHILE", b"WEND", b"DO", b"LOOP", b"UNTIL", b"GOTO", b"GOSUB", b"RETURN", b"REM",
    b"DIM", b"AS", b"INTEGER", b"LONG", b"SINGLE", b"DOUBLE", b"STRING", b"INPUT", b"CLS",
    b"COLOR", b"LOCATE", b"SCREEN", b"END", b"SUB", b"FUNCTION", b"CALL", b"DATA", b"READ",
    b"RESTORE", b"SELECT", b"CASE", b"AND", b"OR", b"NOT", b"MOD", b"XOR",
];

pub struct EditBuffer {
    lines: [[u8; MAX_LINE_LEN]; MAX_LINES],
    lens: [u8; MAX_LINES],
    pub num_lines: usize,
    pub cur_line: usize,
    pub cur_col: usize,
    pub dirty: bool,
}

impl EditBuffer {
    pub const fn new() -> Self {
        Self {
            lines: [[0; MAX_LINE_LEN]; MAX_LINES],
            lens: [0; MAX_LINES],
            num_lines: 1,
            cur_line: 0,
            cur_col: 0,
            dirty: false,
        }
    }

    pub fn reset(&mut self) {
        self.lens = [0; MAX_LINES];
        self.num_lines = 1;
        self.cur_line = 0;
        self.cur_col = 0;
        self.dirty = false;
    }

    pub fn load_text(&mut self, data: &[u8]) -> usize {
        self.reset();
        let mut line = 0usize;
        let mut col = 0usize;
        let mut i = 0usize;
        while i < data.len() {
            let b = data[i];
            if b == b'\r' {
                if i + 1 < data.len() && data[i + 1] == b'\n' {
                    i += 1;
                }
                self.lens[line] = col as u8;
                if line + 1 >= MAX_LINES {
                    line += 1;
                    break;
                }
                line += 1;
                col = 0;
            } else if b == b'\n' {
                self.lens[line] = col as u8;
                if line + 1 >= MAX_LINES {
                    line += 1;
                    break;
                }
                line += 1;
                col = 0;
            } else if col < MAX_LINE_LEN {
                self.lines[line][col] = b;
                col += 1;
            }
            i += 1;
        }
        if line < MAX_LINES {
            self.lens[line] = col as u8;
            self.num_lines = line + 1;
        } else {
            self.num_lines = MAX_LINES;
        }
        self.cur_line = 0;
        self.cur_col = 0;
        self.dirty = false;
        self.num_lines
    }

    pub fn insert_char(&mut self, ch: u8) -> bool {
        if ch == b'\n' || ch == b'\r' {
            return self.insert_newline();
        }
        let len = self.lens[self.cur_line] as usize;
        if len >= MAX_LINE_LEN {
            return false;
        }
        let col = self.cur_col.min(len);
        let mut j = len;
        while j > col {
            self.lines[self.cur_line][j] = self.lines[self.cur_line][j - 1];
            j -= 1;
        }
        self.lines[self.cur_line][col] = ch;
        self.lens[self.cur_line] = (len + 1) as u8;
        self.cur_col = col + 1;
        self.dirty = true;
        true
    }

    pub fn insert_newline(&mut self) -> bool {
        if self.num_lines >= MAX_LINES {
            return false;
        }
        let cur = self.cur_line;
        let len = self.lens[cur] as usize;
        let col = self.cur_col.min(len);

        // Shift lines down
        let mut l = self.num_lines;
        while l > cur + 1 {
            self.lines[l] = self.lines[l - 1];
            self.lens[l] = self.lens[l - 1];
            l -= 1;
        }

        // Copy tail to new line
        let tail_len = len - col;
        let mut k = 0usize;
        while k < tail_len {
            self.lines[cur + 1][k] = self.lines[cur][col + k];
            k += 1;
        }
        self.lens[cur + 1] = tail_len as u8;
        self.lens[cur] = col as u8;
        self.num_lines += 1;
        self.cur_line = cur + 1;
        self.cur_col = 0;
        self.dirty = true;
        true
    }

    pub fn backspace(&mut self) -> bool {
        if self.cur_col > 0 {
            let len = self.lens[self.cur_line] as usize;
            let del = self.cur_col - 1;
            let mut j = del;
            while j + 1 < len {
                self.lines[self.cur_line][j] = self.lines[self.cur_line][j + 1];
                j += 1;
            }
            self.lens[self.cur_line] = (len - 1) as u8;
            self.cur_col = del;
            self.dirty = true;
            return true;
        }
        if self.cur_line == 0 {
            return false;
        }
        let prev = self.cur_line - 1;
        let prev_len = self.lens[prev] as usize;
        let cur_len = self.lens[self.cur_line] as usize;
        let copy_len = cur_len.min(MAX_LINE_LEN - prev_len);
        let mut k = 0usize;
        while k < copy_len {
            self.lines[prev][prev_len + k] = self.lines[self.cur_line][k];
            k += 1;
        }
        self.lens[prev] = (prev_len + copy_len) as u8;

        // Shift lines up
        let mut l = self.cur_line;
        while l + 1 < self.num_lines {
            self.lines[l] = self.lines[l + 1];
            self.lens[l] = self.lens[l + 1];
            l += 1;
        }
        self.num_lines -= 1;
        self.lens[self.num_lines] = 0;
        self.cur_line = prev;
        self.cur_col = prev_len;
        self.dirty = true;
        true
    }

    pub fn delete_line(&mut self) -> bool {
        if self.num_lines <= 1 {
            self.lens[0] = 0;
            self.cur_col = 0;
            self.dirty = true;
            return true;
        }
        let mut l = self.cur_line;
        while l + 1 < self.num_lines {
            self.lines[l] = self.lines[l + 1];
            self.lens[l] = self.lens[l + 1];
            l += 1;
        }
        self.num_lines -= 1;
        self.lens[self.num_lines] = 0;
        if self.cur_line >= self.num_lines {
            self.cur_line = self.num_lines - 1;
        }
        self.cur_col = self.cur_col.min(self.lens[self.cur_line] as usize);
        self.dirty = true;
        true
    }

    pub fn move_cursor(&mut self, d_line: i32, d_col: i32) {
        let nl = (self.cur_line as i32 + d_line).clamp(0, (self.num_lines - 1) as i32) as usize;
        self.cur_line = nl;
        let max_c = self.lens[nl] as i32;
        self.cur_col = (self.cur_col as i32 + d_col).clamp(0, max_c) as usize;
    }

    pub fn home(&mut self) {
        self.cur_col = 0;
    }

    pub fn end(&mut self) {
        self.cur_col = self.lens[self.cur_line] as usize;
    }

    pub fn export_text(&self, out: &mut [u8]) -> usize {
        let mut pos = 0usize;
        let mut l = 0usize;
        while l < self.num_lines {
            let len = self.lens[l] as usize;
            let mut c = 0usize;
            while c < len && pos < out.len() {
                out[pos] = self.lines[l][c];
                pos += 1;
                c += 1;
            }
            if l + 1 < self.num_lines {
                if pos < out.len() {
                    out[pos] = b'\n';
                    pos += 1;
                }
            }
            l += 1;
        }
        pos
    }
}

fn to_upper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' {
        b - 32
    } else {
        b
    }
}

fn is_keyword(word: &[u8]) -> bool {
    let mut i = 0usize;
    while i < QBASIC_KEYWORDS.len() {
        let kw = QBASIC_KEYWORDS[i];
        if kw.len() == word.len() {
            let mut matched = true;
            let mut j = 0usize;
            while j < kw.len() {
                if to_upper(word[j]) != kw[j] {
                    matched = false;
                    break;
                }
                j += 1;
            }
            if matched {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// Tokenize a single QBASIC source line into `[kind, offset_lo, offset_hi, len]` 4-byte tuples.
/// Returns the number of tokens emitted (excluding EOF).
pub fn qbasic_tokenize_line(src: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    let mut count = 0usize;
    let mut o = 0usize;

    while i < src.len() && o + 4 <= out.len() {
        let b = src[i];
        if b == b' ' || b == b'\t' || b == b'\r' || b == b'\n' {
            i += 1;
            continue;
        }
        if b == b'\'' {
            // Single-quote comment runs to end of line
            let start = i;
            let len = src.len() - start;
            out[o] = TOK_KEYWORD;
            out[o + 1] = (start & 0xff) as u8;
            out[o + 2] = ((start >> 8) & 0xff) as u8;
            out[o + 3] = len.min(255) as u8;
            count += 1;
            break;
        }
        if b == b'"' {
            let start = i;
            i += 1;
            while i < src.len() && src[i] != b'"' {
                i += 1;
            }
            if i < src.len() {
                i += 1;
            }
            let len = i - start;
            out[o] = TOK_STRING;
            out[o + 1] = (start & 0xff) as u8;
            out[o + 2] = ((start >> 8) & 0xff) as u8;
            out[o + 3] = len.min(255) as u8;
            o += 4;
            count += 1;
            continue;
        }
        if b.is_ascii_digit() {
            let start = i;
            i += 1;
            while i < src.len() && (src[i].is_ascii_digit() || src[i] == b'.') {
                i += 1;
            }
            let len = i - start;
            out[o] = TOK_NUMBER;
            out[o + 1] = (start & 0xff) as u8;
            out[o + 2] = ((start >> 8) & 0xff) as u8;
            out[o + 3] = len.min(255) as u8;
            o += 4;
            count += 1;
            continue;
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            i += 1;
            while i < src.len()
                && (src[i].is_ascii_alphanumeric() || src[i] == b'_' || src[i] == b'$' || src[i] == b'%')
            {
                i += 1;
            }
            let word = &src[start..i];
            let kind = if is_keyword(word) { TOK_KEYWORD } else { TOK_IDENT };
            let len = i - start;
            out[o] = kind;
            out[o + 1] = (start & 0xff) as u8;
            out[o + 2] = ((start >> 8) & 0xff) as u8;
            out[o + 3] = len.min(255) as u8;
            o += 4;
            count += 1;
            continue;
        }
        let kind = match b {
            b'+' | b'-' | b'*' | b'/' | b'=' | b'<' | b'>' | b'^' | b'\\' => TOK_OPERATOR,
            _ => TOK_PUNCT,
        };
        out[o] = kind;
        out[o + 1] = (i & 0xff) as u8;
        out[o + 2] = ((i >> 8) & 0xff) as u8;
        out[o + 3] = 1;
        o += 4;
        count += 1;
        i += 1;
    }
    count
}
