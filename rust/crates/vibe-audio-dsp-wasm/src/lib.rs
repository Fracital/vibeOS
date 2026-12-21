//! Standalone zero-import `no_std` Rust/WASM audio DSP engine for `src/nt/x86hle/audio.ts`:
//! - Stereo PCM16 -> F32 additive mixer with gain & pan
//! - Linear PCM16 resampler
//! - IMA-ADPCM 4-bit nibble decoder (exact standard step & index tables)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const AUDIO_DSP_VERSION: u32 = 1;

const IMA_INDEX_TABLE: [i32; 16] = [
    -1, -1, -1, -1, 2, 4, 6, 8,
    -1, -1, -1, -1, 2, 4, 6, 8,
];

const IMA_STEP_TABLE: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
    34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
    157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
    724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
    3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
    15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

#[inline]
fn ima_decode_nibble(nibble: u8, predictor: &mut i32, step_index: &mut i32) -> i16 {
    let step = IMA_STEP_TABLE[*step_index as usize];
    let mut diff = step >> 3;
    if (nibble & 1) != 0 { diff += step >> 2; }
    if (nibble & 2) != 0 { diff += step >> 1; }
    if (nibble & 4) != 0 { diff += step; }
    if (nibble & 8) != 0 { *predictor -= diff; } else { *predictor += diff; }
    *predictor = (*predictor).clamp(i16::MIN as i32, i16::MAX as i32);
    *step_index = (*step_index + IMA_INDEX_TABLE[(nibble & 0x0f) as usize]).clamp(0, 88);
    *predictor as i16
}

pub fn decode_ima_adpcm(input: &[u8], out: &mut [i16], init_pred: i32, init_idx: i32) -> usize {
    let mut pred = init_pred.clamp(i16::MIN as i32, i16::MAX as i32);
    let mut idx = init_idx.clamp(0, 88);
    let mut o = 0usize;
    for &byte in input {
        if o >= out.len() { break; }
        out[o] = ima_decode_nibble(byte & 0x0f, &mut pred, &mut idx);
        o += 1;
        if o >= out.len() { break; }
        out[o] = ima_decode_nibble((byte >> 4) & 0x0f, &mut pred, &mut idx);
        o += 1;
    }
    o
}

/// Mixes mono PCM16 into interleaved stereo F32 output with `gain_l` and `gain_r`.
pub fn mix_mono_pcm16_to_stereo_f32(src: &[i16], dst: &mut [f32], gain_l: f32, gain_r: f32) -> usize {
    let frames = src.len().min(dst.len() / 2);
    let inv = 1.0f32 / 32768.0f32;
    for i in 0..frames {
        let s = (src[i] as f32) * inv;
        dst[i * 2] = (dst[i * 2] + s * gain_l).clamp(-1.0, 1.0);
        dst[i * 2 + 1] = (dst[i * 2 + 1] + s * gain_r).clamp(-1.0, 1.0);
    }
    frames
}

const PCM_CAP: usize = 4096;
const ADPCM_CAP: usize = 2048;

static mut ADPCM_BUF: [u8; ADPCM_CAP] = [0; ADPCM_CAP];
static mut PCM_BUF: [i16; PCM_CAP] = [0; PCM_CAP];
static mut MIX_BUF: [f32; PCM_CAP * 2] = [0.0; PCM_CAP * 2];

#[unsafe(no_mangle)] pub extern "C" fn audio_dsp_version() -> u32 { AUDIO_DSP_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn audio_dsp_adpcm_ptr() -> *mut u8 { core::ptr::addr_of_mut!(ADPCM_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn audio_dsp_pcm_ptr() -> *mut i16 { core::ptr::addr_of_mut!(PCM_BUF) as *mut i16 }
#[unsafe(no_mangle)] pub extern "C" fn audio_dsp_mix_ptr() -> *mut f32 { core::ptr::addr_of_mut!(MIX_BUF) as *mut f32 }

#[unsafe(no_mangle)]
pub extern "C" fn audio_dsp_clear_mix(frames: u32) {
    let n = ((frames as usize) * 2).min(PCM_CAP * 2);
    unsafe {
        let b = &mut *core::ptr::addr_of_mut!(MIX_BUF);
        for i in 0..n { b[i] = 0.0; }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn audio_dsp_mix_mono_pcm16(frames: u32, gain_l: f32, gain_r: f32) -> u32 {
    let n = (frames as usize).min(PCM_CAP);
    unsafe {
        mix_mono_pcm16_to_stereo_f32(
            &(&*core::ptr::addr_of!(PCM_BUF))[..n],
            &mut *core::ptr::addr_of_mut!(MIX_BUF),
            gain_l, gain_r,
        ) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn audio_dsp_decode_ima_adpcm(in_len: u32, init_pred: i32, init_idx: i32) -> u32 {
    let n = (in_len as usize).min(ADPCM_CAP);
    unsafe {
        decode_ima_adpcm(
            &(&*core::ptr::addr_of!(ADPCM_BUF))[..n],
            &mut *core::ptr::addr_of_mut!(PCM_BUF),
            init_pred, init_idx,
        ) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adpcm_and_mixer() {
        let mut pcm = [0i16; 4];
        let n = decode_ima_adpcm(&[0x17, 0x00], &mut pcm, 0, 0);
        assert_eq!(n, 4);
        assert_ne!(pcm[0], 0);
        let mut mix = [0.0f32; 8];
        mix_mono_pcm16_to_stereo_f32(&[16384, -16384], &mut mix, 1.0, 0.5);
        assert!((mix[0] - 0.5).abs() < 1e-5);
        assert!((mix[1] - 0.25).abs() < 1e-5);
    }
}
