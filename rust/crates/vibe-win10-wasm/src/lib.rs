//! Standalone zero-import WASM crate grounded in the Windows 10 Shared Source Kit
//! (`10_1_14354_1000` at `/home/dev/src/windows_10_shared_source_kit/`):
//! - `kernel`: NT10 build/version, real `pnpmgr/pooltags.h` + `hidi2c` pool tags,
//!   WNF state store, Silo/Container table, RTL hash/compare/NTSTATUS mapping
//! - `dwm`: Win10 flat / 1px-border / Fluent acrylic chrome renderer and HT* hit-tester
//! - `input`: `hidi2c/internal.h` HID descriptor parser & command encoder, Precision
//!   Touchpad report decoder, HID mouse DPI scaling, and duplicate-cursor suppression
//! - `shell`: taskbar/Aero Snap geometry, AUMID validator, PFN hash, and app classifier

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod dwm;
pub mod input;
pub mod kernel;
pub mod shell;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN10_WASM_VERSION: u32 = 1;

const IN_CAP: usize = 4096;
const OUT_CAP: usize = 256;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut CHROME_BUF: [u8; dwm::CHROME_BUF_BYTES] = [0; dwm::CHROME_BUF_BYTES];

static mut WNF_STORE: kernel::WnfStore = kernel::WnfStore::new();
static mut SILO_TABLE: kernel::SiloTable = kernel::SiloTable::new();
static mut HID_DESC: input::HidDeviceSettings = input::HidDeviceSettings::empty();
static mut PTP_REPORT: input::PtpReport = input::PtpReport::empty();
static mut CURSOR_SUPP: input::CursorSuppressionState = input::CursorSuppressionState::new();
static mut LAST_SNAP: shell::Rect = shell::Rect { x: 0, y: 0, w: 0, h: 0 };

// Buffer accessors & crate metadata

#[unsafe(no_mangle)]
pub extern "C" fn win10_wasm_version() -> u32 {
    WIN10_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_chrome_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(CHROME_BUF) as *mut u8
}

// Kernel / Executive / RTL / WNF / Silo exports

#[unsafe(no_mangle)]
pub extern "C" fn win10_major_version() -> u32 {
    kernel::WIN10_MAJOR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_minor_version() -> u32 {
    kernel::WIN10_MINOR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_build_number() -> u32 {
    kernel::WIN10_BUILD_NUMBER
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_ubr() -> u32 {
    kernel::WIN10_UBR
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_version_packed() -> u32 {
    kernel::version_packed()
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_pnp_pooltag(index: u32) -> u32 {
    kernel::pnp_pooltag(index)
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_wnf_reset() {
    unsafe {
        (*core::ptr::addr_of_mut!(WNF_STORE)).reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_wnf_pack_state_name(
    version: u32,
    lifetime: u32,
    data_scope: u32,
    permanent: u32,
    sequence_lo: u32,
    sequence_hi: u32,
) -> u64 {
    let seq = (sequence_lo as u64) | ((sequence_hi as u64) << 32);
    kernel::WnfStore::pack_state_name(version, lifetime, data_scope, permanent, seq)
}

#[inline]
unsafe fn in_slice(len: usize) -> &'static [u8] {
    let n = len.min(IN_CAP);
    unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(IN_BUF) as *const u8, n) }
}

#[inline]
unsafe fn out_slice_mut() -> &'static mut [u8] {
    unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUT_BUF) as *mut u8, OUT_CAP) }
}

#[inline]
unsafe fn chrome_slice_mut() -> &'static mut [u8] {
    unsafe {
        core::slice::from_raw_parts_mut(
            core::ptr::addr_of_mut!(CHROME_BUF) as *mut u8,
            dwm::CHROME_BUF_BYTES,
        )
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_wnf_publish(state_name: u64, payload_len: u32) -> u32 {
    unsafe {
        let src = in_slice(payload_len as usize);
        (*core::ptr::addr_of_mut!(WNF_STORE)).publish(state_name, src)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_wnf_query(state_name: u64) -> u32 {
    unsafe {
        let dst = out_slice_mut();
        let (stamp, n) = (*core::ptr::addr_of!(WNF_STORE)).query(state_name, dst);
        if stamp == 0 {
            0
        } else {
            ((n as u32) << 16) | (stamp & 0xFFFF)
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_wnf_active_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(WNF_STORE)).active_count() }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_silo_reset() {
    unsafe {
        (*core::ptr::addr_of_mut!(SILO_TABLE)).reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_silo_create(parent_id: u32, flags: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(SILO_TABLE)).create(parent_id, flags) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_silo_enter(silo_id: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(SILO_TABLE)).enter(silo_id) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_silo_destroy(silo_id: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(SILO_TABLE)).destroy(silo_id) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_silo_flags(silo_id: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(SILO_TABLE)).flags(silo_id) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_rtl_hash_ci(len: u32) -> u32 {
    unsafe {
        let src = in_slice(len as usize);
        kernel::rtl_hash_ci(src)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_rtl_compare_ci(len_a: u32, len_b: u32) -> i32 {
    let na = (len_a as usize).min(IN_CAP / 2);
    let nb = (len_b as usize).min(IN_CAP - na);
    unsafe {
        let buf = in_slice(na + nb);
        kernel::rtl_compare_ci(&buf[..na], &buf[na..na + nb])
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_rtl_ntstatus_to_win32(status: u32) -> u32 {
    kernel::rtl_ntstatus_to_win32(status)
}

// DWM chrome renderer & hit-tester exports

#[unsafe(no_mangle)]
pub extern "C" fn win10_dwm_caption_height(dpi: u32) -> i32 {
    dwm::caption_height(dpi)
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_dwm_render_chrome(width: u32, height: u32, dpi: u32, flags: u32) -> u32 {
    unsafe {
        let out = chrome_slice_mut();
        dwm::render_chrome(out, width, height, dpi, flags) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_dwm_hit_test(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    dpi: u32,
    flags: u32,
) -> i32 {
    dwm::hit_test(x, y, width, height, dpi, flags)
}

// HIDI2C / Precision Touchpad / HID mouse / cursor suppression exports

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_parse_descriptor(len: u32) -> u32 {
    unsafe {
        let src = in_slice(len as usize);
        match input::parse_hid_descriptor(src) {
            Some(s) => {
                *core::ptr::addr_of_mut!(HID_DESC) = s;
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_report_desc_len() -> u32 {
    unsafe { (*core::ptr::addr_of!(HID_DESC)).report_descriptor_length as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_input_reg() -> u32 {
    unsafe { (*core::ptr::addr_of!(HID_DESC)).input_register_address as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_cmd_reg() -> u32 {
    unsafe { (*core::ptr::addr_of!(HID_DESC)).command_register_address as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_data_reg() -> u32 {
    unsafe { (*core::ptr::addr_of!(HID_DESC)).data_register_address as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_vid_pid() -> u32 {
    unsafe {
        let d = &(*core::ptr::addr_of!(HID_DESC));
        (d.vendor_id as u32) | ((d.product_id as u32) << 16)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_hidi2c_encode_command(
    cmd: u32,
    report_type: u32,
    report_id: u32,
    power_state: u32,
) -> u32 {
    input::encode_hidi2c_command(cmd as u8, report_type as u8, report_id as u8, power_state as u8)
        as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_ptp_decode_report(len: u32) -> u32 {
    unsafe {
        let src = in_slice(len as usize);
        let r = input::decode_ptp_report(src);
        *core::ptr::addr_of_mut!(PTP_REPORT) = r;
        if r.valid {
            ((r.contact_count as u32) << 4)
                | (u32::from(r.button_down) << 2)
                | (u32::from(r.confidence) << 1)
                | u32::from(r.tip_switch)
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_ptp_xy() -> u32 {
    unsafe {
        let r = &(*core::ptr::addr_of!(PTP_REPORT));
        (r.x as u32) | ((r.y as u32) << 16)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_ptp_scroll() -> u32 {
    unsafe {
        let r = &(*core::ptr::addr_of!(PTP_REPORT));
        ((r.scroll_v as u8) as u32) | (((r.scroll_h as u8) as u32) << 8)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_pointer_scale_dpi(val: i32, from_dpi: u32, to_dpi: u32) -> i32 {
    input::scale_dpi(val, from_dpi, to_dpi)
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_pointer_map_abs(
    raw_x: u32,
    raw_y: u32,
    max_x: u32,
    max_y: u32,
    screen_w: u32,
    screen_h: u32,
    dpi: u32,
) -> u32 {
    input::map_abs_pointer(raw_x, raw_y, max_x, max_y, screen_w, screen_h, dpi)
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_cursor_set_suppressed(suppressed: u32) {
    unsafe {
        (*core::ptr::addr_of_mut!(CURSOR_SUPP)).suppressed = suppressed != 0;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_cursor_is_suppressed() -> u32 {
    unsafe { u32::from((*core::ptr::addr_of!(CURSOR_SUPP)).suppressed) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_cursor_set_guest_visible(visible: u32) {
    unsafe {
        (*core::ptr::addr_of_mut!(CURSOR_SUPP)).guest_visible = visible != 0;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_cursor_set_host_pointer_active(active: u32) {
    unsafe {
        (*core::ptr::addr_of_mut!(CURSOR_SUPP)).host_pointer_active = active != 0;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_cursor_should_draw_guest() -> u32 {
    unsafe { u32::from((*core::ptr::addr_of!(CURSOR_SUPP)).should_draw_guest()) }
}

// Modern shell / app helper exports

#[unsafe(no_mangle)]
pub extern "C" fn win10_shell_taskbar_height(dpi: u32) -> i32 {
    shell::taskbar_height(dpi)
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_shell_snap_rect(zone: u32, screen_w: i32, screen_h: i32, dpi: u32) -> u32 {
    let r = shell::snap_rect(zone, screen_w, screen_h, dpi);
    unsafe {
        *core::ptr::addr_of_mut!(LAST_SNAP) = r;
    }
    u32::from(r.w > 0 && r.h > 0)
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_shell_snap_field(field: u32) -> i32 {
    unsafe {
        let r = &(*core::ptr::addr_of!(LAST_SNAP));
        match field {
            0 => r.x,
            1 => r.y,
            2 => r.w,
            3 => r.h,
            _ => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_shell_validate_aumid(len: u32) -> u32 {
    unsafe {
        let src = in_slice(len as usize);
        u32::from(shell::validate_aumid(src))
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_shell_pfn_hash(len: u32) -> u32 {
    unsafe {
        let src = in_slice(len as usize);
        shell::pfn_hash(src)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win10_shell_classify_app(len: u32) -> u32 {
    unsafe {
        let src = in_slice(len as usize);
        shell::classify_app(src)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kernel_version_and_pooltags() {
        assert_eq!(kernel::WIN10_MAJOR_VERSION, 10);
        assert_eq!(kernel::WIN10_BUILD_NUMBER, 14354);
        assert_eq!(kernel::WIN10_UBR, 1000);
        assert_eq!(kernel::pnp_pooltag(0), u32::from_le_bytes(*b"Pnp0"));
        assert_eq!(kernel::pnp_pooltag(14), u32::from_le_bytes(*b"PnpE"));
        assert_eq!(kernel::pnp_pooltag(15), u32::from_le_bytes(*b"HidI"));
        assert_eq!(kernel::rtl_ntstatus_to_win32(0xC000_0022), 5);
        assert_eq!(kernel::rtl_ntstatus_to_win32(0xC000_000D), 87);
    }

    #[test]
    fn wnf_and_silo_lifecycle() {
        let mut wnf = kernel::WnfStore::new();
        let name = kernel::WnfStore::pack_state_name(1, 2, 3, 1, 0x42);
        assert_eq!(kernel::WnfStore::unpack_lifetime(name), 2);
        assert_eq!(kernel::WnfStore::unpack_data_scope(name), 3);
        assert_eq!(wnf.publish(name, b"hello"), 1);
        assert_eq!(wnf.publish(name, b"win10"), 2);
        let mut out = [0u8; 16];
        let (stamp, len) = wnf.query(name, &mut out);
        assert_eq!(stamp, 2);
        assert_eq!(&out[..len], b"win10");

        let mut silos = kernel::SiloTable::new();
        silos.reset();
        let s1 = silos.create(0, kernel::SILO_FLAG_SERVER);
        assert_eq!(s1, 1);
        assert_eq!(silos.enter(s1), 2);
        assert_eq!(silos.flags(s1), kernel::SILO_FLAG_SERVER | kernel::SILO_FLAG_ACTIVE);
        assert_eq!(silos.destroy(s1), 1);
        assert_eq!(silos.flags(s1), 0);
    }

    #[test]
    fn dwm_render_and_hit_test() {
        let mut buf = vec![0u8; 320 * 32 * 4];
        let written = dwm::render_chrome(
            &mut buf,
            320,
            32,
            96,
            dwm::DWM_FLAG_ACTIVE | dwm::DWM_FLAG_CLOSE_HOVER,
        );
        assert_eq!(written, 320 * 32 * 4);
        // Active top-left pixel is accent blue (#0078D7)
        assert_eq!(&buf[0..4], &[0x00, 0x78, 0xD7, 0xFF]);
        // Close hover region pixel near right edge is #E81123
        let close_px = (16 * 320 + 305) * 4;
        assert_eq!(&buf[close_px..close_px + 4], &[0xE8, 0x11, 0x23, 0xFF]);

        assert_eq!(dwm::hit_test(10, 15, 320, 200, 96, dwm::DWM_FLAG_ACTIVE), dwm::HTCAPTION);
        assert_eq!(dwm::hit_test(300, 15, 320, 200, 96, dwm::DWM_FLAG_ACTIVE), dwm::HTCLOSE);
        assert_eq!(dwm::hit_test(250, 15, 320, 200, 96, dwm::DWM_FLAG_ACTIVE), dwm::HTMAXBUTTON);
        assert_eq!(dwm::hit_test(200, 15, 320, 200, 96, dwm::DWM_FLAG_ACTIVE), dwm::HTMINBUTTON);
        assert_eq!(dwm::hit_test(100, 100, 320, 200, 96, dwm::DWM_FLAG_ACTIVE), dwm::HTCLIENT);
    }

    #[test]
    fn hidi2c_ptp_and_cursor_suppression() {
        let mut desc = [0u8; 30];
        desc[0..2].copy_from_slice(&input::HID_DESCRIPTOR_SIZE_V1.to_le_bytes());
        desc[2..4].copy_from_slice(&input::HID_DESCRIPTOR_BCD_VERSION.to_le_bytes());
        desc[4..6].copy_from_slice(&128u16.to_le_bytes()); // report desc len
        desc[6..8].copy_from_slice(&0x0020u16.to_le_bytes()); // report desc reg
        desc[8..10].copy_from_slice(&0x0003u16.to_le_bytes()); // input reg
        desc[10..12].copy_from_slice(&64u16.to_le_bytes()); // max input len
        desc[16..18].copy_from_slice(&0x0005u16.to_le_bytes()); // cmd reg
        desc[18..20].copy_from_slice(&0x0006u16.to_le_bytes()); // data reg
        desc[20..22].copy_from_slice(&0x045Eu16.to_le_bytes()); // Microsoft VID
        desc[22..24].copy_from_slice(&0x07DAu16.to_le_bytes()); // PID
        let parsed = input::parse_hid_descriptor(&desc).expect("valid HIDI2C desc");
        assert_eq!(parsed.vendor_id, 0x045E);
        assert_eq!(parsed.command_register_address, 0x0005);

        let cmd = input::encode_hidi2c_command(input::HID_CMD_GET_REPORT, input::HID_REPORT_TYPE_FEATURE, 5, 0);
        assert_eq!(cmd, 0x0235);
        let pwr = input::encode_hidi2c_command(input::HID_CMD_SET_POWER, 0, 0, input::HID_POWER_STATE_SLEEP);
        assert_eq!(pwr, 0x0801);

        let pkt = [0x01u8, 0x23, 0x40, 0x01, 0x80, 0x00, 0xFE, 0x01];
        let r = input::decode_ptp_report(&pkt);
        assert!(r.valid && r.tip_switch && r.confidence && !r.button_down);
        assert_eq!(r.contact_count, 2);
        assert_eq!((r.x, r.y), (0x0140, 0x0080));
        assert_eq!((r.scroll_v, r.scroll_h), (-2, 1));

        let mut c = input::CursorSuppressionState::new();
        assert!(c.should_draw_guest());
        c.host_pointer_active = true;
        assert!(!c.should_draw_guest());
        c.host_pointer_active = false;
        c.suppressed = true;
        assert!(!c.should_draw_guest());
    }

    #[test]
    fn shell_snap_aumid_and_classify() {
        let r = shell::snap_rect(shell::SNAP_LEFT, 1920, 1080, 96);
        assert_eq!((r.x, r.y, r.w, r.h), (0, 0, 960, 1040));
        assert!(shell::validate_aumid(b"Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"));
        assert!(!shell::validate_aumid(b"NoBangHere"));
        assert_eq!(shell::classify_app(b"Explorer.EXE"), shell::APP_CAT_SHELL);
        assert_eq!(shell::classify_app(b"msedge.exe"), shell::APP_CAT_BROWSER);
        assert_eq!(shell::classify_app(b"ApplicationFrameHost.exe"), shell::APP_CAT_UWP_HOST);
        assert_eq!(shell::classify_app(b"SystemSettings.exe"), shell::APP_CAT_SYSTEM_UI);
        assert_eq!(shell::classify_app(b"powershell.exe"), shell::APP_CAT_CONSOLE);
    }
}
