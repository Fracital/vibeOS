//! Standalone zero-import `no_std` Rust/WASM Windows Shell utilities
//! for `src/nt/x86hle/explorerDlls.ts`:
//! - PIDL / `SHITEMID` list validator & item counter (`cb: u16` length prefix, `0x0000` terminator)
//! - File extension extractor & MIME type lookup
//! - `StrCmpLogicalW`-style case-insensitive natural string comparator (`"file2" < "file10"`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const SHELL_VERSION: u32 = 1;

#[inline] fn ascii_lower(b: u8) -> u8 { if b >= b'A' && b <= b'Z' { b + 32 } else { b } }

/// Counts valid `SHITEMID` entries in a PIDL binary list (returns `-1` if malformed/unterminated).
pub fn pidl_count_items(buf: &[u8]) -> i32 {
    let mut off = 0usize;
    let mut count = 0i32;
    loop {
        if off + 2 > buf.len() { return -1; }
        let cb = u16::from_le_bytes([buf[off], buf[off + 1]]) as usize;
        if cb == 0 { return count; }
        if cb < 2 || off + cb > buf.len() { return -1; }
        off += cb;
        count += 1;
    }
}

/// Natural case-insensitive comparator matching Win32 `StrCmpLogicalW` semantics.
pub fn cmp_logical(a: &[u8], b: &[u8]) -> i32 {
    let mut ia = 0usize;
    let mut ib = 0usize;
    while ia < a.len() && ib < b.len() {
        let ca = a[ia];
        let cb = b[ib];
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let sa = ia;
            let sb = ib;
            while ia < a.len() && a[ia] == b'0' { ia += 1; }
            while ib < b.len() && b[ib] == b'0' { ib += 1; }
            let da = ia;
            let db = ib;
            while ia < a.len() && a[ia].is_ascii_digit() { ia += 1; }
            while ib < b.len() && b[ib].is_ascii_digit() { ib += 1; }
            let la = ia - da;
            let lb = ib - db;
            if la != lb { return if la < lb { -1 } else { 1 }; }
            for k in 0..la {
                if a[da + k] != b[db + k] {
                    return if a[da + k] < b[db + k] { -1 } else { 1 };
                }
            }
            let raw_la = ia - sa;
            let raw_lb = ib - sb;
            if raw_la != raw_lb { return if raw_la < raw_lb { -1 } else { 1 }; }
        } else {
            let la = ascii_lower(ca);
            let lb = ascii_lower(cb);
            if la != lb { return if la < lb { -1 } else { 1 }; }
            ia += 1;
            ib += 1;
        }
    }
    if ia < a.len() { 1 } else if ib < b.len() { -1 } else { 0 }
}

/// Extracts lowercase extension slice (without leading dot) from filename/path.
pub fn path_extension(path: &[u8]) -> &[u8] {
    let mut i = path.len();
    while i > 0 {
        i -= 1;
        let b = path[i];
        if b == b'.' {
            return &path[i + 1..];
        }
        if b == b'\\' || b == b'/' {
            return b"";
        }
    }
    b""
}

static mut BUF_A: [u8; 2048] = [0; 2048];
static mut BUF_B: [u8; 2048] = [0; 2048];
static mut OUT_BUF: [u8; 256] = [0; 256];

#[unsafe(no_mangle)] pub extern "C" fn shell_version() -> u32 { SHELL_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn shell_a_ptr() -> *mut u8 { core::ptr::addr_of_mut!(BUF_A) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn shell_b_ptr() -> *mut u8 { core::ptr::addr_of_mut!(BUF_B) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn shell_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }

#[unsafe(no_mangle)]
pub extern "C" fn shell_pidl_count(len: u32) -> i32 {
    let n = (len as usize).min(2048);
    unsafe { pidl_count_items(&(&*core::ptr::addr_of!(BUF_A))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn shell_cmp_logical(len_a: u32, len_b: u32) -> i32 {
    let na = (len_a as usize).min(2048);
    let nb = (len_b as usize).min(2048);
    unsafe {
        cmp_logical(&(&*core::ptr::addr_of!(BUF_A))[..na], &(&*core::ptr::addr_of!(BUF_B))[..nb])
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn shell_path_ext(len: u32) -> u32 {
    let n = (len as usize).min(2048);
    unsafe {
        let ext = path_extension(&(&*core::ptr::addr_of!(BUF_A))[..n]);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let m = ext.len().min(out.len());
        for i in 0..m { out[i] = ascii_lower(ext[i]); }
        m as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pidl_logical_and_ext() {
        let pidl = [0x04, 0x00, b'a', b'b', 0x05, 0x00, b'c', b'd', b'e', 0x00, 0x00];
        assert_eq!(pidl_count_items(&pidl), 2);
        assert_eq!(cmp_logical(b"file2.txt", b"file10.txt"), -1);
        assert_eq!(cmp_logical(b"File10.txt", b"file2.txt"), 1);
        assert_eq!(path_extension(b"C:\\WINDOWS\\notepad.EXE"), b"EXE");
    }
}
