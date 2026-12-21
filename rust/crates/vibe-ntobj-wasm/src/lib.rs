//! Standalone zero-import `no_std` Rust/WASM NT Object Manager core for `src/nt/ntdll/syscalls.ts`:
//! - NT object path normalizer (`/` -> `\`, collapses duplicate `\`)
//! - Namespace prefix classifier (`\??\`, `\Device\`, `\BaseNamedObjects\`, `\Registry\`)
//! - O(1) NT handle table allocator (`4, 8, 12, ...`, tag-checked lookup & close)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const NTOBJ_VERSION: u32 = 1;
pub const MAX_HANDLES: usize = 256;

pub const NS_UNKNOWN: u32 = 0;
pub const NS_DOS_DEVICES: u32 = 1; // \??\
pub const NS_DEVICE: u32 = 2;      // \Device\
pub const NS_NAMED_OBJ: u32 = 3;   // \BaseNamedObjects\
pub const NS_REGISTRY: u32 = 4;    // \Registry\

#[inline] fn ascii_lower(b: u8) -> u8 { if b >= b'A' && b <= b'Z' { b + 32 } else { b } }

fn starts_with_icase(s: &[u8], p: &[u8]) -> bool {
    if s.len() < p.len() { return false; }
    for i in 0..p.len() {
        if ascii_lower(s[i]) != ascii_lower(p[i]) { return false; }
    }
    true
}

pub fn normalize_nt_path(input: &[u8], out: &mut [u8]) -> usize {
    let mut o = 0usize;
    let mut prev_slash = false;
    for &raw in input {
        let b = if raw == b'/' { b'\\' } else { raw };
        if b == b'\\' {
            if prev_slash { continue; }
            prev_slash = true;
        } else {
            prev_slash = false;
        }
        if o >= out.len() { break; }
        out[o] = b;
        o += 1;
    }
    o
}

pub fn classify_namespace(path: &[u8]) -> u32 {
    if starts_with_icase(path, b"\\??\\") { NS_DOS_DEVICES }
    else if starts_with_icase(path, b"\\Device\\") { NS_DEVICE }
    else if starts_with_icase(path, b"\\BaseNamedObjects\\") { NS_NAMED_OBJ }
    else if starts_with_icase(path, b"\\Registry\\") { NS_REGISTRY }
    else { NS_UNKNOWN }
}

pub struct HandleTable {
    pub in_use: [bool; MAX_HANDLES],
    pub kind: [u32; MAX_HANDLES],
    pub token: [u32; MAX_HANDLES],
    pub count: usize,
}

impl HandleTable {
    pub const fn new() -> Self {
        Self { in_use: [false; MAX_HANDLES], kind: [0; MAX_HANDLES], token: [0; MAX_HANDLES], count: 0 }
    }

    pub fn alloc(&mut self, kind: u32, token: u32) -> u32 {
        for i in 0..MAX_HANDLES {
            if !self.in_use[i] {
                self.in_use[i] = true;
                self.kind[i] = kind;
                self.token[i] = token;
                self.count += 1;
                return ((i + 1) * 4) as u32;
            }
        }
        0
    }

    pub fn lookup(&self, handle: u32) -> (bool, u32, u32) {
        if handle == 0 || (handle & 3) != 0 { return (false, 0, 0); }
        let idx = (handle as usize / 4).wrapping_sub(1);
        if idx >= MAX_HANDLES || !self.in_use[idx] { return (false, 0, 0); }
        (true, self.kind[idx], self.token[idx])
    }

    pub fn close(&mut self, handle: u32) -> bool {
        if handle == 0 || (handle & 3) != 0 { return false; }
        let idx = (handle as usize / 4).wrapping_sub(1);
        if idx >= MAX_HANDLES || !self.in_use[idx] { return false; }
        self.in_use[idx] = false;
        self.kind[idx] = 0;
        self.token[idx] = 0;
        self.count -= 1;
        true
    }
}

static mut IN_BUF: [u8; 1024] = [0; 1024];
static mut OUT_BUF: [u8; 1024] = [0; 1024];
static mut HANDLES: HandleTable = HandleTable::new();

#[unsafe(no_mangle)] pub extern "C" fn ntobj_version() -> u32 { NTOBJ_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn ntobj_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ntobj_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }

#[unsafe(no_mangle)]
pub extern "C" fn ntobj_normalize_path(len: u32) -> u32 {
    let n = (len as usize).min(1024);
    unsafe { normalize_nt_path(&(&*core::ptr::addr_of!(IN_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ntobj_classify_namespace(len: u32) -> u32 {
    let n = (len as usize).min(1024);
    unsafe { classify_namespace(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)] pub extern "C" fn ntobj_handles_reset() { unsafe { *core::ptr::addr_of_mut!(HANDLES) = HandleTable::new(); } }
#[unsafe(no_mangle)] pub extern "C" fn ntobj_handle_alloc(kind: u32, token: u32) -> u32 { unsafe { (*core::ptr::addr_of_mut!(HANDLES)).alloc(kind, token) } }
#[unsafe(no_mangle)] pub extern "C" fn ntobj_handle_close(h: u32) -> u32 { unsafe { if (*core::ptr::addr_of_mut!(HANDLES)).close(h) { 1 } else { 0 } } }
#[unsafe(no_mangle)] pub extern "C" fn ntobj_handle_count() -> u32 { unsafe { (*core::ptr::addr_of!(HANDLES)).count as u32 } }
/// Returns `(ok << 63) | (kind << 32) | token`.
#[unsafe(no_mangle)] pub extern "C" fn ntobj_handle_lookup(h: u32) -> u64 {
    let (ok, kind, token) = unsafe { (*core::ptr::addr_of!(HANDLES)).lookup(h) };
    if ok { (1u64 << 63) | ((kind as u64) << 32) | (token as u64) } else { 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_ns_and_handles() {
        let mut out = [0u8; 64];
        let n = normalize_nt_path(b"\\??//C://WINDOWS\\\\system32", &mut out);
        assert_eq!(&out[..n], b"\\??\\C:\\WINDOWS\\system32");
        assert_eq!(classify_namespace(&out[..n]), NS_DOS_DEVICES);
        assert_eq!(classify_namespace(b"\\Registry\\Machine\\SOFTWARE"), NS_REGISTRY);

        let mut ht = HandleTable::new();
        let h1 = ht.alloc(7, 0x1234);
        assert_eq!(h1, 4);
        assert_eq!(ht.lookup(h1), (true, 7, 0x1234));
        assert!(ht.close(h1));
        assert_eq!(ht.lookup(h1), (false, 0, 0));
    }
}
