//! Freestanding `no_std` transcendental math (`sin`, `cos`, `tan`, `exp`, `ln`, `sqrt`, `pow`)
//! matching Windows XP `calc.exe` `ratpak` scientific mode angles (`DEG=0`, `RAD=1`, `GRAD=2`).
//! Zero host imports.

pub const ANGLE_DEG: u32 = 0;
pub const ANGLE_RAD: u32 = 1;
pub const ANGLE_GRAD: u32 = 2;

pub const RATPAK_PI: f64 = core::f64::consts::PI;
pub const RATPAK_E: f64 = core::f64::consts::E;
pub const RATPAK_LN2: f64 = core::f64::consts::LN_2;
pub const RATPAK_INV_LN2: f64 = core::f64::consts::LOG2_E;
pub const RATPAK_HALF_PI: f64 = core::f64::consts::FRAC_PI_2;
pub const RATPAK_TWO_PI: f64 = core::f64::consts::TAU;

#[inline]
pub fn deg_to_rad(deg: f64) -> f64 {
    deg * (RATPAK_PI / 180.0)
}

#[inline]
pub fn rad_to_deg(rad: f64) -> f64 {
    rad * (180.0 / RATPAK_PI)
}

#[inline]
pub fn grad_to_rad(grad: f64) -> f64 {
    grad * (RATPAK_PI / 200.0)
}

#[inline]
pub fn to_radians(x: f64, mode: u32) -> f64 {
    match mode {
        ANGLE_DEG => deg_to_rad(x),
        ANGLE_GRAD => grad_to_rad(x),
        _ => x,
    }
}

#[inline]
fn round_f64_to_i64(x: f64) -> i64 {
    if x >= 0.0 {
        (x + 0.5) as i64
    } else {
        (x - 0.5) as i64
    }
}

#[inline]
fn floor_f64(x: f64) -> f64 {
    let i = x as i64;
    if (i as f64) > x { (i - 1) as f64 } else { i as f64 }
}

/// Reduces `x` into `[-pi, pi]` using Cody-Waite two-part `2*pi`.
fn reduce_angle(x: f64) -> f64 {
    const TWO_PI_HI: f64 = 6.283_185_307_179_586;
    const TWO_PI_LO: f64 = 2.449_293_598_294_706_4e-16;
    let k = floor_f64(x / RATPAK_TWO_PI + 0.5);
    (x - k * TWO_PI_HI) - k * TWO_PI_LO
}

/// Computes `(sin(x), cos(x))` in radians using quadrant reduction and Taylor polynomials.
pub fn sincos_rad(x: f64) -> (f64, f64) {
    if !x.is_finite() {
        return (f64::NAN, f64::NAN);
    }
    let r = reduce_angle(x);
    let q = round_f64_to_i64(r / RATPAK_HALF_PI);
    let t = r - (q as f64) * RATPAK_HALF_PI;
    let t2 = t * t;

    // sin(t) on [-pi/4, pi/4]: degree-15 Taylor polynomial
    let s_poly = t * (1.0 - t2 * (1.0 / 6.0 - t2 * (1.0 / 120.0 - t2 * (1.0 / 5040.0
        - t2 * (1.0 / 362_880.0 - t2 * (1.0 / 39_916_800.0
        - t2 * (1.0 / 6_227_020_800.0)))))));
    // cos(t) on [-pi/4, pi/4]: degree-14 Taylor polynomial
    let c_poly = 1.0 - t2 * (0.5 - t2 * (1.0 / 24.0 - t2 * (1.0 / 720.0
        - t2 * (1.0 / 40_320.0 - t2 * (1.0 / 3_628_800.0
        - t2 * (1.0 / 479_001_600.0 - t2 * (1.0 / 87_178_291_200.0)))))));

    match q.rem_euclid(4) {
        0 => (s_poly, c_poly),
        1 => (c_poly, -s_poly),
        2 => (-s_poly, -c_poly),
        _ => (-c_poly, s_poly),
    }
}

#[inline]
pub fn sin_rad(x: f64) -> f64 {
    sincos_rad(x).0
}

#[inline]
pub fn cos_rad(x: f64) -> f64 {
    sincos_rad(x).1
}

#[inline]
pub fn tan_rad(x: f64) -> f64 {
    let (s, c) = sincos_rad(x);
    if c.abs() < 1e-15 {
        if s >= 0.0 { f64::INFINITY } else { f64::NEG_INFINITY }
    } else {
        s / c
    }
}

/// Computes `sqrt(x)` using IEEE-754 bit-trick initial guess + Newton-Raphson iterations.
pub fn ratpak_sqrt(x: f64) -> f64 {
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

/// Computes `exp(x)` using `2^k * exp(r)` range reduction and Taylor polynomial.
pub fn ratpak_exp(x: f64) -> f64 {
    if !x.is_finite() {
        return if x > 0.0 { f64::INFINITY } else { 0.0 };
    }
    if x > 709.78 {
        return f64::INFINITY;
    }
    if x < -745.13 {
        return 0.0;
    }
    let k = round_f64_to_i64(x * RATPAK_INV_LN2);
    let r = x - (k as f64) * RATPAK_LN2;
    let mut term = 1.0;
    let mut sum = 1.0;
    for i in 1..=18 {
        term *= r / (i as f64);
        sum += term;
    }
    if k >= 0 {
        let exp_bits = ((k + 1023) as u64) << 52;
        sum * f64::from_bits(exp_bits)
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

/// Computes `ln(x)` using IEEE-754 exponent extraction and `atanh` series.
pub fn ratpak_ln(x: f64) -> f64 {
    if x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if !x.is_finite() {
        return x;
    }
    let bits = x.to_bits();
    let mut k = ((bits >> 52) & 0x7ff) as i64 - 1023;
    let mut m = f64::from_bits((bits & 0x000f_ffff_ffff_ffff) | 0x3ff0_0000_0000_0000);
    // Keep m close to 1 for rapid convergence (sqrt(2)/2 .. sqrt(2))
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
    2.0 * sum + (k as f64) * RATPAK_LN2
}

/// Computes `base^exp` via `exp(exp * ln(base))` with integer fast-path.
pub fn ratpak_pow(base: f64, exp: f64) -> f64 {
    if exp == 0.0 {
        return 1.0;
    }
    if base == 0.0 {
        return if exp > 0.0 { 0.0 } else { f64::INFINITY };
    }
    if base < 0.0 {
        let i = exp as i64;
        if (i as f64) == exp {
            let p = ratpak_exp(exp * ratpak_ln(-base));
            return if i & 1 != 0 { -p } else { p };
        }
        return f64::NAN;
    }
    ratpak_exp(exp * ratpak_ln(base))
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_ratpak_pi() -> f64 {
    RATPAK_PI
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_ratpak_e() -> f64 {
    RATPAK_E
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_deg_to_rad(deg: f64) -> f64 {
    deg_to_rad(deg)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_rad_to_deg(rad: f64) -> f64 {
    rad_to_deg(rad)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_grad_to_rad(grad: f64) -> f64 {
    grad_to_rad(grad)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_sin_rad(x: f64) -> f64 {
    sin_rad(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_cos_rad(x: f64) -> f64 {
    cos_rad(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_tan_rad(x: f64) -> f64 {
    tan_rad(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_sin_mode(x: f64, mode: u32) -> f64 {
    sin_rad(to_radians(x, mode))
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_cos_mode(x: f64, mode: u32) -> f64 {
    cos_rad(to_radians(x, mode))
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_tan_mode(x: f64, mode: u32) -> f64 {
    tan_rad(to_radians(x, mode))
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_exp(x: f64) -> f64 {
    ratpak_exp(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_ln(x: f64) -> f64 {
    ratpak_ln(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_sqrt(x: f64) -> f64 {
    ratpak_sqrt(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn calc_pow(base: f64, exp: f64) -> f64 {
    ratpak_pow(base, exp)
}
