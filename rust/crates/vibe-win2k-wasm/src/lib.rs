//! Standalone zero-import WASM crate bundling Windows 2000 (NT 5.0 build 2195) cores
//! grounded in `/home/dev/src/win2k/`:
//! - `kernel`: NT 5.0.2195 version, Object Manager directory (`obdir.c`, 37 buckets), Named Pipe, EventLog header
//! - `input`: `win32k` cursor + `mouclass`/HID absolute & relative pointer with duplicate-cursor suppression
//! - `chrome`: classic Windows 2000 3D-bevel horizontal gradient caption renderer & `WM_NCHITTEST` hit-tester
//! - `admin`: `mmc`, `eventvwr`, `regedt32`, `taskmgr`, and `winmsd` helpers

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod admin;
pub mod chrome;
pub mod input;
pub mod kernel;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN2K_WASM_VERSION: u32 = 1;
const IN_CAP: usize = 8192;
const OUT_CAP: usize = 8192;
const FB_CAP: usize = 262_144; // 1024x64 RGBA chrome strip

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut FB_BUF: [u8; FB_CAP] = [0; FB_CAP];

static mut OB_DIR: kernel::ObDirectory = kernel::ObDirectory::new();
static mut PIPES: kernel::PipeTable = kernel::PipeTable::new();
static mut POINTER: input::PointerState = input::PointerState::new();
static mut TASKMGR: admin::TaskmgrPerf = admin::TaskmgrPerf::new();

#[unsafe(no_mangle)]
pub extern "C" fn win2k_wasm_version() -> u32 {
    WIN2K_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_fb_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(FB_BUF).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_nt_major() -> u32 {
    kernel::NT_MAJOR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_nt_minor() -> u32 {
    kernel::NT_MINOR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_nt_build() -> u32 {
    kernel::NT_BUILD_NUMBER
}

// --- Object Manager ---

#[unsafe(no_mangle)]
pub extern "C" fn win2k_ob_hash_name(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    kernel::ob_hash_name(data)
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_ob_clear() {
    unsafe { (*core::ptr::addr_of_mut!(OB_DIR)).clear() };
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_ob_insert(len: u32, obj_type: u32, handle: u32) -> i32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    unsafe { (*core::ptr::addr_of_mut!(OB_DIR)).insert(data, obj_type as u8, handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_ob_lookup(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    unsafe { (*core::ptr::addr_of!(OB_DIR)).lookup(data) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_ob_remove(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    if unsafe { (*core::ptr::addr_of_mut!(OB_DIR)).remove(data) } {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_ob_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(OB_DIR)).count() as u32 }
}

// --- Named Pipes ---

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pipe_reset() {
    unsafe { (*core::ptr::addr_of_mut!(PIPES)).reset() };
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pipe_create(pipe_type: u32) -> i32 {
    unsafe { (*core::ptr::addr_of_mut!(PIPES)).create(pipe_type) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pipe_close(handle: i32) -> i32 {
    unsafe { (*core::ptr::addr_of_mut!(PIPES)).close(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pipe_available(handle: i32) -> i32 {
    unsafe { (*core::ptr::addr_of!(PIPES)).available(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pipe_write(handle: i32, len: u32) -> i32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    unsafe { (*core::ptr::addr_of_mut!(PIPES)).write(handle, data) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pipe_read(handle: i32, max_len: u32) -> i32 {
    let n = (max_len as usize).min(OUT_CAP);
    let out = unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUT_BUF).cast::<u8>(), n) };
    unsafe { (*core::ptr::addr_of_mut!(PIPES)).read(handle, out) }
}

// --- EventLog ---

#[unsafe(no_mangle)]
pub extern "C" fn win2k_elf_validate_header(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    if kernel::elf_validate_header(data) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_eventvwr_parse_record(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    let mut fields = [0u32; 5];
    if !admin::eventvwr_parse_record(data, &mut fields) {
        return 0;
    }
    let out = unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUT_BUF).cast::<u8>(), 20) };
    for (i, v) in fields.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
    }
    1
}

// --- win32k / mouclass / HID pointer ---

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_reset(screen_w: i32, screen_h: i32) {
    unsafe { (*core::ptr::addr_of_mut!(POINTER)).reset(screen_w, screen_h) };
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_report(mode: u32, dx: i32, dy: i32, buttons: u32, wheel: i32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(POINTER)).process_report(mode, dx, dy, buttons, wheel) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_set_suppressed(suppressed: u32) {
    unsafe { (*core::ptr::addr_of_mut!(POINTER)).host_suppressed = suppressed != 0 };
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_set_guest_visible(visible: u32) {
    unsafe { (*core::ptr::addr_of_mut!(POINTER)).guest_visible = visible != 0 };
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_should_draw_guest() -> u32 {
    if unsafe { (*core::ptr::addr_of!(POINTER)).should_draw_guest_cursor() } {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_check_dblclick(timestamp_ms: u32) -> u32 {
    if unsafe { (*core::ptr::addr_of_mut!(POINTER)).check_double_click(timestamp_ms) } {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_pointer_clip_rect(hot_x: i32, hot_y: i32) -> u32 {
    let mut rect = [0i32; 4];
    let ok = unsafe { (*core::ptr::addr_of!(POINTER)).clip_cursor_rect(hot_x, hot_y, &mut rect) };
    let out = unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUT_BUF).cast::<u8>(), 16) };
    for (i, v) in rect.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
    }
    if ok { 1 } else { 0 }
}

// --- Classic Windows 2000 3D-bevel gradient chrome & hit-test ---

#[unsafe(no_mangle)]
pub extern "C" fn win2k_nc_hittest(px: i32, py: i32, win_w: i32, win_h: i32, resizable: u32) -> i32 {
    chrome::nc_hittest(px, py, win_w, win_h, resizable != 0)
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_render_caption_chrome(win_w: i32, win_h: i32, active: u32) -> u32 {
    let fb = unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(FB_BUF).cast::<u8>(), FB_CAP) };
    chrome::render_caption_chrome(fb, win_w, win_h, active != 0) as u32
}

// --- Admin helpers (mmc, regedt32, taskmgr, winmsd) ---

#[unsafe(no_mangle)]
pub extern "C" fn win2k_mmc_resolve_snapin(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    admin::mmc_resolve_snapin(data)
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_regedt32_classify_root(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    let data = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF).cast::<u8>(), n) };
    admin::regedt32_classify_root(data)
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_taskmgr_reset() {
    unsafe { (*core::ptr::addr_of_mut!(TASKMGR)).reset() };
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_taskmgr_sample_cpu(idle: u64, kernel: u64, user: u64) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(TASKMGR)).sample_cpu(idle, kernel, user) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_taskmgr_copy_history() -> u32 {
    let out = unsafe {
        core::slice::from_raw_parts_mut(
            core::ptr::addr_of_mut!(OUT_BUF).cast::<u8>(),
            admin::TASKMGR_HISTORY_LEN,
        )
    };
    unsafe { (*core::ptr::addr_of!(TASKMGR)).copy_history(out) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win2k_winmsd_format_summary(mem_mb: u32, cpu_count: u32) -> u32 {
    let out = unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUT_BUF).cast::<u8>(), OUT_CAP) };
    admin::winmsd_format_summary(mem_mb, cpu_count, out) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ob_hash_and_directory_case_insensitive() {
        let h1 = kernel::ob_hash_name(b"BaseNamedObjects");
        let h2 = kernel::ob_hash_name(b"basenamedobjects");
        assert_eq!(h1, h2);
        assert!(h1 < kernel::OB_NUMBER_HASH_BUCKETS as u32);

        let mut dir = kernel::ObDirectory::new();
        assert!(dir.insert(b"\\Device\\Null", 1, 0x101) >= 0);
        assert_eq!(dir.lookup(b"\\device\\null"), 0x101);
        assert_eq!(dir.count(), 1);
        assert!(dir.remove(b"\\DEVICE\\NULL"));
        assert_eq!(dir.lookup(b"\\Device\\Null"), 0);
        assert_eq!(dir.count(), 0);
    }

    #[test]
    fn named_pipe_byte_and_message_modes() {
        let mut table = kernel::PipeTable::new();
        let h_byte = table.create(kernel::PIPE_TYPE_BYTE);
        assert!(h_byte > 0);
        assert_eq!(table.write(h_byte, b"win2k"), 5);
        assert_eq!(table.available(h_byte), 5);
        let mut buf = [0u8; 16];
        assert_eq!(table.read(h_byte, &mut buf), 5);
        assert_eq!(&buf[..5], b"win2k");

        let h_msg = table.create(kernel::PIPE_TYPE_MESSAGE);
        assert!(h_msg > 0);
        assert_eq!(table.write(h_msg, b"RPC"), 3);
        let n = table.read(h_msg, &mut buf);
        assert_eq!(n, 3);
        assert_eq!(&buf[..3], b"RPC");
        assert_eq!(table.read(h_msg, &mut buf), kernel::STATUS_PIPE_EMPTY);
    }

    #[test]
    fn pointer_absolute_relative_and_suppression() {
        let mut p = input::PointerState::new();
        p.reset(800, 600);
        let packed = p.process_report(input::MOUSE_MOVE_ABSOLUTE, 65535, 32768, input::BTN_LEFT, 120);
        assert_eq!((packed >> 16) as i32, 799);
        assert!(((packed & 0xffff) as i32 - 299).abs() <= 1);
        assert_eq!(p.buttons, input::BTN_LEFT);
        assert_eq!(p.wheel_accum, 120);

        assert!(p.should_draw_guest_cursor());
        p.host_suppressed = true;
        assert!(!p.should_draw_guest_cursor());
        let mut rect = [0i32; 4];
        assert!(!p.clip_cursor_rect(0, 0, &mut rect));
        p.host_suppressed = false;
        assert!(p.clip_cursor_rect(0, 0, &mut rect));
        assert_eq!(rect[0], 799);
    }

    #[test]
    fn chrome_gradient_and_hittest() {
        assert_eq!(chrome::nc_hittest(0, 0, 320, 40, true), chrome::HTTOPLEFT);
        assert_eq!(chrome::nc_hittest(319, 0, 320, 40, true), chrome::HTTOPRIGHT);
        assert_eq!(chrome::nc_hittest(100, 10, 320, 40, true), chrome::HTCAPTION);
        assert_eq!(chrome::nc_hittest(306, 10, 320, 40, true), chrome::HTCLOSE);
        assert_eq!(chrome::nc_hittest(288, 10, 320, 40, true), chrome::HTMAXBUTTON);
        assert_eq!(chrome::nc_hittest(272, 10, 320, 40, true), chrome::HTMINBUTTON);
        assert_eq!(chrome::nc_hittest(10, 10, 320, 40, true), chrome::HTSYSMENU);
        assert_eq!(chrome::nc_hittest(100, 30, 320, 40, true), chrome::HTCLIENT);

        let mut fb = vec![0u8; 320 * 32 * 4];
        let written = chrome::render_caption_chrome(&mut fb, 320, 32, true);
        assert_eq!(written, 320 * 32 * 4);
        // Active caption left pixel (x=4, y=4) should be #0A246A
        let off = (4 * 320 + 4) * 4;
        assert_eq!(&fb[off..off + 4], &chrome::COLOR_ACTIVECAPTION);
    }

    #[test]
    fn admin_helpers() {
        assert_eq!(admin::mmc_resolve_snapin(b"eventvwr.msc"), admin::MMC_SNAPIN_EVENTVWR);
        assert_eq!(admin::mmc_resolve_snapin(b"SERVICES.MSC"), admin::MMC_SNAPIN_SERVICES);
        assert_eq!(admin::regedt32_classify_root(b"HKLM\\SOFTWARE"), admin::HKEY_LOCAL_MACHINE);
        assert_eq!(admin::regedt32_classify_root(b"HKEY_CURRENT_USER\\Control Panel"), admin::HKEY_CURRENT_USER);

        let mut perf = admin::TaskmgrPerf::new();
        assert_eq!(perf.sample_cpu(100, 100, 0), 0);
        assert_eq!(perf.sample_cpu(150, 150, 50), 50);

        let mut summary = [0u8; 64];
        let n = admin::winmsd_format_summary(256, 2, &mut summary);
        assert_eq!(&summary[..n], b"Windows 2000 NT 5.0.2195 CPUs=2 RAM=256MB");

        let mut rec = [0u8; 56];
        rec[0..4].copy_from_slice(&56u32.to_le_bytes());
        rec[4..8].copy_from_slice(&kernel::ELF_RECORD_SIGNATURE.to_le_bytes());
        rec[8..12].copy_from_slice(&42u32.to_le_bytes());
        rec[20..24].copy_from_slice(&1000u32.to_le_bytes());
        rec[24..26].copy_from_slice(&admin::EVENTLOG_WARNING_TYPE.to_le_bytes());
        let mut parsed = [0u32; 5];
        assert!(admin::eventvwr_parse_record(&rec, &mut parsed));
        assert_eq!(parsed[1], 42);
        assert_eq!(parsed[3], 1000);
        assert_eq!(parsed[4], admin::EVENTLOG_WARNING_TYPE as u32);
    }
}
