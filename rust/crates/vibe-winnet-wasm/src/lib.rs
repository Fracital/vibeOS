//! Standalone zero-import `no_std` Rust/WASM HTTP/URL helpers for `src/nt/x86hle/winNet.ts`:
//! - `InternetCrackUrl`-style URL parser (scheme, host, port, path offset)
//! - HTTP/1.x response status line parser
//! - Chunked transfer-encoding decoder

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WINNET_VERSION: u32 = 1;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CrackedUrl {
    pub valid: u32,
    pub scheme_len: u32,
    pub host_off: u32,
    pub host_len: u32,
    pub port: u32,
    pub path_off: u32,
    pub path_len: u32,
}

fn eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    for i in 0..a.len() {
        let la = if a[i] >= b'A' && a[i] <= b'Z' { a[i] + 32 } else { a[i] };
        let lb = if b[i] >= b'A' && b[i] <= b'Z' { b[i] + 32 } else { b[i] };
        if la != lb { return false; }
    }
    true
}

pub fn crack_url(url: &[u8]) -> CrackedUrl {
    let Some(sep) = url.windows(3).position(|w| w == b"://") else {
        return CrackedUrl::default();
    };
    let scheme = &url[..sep];
    let default_port = if eq_icase(scheme, b"https") { 443 } else if eq_icase(scheme, b"ftp") { 21 } else { 80 };
    let auth_start = sep + 3;
    let mut auth_end = url.len();
    for i in auth_start..url.len() {
        if url[i] == b'/' || url[i] == b'?' || url[i] == b'#' {
            auth_end = i;
            break;
        }
    }
    let auth = &url[auth_start..auth_end];
    let (host_len, port) = if let Some(colon) = auth.iter().rposition(|&c| c == b':') {
        let mut p = 0u32;
        for &b in &auth[colon + 1..] {
            if !b.is_ascii_digit() { return CrackedUrl::default(); }
            p = p * 10 + (b - b'0') as u32;
        }
        (colon, p)
    } else {
        (auth.len(), default_port)
    };
    CrackedUrl {
        valid: 1,
        scheme_len: sep as u32,
        host_off: auth_start as u32,
        host_len: host_len as u32,
        port,
        path_off: auth_end as u32,
        path_len: (url.len() - auth_end) as u32,
    }
}

/// Parses `"HTTP/1.x <code> ..."` returning HTTP status code or `-1`.
pub fn parse_http_status(line: &[u8]) -> i32 {
    if line.len() < 12 || !line.starts_with(b"HTTP/") { return -1; }
    let Some(sp) = line.iter().position(|&c| c == b' ') else { return -1; };
    if sp + 4 > line.len() { return -1; }
    let d0 = line[sp + 1];
    let d1 = line[sp + 2];
    let d2 = line[sp + 3];
    if !d0.is_ascii_digit() || !d1.is_ascii_digit() || !d2.is_ascii_digit() { return -1; }
    ((d0 - b'0') as i32) * 100 + ((d1 - b'0') as i32) * 10 + ((d2 - b'0') as i32)
}

fn hex_val(b: u8) -> i32 {
    if b >= b'0' && b <= b'9' { (b - b'0') as i32 }
    else if b >= b'a' && b <= b'f' { (b - b'a' + 10) as i32 }
    else if b >= b'A' && b <= b'F' { (b - b'A' + 10) as i32 }
    else { -1 }
}

/// Decodes HTTP/1.1 chunked transfer-encoding into `out`. Returns decoded byte count or `-1`.
pub fn decode_chunked(input: &[u8], out: &mut [u8]) -> i32 {
    let mut i = 0usize;
    let mut o = 0usize;
    loop {
        let line_start = i;
        while i + 1 < input.len() && !(input[i] == b'\r' && input[i + 1] == b'\n') {
            i += 1;
        }
        if i + 1 >= input.len() { return -1; }
        let mut size = 0usize;
        let mut saw_digit = false;
        for &b in &input[line_start..i] {
            if b == b';' { break; }
            let h = hex_val(b);
            if h < 0 { return -1; }
            size = size.saturating_mul(16).saturating_add(h as usize);
            saw_digit = true;
        }
        if !saw_digit { return -1; }
        i += 2; // skip CRLF
        if size == 0 {
            return o as i32;
        }
        if i + size + 2 > input.len() || o + size > out.len() {
            return -1;
        }
        out[o..o + size].copy_from_slice(&input[i..i + size]);
        o += size;
        i += size;
        if input[i] != b'\r' || input[i + 1] != b'\n' { return -1; }
        i += 2;
    }
}

static mut IN_BUF: [u8; 4096] = [0; 4096];
static mut OUT_BUF: [u8; 4096] = [0; 4096];
static mut LAST_URL: CrackedUrl = CrackedUrl { valid: 0, scheme_len: 0, host_off: 0, host_len: 0, port: 0, path_off: 0, path_len: 0 };

#[unsafe(no_mangle)] pub extern "C" fn winnet_version() -> u32 { WINNET_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn winnet_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn winnet_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn winnet_url_ptr() -> *const CrackedUrl { core::ptr::addr_of!(LAST_URL) }

#[unsafe(no_mangle)]
pub extern "C" fn winnet_crack_url(len: u32) -> u32 {
    let n = (len as usize).min(4096);
    unsafe {
        let u = crack_url(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_URL = u;
        u.valid
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn winnet_parse_status(len: u32) -> i32 {
    let n = (len as usize).min(4096);
    unsafe { parse_http_status(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn winnet_decode_chunked(len: u32) -> i32 {
    let n = (len as usize).min(4096);
    unsafe { decode_chunked(&(&*core::ptr::addr_of!(IN_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_status_and_chunked() {
        let u = crack_url(b"https://example.com:8443/index.html");
        assert_eq!((u.valid, u.scheme_len, u.host_off, u.host_len, u.port, u.path_len), (1, 5, 8, 11, 8443, 11));
        assert_eq!(parse_http_status(b"HTTP/1.1 200 OK"), 200);
        let mut out = [0u8; 64];
        let n = decode_chunked(b"5\r\nHello\r\n6\r\n World\r\n0\r\n\r\n", &mut out);
        assert_eq!(n, 11);
        assert_eq!(&out[..11], b"Hello World");
    }
}
