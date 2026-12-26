//! Standalone zero-import WASM crate bundling Windows 3.1 drivers and SDK cores
//! grounded in `/home/dev/src/NT3.1/WIN31/`:
//! - `lz`: `CORE/LZ/LZEXPAND` SZDD (`SZDD\x88\xF0\x27\x33`) and KWAJ decompressor
//! - `audio`: `SONIC/MMSYSTEM` WAV/RIFF parser, PCM helpers, `SONIC/SNDBLST2` DSP state
//! - `cursor`: `DRIVERS/DISPLAY` + `DRIVERS/MOUSE` 32x32 1bpp AND/XOR -> RGBA decoder, clip rect, suppression
//! - `keyboard`: `DRIVERS/KEYBOARD` XT Set 1 scancode -> Win3.1 `VK_*` + modifier state
//! - `sdk`: `SDK/VER` `VS_FIXEDFILEINFO` parser + `SDK/COMMDLG` wildcard/filter matcher

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod audio;
pub mod cursor;
pub mod keyboard;
pub mod lz;
pub mod sdk;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN31_DRIVERS_VERSION: u32 = 1;

const IN_CAP: usize = 8192;
const OUT_CAP: usize = 16384;
const AUX_CAP: usize = 512;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut AUX_BUF: [u8; AUX_CAP] = [0; AUX_CAP];
static mut LZ_RING: [u8; lz::MAX_RING_BUF_LEN] = [0; lz::MAX_RING_BUF_LEN];
static mut WAV_INFO: audio::WavInfo = audio::WavInfo {
    audio_format: 0,
    channels: 0,
    sample_rate: 0,
    byte_rate: 0,
    block_align: 0,
    bits_per_sample: 0,
    data_offset: 0,
    data_len: 0,
};
static mut SB_DSP: audio::SbDspState = audio::SbDspState::new();
static mut CURSOR_SUPP: cursor::CursorSuppressionState = cursor::CursorSuppressionState::new();
static mut KBD_STATE: keyboard::KeyboardState = keyboard::KeyboardState::new();
static mut FIXED_INFO: sdk::FixedFileInfo = sdk::FixedFileInfo {
    signature: 0,
    struc_version: 0,
    file_version_ms: 0,
    file_version_ls: 0,
    product_version_ms: 0,
    product_version_ls: 0,
    file_flags_mask: 0,
    file_flags: 0,
    file_os: 0,
    file_type: 0,
    file_subtype: 0,
    file_date_ms: 0,
    file_date_ls: 0,
};

#[unsafe(no_mangle)]
pub extern "C" fn win31_drivers_version() -> u32 {
    WIN31_DRIVERS_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_drivers_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_drivers_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_drivers_aux_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(AUX_BUF) as *mut u8
}

// --- CORE/LZ (SZDD + KWAJ) ---

#[unsafe(no_mangle)]
pub extern "C" fn lz_is_szdd(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { lz::is_szdd(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn lz_is_kwaj(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { lz::is_kwaj(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn lz_szdd_uncomp_size(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { lz::szdd_uncomp_size(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn lz_szdd_missing_char(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { lz::szdd_missing_char(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn lz_szdd_decompress(in_len: u32) -> i32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let input = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let ring = &mut *core::ptr::addr_of_mut!(LZ_RING);
        lz::szdd_decompress(input, out, ring)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn lz_kwaj_header_size(len: u32) -> i32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        match lz::parse_kwaj_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]) {
            Some(hdr) => hdr.data_offset as i32,
            None => -1,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn lz_kwaj_decompress(in_len: u32) -> i32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let input = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let ring = &mut *core::ptr::addr_of_mut!(LZ_RING);
        lz::kwaj_decompress(input, out, ring)
    }
}

// --- SONIC/MMSYSTEM + SNDBLST2 ---

#[unsafe(no_mangle)]
pub extern "C" fn wav_parse_header(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        match audio::parse_wav_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]) {
            Some(info) => {
                WAV_INFO = info;
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wav_data_offset() -> u32 {
    unsafe { WAV_INFO.data_offset }
}

#[unsafe(no_mangle)]
pub extern "C" fn wav_data_len() -> u32 {
    unsafe { WAV_INFO.data_len }
}

#[unsafe(no_mangle)]
pub extern "C" fn wav_sample_rate() -> u32 {
    unsafe { WAV_INFO.sample_rate }
}

#[unsafe(no_mangle)]
pub extern "C" fn wav_channels() -> u32 {
    unsafe { WAV_INFO.channels as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn wav_bits_per_sample() -> u32 {
    unsafe { WAV_INFO.bits_per_sample as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn pcm_u8_to_s16(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let src = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let dst = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        audio::pcm_u8_to_s16_le(src, dst) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pcm_mono_to_stereo_s16(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let src = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let dst = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        audio::pcm_mono_to_stereo_s16_le(src, dst) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sb_dsp_reset() {
    unsafe {
        let dsp = &mut *core::ptr::addr_of_mut!(SB_DSP);
        dsp.reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sb_dsp_write(val: u32) {
    unsafe {
        let dsp = &mut *core::ptr::addr_of_mut!(SB_DSP);
        dsp.write_cmd(val as u8);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sb_dsp_read() -> i32 {
    unsafe {
        let dsp = &mut *core::ptr::addr_of_mut!(SB_DSP);
        dsp.read_data()
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sb_dsp_state() -> u32 {
    unsafe { (&*core::ptr::addr_of!(SB_DSP)).packed_flags() }
}

// --- DRIVERS/DISPLAY + DRIVERS/MOUSE ---

/// Decodes 256-byte 32x32 1bpp AND+XOR mask from `IN_BUF` into 4096-byte RGBA in `OUT_BUF`.
/// Returns 4096 on success, 0 on insufficient input length.
#[unsafe(no_mangle)]
pub extern "C" fn cursor_decode_1bpp(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let input = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        if cursor::decode_cursor_1bpp_to_rgba(input, out) {
            cursor::CUR_RGBA_BYTES as u32
        } else {
            0
        }
    }
}

/// Writes `[x, y, w, h]` as four little-endian `i32` values into `OUT_BUF[0..16]`.
/// Returns `(w as u32) | ((h as u32) << 16)`.
#[unsafe(no_mangle)]
pub extern "C" fn cursor_clip_rect(
    cx: i32,
    cy: i32,
    hot_x: i32,
    hot_y: i32,
    screen_w: i32,
    screen_h: i32,
) -> u32 {
    let r = cursor::cursor_clip_rect(cx, cy, hot_x, hot_y, screen_w, screen_h);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        out[0..4].copy_from_slice(&r.x.to_le_bytes());
        out[4..8].copy_from_slice(&r.y.to_le_bytes());
        out[8..12].copy_from_slice(&r.w.to_le_bytes());
        out[12..16].copy_from_slice(&r.h.to_le_bytes());
    }
    ((r.w as u16) as u32) | (((r.h as u16) as u32) << 16)
}

#[unsafe(no_mangle)]
pub extern "C" fn cursor_set_suppressed(suppressed: u32) {
    unsafe {
        let st = &mut *core::ptr::addr_of_mut!(CURSOR_SUPP);
        st.set_host_dom_active(suppressed != 0);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cursor_is_suppressed() -> u32 {
    unsafe { (&*core::ptr::addr_of!(CURSOR_SUPP)).host_dom_active as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn cursor_set_guest_visible(visible: u32) {
    unsafe {
        let st = &mut *core::ptr::addr_of_mut!(CURSOR_SUPP);
        st.set_guest_visible(visible != 0);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cursor_should_draw_guest() -> u32 {
    unsafe { (&*core::ptr::addr_of!(CURSOR_SUPP)).should_draw_guest() as u32 }
}

// --- DRIVERS/KEYBOARD ---

#[unsafe(no_mangle)]
pub extern "C" fn kbd_reset() {
    unsafe {
        let st = &mut *core::ptr::addr_of_mut!(KBD_STATE);
        st.reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn kbd_scancode_to_vk(scancode: u32, extended: u32) -> u32 {
    keyboard::scancode_to_vk(scancode as u8, extended != 0) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn kbd_process_scancode(raw: u32) -> u32 {
    unsafe {
        let st = &mut *core::ptr::addr_of_mut!(KBD_STATE);
        st.process_scancode(raw as u8)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn kbd_modifiers() -> u32 {
    unsafe { (&*core::ptr::addr_of!(KBD_STATE)).modifiers as u32 }
}

// --- SDK/VER + SDK/COMMDLG ---

#[unsafe(no_mangle)]
pub extern "C" fn ver_find_fixed_file_info(len: u32) -> i32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { sdk::find_fixed_file_info(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

/// Parses `VS_FIXEDFILEINFO` from `IN_BUF[offset..len]`.
/// Returns 1 on success and writes `file_version_ms`..`file_subtype` into `OUT_BUF[0..52]`.
#[unsafe(no_mangle)]
pub extern "C" fn ver_parse_fixed_file_info(offset: u32, len: u32) -> u32 {
    let end = (len as usize).min(IN_CAP);
    let start = (offset as usize).min(end);
    unsafe {
        let slice = &(&*core::ptr::addr_of!(IN_BUF))[start..end];
        match sdk::parse_fixed_file_info(slice) {
            Some(info) => {
                FIXED_INFO = info;
                let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
                out[0..4].copy_from_slice(&info.signature.to_le_bytes());
                out[4..8].copy_from_slice(&info.struc_version.to_le_bytes());
                out[8..12].copy_from_slice(&info.file_version_ms.to_le_bytes());
                out[12..16].copy_from_slice(&info.file_version_ls.to_le_bytes());
                out[16..20].copy_from_slice(&info.product_version_ms.to_le_bytes());
                out[20..24].copy_from_slice(&info.product_version_ls.to_le_bytes());
                out[24..28].copy_from_slice(&info.file_flags_mask.to_le_bytes());
                out[28..32].copy_from_slice(&info.file_flags.to_le_bytes());
                out[32..36].copy_from_slice(&info.file_os.to_le_bytes());
                out[36..40].copy_from_slice(&info.file_type.to_le_bytes());
                out[40..44].copy_from_slice(&info.file_subtype.to_le_bytes());
                out[44..48].copy_from_slice(&info.file_date_ms.to_le_bytes());
                out[48..52].copy_from_slice(&info.file_date_ls.to_le_bytes());
                1
            }
            None => 0,
        }
    }
}

/// Matches pattern in `AUX_BUF[0..pat_len]` against filename in `IN_BUF[0..name_len]`.
#[unsafe(no_mangle)]
pub extern "C" fn commdlg_match_pattern(pat_len: u32, name_len: u32) -> u32 {
    let pn = (pat_len as usize).min(AUX_CAP);
    let nn = (name_len as usize).min(IN_CAP);
    unsafe {
        let pat = &(&*core::ptr::addr_of!(AUX_BUF))[..pn];
        let name = &(&*core::ptr::addr_of!(IN_BUF))[..nn];
        sdk::match_pattern(pat, name) as u32
    }
}

/// Matches semicolon-separated filter list in `AUX_BUF[0..filter_len]` against `IN_BUF[0..name_len]`.
#[unsafe(no_mangle)]
pub extern "C" fn commdlg_match_filter_list(filter_len: u32, name_len: u32) -> u32 {
    let fn_ = (filter_len as usize).min(AUX_CAP);
    let nn = (name_len as usize).min(IN_CAP);
    unsafe {
        let filters = &(&*core::ptr::addr_of!(AUX_BUF))[..fn_];
        let name = &(&*core::ptr::addr_of!(IN_BUF))[..nn];
        sdk::match_filter_list(filters, name) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn szdd_decompress_literals_and_match() {
        // Header + literals "ABC" + backreference to ring[0x0FF0] len 3 -> "ABCABC"
        let mut src = [0u8; 20];
        src[..8].copy_from_slice(&lz::SZDD_MAGIC);
        src[8] = b'A';
        src[9] = b'e';
        src[10..14].copy_from_slice(&6u32.to_le_bytes());
        // flag byte: bits 0,1,2 = literal, bit 3 = match
        src[14] = 0b0000_0111;
        src[15] = b'A';
        src[16] = b'B';
        src[17] = b'C';
        // match pos = 0x0FF0, len = 3 -> (len - 3) = 0
        src[18] = 0xF0;
        src[19] = 0xF0;

        let mut out = [0u8; 16];
        let mut ring = [0u8; lz::MAX_RING_BUF_LEN];
        assert!(lz::is_szdd(&src));
        assert_eq!(lz::szdd_missing_char(&src), b'e');
        assert_eq!(lz::szdd_uncomp_size(&src), 6);
        let written = lz::szdd_decompress(&src, &mut out, &mut ring);
        assert_eq!(written, 6);
        assert_eq!(&out[..6], b"ABCABC");
    }

    #[test]
    fn kwaj_decompress_stored_and_xor() {
        let mut stored = [0u8; 18];
        stored[..8].copy_from_slice(&lz::KWAJ_MAGIC);
        stored[8..10].copy_from_slice(&0u16.to_le_bytes());
        stored[10..12].copy_from_slice(&14u16.to_le_bytes());
        stored[12..14].copy_from_slice(&0u16.to_le_bytes());
        stored[14..18].copy_from_slice(b"WIN!");

        let mut out = [0u8; 8];
        let mut ring = [0u8; lz::MAX_RING_BUF_LEN];
        assert!(lz::is_kwaj(&stored));
        assert_eq!(lz::kwaj_decompress(&stored, &mut out, &mut ring), 4);
        assert_eq!(&out[..4], b"WIN!");

        let mut xored = stored;
        xored[8..10].copy_from_slice(&1u16.to_le_bytes());
        for b in &mut xored[14..18] {
            *b ^= 0xFF;
        }
        assert_eq!(lz::kwaj_decompress(&xored, &mut out, &mut ring), 4);
        assert_eq!(&out[..4], b"WIN!");
    }

    #[test]
    fn wav_parse_pcm_and_sb_dsp() {
        let mut wav = [0u8; 48];
        wav[0..4].copy_from_slice(b"RIFF");
        wav[4..8].copy_from_slice(&40u32.to_le_bytes());
        wav[8..12].copy_from_slice(b"WAVE");
        wav[12..16].copy_from_slice(b"fmt ");
        wav[16..20].copy_from_slice(&16u32.to_le_bytes());
        wav[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
        wav[22..24].copy_from_slice(&1u16.to_le_bytes()); // mono
        wav[24..28].copy_from_slice(&11025u32.to_le_bytes());
        wav[28..32].copy_from_slice(&11025u32.to_le_bytes());
        wav[32..34].copy_from_slice(&1u16.to_le_bytes());
        wav[34..36].copy_from_slice(&8u16.to_le_bytes());
        wav[36..40].copy_from_slice(b"data");
        wav[40..44].copy_from_slice(&4u32.to_le_bytes());
        wav[44..48].copy_from_slice(&[0x00, 0x80, 0xFF, 0x80]);

        let info = audio::parse_wav_header(&wav).expect("valid wav");
        assert_eq!(info.channels, 1);
        assert_eq!(info.sample_rate, 11025);
        assert_eq!(info.bits_per_sample, 8);
        assert_eq!(info.data_offset, 44);
        assert_eq!(info.data_len, 4);

        let mut s16 = [0u8; 8];
        assert_eq!(audio::pcm_u8_to_s16_le(&wav[44..48], &mut s16), 8);
        assert_eq!(i16::from_le_bytes([s16[0], s16[1]]), -32768);
        assert_eq!(i16::from_le_bytes([s16[2], s16[3]]), 0);

        let mut stereo = [0u8; 16];
        assert_eq!(audio::pcm_mono_to_stereo_s16_le(&s16, &mut stereo), 16);
        assert_eq!(&stereo[0..2], &stereo[2..4]);

        let mut dsp = audio::SbDspState::new();
        dsp.reset();
        assert_eq!(dsp.read_data(), 0xAA);
        dsp.write_cmd(0xE1);
        assert_eq!(dsp.read_data(), 0x02);
        assert_eq!(dsp.read_data(), 0x00);
        dsp.write_cmd(0xD1);
        assert!(dsp.speaker_on);
        dsp.write_cmd(0x14);
        dsp.write_cmd(0xFF);
        dsp.write_cmd(0x00);
        assert!(dsp.dma_active);
        assert_eq!(dsp.dma_length, 256);
    }

    #[test]
    fn cursor_decode_clip_and_suppress() {
        let mut mask = [0xFFu8; cursor::CUR_MASK_BYTES]; // all AND=1
        mask[cursor::CUR_PLANE_BYTES..].fill(0); // all XOR=0 (transparent)
        // Pixel (0, 0): AND=0, XOR=0 -> black opaque
        mask[0] = 0x7F;
        // Pixel (1, 0): AND=0, XOR=1 -> white opaque
        mask[0] = 0x3F;
        mask[cursor::CUR_PLANE_BYTES] = 0x40;
        // Pixel (2, 0): AND=1, XOR=1 -> invert marker
        mask[cursor::CUR_PLANE_BYTES] |= 0x20;

        let mut rgba = [0u8; cursor::CUR_RGBA_BYTES];
        assert!(cursor::decode_cursor_1bpp_to_rgba(&mask, &mut rgba));
        assert_eq!(&rgba[0..4], &[0, 0, 0, 255]);
        assert_eq!(&rgba[4..8], &[255, 255, 255, 255]);
        assert_eq!(&rgba[8..12], &[255, 255, 255, 128]);
        assert_eq!(&rgba[12..16], &[0, 0, 0, 0]);

        let rect = cursor::cursor_clip_rect(5, 5, 10, 10, 640, 480);
        assert_eq!(rect, cursor::ClipRect { x: 0, y: 0, w: 27, h: 27 });

        let mut supp = cursor::CursorSuppressionState::new();
        assert!(supp.should_draw_guest());
        supp.set_host_dom_active(true);
        assert!(!supp.should_draw_guest());
    }

    #[test]
    fn keyboard_scancode_translation() {
        let mut kbd = keyboard::KeyboardState::new();
        let down_shift = kbd.process_scancode(0x2A);
        assert_eq!(down_shift & 0xFF, keyboard::VK_SHIFT as u32);
        assert_ne!(kbd.modifiers & keyboard::MOD_SHIFT, 0);

        let down_a = kbd.process_scancode(0x1E);
        assert_eq!(down_a & 0xFF, b'A' as u32);
        assert_eq!((down_a >> 8) & 1, 0);

        assert_eq!(kbd.process_scancode(0xE0), 0);
        let up_arrow = kbd.process_scancode(0x48);
        assert_eq!(up_arrow & 0xFF, keyboard::VK_UP as u32);

        let up_shift = kbd.process_scancode(0xAA);
        assert_eq!((up_shift >> 8) & 1, 1);
        assert_eq!(kbd.modifiers & keyboard::MOD_SHIFT, 0);
    }

    #[test]
    fn ver_and_commdlg_helpers() {
        let mut buf = [0u8; 64];
        buf[8..12].copy_from_slice(&sdk::VS_FFI_SIGNATURE.to_le_bytes());
        buf[12..16].copy_from_slice(&0x0001_0000u32.to_le_bytes());
        buf[16..20].copy_from_slice(&0x0003_000Au32.to_le_bytes());
        buf[20..24].copy_from_slice(&0x0000_0000u32.to_le_bytes());

        let off = sdk::find_fixed_file_info(&buf);
        assert_eq!(off, 8);
        let info = sdk::parse_fixed_file_info(&buf[off as usize..]).expect("valid fixed info");
        assert_eq!(info.file_version_ms, 0x0003_000A);

        assert!(sdk::match_pattern(b"*.TXT", b"readme.txt"));
        assert!(sdk::match_pattern(b"WIN?.INI", b"win3.ini"));
        assert!(!sdk::match_pattern(b"*.BMP", b"readme.txt"));
        assert!(sdk::match_filter_list(b"*.TXT; *.INI; *.BAT", b"SYSTEM.INI"));
        assert!(!sdk::match_filter_list(b"*.TXT; *.INI", b"PROGMAN.EXE"));
    }
}
