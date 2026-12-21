//! MSVCRT number conversion, ported statement for statement from `parseIntCore`,
//! `parseFloatCore` and `formatIntRadix` in `src/nt/crt/crtString.ts`. No Windows
//! dependency, no host imports: the wasm module reads guest bytes from its own linear memory.
//!
//! C ABI (all pointers are offsets into the module memory):
//! - `crt_alloc(len)` / `crt_free(ptr, len)`
//! - `crt_strtoint(s, base, kind, out) -> overflow`; kind 0 = i32, 1 = u32, 2 = i64, 3 = u64.
//!   `out`: u64 value at +0 (two's complement low 64 bits), u32 end index at +8, u32 overflow at +12.
//! - `crt_strtod(s, out) -> overflow`; `out`: f64 at +0, u32 end index at +8, u32 overflow at +12.
//! - `crt_itoa(lo, hi, radix, signed, out, cap) -> len`.

#![allow(clippy::missing_safety_doc)]

const UINT64_MAX: i128 = (1i128 << 64) - 1;

fn is_space(c: u8) -> bool {
    c == 0x20 || (0x09..=0x0d).contains(&c)
}
fn is_digit(c: u8) -> bool {
    c.is_ascii_digit()
}
fn lower(c: u8) -> u8 {
    if c.is_ascii_uppercase() { c + 0x20 } else { c }
}
fn digit_value(c: u8) -> i32 {
    match c {
        b'0'..=b'9' => (c - b'0') as i32,
        b'A'..=b'Z' => (c - b'A') as i32 + 10,
        b'a'..=b'z' => (c - b'a') as i32 + 10,
        _ => -1,
    }
}

/// Reads past the end as NUL, like the guest string terminator.
struct Src<'a>(&'a [u8]);
impl Src<'_> {
    fn at(&self, i: usize) -> u8 {
        self.0.get(i).copied().unwrap_or(0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IntResult {
    pub value: i128,
    pub end: usize,
    pub overflow: bool,
}

pub fn parse_int(s: &[u8], base_arg: i32, signed: bool, min: i128, max: i128) -> IntResult {
    let g = Src(s);
    let zero = IntResult { value: 0, end: 0, overflow: false };
    let mut i = 0usize;
    while is_space(g.at(i)) {
        i += 1;
    }
    let mut negative = false;
    match g.at(i) {
        b'-' => {
            negative = true;
            i += 1;
        }
        b'+' => i += 1,
        _ => {}
    }
    let mut base = base_arg;
    if base == 0 {
        if g.at(i) == b'0' {
            let n = g.at(i + 1);
            if n == b'x' || n == b'X' {
                base = 16;
                i += 2;
            } else {
                base = 8;
            }
        } else {
            base = 10;
        }
    } else if base == 16 && g.at(i) == b'0' && (g.at(i + 1) == b'x' || g.at(i + 1) == b'X') {
        let d = digit_value(g.at(i + 2));
        if (0..16).contains(&d) {
            i += 2;
        }
    }
    if !(2..=36).contains(&base) {
        return zero;
    }
    let start = i;
    let mut acc: i128 = 0;
    let mut overflow = false;
    loop {
        let d = digit_value(g.at(i));
        if d < 0 || d >= base {
            break;
        }
        acc = acc * base as i128 + d as i128;
        if acc > UINT64_MAX {
            overflow = true;
            acc = UINT64_MAX;
        }
        i += 1;
    }
    if i == start {
        if base == 16 && i >= 2 && g.at(i - 2) == b'0' && (g.at(i - 1) == b'x' || g.at(i - 1) == b'X') {
            return IntResult { value: 0, end: i - 1, overflow: false };
        }
        return zero;
    }
    if signed {
        let sv = if negative { -acc } else { acc };
        if overflow || sv > max {
            return IntResult { value: if negative { min } else { max }, end: i, overflow: true };
        }
        if sv < min {
            return IntResult { value: min, end: i, overflow: true };
        }
        return IntResult { value: sv, end: i, overflow: false };
    }
    if overflow || acc > max {
        return IntResult { value: max, end: i, overflow: true };
    }
    let v = if negative { (max + 1 - acc) & max } else { acc };
    IntResult { value: v, end: i, overflow: false }
}

pub fn parse_int_kind(s: &[u8], base: i32, kind: u32) -> IntResult {
    match kind {
        0 => parse_int(s, base, true, i32::MIN as i128, i32::MAX as i128),
        1 => parse_int(s, base, false, i32::MIN as i128, u32::MAX as i128),
        2 => parse_int(s, base, true, i64::MIN as i128, i64::MAX as i128),
        _ => parse_int(s, base, false, i64::MIN as i128, UINT64_MAX),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FloatResult {
    pub value: f64,
    pub end: usize,
    pub overflow: bool,
}

pub fn parse_float(s: &[u8]) -> FloatResult {
    let g = Src(s);
    let mut i = 0usize;
    while is_space(g.at(i)) {
        i += 1;
    }
    let mut text = String::new();
    let sign = g.at(i);
    if sign == b'-' || sign == b'+' {
        text.push(sign as char);
        i += 1;
    }
    let (c0, c1, c2) = (lower(g.at(i)), lower(g.at(i + 1)), lower(g.at(i + 2)));
    if (c0, c1, c2) == (b'i', b'n', b'f') {
        let mut end = i + 3;
        if b"inity".iter().enumerate().all(|(k, &c)| lower(g.at(i + 3 + k)) == c) {
            end = i + 8;
        }
        let v = if sign == b'-' { f64::NEG_INFINITY } else { f64::INFINITY };
        return FloatResult { value: v, end, overflow: false };
    }
    if (c0, c1, c2) == (b'n', b'a', b'n') {
        let mut end = i + 3;
        if g.at(end) == b'(' {
            let mut j = end + 1;
            while g.at(j) != 0 && g.at(j) != b')' {
                j += 1;
            }
            if g.at(j) == b')' {
                end = j + 1;
            }
        }
        return FloatResult { value: f64::NAN, end, overflow: false };
    }
    let mut has_digits = false;
    while is_digit(g.at(i)) {
        text.push(g.at(i) as char);
        has_digits = true;
        i += 1;
    }
    if g.at(i) == b'.' {
        text.push('.');
        i += 1;
        while is_digit(g.at(i)) {
            text.push(g.at(i) as char);
            has_digits = true;
            i += 1;
        }
    }
    if !has_digits {
        return FloatResult { value: 0.0, end: 0, overflow: false };
    }
    let e = g.at(i);
    if e == b'e' || e == b'E' {
        let mut j = i + 1;
        let mut exp = String::from("e");
        let es = g.at(j);
        if es == b'-' || es == b'+' {
            exp.push(es as char);
            j += 1;
        }
        let mut any = false;
        while is_digit(g.at(j)) {
            exp.push(g.at(j) as char);
            any = true;
            j += 1;
        }
        if any {
            text.push_str(&exp);
            i = j;
        }
    }
    // Number(str) in JS and f64::from_str are both correctly rounded.
    let value = text.parse::<f64>().unwrap_or(0.0);
    FloatResult { value, end: i, overflow: !value.is_finite() }
}

pub fn format_int_radix(val: i128, radix: u32, signed: bool) -> String {
    if !(2..=36).contains(&radix) {
        return String::new();
    }
    let (neg, mut u) = if signed && val < 0 && radix == 10 {
        (true, (-val) as u128)
    } else if val < 0 {
        (false, (val as u128) & ((1u128 << 64) - 1))
    } else {
        (false, val as u128)
    };
    let mut buf = Vec::new();
    if u == 0 {
        buf.push(b'0');
    }
    while u > 0 {
        buf.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(u % radix as u128) as usize]);
        u /= radix as u128;
    }
    if neg {
        buf.push(b'-');
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_default()
}

// ---- C ABI -----------------------------------------------------------------

unsafe fn cstr<'a>(p: u32) -> &'a [u8] {
    let base = p as usize as *const u8;
    let mut n = 0usize;
    while unsafe { *base.add(n) } != 0 {
        n += 1;
    }
    unsafe { core::slice::from_raw_parts(base, n) }
}

#[unsafe(no_mangle)]
pub extern "C" fn crt_alloc(len: u32) -> u32 {
    let mut v = Vec::<u8>::with_capacity(len.max(1) as usize);
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p as usize as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crt_free(ptr: u32, len: u32) {
    drop(unsafe { Vec::from_raw_parts(ptr as usize as *mut u8, 0, len.max(1) as usize) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crt_strtoint(s: u32, base: i32, kind: u32, out: u32) -> u32 {
    let r = parse_int_kind(unsafe { cstr(s) }, base, kind);
    let o = out as usize as *mut u8;
    unsafe {
        (o as *mut u64).write_unaligned(r.value as u64);
        (o.add(8) as *mut u32).write_unaligned(r.end as u32);
        (o.add(12) as *mut u32).write_unaligned(r.overflow as u32);
    }
    r.overflow as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crt_strtod(s: u32, out: u32) -> u32 {
    let r = parse_float(unsafe { cstr(s) });
    let o = out as usize as *mut u8;
    unsafe {
        (o as *mut u64).write_unaligned(r.value.to_bits());
        (o.add(8) as *mut u32).write_unaligned(r.end as u32);
        (o.add(12) as *mut u32).write_unaligned(r.overflow as u32);
    }
    r.overflow as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn crt_itoa(lo: u32, hi: u32, radix: u32, signed: u32, out: u32, cap: u32) -> u32 {
    let raw = ((hi as u64) << 32) | lo as u64;
    let v = if signed != 0 { raw as i64 as i128 } else { raw as i128 };
    let s = format_int_radix(v, radix, signed != 0);
    let n = s.len().min(cap as usize);
    unsafe { core::ptr::copy_nonoverlapping(s.as_ptr(), out as usize as *mut u8, n) };
    n as u32
}
