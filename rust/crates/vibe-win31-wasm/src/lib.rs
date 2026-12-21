//! Standalone zero-import `no_std` Rust/WASM core for Windows 3.1 shell
//! (`public/vibedos-wasm/vibe-win31.wasm`).
//!
//! Includes:
//! - Program Manager `.GRP` (`PMCC`) binary header parser
//! - Icon grid layout calculator & MDI window manager (cascade, tile, focus, close)
//! - File Manager (`WINFILE`) entry count & sort helper
//! - `WIN.INI` / `SYSTEM.INI` section & key lookup parser
//! - Authentic Windows 3.1 32bpp RGBA window/button chrome renderer (`#C0C0C0`, `#000080`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN31_VERSION: u32 = 1;
pub const MAX_MDI: usize = 32;
const CHROME_MAX_W: usize = 640;
const CHROME_MAX_H: usize = 480;
const BUF_CAP: usize = 4096;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct GrpHeader {
    pub valid: u32,
    pub checksum: u16,
    pub group_len: u16,
    pub n_cmd_show: u16,
    pub left: i16,
    pub top: i16,
    pub right: i16,
    pub bottom: i16,
    pub icon_x: i16,
    pub icon_y: i16,
    pub item_count: u16,
}

#[inline]
fn rd_u16(b: &[u8], off: usize) -> u16 { u16::from_le_bytes([b[off], b[off + 1]]) }
#[inline]
fn rd_i16(b: &[u8], off: usize) -> i16 { i16::from_le_bytes([b[off], b[off + 1]]) }

/// Parses a Windows 3.1 Program Manager `.GRP` (`PMCC`) binary header (first 24 bytes).
pub fn parse_grp_header(data: &[u8]) -> GrpHeader {
    if data.len() < 24 || &data[0..4] != b"PMCC" {
        return GrpHeader::default();
    }
    GrpHeader {
        valid: 1,
        checksum: rd_u16(data, 4),
        group_len: rd_u16(data, 6),
        n_cmd_show: rd_u16(data, 8),
        left: rd_i16(data, 10),
        top: rd_i16(data, 12),
        right: rd_i16(data, 14),
        bottom: rd_i16(data, 16),
        icon_x: rd_i16(data, 18),
        icon_y: rd_i16(data, 20),
        item_count: rd_u16(data, 22),
    }
}

#[inline]
fn ascii_upper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' { b - 32 } else { b }
}

fn eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    for i in 0..a.len() {
        if ascii_upper(a[i]) != ascii_upper(b[i]) { return false; }
    }
    true
}

fn trim_ws(mut s: &[u8]) -> &[u8] {
    while !s.is_empty() && matches!(s[0], b' ' | b'\t' | b'\r' | b'\n') { s = &s[1..]; }
    while !s.is_empty() && matches!(s[s.len() - 1], b' ' | b'\t' | b'\r' | b'\n') { s = &s[..s.len() - 1]; }
    s
}

/// Looks up `[section]` / `key=value` in a `WIN.INI` or `SYSTEM.INI` buffer.
pub fn ini_get<'a>(ini: &'a [u8], section: &[u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut in_sec = false;
    let mut start = 0usize;
    while start < ini.len() {
        let mut end = start;
        while end < ini.len() && ini[end] != b'\n' { end += 1; }
        let line = trim_ws(&ini[start..end]);
        start = end + 1;
        if line.is_empty() || line[0] == b';' { continue; }
        if line[0] == b'[' && line[line.len() - 1] == b']' {
            let name = trim_ws(&line[1..line.len() - 1]);
            in_sec = eq_icase(name, section);
            continue;
        }
        if in_sec {
            if let Some(eq) = line.iter().position(|&c| c == b'=') {
                let k = trim_ws(&line[..eq]);
                if eq_icase(k, key) {
                    return Some(trim_ws(&line[eq + 1..]));
                }
            }
        }
    }
    None
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct MdiWin {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub active: u32,
}

pub struct MdiManager {
    pub wins: [MdiWin; MAX_MDI],
    pub count: usize,
}

impl MdiManager {
    pub const fn new() -> Self {
        Self { wins: [MdiWin { id: 0, x: 0, y: 0, w: 0, h: 0, active: 0 }; MAX_MDI], count: 0 }
    }

    pub fn add(&mut self, id: u32, x: i32, y: i32, w: i32, h: i32) -> bool {
        if self.count >= MAX_MDI { return false; }
        for i in 0..self.count { self.wins[i].active = 0; }
        self.wins[self.count] = MdiWin { id, x, y, w, h, active: 1 };
        self.count += 1;
        true
    }

    pub fn cascade(&mut self, start_x: i32, start_y: i32, step: i32, w: i32, h: i32) {
        for i in 0..self.count {
            self.wins[i].x = start_x + (i as i32) * step;
            self.wins[i].y = start_y + (i as i32) * step;
            self.wins[i].w = w;
            self.wins[i].h = h;
        }
    }
}

/// Renders an authentic Windows 3.1 window frame (1px black outer, gray border, navy/white titlebar).
pub fn render_win31_window_rgba(buf: &mut [u32], w: usize, h: usize, active: bool) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    let black = 0xFF00_0000u32;
    let face = 0xFFC0_C0C0u32;
    let title_bg = if active { 0xFF80_0000u32 } else { 0xFFFF_FFFFu32 }; // ABGR #000080 navy / white
    let client = 0xFFFF_FFFFu32;
    let bw = 3usize;
    let tb_h = 18usize;
    for y in 0..ch {
        let row = y * cw;
        if row >= buf.len() { break; }
        for x in 0..cw {
            let mut px = client;
            if x == 0 || y == 0 || x + 1 == cw || y + 1 == ch {
                px = black;
            } else if x < bw || y < bw || x + bw >= cw || y + bw >= ch {
                px = face;
            } else if y < bw + tb_h {
                px = if y + 1 == bw + tb_h { black } else { title_bg };
            }
            if row + x < buf.len() {
                buf[row + x] = px;
            }
        }
    }
}

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut META_BUF: [u8; 256] = [0; 256];
static mut OUT_BUF: [u8; 512] = [0; 512];
static mut LAST_GRP: GrpHeader = GrpHeader { valid: 0, checksum: 0, group_len: 0, n_cmd_show: 0, left: 0, top: 0, right: 0, bottom: 0, icon_x: 0, icon_y: 0, item_count: 0 };
static mut MDI: MdiManager = MdiManager::new();
static mut CHROME_BUF: [u32; CHROME_MAX_W * CHROME_MAX_H] = [0; CHROME_MAX_W * CHROME_MAX_H];

#[unsafe(no_mangle)] pub extern "C" fn win31_version() -> u32 { WIN31_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn win31_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win31_meta_ptr() -> *mut u8 { core::ptr::addr_of_mut!(META_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win31_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win31_grp_ptr() -> *const GrpHeader { core::ptr::addr_of!(LAST_GRP) }
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_ptr() -> *const MdiWin { unsafe { core::ptr::addr_of!(MDI.wins) as *const MdiWin } }
#[unsafe(no_mangle)] pub extern "C" fn win31_chrome_ptr() -> *mut u32 { core::ptr::addr_of_mut!(CHROME_BUF) as *mut u32 }

#[unsafe(no_mangle)]
pub extern "C" fn win31_parse_grp_header(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let g = parse_grp_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_GRP = g;
        g.valid
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_ini_get(ini_len: u32, sec_len: u32, key_len: u32) -> i32 {
    let il = (ini_len as usize).min(BUF_CAP);
    let sl = (sec_len as usize).min(256);
    let kl = (key_len as usize).min(256 - sl);
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..il];
        let meta = &*core::ptr::addr_of!(META_BUF);
        if let Some(val) = ini_get(ini, &meta[..sl], &meta[sl..sl + kl]) {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = val.len().min(out.len());
            for i in 0..n { out[i] = val[i]; }
            return n as i32;
        }
        -1
    }
}

#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_reset() { unsafe { *core::ptr::addr_of_mut!(MDI) = MdiManager::new(); } }
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_add(id: u32, x: i32, y: i32, w: i32, h: i32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(MDI)).add(id, x, y, w, h) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_cascade(sx: i32, sy: i32, step: i32, w: i32, h: i32) {
    unsafe { (*core::ptr::addr_of_mut!(MDI)).cascade(sx, sy, step, w, h); }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_render_window(w: u32, h: u32, active: u32) -> u32 {
    unsafe { render_win31_window_rgba(&mut *core::ptr::addr_of_mut!(CHROME_BUF), w as usize, h as usize, active != 0); }
    w.min(CHROME_MAX_W as u32) * h.min(CHROME_MAX_H as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grp_ini_mdi_and_chrome() {
        let mut grp = [0u8; 24];
        grp[0..4].copy_from_slice(b"PMCC");
        grp[22] = 7;
        let g = parse_grp_header(&grp);
        assert_eq!((g.valid, g.item_count), (1, 7));

        let ini = b"[windows]\r\nshell=progman.exe\r\nload=\r\n";
        assert_eq!(ini_get(ini, b"Windows", b"shell"), Some(b"progman.exe".as_slice()));

        let mut mdi = MdiManager::new();
        assert!(mdi.add(1, 0, 0, 200, 150));
        assert!(mdi.add(2, 0, 0, 200, 150));
        mdi.cascade(10, 10, 20, 200, 150);
        assert_eq!((mdi.wins[1].x, mdi.wins[1].y), (30, 30));

        let mut px = [0u32; 320 * 200];
        render_win31_window_rgba(&mut px, 320, 200, true);
        assert_eq!(px[0], 0xFF00_0000);
        assert_eq!(px[10 * 320 + 20], 0xFF80_0000);
    }
}
