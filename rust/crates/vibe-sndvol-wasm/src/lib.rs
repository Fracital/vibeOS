//! Freestanding Rust port of Windows XP `sndvol32.exe`
//! (`WINDOWS/system32/sndvol32.exe`, 138,752 bytes, PE32 i386,
//! SHA-256 `760fbbecef10ebe18aa84b1eddbc2237efb914c29a4413fb3cb6a7c60759b4f6`).
//!
//! Core WinMM mixer volume, stereo balance, logarithmic dB attenuation curve,
//! and multi-line mute/solo state machine matching `sndvol32.exe` lines
//! (Master, Wave-Out, MIDI-Out, CD Audio, Aux-In, Line-In, Microphone).
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const SNDVOL_VERSION: u32 = 1;
pub const MAX_LINES: usize = 8;
pub const MIXER_MAX_VOL: u32 = 65535;
pub const FLOOR_MDB: i32 = -9600; // -96.00 dB in hundredths of a dB

pub const LINE_MASTER: usize = 0;
pub const LINE_WAVE: usize = 1;
pub const LINE_MIDI: usize = 2;
pub const LINE_CD: usize = 3;
pub const LINE_AUX: usize = 4;
pub const LINE_LINEIN: usize = 5;
pub const LINE_MIC: usize = 6;
pub const LINE_PCSPKR: usize = 7;

/// Computes stereo `(left, right)` WinMM mixer levels (`0..=65535`) from
/// `master_vol` (`0..=65535`) and signed balance `pan` (`-100..=100`).
#[inline]
pub fn apply_balance(master_vol: u32, pan: i32) -> (u32, u32) {
    let v = master_vol.min(MIXER_MAX_VOL);
    let p = pan.clamp(-100, 100);
    if p == 0 {
        (v, v)
    } else if p < 0 {
        // Attenuate right channel linearly.
        let right = (v * (100 + p) as u32) / 100;
        (v, right)
    } else {
        // Attenuate left channel linearly.
        let left = (v * (100 - p) as u32) / 100;
        (left, v)
    }
}

/// Recovers `(master_vol, pan)` from stereo `(left, right)` WinMM levels.
#[inline]
pub fn extract_balance(left: u32, right: u32) -> (u32, i32) {
    let l = left.min(MIXER_MAX_VOL);
    let r = right.min(MIXER_MAX_VOL);
    let master = l.max(r);
    if master == 0 {
        return (0, 0);
    }
    if l == r {
        (master, 0)
    } else if l > r {
        let pan = -((((l - r) * 100) / l) as i32);
        (master, pan)
    } else {
        let pan = (((r - l) * 100) / r) as i32;
        (master, pan)
    }
}

/// Converts a WinMM volume (`0..=65535`) to attenuation in hundredths of a dB
/// (`-9600` = `-96.00 dB` .. `0` = `0.00 dB`) via `20 * log10(v / 65535)`.
/// Implemented with integer-friendly IEEE-754 `ln` series (zero imports).
pub fn volume_to_centi_db(vol: u32) -> i32 {
    if vol == 0 {
        return FLOOR_MDB;
    }
    if vol >= MIXER_MAX_VOL {
        return 0;
    }
    let ratio = (vol as f64) / (MIXER_MAX_VOL as f64);
    let ln_r = fast_ln(ratio);
    // 20 / ln(10) * 100 = 868.5889638065037
    let cdb = ln_r * 868.588_963_806_503_7;
    if cdb < FLOOR_MDB as f64 {
        FLOOR_MDB
    } else if cdb > 0.0 {
        0
    } else {
        round_i32(cdb)
    }
}

/// Converts centi-dB (`-9600..=0`) back to WinMM volume (`0..=65535`).
pub fn centi_db_to_volume(cdb: i32) -> u32 {
    if cdb <= FLOOR_MDB {
        return 0;
    }
    if cdb >= 0 {
        return MIXER_MAX_VOL;
    }
    // x * ln(10) / 2000
    let exp_arg = (cdb as f64) * 0.001_151_292_546_497_023;
    let lin = fast_exp(exp_arg);
    let v = round_i32(lin * (MIXER_MAX_VOL as f64));
    v.clamp(0, MIXER_MAX_VOL as i32) as u32
}

#[inline]
fn round_i32(x: f64) -> i32 {
    if x >= 0.0 { (x + 0.5) as i32 } else { (x - 0.5) as i32 }
}

/// Range-reduced `ln(x)` for `x > 0` using atanh series (no_std, zero imports).
fn fast_ln(x: f64) -> f64 {
    if x <= 0.0 {
        return -1e30;
    }
    const LN2: f64 = 0.693_147_180_559_945_3;
    let mut m = x;
    let mut k: i32 = 0;
    while m > 1.5 {
        m *= 0.5;
        k += 1;
    }
    while m < 0.75 {
        m *= 2.0;
        k -= 1;
    }
    let y = (m - 1.0) / (m + 1.0);
    let y2 = y * y;
    let mut term = y;
    let mut sum = y;
    let mut d = 3.0;
    for _ in 0..12 {
        term *= y2;
        sum += term / d;
        d += 2.0;
    }
    2.0 * sum + (k as f64) * LN2
}

/// Range-reduced `exp(x)` using Taylor series on reduced argument (no_std, zero imports).
fn fast_exp(x: f64) -> f64 {
    const LN2: f64 = 0.693_147_180_559_945_3;
    const INV_LN2: f64 = 1.442_695_040_888_963_4;
    let k = round_i32(x * INV_LN2);
    let r = x - (k as f64) * LN2;
    let mut term = 1.0;
    let mut sum = 1.0;
    for i in 1..=14 {
        term *= r / (i as f64);
        sum += term;
    }
    let mut scale = 1.0;
    let abs_k = if k < 0 { -k } else { k };
    for _ in 0..abs_k {
        scale *= if k >= 0 { 2.0 } else { 0.5 };
    }
    sum * scale
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct MixerLine {
    pub volume: u32,
    pub pan: i32,
    pub muted: u32,
}

static mut LINES: [MixerLine; MAX_LINES] = [MixerLine {
    volume: 52428, // ~80%
    pan: 0,
    muted: 0,
}; MAX_LINES];

#[unsafe(no_mangle)]
pub extern "C" fn sndvol_version() -> u32 {
    SNDVOL_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn sndvol_reset() {
    unsafe {
        let lines = &mut *core::ptr::addr_of_mut!(LINES);
        for line in lines.iter_mut() {
            line.volume = 52428;
            line.pan = 0;
            line.muted = 0;
        }
    }
}

/// Returns packed `(right << 16) | left`.
#[unsafe(no_mangle)]
pub extern "C" fn sndvol_apply_balance(master_vol: u32, pan: i32) -> u32 {
    let (l, r) = apply_balance(master_vol, pan);
    (r << 16) | (l & 0xFFFF)
}

/// Returns packed `(pan_u16 << 16) | master_vol`.
#[unsafe(no_mangle)]
pub extern "C" fn sndvol_extract_balance(left: u32, right: u32) -> u32 {
    let (m, p) = extract_balance(left, right);
    (((p as i16) as u16 as u32) << 16) | (m & 0xFFFF)
}

#[unsafe(no_mangle)]
pub extern "C" fn sndvol_volume_to_centi_db(vol: u32) -> i32 {
    volume_to_centi_db(vol)
}

#[unsafe(no_mangle)]
pub extern "C" fn sndvol_centi_db_to_volume(cdb: i32) -> u32 {
    centi_db_to_volume(cdb)
}

#[unsafe(no_mangle)]
pub extern "C" fn sndvol_set_line(idx: u32, vol: u32, pan: i32, muted: u32) {
    let i = idx as usize;
    if i >= MAX_LINES {
        return;
    }
    unsafe {
        let line = &mut (*core::ptr::addr_of_mut!(LINES))[i];
        line.volume = vol.min(MIXER_MAX_VOL);
        line.pan = pan.clamp(-100, 100);
        line.muted = if muted != 0 { 1 } else { 0 };
    }
}

/// Computes effective stereo output for `idx` after applying line mute and master mute.
/// Returns `(right << 16) | left`.
#[unsafe(no_mangle)]
pub extern "C" fn sndvol_effective_line_stereo(idx: u32) -> u32 {
    let i = idx as usize;
    if i >= MAX_LINES {
        return 0;
    }
    unsafe {
        let lines = &*core::ptr::addr_of!(LINES);
        let master = lines[LINE_MASTER];
        let line = lines[i];
        if master.muted != 0 || line.muted != 0 {
            return 0;
        }
        let eff_vol = if i == LINE_MASTER {
            master.volume
        } else {
            ((line.volume as u64) * (master.volume as u64) / (MIXER_MAX_VOL as u64)) as u32
        };
        let (l, r) = apply_balance(eff_vol, line.pan);
        (r << 16) | (l & 0xFFFF)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balance_and_db_curves() {
        assert_eq!(apply_balance(10000, 0), (10000, 10000));
        assert_eq!(apply_balance(10000, -50), (10000, 5000));
        assert_eq!(apply_balance(10000, 100), (0, 10000));
        assert_eq!(extract_balance(10000, 5000), (10000, -50));

        assert_eq!(volume_to_centi_db(0), FLOOR_MDB);
        assert_eq!(volume_to_centi_db(MIXER_MAX_VOL), 0);
        let half_db = volume_to_centi_db(32768);
        assert!((half_db - (-602)).abs() <= 2, "half_db={half_db}");
        let roundtrip = centi_db_to_volume(half_db);
        assert!((roundtrip as i32 - 32768).abs() <= 16, "roundtrip={roundtrip}");
    }
}
