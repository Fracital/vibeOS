//! Freestanding Rust port of Windows XP DirectX Diagnostic Tool (`dxdiag.exe`)
//! (`WINDOWS/system32/dxdiag.exe`, 1,298,432 bytes, PE32 i386,
//! SHA-256 `0d51244f0f1eb38ece91083ccf350c825ba831f7e2c60199fc796858b7848015`).
//!
//! Recovered from `dxdiag.exe` `.text` (`0x1001ae4..0x1001bb4`):
//! - Hardware acceleration state flags: `DDraw`, `D3D`, `AGP` enable bits + Sound accel level `0..=3`
//! - DirectX version formatter (`4.09.0000.0904` -> `"DirectX 9.0c (4.09.0000.0904)"`)
//! - Sound acceleration level labeler (`No`, `Basic`, `Standard`, `Full`)
//! - `DxDiag.txt` key-value report line formatter
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const DXDIAG_VERSION: u32 = 1;

pub const ACCEL_DDRAW: u32 = 1 << 0;
pub const ACCEL_D3D: u32 = 1 << 1;
pub const ACCEL_AGP: u32 = 1 << 2;

pub struct DxDiagState {
    pub hw_flags: u32,
    pub sound_accel: u32, // 0=No, 1=Basic, 2=Standard, 3=Full
}

impl DxDiagState {
    pub const fn new() -> Self {
        Self {
            hw_flags: ACCEL_DDRAW | ACCEL_D3D | ACCEL_AGP,
            sound_accel: 3,
        }
    }
}

pub fn sound_accel_label(level: u32) -> &'static [u8] {
    match level {
        0 => b"No acceleration",
        1 => b"Basic acceleration",
        2 => b"Standard acceleration",
        _ => b"Full acceleration",
    }
}

/// Maps Windows DirectX version `(major, minor, build)` to friendly XP marketing string.
pub fn format_dx_version(major: u32, minor: u32, build: u32, out: &mut [u8]) -> usize {
    let label: &[u8] = if major == 4 && minor == 9 {
        if build >= 904 { b"DirectX 9.0c" }
        else if build >= 902 { b"DirectX 9.0b" }
        else { b"DirectX 9.0" }
    } else if major == 4 && minor == 8 {
        if build >= 810 { b"DirectX 8.1" } else { b"DirectX 8.0" }
    } else if major == 4 && minor == 7 {
        b"DirectX 7.0"
    } else if major == 4 && minor == 6 {
        b"DirectX 6.0"
    } else {
        b"DirectX"
    };
    let mut pos = 0usize;
    let push_bytes = |out: &mut [u8], pos: &mut usize, s: &[u8]| {
        for &b in s {
            if *pos < out.len() { out[*pos] = b; *pos += 1; }
        }
    };
    let push_padded = |out: &mut [u8], pos: &mut usize, mut v: u32, width: usize| {
        let mut tmp = [b'0'; 10];
        let mut n = 0usize;
        if v == 0 { n = 1; } else {
            while v > 0 && n < 10 { tmp[n] = b'0' + (v % 10) as u8; v /= 10; n += 1; }
        }
        if n < width {
            for _ in 0..(width - n) {
                if *pos < out.len() { out[*pos] = b'0'; *pos += 1; }
            }
        }
        for i in (0..n).rev() {
            if *pos < out.len() { out[*pos] = tmp[i]; *pos += 1; }
        }
    };
    push_bytes(out, &mut pos, label);
    push_bytes(out, &mut pos, b" (");
    push_padded(out, &mut pos, major, 1);
    push_bytes(out, &mut pos, b".");
    push_padded(out, &mut pos, minor, 2);
    push_bytes(out, &mut pos, b".0000.");
    push_padded(out, &mut pos, build, 4);
    push_bytes(out, &mut pos, b")");
    pos
}

/// Formats a `DxDiag.txt` indented key-value line: `"      <key>: <val>\r\n"`.
pub fn format_kv_line(key: &[u8], val: &[u8], out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    for _ in 0..6 { if pos < out.len() { out[pos] = b' '; pos += 1; } }
    for &b in key { if pos < out.len() { out[pos] = b; pos += 1; } }
    for &b in b": " { if pos < out.len() { out[pos] = b; pos += 1; } }
    for &b in val { if pos < out.len() { out[pos] = b; pos += 1; } }
    for &b in b"\r\n" { if pos < out.len() { out[pos] = b; pos += 1; } }
    pos
}

static mut STATE: DxDiagState = DxDiagState::new();
static mut IN_BUF: [u8; 256] = [0; 256];
static mut OUT_BUF: [u8; 512] = [0; 512];

#[unsafe(no_mangle)] pub extern "C" fn dxdiag_version() -> u32 { DXDIAG_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_get_hw_flags() -> u32 { unsafe { (*core::ptr::addr_of!(STATE)).hw_flags } }
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_set_hw_flag(flag: u32, enabled: u32) {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        if enabled != 0 { s.hw_flags |= flag; } else { s.hw_flags &= !flag; }
    }
}
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_set_sound_accel(level: u32) {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).sound_accel = level.min(3); }
}
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_get_sound_accel() -> u32 {
    unsafe { (*core::ptr::addr_of!(STATE)).sound_accel }
}
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_sound_accel_label(level: u32) -> u32 {
    let l = sound_accel_label(level);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = l.len().min(out.len());
        for i in 0..n { out[i] = l[i]; }
        n as u32
    }
}
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_format_dx_version(major: u32, minor: u32, build: u32) -> u32 {
    unsafe { format_dx_version(major, minor, build, &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32 }
}
#[unsafe(no_mangle)] pub extern "C" fn dxdiag_format_kv_line(key_len: u32, val_len: u32) -> u32 {
    let kl = (key_len as usize).min(256);
    let vl = (val_len as usize).min(256 - kl);
    unsafe {
        let buf = &*core::ptr::addr_of!(IN_BUF);
        format_kv_line(&buf[..kl], &buf[kl..kl + vl], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dx_version_and_report_line() {
        let mut out = [0u8; 128];
        let n = format_dx_version(4, 9, 904, &mut out);
        assert_eq!(&out[..n], b"DirectX 9.0c (4.09.0000.0904)");
        let n2 = format_kv_line(b"DirectX Version", b"DirectX 9.0c", &mut out);
        assert_eq!(&out[..n2], b"      DirectX Version: DirectX 9.0c\r\n");
        assert_eq!(sound_accel_label(1), b"Basic acceleration");
    }
}
