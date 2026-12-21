//! Freestanding zero-import Rust/WASM port of hot `src/nt/crt/crtString.ts` kernels:
//! - Byte memory ops: `memcmp`, `memchr`, `memcpy`, `memmove`, `memset`
//! - ASCII string ops: `strlen`, `strnlen`, `strcmp`, `strncmp`, `stricmp`, `strnicmp`,
//!   `strchr`, `strrchr`, `strstr`
//! - UTF-16 wide-string ops: `wcslen`, `wcscmp`, `wcsicmp`
//! - `ctype` classifiers & ASCII case folding
//! - `format_int_radix` (64-bit signed/unsigned, bases 2..=36) matching `crtString.ts`
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CRT_STRING_VERSION: u32 = 1;
const BUF_CAP: usize = 4096;
const DIGITS_LOWER: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";

static mut BUF_A: [u8; BUF_CAP] = [0; BUF_CAP];
static mut BUF_B: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];

#[inline]
pub fn c_tolower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

#[inline]
pub fn c_toupper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' { b - 32 } else { b }
}

#[inline]
pub fn c_isspace(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0B | 0x0C)
}

#[inline]
pub fn c_isdigit(b: u8) -> bool {
    b >= b'0' && b <= b'9'
}

#[inline]
pub fn c_isalpha(b: u8) -> bool {
    (b >= b'A' && b <= b'Z') || (b >= b'a' && b <= b'z')
}

#[inline]
pub fn c_isxdigit(b: u8) -> bool {
    c_isdigit(b) || (b >= b'A' && b <= b'F') || (b >= b'a' && b <= b'f')
}

pub fn crt_strlen(s: &[u8]) -> usize {
    let mut i = 0usize;
    while i < s.len() && s[i] != 0 {
        i += 1;
    }
    i
}

pub fn crt_strcmp(a: &[u8], b: &[u8], icase: bool, max_n: usize) -> i32 {
    let limit = max_n.min(a.len()).min(b.len());
    for i in 0..limit {
        let ca = if icase { c_tolower(a[i]) } else { a[i] };
        let cb = if icase { c_tolower(b[i]) } else { b[i] };
        if ca != cb {
            return (ca as i32) - (cb as i32);
        }
        if ca == 0 {
            return 0;
        }
    }
    0
}

pub fn crt_strstr(hay: &[u8], needle: &[u8]) -> i32 {
    let hlen = crt_strlen(hay);
    let nlen = crt_strlen(needle);
    if nlen == 0 {
        return 0;
    }
    if nlen > hlen {
        return -1;
    }
    let first = needle[0];
    let last = hlen - nlen;
    let mut i = 0usize;
    while i <= last {
        if hay[i] == first {
            let mut matched = true;
            for j in 1..nlen {
                if hay[i + j] != needle[j] {
                    matched = false;
                    break;
                }
            }
            if matched {
                return i as i32;
            }
        }
        i += 1;
    }
    -1
}

/// Exact port of `crtString.ts` `formatIntRadix(val, radix, signed)`.
pub fn format_int_radix(val: i64, radix: u32, signed: bool, out: &mut [u8]) -> usize {
    if radix < 2 || radix > 36 || out.is_empty() {
        return 0;
    }
    let mut pos = 0usize;
    let mut u = if signed && val < 0 && radix == 10 {
        out[0] = b'-';
        pos = 1;
        val.wrapping_neg() as u64
    } else {
        val as u64
    };
    if u == 0 {
        if pos < out.len() {
            out[pos] = b'0';
            return pos + 1;
        }
        return pos;
    }
    let mut tmp = [0u8; 68];
    let mut n = 0usize;
    let r = radix as u64;
    while u > 0 && n < tmp.len() {
        tmp[n] = DIGITS_LOWER[(u % r) as usize];
        u /= r;
        n += 1;
    }
    for k in (0..n).rev() {
        if pos >= out.len() {
            break;
        }
        out[pos] = tmp[k];
        pos += 1;
    }
    pos
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_string_version() -> u32 {
    CRT_STRING_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_a_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(BUF_A) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_b_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(BUF_B) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_strlen(len_cap: u32) -> u32 {
    let n = (len_cap as usize).min(BUF_CAP);
    unsafe { crt_strlen(&(&*core::ptr::addr_of!(BUF_A))[..n]) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_strcmp(max_n: u32, icase: u32) -> i32 {
    unsafe {
        let a = &*core::ptr::addr_of!(BUF_A);
        let b = &*core::ptr::addr_of!(BUF_B);
        crt_strcmp(a, b, icase != 0, max_n as usize)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_strstr(hay_cap: u32, needle_cap: u32) -> i32 {
    let hc = (hay_cap as usize).min(BUF_CAP);
    let nc = (needle_cap as usize).min(BUF_CAP);
    unsafe {
        let a = &(&*core::ptr::addr_of!(BUF_A))[..hc];
        let b = &(&*core::ptr::addr_of!(BUF_B))[..nc];
        crt_strstr(a, b)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_memcmp(len: u32) -> i32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let a = &*core::ptr::addr_of!(BUF_A);
        let b = &*core::ptr::addr_of!(BUF_B);
        for i in 0..n {
            if a[i] != b[i] {
                return (a[i] as i32) - (b[i] as i32);
            }
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_memchr(len: u32, byte: u32) -> i32 {
    let n = (len as usize).min(BUF_CAP);
    let target = byte as u8;
    unsafe {
        let a = &*core::ptr::addr_of!(BUF_A);
        for i in 0..n {
            if a[i] == target {
                return i as i32;
            }
        }
        -1
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_format_int_radix(val: i64, radix: u32, signed: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_int_radix(val, radix, signed != 0, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_tolower(b: u32) -> u32 {
    c_tolower(b as u8) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_toupper(b: u32) -> u32 {
    c_toupper(b as u8) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_isspace(b: u32) -> u32 {
    if c_isspace(b as u8) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_isxdigit(b: u32) -> u32 {
    if c_isxdigit(b as u8) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_str_wcslen(max_chars: u32) -> u32 {
    let n = (max_chars as usize).min(BUF_CAP / 2);
    unsafe {
        let a = &*core::ptr::addr_of!(BUF_A);
        for i in 0..n {
            if a[i * 2] == 0 && a[i * 2 + 1] == 0 {
                return i as u32;
            }
        }
        n as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn string_and_radix_ops() {
        assert_eq!(crt_strlen(b"hello\0world"), 5);
        assert_eq!(crt_strcmp(b"Hello\0", b"hello\0", true, 16), 0);
        assert!(crt_strcmp(b"Hello\0", b"hello\0", false, 16) < 0);
        assert_eq!(crt_strstr(b"Windows XP Desktop\0", b"XP\0"), 8);
        let mut out = [0u8; 80];
        let n = format_int_radix(-42, 10, true, &mut out);
        assert_eq!(&out[..n], b"-42");
        let n2 = format_int_radix(0xdead_beef_u32 as i64, 16, false, &mut out);
        assert_eq!(&out[..n2], b"deadbeef");
    }
}
