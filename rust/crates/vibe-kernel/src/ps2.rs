//! PS/2 keyboard on the 8042: the interrupt handler queues raw bytes, the idle loop decodes
//! scan code set 1 (the controller translates the keyboard's set 2) into US ASCII.

use crate::arch::{inb, outb};
use core::cell::UnsafeCell;
use core::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

const DATA: u16 = 0x60;
const STATUS: u16 = 0x64;

struct Ring {
    buf: UnsafeCell<[u8; 256]>,
    head: AtomicUsize,
    tail: AtomicUsize,
}
unsafe impl Sync for Ring {}

static RING: Ring = Ring { buf: UnsafeCell::new([0; 256]), head: AtomicUsize::new(0), tail: AtomicUsize::new(0) };
static SHIFT: AtomicBool = AtomicBool::new(false);
static CAPS: AtomicBool = AtomicBool::new(false);
static E0: AtomicBool = AtomicBool::new(false);

fn wait_write() -> bool {
    for _ in 0..100_000 {
        if unsafe { inb(STATUS) } & 2 == 0 {
            return true;
        }
    }
    false
}
fn wait_read() -> bool {
    for _ in 0..100_000 {
        if unsafe { inb(STATUS) } & 1 != 0 {
            return true;
        }
    }
    false
}

/// Turns on the first port's interrupt and translation. Returns the controller
/// configuration byte, or None when no controller answers.
pub fn init() -> Option<u8> {
    unsafe {
        if inb(STATUS) == 0xFF {
            return None;
        }
        for _ in 0..64 {
            if inb(STATUS) & 1 == 0 {
                break;
            }
            inb(DATA);
        }
        if !wait_write() {
            return None;
        }
        outb(STATUS, 0x20);
        if !wait_read() {
            return None;
        }
        let cfg = (inb(DATA) | 0x01 | 0x40) & !0x10;
        wait_write();
        outb(STATUS, 0x60);
        wait_write();
        outb(DATA, cfg);
        wait_write();
        outb(STATUS, 0xAE);
        Some(cfg)
    }
}

pub fn irq() {
    let s = unsafe { inb(STATUS) };
    if s & 1 == 0 {
        return;
    }
    let b = unsafe { inb(DATA) };
    if s & 0x20 != 0 {
        // byte from the mouse port
        return;
    }
    let h = RING.head.load(Ordering::Relaxed);
    let next = (h + 1) % 256;
    if next != RING.tail.load(Ordering::Acquire) {
        unsafe { (*RING.buf.get())[h] = b };
        RING.head.store(next, Ordering::Release);
    }
}

const PLAIN: &[u8; 58] = b"\0\x1b1234567890-=\x08\tqwertyuiop[]\n\0asdfghjkl;'`\0\\zxcvbnm,./\0*\0 ";
const SHIFTED: &[u8; 58] = b"\0\x1b!@#$%^&*()_+\x08\tQWERTYUIOP{}\n\0ASDFGHJKL:\"~\0|ZXCVBNM<>?\0*\0 ";

/// Next decoded character typed, if any.
pub fn read_char() -> Option<u8> {
    loop {
        let t = RING.tail.load(Ordering::Relaxed);
        if t == RING.head.load(Ordering::Acquire) {
            return None;
        }
        let sc = unsafe { (*RING.buf.get())[t] };
        RING.tail.store((t + 1) % 256, Ordering::Release);
        if sc == 0xE0 {
            E0.store(true, Ordering::Relaxed);
            continue;
        }
        let ext = E0.swap(false, Ordering::Relaxed);
        let release = sc & 0x80 != 0;
        let code = sc & 0x7F;
        match code {
            0x2A | 0x36 => {
                SHIFT.store(!release, Ordering::Relaxed);
                continue;
            }
            0x3A if !release => {
                CAPS.fetch_xor(true, Ordering::Relaxed);
                continue;
            }
            _ => {}
        }
        if release || ext || code as usize >= PLAIN.len() {
            continue;
        }
        let shift = SHIFT.load(Ordering::Relaxed);
        let mut c = if shift { SHIFTED[code as usize] } else { PLAIN[code as usize] };
        if CAPS.load(Ordering::Relaxed) && c.is_ascii_alphabetic() {
            c ^= 0x20;
        }
        if c != 0 {
            return Some(c);
        }
    }
}
