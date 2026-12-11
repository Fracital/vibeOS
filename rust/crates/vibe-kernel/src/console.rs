//! Kernel log: COM1 serial, the Bochs/QEMU debug port 0xE9 when present, and a text console
//! on the linear framebuffer (8x16 VGA font). Lines logged before the framebuffer is known
//! are kept and replayed onto it, so the screen shows the whole boot.

use crate::arch::{inb, outb};
use crate::boot::FbInfo;
use crate::font::FONT_8X16;
use crate::sync::IrqLock;
use core::fmt::{self, Write};

const COM1: u16 = 0x3F8;

pub struct Framebuffer {
    pub base: *mut u8,
    pub info: FbInfo,
}

unsafe impl Send for Framebuffer {}

impl Framebuffer {
    #[inline]
    fn color(&self, rgb: u32) -> u32 {
        let r = (rgb >> 16) & 0xFF;
        let g = (rgb >> 8) & 0xFF;
        let b = rgb & 0xFF;
        (r << self.info.rpos) | (g << self.info.gpos) | (b << self.info.bpos)
    }

    #[inline]
    unsafe fn put(&self, x: u32, y: u32, px: u32) {
        let off = y as usize * self.info.pitch as usize;
        match self.info.bpp {
            32 => core::ptr::write_volatile(self.base.add(off + x as usize * 4) as *mut u32, px),
            24 => {
                let p = self.base.add(off + x as usize * 3);
                core::ptr::write_volatile(p, px as u8);
                core::ptr::write_volatile(p.add(1), (px >> 8) as u8);
                core::ptr::write_volatile(p.add(2), (px >> 16) as u8);
            }
            16 => core::ptr::write_volatile(self.base.add(off + x as usize * 2) as *mut u16, px as u16),
            _ => {}
        }
    }

    pub fn fill(&self, x: u32, y: u32, w: u32, h: u32, rgb: u32) {
        let px = self.color(rgb);
        for yy in y..(y + h).min(self.info.height) {
            for xx in x..(x + w).min(self.info.width) {
                unsafe { self.put(xx, yy, px) };
            }
        }
    }
}

pub struct Console {
    fb: Framebuffer,
    cols: u32,
    rows: u32,
    col: u32,
    row: u32,
    fg: u32,
    bg: u32,
}

impl Console {
    fn new(fb: Framebuffer) -> Self {
        let cols = fb.info.width / 8;
        let rows = fb.info.height / 16;
        let fg = fb.color(0xAAAAAA);
        let bg = fb.color(0x000000);
        Console { fb, cols, rows, col: 0, row: 0, fg, bg }
    }

    fn clear(&mut self) {
        self.fb.fill(0, 0, self.fb.info.width, self.fb.info.height, 0);
        self.col = 0;
        self.row = 0;
    }

    fn glyph(&mut self, c: u8, cx: u32, cy: u32) {
        let g = if (c as usize) < FONT_8X16.len() { &FONT_8X16[c as usize] } else { &FONT_8X16[b'?' as usize] };
        let x0 = cx * 8;
        let y0 = cy * 16;
        for (y, bits) in g.iter().enumerate() {
            for x in 0..8u32 {
                let on = bits & (0x80 >> x) != 0;
                unsafe { self.fb.put(x0 + x, y0 + y as u32, if on { self.fg } else { self.bg }) };
            }
        }
    }

    fn scroll(&mut self) {
        let pitch = self.fb.info.pitch as usize;
        let line = 16 * pitch;
        let total = self.rows as usize * line;
        unsafe {
            core::ptr::copy(self.fb.base.add(line), self.fb.base, total - line);
        }
        let w = self.fb.info.width;
        self.fb.fill(0, (self.rows - 1) * 16, w, 16, 0);
    }

    fn newline(&mut self) {
        self.col = 0;
        if self.row + 1 >= self.rows {
            self.scroll();
        } else {
            self.row += 1;
        }
    }

    pub fn putc(&mut self, c: u8) {
        match c {
            b'\n' => self.newline(),
            b'\r' => self.col = 0,
            8 => {
                if self.col > 0 {
                    self.col -= 1;
                    self.glyph(b' ', self.col, self.row);
                }
            }
            _ => {
                if self.col >= self.cols {
                    self.newline();
                }
                self.glyph(c, self.col, self.row);
                self.col += 1;
            }
        }
    }
}

pub struct Logger {
    serial_ok: bool,
    debugcon: bool,
    con: Option<Console>,
    early: [u8; 16384],
    early_len: usize,
}

impl Logger {
    fn serial_putc(&self, c: u8) {
        if self.serial_ok {
            unsafe {
                let mut spins = 0;
                while inb(COM1 + 5) & 0x20 == 0 && spins < 100_000 {
                    spins += 1;
                    core::hint::spin_loop();
                }
                outb(COM1, c);
            }
        }
        if self.debugcon {
            unsafe { outb(0xE9, c) };
        }
    }

    fn putc(&mut self, c: u8) {
        if c == b'\n' {
            self.serial_putc(b'\r');
        }
        self.serial_putc(c);
        match self.con.as_mut() {
            Some(con) => con.putc(c),
            None => {
                if self.early_len < self.early.len() {
                    self.early[self.early_len] = c;
                    self.early_len += 1;
                }
            }
        }
    }
}

impl Write for Logger {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        for b in s.bytes() {
            self.putc(b);
        }
        Ok(())
    }
}

pub static LOG: IrqLock<Logger> =
    IrqLock::new(Logger { serial_ok: false, debugcon: false, con: None, early: [0; 16384], early_len: 0 });

pub fn init_serial() {
    unsafe {
        outb(COM1 + 1, 0x00);
        outb(COM1 + 3, 0x80);
        outb(COM1, 0x01);
        outb(COM1 + 1, 0x00);
        outb(COM1 + 3, 0x03);
        outb(COM1 + 2, 0xC7);
        outb(COM1 + 4, 0x0B);
    }
    let mut l = LOG.lock();
    // a missing UART reads back 0xFF from every register
    l.serial_ok = unsafe { inb(COM1 + 5) } != 0xFF;
    // QEMU -debugcon and Bochs answer 0xE9 when port 0xE9 is read
    l.debugcon = unsafe { inb(0xE9) } == 0xE9;
}

pub fn attach_framebuffer(fb: Framebuffer) {
    let mut l = LOG.lock();
    let mut con = Console::new(fb);
    con.clear();
    for i in 0..l.early_len {
        let c = l.early[i];
        con.putc(c);
    }
    l.con = Some(con);
}

pub fn _print(args: fmt::Arguments) {
    let mut l = LOG.lock();
    let _ = l.write_fmt(args);
}

/// Keyboard echo: the console only (serial already shows the log, not the typing).
pub fn echo(c: u8) {
    let mut l = LOG.lock();
    l.serial_putc(c);
    if let Some(con) = l.con.as_mut() {
        con.putc(c);
    }
}

pub fn echo_str(s: &str) {
    for b in s.bytes() {
        echo(b);
    }
}

struct SerialOnly<'a>(&'a Logger);
impl Write for SerialOnly<'_> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        for b in s.bytes() {
            if b == b'\n' {
                self.0.serial_putc(b'\r');
            }
            self.0.serial_putc(b);
        }
        Ok(())
    }
}

/// A line on serial only, so periodic status does not scroll the screen away.
pub fn serial_line(args: fmt::Arguments) {
    let l = LOG.lock();
    let mut w = SerialOnly(&l);
    let _ = w.write_fmt(args);
    let _ = w.write_str("\n");
}

/// Exception and panic path: take the log even if this CPU died holding it.
pub fn force_print(args: fmt::Arguments) {
    if let Some(mut l) = LOG.try_lock() {
        let _ = l.write_fmt(args);
        return;
    }
    let mut spins = 0u32;
    loop {
        if let Some(mut l) = LOG.try_lock() {
            let _ = l.write_fmt(args);
            return;
        }
        spins += 1;
        if spins > 50_000_000 {
            unsafe { LOG.force_unlock() };
        }
        core::hint::spin_loop();
    }
}

#[macro_export]
macro_rules! kprint {
    ($($arg:tt)*) => { $crate::console::_print(format_args!($($arg)*)) };
}
#[macro_export]
macro_rules! kprintln {
    () => { $crate::kprint!("\n") };
    ($($arg:tt)*) => { $crate::console::_print(format_args!("{}\n", format_args!($($arg)*))) };
}
#[macro_export]
macro_rules! kforce {
    ($($arg:tt)*) => { $crate::console::force_print(format_args!($($arg)*)) };
}
