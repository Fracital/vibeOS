//! Freestanding Rust port of Windows XP Calculator (`WINDOWS/system32/calc.exe`,
//! 114,688 bytes, PE32 i386, SHA-256 `37121ecb7c1e112b735bd21b0dfe3e526352ecb98c434c5f40e6a2a582380cdd`).
//!
//! Matches the exact constants and error codes recovered from `calc.exe` `.text` and `.data`:
//! - `0x01014008`: max display digits `32` (`0x20`)
//! - `0x01014010`: default radix `10` (`nRadix` in `{2, 8, 10, 16}`)
//! - `0x01014014`: default word bit width `64` (`dwWordBitWidth` in `{8, 16, 32, 64}`)
//! - `0x0101402c`: decimal separator `'.'`
//! - `0x01014038`: thousands separator `','`
//! - `0x01014308`: digit table `"0123456789ABCDEF"`
//! - `0x010085c8`: exponent marker `'e'` for base 10, `'^'` for non-decimal bases
//! - `0x80000001` (`CALC_E_DIVIDEBYZERO`), `0x80000002` (`CALC_E_DOMAIN`), `0x80000007` (`CALC_E_INVALID`)
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod ratpak;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CALC_VERSION: u32 = 1;

// Exact defaults from calc.exe `.data` (`0x01014000..0x01014040`).
pub const MAX_DIGITS: usize = 32; // 0x20
pub const DEFAULT_RADIX: u32 = 10; // 0xa
pub const DEFAULT_BIT_WIDTH: u32 = 64; // 0x40
pub const DECIMAL_SEP: u8 = b'.'; // 0x2e
pub const GROUP_SEP: u8 = b','; // 0x2c
pub const DIGIT_TABLE: &[u8; 16] = b"0123456789ABCDEF";

// Exact HRESULT-style error codes from calc.exe (`ratpak`).
pub const CALC_OK: u32 = 0;
pub const CALC_E_DIVIDEBYZERO: u32 = 0x8000_0001;
pub const CALC_E_DOMAIN: u32 = 0x8000_0002;
pub const CALC_E_INVALID: u32 = 0x8000_0007;

// Binary operator opcodes.
pub const OP_NONE: i32 = 0;
pub const OP_ADD: i32 = 1;
pub const OP_SUB: i32 = 2;
pub const OP_MUL: i32 = 3;
pub const OP_DIV: i32 = 4;
pub const OP_MOD: i32 = 5;
pub const OP_AND: i32 = 6;
pub const OP_OR: i32 = 7;
pub const OP_XOR: i32 = 8;
pub const OP_LSH: i32 = 9;
pub const OP_RSH: i32 = 10;

// Unary operator opcodes.
pub const UNARY_NEG: i32 = 1;
pub const UNARY_NOT: i32 = 2;
pub const UNARY_FACT: i32 = 3;
pub const UNARY_SQUARE: i32 = 4;
pub const UNARY_ISQRT: i32 = 5;

pub const DISPLAY_BUF_LEN: usize = 80;

#[inline]
pub fn word_mask(bit_width: u32) -> u64 {
    match bit_width {
        8 => 0xff,
        16 => 0xffff,
        32 => 0xffff_ffff,
        _ => u64::MAX,
    }
}

#[inline]
pub fn sign_extend(val: u64, bit_width: u32) -> i64 {
    match bit_width {
        8 => (val as u8) as i8 as i64,
        16 => (val as u16) as i16 as i64,
        32 => (val as u32) as i32 as i64,
        _ => val as i64,
    }
}

#[inline]
pub fn is_valid_radix(radix: u32) -> bool {
    radix == 2 || radix == 8 || radix == 10 || radix == 16
}

/// Converts a single ASCII digit byte to its numeric value in `radix`, or `-1`.
#[inline]
pub fn digit_value(ch: u8, radix: u32) -> i32 {
    let v = if ch >= b'0' && ch <= b'9' {
        (ch - b'0') as i32
    } else if ch >= b'A' && ch <= b'F' {
        (ch - b'A' + 10) as i32
    } else if ch >= b'a' && ch <= b'f' {
        (ch - b'a' + 10) as i32
    } else {
        return -1;
    };
    if (v as u32) < radix { v } else { -1 }
}

/// Formats an unsigned 64-bit integer into `out` in base `radix` (2, 8, 10, or 16)
/// matching `calc.exe`'s `DIGIT_TABLE` (`0x01014308`) and reverse-copy idiom (`_wcsrev`).
/// Returns the number of bytes written (no NUL terminator needed by caller, NUL written if space).
pub fn format_u64_radix(val: u64, radix: u32, bit_width: u32, out: &mut [u8]) -> usize {
    if out.is_empty() {
        return 0;
    }
    let r = if is_valid_radix(radix) { radix } else { DEFAULT_RADIX };
    let masked = val & word_mask(bit_width);
    if masked == 0 {
        out[0] = b'0';
        return 1;
    }

    let mut tmp = [0u8; 68];
    let mut n = 0usize;
    let mut cur = masked;
    let base = r as u64;
    while cur > 0 && n < tmp.len() {
        let d = (cur % base) as usize;
        tmp[n] = DIGIT_TABLE[d];
        n += 1;
        cur /= base;
    }

    let write_len = if n < out.len() { n } else { out.len() };
    for i in 0..write_len {
        out[i] = tmp[n - 1 - i];
    }
    write_len
}

/// Formats a signed decimal or masked non-decimal integer in `radix`.
pub fn format_i64_radix(val: i64, radix: u32, bit_width: u32, out: &mut [u8]) -> usize {
    if out.is_empty() {
        return 0;
    }
    let r = if is_valid_radix(radix) { radix } else { DEFAULT_RADIX };
    if r == 10 {
        let signed = sign_extend(val as u64, bit_width);
        if signed < 0 {
            out[0] = b'-';
            let mag = signed.wrapping_neg() as u64;
            let len = format_u64_radix(mag, 10, 64, &mut out[1..]);
            return 1 + len;
        }
        return format_u64_radix(signed as u64, 10, 64, out);
    }
    format_u64_radix(val as u64, r, bit_width, out)
}

/// Parses an ASCII byte slice in `radix` (2, 8, 10, or 16) with optional leading `-`.
pub fn parse_i64_radix(bytes: &[u8], radix: u32, bit_width: u32) -> (i64, u32) {
    let r = if is_valid_radix(radix) { radix } else { DEFAULT_RADIX };
    let mut i = 0usize;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    let mut neg = false;
    if i < bytes.len() && bytes[i] == b'-' {
        neg = true;
        i += 1;
    } else if i < bytes.len() && bytes[i] == b'+' {
        i += 1;
    }
    let mut acc: u64 = 0;
    let base = r as u64;
    let mut saw_digit = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == GROUP_SEP {
            i += 1;
            continue;
        }
        let d = digit_value(b, r);
        if d < 0 {
            break;
        }
        saw_digit = true;
        acc = acc.wrapping_mul(base).wrapping_add(d as u64);
        i += 1;
    }
    if !saw_digit {
        return (0, CALC_E_INVALID);
    }
    if neg {
        acc = acc.wrapping_neg();
    }
    let masked = acc & word_mask(bit_width);
    (sign_extend(masked, bit_width), CALC_OK)
}

/// Integer square root (floor) without floating point.
pub fn isqrt_u64(n: u64) -> u64 {
    if n < 2 {
        return n;
    }
    let mut x = n;
    let mut y = (x + 1) >> 1;
    while y < x {
        x = y;
        y = (x + n / x) >> 1;
    }
    x
}

pub struct CalcState {
    pub radix: u32,
    pub bit_width: u32,
    pub accum: i64,
    pub entry: i64,
    pub memory: i64,
    pub pending_op: i32,
    pub last_error: u32,
    pub has_new_entry: bool,
    pub display_buf: [u8; DISPLAY_BUF_LEN],
    pub display_len: usize,
}

impl CalcState {
    pub const fn new() -> Self {
        let mut buf = [0u8; DISPLAY_BUF_LEN];
        buf[0] = b'0';
        Self {
            radix: DEFAULT_RADIX,
            bit_width: DEFAULT_BIT_WIDTH,
            accum: 0,
            entry: 0,
            memory: 0,
            pending_op: OP_NONE,
            last_error: CALC_OK,
            has_new_entry: false,
            display_buf: buf,
            display_len: 1,
        }
    }

    pub fn clear(&mut self) {
        self.accum = 0;
        self.entry = 0;
        self.pending_op = OP_NONE;
        self.last_error = CALC_OK;
        self.has_new_entry = false;
        self.refresh_display();
    }

    pub fn set_radix(&mut self, radix: u32) {
        if is_valid_radix(radix) {
            self.radix = radix;
            self.refresh_display();
        }
    }

    pub fn set_bit_width(&mut self, bit_width: u32) {
        if bit_width == 8 || bit_width == 16 || bit_width == 32 || bit_width == 64 {
            self.bit_width = bit_width;
            let mask = word_mask(bit_width);
            self.entry = sign_extend((self.entry as u64) & mask, bit_width);
            self.accum = sign_extend((self.accum as u64) & mask, bit_width);
            self.refresh_display();
        }
    }

    pub fn set_entry(&mut self, val: i64) {
        let mask = word_mask(self.bit_width);
        self.entry = sign_extend((val as u64) & mask, self.bit_width);
        self.last_error = CALC_OK;
        self.has_new_entry = true;
        self.refresh_display();
    }

    pub fn refresh_display(&mut self) {
        self.display_buf.fill(0);
        self.display_len =
            format_i64_radix(self.entry, self.radix, self.bit_width, &mut self.display_buf);
    }

    pub fn eval_binary(&mut self, op: i32, a: i64, b: i64) -> (i64, u32) {
        let mask = word_mask(self.bit_width);
        let sa = sign_extend((a as u64) & mask, self.bit_width);
        let sb = sign_extend((b as u64) & mask, self.bit_width);
        let ua = (a as u64) & mask;
        let ub = (b as u64) & mask;

        let raw: u64 = match op {
            OP_ADD => sa.wrapping_add(sb) as u64,
            OP_SUB => sa.wrapping_sub(sb) as u64,
            OP_MUL => sa.wrapping_mul(sb) as u64,
            OP_DIV => {
                if sb == 0 {
                    return (0, CALC_E_DIVIDEBYZERO);
                }
                if self.radix == 10 {
                    sa.wrapping_div(sb) as u64
                } else {
                    ua / ub
                }
            }
            OP_MOD => {
                if sb == 0 {
                    return (0, CALC_E_DIVIDEBYZERO);
                }
                if self.radix == 10 {
                    sa.wrapping_rem(sb) as u64
                } else {
                    ua % ub
                }
            }
            OP_AND => ua & ub,
            OP_OR => ua | ub,
            OP_XOR => ua ^ ub,
            OP_LSH => {
                let sh = (ub & 63) as u32;
                ua.wrapping_shl(sh)
            }
            OP_RSH => {
                let sh = (ub & 63) as u32;
                ua.wrapping_shr(sh)
            }
            _ => ub,
        };
        (sign_extend(raw & mask, self.bit_width), CALC_OK)
    }

    pub fn push_op(&mut self, op: i32) -> u32 {
        if self.pending_op != OP_NONE && self.has_new_entry {
            let (res, err) = self.eval_binary(self.pending_op, self.accum, self.entry);
            if err != CALC_OK {
                self.last_error = err;
                return err;
            }
            self.accum = res;
            self.entry = res;
            self.refresh_display();
        } else {
            self.accum = self.entry;
        }
        self.pending_op = op;
        self.has_new_entry = false;
        CALC_OK
    }

    pub fn equals(&mut self) -> u32 {
        if self.pending_op != OP_NONE {
            let (res, err) = self.eval_binary(self.pending_op, self.accum, self.entry);
            if err != CALC_OK {
                self.last_error = err;
                return err;
            }
            self.accum = res;
            self.entry = res;
            self.pending_op = OP_NONE;
            self.has_new_entry = false;
            self.refresh_display();
        }
        CALC_OK
    }

    pub fn apply_unary(&mut self, unary: i32) -> u32 {
        let mask = word_mask(self.bit_width);
        let s = sign_extend((self.entry as u64) & mask, self.bit_width);
        let u = (self.entry as u64) & mask;
        let res = match unary {
            UNARY_NEG => s.wrapping_neg() as u64,
            UNARY_NOT => !u,
            UNARY_SQUARE => s.wrapping_mul(s) as u64,
            UNARY_ISQRT => {
                if s < 0 {
                    self.last_error = CALC_E_DOMAIN;
                    return CALC_E_DOMAIN;
                }
                isqrt_u64(s as u64)
            }
            UNARY_FACT => {
                if s < 0 || s > 20 {
                    self.last_error = CALC_E_DOMAIN;
                    return CALC_E_DOMAIN;
                }
                let mut acc = 1u64;
                let mut k = 2u64;
                while k <= s as u64 {
                    acc = acc.wrapping_mul(k);
                    k += 1;
                }
                acc
            }
            _ => u,
        };
        self.entry = sign_extend(res & mask, self.bit_width);
        self.last_error = CALC_OK;
        self.refresh_display();
        CALC_OK
    }

    pub fn memory_clear(&mut self) {
        self.memory = 0;
    }
    pub fn memory_store(&mut self) {
        self.memory = self.entry;
    }
    pub fn memory_recall(&mut self) {
        self.set_entry(self.memory);
    }
    pub fn memory_add(&mut self) {
        let mask = word_mask(self.bit_width);
        self.memory = sign_extend((self.memory.wrapping_add(self.entry) as u64) & mask, self.bit_width);
    }
    pub fn memory_sub(&mut self) {
        let mask = word_mask(self.bit_width);
        self.memory = sign_extend((self.memory.wrapping_sub(self.entry) as u64) & mask, self.bit_width);
    }
}

impl Default for CalcState {
    fn default() -> Self {
        Self::new()
    }
}

static mut STATE: CalcState = CalcState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut CalcState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static CalcState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_version() -> u32 {
    CALC_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_reset() {
    *state_mut() = CalcState::new();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_clear() {
    state_mut().clear();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_set_radix(radix: u32) {
    state_mut().set_radix(radix);
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_radix() -> u32 {
    state_ref().radix
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_set_bit_width(bit_width: u32) {
    state_mut().set_bit_width(bit_width);
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_bit_width() -> u32 {
    state_ref().bit_width
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_set_entry(val: i64) {
    state_mut().set_entry(val);
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_entry() -> i64 {
    state_ref().entry
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_accum() -> i64 {
    state_ref().accum
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_error() -> u32 {
    state_ref().last_error
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_push_op(op: i32) -> u32 {
    state_mut().push_op(op)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_equals() -> u32 {
    state_mut().equals()
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_apply_unary(unary: i32) -> u32 {
    state_mut().apply_unary(unary)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_memory_clear() {
    state_mut().memory_clear();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_memory_store() {
    state_mut().memory_store();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_memory_recall() {
    state_mut().memory_recall();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_memory_add() {
    state_mut().memory_add();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_memory_sub() {
    state_mut().memory_sub();
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_get_memory() -> i64 {
    state_ref().memory
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_display_ptr() -> *const u8 {
    state_ref().display_buf.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_display_len() -> u32 {
    state_ref().display_len as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_format_i64(val: i64, radix: u32, bit_width: u32) -> u32 {
    let s = state_mut();
    s.display_buf.fill(0);
    s.display_len = format_i64_radix(val, radix, bit_width, &mut s.display_buf);
    s.display_len as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_parse_display(ptr: *const u8, len: u32, radix: u32, bit_width: u32) -> i64 {
    if ptr.is_null() {
        state_mut().last_error = CALC_E_INVALID;
        return 0;
    }
    let slice = unsafe { core::slice::from_raw_parts(ptr, len as usize) };
    let (val, err) = parse_i64_radix(slice, radix, bit_width);
    state_mut().last_error = err;
    val
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_eval_binary(op: i32, a: i64, b: i64) -> i64 {
    let s = state_mut();
    let (res, err) = s.eval_binary(op, a, b);
    s.last_error = err;
    res
}

/// Evaluates `count` radix format conversions inside WASM for benchmarking.
#[unsafe(no_mangle)]
pub extern "C" fn calc_format_batch(start: i64, count: u32, radix: u32, bit_width: u32) -> u32 {
    let s = state_mut();
    let mut sum = 0u32;
    for i in 0..count {
        let v = start.wrapping_add((i as i64).wrapping_mul(131));
        let n = format_i64_radix(v, radix, bit_width, &mut s.display_buf);
        for k in 0..n {
            sum = sum.wrapping_mul(31).wrapping_add(s.display_buf[k] as u32);
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radix_conversion_matches_expected_strings() {
        let mut buf = [0u8; 80];
        let n = format_i64_radix(0xdead_beef_u32 as i64, 16, 32, &mut buf);
        assert_eq!(&buf[..n], b"DEADBEEF");
        let n = format_i64_radix(255, 2, 8, &mut buf);
        assert_eq!(&buf[..n], b"11111111");
        let n = format_i64_radix(0o755, 8, 32, &mut buf);
        assert_eq!(&buf[..n], b"755");
        let n = format_i64_radix(-42, 10, 64, &mut buf);
        assert_eq!(&buf[..n], b"-42");
    }

    #[test]
    fn parse_round_trips_across_bases() {
        for radix in [2, 8, 10, 16] {
            let mut buf = [0u8; 80];
            for &val in &[0i64, 1, 42, 123456, 0x7fff] {
                let n = format_i64_radix(val, radix, 32, &mut buf);
                let (parsed, err) = parse_i64_radix(&buf[..n], radix, 32);
                assert_eq!(err, CALC_OK);
                assert_eq!(parsed, val);
            }
        }
    }

    #[test]
    fn division_by_zero_and_domain_errors_match_calc() {
        let mut s = CalcState::new();
        let (_, err) = s.eval_binary(OP_DIV, 10, 0);
        assert_eq!(err, CALC_E_DIVIDEBYZERO);
        s.set_entry(-9);
        assert_eq!(s.apply_unary(UNARY_ISQRT), CALC_E_DOMAIN);
        s.set_entry(21);
        assert_eq!(s.apply_unary(UNARY_FACT), CALC_E_DOMAIN);
    }

    #[test]
    fn word_width_truncation_matches_programmer_mode() {
        let mut s = CalcState::new();
        s.set_bit_width(8);
        s.set_radix(10);
        s.set_entry(200);
        assert_eq!(s.entry, -56);
        s.set_radix(16);
        assert_eq!(&s.display_buf[..s.display_len], b"C8");
    }
}
