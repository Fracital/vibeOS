//! Standalone zero-import WASM crate for Windows CE 3.0..8.0 bundled apps & extra drivers:
//! - `pword`: RichEdit / Pocket Word RTF lexer (`rtflex.cpp` `rgbCharClass[256]`) and text extractor
//! - `pxl`: Pocket Excel 64x16 grid, CSV loader, and formula evaluator
//! - `iesample`: Pocket IE / IE7 URL parser and HTML text/link extractor
//! - `cedb`: CEDB volume/database store (`dbtst.h`) + ActiveSync dirty-record delta digest
//! - `touch`: 5-point least-squares affine calibration matrix, `touchutil.h` conversion, gesture classifier
//! - `drivers`: USB/BTH HID report parser (`hidpkt.h`) + NDIS 802.11 OID / IPv4 checksum helpers (`802_11.h`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod cedb;
pub mod drivers;
pub mod iesample;
pub mod pword;
pub mod pxl;
pub mod touch;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WINCE_APPS_WASM_VERSION: u32 = 1;

const IN_CAP: usize = 8192;
const OUT_CAP: usize = 16384;
const AUX_CAP: usize = 512;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut AUX_BUF: [u8; AUX_CAP] = [0; AUX_CAP];

static mut PXL_SHEET: pxl::PxlSheet = pxl::PxlSheet::new();
static mut CEDB_STORE: cedb::CeDbStore = cedb::CeDbStore::new();
static mut TOUCH_CAL: touch::TouchCalibration = touch::TouchCalibration::identity();
static mut NDIS_STATE: drivers::Ndis80211State = drivers::Ndis80211State::new();
static mut LAST_RTF_STATS: pword::RtfStats = pword::RtfStats {
    out_len: 0,
    paragraphs: 0,
    bold_toggles: 0,
    italic_toggles: 0,
    underline_toggles: 0,
    max_depth: 0,
};
static mut LAST_HTML_STATS: iesample::HtmlStats = iesample::HtmlStats {
    out_len: 0,
    tag_count: 0,
    link_count: 0,
    has_title: 0,
};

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
unsafe fn aux_slice_mut() -> &'static mut [u8] {
    unsafe { core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(AUX_BUF) as *mut u8, AUX_CAP) }
}

#[inline]
unsafe fn aux_slice(len: usize) -> &'static [u8] {
    let n = len.min(AUX_CAP);
    unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(AUX_BUF) as *const u8, n) }
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_apps_version() -> u32 {
    WINCE_APPS_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_apps_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_apps_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn wince_apps_aux_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(AUX_BUF) as *mut u8
}

// =========================================================================
// Pocket Word (pword / RichEdit 3.0 RTF)
// =========================================================================

#[unsafe(no_mangle)]
pub extern "C" fn pword_is_rtf(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    if pword::is_rtf_document(inp) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn pword_char_class(ch: u32) -> u32 {
    pword::RGB_CHAR_CLASS[(ch & 0xff) as usize] as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn pword_extract_rtf(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    let out = unsafe { out_slice_mut() };
    let stats = pword::extract_rtf_text(inp, out);
    unsafe {
        LAST_RTF_STATS = stats;
    }
    stats.out_len
}

#[unsafe(no_mangle)]
pub extern "C" fn pword_last_paragraphs() -> u32 {
    unsafe { LAST_RTF_STATS.paragraphs }
}

#[unsafe(no_mangle)]
pub extern "C" fn pword_last_bold_toggles() -> u32 {
    unsafe { LAST_RTF_STATS.bold_toggles }
}

#[unsafe(no_mangle)]
pub extern "C" fn pword_last_italic_toggles() -> u32 {
    unsafe { LAST_RTF_STATS.italic_toggles }
}

#[unsafe(no_mangle)]
pub extern "C" fn pword_last_max_depth() -> u32 {
    unsafe { LAST_RTF_STATS.max_depth }
}

// =========================================================================
// Pocket Excel (pxl)
// =========================================================================

#[unsafe(no_mangle)]
pub extern "C" fn pxl_clear() {
    unsafe { (*core::ptr::addr_of_mut!(PXL_SHEET)).clear() };
}

#[unsafe(no_mangle)]
pub extern "C" fn pxl_set_cell(row: u32, col: u32, val: f64) -> u32 {
    let ok = unsafe { (*core::ptr::addr_of_mut!(PXL_SHEET)).set(row as usize, col as usize, val) };
    if ok { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn pxl_get_cell(row: u32, col: u32) -> f64 {
    unsafe { (*core::ptr::addr_of!(PXL_SHEET)).get(row as usize, col as usize) }
}

#[unsafe(no_mangle)]
pub extern "C" fn pxl_load_csv(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    unsafe { pxl::load_csv(&mut *core::ptr::addr_of_mut!(PXL_SHEET), inp) }
}

#[unsafe(no_mangle)]
pub extern "C" fn pxl_eval_formula(in_len: u32) -> f64 {
    let inp = unsafe { in_slice(in_len as usize) };
    match unsafe { pxl::eval_formula(&*core::ptr::addr_of!(PXL_SHEET), inp) } {
        Some(v) => v,
        None => f64::NAN,
    }
}

// =========================================================================
// Pocket IE / IE7 (iesample)
// =========================================================================

/// Parses URL in IN_BUF[0..in_len]. Writes 18 bytes of UrlParts (little-endian u16s) to AUX_BUF.
/// Returns 1 on success, 0 on failure.
#[unsafe(no_mangle)]
pub extern "C" fn iesample_parse_url(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    let aux = unsafe { aux_slice_mut() };
    let Some(parts) = iesample::parse_url(inp) else {
        return 0;
    };
    let fields = [
        parts.scheme_off,
        parts.scheme_len,
        parts.host_off,
        parts.host_len,
        parts.port,
        parts.path_off,
        parts.path_len,
        parts.query_off,
        parts.query_len,
    ];
    let mut i = 0;
    while i < fields.len() {
        let bytes = fields[i].to_le_bytes();
        aux[i * 2] = bytes[0];
        aux[i * 2 + 1] = bytes[1];
        i += 1;
    }
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn iesample_html_to_text(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    let out = unsafe { out_slice_mut() };
    let stats = iesample::html_to_text(inp, out);
    unsafe {
        LAST_HTML_STATS = stats;
    }
    stats.out_len
}

#[unsafe(no_mangle)]
pub extern "C" fn iesample_last_tag_count() -> u32 {
    unsafe { LAST_HTML_STATS.tag_count }
}

#[unsafe(no_mangle)]
pub extern "C" fn iesample_last_link_count() -> u32 {
    unsafe { LAST_HTML_STATS.link_count }
}

// =========================================================================
// CEDB / ActiveSync
// =========================================================================

#[unsafe(no_mangle)]
pub extern "C" fn cedb_reset() {
    unsafe { (*core::ptr::addr_of_mut!(CEDB_STORE)).reset() };
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_create(db_type: u32, name_len: u32) -> i32 {
    let name = unsafe { aux_slice(name_len as usize) };
    unsafe { (*core::ptr::addr_of_mut!(CEDB_STORE)).create_db(db_type, name) }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_find_by_type(db_type: u32) -> i32 {
    unsafe { (*core::ptr::addr_of!(CEDB_STORE)).find_db_by_type(db_type) }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_delete(handle: u32) -> u32 {
    if unsafe { (*core::ptr::addr_of_mut!(CEDB_STORE)).delete_db(handle as usize) } {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_write_record(handle: u32, prop_type: u32, in_len: u32) -> u32 {
    let payload = unsafe { in_slice(in_len as usize) };
    unsafe {
        (*core::ptr::addr_of_mut!(CEDB_STORE)).write_record(handle as usize, prop_type as u16, payload)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_read_record(handle: u32, oid: u32) -> i32 {
    let out = unsafe { out_slice_mut() };
    unsafe { (*core::ptr::addr_of!(CEDB_STORE)).read_record(handle as usize, oid, out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_delete_record(handle: u32, oid: u32) -> u32 {
    if unsafe { (*core::ptr::addr_of_mut!(CEDB_STORE)).delete_record(handle as usize, oid) } {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_record_count(handle: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(CEDB_STORE)).record_count(handle as usize) }
}

#[unsafe(no_mangle)]
pub extern "C" fn cedb_seek(handle: u32, origin: u32, offset: i32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(CEDB_STORE)).seek(handle as usize, origin, offset) }
}

#[unsafe(no_mangle)]
pub extern "C" fn activesync_commit_delta(handle: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(CEDB_STORE)).activesync_commit_delta(handle as usize) }
}

#[unsafe(no_mangle)]
pub extern "C" fn activesync_dirty_count(handle: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(CEDB_STORE)).dirty_count(handle as usize) }
}

// =========================================================================
// Touch 5-point calibration matrix & gestures
// =========================================================================

/// Reads 5 screen (i32, i32) pairs and 5 raw (i32, i32) pairs from IN_BUF (80 bytes total, LE).
/// Returns 1 if calibration matrix solved cleanly, 0 if degenerate.
#[unsafe(no_mangle)]
pub extern "C" fn touch_set_calibration_5pt() -> u32 {
    let inp = unsafe { in_slice(80) };
    if inp.len() < 80 {
        return 0;
    }
    let read_i32 = |off: usize| -> i32 {
        i32::from_le_bytes([inp[off], inp[off + 1], inp[off + 2], inp[off + 3]])
    };
    let mut screen = [(0i32, 0i32); 5];
    let mut raw = [(0i32, 0i32); 5];
    let mut i = 0;
    while i < 5 {
        screen[i] = (read_i32(i * 8), read_i32(i * 8 + 4));
        raw[i] = (read_i32(40 + i * 8), read_i32(40 + i * 8 + 4));
        i += 1;
    }
    match touch::TouchCalibration::solve_5point(&screen, &raw) {
        Some(cal) => {
            unsafe {
                TOUCH_CAL = cal;
            }
            1
        }
        None => 0,
    }
}

/// Calibrates `(raw_x, raw_y)` using the active 5-point matrix and writes `(sx, sy)` LE i32 to AUX_BUF[0..8].
/// Returns packed `(sx as u16) | ((sy as u16) << 16)`.
#[unsafe(no_mangle)]
pub extern "C" fn touch_calibrate_point(raw_x: i32, raw_y: i32) -> u32 {
    let (sx, sy) = unsafe { (*core::ptr::addr_of!(TOUCH_CAL)).calibrate_point(raw_x, raw_y) };
    let aux = unsafe { aux_slice_mut() };
    aux[0..4].copy_from_slice(&sx.to_le_bytes());
    aux[4..8].copy_from_slice(&sy.to_le_bytes());
    ((sx as u16) as u32) | (((sy as u16) as u32) << 16)
}

#[unsafe(no_mangle)]
pub extern "C" fn touch_config_units_to_pixels(config_units: u32, dpi: u32) -> u32 {
    touch::config_units_to_pixels(config_units, dpi)
}

#[unsafe(no_mangle)]
pub extern "C" fn touch_pixels_to_config_units(pixels: u32, dpi: u32) -> u32 {
    touch::pixels_to_config_units(pixels, dpi)
}

#[unsafe(no_mangle)]
pub extern "C" fn touch_classify_gesture(
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    threshold: i32,
) -> u32 {
    touch::classify_gesture(x0, y0, x1, y1, threshold)
}

// =========================================================================
// USB/BTH HID & NDIS / 802.11 driver helpers
// =========================================================================

/// Parses a HID packet in IN_BUF[0..in_len].
/// Returns packed `report_type | (report_id << 8) | (payload_len << 16) | (1 << 24)`, or 0 on error.
#[unsafe(no_mangle)]
pub extern "C" fn hid_parse_packet(in_len: u32, has_report_id: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    let Some(info) = drivers::hid_parse_packet(inp, has_report_id != 0) else {
        return 0;
    };
    (info.report_type as u32)
        | ((info.report_id as u32) << 8)
        | ((info.payload_len as u32) << 16)
        | (1 << 24)
}

#[unsafe(no_mangle)]
pub extern "C" fn hid_decode_boot_kbd(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    drivers::hid_decode_boot_kbd(inp)
}

#[unsafe(no_mangle)]
pub extern "C" fn hid_decode_boot_mouse(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    drivers::hid_decode_boot_mouse(inp)
}

#[unsafe(no_mangle)]
pub extern "C" fn ndis_ipv4_checksum(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    drivers::ipv4_checksum(inp) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ndis_eth_ethertype(in_len: u32) -> u32 {
    let inp = unsafe { in_slice(in_len as usize) };
    drivers::eth_ethertype(inp) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ndis_oid_query_u32(oid: u32) -> i32 {
    unsafe { (*core::ptr::addr_of!(NDIS_STATE)).query_u32(oid) }
}

#[unsafe(no_mangle)]
pub extern "C" fn ndis_oid_set_u32(oid: u32, val: i32) -> u32 {
    if unsafe { (*core::ptr::addr_of_mut!(NDIS_STATE)).set_u32(oid, val) } {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ndis_check_rssi_trigger(prev_rssi: i32, new_rssi: i32) -> u32 {
    if unsafe { (*core::ptr::addr_of!(NDIS_STATE)).check_rssi_trigger(prev_rssi, new_rssi) } {
        1
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pword_rtf_extraction() {
        let doc = br"{\rtf1\ansi{\fonttbl{\f0 Arial;}}\b Hello\b0  \i World\i0\par Second\'21}";
        assert!(pword::is_rtf_document(doc));
        let mut out = [0u8; 256];
        let stats = pword::extract_rtf_text(doc, &mut out);
        assert_eq!(&out[..stats.out_len as usize], b"Hello World\nSecond!");
        assert_eq!(stats.paragraphs, 1);
        assert_eq!(stats.bold_toggles, 1);
        assert_eq!(stats.italic_toggles, 1);
        assert!(stats.max_depth >= 3);
        assert_eq!(pword::RGB_CHAR_CLASS[b'A' as usize], pword::F_HX | pword::F_UC);
        assert_eq!(pword::RGB_CHAR_CLASS[b'0' as usize], pword::F_HX | pword::F_DG);
    }

    #[test]
    fn pxl_csv_and_formulas() {
        let mut sheet = pxl::PxlSheet::new();
        let loaded = pxl::load_csv(&mut sheet, b"10,20,30\n40,50,60\n");
        assert_eq!(loaded, 6);
        assert_eq!(pxl::eval_formula(&sheet, b"=SUM(A1:C2)"), Some(210.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=AVG(A1:C2)"), Some(35.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=MIN(A1:C2)"), Some(10.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=MAX(A1:C2)"), Some(60.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=COUNT(A1:C2)"), Some(6.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=(A1+B2)*2"), Some(120.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=IF(B1-10,1,0)"), Some(1.0));
        assert_eq!(pxl::eval_formula(&sheet, b"=IF(A1-10,1,0)"), Some(0.0));
    }

    #[test]
    fn iesample_url_and_html() {
        let url = b"https://ce.example.com:8443/docs/index.html?v=7#top";
        let parts = iesample::parse_url(url).expect("parse url");
        assert_eq!(
            &url[parts.scheme_off as usize..(parts.scheme_off + parts.scheme_len) as usize],
            b"https"
        );
        assert_eq!(
            &url[parts.host_off as usize..(parts.host_off + parts.host_len) as usize],
            b"ce.example.com"
        );
        assert_eq!(parts.port, 8443);
        assert_eq!(
            &url[parts.path_off as usize..(parts.path_off + parts.path_len) as usize],
            b"/docs/index.html"
        );
        assert_eq!(
            &url[parts.query_off as usize..(parts.query_off + parts.query_len) as usize],
            b"v=7"
        );

        let html = b"<html><head><title>Hi</title><style>body{}</style></head><body><script>bad()</script><p>A &amp; B</p><a href=\"/x\">Link</a></body></html>";
        let mut out = [0u8; 256];
        let stats = iesample::html_to_text(html, &mut out);
        let text = core::str::from_utf8(&out[..stats.out_len as usize]).unwrap();
        assert!(text.contains("A & B"));
        assert!(!text.contains("bad()"));
        assert_eq!(stats.link_count, 1);
        assert_eq!(stats.has_title, 1);
    }

    #[test]
    fn cedb_and_activesync() {
        let mut store = cedb::CeDbStore::new();
        let h = store.create_db(cedb::DB_DBASE_TYPE_TEST, b"Contacts");
        assert!(h >= 0);
        assert_eq!(store.find_db_by_type(cedb::DB_DBASE_TYPE_TEST), h);
        let oid = store.write_record(h as usize, cedb::CEVT_LPWSTR, b"Alice");
        assert_eq!(oid, 1);
        assert_eq!(store.record_count(h as usize), 1);
        assert_eq!(store.dirty_count(h as usize), 1);
        let mut buf = [0u8; 32];
        let n = store.read_record(h as usize, oid, &mut buf);
        assert_eq!(&buf[..n as usize], b"Alice");
        let digest = store.activesync_commit_delta(h as usize);
        assert_ne!(digest, 0);
        assert_eq!(store.dirty_count(h as usize), 0);
        assert!(store.delete_record(h as usize, oid));
        assert_eq!(store.record_count(h as usize), 0);
    }

    #[test]
    fn touch_5pt_calibration_and_gestures() {
        let screen = [(160, 120), (32, 24), (288, 24), (288, 216), (32, 216)];
        // Affine transform: raw = 10 * screen + (100, 200)
        let raw = screen.map(|(x, y)| (x * 10 + 100, y * 10 + 200));
        let cal = touch::TouchCalibration::solve_5point(&screen, &raw).expect("solve");
        assert_eq!(cal.calibrate_point(1700, 1400), (160, 120));
        assert_eq!(cal.calibrate_point(420, 440), (32, 24));
        assert_eq!(touch::config_units_to_pixels(1000, 96), 96);
        assert_eq!(touch::pixels_to_config_units(96, 96), 1000);
        assert_eq!(touch::classify_gesture(10, 10, 12, 12, 24), touch::GESTURE_TAP);
        assert_eq!(touch::classify_gesture(10, 10, 80, 12, 24), touch::GESTURE_SWIPE_RIGHT);
        assert_eq!(touch::classify_gesture(10, 80, 12, 10, 24), touch::GESTURE_SWIPE_UP);
    }

    #[test]
    fn hid_and_ndis_helpers() {
        let pkt = [0xa1, 0x02, 0x11, 0x22, 0x33];
        let info = drivers::hid_parse_packet(&pkt, true).expect("hid");
        assert_eq!(info.report_type, 1);
        assert_eq!(info.report_id, 2);
        assert_eq!(info.payload_len, 3);

        let kbd = [0x02, 0x00, 0x04, 0x05, 0x00, 0x00, 0x00, 0x00];
        let packed = drivers::hid_decode_boot_kbd(&kbd);
        assert_eq!(packed & 0xff, 0x02);
        assert_eq!((packed >> 8) & 0xff, 0x04);
        assert_eq!((packed >> 16) & 0xff, 2);

        let mouse = [0x01, 0x05, 0xfb, 0x01];
        let mp = drivers::hid_decode_boot_mouse(&mouse);
        assert_eq!(mp & 0xff, 0x01);
        assert_eq!(((mp >> 8) & 0xff) as i8, 5);
        assert_eq!(((mp >> 16) & 0xff) as i8, -5);
        assert_eq!(((mp >> 24) & 0xff) as i8, 1);

        let frame = [0u8; 12].into_iter().chain([0x08, 0x00]).collect::<Vec<u8>>();
        assert_eq!(drivers::eth_ethertype(&frame), 0x0800);

        let mut ip = [
            0x45, 0x00, 0x00, 0x73, 0x00, 0x00, 0x40, 0x00, 0x40, 0x11, 0x00, 0x00, 0xc0, 0xa8,
            0x00, 0x01, 0xc0, 0xa8, 0x00, 0xc7,
        ];
        let csum = drivers::ipv4_checksum(&ip);
        ip[10..12].copy_from_slice(&csum.to_be_bytes());
        assert_eq!(drivers::ipv4_checksum(&ip), 0);

        let mut ndis = drivers::Ndis80211State::new();
        assert!(ndis.set_u32(drivers::OID_802_11_RSSI_TRIGGER, -70));
        assert_eq!(ndis.query_u32(drivers::OID_802_11_RSSI_TRIGGER), -70);
        assert!(ndis.check_rssi_trigger(-60, -72));
        assert!(!ndis.check_rssi_trigger(-60, -65));
    }
}
