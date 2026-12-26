//! ANSI.SYS VT/ANSI escape sequence parser and 80x25 screen cell buffer.
//! Grounded in `/home/dev/src/dos-6.0/dev/ansi/ansi.asm`, `ansi.inc`, and `ansivid.inc`.
//! Includes the DOS 6.0 `C02` bugfix clamping cursor row to `0..24`.

pub const ANSI_COLS: usize = 80;
pub const ANSI_ROWS: usize = 25;
pub const ANSI_CELLS: usize = ANSI_COLS * ANSI_ROWS;
pub const DEFAULT_ATTR: u8 = 0x07;

const STATE_GROUND: u8 = 0;
const STATE_ESC: u8 = 1;
const STATE_CSI: u8 = 2;

const MAX_PARAMS: usize = 8;

pub struct AnsiState {
    pub cells: [u16; ANSI_CELLS],
    pub row: usize,
    pub col: usize,
    pub saved_row: usize,
    pub saved_col: usize,
    pub attr: u8,
    pub wrap: bool,
    state: u8,
    params: [u16; MAX_PARAMS],
    param_count: usize,
    cur_param_seen: bool,
    pub dsr_requests: u32,
}

impl AnsiState {
    pub const fn new() -> Self {
        Self {
            cells: [((DEFAULT_ATTR as u16) << 8) | (b' ' as u16); ANSI_CELLS],
            row: 0,
            col: 0,
            saved_row: 0,
            saved_col: 0,
            attr: DEFAULT_ATTR,
            wrap: true,
            state: STATE_GROUND,
            params: [0; MAX_PARAMS],
            param_count: 0,
            cur_param_seen: false,
            dsr_requests: 0,
        }
    }

    pub fn reset(&mut self) {
        let blank = ((DEFAULT_ATTR as u16) << 8) | (b' ' as u16);
        let mut i = 0usize;
        while i < ANSI_CELLS {
            self.cells[i] = blank;
            i += 1;
        }
        self.row = 0;
        self.col = 0;
        self.saved_row = 0;
        self.saved_col = 0;
        self.attr = DEFAULT_ATTR;
        self.wrap = true;
        self.state = STATE_GROUND;
        self.params = [0; MAX_PARAMS];
        self.param_count = 0;
        self.cur_param_seen = false;
        self.dsr_requests = 0;
    }

    fn blank_cell(&self) -> u16 {
        ((self.attr as u16) << 8) | (b' ' as u16)
    }

    fn scroll_up(&mut self) {
        let mut r = 0usize;
        while r + 1 < ANSI_ROWS {
            let dst = r * ANSI_COLS;
            let src = (r + 1) * ANSI_COLS;
            let mut c = 0usize;
            while c < ANSI_COLS {
                self.cells[dst + c] = self.cells[src + c];
                c += 1;
            }
            r += 1;
        }
        let blank = self.blank_cell();
        let last = (ANSI_ROWS - 1) * ANSI_COLS;
        let mut c = 0usize;
        while c < ANSI_COLS {
            self.cells[last + c] = blank;
            c += 1;
        }
    }

    fn put_char(&mut self, ch: u8) {
        match ch {
            b'\r' => self.col = 0,
            b'\n' => {
                if self.row + 1 < ANSI_ROWS {
                    self.row += 1;
                } else {
                    self.scroll_up();
                }
            }
            0x08 => {
                if self.col > 0 {
                    self.col -= 1;
                }
            }
            b'\t' => {
                let next = ((self.col / 8) + 1) * 8;
                self.col = next.min(ANSI_COLS - 1);
            }
            _ => {
                self.cells[self.row * ANSI_COLS + self.col] =
                    ((self.attr as u16) << 8) | (ch as u16);
                if self.col + 1 < ANSI_COLS {
                    self.col += 1;
                } else if self.wrap {
                    self.col = 0;
                    if self.row + 1 < ANSI_ROWS {
                        self.row += 1;
                    } else {
                        self.scroll_up();
                    }
                }
            }
        }
    }

    fn param_or(&self, idx: usize, default: u16) -> u16 {
        if idx < self.param_count && self.params[idx] > 0 {
            self.params[idx]
        } else {
            default
        }
    }

    fn dispatch_csi(&mut self, final_byte: u8) {
        if self.cur_param_seen && self.param_count < MAX_PARAMS {
            self.param_count += 1;
        }
        match final_byte {
            b'A' => {
                // CUU: cursor up
                let n = self.param_or(0, 1) as usize;
                self.row = self.row.saturating_sub(n);
            }
            b'B' => {
                // CUD: cursor down (C02 clamp to 0..24)
                let n = self.param_or(0, 1) as usize;
                self.row = (self.row + n).min(ANSI_ROWS - 1);
            }
            b'C' => {
                // CUF: cursor forward
                let n = self.param_or(0, 1) as usize;
                self.col = (self.col + n).min(ANSI_COLS - 1);
            }
            b'D' => {
                // CUB: cursor backward
                let n = self.param_or(0, 1) as usize;
                self.col = self.col.saturating_sub(n);
            }
            b'H' | b'f' => {
                // CUP / HVP: cursor position (1-based)
                let r = self.param_or(0, 1).saturating_sub(1) as usize;
                let c = self.param_or(1, 1).saturating_sub(1) as usize;
                self.row = r.min(ANSI_ROWS - 1);
                self.col = c.min(ANSI_COLS - 1);
            }
            b'J' => {
                // ED: erase display
                let mode = if self.param_count > 0 { self.params[0] } else { 0 };
                let blank = self.blank_cell();
                match mode {
                    2 => {
                        let mut i = 0usize;
                        while i < ANSI_CELLS {
                            self.cells[i] = blank;
                            i += 1;
                        }
                        self.row = 0;
                        self.col = 0;
                    }
                    1 => {
                        let end = self.row * ANSI_COLS + self.col + 1;
                        let mut i = 0usize;
                        while i < end.min(ANSI_CELLS) {
                            self.cells[i] = blank;
                            i += 1;
                        }
                    }
                    _ => {
                        let mut i = self.row * ANSI_COLS + self.col;
                        while i < ANSI_CELLS {
                            self.cells[i] = blank;
                            i += 1;
                        }
                    }
                }
            }
            b'K' => {
                // EL: erase line
                let mode = if self.param_count > 0 { self.params[0] } else { 0 };
                let blank = self.blank_cell();
                let row_base = self.row * ANSI_COLS;
                match mode {
                    2 => {
                        let mut c = 0usize;
                        while c < ANSI_COLS {
                            self.cells[row_base + c] = blank;
                            c += 1;
                        }
                    }
                    1 => {
                        let mut c = 0usize;
                        while c <= self.col {
                            self.cells[row_base + c] = blank;
                            c += 1;
                        }
                    }
                    _ => {
                        let mut c = self.col;
                        while c < ANSI_COLS {
                            self.cells[row_base + c] = blank;
                            c += 1;
                        }
                    }
                }
            }
            b'm' => {
                // SGR: Select Graphic Rendition
                if self.param_count == 0 {
                    self.attr = DEFAULT_ATTR;
                    return;
                }
                let mut i = 0usize;
                while i < self.param_count {
                    let p = self.params[i];
                    match p {
                        0 => self.attr = DEFAULT_ATTR,
                        1 => self.attr |= 0x08, // bold / high intensity
                        5 => self.attr |= 0x80, // blink
                        7 => {
                            let fg = self.attr & 0x0f;
                            let bg = (self.attr >> 4) & 0x0f;
                            self.attr = (fg << 4) | bg;
                        }
                        30..=37 => {
                            // Map ANSI color order to CGA/VGA palette order
                            const MAP: [u8; 8] = [0, 4, 2, 6, 1, 5, 3, 7];
                            let fg = MAP[(p - 30) as usize] | (self.attr & 0x08);
                            self.attr = (self.attr & 0xf0) | fg;
                        }
                        40..=47 => {
                            const MAP: [u8; 8] = [0, 4, 2, 6, 1, 5, 3, 7];
                            let bg = MAP[(p - 40) as usize];
                            self.attr = (self.attr & 0x0f) | (bg << 4);
                        }
                        _ => {}
                    }
                    i += 1;
                }
            }
            b's' => {
                // SCP: save cursor position
                self.saved_row = self.row;
                self.saved_col = self.col;
            }
            b'u' => {
                // RCP: restore cursor position
                self.row = self.saved_row.min(ANSI_ROWS - 1);
                self.col = self.saved_col.min(ANSI_COLS - 1);
            }
            b'h' => {
                if self.param_count > 0 && self.params[0] == 7 {
                    self.wrap = true;
                }
            }
            b'l' => {
                if self.param_count > 0 && self.params[0] == 7 {
                    self.wrap = false;
                }
            }
            b'n' => {
                if self.param_count > 0 && self.params[0] == 6 {
                    self.dsr_requests += 1;
                }
            }
            _ => {}
        }
    }

    pub fn feed(&mut self, data: &[u8]) {
        let mut i = 0usize;
        while i < data.len() {
            let b = data[i];
            match self.state {
                STATE_GROUND => {
                    if b == 0x1b {
                        self.state = STATE_ESC;
                    } else {
                        self.put_char(b);
                    }
                }
                STATE_ESC => {
                    if b == b'[' {
                        self.state = STATE_CSI;
                        self.params = [0; MAX_PARAMS];
                        self.param_count = 0;
                        self.cur_param_seen = false;
                    } else {
                        self.state = STATE_GROUND;
                    }
                }
                STATE_CSI => {
                    if b >= b'0' && b <= b'9' {
                        let idx = self.param_count;
                        if idx < MAX_PARAMS {
                            self.params[idx] = self.params[idx]
                                .saturating_mul(10)
                                .saturating_add((b - b'0') as u16);
                            self.cur_param_seen = true;
                        }
                    } else if b == b';' {
                        if self.param_count < MAX_PARAMS {
                            self.param_count += 1;
                        }
                        self.cur_param_seen = false;
                    } else if b == b'?' {
                        // private mode prefix; ignore
                    } else if (0x40..=0x7e).contains(&b) {
                        self.dispatch_csi(b);
                        self.state = STATE_GROUND;
                    } else {
                        self.state = STATE_GROUND;
                    }
                }
                _ => self.state = STATE_GROUND,
            }
            i += 1;
        }
    }

    pub fn format_cpr(&self, out: &mut [u8]) -> usize {
        let mut p = 0usize;
        if out.len() < 8 {
            return 0;
        }
        out[p] = 0x1b;
        p += 1;
        out[p] = b'[';
        p += 1;
        p += write_u8_dec((self.row + 1) as u8, &mut out[p..]);
        out[p] = b';';
        p += 1;
        p += write_u8_dec((self.col + 1) as u8, &mut out[p..]);
        out[p] = b'R';
        p += 1;
        p
    }
}

fn write_u8_dec(v: u8, out: &mut [u8]) -> usize {
    if v >= 10 {
        out[0] = b'0' + (v / 10);
        out[1] = b'0' + (v % 10);
        2
    } else {
        out[0] = b'0' + v;
        1
    }
}
