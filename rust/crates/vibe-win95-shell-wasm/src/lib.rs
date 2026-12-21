//! Standalone zero-import `no_std` Rust/WASM core for Windows 95/98 shell
//! (`public/vibedos-wasm/vibe-win95-shell.wasm`).
//!
//! Includes:
//! - ShellLink (`.LNK`) 76-byte binary header parser (`0x0000004C` magic + CLSID verification)
//! - Start Menu & Taskbar state machine (toggle menu, add/remove/activate task buttons)
//! - Classic Windows 95 3D bevel 32bpp RGBA renderer (outer/inner highlights & shadows)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN95_SHELL_VERSION: u32 = 1;
pub const LNK_HEADER_SIZE: usize = 76;
pub const LNK_CLSID: [u8; 16] = [
    0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
];
pub const MAX_TASKS: usize = 32;
const CHROME_MAX_W: usize = 640;
const CHROME_MAX_H: usize = 480;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct LnkHeader {
    pub valid: u32,
    pub link_flags: u32,
    pub file_attrs: u32,
    pub file_size: u32,
    pub icon_index: i32,
    pub show_cmd: u32,
    pub hot_key: u16,
}

#[inline]
fn rd_u16(b: &[u8], off: usize) -> u16 { u16::from_le_bytes([b[off], b[off + 1]]) }
#[inline]
fn rd_u32(b: &[u8], off: usize) -> u32 { u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]) }
#[inline]
fn rd_i32(b: &[u8], off: usize) -> i32 { i32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]) }

pub fn parse_lnk_header(data: &[u8]) -> LnkHeader {
    if data.len() < LNK_HEADER_SIZE { return LnkHeader::default(); }
    if rd_u32(data, 0) != LNK_HEADER_SIZE as u32 { return LnkHeader::default(); }
    if data[4..20] != LNK_CLSID { return LnkHeader::default(); }
    LnkHeader {
        valid: 1,
        link_flags: rd_u32(data, 20),
        file_attrs: rd_u32(data, 24),
        file_size: rd_u32(data, 52),
        icon_index: rd_i32(data, 56),
        show_cmd: rd_u32(data, 60),
        hot_key: rd_u16(data, 64),
    }
}

pub struct TaskbarState {
    pub start_open: bool,
    pub task_ids: [u32; MAX_TASKS],
    pub task_count: usize,
    pub active_id: u32,
}

impl TaskbarState {
    pub const fn new() -> Self {
        Self { start_open: false, task_ids: [0; MAX_TASKS], task_count: 0, active_id: 0 }
    }

    pub fn add_task(&mut self, id: u32) -> bool {
        if self.task_count >= MAX_TASKS { return false; }
        self.task_ids[self.task_count] = id;
        self.task_count += 1;
        self.active_id = id;
        true
    }

    pub fn remove_task(&mut self, id: u32) -> bool {
        if let Some(pos) = (0..self.task_count).find(|&i| self.task_ids[i] == id) {
            for i in (pos + 1)..self.task_count { self.task_ids[i - 1] = self.task_ids[i]; }
            self.task_count -= 1;
            if self.active_id == id {
                self.active_id = if self.task_count > 0 { self.task_ids[self.task_count - 1] } else { 0 };
            }
            return true;
        }
        false
    }
}

/// Renders a classic Windows 95 3D raised or sunken beveled button rectangle (ABGR/RGBA).
pub fn render_bevel_rect_rgba(buf: &mut [u32], w: usize, h: usize, sunken: bool) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    let face = 0xFFC0_C0C0u32;
    let hi_outer = if sunken { 0xFF80_8080u32 } else { 0xFFFF_FFFFu32 };
    let hi_inner = if sunken { 0xFF00_0000u32 } else { 0xFFDF_DFDFu32 };
    let lo_outer = if sunken { 0xFFFF_FFFFu32 } else { 0xFF00_0000u32 };
    let lo_inner = if sunken { 0xFFDF_DFDFu32 } else { 0xFF80_8080u32 };

    for y in 0..ch {
        let row = y * cw;
        if row >= buf.len() { break; }
        for x in 0..cw {
            let mut px = face;
            if y == 0 || x == 0 { px = hi_outer; }
            else if y + 1 == ch || x + 1 == cw { px = lo_outer; }
            else if y == 1 || x == 1 { px = hi_inner; }
            else if y + 2 == ch || x + 2 == cw { px = lo_inner; }
            if row + x < buf.len() { buf[row + x] = px; }
        }
    }
}

static mut IN_BUF: [u8; 256] = [0; 256];
static mut LAST_LNK: LnkHeader = LnkHeader { valid: 0, link_flags: 0, file_attrs: 0, file_size: 0, icon_index: 0, show_cmd: 0, hot_key: 0 };
static mut TASKBAR: TaskbarState = TaskbarState::new();
static mut CHROME_BUF: [u32; CHROME_MAX_W * CHROME_MAX_H] = [0; CHROME_MAX_W * CHROME_MAX_H];

#[unsafe(no_mangle)] pub extern "C" fn win95_version() -> u32 { WIN95_SHELL_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn win95_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win95_lnk_ptr() -> *const LnkHeader { core::ptr::addr_of!(LAST_LNK) }
#[unsafe(no_mangle)] pub extern "C" fn win95_chrome_ptr() -> *mut u32 { core::ptr::addr_of_mut!(CHROME_BUF) as *mut u32 }

#[unsafe(no_mangle)]
pub extern "C" fn win95_parse_lnk_header(len: u32) -> u32 {
    let n = (len as usize).min(256);
    unsafe {
        let h = parse_lnk_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_LNK = h;
        h.valid
    }
}

#[unsafe(no_mangle)] pub extern "C" fn win95_taskbar_reset() { unsafe { *core::ptr::addr_of_mut!(TASKBAR) = TaskbarState::new(); } }
#[unsafe(no_mangle)] pub extern "C" fn win95_toggle_start_menu() -> u32 {
    unsafe {
        let t = &mut *core::ptr::addr_of_mut!(TASKBAR);
        t.start_open = !t.start_open;
        if t.start_open { 1 } else { 0 }
    }
}
#[unsafe(no_mangle)] pub extern "C" fn win95_task_add(id: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(TASKBAR)).add_task(id) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win95_task_remove(id: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(TASKBAR)).remove_task(id) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win95_task_active() -> u32 {
    unsafe { (*core::ptr::addr_of!(TASKBAR)).active_id }
}
#[unsafe(no_mangle)] pub extern "C" fn win95_task_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(TASKBAR)).task_count as u32 }
}
#[unsafe(no_mangle)] pub extern "C" fn win95_render_bevel_rect(w: u32, h: u32, sunken: u32) -> u32 {
    unsafe { render_bevel_rect_rgba(&mut *core::ptr::addr_of_mut!(CHROME_BUF), w as usize, h as usize, sunken != 0); }
    w.min(CHROME_MAX_W as u32) * h.min(CHROME_MAX_H as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lnk_taskbar_and_bevel() {
        let mut lnk = [0u8; 76];
        lnk[0] = 0x4C;
        lnk[4..20].copy_from_slice(&LNK_CLSID);
        lnk[20] = 0x03;
        lnk[60] = 1;
        let h = parse_lnk_header(&lnk);
        assert_eq!((h.valid, h.link_flags, h.show_cmd), (1, 3, 1));

        let mut tb = TaskbarState::new();
        assert!(tb.add_task(10));
        assert!(tb.add_task(20));
        assert_eq!(tb.active_id, 20);
        assert!(tb.remove_task(20));
        assert_eq!(tb.active_id, 10);

        let mut px = [0u32; 120 * 28];
        render_bevel_rect_rgba(&mut px, 120, 28, false);
        assert_eq!(px[0], 0xFFFF_FFFF);
        assert_eq!(px[27 * 120 + 119], 0xFF00_0000);
    }
}
