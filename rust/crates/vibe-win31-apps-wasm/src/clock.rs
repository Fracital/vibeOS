//! Windows 3.1 Clock core grounded in `WIN31/WIN31/APPS/CLOCK/{CLOCK.H, CLOCK.C}`.

pub const IDM_ANALOG: u16 = 1;
pub const IDM_DIGITAL: u16 = 2;

/// 60-entry Q15 sine lookup table for analog clock hand positioning (`pos = 0..59`, 0 = 12 o'clock).
/// `sin(pos * 6 deg) * 32767`.
pub const SIN60_Q15: [i16; 60] = [
    0, 3425, 6813, 10126, 13328, 16384, 19260, 21926, 24351, 26509, 28377, 29935, 31163, 32051,
    32587, 32767, 32587, 32051, 31163, 29935, 28377, 26509, 24351, 21926, 19260, 16384, 13328,
    10126, 6813, 3425, 0, -3425, -6813, -10126, -13328, -16384, -19260, -21926, -24351, -26509,
    -28377, -29935, -31163, -32051, -32587, -32767, -32587, -32051, -31163, -29935, -28377, -26509,
    -24351, -21926, -19260, -16384, -13328, -10126, -6813, -3425,
];

/// Returns `(dx, dy)` in pixels from clock center for tick `pos` (`0..59`) and `radius`.
#[inline]
pub fn analog_hand_delta(pos: u32, radius: i32) -> (i32, i32) {
    let idx = (pos % 60) as usize;
    let cos_idx = (idx + 15) % 60;
    let s = SIN60_Q15[idx] as i32;
    let c = SIN60_Q15[cos_idx] as i32;
    let dx = (s * radius) / 32767;
    let dy = -(c * radius) / 32767;
    (dx, dy)
}

/// Computes the analog hour-hand tick position (`0..59`) matching Win3.1 Clock (`hour*5 + min/12`).
#[inline]
pub fn hour_hand_pos(hour24: u32, minute: u32) -> u32 {
    ((hour24 % 12) * 5 + (minute % 60) / 12) % 60
}

fn push_2(out: &mut [u8], pos: &mut usize, val: u32, lead_zero: bool) {
    if val >= 10 || lead_zero {
        if *pos < out.len() {
            out[*pos] = b'0' + ((val / 10) % 10) as u8;
            *pos += 1;
        }
    }
    if *pos < out.len() {
        out[*pos] = b'0' + (val % 10) as u8;
        *pos += 1;
    }
}

/// Formats digital time into `out`, returning written byte length.
pub fn format_digital_time(
    hour24: u32,
    minute: u32,
    second: u32,
    is_24h: bool,
    show_seconds: bool,
    lead_zero: bool,
    sep: u8,
    out: &mut [u8],
) -> usize {
    let mut pos = 0usize;
    let h24 = hour24 % 24;
    let disp_h = if is_24h {
        h24
    } else {
        let h12 = h24 % 12;
        if h12 == 0 { 12 } else { h12 }
    };
    push_2(out, &mut pos, disp_h, lead_zero);
    if pos < out.len() {
        out[pos] = sep;
        pos += 1;
    }
    push_2(out, &mut pos, minute % 60, true);
    if show_seconds {
        if pos < out.len() {
            out[pos] = sep;
            pos += 1;
        }
        push_2(out, &mut pos, second % 60, true);
    }
    if !is_24h {
        let suffix = if h24 < 12 { b" AM" } else { b" PM" };
        for &b in suffix {
            if pos < out.len() {
                out[pos] = b;
                pos += 1;
            }
        }
    }
    pos
}
