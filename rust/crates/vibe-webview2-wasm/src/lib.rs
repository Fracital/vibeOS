//! Standalone zero-import `no_std` Rust/WASM WebView2 IPC & navigation core
//! for `src/nt/x86hle/webview2.ts`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WEBVIEW2_VERSION: u32 = 1;

pub const NAV_IDLE: u32 = 0;
pub const NAV_STARTING: u32 = 1;
pub const NAV_CONTENT_LOADING: u32 = 2;
pub const NAV_COMPLETED: u32 = 3;
pub const NAV_FAILED: u32 = 4;

/// Encodes payload `src` with a 4-byte little-endian length prefix into `dst`.
pub fn encode_ipc_frame(src: &[u8], dst: &mut [u8]) -> usize {
    let total = 4 + src.len();
    if total > dst.len() { return 0; }
    dst[0..4].copy_from_slice(&(src.len() as u32).to_le_bytes());
    dst[4..total].copy_from_slice(src);
    total
}

/// Validates a length-prefixed IPC frame and returns payload length or `-1`.
pub fn validate_ipc_frame(frame: &[u8]) -> i32 {
    if frame.len() < 4 { return -1; }
    let len = u32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize;
    if 4 + len > frame.len() { return -1; }
    len as i32
}

/// Lightweight check that `data` is a well-formed trimmed JSON object/array envelope.
pub fn is_valid_json_envelope(data: &[u8]) -> bool {
    let mut s = data;
    while !s.is_empty() && matches!(s[0], b' ' | b'\t' | b'\r' | b'\n') { s = &s[1..]; }
    while !s.is_empty() && matches!(s[s.len() - 1], b' ' | b'\t' | b'\r' | b'\n') { s = &s[..s.len() - 1]; }
    if s.len() < 2 { return false; }
    let open = s[0];
    let close = s[s.len() - 1];
    if !((open == b'{' && close == b'}') || (open == b'[' && close == b']')) {
        return false;
    }
    let mut depth = 0i32;
    let mut in_str = false;
    let mut esc = false;
    for &b in s {
        if in_str {
            if esc { esc = false; }
            else if b == b'\\' { esc = true; }
            else if b == b'"' { in_str = false; }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                depth -= 1;
                if depth < 0 { return false; }
            }
            _ => {}
        }
    }
    !in_str && depth == 0
}

static mut IN_BUF: [u8; 4096] = [0; 4096];
static mut OUT_BUF: [u8; 4104] = [0; 4104];
static mut NAV_STATE: u32 = NAV_IDLE;
static mut NAV_ID: u32 = 0;

#[unsafe(no_mangle)] pub extern "C" fn wv2_version() -> u32 { WEBVIEW2_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn wv2_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn wv2_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }

#[unsafe(no_mangle)]
pub extern "C" fn wv2_encode_ipc_frame(len: u32) -> u32 {
    let n = (len as usize).min(4096);
    unsafe { encode_ipc_frame(&(&*core::ptr::addr_of!(IN_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wv2_validate_ipc_frame(len: u32) -> i32 {
    let n = (len as usize).min(4096);
    unsafe { validate_ipc_frame(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn wv2_is_valid_json_envelope(len: u32) -> u32 {
    let n = (len as usize).min(4096);
    unsafe { if is_valid_json_envelope(&(&*core::ptr::addr_of!(IN_BUF))[..n]) { 1 } else { 0 } }
}

#[unsafe(no_mangle)] pub extern "C" fn wv2_nav_reset() { unsafe { NAV_STATE = NAV_IDLE; NAV_ID = 0; } }
#[unsafe(no_mangle)] pub extern "C" fn wv2_nav_begin() -> u32 { unsafe { NAV_ID += 1; NAV_STATE = NAV_STARTING; NAV_ID } }
#[unsafe(no_mangle)] pub extern "C" fn wv2_nav_set_state(st: u32) { unsafe { NAV_STATE = st.min(NAV_FAILED); } }
#[unsafe(no_mangle)] pub extern "C" fn wv2_nav_state() -> u32 { unsafe { NAV_STATE } }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipc_and_json() {
        let mut out = [0u8; 64];
        let msg = br#"{"type":"ping","id":1}"#;
        let n = encode_ipc_frame(msg, &mut out);
        assert_eq!(n, 4 + msg.len());
        assert_eq!(validate_ipc_frame(&out[..n]), msg.len() as i32);
        assert!(is_valid_json_envelope(msg));
        assert!(!is_valid_json_envelope(br#"{"unclosed":1"#));
    }
}
