//! Standalone zero-import `no_std` Rust/WASM module for Windows CE
//! 3.0 / 4.20 / 5.00 / 6.00 / 7.00 / 8.00 (`public/vibedos-wasm/vibe-wince.wasm`).
//!
//! Covers:
//! - `nk`: Version profiles (32-slot CE 3..5 vs unified 32K CE 6..8),
//!   64K `KHNDL` handle table (`nk/inc/handle.h`), PSL callstack dispatch (`nk/inc/apicall.h`).
//! - `gwes`: Per-version 32bpp RGBA chrome renderer & hit-tester, 5-point touch calibration,
//!   16-point `GWETOUCHINPUT` tracker (`gwetouch.h`), HID mouse dispatch with
//!   duplicate-cursor suppression.
//! - `rom`: `ROM_SIGNATURE`/`ROMHDR`/`TOCentry` + Object Store `CEDB`/`EDB` header parser.
//! - `apps`: `explorer` taskbar/start state, `cmd` (`shell.h` `CMDS`), `calc`, `pword`, `iesample`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod apps;
pub mod gwes;
pub mod nk;
pub mod rom;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WINCE_WASM_ABI_VERSION: u32 = 1;

const IO_BUF_CAP: usize = 8192;
const FB_CAP: usize = gwes::CHROME_MAX_W * gwes::CHROME_MAX_H;

static mut IO_BUF: [u8; IO_BUF_CAP] = [0u8; IO_BUF_CAP];
static mut FB_BUF: [u32; FB_CAP] = [0u32; FB_CAP];
static mut PROFILE_OUT: nk::CeVersionProfile = nk::profile_for_version(nk::CE_VER_600);
static mut ROMHDR_OUT: rom::RomHdr = rom::RomHdr {
    valid: 0,
    dll_first: 0,
    dll_last: 0,
    phys_first: 0,
    phys_len: 0,
    num_mods: 0,
    ul_ram_start: 0,
    ul_ram_free: 0,
    ul_ram_end: 0,
    ul_copy_entries: 0,
    ul_copy_offset: 0,
    num_files: 0,
    ul_kernel_flags: 0,
    ul_fs_ram_percent: 0,
    ul_cpu_type: 0,
    us_misc_flags: 0,
};
static mut TOC_OUT: rom::TocEntry = rom::TocEntry {
    valid: 0,
    dw_file_attributes: 0,
    n_file_size: 0,
    lpsz_file_name_ptr: 0,
    ul_e32_offset: 0,
    ul_o32_offset: 0,
    ul_load_offset: 0,
};
static mut CEDB_OUT: rom::CedbHeader = rom::CedbHeader {
    valid: 0,
    is_edb: 0,
    version: 0,
    db_count: 0,
    total_records: 0,
    next_oid: 0,
};
static mut NK_STATE: nk::NkKernelState = nk::NkKernelState::new();
static mut GWES_STATE: gwes::GwesInputState = gwes::GwesInputState::new();
static mut EXPLORER_STATE: apps::ExplorerState = apps::ExplorerState::new();

#[unsafe(no_mangle)]
pub extern "C" fn wince_abi_version() -> u32 {
    WINCE_WASM_ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_io_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IO_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_io_cap() -> u32 {
    IO_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_fb_ptr() -> *mut u32 {
    core::ptr::addr_of_mut!(FB_BUF) as *mut u32
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_profile_ptr() -> *const nk::CeVersionProfile {
    core::ptr::addr_of!(PROFILE_OUT)
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_romhdr_ptr() -> *const rom::RomHdr {
    core::ptr::addr_of!(ROMHDR_OUT)
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_toc_ptr() -> *const rom::TocEntry {
    core::ptr::addr_of!(TOC_OUT)
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_cedb_ptr() -> *const rom::CedbHeader {
    core::ptr::addr_of!(CEDB_OUT)
}

// --- NK / PSL / Handle table exports ---

#[unsafe(no_mangle)]
pub extern "C" fn wince_load_profile(version_id: u32) -> u32 {
    if !nk::is_valid_version(version_id) {
        return 0;
    }
    unsafe {
        PROFILE_OUT = nk::profile_for_version(version_id);
    }
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_reset(version_id: u32) -> u32 {
    unsafe {
        if (*core::ptr::addr_of_mut!(NK_STATE)).reset(version_id) {
            PROFILE_OUT = nk::profile_for_version(version_id);
            1
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_alloc_slot() -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(NK_STATE)).alloc_process_slot() }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_free_slot(slot: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(NK_STATE)).free_process_slot(slot) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_proc_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(NK_STATE)).proc_count }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_alloc_handle(api_set: u32, obj_data: u32, access_mask: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(NK_STATE)).alloc_handle(api_set as u8, obj_data, access_mask) }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_lookup_handle(handle: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(NK_STATE)).lookup_handle_data(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_lookup_api_set(handle: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(NK_STATE)).lookup_handle_api_set(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_close_handle(handle: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(NK_STATE)).close_handle(handle) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_handle_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(NK_STATE)).handle_count() }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_psl_dispatch(api_set: u32, method: u32, argc: u32, flags: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(NK_STATE)).psl_dispatch(api_set, method, argc, flags) }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_nk_psl_calls() -> u32 {
    unsafe { (*core::ptr::addr_of!(NK_STATE)).psl_calls }
}

// --- GWES chrome / touch / mouse exports ---

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_set_host_cursor(active: u32) {
    unsafe {
        (*core::ptr::addr_of_mut!(GWES_STATE)).host_cursor_active = active != 0;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_should_draw_cursor() -> u32 {
    unsafe { (*core::ptr::addr_of!(GWES_STATE)).should_draw_software_cursor() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_set_touch_calib(
    a: i32,
    b: i32,
    c: i32,
    e: i32,
    f: i32,
    g: i32,
    d: i32,
) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(GWES_STATE)).calib.set_linear(a, b, c, e, f, g, d) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_dispatch_mouse(x: i32, y: i32, buttons: u32, max_w: i32, max_h: i32) {
    unsafe {
        (*core::ptr::addr_of_mut!(GWES_STATE)).dispatch_mouse(x, y, buttons, max_w, max_h);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_dispatch_touch(
    id: u32,
    raw_x: i32,
    raw_y: i32,
    flags: u32,
    down: u32,
    max_w: i32,
    max_h: i32,
) -> u32 {
    unsafe {
        let prof = nk::profile_for_version((*core::ptr::addr_of!(NK_STATE)).version_id);
        let (cx, cy) = (*core::ptr::addr_of_mut!(GWES_STATE)).dispatch_touch(
            id,
            raw_x,
            raw_y,
            flags,
            down != 0,
            max_w,
            max_h,
            prof.max_touch_contacts as usize,
        );
        (((cy as u32) & 0xFFFF) << 16) | ((cx as u32) & 0xFFFF)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_active_touch_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(GWES_STATE)).active_touch_count() }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_mouse_xy() -> u32 {
    unsafe {
        let s = &*core::ptr::addr_of!(GWES_STATE);
        (((s.mouse_y as u32) & 0xFFFF) << 16) | ((s.mouse_x as u32) & 0xFFFF)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_render_frame(
    version_id: u32,
    w: u32,
    h: u32,
    win_x: u32,
    win_y: u32,
    win_w: u32,
    win_h: u32,
) -> u32 {
    unsafe {
        let fb = &mut *core::ptr::addr_of_mut!(FB_BUF);
        let inp = &*core::ptr::addr_of!(GWES_STATE);
        gwes::render_ce_frame(
            fb,
            version_id,
            w as usize,
            h as usize,
            win_x as usize,
            win_y as usize,
            win_w as usize,
            win_h as usize,
            inp,
        ) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_gwes_hit_test(
    version_id: u32,
    w: u32,
    h: u32,
    win_x: u32,
    win_y: u32,
    win_w: u32,
    win_h: u32,
    px: u32,
    py: u32,
) -> u32 {
    gwes::hit_test_ce(version_id, w, h, win_x, win_y, win_w, win_h, px, py)
}

// --- ROM / XIP / CEDB exports ---

#[unsafe(no_mangle)]
pub extern "C" fn wince_parse_romhdr(len: u32) -> u32 {
    let n = (len as usize).min(IO_BUF_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IO_BUF))[..n];
        let hdr = rom::parse_romhdr(buf);
        ROMHDR_OUT = hdr;
        hdr.valid
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_parse_toc_entry(len: u32, offset: u32) -> u32 {
    let n = (len as usize).min(IO_BUF_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IO_BUF))[..n];
        let entry = rom::parse_toc_entry(buf, offset as usize);
        TOC_OUT = entry;
        entry.valid
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_parse_cedb_header(len: u32) -> u32 {
    let n = (len as usize).min(IO_BUF_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IO_BUF))[..n];
        let hdr = rom::parse_cedb_header(buf);
        CEDB_OUT = hdr;
        hdr.valid
    }
}

// --- Explorer / cmd / calc / pword / iesample exports ---

#[unsafe(no_mangle)]
pub extern "C" fn wince_explorer_reset() {
    unsafe {
        EXPLORER_STATE = apps::ExplorerState::new();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_explorer_toggle_start() -> u32 {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(EXPLORER_STATE);
        s.start_open = !s.start_open;
        s.start_open as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_explorer_add_task(id: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(EXPLORER_STATE)).add_task(id) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_explorer_remove_task(id: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(EXPLORER_STATE)).remove_task(id) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_explorer_task_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(EXPLORER_STATE)).task_count as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_cmd_lookup(len: u32) -> i32 {
    let n = (len as usize).min(IO_BUF_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IO_BUF))[..n];
        apps::cmd_lookup(buf)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_calc_eval(op: u32, lhs: f64, rhs: f64) -> f64 {
    apps::calc_eval(op, lhs, rhs)
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_pword_count(len: u32) -> u64 {
    let n = (len as usize).min(IO_BUF_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IO_BUF))[..n];
        apps::pword_count(buf)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_iesample_classify_url(len: u32) -> u32 {
    let n = (len as usize).min(IO_BUF_CAP);
    unsafe {
        let buf = &(&*core::ptr::addr_of!(IO_BUF))[..n];
        apps::iesample_classify_url(buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_VERSIONS: [u32; 6] = [
        nk::CE_VER_300,
        nk::CE_VER_420,
        nk::CE_VER_500,
        nk::CE_VER_600,
        nk::CE_VER_700,
        nk::CE_VER_800,
    ];

    #[test]
    fn all_six_ce_profiles_and_slot_limits() {
        for ver in ALL_VERSIONS {
            let p = nk::profile_for_version(ver);
            assert_eq!(p.version_id, ver);
            let mut st = nk::NkKernelState::new();
            assert!(st.reset(ver));
            if ver < nk::CE_VER_600 {
                assert_eq!(p.unified_kernel, 0);
                assert_eq!(p.max_processes, 32);
                assert_eq!(p.user_vm_bytes, 1 << 25);
                for _ in 1..32 {
                    assert_ne!(st.alloc_process_slot(), u32::MAX);
                }
                assert_eq!(st.alloc_process_slot(), u32::MAX);
            } else {
                assert_eq!(p.unified_kernel, 1);
                assert_eq!(p.max_processes, 32_768);
                assert_eq!(p.user_vm_bytes, 0x8000_0000);
                assert_eq!(p.max_handles_per_proc, 0x10000);
                for _ in 0..64 {
                    assert_ne!(st.alloc_process_slot(), u32::MAX);
                }
            }
            if ver >= nk::CE_VER_700 {
                assert_eq!(p.has_compositor, 1);
                assert_eq!(p.max_touch_contacts, 16);
            }
        }
    }

    #[test]
    fn handle_table_and_psl_dispatch() {
        let mut st = nk::NkKernelState::new();
        assert!(st.reset(nk::CE_VER_700));
        let h1 = st.alloc_handle(nk::SH_WMGR as u8, 0xDEAD_BEEF, 0x1F0003);
        let h2 = st.alloc_handle(nk::SH_GDI as u8, 0xCAFE_BABE, 0x1F0003);
        assert_eq!(st.lookup_handle_data(h1), 0xDEAD_BEEF);
        assert_eq!(st.lookup_handle_api_set(h2), nk::SH_GDI);
        assert_eq!(st.handle_count(), 2);
        assert!(st.close_handle(h1));
        assert_eq!(st.lookup_handle_data(h1), 0);
        assert_eq!(st.handle_count(), 1);
        assert_ne!(st.psl_dispatch(nk::SH_WIN32, 12, 4, nk::CST_MODE_FROM_USER), 0);
        assert_eq!(st.psl_dispatch(nk::SH_WIN32, 12, 15, nk::CST_MODE_FROM_USER), 0);
        assert_eq!(st.psl_calls, 1);
    }

    #[test]
    fn gwes_chrome_touch_and_duplicate_cursor_suppression() {
        let mut inp = gwes::GwesInputState::new();
        // Host cursor active => software cursor must be suppressed!
        assert!(!inp.should_draw_software_cursor());
        inp.host_cursor_active = false;
        inp.dispatch_mouse(50, 60, 1, 320, 240);
        assert!(inp.should_draw_software_cursor());
        // Touch input suppresses software cursor even when host cursor is false.
        assert!(inp.calib.set_linear(1, 0, -10, 0, 1, -20, 1));
        let (tx, ty) = inp.dispatch_touch(0, 110, 120, 1, true, 320, 240, 16);
        assert_eq!((tx, ty), (100, 100));
        assert!(!inp.should_draw_software_cursor());
        assert_eq!(inp.active_touch_count(), 1);

        let mut fb = vec![0u32; 320 * 240];
        for ver in ALL_VERSIONS {
            let n = gwes::render_ce_frame(&mut fb, ver, 320, 240, 20, 20, 200, 140, &inp);
            assert_eq!(n, 320 * 240);
            let prof = nk::profile_for_version(ver);
            assert_eq!(fb[0], prof.desktop_color);
            assert_eq!(fb[239 * 320 + 200], prof.taskbar_color);
            assert_eq!(gwes::hit_test_ce(ver, 320, 240, 20, 20, 200, 140, 10, 235), gwes::HT_START_BUTTON);
        }
    }

    #[test]
    fn rom_and_cedb_parsers() {
        let mut buf = [0u8; 256];
        buf[rom::ROM_SIGNATURE_OFFSET..rom::ROM_SIGNATURE_OFFSET + 4]
            .copy_from_slice(&rom::ROM_SIGNATURE.to_le_bytes());
        buf[rom::ROM_SIGNATURE_OFFSET + 4..rom::ROM_SIGNATURE_OFFSET + 8]
            .copy_from_slice(&0x80u32.to_le_bytes());
        buf[0x80..0x84].copy_from_slice(&0x0100_0000u32.to_le_bytes()); // dll_first
        buf[0x90..0x94].copy_from_slice(&42u32.to_le_bytes()); // num_mods
        buf[0xB0..0xB4].copy_from_slice(&17u32.to_le_bytes()); // num_files
        let hdr = rom::parse_romhdr(&buf);
        assert_eq!(hdr.valid, 1);
        assert_eq!(hdr.dll_first, 0x0100_0000);
        assert_eq!(hdr.num_mods, 42);
        assert_eq!(hdr.num_files, 17);

        let mut cedb = [0u8; 32];
        cedb[0..4].copy_from_slice(&rom::EDB_MAGIC.to_le_bytes());
        cedb[4..8].copy_from_slice(&2u32.to_le_bytes());
        cedb[8..12].copy_from_slice(&5u32.to_le_bytes());
        cedb[12..16].copy_from_slice(&123u32.to_le_bytes());
        let db = rom::parse_cedb_header(&cedb);
        assert_eq!(db.valid, 1);
        assert_eq!(db.is_edb, 1);
        assert_eq!(db.db_count, 5);
        assert_eq!(db.total_records, 123);
    }

    #[test]
    fn ce_apps_helpers() {
        assert_eq!(apps::cmd_lookup(b"  START explorer.exe"), apps::CMDS_START);
        assert_eq!(apps::cmd_lookup(b"gi"), apps::CMD_GI);
        assert_eq!(apps::cmd_lookup(b"winlist"), apps::CMDS_WINLIST);
        assert_eq!(apps::cmd_lookup(b"   "), apps::CMDS_NO_COMMAND);
        assert_eq!(apps::cmd_lookup(b"nope"), apps::CMDS_UNKNOWN);
        assert_eq!(apps::calc_eval(apps::CALC_OP_MUL, 6.0, 7.0), 42.0);
        assert!(apps::calc_eval(apps::CALC_OP_DIV, 1.0, 0.0).is_nan());
        let pw = apps::pword_count(b"hello world\nfrom wince");
        assert_eq!((pw >> 32) as u32, 2);
        assert_eq!((pw & 0xFFFF_FFFF) as u32, 4);
        assert_eq!(apps::iesample_classify_url(b"https://example.com"), 2);
        assert_eq!(apps::iesample_classify_url(b"about:blank"), 4);
    }
}
