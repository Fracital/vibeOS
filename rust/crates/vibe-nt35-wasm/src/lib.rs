//! Standalone zero-import WASM crate implementing real Windows NT 3.5 build 782 (Daytona)
//! executive kernel, `i8042prt`/`mouclass`/`kbdclass` input drivers, classic NT 3.5 chrome
//! renderer, and bundled applet cores grounded in `/home/dev/src/NT-782/`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod applets;
pub mod chrome;
pub mod input;
pub mod kernel;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const VIBE_NT35_WASM_ABI_VERSION: u32 = 1;

const IN_CAP: usize = 4096;
const OUT_CAP: usize = 4096;
const FB_CAP: usize = 640 * 480 * 4;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut FB_BUF: [u8; FB_CAP] = [0; FB_CAP];

static mut OB_NS: kernel::ObNamespace = kernel::ObNamespace::new();
static mut LPC: kernel::LpcState = kernel::LpcState::new();
static mut PROC_BLOCK: kernel::ProcessBlock = kernel::ProcessBlock::default_nt35();
static mut MOU_STATE: input::MouClassState = input::MouClassState::new();
static mut KBD_STATE: input::KbdClassState = input::KbdClassState::new();

#[unsafe(no_mangle)]
pub extern "C" fn nt35_abi_version() -> u32 {
    VIBE_NT35_WASM_ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_fb_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(FB_BUF) as *mut u8
}

// --- Version / PEB / TEB (NTVERP.H) ---

#[unsafe(no_mangle)]
pub extern "C" fn nt35_major_version() -> u32 {
    kernel::NT35_MAJOR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_minor_version() -> u32 {
    kernel::NT35_MINOR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_build_number() -> u32 {
    kernel::NT35_BUILD_NUMBER
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_file_os() -> u32 {
    kernel::NT35_VOS_NT_WINDOWS32
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_peb_addr() -> u32 {
    unsafe { (*core::ptr::addr_of!(PROC_BLOCK)).peb_addr }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_teb_addr() -> u32 {
    unsafe { (*core::ptr::addr_of!(PROC_BLOCK)).teb_addr }
}

// --- Object Manager & LPC/CSR ---

#[unsafe(no_mangle)]
pub extern "C" fn nt35_ob_seed_defaults() -> u32 {
    unsafe {
        let ns = &mut *core::ptr::addr_of_mut!(OB_NS);
        ns.seed_defaults();
        ns.count()
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_ob_insert(name_len: u32, obj_type: u32) -> u32 {
    let n = (name_len as usize).min(IN_CAP);
    unsafe {
        let name = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        (&mut *core::ptr::addr_of_mut!(OB_NS)).insert(name, obj_type)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_ob_lookup(name_len: u32) -> u32 {
    let n = (name_len as usize).min(IN_CAP);
    unsafe {
        let name = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        (&*core::ptr::addr_of!(OB_NS)).lookup(name)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_ob_ref(handle: u32) -> u32 {
    unsafe { (&mut *core::ptr::addr_of_mut!(OB_NS)).ref_object(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_ob_deref(handle: u32) -> i32 {
    unsafe { (&mut *core::ptr::addr_of_mut!(OB_NS)).deref_object(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_ob_count() -> u32 {
    unsafe { (&*core::ptr::addr_of!(OB_NS)).count() }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_lpc_next_msg_id() -> u32 {
    unsafe { (&mut *core::ptr::addr_of_mut!(LPC)).next_message_id() }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_lpc_reset() {
    unsafe { (&mut *core::ptr::addr_of_mut!(LPC)).reset() }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_csr_route_api(api_number: u32) -> u32 {
    kernel::csr_route_api(api_number)
}

// --- i8042prt / mouclass / kbdclass ---

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_reset(screen_w: i32, screen_h: i32) {
    unsafe { (&mut *core::ptr::addr_of_mut!(MOU_STATE)).reset(screen_w, screen_h) }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_decode_ps2(b0: u32, b1: u32, b2: u32) -> u32 {
    unsafe { (&mut *core::ptr::addr_of_mut!(MOU_STATE)).decode_ps2_packet(b0 as u8, b1 as u8, b2 as u8) }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_x() -> i32 {
    unsafe { (*core::ptr::addr_of!(MOU_STATE)).x }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_y() -> i32 {
    unsafe { (*core::ptr::addr_of!(MOU_STATE)).y }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_last_buttons() -> u32 {
    unsafe { (*core::ptr::addr_of!(MOU_STATE)).last_packet.buttons }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_queue_len() -> u32 {
    unsafe { (*core::ptr::addr_of!(MOU_STATE)).queue_len() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_set_cursor_suppression(suppress: u32, host_active: u32) {
    unsafe {
        let m = &mut *core::ptr::addr_of_mut!(MOU_STATE);
        m.suppress_guest_cursor = suppress != 0;
        m.host_cursor_active = host_active != 0;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_mouse_should_draw_guest_cursor() -> u32 {
    unsafe { (&*core::ptr::addr_of!(MOU_STATE)).should_draw_guest_cursor() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_kbd_reset() {
    unsafe { (&mut *core::ptr::addr_of_mut!(KBD_STATE)).reset() }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_kbd_process_scancode(scancode: u32) -> u32 {
    unsafe { (&mut *core::ptr::addr_of_mut!(KBD_STATE)).process_scancode(scancode as u8) }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_kbd_modifiers() -> u32 {
    unsafe { (*core::ptr::addr_of!(KBD_STATE)).modifiers }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_kbd_set_typematic(rate: u32, delay: u32) {
    unsafe { (&mut *core::ptr::addr_of_mut!(KBD_STATE)).set_typematic(rate as u16, delay as u16) }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_kbd_typematic_rate() -> u32 {
    unsafe { (*core::ptr::addr_of!(KBD_STATE)).typematic_rate as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_kbd_typematic_delay() -> u32 {
    unsafe { (*core::ptr::addr_of!(KBD_STATE)).typematic_delay as u32 }
}

// --- Classic NT 3.5 chrome renderer & metrics ---

#[unsafe(no_mangle)]
pub extern "C" fn nt35_metric_cy_caption() -> u32 {
    chrome::SM_CYCAPTION
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_metric_cx_frame() -> u32 {
    chrome::SM_CXFRAME
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_metric_cy_menu() -> u32 {
    chrome::SM_CYMENU
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_chrome_hit_test(px: i32, py: i32, width: i32, height: i32, has_menu: u32) -> u32 {
    chrome::hit_test_window(px, py, width, height, has_menu != 0)
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_chrome_render(width: u32, height: u32, active: u32) -> u32 {
    unsafe {
        let fb = &mut *core::ptr::addr_of_mut!(FB_BUF);
        chrome::render_window_chrome(fb, width, height, active != 0)
    }
}

// --- Bundled NT 3.5 applets ---

#[unsafe(no_mangle)]
pub extern "C" fn nt35_classify_applet(name_len: u32) -> u32 {
    let n = (name_len as usize).min(IN_CAP);
    unsafe {
        let name = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        applets::classify_applet(name)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_eventlog_parse_record_id(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let data = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        applets::eventlog_parse_record_id(data)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_windisk_mbr_partition_count(len: u32) -> i32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let data = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        applets::windisk_mbr_partition_count(data)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_perfmon_counter_rate(c1: u32, c2: u32, t1: u32, t2: u32, freq: u32) -> u32 {
    applets::perfmon_counter_rate(c1, c2, t1, t2, freq)
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_musrmgr_account_is_active(flags: u32) -> u32 {
    applets::musrmgr_account_is_active(flags) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn nt35_winmsd_format_version() -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        applets::winmsd_format_version(out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nt35_version_matches_ntverp_782() {
        assert_eq!(kernel::NT35_MAJOR_VERSION, 3);
        assert_eq!(kernel::NT35_MINOR_VERSION, 50);
        assert_eq!(kernel::NT35_BUILD_NUMBER, 782);
        assert_eq!(kernel::NT35_VOS_NT_WINDOWS32, 0x0004_0004);
    }

    #[test]
    fn ob_namespace_seed_lookup_ref_deref() {
        let mut ns = kernel::ObNamespace::new();
        ns.seed_defaults();
        assert!(ns.count() >= 9);
        let h = ns.lookup(b"\\Device\\PointerClass0");
        assert_ne!(h, 0);
        assert_eq!(ns.lookup(b"\\device\\pointerclass0"), h);
        assert_eq!(ns.ref_object(h), 2);
        assert_eq!(ns.deref_object(h), 1);
        assert_eq!(ns.deref_object(h), 0);
        assert_eq!(ns.lookup(b"\\Device\\PointerClass0"), 0);
    }

    #[test]
    fn lpc_and_csr_routing() {
        let mut lpc = kernel::LpcState::new();
        assert_eq!(lpc.next_message_id(), 1);
        assert_eq!(lpc.next_message_id(), 2);
        assert_eq!(kernel::csr_route_api(0x0000_0005), kernel::CSR_SERVER_BASE);
        assert_eq!(kernel::csr_route_api(0x0002_0010), kernel::CSR_SERVER_USER);
        assert_eq!(kernel::csr_route_api(0x0009_0000), kernel::CSR_SERVER_UNKNOWN);
    }

    #[test]
    fn ps2_mouse_and_cursor_suppression() {
        let mut mou = input::MouClassState::new();
        mou.reset(640, 480);
        // Default suppresses duplicate guest cursor while host cursor is active.
        assert!(!mou.should_draw_guest_cursor());
        mou.suppress_guest_cursor = false;
        mou.host_cursor_active = false;
        assert!(mou.should_draw_guest_cursor());

        // Sync bit (0x08) + left button down (0x01), dx=+10, dy=+5 (upward -> screen dy=-5)
        assert_eq!(mou.decode_ps2_packet(0x09, 10, 5), 1);
        assert_eq!(mou.x, 330);
        assert_eq!(mou.y, 235);
        assert_eq!(mou.last_packet.buttons, input::MOUSE_LEFT_BUTTON_DOWN);
        assert_eq!(mou.queue_len(), 1);

        // Missing sync bit rejected
        assert_eq!(mou.decode_ps2_packet(0x00, 1, 1), 0);
        // Release left button
        assert_eq!(mou.decode_ps2_packet(0x08, 0, 0), 1);
        assert_eq!(mou.last_packet.buttons, input::MOUSE_LEFT_BUTTON_UP);
    }

    #[test]
    fn kbd_scancode_and_typematic() {
        let mut kbd = input::KbdClassState::new();
        // Shift make
        assert_eq!(kbd.process_scancode(0x2A), 0x0000_002A);
        assert_ne!(kbd.modifiers & input::KBD_MOD_SHIFT, 0);
        // E0 prefix + right arrow make
        assert_eq!(kbd.process_scancode(0xE0), 0xFFFF_FFFF);
        assert_eq!(kbd.process_scancode(0x4D), ((input::KEY_E0 as u32) << 16) | 0x4D);
        // Shift break
        let brk = kbd.process_scancode(0xAA);
        assert_eq!(brk, ((input::KEY_BREAK as u32) << 16) | 0x2A);
        assert_eq!(kbd.modifiers & input::KBD_MOD_SHIFT, 0);

        kbd.set_typematic(99, 100);
        assert_eq!(kbd.typematic_rate, input::KEYBOARD_TYPEMATIC_RATE_MAX);
        assert_eq!(kbd.typematic_delay, input::KEYBOARD_TYPEMATIC_DELAY_MIN);
    }

    #[test]
    fn chrome_hit_test_and_render() {
        assert_eq!(chrome::hit_test_window(0, 0, 200, 120, true), chrome::HTTOPLEFT);
        assert_eq!(chrome::hit_test_window(10, 10, 200, 120, true), chrome::HTSYSMENU);
        assert_eq!(chrome::hit_test_window(100, 10, 200, 120, true), chrome::HTCAPTION);
        assert_eq!(chrome::hit_test_window(170, 10, 200, 120, true), chrome::HTMINBUTTON);
        assert_eq!(chrome::hit_test_window(185, 10, 200, 120, true), chrome::HTMAXBUTTON);
        assert_eq!(chrome::hit_test_window(50, 30, 200, 120, true), chrome::HTMENU);
        assert_eq!(chrome::hit_test_window(50, 60, 200, 120, true), chrome::HTCLIENT);

        let mut fb = [0u8; 200 * 120 * 4];
        let written = chrome::render_window_chrome(&mut fb, 200, 120, true);
        assert_eq!(written, 200 * 120 * 4);
        // Outer corner is black window frame
        assert_eq!(&fb[0..4], &chrome::COL_WINDOW_FRAME);
        // Inside caption bar (x=50, y=10) is navy active caption
        let off = (10 * 200 + 50) * 4;
        assert_eq!(&fb[off..off + 4], &chrome::COL_ACTIVE_CAPTION);
    }

    #[test]
    fn applets_routing_and_helpers() {
        assert_eq!(applets::classify_applet(b"PROGMAN.EXE"), applets::APPLET_PROGMAN);
        assert_eq!(applets::classify_applet(b"winfile.exe"), applets::APPLET_WINFILE);
        assert_eq!(applets::classify_applet(b"musrmgr.exe"), applets::APPLET_MUSRMGR);
        assert_eq!(applets::classify_applet(b"windisk.exe"), applets::APPLET_WINDISK);
        assert_eq!(applets::classify_applet(b"eventvwr.exe"), applets::APPLET_EVENTVWR);
        assert_eq!(applets::classify_applet(b"perfmon.exe"), applets::APPLET_PERFMON);
        assert_eq!(applets::classify_applet(b"winmsd.exe"), applets::APPLET_WINMSD);
        assert_eq!(applets::classify_applet(b"unknown.exe"), applets::APPLET_UNKNOWN);

        let mut evt = [0u8; 16];
        evt[0..4].copy_from_slice(&16u32.to_le_bytes());
        evt[4..8].copy_from_slice(&applets::EVENTLOG_SIGNATURE.to_le_bytes());
        evt[8..12].copy_from_slice(&42u32.to_le_bytes());
        evt[12..16].copy_from_slice(&16u32.to_le_bytes());
        assert_eq!(applets::eventlog_parse_record_id(&evt), 42);

        let mut mbr = [0u8; 512];
        mbr[510] = 0x55;
        mbr[511] = 0xAA;
        mbr[446 + 4] = 0x07; // NTFS
        mbr[446 + 12..446 + 16].copy_from_slice(&204800u32.to_le_bytes());
        assert_eq!(applets::windisk_mbr_partition_count(&mbr), 1);

        assert_eq!(applets::perfmon_counter_rate(100, 350, 10, 20, 2), 50);
        assert!(applets::musrmgr_account_is_active(applets::UF_NORMAL_ACCOUNT));
        assert!(!applets::musrmgr_account_is_active(applets::UF_ACCOUNTDISABLE));

        let mut out = [0u8; 64];
        let len = applets::winmsd_format_version(&mut out);
        assert_eq!(&out[..len], b"Windows NT Version 3.50 (Build 782)");
    }
}
