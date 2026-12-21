//! Freestanding zero-import Rust/WASM port of hot `src/nt/ntdll/rtl.ts` kernels:
//! - `rtl_compute_crc32` (IEEE 802.3 polynomial `0xEDB88320`, matching `rtl.ts`)
//! - `rtl_hash_string` (X65599 `hash = hash * 65599 + ch`, case-sensitive/insensitive)
//! - `rtl_uniform_step` (`(seed * 0x7fffffed + 0x7fffffc3) % 0x7fffffff`)
//! - `rtl_parse_ipv4` / `rtl_format_ipv4`
//! - `rtl_ver_set_condition_mask` (exact Windows 64-bit bitfield packing)
//! - `rtl_bitmap_count_set` / `rtl_bitmap_find_clear_run`
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const RTL_VERSION: u32 = 1;
const BUF_CAP: usize = 8192;

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; 256] = [0; 256];

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut c = i as u32;
        let mut j = 0;
        while j < 8 {
            if (c & 1) != 0 {
                c = 0xEDB8_8320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            j += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

/// Exact port of `rtl.ts` `rtlComputeCrc32(partialCrc, data)`.
pub fn rtl_compute_crc32(partial_crc: u32, data: &[u8]) -> u32 {
    let mut crc = !partial_crc;
    for &b in data {
        crc = CRC32_TABLE[((crc ^ (b as u32)) & 0xFF) as usize] ^ (crc >> 8);
    }
    !crc
}

#[inline]
pub fn rtl_upcase_char(ch: u16) -> u16 {
    if ch >= b'a' as u16 && ch <= b'z' as u16 {
        ch - 32
    } else if ch >= 0x00E0 && ch <= 0x00FE && ch != 0x00F7 {
        ch - 32
    } else {
        ch
    }
}

/// Exact port of `rtl.ts` `rtlHashString` (X65599).
pub fn rtl_hash_bytes(bytes: &[u8], case_insensitive: bool) -> u32 {
    let mut hash = 0u32;
    for &b in bytes {
        let ch = if case_insensitive {
            rtl_upcase_char(b as u16) as u32
        } else {
            b as u32
        };
        hash = hash.wrapping_mul(65599).wrapping_add(ch);
    }
    hash
}

/// Exact port of `rtl.ts` `rtlUniformStep(seed)`.
#[inline]
pub fn rtl_uniform_step(seed: u32) -> u32 {
    let s = seed as u64;
    ((s * 0x7fff_ffed + 0x7fff_ffc3) % 0x7fff_ffff) as u32
}

/// Exact port of Win32 `VerSetConditionMask(conditionMask, typeMask, condition)`.
#[inline]
pub fn ver_set_condition_mask(mask: u64, type_mask: u32, condition: u8) -> u64 {
    let cond = (condition & 0x7) as u64;
    if type_mask == 0 {
        return mask;
    }
    let mut m = mask;
    let mut bit = 0u32;
    let mut tm = type_mask;
    while tm != 0 && bit < 8 {
        if (tm & 1) != 0 {
            let shift = bit * 3;
            m = (m & !(0x7u64 << shift)) | (cond << shift);
        }
        tm >>= 1;
        bit += 1;
    }
    m
}

/// Parses dotted-quad IPv4 string into network-order u32 (`a<<24 | b<<16 | c<<8 | d`).
/// Returns `(ok, addr)`.
pub fn parse_ipv4(s: &[u8]) -> (bool, u32) {
    let mut octets = [0u32; 4];
    let mut idx = 0usize;
    let mut val = 0u32;
    let mut has_digit = false;
    for &b in s {
        if b >= b'0' && b <= b'9' {
            val = val * 10 + (b - b'0') as u32;
            if val > 255 {
                return (false, 0);
            }
            has_digit = true;
        } else if b == b'.' {
            if !has_digit || idx >= 3 {
                return (false, 0);
            }
            octets[idx] = val;
            idx += 1;
            val = 0;
            has_digit = false;
        } else {
            return (false, 0);
        }
    }
    if !has_digit || idx != 3 {
        return (false, 0);
    }
    octets[3] = val;
    (true, (octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3])
}

/// Formats network-order IPv4 `u32` as dotted-quad ASCII into `out`.
pub fn format_ipv4(addr: u32, out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    for k in 0..4 {
        if k > 0 && pos < out.len() {
            out[pos] = b'.';
            pos += 1;
        }
        let mut v = (addr >> ((3 - k) * 8)) & 0xFF;
        let mut tmp = [0u8; 3];
        let mut n = 0usize;
        if v == 0 {
            tmp[0] = b'0';
            n = 1;
        } else {
            while v > 0 {
                tmp[n] = b'0' + (v % 10) as u8;
                v /= 10;
                n += 1;
            }
        }
        for i in (0..n).rev() {
            if pos < out.len() {
                out[pos] = tmp[i];
                pos += 1;
            }
        }
    }
    pos
}

/// Counts set bits in `buf[..len]` (`RtlNumberOfSetBits`).
pub fn bitmap_count_set(buf: &[u8]) -> u32 {
    let mut total = 0u32;
    for &b in buf {
        total += b.count_ones();
    }
    total
}

/// Finds first contiguous run of `run_len` clear (0) bits in `buf`, or `-1`.
pub fn bitmap_find_clear_run(buf: &[u8], run_len: usize) -> i32 {
    if run_len == 0 {
        return 0;
    }
    let total_bits = buf.len() * 8;
    let mut run = 0usize;
    let mut start = 0usize;
    for bit in 0..total_bits {
        let byte = buf[bit >> 3];
        let is_set = ((byte >> (bit & 7)) & 1) != 0;
        if !is_set {
            if run == 0 {
                start = bit;
            }
            run += 1;
            if run == run_len {
                return start as i32;
            }
        } else {
            run = 0;
        }
    }
    -1
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_version() -> u32 {
    RTL_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_crc32(partial: u32, len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { rtl_compute_crc32(partial, &(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_hash_string_x65599(len: u32, case_insensitive: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { rtl_hash_bytes(&(&*core::ptr::addr_of!(IN_BUF))[..n], case_insensitive != 0) }
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_uniform(seed: u32) -> u32 {
    rtl_uniform_step(seed)
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_ver_set_condition_mask(mask: u64, type_mask: u32, condition: u32) -> u64 {
    ver_set_condition_mask(mask, type_mask, condition as u8)
}

/// Returns `(ok << 32) | addr`.
#[unsafe(no_mangle)]
pub extern "C" fn rtl_parse_ipv4(len: u32) -> u64 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let (ok, addr) = parse_ipv4(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        if ok { (1u64 << 32) | (addr as u64) } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_format_ipv4(addr: u32) -> u32 {
    unsafe { format_ipv4(addr, &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_bitmap_count_set(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { bitmap_count_set(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn rtl_bitmap_find_clear_run(len: u32, run_len: u32) -> i32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { bitmap_find_clear_run(&(&*core::ptr::addr_of!(IN_BUF))[..n], run_len as usize) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_hash_uniform_ipv4_bitmap() {
        assert_eq!(rtl_compute_crc32(0, b"123456789"), 0xCBF4_3926);
        assert_ne!(rtl_hash_bytes(b"NtCreateFile", false), rtl_hash_bytes(b"ntcreatefile", false));
        assert_eq!(rtl_hash_bytes(b"NtCreateFile", true), rtl_hash_bytes(b"ntcreatefile", true));
        assert_eq!(rtl_uniform_step(0), 0x7fff_ffc3);
        assert_eq!(parse_ipv4(b"192.168.1.42"), (true, (192 << 24) | (168 << 16) | (1 << 8) | 42));
        let mut out = [0u8; 32];
        let n = format_ipv4((10 << 24) | (0 << 16) | (0 << 8) | 1, &mut out);
        assert_eq!(&out[..n], b"10.0.0.1");
        assert_eq!(bitmap_count_set(&[0b1010_0101, 0b1111_0000]), 8);
        assert_eq!(bitmap_find_clear_run(&[0b0001_1111], 3), 5);
    }
}
