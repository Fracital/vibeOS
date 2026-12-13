// BIOS services: INT 10h Video, INT 11h Equipment, INT 12h Memory, INT 15h System,
// INT 16h Keyboard, INT 1Ah RTC/Timer, INT 33h Microsoft Mouse, BDA sync, and Console I/O.

use std::collections::VecDeque;
use crate::cpu::Cpu;

pub const VRAM_BASE: usize = 0xB8000;
pub const BDA_SEG: u16 = 0x0040;

/// Keystroke pair: (ascii, scancode).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyEvent {
    pub ascii: u8,
    pub scancode: u8,
}

impl KeyEvent {
    pub fn from_ascii(ch: u8) -> Self {
        let scancode = match ch {
            b'\r' | b'\n' => 0x1C,
            0x08 => 0x0E,
            0x09 => 0x0F,
            0x1B => 0x01,
            b' ' => 0x39,
            _ => 0x00,
        };
        Self { ascii: ch, scancode }
    }

    pub fn ax_word(self) -> u16 {
        ((self.scancode as u16) << 8) | (self.ascii as u16)
    }
}

pub trait Console {
    fn write_byte(&mut self, b: u8);
    fn write_bytes(&mut self, data: &[u8]) {
        for &b in data {
            self.write_byte(b);
        }
    }
    fn poll_key(&mut self) -> Option<KeyEvent>;
    fn flush(&mut self) {}
}

/// In-memory console for tests, wasm32, and programmatic capture.
#[derive(Default)]
pub struct BufferConsole {
    pub output: Vec<u8>,
    pub input: VecDeque<KeyEvent>,
}

impl BufferConsole {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push_input_str(&mut self, s: &str) {
        for b in s.bytes() {
            self.input.push_back(KeyEvent::from_ascii(b));
        }
    }

    pub fn push_key(&mut self, key: KeyEvent) {
        self.input.push_back(key);
    }

    pub fn output_str(&self) -> String {
        String::from_utf8_lossy(&self.output).into_owned()
    }
}

impl Console for BufferConsole {
    fn write_byte(&mut self, b: u8) {
        self.output.push(b);
    }

    fn poll_key(&mut self) -> Option<KeyEvent> {
        self.input.pop_front()
    }
}

/// Standard I/O console for CLI execution.
#[cfg(not(target_arch = "wasm32"))]
pub struct StdioConsole {
    pub input: VecDeque<KeyEvent>,
    pub echo_to_stdout: bool,
}

#[cfg(not(target_arch = "wasm32"))]
impl Default for StdioConsole {
    fn default() -> Self {
        Self {
            input: VecDeque::new(),
            echo_to_stdout: true,
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Console for StdioConsole {
    fn write_byte(&mut self, b: u8) {
        if self.echo_to_stdout {
            use std::io::Write;
            let _ = std::io::stdout().write_all(&[b]);
        }
    }

    fn write_bytes(&mut self, data: &[u8]) {
        if self.echo_to_stdout {
            use std::io::Write;
            let _ = std::io::stdout().write_all(data);
        }
    }

    fn poll_key(&mut self) -> Option<KeyEvent> {
        self.input.pop_front()
    }

    fn flush(&mut self) {
        if self.echo_to_stdout {
            use std::io::Write;
            let _ = std::io::stdout().flush();
        }
    }
}

#[derive(Debug, Clone)]
pub struct MouseState {
    pub installed: bool,
    pub visible: i16, // 0 = visible, negative = hidden
    pub x: i16,
    pub y: i16,
    pub min_x: i16,
    pub max_x: i16,
    pub min_y: i16,
    pub max_y: i16,
    pub buttons: u16, // bit 0=left, bit 1=right, bit 2=middle
    pub press_count: [u16; 3],
    pub press_x: [i16; 3],
    pub press_y: [i16; 3],
    pub release_count: [u16; 3],
    pub release_x: [i16; 3],
    pub release_y: [i16; 3],
    pub mickey_x: i16,
    pub mickey_y: i16,
    pub callback_mask: u16,
    pub callback_seg: u16,
    pub callback_off: u16,
    pub horiz_ratio: u16,
    pub vert_ratio: u16,
}

impl Default for MouseState {
    fn default() -> Self {
        Self {
            installed: true,
            visible: -1,
            x: 320,
            y: 100,
            min_x: 0,
            max_x: 639,
            min_y: 0,
            max_y: 199,
            buttons: 0,
            press_count: [0; 3],
            press_x: [0; 3],
            press_y: [0; 3],
            release_count: [0; 3],
            release_x: [0; 3],
            release_y: [0; 3],
            mickey_x: 0,
            mickey_y: 0,
            callback_mask: 0,
            callback_seg: 0,
            callback_off: 0,
            horiz_ratio: 8,
            vert_ratio: 16,
        }
    }
}

pub struct Bios {
    pub video_mode: u8,
    pub cols: u8,
    pub rows: u8,
    pub active_page: u8,
    pub cursor_row: u8,
    pub cursor_col: u8,
    pub cursor_start: u8,
    pub cursor_end: u8,
    pub attr: u8,
    pub shift_flags: u8,
    pub key_queue: VecDeque<KeyEvent>,
    pub timer_ticks: u32,
    pub virtual_clock_hz: Option<u64>,
    pub mouse: MouseState,
    pub cga_status_toggle: u8,
    pub pit_counter: u16,
    pub pit_latch_hi: bool,
    pub use_direct_vram_console: bool,
}

impl Default for Bios {
    fn default() -> Self {
        Self::new()
    }
}

impl Bios {
    pub fn new() -> Self {
        Self {
            video_mode: 0x03,
            cols: 80,
            rows: 25,
            active_page: 0,
            cursor_row: 0,
            cursor_col: 0,
            cursor_start: 6,
            cursor_end: 7,
            attr: 0x07,
            shift_flags: 0,
            key_queue: VecDeque::new(),
            timer_ticks: 0,
            virtual_clock_hz: None,
            mouse: MouseState::default(),
            cga_status_toggle: 0,
            pit_counter: 0,
            pit_latch_hi: false,
            use_direct_vram_console: false,
        }
    }

    pub fn init_bda(&self, cpu: &mut Cpu) {
        // Equipment word at 0040:0010 (color 80x25, 1 floppy, FPU absent, 2 serial, 1 parallel)
        cpu.write_u16(BDA_SEG, 0x0010, 0x4421);
        // Conventional memory in KB at 0040:0013 (640 KB)
        cpu.write_u16(BDA_SEG, 0x0013, 640);
        // Keyboard shift flags at 0040:0017
        cpu.write_u8(BDA_SEG, 0x0017, self.shift_flags);
        // Keyboard ring buffer head/tail/start/end
        cpu.write_u16(BDA_SEG, 0x001A, 0x001E);
        cpu.write_u16(BDA_SEG, 0x001C, 0x001E);
        cpu.write_u16(BDA_SEG, 0x0080, 0x001E);
        cpu.write_u16(BDA_SEG, 0x0082, 0x003E);
        // Video mode & geometry
        cpu.write_u8(BDA_SEG, 0x0049, self.video_mode);
        cpu.write_u16(BDA_SEG, 0x004A, self.cols as u16);
        cpu.write_u16(BDA_SEG, 0x004C, (self.cols as u16) * (self.rows as u16) * 2);
        cpu.write_u16(BDA_SEG, 0x004E, 0);
        cpu.write_u8(BDA_SEG, 0x0050, self.cursor_col);
        cpu.write_u8(BDA_SEG, 0x0051, self.cursor_row);
        cpu.write_u8(BDA_SEG, 0x0060, self.cursor_end);
        cpu.write_u8(BDA_SEG, 0x0061, self.cursor_start);
        cpu.write_u8(BDA_SEG, 0x0062, self.active_page);
        cpu.write_u16(BDA_SEG, 0x0063, 0x03D4);
        cpu.write_u8(BDA_SEG, 0x0084, self.rows.saturating_sub(1));
        cpu.write_u16(BDA_SEG, 0x0085, 16); // char height
        // Clear 80x50 text VRAM with spaces and default attr
        self.clear_vram(cpu, self.attr);
    }

    pub fn clear_vram(&self, cpu: &mut Cpu, attr: u8) {
        let cells = (self.cols as usize) * (self.rows as usize);
        for i in 0..cells {
            let off = VRAM_BASE + i * 2;
            cpu.ram[off] = b' ';
            cpu.ram[off + 1] = attr;
        }
    }

    pub fn sync_cursor_to_bda(&self, cpu: &mut Cpu) {
        let off = 0x0050 + (self.active_page as u16) * 2;
        cpu.write_u8(BDA_SEG, off, self.cursor_col);
        cpu.write_u8(BDA_SEG, off + 1, self.cursor_row);
    }

    pub fn update_timer_ticks(&mut self, cpu: &mut Cpu) {
        if let Some(hz) = self.virtual_clock_hz {
            // 18.2065 Hz ticks from emulated CPU cycles
            let ticks = ((cpu.cycles as u128) * 182065 / ((hz as u128).max(1) * 10000)) as u32;
            self.timer_ticks = ticks % 1_573_040;
        } else {
            self.timer_ticks = ((cpu.cycles / 262_144) as u32) % 1_573_040;
        }
        cpu.write_u16(BDA_SEG, 0x006C, self.timer_ticks as u16);
        cpu.write_u16(BDA_SEG, 0x006E, (self.timer_ticks >> 16) as u16);
    }

    pub fn push_key(&mut self, cpu: &mut Cpu, key: KeyEvent) {
        self.key_queue.push_back(key);
        // Also mirror into BDA ring buffer (0040:001E..003E)
        let tail = cpu.read_u16(BDA_SEG, 0x001C);
        let next_tail = if tail + 2 >= 0x003E { 0x001E } else { tail + 2 };
        let head = cpu.read_u16(BDA_SEG, 0x001A);
        if next_tail != head {
            cpu.write_u16(BDA_SEG, tail, key.ax_word());
            cpu.write_u16(BDA_SEG, 0x001C, next_tail);
        }
    }

    pub fn pump_console_keys(&mut self, cpu: &mut Cpu, console: &mut dyn Console) {
        while let Some(ev) = console.poll_key() {
            self.push_key(cpu, ev);
        }
    }

    pub fn pop_key(&mut self, cpu: &mut Cpu, console: &mut dyn Console) -> Option<KeyEvent> {
        self.pump_console_keys(cpu, console);
        if let Some(ev) = self.key_queue.pop_front() {
            // Advance BDA head if non-empty
            let head = cpu.read_u16(BDA_SEG, 0x001A);
            let tail = cpu.read_u16(BDA_SEG, 0x001C);
            if head != tail {
                let next_head = if head + 2 >= 0x003E { 0x001E } else { head + 2 };
                cpu.write_u16(BDA_SEG, 0x001A, next_head);
            }
            return Some(ev);
        }
        None
    }

    pub fn peek_key(&mut self, cpu: &mut Cpu, console: &mut dyn Console) -> Option<KeyEvent> {
        self.pump_console_keys(cpu, console);
        self.key_queue.front().copied()
    }

    /// Write a character at cursor in teletype mode (updates VRAM and emits to Console).
    pub fn tty_put_char(&mut self, cpu: &mut Cpu, console: &mut dyn Console, ch: u8, attr: u8) {
        console.write_byte(ch);
        match ch {
            0x07 => {} // BEL
            0x08 => {
                if self.cursor_col > 0 {
                    self.cursor_col -= 1;
                }
            }
            0x0A => {
                self.cursor_row += 1;
                if self.cursor_row >= self.rows {
                    self.scroll_up(cpu, 1, self.attr, 0, 0, self.rows - 1, self.cols - 1);
                    self.cursor_row = self.rows - 1;
                }
            }
            0x0D => {
                self.cursor_col = 0;
            }
            _ => {
                self.put_vram_cell(cpu, self.cursor_row, self.cursor_col, ch, attr);
                self.cursor_col += 1;
                if self.cursor_col >= self.cols {
                    self.cursor_col = 0;
                    self.cursor_row += 1;
                    if self.cursor_row >= self.rows {
                        self.scroll_up(cpu, 1, self.attr, 0, 0, self.rows - 1, self.cols - 1);
                        self.cursor_row = self.rows - 1;
                    }
                }
            }
        }
        self.sync_cursor_to_bda(cpu);
    }

    pub fn put_vram_cell(&self, cpu: &mut Cpu, row: u8, col: u8, ch: u8, attr: u8) {
        if row < self.rows && col < self.cols {
            let off = VRAM_BASE + ((row as usize) * (self.cols as usize) + (col as usize)) * 2;
            cpu.ram[off] = ch;
            cpu.ram[off + 1] = attr;
        }
    }

    pub fn get_vram_cell(&self, cpu: &Cpu, row: u8, col: u8) -> (u8, u8) {
        if row < self.rows && col < self.cols {
            let off = VRAM_BASE + ((row as usize) * (self.cols as usize) + (col as usize)) * 2;
            (cpu.ram[off], cpu.ram[off + 1])
        } else {
            (b' ', 0x07)
        }
    }

    pub fn scroll_up(&self, cpu: &mut Cpu, lines: u8, attr: u8, r1: u8, c1: u8, r2: u8, c2: u8) {
        let r2 = r2.min(self.rows.saturating_sub(1));
        let c2 = c2.min(self.cols.saturating_sub(1));
        if r1 > r2 || c1 > c2 { return; }
        let n = if lines == 0 || lines > (r2 - r1) { (r2 - r1) + 1 } else { lines };
        for r in r1..=r2 {
            for c in c1..=c2 {
                if r + n <= r2 {
                    let (ch, at) = self.get_vram_cell(cpu, r + n, c);
                    self.put_vram_cell(cpu, r, c, ch, at);
                } else {
                    self.put_vram_cell(cpu, r, c, b' ', attr);
                }
            }
        }
    }

    pub fn scroll_down(&self, cpu: &mut Cpu, lines: u8, attr: u8, r1: u8, c1: u8, r2: u8, c2: u8) {
        let r2 = r2.min(self.rows.saturating_sub(1));
        let c2 = c2.min(self.cols.saturating_sub(1));
        if r1 > r2 || c1 > c2 { return; }
        let n = if lines == 0 || lines > (r2 - r1) { (r2 - r1) + 1 } else { lines };
        for r in (r1..=r2).rev() {
            for c in c1..=c2 {
                if r >= r1 + n {
                    let (ch, at) = self.get_vram_cell(cpu, r - n, c);
                    self.put_vram_cell(cpu, r, c, ch, at);
                } else {
                    self.put_vram_cell(cpu, r, c, b' ', attr);
                }
            }
        }
    }

    pub fn dump_vram_text(&self, cpu: &Cpu) -> String {
        let mut out = String::new();
        for r in 0..self.rows {
            let mut line = String::with_capacity(self.cols as usize);
            for c in 0..self.cols {
                let (ch, _) = self.get_vram_cell(cpu, r, c);
                line.push(if ch >= 0x20 && ch < 0x7F { ch as char } else { ' ' });
            }
            out.push_str(line.trim_end());
            out.push('\n');
        }
        out
    }

    // ========================================================================
    // Interrupt handlers
    // ========================================================================

    pub fn handle_int10(&mut self, cpu: &mut Cpu, console: &mut dyn Console) {
        let ah = cpu.ah();
        match ah {
            0x00 => {
                // Set video mode
                self.video_mode = cpu.al() & 0x7F;
                self.cols = if self.video_mode <= 1 { 40 } else { 80 };
                if (cpu.al() & 0x80) == 0 {
                    self.clear_vram(cpu, self.attr);
                }
                self.cursor_row = 0;
                self.cursor_col = 0;
                self.init_bda(cpu);
            }
            0x01 => {
                // Set cursor shape
                self.cursor_start = cpu.ch();
                self.cursor_end = cpu.cl();
                cpu.write_u8(BDA_SEG, 0x0060, self.cursor_end);
                cpu.write_u8(BDA_SEG, 0x0061, self.cursor_start);
            }
            0x02 => {
                // Set cursor position
                self.cursor_row = cpu.dh().min(self.rows.saturating_sub(1));
                self.cursor_col = cpu.dl().min(self.cols.saturating_sub(1));
                self.sync_cursor_to_bda(cpu);
            }
            0x03 => {
                // Get cursor position & shape
                cpu.set_dh(self.cursor_row);
                cpu.set_dl(self.cursor_col);
                cpu.set_ch(self.cursor_start);
                cpu.set_cl(self.cursor_end);
            }
            0x05 => {
                // Select active display page
                self.active_page = cpu.al() & 7;
                cpu.write_u8(BDA_SEG, 0x0062, self.active_page);
            }
            0x06 => {
                // Scroll window up
                self.scroll_up(cpu, cpu.al(), cpu.bh(), cpu.ch(), cpu.cl(), cpu.dh(), cpu.dl());
            }
            0x07 => {
                // Scroll window down
                self.scroll_down(cpu, cpu.al(), cpu.bh(), cpu.ch(), cpu.cl(), cpu.dh(), cpu.dl());
            }
            0x08 => {
                // Read char and attr at cursor
                let (ch, at) = self.get_vram_cell(cpu, self.cursor_row, self.cursor_col);
                cpu.set_al(ch);
                cpu.set_ah(at);
            }
            0x09 => {
                // Write char and attr at cursor (CX times, no cursor move)
                let ch = cpu.al();
                let at = cpu.bl();
                let count = cpu.cx();
                let mut r = self.cursor_row;
                let mut c = self.cursor_col;
                for _ in 0..count {
                    self.put_vram_cell(cpu, r, c, ch, at);
                    c += 1;
                    if c >= self.cols {
                        c = 0;
                        r = r.saturating_add(1).min(self.rows - 1);
                    }
                }
            }
            0x0A => {
                // Write char only at cursor (CX times, no cursor move)
                let ch = cpu.al();
                let count = cpu.cx();
                let mut r = self.cursor_row;
                let mut c = self.cursor_col;
                for _ in 0..count {
                    let (_, at) = self.get_vram_cell(cpu, r, c);
                    self.put_vram_cell(cpu, r, c, ch, at);
                    c += 1;
                    if c >= self.cols {
                        c = 0;
                        r = r.saturating_add(1).min(self.rows - 1);
                    }
                }
            }
            0x0E => {
                // Teletype output
                let ch = cpu.al();
                self.tty_put_char(cpu, console, ch, self.attr);
            }
            0x0F => {
                // Get current video mode
                cpu.set_al(self.video_mode);
                cpu.set_ah(self.cols);
                cpu.set_bh(self.active_page);
            }
            0x10 => {
                // Palette registers (stub success)
                if cpu.al() == 0x07 {
                    cpu.set_bh(cpu.bl() & 0x3F);
                }
            }
            0x11 => {
                // Character generator (8x8 font sets 80x50, 8x14 sets 80x43, 8x16 sets 80x25)
                match cpu.al() {
                    0x12 => { self.rows = 50; self.init_bda(cpu); }
                    0x11 => { self.rows = 43; self.init_bda(cpu); }
                    0x14 => { self.rows = 25; self.init_bda(cpu); }
                    0x30 => {
                        cpu.set_cx(16);
                        cpu.set_dl(self.rows.saturating_sub(1));
                    }
                    _ => {}
                }
            }
            0x12 => {
                // Alternate function select (EGA/VGA info)
                if cpu.bl() == 0x10 {
                    cpu.set_bh(0x00); // color
                    cpu.set_bl(0x03); // 256 KB
                    cpu.set_ch(0x00);
                    cpu.set_cl(0x09);
                }
            }
            0x13 => {
                // Write string ES:BP, len CX, attr BL, row DH, col DL, mode AL
                let mode = cpu.al();
                let len = cpu.cx();
                let mut bp = cpu.bp();
                let es = cpu.es();
                let saved_r = self.cursor_row;
                let saved_c = self.cursor_col;
                self.cursor_row = cpu.dh().min(self.rows - 1);
                self.cursor_col = cpu.dl().min(self.cols - 1);
                for _ in 0..len {
                    let ch = cpu.read_u8(es, bp);
                    bp = bp.wrapping_add(1);
                    let at = if (mode & 2) != 0 {
                        let a = cpu.read_u8(es, bp);
                        bp = bp.wrapping_add(1);
                        a
                    } else {
                        cpu.bl()
                    };
                    self.tty_put_char(cpu, console, ch, at);
                }
                if (mode & 1) == 0 {
                    self.cursor_row = saved_r;
                    self.cursor_col = saved_c;
                    self.sync_cursor_to_bda(cpu);
                }
            }
            0x1A => {
                // Display combination code (VGA with color analog display)
                if cpu.al() == 0x00 {
                    cpu.set_al(0x1A);
                    cpu.set_bl(0x08);
                    cpu.set_bh(0x00);
                }
            }
            0x4F => {
                // VESA BIOS Extensions
                match cpu.al() {
                    0x00 => {
                        // Return VBE controller info
                        let es = cpu.es();
                        let di = cpu.di();
                        cpu.write_bytes(es, di, b"VESA");
                        cpu.write_u16(es, di.wrapping_add(4), 0x0200); // VBE 2.0
                        cpu.set_ax(0x004F);
                    }
                    0x03 => {
                        // Get current VBE mode
                        cpu.set_bx(self.video_mode as u16);
                        cpu.set_ax(0x004F);
                    }
                    _ => {
                        cpu.set_ax(0x014F); // failed / unsupported
                    }
                }
            }
            _ => {}
        }
    }

    pub fn handle_int11(&self, cpu: &mut Cpu) {
        cpu.set_ax(cpu.read_u16(BDA_SEG, 0x0010));
    }

    pub fn handle_int12(&self, cpu: &mut Cpu) {
        cpu.set_ax(cpu.read_u16(BDA_SEG, 0x0013));
    }

    pub fn handle_int15(&self, cpu: &mut Cpu) {
        match cpu.ah() {
            0x88 => {
                // Extended memory size in KB (0 when HIMEM/XMS owns it, or 15360)
                cpu.set_ax(0);
                cpu.set_iret_carry(false);
            }
            0x86 => {
                // Wait CX:DX microseconds (instant in fast mode)
                cpu.set_iret_carry(false);
            }
            0xC0 => {
                // Get system configuration
                cpu.set_iret_carry(true);
                cpu.set_ah(0x86);
            }
            _ => {
                cpu.set_iret_carry(true);
                cpu.set_ah(0x86);
            }
        }
    }

    pub fn handle_int16(&mut self, cpu: &mut Cpu, console: &mut dyn Console) {
        match cpu.ah() {
            0x00 | 0x10 => {
                // Read keystroke
                if let Some(ev) = self.pop_key(cpu, console) {
                    cpu.set_ax(ev.ax_word());
                } else {
                    // No key available: return NUL in non-interactive mode
                    cpu.set_ax(0);
                }
            }
            0x01 | 0x11 => {
                // Check for keystroke (ZF=1 if none, ZF=0 if available)
                if let Some(ev) = self.peek_key(cpu, console) {
                    cpu.set_ax(ev.ax_word());
                    cpu.set_iret_zero(false);
                } else {
                    cpu.set_ax(0);
                    cpu.set_iret_zero(true);
                }
            }
            0x02 => {
                cpu.set_al(self.shift_flags);
            }
            0x05 => {
                // Store keystroke in buffer (CH=scan, CL=ascii)
                let ev = KeyEvent { ascii: cpu.cl(), scancode: cpu.ch() };
                self.push_key(cpu, ev);
                cpu.set_al(0);
            }
            0x12 => {
                cpu.set_al(self.shift_flags);
                cpu.set_ah(0);
            }
            _ => {}
        }
    }

    pub fn handle_int1a(&mut self, cpu: &mut Cpu) {
        self.update_timer_ticks(cpu);
        match cpu.ah() {
            0x00 => {
                // Read system clock ticks
                cpu.set_cx((self.timer_ticks >> 16) as u16);
                cpu.set_dx(self.timer_ticks as u16);
                cpu.set_al(0); // midnight flag
            }
            0x01 => {
                // Set system clock ticks
                self.timer_ticks = ((cpu.cx() as u32) << 16) | (cpu.dx() as u32);
                cpu.write_u16(BDA_SEG, 0x006C, self.timer_ticks as u16);
                cpu.write_u16(BDA_SEG, 0x006E, (self.timer_ticks >> 16) as u16);
            }
            0x02 => {
                // Get RTC time (BCD: CH=hours, CL=min, DH=sec, DL=DST)
                cpu.set_ch(0x12);
                cpu.set_cl(0x00);
                cpu.set_dh(0x00);
                cpu.set_dl(0x00);
                cpu.set_iret_carry(false);
            }
            0x04 => {
                // Get RTC date (BCD: CH=century 20, CL=year 26, DH=month 01, DL=day 01)
                cpu.set_ch(0x20);
                cpu.set_cl(0x26);
                cpu.set_dh(0x01);
                cpu.set_dl(0x01);
                cpu.set_iret_carry(false);
            }
            _ => {
                cpu.set_iret_carry(true);
            }
        }
    }

    pub fn handle_int33(&mut self, cpu: &mut Cpu) {
        let ax = cpu.ax();
        match ax {
            0x0000 => {
                // Reset driver and read status
                self.mouse = MouseState::default();
                cpu.set_ax(0xFFFF); // installed
                cpu.set_bx(3);      // 3 buttons
            }
            0x0001 => {
                // Show mouse cursor
                if self.mouse.visible < 0 {
                    self.mouse.visible += 1;
                }
            }
            0x0002 => {
                // Hide mouse cursor
                self.mouse.visible -= 1;
            }
            0x0003 => {
                // Return position and button status
                cpu.set_bx(self.mouse.buttons);
                cpu.set_cx(self.mouse.x as u16);
                cpu.set_dx(self.mouse.y as u16);
            }
            0x0004 => {
                // Position mouse cursor
                let x = (cpu.cx() as i16).clamp(self.mouse.min_x, self.mouse.max_x);
                let y = (cpu.dx() as i16).clamp(self.mouse.min_y, self.mouse.max_y);
                self.mouse.x = x;
                self.mouse.y = y;
            }
            0x0005 => {
                // Return button press data
                let btn = (cpu.bx() as usize).min(2);
                cpu.set_ax(self.mouse.buttons);
                cpu.set_bx(self.mouse.press_count[btn]);
                cpu.set_cx(self.mouse.press_x[btn] as u16);
                cpu.set_dx(self.mouse.press_y[btn] as u16);
                self.mouse.press_count[btn] = 0;
            }
            0x0006 => {
                // Return button release data
                let btn = (cpu.bx() as usize).min(2);
                cpu.set_ax(self.mouse.buttons);
                cpu.set_bx(self.mouse.release_count[btn]);
                cpu.set_cx(self.mouse.release_x[btn] as u16);
                cpu.set_dx(self.mouse.release_y[btn] as u16);
                self.mouse.release_count[btn] = 0;
            }
            0x0007 => {
                // Define horizontal cursor range
                let a = cpu.cx() as i16;
                let b = cpu.dx() as i16;
                self.mouse.min_x = a.min(b);
                self.mouse.max_x = a.max(b);
                self.mouse.x = self.mouse.x.clamp(self.mouse.min_x, self.mouse.max_x);
            }
            0x0008 => {
                // Define vertical cursor range
                let a = cpu.cx() as i16;
                let b = cpu.dx() as i16;
                self.mouse.min_y = a.min(b);
                self.mouse.max_y = a.max(b);
                self.mouse.y = self.mouse.y.clamp(self.mouse.min_y, self.mouse.max_y);
            }
            0x000B => {
                // Read motion counters (mickeys)
                cpu.set_cx(self.mouse.mickey_x as u16);
                cpu.set_dx(self.mouse.mickey_y as u16);
                self.mouse.mickey_x = 0;
                self.mouse.mickey_y = 0;
            }
            0x000C => {
                // Define interrupt subroutine parameters
                self.mouse.callback_mask = cpu.cx();
                self.mouse.callback_seg = cpu.es();
                self.mouse.callback_off = cpu.dx();
            }
            0x000F => {
                // Define mickey/pixel ratio
                self.mouse.horiz_ratio = cpu.cx().max(1);
                self.mouse.vert_ratio = cpu.dx().max(1);
            }
            0x0014 => {
                // Exchange interrupt subroutines
                let old_mask = self.mouse.callback_mask;
                let old_seg = self.mouse.callback_seg;
                let old_off = self.mouse.callback_off;
                self.mouse.callback_mask = cpu.cx();
                self.mouse.callback_seg = cpu.es();
                self.mouse.callback_off = cpu.dx();
                cpu.set_cx(old_mask);
                cpu.set_es(old_seg);
                cpu.set_dx(old_off);
            }
            0x0015 => {
                // Return driver storage requirements
                cpu.set_bx(64);
            }
            0x0021 => {
                // Software reset
                self.mouse.visible = -1;
                cpu.set_ax(0xFFFF);
                cpu.set_bx(3);
            }
            0x0024 => {
                // Get software version, mouse type, IRQ
                cpu.set_bx(0x0820); // Microsoft Mouse 8.20
                cpu.set_ch(0x04);   // PS/2
                cpu.set_cl(0x00);
            }
            _ => {}
        }
    }

    /// Inject a mouse motion/button event from host or test harness.
    pub fn set_mouse_state(&mut self, x: i16, y: i16, buttons: u16) {
        self.mouse.mickey_x = self.mouse.mickey_x.wrapping_add(x.wrapping_sub(self.mouse.x));
        self.mouse.mickey_y = self.mouse.mickey_y.wrapping_add(y.wrapping_sub(self.mouse.y));
        let old = self.mouse.buttons;
        self.mouse.x = x.clamp(self.mouse.min_x, self.mouse.max_x);
        self.mouse.y = y.clamp(self.mouse.min_y, self.mouse.max_y);
        self.mouse.buttons = buttons;
        for b in 0..3 {
            let mask = 1u16 << b;
            if (old & mask) == 0 && (buttons & mask) != 0 {
                self.mouse.press_count[b] = self.mouse.press_count[b].wrapping_add(1);
                self.mouse.press_x[b] = self.mouse.x;
                self.mouse.press_y[b] = self.mouse.y;
            } else if (old & mask) != 0 && (buttons & mask) == 0 {
                self.mouse.release_count[b] = self.mouse.release_count[b].wrapping_add(1);
                self.mouse.release_x[b] = self.mouse.x;
                self.mouse.release_y[b] = self.mouse.y;
            }
        }
    }

    pub fn port_in8(&mut self, cpu: &Cpu, port: u16) -> u8 {
        match port {
            0x40 => {
                // PIT channel 0 counter
                let val = (cpu.cycles & 0xFFFF) as u16;
                self.pit_latch_hi = !self.pit_latch_hi;
                if self.pit_latch_hi { val as u8 } else { (val >> 8) as u8 }
            }
            0x61 => {
                // PPI port B (toggle refresh bit 4)
                ((cpu.cycles >> 4) as u8) & 0x10
            }
            0x3DA => {
                // CGA/VGA input status register 1 (toggle vertical/horizontal retrace)
                self.cga_status_toggle = self.cga_status_toggle.wrapping_add(1);
                if (self.cga_status_toggle & 1) != 0 { 0x09 } else { 0x00 }
            }
            _ => 0xFF,
        }
    }

    pub fn port_out8(&mut self, _cpu: &mut Cpu, port: u16, val: u8) {
        if port == 0x43 && (val & 0x30) == 0 {
            self.pit_latch_hi = false;
        }
    }
}
