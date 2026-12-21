//! Standalone zero-import `no_std` Rust/WASM `stdio` utilities
//! for `src/nt/x86hle/msvcrtStdio.ts`:
//! - `printf` format specifier parser (flags, width, precision, length modifier, conversion byte)
//! - Buffered `FILE` I/O ring buffer (`write`, `read`, `available`, `reset`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const STDIO_VERSION: u32 = 1;
const RING_CAP: usize = 4096;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FormatSpec {
    pub valid: u32,
    pub flags: u32,     // bit0='-', bit1='+', bit2=' ', bit3='0', bit4='#'
    pub width: i32,     // -1 if unspecified
    pub precision: i32, // -1 if unspecified
    pub length: u32,    // 0=none, 1=h, 2=l, 3=ll, 4=z
    pub spec: u32,      // conversion char ASCII code
    pub consumed: u32,  // bytes consumed including leading '%'
}

/// Parses a single `printf` conversion specifier starting at `fmt[0] == b'%'`.
pub fn parse_format_spec(fmt: &[u8]) -> FormatSpec {
    if fmt.len() < 2 || fmt[0] != b'%' { return FormatSpec::default(); }
    let mut i = 1usize;
    let mut flags = 0u32;
    while i < fmt.len() {
        match fmt[i] {
            b'-' => flags |= 1,
            b'+' => flags |= 2,
            b' ' => flags |= 4,
            b'0' => flags |= 8,
            b'#' => flags |= 16,
            _ => break,
        }
        i += 1;
    }
    let mut width = -1i32;
    if i < fmt.len() && fmt[i].is_ascii_digit() {
        width = 0;
        while i < fmt.len() && fmt[i].is_ascii_digit() {
            width = width * 10 + (fmt[i] - b'0') as i32;
            i += 1;
        }
    }
    let mut precision = -1i32;
    if i < fmt.len() && fmt[i] == b'.' {
        i += 1;
        precision = 0;
        while i < fmt.len() && fmt[i].is_ascii_digit() {
            precision = precision * 10 + (fmt[i] - b'0') as i32;
            i += 1;
        }
    }
    let mut length = 0u32;
    if i < fmt.len() {
        if fmt[i] == b'h' { length = 1; i += 1; }
        else if fmt[i] == b'l' {
            if i + 1 < fmt.len() && fmt[i + 1] == b'l' { length = 3; i += 2; }
            else { length = 2; i += 1; }
        } else if fmt[i] == b'z' { length = 4; i += 1; }
    }
    if i >= fmt.len() { return FormatSpec::default(); }
    let spec = fmt[i] as u32;
    i += 1;
    FormatSpec { valid: 1, flags, width, precision, length, spec, consumed: i as u32 }
}

pub struct IoRing {
    pub buf: [u8; RING_CAP],
    pub head: usize,
    pub tail: usize,
    pub count: usize,
}

impl IoRing {
    pub const fn new() -> Self {
        Self { buf: [0; RING_CAP], head: 0, tail: 0, count: 0 }
    }
    pub fn reset(&mut self) { self.head = 0; self.tail = 0; self.count = 0; }
    pub fn write(&mut self, data: &[u8]) -> usize {
        let mut w = 0usize;
        for &b in data {
            if self.count >= RING_CAP { break; }
            self.buf[self.head] = b;
            self.head = (self.head + 1) % RING_CAP;
            self.count += 1;
            w += 1;
        }
        w
    }
    pub fn read(&mut self, out: &mut [u8]) -> usize {
        let mut r = 0usize;
        while r < out.len() && self.count > 0 {
            out[r] = self.buf[self.tail];
            self.tail = (self.tail + 1) % RING_CAP;
            self.count -= 1;
            r += 1;
        }
        r
    }
}

static mut IN_BUF: [u8; 1024] = [0; 1024];
static mut OUT_BUF: [u8; 1024] = [0; 1024];
static mut LAST_SPEC: FormatSpec = FormatSpec { valid: 0, flags: 0, width: -1, precision: -1, length: 0, spec: 0, consumed: 0 };
static mut RING: IoRing = IoRing::new();

#[unsafe(no_mangle)] pub extern "C" fn stdio_version() -> u32 { STDIO_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn stdio_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn stdio_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn stdio_spec_ptr() -> *const FormatSpec { core::ptr::addr_of!(LAST_SPEC) }

#[unsafe(no_mangle)]
pub extern "C" fn stdio_parse_format(len: u32) -> u32 {
    let n = (len as usize).min(1024);
    unsafe {
        let s = parse_format_spec(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_SPEC = s;
        s.valid
    }
}

#[unsafe(no_mangle)] pub extern "C" fn stdio_ring_reset() { unsafe { (*core::ptr::addr_of_mut!(RING)).reset(); } }
#[unsafe(no_mangle)] pub extern "C" fn stdio_ring_available() -> u32 { unsafe { (*core::ptr::addr_of!(RING)).count as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn stdio_ring_write(len: u32) -> u32 {
    let n = (len as usize).min(1024);
    unsafe { (*core::ptr::addr_of_mut!(RING)).write(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32 }
}
#[unsafe(no_mangle)] pub extern "C" fn stdio_ring_read(max_len: u32) -> u32 {
    let n = (max_len as usize).min(1024);
    unsafe { (*core::ptr::addr_of_mut!(RING)).read(&mut (&mut *core::ptr::addr_of_mut!(OUT_BUF))[..n]) as u32 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_and_ring() {
        let s = parse_format_spec(b"%-08.3lld rest");
        assert_eq!((s.valid, s.flags, s.width, s.precision, s.length, s.spec, s.consumed), (1, 9, 8, 3, 3, b'd' as u32, 9));
        let mut r = IoRing::new();
        assert_eq!(r.write(b"hello"), 5);
        let mut out = [0u8; 8];
        assert_eq!(r.read(&mut out), 5);
        assert_eq!(&out[..5], b"hello");
    }
}
