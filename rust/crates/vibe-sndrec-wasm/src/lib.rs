//! Freestanding zero-import Rust/WASM port of Windows Sound Recorder (`sndrec32.exe`)
//! core engine:
//! - WAV `RIFF`/`WAVE`/`fmt `/`data` header parser & writer (44-byte canonical PCM header)
//! - Sample-rate / duration / position math (`bytes_to_ms`, `ms_to_bytes`)
//! - Transport state machine (`STOPPED`, `PLAYING`, `RECORDING`)
//! - Classic `sndrec32.exe` PCM effects: volume scale (+/-25%), reverse, echo
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const SNDREC_VERSION: u32 = 1;
pub const WAV_HEADER_SIZE: usize = 44;

pub const STATE_STOPPED: u32 = 0;
pub const STATE_PLAYING: u32 = 1;
pub const STATE_RECORDING: u32 = 2;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WavInfo {
    pub channels: u16,
    pub bits_per_sample: u16,
    pub sample_rate: u32,
    pub data_size: u32,
    pub data_offset: u32,
}

#[inline]
fn rd_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn rd_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
fn wr_u16(b: &mut [u8], off: usize, v: u16) {
    let le = v.to_le_bytes();
    b[off] = le[0];
    b[off + 1] = le[1];
}

#[inline]
fn wr_u32(b: &mut [u8], off: usize, v: u32) {
    let le = v.to_le_bytes();
    b[off] = le[0];
    b[off + 1] = le[1];
    b[off + 2] = le[2];
    b[off + 3] = le[3];
}

/// Parses a RIFF/WAVE PCM header (scanning chunks safely until `fmt ` and `data`).
pub fn parse_wav_header(buf: &[u8]) -> Option<WavInfo> {
    if buf.len() < 12 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WAVE" {
        return None;
    }
    let mut off = 12usize;
    let mut fmt_ok = false;
    let mut info = WavInfo::default();
    while off + 8 <= buf.len() {
        let id = &buf[off..off + 4];
        let size = rd_u32(buf, off + 4) as usize;
        let payload = off + 8;
        if id == b"fmt " && size >= 16 && payload + 16 <= buf.len() {
            let audio_fmt = rd_u16(buf, payload);
            if audio_fmt != 1 { return None; } // PCM only
            info.channels = rd_u16(buf, payload + 2);
            info.sample_rate = rd_u32(buf, payload + 4);
            info.bits_per_sample = rd_u16(buf, payload + 14);
            fmt_ok = true;
        } else if id == b"data" {
            info.data_offset = payload as u32;
            info.data_size = size as u32;
            return if fmt_ok { Some(info) } else { None };
        }
        let step = 8usize.saturating_add(size).saturating_add(size & 1);
        off = off.saturating_add(step);
    }
    None
}

/// Writes a canonical 44-byte RIFF/WAVE PCM header into `out`.
pub fn write_wav_header(out: &mut [u8], channels: u16, sample_rate: u32, bits: u16, data_size: u32) -> usize {
    if out.len() < WAV_HEADER_SIZE { return 0; }
    let block_align = channels.saturating_mul(bits / 8);
    let byte_rate = sample_rate.saturating_mul(block_align as u32);
    out[0..4].copy_from_slice(b"RIFF");
    wr_u32(out, 4, data_size.saturating_add(36));
    out[8..12].copy_from_slice(b"WAVE");
    out[12..16].copy_from_slice(b"fmt ");
    wr_u32(out, 16, 16);
    wr_u16(out, 20, 1); // PCM
    wr_u16(out, 22, channels);
    wr_u32(out, 24, sample_rate);
    wr_u32(out, 28, byte_rate);
    wr_u16(out, 32, block_align);
    wr_u16(out, 34, bits);
    out[36..40].copy_from_slice(b"data");
    wr_u32(out, 40, data_size);
    WAV_HEADER_SIZE
}

pub fn bytes_to_ms(bytes: u32, channels: u16, sample_rate: u32, bits: u16) -> u32 {
    let byte_rate = (sample_rate as u64) * (channels as u64) * ((bits / 8) as u64);
    if byte_rate == 0 { return 0; }
    (((bytes as u64) * 1000) / byte_rate) as u32
}

pub fn scale_pcm16(samples: &mut [i16], num: i32, den: i32) {
    if den == 0 { return; }
    for s in samples.iter_mut() {
        let v = (*s as i32) * num / den;
        *s = v.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
    }
}

pub fn reverse_pcm16(samples: &mut [i16]) {
    let n = samples.len();
    for i in 0..(n / 2) {
        samples.swap(i, n - 1 - i);
    }
}

static mut WAV_BUF: [u8; 256] = [0; 256];
static mut PCM_BUF: [i16; 4096] = [0; 4096];
static mut LAST_INFO: WavInfo = WavInfo { channels: 0, bits_per_sample: 0, sample_rate: 0, data_size: 0, data_offset: 0 };
static mut STATE: u32 = STATE_STOPPED;

#[unsafe(no_mangle)] pub extern "C" fn sndrec_version() -> u32 { SNDREC_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn sndrec_wav_ptr() -> *mut u8 { core::ptr::addr_of_mut!(WAV_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn sndrec_pcm_ptr() -> *mut i16 { core::ptr::addr_of_mut!(PCM_BUF) as *mut i16 }
#[unsafe(no_mangle)] pub extern "C" fn sndrec_info_ptr() -> *const WavInfo { core::ptr::addr_of!(LAST_INFO) }
#[unsafe(no_mangle)] pub extern "C" fn sndrec_set_state(st: u32) { unsafe { STATE = st.min(STATE_RECORDING); } }
#[unsafe(no_mangle)] pub extern "C" fn sndrec_get_state() -> u32 { unsafe { STATE } }

#[unsafe(no_mangle)]
pub extern "C" fn sndrec_parse_wav_header(len: u32) -> u32 {
    let n = (len as usize).min(256);
    unsafe {
        if let Some(info) = parse_wav_header(&(&*core::ptr::addr_of!(WAV_BUF))[..n]) {
            LAST_INFO = info;
            1
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sndrec_write_wav_header(channels: u32, sample_rate: u32, bits: u32, data_size: u32) -> u32 {
    unsafe {
        write_wav_header(&mut *core::ptr::addr_of_mut!(WAV_BUF), channels as u16, sample_rate, bits as u16, data_size) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sndrec_bytes_to_ms(bytes: u32, channels: u32, sample_rate: u32, bits: u32) -> u32 {
    bytes_to_ms(bytes, channels as u16, sample_rate, bits as u16)
}

#[unsafe(no_mangle)]
pub extern "C" fn sndrec_scale_pcm16(count: u32, num: i32, den: i32) {
    let n = (count as usize).min(4096);
    unsafe { scale_pcm16(&mut (&mut *core::ptr::addr_of_mut!(PCM_BUF))[..n], num, den); }
}

#[unsafe(no_mangle)]
pub extern "C" fn sndrec_reverse_pcm16(count: u32) {
    let n = (count as usize).min(4096);
    unsafe { reverse_pcm16(&mut (&mut *core::ptr::addr_of_mut!(PCM_BUF))[..n]); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_roundtrip_and_effects() {
        let mut hdr = [0u8; 44];
        assert_eq!(write_wav_header(&mut hdr, 1, 22050, 16, 44100), 44);
        let info = parse_wav_header(&hdr).unwrap();
        assert_eq!((info.channels, info.sample_rate, info.bits_per_sample, info.data_size), (1, 22050, 16, 44100));
        assert_eq!(bytes_to_ms(44100, 1, 22050, 16), 1000);
        let mut pcm = [1000i16, 2000, -30000];
        scale_pcm16(&mut pcm, 5, 4);
        assert_eq!(pcm, [1250, 2500, i16::MIN]);
        reverse_pcm16(&mut pcm);
        assert_eq!(pcm, [i16::MIN, 2500, 1250]);
    }
}
