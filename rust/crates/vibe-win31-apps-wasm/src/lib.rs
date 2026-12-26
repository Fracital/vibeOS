//! Standalone zero-import WASM crate bundling Windows 3.1 accessory/utility cores
//! grounded directly in `/home/dev/src/NT3.1/` sources:
//! - `calendar`: `.CAL` magic, `DT`/`D3` date math, `DL` flags, block rounding
//! - `cardfile`: `.CRD` (`RRG`/`MGC`) header parser, case-sensitive/insensitive find
//! - `clock`: analog Q15 hand positions, digital time formatter
//! - `pifedit`: `.PIF` checksum, `MICROSOFT PIFEX`/`WINDOWS 386 3.0`/`WINDOWS 286 3.0` chain
//! - `write`: `.WRI` FIB header parser (`0o137061` / `0o177062`)
//! - `winhelp`: `.HLP` magic check + Zeck LZ77 decompressor (`ZKDECO.C`)
//! - `recorder`: `.REC` header validation (`VERSION = 0x0006`)
//! - `terminal`: Kermit packet builder/chk1 + XMODEM checksum
//! - `winfile`: DOS FAT date/time unpack, `"RHSA"` attrs, wildcard matcher
//! - `sysedit`: canonical config files table + forward/backward find

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod calendar;
pub mod cardfile;
pub mod clock;
pub mod pifedit;
pub mod recorder;
pub mod sysedit;
pub mod terminal;
pub mod winfile;
pub mod winhelp;
pub mod write;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN31_APPS_VERSION: u32 = 1;

const IN_CAP: usize = 4096;
const OUT_CAP: usize = 8192;
const AUX_CAP: usize = 256;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut AUX_BUF: [u8; AUX_CAP] = [0; AUX_CAP];
static mut ZECK_RING: [u8; winhelp::CB_BUF_MAX] = [0; winhelp::CB_BUF_MAX];

#[unsafe(no_mangle)]
pub extern "C" fn win31_apps_version() -> u32 {
    WIN31_APPS_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_apps_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_apps_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_apps_aux_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(AUX_BUF) as *mut u8
}

// --- Calendar ---
#[unsafe(no_mangle)]
pub extern "C" fn cal_d3_to_dt(year_off: u32, month_0: u32, day_0: u32) -> u32 {
    calendar::d3_to_dt(year_off as u16, month_0 as u16, day_0 as u16) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn cal_dt_to_d3(dt: u32) -> u32 {
    calendar::dt_to_d3(dt as u16)
}

#[unsafe(no_mangle)]
pub extern "C" fn cal_validate_magic(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        if calendar::validate_cal_magic(&(&*core::ptr::addr_of!(IN_BUF))[..n]) {
            1
        } else {
            0
        }
    }
}

// --- Cardfile ---
/// Returns `(format_id << 16) | card_count`.
#[unsafe(no_mangle)]
pub extern "C" fn crd_parse_header(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let (fmt, count) = cardfile::parse_crd_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        (fmt << 16) | (count as u32)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn crd_find_text(hay_len: u32, needle_len: u32, start_off: u32, match_case: u32) -> i32 {
    let hn = (hay_len as usize).min(IN_CAP);
    let nn = (needle_len as usize).min(AUX_CAP);
    unsafe {
        let h = &(&*core::ptr::addr_of!(IN_BUF))[..hn];
        let nd = &(&*core::ptr::addr_of!(AUX_BUF))[..nn];
        cardfile::find_text(h, nd, start_off as usize, match_case != 0)
    }
}

// --- Clock ---
/// Returns `(dx as u16) | ((dy as u16) << 16)`.
#[unsafe(no_mangle)]
pub extern "C" fn clk_analog_hand_delta(pos: u32, radius: i32) -> u32 {
    let (dx, dy) = clock::analog_hand_delta(pos, radius);
    ((dx as i16 as u16) as u32) | (((dy as i16 as u16) as u32) << 16)
}

#[unsafe(no_mangle)]
pub extern "C" fn clk_hour_hand_pos(hour24: u32, minute: u32) -> u32 {
    clock::hour_hand_pos(hour24, minute)
}

#[unsafe(no_mangle)]
pub extern "C" fn clk_format_digital_time(
    hour24: u32,
    minute: u32,
    second: u32,
    is_24h: u32,
    show_seconds: u32,
    lead_zero: u32,
    sep: u32,
) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        clock::format_digital_time(
            hour24,
            minute,
            second,
            is_24h != 0,
            show_seconds != 0,
            lead_zero != 0,
            sep as u8,
            out,
        ) as u32
    }
}

// --- PIFEdit ---
#[unsafe(no_mangle)]
pub extern "C" fn pif_checksum(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { pifedit::pif_checksum(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn pif_validate(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { pifedit::validate_pif(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

// --- Write ---
/// Returns `fc_mac` on valid `.WRI` FIB header, or `0xFFFF_FFFF` if invalid.
#[unsafe(no_mangle)]
pub extern "C" fn wri_parse_fib_fcmac(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        match write::parse_fib(&(&*core::ptr::addr_of!(IN_BUF))[..n]) {
            Some(fib) => fib.fc_mac,
            None => 0xFFFF_FFFF,
        }
    }
}

// --- WinHelp ---
#[unsafe(no_mangle)]
pub extern "C" fn hlp_validate_magic(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        if winhelp::validate_hlp_magic(&(&*core::ptr::addr_of!(IN_BUF))[..n]) {
            1
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn hlp_zeck_decompress(src_len: u32, out_cap: u32) -> u32 {
    let sn = (src_len as usize).min(IN_CAP);
    let on = (out_cap as usize).min(OUT_CAP);
    unsafe {
        let src = &(&*core::ptr::addr_of!(IN_BUF))[..sn];
        let out = &mut (&mut *core::ptr::addr_of_mut!(OUT_BUF))[..on];
        let ring = &mut *core::ptr::addr_of_mut!(ZECK_RING);
        winhelp::zeck_decompress(src, out, ring) as u32
    }
}

// --- Recorder ---
#[unsafe(no_mangle)]
pub extern "C" fn rec_validate_header(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        if recorder::validate_rec_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]) {
            recorder::rec_macro_count(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32
        } else {
            0
        }
    }
}

// --- Terminal ---
#[unsafe(no_mangle)]
pub extern "C" fn term_kermit_build_packet(seq: u32, pkt_type: u32, data_len: u32) -> u32 {
    let dn = (data_len as usize).min(IN_CAP);
    unsafe {
        let data = &(&*core::ptr::addr_of!(IN_BUF))[..dn];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        terminal::kermit_build_packet(seq as u8, pkt_type as u8, data, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn term_xmodem_checksum(data_len: u32) -> u32 {
    let dn = (data_len as usize).min(IN_CAP);
    unsafe { terminal::xmodem_checksum(&(&*core::ptr::addr_of!(IN_BUF))[..dn]) as u32 }
}

// --- WinFile ---
#[unsafe(no_mangle)]
pub extern "C" fn wf_unpack_dos_date(dos_date: u32) -> u32 {
    winfile::unpack_dos_date(dos_date as u16)
}

#[unsafe(no_mangle)]
pub extern "C" fn wf_unpack_dos_time(dos_time: u32) -> u32 {
    winfile::unpack_dos_time(dos_time as u16)
}

#[unsafe(no_mangle)]
pub extern "C" fn wf_format_attrs(attr: u32) -> u32 {
    let mut buf = [0u8; 4];
    winfile::format_attrs(attr as u8, &mut buf);
    u32::from_le_bytes(buf)
}

#[unsafe(no_mangle)]
pub extern "C" fn wf_wildcard_match(pat_len: u32, text_len: u32) -> u32 {
    let pn = (pat_len as usize).min(AUX_CAP);
    let tn = (text_len as usize).min(IN_CAP);
    unsafe {
        let pat = &(&*core::ptr::addr_of!(AUX_BUF))[..pn];
        let text = &(&*core::ptr::addr_of!(IN_BUF))[..tn];
        if winfile::wildcard_match(pat, text) { 1 } else { 0 }
    }
}

// --- SysEdit ---
#[unsafe(no_mangle)]
pub extern "C" fn sysedit_find_text(
    hay_len: u32,
    needle_len: u32,
    start_off: u32,
    forward: u32,
    match_case: u32,
) -> i32 {
    let hn = (hay_len as usize).min(IN_CAP);
    let nn = (needle_len as usize).min(AUX_CAP);
    unsafe {
        let h = &(&*core::ptr::addr_of!(IN_BUF))[..hn];
        let nd = &(&*core::ptr::addr_of!(AUX_BUF))[..nn];
        sysedit::find_text(h, nd, start_off as usize, forward != 0, match_case != 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_roundtrip_and_magic() {
        assert!(calendar::validate_cal_magic(&calendar::CAL_MAGIC));
        assert_eq!(calendar::d3_to_dt(0, 0, 0), 0); // 1980-01-01
        assert_eq!(calendar::d3_to_dt(119, 11, 30), calendar::DT_LAST); // 2099-12-31
        let dt = calendar::d3_to_dt(12, 3, 5); // 1992-04-06 (Win3.1 release date!)
        let d3 = calendar::dt_to_d3(dt);
        assert_eq!(d3, (12 << 16) | (3 << 8) | 5);
        assert_eq!(calendar::blocks_for_bytes(65), 2);
    }

    #[test]
    fn cardfile_header_and_find() {
        let mut rrg = [0u8; 9];
        rrg[0..3].copy_from_slice(b"RRG");
        rrg[7..9].copy_from_slice(&42u16.to_le_bytes());
        assert_eq!(cardfile::parse_crd_header(&rrg), (cardfile::CRD_FORMAT_RRG, 42));
        let mgc = [b'M', b'G', b'C', 7, 0];
        assert_eq!(cardfile::parse_crd_header(&mgc), (cardfile::CRD_FORMAT_MGC, 7));
        assert_eq!(cardfile::find_text(b"Hello World", b"world", 0, false), 6);
        assert_eq!(cardfile::find_text(b"Hello World", b"world", 0, true), -1);
    }

    #[test]
    fn clock_analog_and_digital() {
        assert_eq!(clock::hour_hand_pos(3, 0), 15);
        assert_eq!(clock::analog_hand_delta(0, 100), (0, -100));
        assert_eq!(clock::analog_hand_delta(15, 100), (100, 0));
        let mut buf = [0u8; 32];
        let n = clock::format_digital_time(15, 5, 9, false, true, false, b':', &mut buf);
        assert_eq!(&buf[..n], b"3:05:09 PM");
        let n2 = clock::format_digital_time(9, 5, 0, true, false, true, b':', &mut buf);
        assert_eq!(&buf[..n2], b"09:05");
    }

    #[test]
    fn pifedit_checksum_and_ext_chain() {
        let mut buf = [0u8; pifedit::PIF_SIZE + pifedit::PIF_EXT_HEADER_SIZE];
        buf[2] = 0x12;
        buf[3] = 0x34;
        buf[1] = pifedit::pif_checksum(&buf);
        buf[pifedit::PIF_SIZE..pifedit::PIF_SIZE + 16].copy_from_slice(pifedit::STD_HDR_SIG);
        buf[pifedit::PIF_SIZE + 16..pifedit::PIF_SIZE + 18]
            .copy_from_slice(&pifedit::PIF_LAST_HEADER_PTR.to_le_bytes());
        assert_eq!(pifedit::validate_pif(&buf), 0b0011);
    }

    #[test]
    fn write_fib_parse() {
        let mut buf = [0u8; write::WRI_SECTOR_SIZE];
        buf[0..2].copy_from_slice(&write::WRI_MAGIC.to_le_bytes());
        buf[14..18].copy_from_slice(&1024u32.to_le_bytes());
        let fib = write::parse_fib(&buf).expect("valid fib");
        assert_eq!(fib.w_ident, write::WRI_MAGIC);
        assert_eq!(fib.fc_mac, 1024);
    }

    #[test]
    fn winhelp_zeck_literals_and_backref() {
        assert!(winhelp::validate_hlp_magic(b"?_\x03\x00"));
        // Flag 0x03: two literals 'A', 'B', then backref at ring offset 4078 (0xFEE), len = 0+2 = 3 -> "ABA"
        let src = [0x03u8, b'A', b'B', 0xEE, 0xF0];
        let mut out = [0u8; 32];
        let mut ring = [0u8; winhelp::CB_BUF_MAX];
        let n = winhelp::zeck_decompress(&src, &mut out, &mut ring);
        assert_eq!(&out[..n], b"ABABA");
    }

    #[test]
    fn recorder_and_terminal() {
        let rec = [0x06, 0x00, 0x03, 0x00];
        assert!(recorder::validate_rec_header(&rec));
        assert_eq!(recorder::rec_macro_count(&rec), 3);

        let mut pkt = [0u8; 64];
        let n = terminal::kermit_build_packet(1, b'S', b"OK", &mut pkt);
        assert_eq!(n, 8);
        assert_eq!(pkt[0], terminal::CH_SOH);
        assert_eq!(pkt[3], b'S');
        assert_eq!(pkt[7], terminal::CH_CR);
        assert_eq!(terminal::xmodem_checksum(&[1, 2, 3, 4]), 10);
    }

    #[test]
    fn winfile_and_sysedit() {
        // 1992-04-06 => ((12) << 9) | (4 << 5) | 6
        let d = (12u16 << 9) | (4 << 5) | 6;
        assert_eq!(winfile::unpack_dos_date(d), (1992 << 16) | (4 << 8) | 6);
        let mut attrs = [0u8; 4];
        winfile::format_attrs(winfile::ATTR_READONLY | winfile::ATTR_ARCHIVE, &mut attrs);
        assert_eq!(&attrs, b"R--A");
        assert!(winfile::wildcard_match(b"*.INI", b"win.ini"));
        assert!(!winfile::wildcard_match(b"*.EXE", b"win.ini"));
        assert_eq!(sysedit::find_text(b"abc ABC abc", b"ABC", 10, false, true), 4);
        assert_eq!(sysedit::find_text(b"abc ABC abc", b"abc", 0, true, false), 0);
    }
}
