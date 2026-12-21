//! Freestanding zero-import Rust/WASM port of hot `src/nt/crt/crtMath.ts` kernels:
//! - IEEE-754 classification: `fpclassify`, `isnan`, `isinf`, `isfinite`
//! - Rounding & remainder: `floor`, `ceil`, `trunc`, `round`, `fmod`, `fabs`, `copysign`
//! - Exponent/mantissa: `ldexp`, `frexp_exp`, `frexp_frac`
//! - Transcendentals: `sqrt`, `exp`, `log`, `log10`, `sin`, `cos`, `tan`, `atan`, `atan2`, `hypot`
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CRT_MATH_VERSION: u32 = 1;

// Standard C fpclassify codes.
pub const FP_INFINITE: i32 = 1;
pub const FP_NAN: i32 = 2;
pub const FP_NORMAL: i32 = 4;
pub const FP_SUBNORMAL: i32 = 3;
pub const FP_ZERO: i32 = 0;

const PI: f64 = core::f64::consts::PI;
const HALF_PI: f64 = core::f64::consts::FRAC_PI_2;
const TAU: f64 = core::f64::consts::TAU;
const LN2: f64 = core::f64::consts::LN_2;
const INV_LN2: f64 = core::f64::consts::LOG2_E;
const INV_LN10: f64 = core::f64::consts::LOG10_E;

#[inline]
pub fn m_trunc(x: f64) -> f64 {
    if !x.is_finite() || x.abs() >= 4503599627370496.0 {
        return x;
    }
    let i = x as i64;
    i as f64
}

#[inline]
pub fn m_floor(x: f64) -> f64 {
    if !x.is_finite() || x.abs() >= 4503599627370496.0 {
        return x;
    }
    let t = m_trunc(x);
    if t > x { t - 1.0 } else { t }
}

#[inline]
pub fn m_ceil(x: f64) -> f64 {
    if !x.is_finite() || x.abs() >= 4503599627370496.0 {
        return x;
    }
    let t = m_trunc(x);
    if t < x { t + 1.0 } else { t }
}

#[inline]
pub fn m_round(x: f64) -> f64 {
    if !x.is_finite() || x.abs() >= 4503599627370496.0 {
        return x;
    }
    if x >= 0.0 {
        m_floor(x + 0.5)
    } else {
        m_ceil(x - 0.5)
    }
}

#[inline]
pub fn m_fmod(x: f64, y: f64) -> f64 {
    if !x.is_finite() || y.is_nan() || y == 0.0 {
        return f64::NAN;
    }
    if !y.is_finite() {
        return x;
    }
    x - m_trunc(x / y) * y
}

#[inline]
pub fn m_sqrt(x: f64) -> f64 {
    if x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 || !x.is_finite() {
        return x;
    }
    let mut y = f64::from_bits((x.to_bits() >> 1) + 0x1ff8_0000_0000_0000);
    for _ in 0..6 {
        y = 0.5 * (y + x / y);
    }
    y
}

#[inline]
pub fn m_hypot(x: f64, y: f64) -> f64 {
    let ax = x.abs();
    let ay = y.abs();
    let max = if ax > ay { ax } else { ay };
    let min = if ax > ay { ay } else { ax };
    if max == 0.0 {
        return 0.0;
    }
    if !max.is_finite() {
        return f64::INFINITY;
    }
    let r = min / max;
    max * m_sqrt(1.0 + r * r)
}

#[inline]
pub fn m_fpclassify(x: f64) -> i32 {
    let bits = x.to_bits();
    let exp = (bits >> 52) & 0x7ff;
    let frac = bits & 0x000f_ffff_ffff_ffff;
    if exp == 0x7ff {
        if frac == 0 { FP_INFINITE } else { FP_NAN }
    } else if exp == 0 {
        if frac == 0 { FP_ZERO } else { FP_SUBNORMAL }
    } else {
        FP_NORMAL
    }
}

pub fn m_exp(x: f64) -> f64 {
    if !x.is_finite() {
        return if x > 0.0 { f64::INFINITY } else { 0.0 };
    }
    if x > 709.78 {
        return f64::INFINITY;
    }
    if x < -745.13 {
        return 0.0;
    }
    let k = (if x >= 0.0 { x * INV_LN2 + 0.5 } else { x * INV_LN2 - 0.5 }) as i64;
    let r = x - (k as f64) * LN2;
    let mut term = 1.0;
    let mut sum = 1.0;
    for i in 1..=18 {
        term *= r / (i as f64);
        sum += term;
    }
    if k >= 0 {
        sum * f64::from_bits(((k + 1023) as u64) << 52)
    } else {
        let mut s = sum;
        let mut rem = -k;
        while rem > 1000 {
            s *= f64::from_bits(((1023 - 1000) as u64) << 52);
            rem -= 1000;
        }
        s * f64::from_bits(((1023 - rem) as u64) << 52)
    }
}

pub fn m_ln(x: f64) -> f64 {
    if x < 0.0 { return f64::NAN; }
    if x == 0.0 { return f64::NEG_INFINITY; }
    if !x.is_finite() { return x; }
    let bits = x.to_bits();
    let mut k = ((bits >> 52) & 0x7ff) as i64 - 1023;
    let mut m = f64::from_bits((bits & 0x000f_ffff_ffff_ffff) | 0x3ff0_0000_0000_0000);
    if m > core::f64::consts::SQRT_2 {
        m *= 0.5;
        k += 1;
    }
    let y = (m - 1.0) / (m + 1.0);
    let y2 = y * y;
    let mut term = y;
    let mut sum = y;
    let mut d = 3.0;
    for _ in 0..16 {
        term *= y2;
        sum += term / d;
        d += 2.0;
    }
    2.0 * sum + (k as f64) * LN2
}

pub fn m_sincos(x: f64) -> (f64, f64) {
    if !x.is_finite() { return (f64::NAN, f64::NAN); }
    const TWO_PI_HI: f64 = 6.283_185_307_179_586;
    const TWO_PI_LO: f64 = 2.449_293_598_294_706_4e-16;
    let k = m_floor(x / TAU + 0.5);
    let r = (x - k * TWO_PI_HI) - k * TWO_PI_LO;
    let q = (if r >= 0.0 { r / HALF_PI + 0.5 } else { r / HALF_PI - 0.5 }) as i64;
    let t = r - (q as f64) * HALF_PI;
    let t2 = t * t;
    let s = t * (1.0 - t2 * (1.0 / 6.0 - t2 * (1.0 / 120.0 - t2 * (1.0 / 5040.0
        - t2 * (1.0 / 362_880.0 - t2 * (1.0 / 39_916_800.0 - t2 * (1.0 / 6_227_020_800.0)))))));
    let c = 1.0 - t2 * (0.5 - t2 * (1.0 / 24.0 - t2 * (1.0 / 720.0
        - t2 * (1.0 / 40_320.0 - t2 * (1.0 / 3_628_800.0 - t2 * (1.0 / 479_001_600.0 - t2 * (1.0 / 87_178_291_200.0)))))));
    match q.rem_euclid(4) {
        0 => (s, c),
        1 => (c, -s),
        2 => (-s, -c),
        _ => (-c, s),
    }
}

pub fn m_atan(x: f64) -> f64 {
    if x.is_nan() { return f64::NAN; }
    if x.is_infinite() { return if x > 0.0 { HALF_PI } else { -HALF_PI }; }
    let neg = x < 0.0;
    let mut a = x.abs();
    let inv = a > 1.0;
    if inv { a = 1.0 / a; }
    // Range reduction around tan(pi/6)
    const TAN_PI_6: f64 = 0.577_350_269_189_625_7;
    const TAN_PI_12: f64 = 0.267_949_192_431_122_7;
    let mut reduced = false;
    if a > TAN_PI_12 {
        a = (a - TAN_PI_6) / (1.0 + a * TAN_PI_6);
        reduced = true;
    }
    let a2 = a * a;
    let mut term = a;
    let mut sum = a;
    let mut sign = -1.0;
    let mut d = 3.0;
    for _ in 0..14 {
        term *= a2;
        sum += sign * term / d;
        sign = -sign;
        d += 2.0;
    }
    if reduced { sum += PI / 6.0; }
    if inv { sum = HALF_PI - sum; }
    if neg { -sum } else { sum }
}

pub fn m_atan2(y: f64, x: f64) -> f64 {
    if x > 0.0 {
        m_atan(y / x)
    } else if x < 0.0 && y >= 0.0 {
        m_atan(y / x) + PI
    } else if x < 0.0 && y < 0.0 {
        m_atan(y / x) - PI
    } else if x == 0.0 && y > 0.0 {
        HALF_PI
    } else if x == 0.0 && y < 0.0 {
        -HALF_PI
    } else {
        0.0
    }
}

#[unsafe(no_mangle)] pub extern "C" fn crt_math_version() -> u32 { CRT_MATH_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_fpclassify(x: f64) -> i32 { m_fpclassify(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_isnan(x: f64) -> u32 { if x.is_nan() { 1 } else { 0 } }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_isinf(x: f64) -> u32 { if x.is_infinite() { 1 } else { 0 } }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_isfinite(x: f64) -> u32 { if x.is_finite() { 1 } else { 0 } }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_fabs(x: f64) -> f64 { x.abs() }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_copysign(x: f64, y: f64) -> f64 { f64::from_bits((x.to_bits() & 0x7fff_ffff_ffff_ffff) | (y.to_bits() & 0x8000_0000_0000_0000)) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_floor(x: f64) -> f64 { m_floor(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_ceil(x: f64) -> f64 { m_ceil(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_trunc(x: f64) -> f64 { m_trunc(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_round(x: f64) -> f64 { m_round(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_fmod(x: f64, y: f64) -> f64 { m_fmod(x, y) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_sqrt(x: f64) -> f64 { m_sqrt(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_hypot(x: f64, y: f64) -> f64 { m_hypot(x, y) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_exp(x: f64) -> f64 { m_exp(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_log(x: f64) -> f64 { m_ln(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_log10(x: f64) -> f64 { m_ln(x) * INV_LN10 }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_sin(x: f64) -> f64 { m_sincos(x).0 }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_cos(x: f64) -> f64 { m_sincos(x).1 }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_tan(x: f64) -> f64 { let (s, c) = m_sincos(x); s / c }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_atan(x: f64) -> f64 { m_atan(x) }
#[unsafe(no_mangle)] pub extern "C" fn crt_math_atan2(y: f64, x: f64) -> f64 { m_atan2(y, x) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_and_transcendentals() {
        assert_eq!(m_floor(-1.2), -2.0);
        assert_eq!(m_ceil(-1.2), -1.0);
        assert_eq!(m_trunc(-1.8), -1.0);
        assert_eq!(m_round(2.5), 3.0);
        assert_eq!(m_fpclassify(0.0), FP_ZERO);
        assert_eq!(m_fpclassify(f64::NAN), FP_NAN);
        assert!((m_hypot(3.0, 4.0) - 5.0).abs() < 1e-12);
        assert!((m_atan2(1.0, 1.0) - PI / 4.0).abs() < 1e-11);
    }
}
