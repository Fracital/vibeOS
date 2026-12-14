#![forbid(unsafe_code)]

//! Wave 322: NT 5.1 Accessories 1-by-1 Deep Parity Sweep.
//!
//! Covers four classic Windows XP SP1 accessories modeled directly from the
//! NT 5.1 source tree (`core` + `alloc` only, `#![forbid(unsafe_code)]`):
//! 1. Calculator (`shell/osshell/accesory/calc/calc.rc`, `scifunc.c`, `scistat.c`)
//! 2. Character Map (`shell/osshell/accesory/ucharmap/charmap.rc`, `charmap.dlg`, `charmap.c`)
//! 3. Sound Recorder (`multimedia/media/sndrec32/soundrec/soundrec.rc`, `wavedisp.c`, `edit.c`)
//! 4. Volume Control (`multimedia/media/mixerapp/volume.rc`, `volids.h`, `volume.c`)

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Shared Geometry & Pure-Core Math Helpers
// ============================================================================

/// Axis-aligned integer rectangle in client pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: Rect) -> bool {
        self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// Pure-core `f64` math helpers so this module requires no `std`.
mod core_math {
    pub const PI: f64 = core::f64::consts::PI;
    pub const FRAC_PI_2: f64 = core::f64::consts::FRAC_PI_2;
    pub const LN_2: f64 = core::f64::consts::LN_2;
    pub const LN_10: f64 = core::f64::consts::LN_10;

    #[inline]
    pub fn abs(x: f64) -> f64 {
        if x < 0.0 { -x } else { x }
    }

    #[inline]
    pub fn trunc(x: f64) -> f64 {
        if !x.is_finite() || abs(x) >= 4_503_599_627_370_496.0 {
            return x;
        }
        (x as i64) as f64
    }

    #[inline]
    pub fn floor(x: f64) -> f64 {
        let t = trunc(x);
        if x < t { t - 1.0 } else { t }
    }

    #[inline]
    pub fn round(x: f64) -> f64 {
        if x >= 0.0 {
            floor(x + 0.5)
        } else {
            -floor(-x + 0.5)
        }
    }

    pub fn sqrt(x: f64) -> f64 {
        if x < 0.0 || x.is_nan() {
            return f64::NAN;
        }
        if x == 0.0 || x.is_infinite() {
            return x;
        }
        let mut g = if x > 1.0 { x * 0.5 } else { 1.0 };
        for _ in 0..64 {
            let next = 0.5 * (g + x / g);
            if abs(next - g) <= 1e-15 * abs(next) {
                return next;
            }
            g = next;
        }
        g
    }

    pub fn cbrt(x: f64) -> f64 {
        if x == 0.0 || !x.is_finite() {
            return x;
        }
        let sign = if x < 0.0 { -1.0 } else { 1.0 };
        let ax = abs(x);
        let mut g = if ax > 1.0 { ax / 3.0 } else { 1.0 };
        for _ in 0..64 {
            let next = (2.0 * g + ax / (g * g)) / 3.0;
            if abs(next - g) <= 1e-15 * abs(next) {
                return sign * next;
            }
            g = next;
        }
        sign * g
    }

    pub fn exp(x: f64) -> f64 {
        if x.is_nan() {
            return f64::NAN;
        }
        if x > 709.78 {
            return f64::INFINITY;
        }
        if x < -745.0 {
            return 0.0;
        }
        let k = round(x / LN_2) as i32;
        let r = x - (k as f64) * LN_2;
        let mut term = 1.0;
        let mut sum = 1.0;
        for n in 1..30 {
            term *= r / (n as f64);
            sum += term;
            if abs(term) < 1e-16 * abs(sum) {
                break;
            }
        }
        scale_pow2(sum, k)
    }

    fn scale_pow2(mut val: f64, mut exp2: i32) -> f64 {
        while exp2 > 0 {
            let step = if exp2 > 500 { 500 } else { exp2 };
            let factor = f64::from_bits(((1023 + step) as u64) << 52);
            val *= factor;
            exp2 -= step;
        }
        while exp2 < 0 {
            let step = if exp2 < -500 { -500 } else { exp2 };
            let factor = f64::from_bits(((1023 + step) as u64) << 52);
            val *= factor;
            exp2 -= step;
        }
        val
    }

    pub fn ln(x: f64) -> f64 {
        if x < 0.0 || x.is_nan() {
            return f64::NAN;
        }
        if x == 0.0 {
            return f64::NEG_INFINITY;
        }
        if x.is_infinite() {
            return f64::INFINITY;
        }
        let bits = x.to_bits();
        let e = (((bits >> 52) & 0x7FF) as i32) - 1023;
        let mant = f64::from_bits((bits & 0x000F_FFFF_FFFF_FFFF) | (1023u64 << 52));
        let (m, adj) = if mant > 1.4142135623730951 {
            (mant * 0.5, e + 1)
        } else {
            (mant, e)
        };
        let y = (m - 1.0) / (m + 1.0);
        let y2 = y * y;
        let mut term = y;
        let mut sum = 0.0;
        for k in 0..30 {
            let denom = (2 * k + 1) as f64;
            sum += term / denom;
            term *= y2;
            if abs(term) < 1e-16 {
                break;
            }
        }
        2.0 * sum + (adj as f64) * LN_2
    }

    pub fn log10(x: f64) -> f64 {
        ln(x) / LN_10
    }

    pub fn pow(base: f64, exponent: f64) -> f64 {
        if exponent == 0.0 {
            return 1.0;
        }
        if base == 0.0 {
            return if exponent > 0.0 { 0.0 } else { f64::INFINITY };
        }
        if abs(exponent - round(exponent)) < 1e-12 && abs(exponent) < 10_000.0 {
            let n = round(exponent) as i64;
            let mut acc = 1.0;
            let mut b = if n < 0 { 1.0 / base } else { base };
            let mut p = if n < 0 { (-n) as u64 } else { n as u64 };
            while p > 0 {
                if (p & 1) != 0 {
                    acc *= b;
                }
                b *= b;
                p >>= 1;
            }
            return acc;
        }
        if base < 0.0 {
            return f64::NAN;
        }
        exp(exponent * ln(base))
    }

    pub fn sin_cos(x: f64) -> (f64, f64) {
        if !x.is_finite() {
            return (f64::NAN, f64::NAN);
        }
        let two_pi = 2.0 * PI;
        let mut r = x - floor(x / two_pi) * two_pi;
        if r > PI {
            r -= two_pi;
        }
        let mut sin_sign = 1.0;
        let mut cos_sign = 1.0;
        if r < 0.0 {
            r = -r;
            sin_sign = -1.0;
        }
        if r > FRAC_PI_2 {
            r = PI - r;
            cos_sign = -1.0;
        }
        let r2 = r * r;
        let mut s_term = r;
        let mut s_sum = r;
        for n in 1..14 {
            s_term = -s_term * r2 / ((2 * n) * (2 * n + 1)) as f64;
            s_sum += s_term;
        }
        let mut c_term = 1.0;
        let mut c_sum = 1.0;
        for n in 1..14 {
            c_term = -c_term * r2 / ((2 * n - 1) * (2 * n)) as f64;
            c_sum += c_term;
        }
        (sin_sign * s_sum, cos_sign * c_sum)
    }

    pub fn sin(x: f64) -> f64 {
        sin_cos(x).0
    }

    pub fn cos(x: f64) -> f64 {
        sin_cos(x).1
    }

    pub fn tan(x: f64) -> f64 {
        let (s, c) = sin_cos(x);
        if abs(c) < 1e-15 {
            return f64::NAN;
        }
        s / c
    }

    pub fn atan(x: f64) -> f64 {
        if x.is_nan() {
            return f64::NAN;
        }
        let sign = if x < 0.0 { -1.0 } else { 1.0 };
        let ax = abs(x);
        if ax > 1.0 {
            return sign * (FRAC_PI_2 - atan_unit(1.0 / ax));
        }
        sign * atan_unit(ax)
    }

    fn atan_unit(x: f64) -> f64 {
        // Argument reduction: atan(x) = atan(c) + atan((x - c)/(1 + c*x))
        if x > 0.41421356237309503 {
            let y = (x - 1.0) / (x + 1.0);
            core::f64::consts::FRAC_PI_4 + atan_small(y)
        } else {
            atan_small(x)
        }
    }

    fn atan_small(x: f64) -> f64 {
        let x2 = x * x;
        let mut term = x;
        let mut sum = x;
        for n in 1..25 {
            term = -term * x2;
            let add = term / ((2 * n + 1) as f64);
            sum += add;
            if abs(add) < 1e-16 {
                break;
            }
        }
        sum
    }

    pub fn asin(x: f64) -> f64 {
        if !x.is_finite() || abs(x) > 1.0 {
            return f64::NAN;
        }
        if abs(x) == 1.0 {
            return if x > 0.0 { FRAC_PI_2 } else { -FRAC_PI_2 };
        }
        atan(x / sqrt(1.0 - x * x))
    }

    pub fn acos(x: f64) -> f64 {
        if !x.is_finite() || abs(x) > 1.0 {
            return f64::NAN;
        }
        FRAC_PI_2 - asin(x)
    }

    pub fn sinh(x: f64) -> f64 {
        let ep = exp(x);
        let em = exp(-x);
        0.5 * (ep - em)
    }

    pub fn cosh(x: f64) -> f64 {
        let ep = exp(x);
        let em = exp(-x);
        0.5 * (ep + em)
    }

    pub fn tanh(x: f64) -> f64 {
        if x > 20.0 {
            return 1.0;
        }
        if x < -20.0 {
            return -1.0;
        }
        let e2 = exp(2.0 * x);
        (e2 - 1.0) / (e2 + 1.0)
    }

    pub fn asinh(x: f64) -> f64 {
        ln(x + sqrt(x * x + 1.0))
    }

    pub fn acosh(x: f64) -> f64 {
        if x < 1.0 {
            return f64::NAN;
        }
        ln(x + sqrt(x * x - 1.0))
    }

    pub fn atanh(x: f64) -> f64 {
        if abs(x) >= 1.0 {
            return f64::NAN;
        }
        0.5 * ln((1.0 + x) / (1.0 - x))
    }
}

// ============================================================================
// 1. NT 5.1 Calculator (`calc.exe` / `calc.rc` / `scicalc.h`)
// ============================================================================

/// Exact NT 5.1 Calculator client window dimensions in pixels.
pub const CALC_STANDARD_WIDTH: i32 = 260;
pub const CALC_STANDARD_HEIGHT: i32 = 252;
pub const CALC_SCIENTIFIC_WIDTH: i32 = 484;
pub const CALC_SCIENTIFIC_HEIGHT: i32 = 322;

/// Exact `calc.rc` DLU dialog dimensions (`IDD_STANDARD`, `IDD_SCIENTIFIC`, `IDD_SB`).
pub const CALC_STANDARD_DLU_W: i32 = 169;
pub const CALC_STANDARD_DLU_H: i32 = 129;
pub const CALC_SCIENTIFIC_DLU_W: i32 = 316;
pub const CALC_SCIENTIFIC_DLU_H: i32 = 164;
pub const CALC_STATBOX_DLU_W: i32 = 146;
pub const CALC_STATBOX_DLU_H: i32 = 86;

/// NT 5.1 Calculator control IDs from `calc/resource.h`.
pub mod calc_ids {
    pub const IDD_SCIENTIFIC: u16 = 101;
    pub const IDD_STANDARD: u16 = 102;
    pub const IDD_SB: u16 = 103;

    pub const IDC_SIGN: u16 = 80;
    pub const IDC_CLEAR: u16 = 81;
    pub const IDC_CENTR: u16 = 82;
    pub const IDC_BACK: u16 = 83;
    pub const IDC_STAT: u16 = 84;
    pub const IDC_PNT: u16 = 85;
    pub const IDC_AND: u16 = 86;
    pub const IDC_OR: u16 = 87;
    pub const IDC_XOR: u16 = 88;
    pub const IDC_LSHF: u16 = 89;
    pub const IDC_DIV: u16 = 90;
    pub const IDC_MUL: u16 = 91;
    pub const IDC_ADD: u16 = 92;
    pub const IDC_SUB: u16 = 93;
    pub const IDC_MOD: u16 = 94;
    pub const IDC_PWR: u16 = 95;
    pub const IDC_CHOP: u16 = 96;
    pub const IDC_COM: u16 = 97;
    pub const IDC_SIN: u16 = 98;
    pub const IDC_COS: u16 = 99;
    pub const IDC_TAN: u16 = 100;
    pub const IDC_LN: u16 = 101;
    pub const IDC_LOG: u16 = 102;
    pub const IDC_SQRT: u16 = 103;
    pub const IDC_SQR: u16 = 104;
    pub const IDC_CUB: u16 = 105;
    pub const IDC_FAC: u16 = 106;
    pub const IDC_REC: u16 = 107;
    pub const IDC_DMS: u16 = 108;
    pub const IDC_PERCENT: u16 = 109;
    pub const IDC_FE: u16 = 110;
    pub const IDC_PI: u16 = 111;
    pub const IDC_EQU: u16 = 112;
    pub const IDC_MCLEAR: u16 = 113;
    pub const IDC_RECALL: u16 = 114;
    pub const IDC_STORE: u16 = 115;
    pub const IDC_MPLUS: u16 = 116;
    pub const IDC_EXP: u16 = 117;
    pub const IDC_AVE: u16 = 118;
    pub const IDC_B_SUM: u16 = 119;
    pub const IDC_DEV: u16 = 120;
    pub const IDC_DATA: u16 = 121;
    pub const IDC_OPENP: u16 = 122;
    pub const IDC_CLOSEP: u16 = 123;
    pub const IDC_0: u16 = 124;
    pub const IDC_1: u16 = 125;
    pub const IDC_2: u16 = 126;
    pub const IDC_3: u16 = 127;
    pub const IDC_4: u16 = 128;
    pub const IDC_5: u16 = 129;
    pub const IDC_6: u16 = 130;
    pub const IDC_7: u16 = 131;
    pub const IDC_8: u16 = 132;
    pub const IDC_9: u16 = 133;
    pub const IDC_A: u16 = 134;
    pub const IDC_B: u16 = 135;
    pub const IDC_C: u16 = 136;
    pub const IDC_D: u16 = 137;
    pub const IDC_E: u16 = 138;
    pub const IDC_F: u16 = 139;
    pub const IDC_INV: u16 = 140;
    pub const IDC_HYP: u16 = 141;

    pub const IDM_COPY: u16 = 300;
    pub const IDM_PASTE: u16 = 301;
    pub const IDM_ABOUT: u16 = 302;
    pub const IDM_USE_SEPARATOR: u16 = 303;
    pub const IDM_SC: u16 = 304;
    pub const IDM_SSC: u16 = 305;
    pub const IDC_HEX: u16 = 306;
    pub const IDC_DEC: u16 = 307;
    pub const IDC_OCT: u16 = 308;
    pub const IDC_BIN: u16 = 309;
    pub const IDC_QWORD: u16 = 310;
    pub const IDC_DWORD: u16 = 311;
    pub const IDC_WORD: u16 = 312;
    pub const IDC_BYTE: u16 = 313;
    pub const IDC_DEG: u16 = 314;
    pub const IDC_RAD: u16 = 315;
    pub const IDC_GRAD: u16 = 316;

    pub const IDC_MEMTEXT: u16 = 401;
    pub const IDC_PARTEXT: u16 = 402;
    pub const IDC_DISPLAY: u16 = 403;
    pub const IDC_CD: u16 = 404;
    pub const IDC_CAD: u16 = 405;
    pub const IDC_STATLIST: u16 = 407;
    pub const IDC_NUMTEXT: u16 = 408;
    pub const IDC_LOAD: u16 = 410;
    pub const IDC_FOCUS: u16 = 411;
}

/// Calculator view mode (`View -> Standard` vs `View -> Scientific`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcViewMode {
    Standard,
    Scientific,
}

impl CalcViewMode {
    pub const fn window_size(self) -> (i32, i32) {
        match self {
            CalcViewMode::Standard => (CALC_STANDARD_WIDTH, CALC_STANDARD_HEIGHT),
            CalcViewMode::Scientific => (CALC_SCIENTIFIC_WIDTH, CALC_SCIENTIFIC_HEIGHT),
        }
    }

    pub const fn dlu_size(self) -> (i32, i32) {
        match self {
            CalcViewMode::Standard => (CALC_STANDARD_DLU_W, CALC_STANDARD_DLU_H),
            CalcViewMode::Scientific => (CALC_SCIENTIFIC_DLU_W, CALC_SCIENTIFIC_DLU_H),
        }
    }
}

/// Number base in Scientific mode (`Hex`, `Dec`, `Oct`, `Bin`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcRadix {
    Hex,
    Dec,
    Oct,
    Bin,
}

impl CalcRadix {
    pub const fn base(self) -> u32 {
        match self {
            CalcRadix::Hex => 16,
            CalcRadix::Dec => 10,
            CalcRadix::Oct => 8,
            CalcRadix::Bin => 2,
        }
    }
}

/// Integer word size in `Hex` / `Oct` / `Bin` modes (`Qword`, `Dword`, `Word`, `Byte`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcWordSize {
    Qword,
    Dword,
    Word,
    Byte,
}

impl CalcWordSize {
    pub const fn bit_width(self) -> u32 {
        match self {
            CalcWordSize::Qword => 64,
            CalcWordSize::Dword => 32,
            CalcWordSize::Word => 16,
            CalcWordSize::Byte => 8,
        }
    }

    pub const fn mask(self) -> u64 {
        match self {
            CalcWordSize::Qword => u64::MAX,
            CalcWordSize::Dword => 0xFFFF_FFFF,
            CalcWordSize::Word => 0xFFFF,
            CalcWordSize::Byte => 0xFF,
        }
    }
}

/// Angle unit in `Dec` mode (`Degrees`, `Radians`, `Grads`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcAngleUnit {
    Degrees,
    Radians,
    Grads,
}

impl CalcAngleUnit {
    pub fn to_radians(self, v: f64) -> f64 {
        match self {
            CalcAngleUnit::Degrees => v * core_math::PI / 180.0,
            CalcAngleUnit::Radians => v,
            CalcAngleUnit::Grads => v * core_math::PI / 200.0,
        }
    }

    pub fn from_radians(self, r: f64) -> f64 {
        match self {
            CalcAngleUnit::Degrees => r * 180.0 / core_math::PI,
            CalcAngleUnit::Radians => r,
            CalcAngleUnit::Grads => r * 200.0 / core_math::PI,
        }
    }
}

/// Color group of an NT 5.1 Calculator button (matches `scidisp.c` button text colors).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcButtonColor {
    /// Blue (`RGB(0, 0, 255)`): digits `0-9`, `A-F`, `.`, `+/-`, `pi`.
    Blue,
    /// Red (`RGB(255, 0, 0)`): operators `/`, `*`, `-`, `+`, `=`, `MC`, `MR`, `MS`, `M+`, `Backspace`, `CE`, `C`, `Mod`, `Or`, `Lsh`, `And`, `Xor`, `Not`, `Int`.
    Red,
    /// Dark magenta (`RGB(128, 0, 128)`): scientific functions `F-E`, `dms`, `sin`, `cos`, `tan`, `(`, `Exp`, `x^y`, `x^3`, `x^2`, `)`, `ln`, `log`, `n!`, `1/x`.
    Magenta,
    /// Dark blue (`RGB(0, 0, 128)`): statistics buttons `Sta`, `Ave`, `Sum`, `s`, `Dat` and Standard `sqrt`, `%`.
    DarkBlue,
    /// System black: radio buttons and checkboxes.
    System,
}

/// Kind of control inside Calculator dialog layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcControlKind {
    DisplayEdit,
    PushButton,
    RadioButton,
    CheckBox,
    StatusBox,
}

/// Positioned control in Calculator's pixel coordinate space.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcControlLayout {
    pub id: u16,
    pub label: &'static str,
    pub kind: CalcControlKind,
    pub color: CalcButtonColor,
    pub dlu_rect: Rect,
    pub px_rect: Rect,
}

/// Scale a DLU rectangle from `calc.rc` into exact pixel coordinates for
/// Standard (`260x252`) or Scientific (`484x322`).
pub fn scale_calc_dlu_to_px(mode: CalcViewMode, dlu: Rect) -> Rect {
    let (pw, ph) = mode.window_size();
    let (dw, dh) = mode.dlu_size();
    let x0 = (dlu.x * pw) / dw;
    let y0 = (dlu.y * ph) / dh;
    let x1 = ((dlu.x + dlu.w) * pw) / dw;
    let y1 = ((dlu.y + dlu.h) * ph) / dh;
    Rect::new(x0, y0, (x1 - x0).max(1), (y1 - y0).max(1))
}

/// Exact Standard mode (`IDD_STANDARD`, `260x252`) control geometry from `calc.rc`.
pub fn calc_standard_layout() -> Vec<CalcControlLayout> {
    use calc_ids::*;
    let specs: &[(u16, &'static str, CalcControlKind, CalcButtonColor, Rect)] = &[
        (IDC_DISPLAY, "", CalcControlKind::DisplayEdit, CalcButtonColor::System, Rect::new(5, 1, 159, 14)),
        (IDC_MEMTEXT, "", CalcControlKind::StatusBox, CalcButtonColor::System, Rect::new(8, 24, 18, 16)),
        (IDC_BACK, "Backspace", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(36, 23, 42, 18)),
        (IDC_CENTR, "CE", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(80, 23, 41, 18)),
        (IDC_CLEAR, "C", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(123, 23, 41, 18)),
        // Memory column
        (IDC_MCLEAR, "MC", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(5, 45, 24, 18)),
        (IDC_RECALL, "MR", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(5, 65, 24, 18)),
        (IDC_STORE, "MS", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(5, 85, 24, 18)),
        (IDC_MPLUS, "M+", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(5, 105, 24, 18)),
        // Column 1: 7 4 1 0
        (IDC_7, "7", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(36, 45, 24, 18)),
        (IDC_4, "4", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(36, 65, 24, 18)),
        (IDC_1, "1", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(36, 85, 24, 18)),
        (IDC_0, "0", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(36, 105, 24, 18)),
        // Column 2: 8 5 2 +/-
        (IDC_8, "8", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(62, 45, 24, 18)),
        (IDC_5, "5", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(62, 65, 24, 18)),
        (IDC_2, "2", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(62, 85, 24, 18)),
        (IDC_SIGN, "+/-", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(62, 105, 24, 18)),
        // Column 3: 9 6 3 .
        (IDC_9, "9", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(88, 45, 24, 18)),
        (IDC_6, "6", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(88, 65, 24, 18)),
        (IDC_3, "3", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(88, 85, 24, 18)),
        (IDC_PNT, ".", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(88, 105, 24, 18)),
        // Column 4: / * - +
        (IDC_DIV, "/", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(114, 45, 24, 18)),
        (IDC_MUL, "*", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(114, 65, 24, 18)),
        (IDC_SUB, "-", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(114, 85, 24, 18)),
        (IDC_ADD, "+", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(114, 105, 24, 18)),
        // Column 5: sqrt % 1/x =
        (IDC_SQRT, "sqrt", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(140, 45, 24, 18)),
        (IDC_PERCENT, "%", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(140, 65, 24, 18)),
        (IDC_REC, "1/x", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(140, 85, 24, 18)),
        (IDC_EQU, "=", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(140, 105, 24, 18)),
    ];

    specs
        .iter()
        .map(|&(id, label, kind, color, dlu_rect)| CalcControlLayout {
            id,
            label,
            kind,
            color,
            dlu_rect,
            px_rect: scale_calc_dlu_to_px(CalcViewMode::Standard, dlu_rect),
        })
        .collect()
}

/// Exact Scientific mode (`IDD_SCIENTIFIC`, `484x322`) control geometry from `calc.rc`.
/// `radix` chooses whether the right radio group shows `Degrees/Radians/Grads` (`Dec`)
/// or `Qword/Dword/Word/Byte` (`Hex`/`Oct`/`Bin`).
pub fn calc_scientific_layout(radix: CalcRadix) -> Vec<CalcControlLayout> {
    use calc_ids::*;
    let mut specs: Vec<(u16, &'static str, CalcControlKind, CalcButtonColor, Rect)> = vec![
        (IDC_DISPLAY, "", CalcControlKind::DisplayEdit, CalcButtonColor::System, Rect::new(5, 1, 305, 14)),
        // Radix radio group
        (IDC_HEX, "Hex", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(8, 21, 30, 10)),
        (IDC_DEC, "Dec", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(41, 21, 30, 10)),
        (IDC_OCT, "Oct", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(74, 21, 30, 10)),
        (IDC_BIN, "Bin", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(107, 21, 30, 10)),
        // Inv / Hyp checkboxes
        (IDC_INV, "Inv", CalcControlKind::CheckBox, CalcButtonColor::System, Rect::new(8, 41, 34, 10)),
        (IDC_HYP, "Hyp", CalcControlKind::CheckBox, CalcButtonColor::System, Rect::new(49, 41, 34, 10)),
        // Status boxes + Backspace / CE / C
        (IDC_PARTEXT, "", CalcControlKind::StatusBox, CalcButtonColor::System, Rect::new(93, 38, 18, 16)),
        (IDC_MEMTEXT, "", CalcControlKind::StatusBox, CalcButtonColor::System, Rect::new(126, 38, 18, 16)),
        (IDC_BACK, "Backspace", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(177, 38, 43, 18)),
        (IDC_CENTR, "CE", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(222, 38, 43, 18)),
        (IDC_CLEAR, "C", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(267, 38, 43, 18)),
        // Stats column (x=5)
        (IDC_STAT, "Sta", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(5, 60, 24, 18)),
        (IDC_AVE, "Ave", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(5, 80, 24, 18)),
        (IDC_B_SUM, "Sum", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(5, 100, 24, 18)),
        (IDC_DEV, "s", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(5, 120, 24, 18)),
        (IDC_DATA, "Dat", CalcControlKind::PushButton, CalcButtonColor::DarkBlue, Rect::new(5, 140, 24, 18)),
        // Scientific col 1 (x=38)
        (IDC_FE, "F-E", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(38, 60, 24, 18)),
        (IDC_DMS, "dms", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(38, 80, 24, 18)),
        (IDC_SIN, "sin", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(38, 100, 24, 18)),
        (IDC_COS, "cos", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(38, 120, 24, 18)),
        (IDC_TAN, "tan", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(38, 140, 24, 18)),
        // Scientific col 2 (x=64)
        (IDC_OPENP, "(", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(64, 60, 24, 18)),
        (IDC_EXP, "Exp", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(64, 80, 24, 18)),
        (IDC_PWR, "x^y", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(64, 100, 24, 18)),
        (IDC_CUB, "x^3", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(64, 120, 24, 18)),
        (IDC_SQR, "x^2", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(64, 140, 24, 18)),
        // Scientific col 3 (x=90)
        (IDC_CLOSEP, ")", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(90, 60, 24, 18)),
        (IDC_LN, "ln", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(90, 80, 24, 18)),
        (IDC_LOG, "log", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(90, 100, 24, 18)),
        (IDC_FAC, "n!", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(90, 120, 24, 18)),
        (IDC_REC, "1/x", CalcControlKind::PushButton, CalcButtonColor::Magenta, Rect::new(90, 140, 24, 18)),
        // Memory + pi column (x=123)
        (IDC_MCLEAR, "MC", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(123, 60, 24, 18)),
        (IDC_RECALL, "MR", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(123, 80, 24, 18)),
        (IDC_STORE, "MS", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(123, 100, 24, 18)),
        (IDC_MPLUS, "M+", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(123, 120, 24, 18)),
        (IDC_PI, "pi", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(123, 140, 24, 18)),
        // Keypad col 1 (x=156)
        (IDC_7, "7", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(156, 60, 24, 18)),
        (IDC_4, "4", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(156, 80, 24, 18)),
        (IDC_1, "1", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(156, 100, 24, 18)),
        (IDC_0, "0", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(156, 120, 24, 18)),
        (IDC_A, "A", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(156, 140, 24, 18)),
        // Keypad col 2 (x=182)
        (IDC_8, "8", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(182, 60, 24, 18)),
        (IDC_5, "5", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(182, 80, 24, 18)),
        (IDC_2, "2", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(182, 100, 24, 18)),
        (IDC_SIGN, "+/-", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(182, 120, 24, 18)),
        (IDC_B, "B", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(182, 140, 24, 18)),
        // Keypad col 3 (x=208)
        (IDC_9, "9", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(208, 60, 24, 18)),
        (IDC_6, "6", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(208, 80, 24, 18)),
        (IDC_3, "3", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(208, 100, 24, 18)),
        (IDC_PNT, ".", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(208, 120, 24, 18)),
        (IDC_C, "C", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(208, 140, 24, 18)),
        // Operators col 1 (x=234)
        (IDC_DIV, "/", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(234, 60, 24, 18)),
        (IDC_MUL, "*", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(234, 80, 24, 18)),
        (IDC_SUB, "-", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(234, 100, 24, 18)),
        (IDC_ADD, "+", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(234, 120, 24, 18)),
        (IDC_D, "D", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(234, 140, 24, 18)),
        // Operators col 2 (x=260)
        (IDC_MOD, "Mod", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(260, 60, 24, 18)),
        (IDC_OR, "Or", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(260, 80, 24, 18)),
        (IDC_LSHF, "Lsh", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(260, 100, 24, 18)),
        (IDC_EQU, "=", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(260, 120, 24, 18)),
        (IDC_E, "E", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(260, 140, 24, 18)),
        // Operators col 3 (x=286)
        (IDC_AND, "And", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(286, 60, 24, 18)),
        (IDC_XOR, "Xor", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(286, 80, 24, 18)),
        (IDC_COM, "Not", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(286, 100, 24, 18)),
        (IDC_CHOP, "Int", CalcControlKind::PushButton, CalcButtonColor::Red, Rect::new(286, 120, 24, 18)),
        (IDC_F, "F", CalcControlKind::PushButton, CalcButtonColor::Blue, Rect::new(286, 140, 24, 18)),
    ];

    if radix == CalcRadix::Dec {
        specs.push((IDC_DEG, "Degrees", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(150, 21, 41, 10)));
        specs.push((IDC_RAD, "Radians", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(204, 21, 41, 10)));
        specs.push((IDC_GRAD, "Grads", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(258, 21, 41, 10)));
    } else {
        specs.push((IDC_QWORD, "Qword", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(150, 21, 38, 10)));
        specs.push((IDC_DWORD, "Dword", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(190, 21, 38, 10)));
        specs.push((IDC_WORD, "Word", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(230, 21, 38, 10)));
        specs.push((IDC_BYTE, "Byte", CalcControlKind::RadioButton, CalcButtonColor::System, Rect::new(270, 21, 38, 10)));
    }

    specs
        .into_iter()
        .map(|(id, label, kind, color, dlu_rect)| CalcControlLayout {
            id,
            label,
            kind,
            color,
            dlu_rect,
            px_rect: scale_calc_dlu_to_px(CalcViewMode::Scientific, dlu_rect),
        })
        .collect()
}

/// Binary operator supported by NT 5.1 Calculator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcBinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
    Root,
    And,
    Or,
    Xor,
    Lsh,
    Rsh,
}

impl CalcBinaryOp {
    const fn precedence(self) -> u8 {
        match self {
            CalcBinaryOp::Or | CalcBinaryOp::Xor => 1,
            CalcBinaryOp::And => 2,
            CalcBinaryOp::Add | CalcBinaryOp::Sub => 3,
            CalcBinaryOp::Mul | CalcBinaryOp::Div | CalcBinaryOp::Mod | CalcBinaryOp::Lsh | CalcBinaryOp::Rsh => 4,
            CalcBinaryOp::Pow | CalcBinaryOp::Root => 5,
        }
    }
}

/// Unary operation supported by NT 5.1 Calculator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcUnaryOp {
    Sin,
    Cos,
    Tan,
    Ln,
    Log10,
    Square,
    Cube,
    Sqrt,
    Factorial,
    Reciprocal,
    Dms,
    IntPart,
    BitNot,
    Pi,
    Percent,
}

/// Floating-point Statistics Box (`IDD_SB`, `scistat.c`).
#[derive(Debug, Clone, PartialEq)]
pub struct CalcStatisticsBox {
    pub open: bool,
    pub items: Vec<f64>,
    pub selected: Option<usize>,
}

impl Default for CalcStatisticsBox {
    fn default() -> Self {
        Self::new()
    }
}

impl CalcStatisticsBox {
    pub fn new() -> Self {
        Self {
            open: false,
            items: Vec::new(),
            selected: None,
        }
    }

    pub fn count(&self) -> usize {
        self.items.len()
    }

    /// `Dat` button: append current calculator value.
    pub fn push_data(&mut self, value: f64) {
        self.items.push(value);
        self.selected = Some(self.items.len() - 1);
    }

    /// `CD` button: delete selected item.
    pub fn clear_selected(&mut self) -> bool {
        if let Some(idx) = self.selected {
            if idx < self.items.len() {
                self.items.remove(idx);
                self.selected = if self.items.is_empty() {
                    None
                } else {
                    Some(idx.min(self.items.len() - 1))
                };
                return true;
            }
        }
        false
    }

    /// `CAD` button: clear all data.
    pub fn clear_all(&mut self) {
        self.items.clear();
        self.selected = None;
    }

    /// `LOAD` button: return currently selected item.
    pub fn load_selected(&self) -> Option<f64> {
        self.selected.and_then(|i| self.items.get(i).copied())
    }

    /// `Sum` (or `Inv + Sum` for sum of squares).
    pub fn sum(&self, inv_squares: bool) -> f64 {
        if inv_squares {
            self.items.iter().map(|&x| x * x).sum()
        } else {
            self.items.iter().sum()
        }
    }

    /// `Ave` (or `Inv + Ave` for mean of squares).
    pub fn average(&self, inv_squares: bool) -> Option<f64> {
        if self.items.is_empty() {
            return None;
        }
        Some(self.sum(inv_squares) / (self.items.len() as f64))
    }

    /// `s` (sample standard deviation with `n - 1`; `Inv + s` uses population `n`).
    pub fn std_dev(&self, population_inv: bool) -> Option<f64> {
        let n = self.items.len();
        if n == 0 || (!population_inv && n < 2) {
            return None;
        }
        let mean = self.sum(false) / (n as f64);
        let sq_diff: f64 = self.items.iter().map(|&x| (x - mean) * (x - mean)).sum();
        let denom = if population_inv { n as f64 } else { (n - 1) as f64 };
        Some(core_math::sqrt(sq_diff / denom))
    }
}

/// Complete NT 5.1 Calculator (`calc.exe`) engine and UI state.
#[derive(Debug, Clone)]
pub struct Nt51Calculator {
    pub view_mode: CalcViewMode,
    pub radix: CalcRadix,
    pub word_size: CalcWordSize,
    pub angle_unit: CalcAngleUnit,
    pub inv: bool,
    pub hyp: bool,
    pub digit_grouping: bool,
    pub scientific_notation: bool,
    pub stats: CalcStatisticsBox,
    pub current: f64,
    pub memory: f64,
    pub has_memory: bool,
    pub error: Option<&'static str>,
    entry_digits: String,
    entering: bool,
    entering_exp: bool,
    exp_digits: String,
    exp_negative: bool,
    val_stack: Vec<f64>,
    op_stack: Vec<CalcBinaryOp>,
    paren_markers: Vec<usize>,
}

impl Default for Nt51Calculator {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51Calculator {
    pub fn new() -> Self {
        Self {
            view_mode: CalcViewMode::Standard,
            radix: CalcRadix::Dec,
            word_size: CalcWordSize::Qword,
            angle_unit: CalcAngleUnit::Degrees,
            inv: false,
            hyp: false,
            digit_grouping: false,
            scientific_notation: false,
            stats: CalcStatisticsBox::new(),
            current: 0.0,
            memory: 0.0,
            has_memory: false,
            error: None,
            entry_digits: String::new(),
            entering: false,
            entering_exp: false,
            exp_digits: String::new(),
            exp_negative: false,
            val_stack: Vec::new(),
            op_stack: Vec::new(),
            paren_markers: Vec::new(),
        }
    }

    /// Return the active layout for the current view mode and radix.
    pub fn layout(&self) -> Vec<CalcControlLayout> {
        match self.view_mode {
            CalcViewMode::Standard => calc_standard_layout(),
            CalcViewMode::Scientific => calc_scientific_layout(self.radix),
        }
    }

    /// Exact window dimensions `(width, height)` in pixels.
    pub const fn window_size(&self) -> (i32, i32) {
        self.view_mode.window_size()
    }

    /// Current parenthesis nesting depth (shown in `IDC_PARTEXT` as `(=N`).
    pub fn paren_depth(&self) -> usize {
        self.paren_markers.len()
    }

    /// Text displayed in `IDC_PARTEXT`.
    pub fn paren_indicator(&self) -> String {
        if self.paren_markers.is_empty() {
            String::new()
        } else {
            format!("(={}", self.paren_markers.len())
        }
    }

    /// Text displayed in `IDC_MEMTEXT`.
    pub const fn memory_indicator(&self) -> &'static str {
        if self.has_memory { "M" } else { "" }
    }

    /// Switch between Standard and Scientific mode (resets radix to Dec in Standard).
    pub fn set_view_mode(&mut self, mode: CalcViewMode) {
        self.view_mode = mode;
        if mode == CalcViewMode::Standard {
            self.radix = CalcRadix::Dec;
            self.inv = false;
            self.hyp = false;
            self.scientific_notation = false;
            self.stats.open = false;
        }
    }

    /// Switch number base (`Hex`, `Dec`, `Oct`, `Bin`).
    pub fn set_radix(&mut self, radix: CalcRadix) {
        self.commit_entry();
        self.radix = radix;
        if radix != CalcRadix::Dec {
            self.current = (self.current_masked_u64()) as f64;
            self.scientific_notation = false;
        }
    }

    /// Switch integer word size (`Qword`, `Dword`, `Word`, `Byte`).
    pub fn set_word_size(&mut self, word_size: CalcWordSize) {
        self.commit_entry();
        self.word_size = word_size;
        if self.radix != CalcRadix::Dec {
            self.current = (self.current_masked_u64()) as f64;
        }
    }

    /// Switch angle unit (`Degrees`, `Radians`, `Grads`).
    pub fn set_angle_unit(&mut self, unit: CalcAngleUnit) {
        self.angle_unit = unit;
    }

    /// Toggle `Digit grouping` (`View -> Digit grouping`).
    pub fn toggle_digit_grouping(&mut self) {
        self.digit_grouping = !self.digit_grouping;
    }

    /// Toggle `F-E` scientific notation display (`Dec` mode only).
    pub fn toggle_fe(&mut self) {
        if self.radix == CalcRadix::Dec {
            self.commit_entry();
            self.scientific_notation = !self.scientific_notation;
        }
    }

    /// Check whether a control ID is enabled in the current mode/radix/stat state.
    pub fn is_control_enabled(&self, id: u16) -> bool {
        use calc_ids::*;
        match id {
            IDC_AVE | IDC_B_SUM | IDC_DEV | IDC_DATA => self.stats.open,
            IDC_A..=IDC_F => self.radix == CalcRadix::Hex,
            IDC_8 | IDC_9 => matches!(self.radix, CalcRadix::Hex | CalcRadix::Dec),
            IDC_2..=IDC_7 => self.radix != CalcRadix::Bin,
            IDC_PNT | IDC_FE | IDC_EXP | IDC_DMS | IDC_SIN | IDC_COS | IDC_TAN | IDC_LN
            | IDC_LOG | IDC_PI => self.radix == CalcRadix::Dec,
            _ => true,
        }
    }

    /// Press a digit `0..=15` (`0-9`, `A-F`).
    pub fn press_digit(&mut self, digit: u8) {
        if self.error.is_some() {
            self.clear_all();
        }
        if (digit as u32) >= self.radix.base() {
            return;
        }
        if self.entering_exp {
            if digit <= 9 && self.exp_digits.len() < 3 {
                self.exp_digits.push((b'0' + digit) as char);
                self.update_entry_value();
            }
            return;
        }
        if !self.entering {
            self.entry_digits.clear();
            self.entering = true;
        }
        let ch = if digit < 10 {
            (b'0' + digit) as char
        } else {
            (b'A' + (digit - 10)) as char
        };
        if self.entry_digits == "0" && digit != 0 {
            self.entry_digits.clear();
        }
        if self.entry_digits != "0" || digit != 0 {
            self.entry_digits.push(ch);
        }
        self.update_entry_value();
    }

    /// Press `.` decimal point (`Dec` mode only).
    pub fn press_decimal_point(&mut self) {
        if self.radix != CalcRadix::Dec || self.entering_exp {
            return;
        }
        if self.error.is_some() {
            self.clear_all();
        }
        if !self.entering {
            self.entry_digits = String::from("0.");
            self.entering = true;
        } else if !self.entry_digits.contains('.') {
            if self.entry_digits.is_empty() {
                self.entry_digits.push('0');
            }
            self.entry_digits.push('.');
        }
        self.update_entry_value();
    }

    /// Press `Exp` to start entering a base-10 exponent (`Dec` mode only).
    pub fn press_exp(&mut self) {
        if self.radix != CalcRadix::Dec || self.error.is_some() {
            return;
        }
        if !self.entering {
            self.entry_digits = format_plain_dec(self.current);
            self.entering = true;
        }
        if !self.entering_exp {
            self.entering_exp = true;
            self.exp_digits.clear();
            self.exp_negative = false;
        }
    }

    /// Press `+/-` sign toggle.
    pub fn press_sign(&mut self) {
        if self.error.is_some() {
            return;
        }
        if self.entering_exp {
            self.exp_negative = !self.exp_negative;
            self.update_entry_value();
            return;
        }
        if self.radix != CalcRadix::Dec {
            let masked = self.current_masked_u64();
            let negated = masked.wrapping_neg() & self.word_size.mask();
            self.current = negated as f64;
            self.entering = false;
            return;
        }
        if self.entering {
            if self.entry_digits.starts_with('-') {
                self.entry_digits.remove(0);
            } else if !self.entry_digits.is_empty() && self.entry_digits != "0" {
                self.entry_digits.insert(0, '-');
            }
            self.update_entry_value();
        } else if self.current != 0.0 {
            self.current = -self.current;
        }
    }

    /// Press `Backspace`.
    pub fn press_backspace(&mut self) {
        if !self.entering || self.error.is_some() {
            return;
        }
        if self.entering_exp {
            if self.exp_digits.pop().is_none() {
                self.entering_exp = false;
                self.exp_negative = false;
            }
            self.update_entry_value();
            return;
        }
        self.entry_digits.pop();
        if self.entry_digits.is_empty() || self.entry_digits == "-" {
            self.entry_digits.clear();
            self.current = 0.0;
        } else {
            self.update_entry_value();
        }
    }

    /// Press `CE` (Clear Entry).
    pub fn clear_entry(&mut self) {
        self.entry_digits.clear();
        self.entering = false;
        self.entering_exp = false;
        self.exp_digits.clear();
        self.exp_negative = false;
        self.current = 0.0;
        self.error = None;
    }

    /// Press `C` (Clear All).
    pub fn clear_all(&mut self) {
        self.clear_entry();
        self.val_stack.clear();
        self.op_stack.clear();
        self.paren_markers.clear();
        self.inv = false;
        self.hyp = false;
    }

    /// Open or focus Statistics Box (`Sta` button).
    pub fn press_sta(&mut self) {
        self.stats.open = true;
    }

    /// Close Statistics Box (disables `Ave`, `Sum`, `s`, `Dat`).
    pub fn close_stats_box(&mut self) {
        self.stats.open = false;
    }

    /// `Dat` button: push current display value into Statistics Box.
    pub fn press_dat(&mut self) {
        if !self.stats.open || self.error.is_some() {
            return;
        }
        self.commit_entry();
        self.stats.push_data(self.current);
    }

    /// `Ave` button (`Inv` = mean of squares).
    pub fn press_ave(&mut self) {
        if !self.stats.open {
            return;
        }
        let inv = self.take_inv();
        self.hyp = false;
        if let Some(v) = self.stats.average(inv) {
            self.set_result(v);
        } else {
            self.error = Some("Invalid input for function.");
        }
    }

    /// `Sum` button (`Inv` = sum of squares).
    pub fn press_sum(&mut self) {
        if !self.stats.open {
            return;
        }
        let inv = self.take_inv();
        self.hyp = false;
        self.set_result(self.stats.sum(inv));
    }

    /// `s` button (sample std dev; `Inv` = population std dev).
    pub fn press_std_dev(&mut self) {
        if !self.stats.open {
            return;
        }
        let inv = self.take_inv();
        self.hyp = false;
        if let Some(v) = self.stats.std_dev(inv) {
            self.set_result(v);
        } else {
            self.error = Some("Invalid input for function.");
        }
    }

    /// Memory buttons: `MC`, `MR`, `MS`, `M+`.
    pub fn memory_clear(&mut self) {
        self.memory = 0.0;
        self.has_memory = false;
    }

    pub fn memory_recall(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.set_result(self.memory);
    }

    pub fn memory_store(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.commit_entry();
        self.memory = self.current;
        self.has_memory = self.memory != 0.0;
    }

    pub fn memory_add(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.commit_entry();
        self.memory += self.current;
        self.has_memory = self.memory != 0.0;
    }

    /// Open parenthesis `(` (up to 25 levels as in NT 5.1 `scicalc.h`).
    pub fn press_open_paren(&mut self) {
        if self.error.is_some() || self.paren_markers.len() >= 25 {
            return;
        }
        self.paren_markers.push(self.op_stack.len());
    }

    /// Close parenthesis `)`.
    pub fn press_close_paren(&mut self) {
        if self.error.is_some() {
            return;
        }
        let Some(marker) = self.paren_markers.pop() else {
            return;
        };
        self.commit_entry();
        while self.op_stack.len() > marker {
            if !self.apply_top_op() {
                return;
            }
        }
    }

    /// Press a binary operator (`+`, `-`, `*`, `/`, `Mod`, `x^y`, `And`, `Or`, `Xor`, `Lsh`).
    pub fn press_binary(&mut self, mut op: CalcBinaryOp) {
        if self.error.is_some() {
            return;
        }
        let inv = self.take_inv();
        self.hyp = false;
        if inv {
            op = match op {
                CalcBinaryOp::Pow => CalcBinaryOp::Root,
                CalcBinaryOp::Lsh => CalcBinaryOp::Rsh,
                other => other,
            };
        }
        self.commit_entry();
        let floor_idx = self.paren_markers.last().copied().unwrap_or(0);
        if self.view_mode == CalcViewMode::Scientific {
            while self.op_stack.len() > floor_idx {
                let top = *self.op_stack.last().unwrap();
                if top.precedence() >= op.precedence() {
                    if !self.apply_top_op() {
                        return;
                    }
                } else {
                    break;
                }
            }
        } else if self.op_stack.len() > floor_idx {
            // Standard mode evaluates left-to-right without operator precedence.
            if !self.apply_top_op() {
                return;
            }
        }
        self.val_stack.push(self.current);
        self.op_stack.push(op);
    }

    /// Press `=` to evaluate pending operations.
    pub fn press_equals(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.commit_entry();
        self.paren_markers.clear();
        while !self.op_stack.is_empty() {
            if !self.apply_top_op() {
                return;
            }
        }
        self.inv = false;
        self.hyp = false;
    }

    /// Press a unary function button (`sin`, `cos`, `tan`, `ln`, `log`, `x^2`, `x^3`, `n!`, `1/x`, `dms`, `Int`, `Not`, `pi`, `%`, `sqrt`).
    pub fn press_unary(&mut self, op: CalcUnaryOp) {
        if self.error.is_some() {
            return;
        }
        self.commit_entry();
        let inv = self.take_inv();
        let hyp = self.take_hyp();
        let x = self.current;

        let res = match op {
            CalcUnaryOp::Sin => match (inv, hyp) {
                (false, false) => core_math::sin(self.angle_unit.to_radians(x)),
                (true, false) => self.angle_unit.from_radians(core_math::asin(x)),
                (false, true) => core_math::sinh(x),
                (true, true) => core_math::asinh(x),
            },
            CalcUnaryOp::Cos => match (inv, hyp) {
                (false, false) => core_math::cos(self.angle_unit.to_radians(x)),
                (true, false) => self.angle_unit.from_radians(core_math::acos(x)),
                (false, true) => core_math::cosh(x),
                (true, true) => core_math::acosh(x),
            },
            CalcUnaryOp::Tan => match (inv, hyp) {
                (false, false) => core_math::tan(self.angle_unit.to_radians(x)),
                (true, false) => self.angle_unit.from_radians(core_math::atan(x)),
                (false, true) => core_math::tanh(x),
                (true, true) => core_math::atanh(x),
            },
            CalcUnaryOp::Ln => {
                if inv {
                    core_math::exp(x)
                } else {
                    core_math::ln(x)
                }
            }
            CalcUnaryOp::Log10 => {
                if inv {
                    core_math::pow(10.0, x)
                } else {
                    core_math::log10(x)
                }
            }
            CalcUnaryOp::Square => {
                if inv {
                    core_math::sqrt(x)
                } else {
                    x * x
                }
            }
            CalcUnaryOp::Cube => {
                if inv {
                    core_math::cbrt(x)
                } else {
                    x * x * x
                }
            }
            CalcUnaryOp::Sqrt => core_math::sqrt(x),
            CalcUnaryOp::Factorial => {
                if x < 0.0 || core_math::abs(x - core_math::trunc(x)) > 1e-12 || x > 170.0 {
                    f64::NAN
                } else {
                    let n = x as u64;
                    let mut acc = 1.0;
                    for i in 2..=n {
                        acc *= i as f64;
                    }
                    acc
                }
            }
            CalcUnaryOp::Reciprocal => {
                if x == 0.0 {
                    self.error = Some("Cannot divide by zero.");
                    return;
                }
                1.0 / x
            }
            CalcUnaryOp::Dms => {
                if inv {
                    // DMS (dd.mmss) -> decimal degrees
                    let sign = if x < 0.0 { -1.0 } else { 1.0 };
                    let ax = core_math::abs(x);
                    let deg = core_math::trunc(ax);
                    let rem = (ax - deg) * 100.0;
                    let min = core_math::trunc(rem + 1e-9);
                    let sec = (rem - min) * 100.0;
                    sign * (deg + min / 60.0 + sec / 3600.0)
                } else {
                    // decimal degrees -> DMS (dd.mmss)
                    let sign = if x < 0.0 { -1.0 } else { 1.0 };
                    let ax = core_math::abs(x);
                    let deg = core_math::trunc(ax);
                    let min_f = (ax - deg) * 60.0;
                    let min = core_math::trunc(min_f + 1e-9);
                    let sec = (min_f - min) * 60.0;
                    sign * (deg + min / 100.0 + sec / 10_000.0)
                }
            }
            CalcUnaryOp::IntPart => {
                if inv {
                    x - core_math::trunc(x)
                } else {
                    core_math::trunc(x)
                }
            }
            CalcUnaryOp::BitNot => {
                let v = self.current_masked_u64();
                ((!v) & self.word_size.mask()) as f64
            }
            CalcUnaryOp::Pi => {
                if inv {
                    2.0 * core_math::PI
                } else {
                    core_math::PI
                }
            }
            CalcUnaryOp::Percent => {
                if let Some(&base) = self.val_stack.last() {
                    base * x / 100.0
                } else {
                    0.0
                }
            }
        };

        if !res.is_finite() {
            self.error = Some("Invalid input for function.");
        } else {
            self.set_result(res);
        }
    }

    /// Format the current value for `IDC_DISPLAY` honoring radix, word size,
    /// `Digit grouping`, and `F-E` scientific notation.
    pub fn display_text(&self) -> String {
        if let Some(err) = self.error {
            return err.to_string();
        }
        if self.radix != CalcRadix::Dec {
            let masked = self.current_masked_u64();
            let raw = match self.radix {
                CalcRadix::Hex => format!("{masked:X}"),
                CalcRadix::Oct => format!("{masked:o}"),
                CalcRadix::Bin => format!("{masked:b}"),
                CalcRadix::Dec => unreachable!(),
            };
            return if self.digit_grouping {
                let group = if self.radix == CalcRadix::Oct { 3 } else { 4 };
                group_digits(&raw, group, ' ')
            } else {
                raw
            };
        }
        if self.entering_exp {
            let sign = if self.exp_negative { '-' } else { '+' };
            let exp_str = if self.exp_digits.is_empty() {
                "0"
            } else {
                self.exp_digits.as_str()
            };
            return format!("{}e{}{}", self.entry_digits, sign, exp_str);
        }
        if self.scientific_notation {
            return format_scientific(self.current);
        }
        let plain = if self.entering && !self.entry_digits.is_empty() {
            self.entry_digits.clone()
        } else {
            format_plain_dec(self.current)
        };
        if self.digit_grouping {
            group_decimal(&plain)
        } else {
            plain
        }
    }

    fn current_masked_u64(&self) -> u64 {
        let truncated = core_math::trunc(self.current);
        let raw = if truncated < 0.0 {
            (truncated as i64) as u64
        } else {
            truncated as u64
        };
        raw & self.word_size.mask()
    }

    fn take_inv(&mut self) -> bool {
        let v = self.inv;
        self.inv = false;
        v
    }

    fn take_hyp(&mut self) -> bool {
        let v = self.hyp;
        self.hyp = false;
        v
    }

    fn set_result(&mut self, value: f64) {
        self.current = if self.radix == CalcRadix::Dec {
            if core_math::abs(value) < 1e-15 { 0.0 } else { value }
        } else {
            ((core_math::trunc(value) as i64 as u64) & self.word_size.mask()) as f64
        };
        self.entering = false;
        self.entering_exp = false;
        self.entry_digits.clear();
        self.exp_digits.clear();
    }

    fn commit_entry(&mut self) {
        if self.entering {
            self.update_entry_value();
            self.entering = false;
            self.entering_exp = false;
        }
    }

    fn update_entry_value(&mut self) {
        if self.radix != CalcRadix::Dec {
            if let Ok(v) = u64::from_str_radix(&self.entry_digits, self.radix.base()) {
                self.current = (v & self.word_size.mask()) as f64;
            }
            return;
        }
        if let Ok(mut v) = self.entry_digits.parse::<f64>() {
            if self.entering_exp && !self.exp_digits.is_empty() {
                if let Ok(e) = self.exp_digits.parse::<i32>() {
                    let signed_e = if self.exp_negative { -e } else { e };
                    v *= core_math::pow(10.0, signed_e as f64);
                }
            }
            self.current = v;
        }
    }

    fn apply_top_op(&mut self) -> bool {
        let Some(op) = self.op_stack.pop() else {
            return true;
        };
        let lhs = self.val_stack.pop().unwrap_or(0.0);
        let rhs = self.current;
        let mask = self.word_size.mask();
        let res = match op {
            CalcBinaryOp::Add => lhs + rhs,
            CalcBinaryOp::Sub => lhs - rhs,
            CalcBinaryOp::Mul => lhs * rhs,
            CalcBinaryOp::Div => {
                if rhs == 0.0 {
                    self.error = Some("Cannot divide by zero.");
                    return false;
                }
                lhs / rhs
            }
            CalcBinaryOp::Mod => {
                if rhs == 0.0 {
                    self.error = Some("Cannot divide by zero.");
                    return false;
                }
                lhs - core_math::trunc(lhs / rhs) * rhs
            }
            CalcBinaryOp::Pow => core_math::pow(lhs, rhs),
            CalcBinaryOp::Root => {
                if rhs == 0.0 {
                    self.error = Some("Invalid input for function.");
                    return false;
                }
                core_math::pow(lhs, 1.0 / rhs)
            }
            CalcBinaryOp::And => (((lhs as i64 as u64) & (rhs as i64 as u64)) & mask) as f64,
            CalcBinaryOp::Or => (((lhs as i64 as u64) | (rhs as i64 as u64)) & mask) as f64,
            CalcBinaryOp::Xor => (((lhs as i64 as u64) ^ (rhs as i64 as u64)) & mask) as f64,
            CalcBinaryOp::Lsh => {
                let shift = (rhs as u32).min(63);
                (((lhs as i64 as u64).wrapping_shl(shift)) & mask) as f64
            }
            CalcBinaryOp::Rsh => {
                let shift = (rhs as u32).min(63);
                (((lhs as i64 as u64) & mask).wrapping_shr(shift)) as f64
            }
        };
        if !res.is_finite() {
            self.error = Some("Result of function is undefined.");
            return false;
        }
        self.set_result(res);
        true
    }
}

fn format_plain_dec(v: f64) -> String {
    if v == 0.0 {
        return String::from("0");
    }
    let rounded = core_math::round(v);
    if core_math::abs(v - rounded) < 1e-11 && core_math::abs(rounded) < 1e15 {
        return format!("{}", rounded as i64);
    }
    let s = format!("{v:.10}");
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" {
        String::from("0")
    } else {
        trimmed.to_string()
    }
}

fn format_scientific(v: f64) -> String {
    if v == 0.0 {
        return String::from("0.e+0");
    }
    let sign = if v < 0.0 { "-" } else { "" };
    let av = core_math::abs(v);
    let exp = core_math::floor(core_math::log10(av)) as i32;
    let mant = av / core_math::pow(10.0, exp as f64);
    let mant_str = format_plain_dec(mant);
    let exp_sign = if exp >= 0 { '+' } else { '-' };
    let exp_abs = exp.unsigned_abs();
    format!("{sign}{mant_str}e{exp_sign}{exp_abs}")
}

fn group_digits(digits: &str, group_size: usize, sep: char) -> String {
    let mut out = String::with_capacity(digits.len() + digits.len() / group_size);
    let len = digits.len();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i) % group_size == 0 {
            out.push(sep);
        }
        out.push(ch);
    }
    out
}

fn group_decimal(s: &str) -> String {
    let (neg, rest) = if let Some(r) = s.strip_prefix('-') {
        ("-", r)
    } else {
        ("", s)
    };
    if let Some((int_part, frac_part)) = rest.split_once('.') {
        format!("{}{}.{}", neg, group_digits(int_part, 3, ','), frac_part)
    } else {
        format!("{}{}", neg, group_digits(rest, 3, ','))
    }
}

// ============================================================================
// 2. NT 5.1 Character Map (`charmap.exe` / `charmap.rc` / `charmap.dlg`)
// ============================================================================

/// Real 20x10 Unicode character grid dimensions for Windows XP Character Map.
pub const CHARMAP_GRID_COLS: usize = 20;
pub const CHARMAP_GRID_ROWS: usize = 10;
pub const CHARMAP_VISIBLE_CELLS: usize = CHARMAP_GRID_COLS * CHARMAP_GRID_ROWS;

/// Default Character Map window size and grid geometry in pixels.
pub const CHARMAP_WINDOW_WIDTH: i32 = 468;
pub const CHARMAP_WINDOW_HEIGHT: i32 = 344;
pub const CHARMAP_CELL_W: i32 = 21;
pub const CHARMAP_CELL_H: i32 = 22;

/// Built-in font families supported in Character Map's font selector.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CharMapFont {
    Tahoma,
    SegoeUi,
    Arial,
    CourierNew,
    Wingdings,
}

impl CharMapFont {
    pub const ALL: [CharMapFont; 5] = [
        CharMapFont::Tahoma,
        CharMapFont::SegoeUi,
        CharMapFont::Arial,
        CharMapFont::CourierNew,
        CharMapFont::Wingdings,
    ];

    pub const fn face_name(self) -> &'static str {
        match self {
            CharMapFont::Tahoma => "Tahoma",
            CharMapFont::SegoeUi => "Segoe UI",
            CharMapFont::Arial => "Arial",
            CharMapFont::CourierNew => "Courier New",
            CharMapFont::Wingdings => "Wingdings",
        }
    }

    pub const fn is_symbol_font(self) -> bool {
        matches!(self, CharMapFont::Wingdings)
    }
}

/// Unicode subset descriptor from `ucharmap/charmap.c` (`USUBSET aSubsetData[]`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct UnicodeSubset {
    pub name: &'static str,
    pub begin: u32,
    pub end: u32,
}

pub const CHARMAP_SUBSETS: &[UnicodeSubset] = &[
    UnicodeSubset { name: "Latin-1", begin: 0x0020, end: 0x00FF },
    UnicodeSubset { name: "Latin Extended-A", begin: 0x0100, end: 0x017F },
    UnicodeSubset { name: "Latin Extended-B", begin: 0x0180, end: 0x024F },
    UnicodeSubset { name: "Basic Greek", begin: 0x0370, end: 0x03CF },
    UnicodeSubset { name: "Cyrillic", begin: 0x0400, end: 0x04FF },
    UnicodeSubset { name: "Hebrew", begin: 0x0590, end: 0x05FF },
    UnicodeSubset { name: "General Punctuation", begin: 0x2000, end: 0x206F },
    UnicodeSubset { name: "Currency Symbols", begin: 0x20A0, end: 0x20CF },
    UnicodeSubset { name: "Letterlike Symbols", begin: 0x2100, end: 0x214F },
    UnicodeSubset { name: "Arrows", begin: 0x2190, end: 0x21FF },
    UnicodeSubset { name: "Mathematical Operators", begin: 0x2200, end: 0x22FF },
    UnicodeSubset { name: "Box Drawing", begin: 0x2500, end: 0x257F },
    UnicodeSubset { name: "Geometric Shapes", begin: 0x25A0, end: 0x25FF },
    UnicodeSubset { name: "Dingbats", begin: 0x2700, end: 0x27BF },
];

/// Magnified selected glyph popup (`SYCM.dxpMag` / `dypMag` in `charmap.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CharMapMagnifier {
    pub visible: bool,
    pub codepoint: u32,
    pub cell_col: usize,
    pub cell_row: usize,
    pub popup_rect: Rect,
}

/// Complete NT 5.1 Character Map (`charmap.exe`) state.
#[derive(Debug, Clone)]
pub struct Nt51CharMap {
    pub font: CharMapFont,
    pub subset_index: usize,
    pub scroll_row: usize,
    pub selected_index: usize,
    pub magnifier_active: bool,
    pub copy_buffer: String,
    pub clipboard: String,
    codepoints: Vec<u32>,
}

impl Default for Nt51CharMap {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51CharMap {
    pub fn new() -> Self {
        let mut map = Self {
            font: CharMapFont::Tahoma,
            subset_index: 0,
            scroll_row: 0,
            selected_index: 0,
            magnifier_active: false,
            copy_buffer: String::new(),
            clipboard: String::new(),
            codepoints: Vec::new(),
        };
        map.rebuild_codepoints();
        map
    }

    /// Layout rectangles for the Character Map controls.
    pub fn grid_rect(&self) -> Rect {
        Rect::new(
            12,
            40,
            (CHARMAP_GRID_COLS as i32) * CHARMAP_CELL_W,
            (CHARMAP_GRID_ROWS as i32) * CHARMAP_CELL_H,
        )
    }

    pub fn select_button_rect(&self) -> Rect {
        Rect::new(262, 272, 62, 23)
    }

    pub fn copy_button_rect(&self) -> Rect {
        Rect::new(330, 272, 62, 23)
    }

    pub fn status_bar_rect(&self) -> Rect {
        Rect::new(0, CHARMAP_WINDOW_HEIGHT - 22, CHARMAP_WINDOW_WIDTH, 22)
    }

    /// Change the active font (`Tahoma`, `Segoe UI`, `Arial`, `Courier New`, `Wingdings`).
    pub fn set_font(&mut self, font: CharMapFont) {
        self.font = font;
        self.scroll_row = 0;
        self.selected_index = 0;
        self.magnifier_active = false;
        self.rebuild_codepoints();
    }

    /// Change active Unicode subset (`ID_UNICODESUBSET`).
    pub fn set_subset(&mut self, subset_index: usize) {
        if subset_index < CHARMAP_SUBSETS.len() {
            self.subset_index = subset_index;
            self.scroll_row = 0;
            self.selected_index = 0;
            self.magnifier_active = false;
            self.rebuild_codepoints();
        }
    }

    pub fn next_subset(&mut self) {
        let next = (self.subset_index + 1) % CHARMAP_SUBSETS.len();
        self.set_subset(next);
    }

    pub fn prev_subset(&mut self) {
        let prev = if self.subset_index == 0 {
            CHARMAP_SUBSETS.len() - 1
        } else {
            self.subset_index - 1
        };
        self.set_subset(prev);
    }

    fn rebuild_codepoints(&mut self) {
        self.codepoints.clear();
        if self.font.is_symbol_font() {
            // Wingdings symbol range: 0x0021..=0x00FF (223 printable symbol slots).
            for cp in 0x0021u32..=0x00FFu32 {
                self.codepoints.push(cp);
            }
            return;
        }
        let subset = CHARMAP_SUBSETS[self.subset_index];
        for cp in subset.begin..=subset.end {
            // Skip C1 control characters 0x007F..=0x009F as in NT 5.1 charmap.
            if (0x007F..=0x009F).contains(&cp) {
                continue;
            }
            self.codepoints.push(cp);
        }
    }

    pub fn total_codepoints(&self) -> usize {
        self.codepoints.len()
    }

    pub fn total_rows(&self) -> usize {
        self.codepoints.len().div_ceil(CHARMAP_GRID_COLS)
    }

    pub fn max_scroll_row(&self) -> usize {
        self.total_rows().saturating_sub(CHARMAP_GRID_ROWS)
    }

    pub fn set_scroll_row(&mut self, row: usize) {
        self.scroll_row = row.min(self.max_scroll_row());
    }

    /// Return the 20x10 visible grid of optional codepoints.
    pub fn visible_grid(&self) -> [[Option<u32>; CHARMAP_GRID_COLS]; CHARMAP_GRID_ROWS] {
        let mut grid = [[None; CHARMAP_GRID_COLS]; CHARMAP_GRID_ROWS];
        let base = self.scroll_row * CHARMAP_GRID_COLS;
        for (r, row) in grid.iter_mut().enumerate() {
            for (c, slot) in row.iter_mut().enumerate() {
                let idx = base + r * CHARMAP_GRID_COLS + c;
                if idx < self.codepoints.len() {
                    *slot = Some(self.codepoints[idx]);
                }
            }
        }
        grid
    }

    /// Currently selected Unicode codepoint.
    pub fn selected_codepoint(&self) -> Option<u32> {
        self.codepoints.get(self.selected_index).copied()
    }

    /// Click cell `(col, row)` inside the visible 20x10 grid; activates magnifier popup.
    pub fn click_cell(&mut self, col: usize, row: usize) -> Option<u32> {
        if col >= CHARMAP_GRID_COLS || row >= CHARMAP_GRID_ROWS {
            return None;
        }
        let idx = (self.scroll_row + row) * CHARMAP_GRID_COLS + col;
        if idx < self.codepoints.len() {
            self.selected_index = idx;
            self.magnifier_active = true;
            Some(self.codepoints[idx])
        } else {
            None
        }
    }

    /// Double-clicking a cell selects it and appends it to `Characters to copy`.
    pub fn double_click_cell(&mut self, col: usize, row: usize) -> Option<char> {
        self.click_cell(col, row)?;
        self.select_current()
    }

    /// Arrow key navigation inside the 20x10 grid, auto-scrolling when needed.
    pub fn move_selection(&mut self, dcol: i32, drow: i32) {
        if self.codepoints.is_empty() {
            return;
        }
        let delta = drow * (CHARMAP_GRID_COLS as i32) + dcol;
        let next = (self.selected_index as i32 + delta)
            .clamp(0, (self.codepoints.len() - 1) as i32) as usize;
        self.selected_index = next;
        let sel_row = self.selected_index / CHARMAP_GRID_COLS;
        if sel_row < self.scroll_row {
            self.scroll_row = sel_row;
        } else if sel_row >= self.scroll_row + CHARMAP_GRID_ROWS {
            self.scroll_row = (sel_row + 1 - CHARMAP_GRID_ROWS).min(self.max_scroll_row());
        }
        self.magnifier_active = true;
    }

    /// Compute the magnified popup geometry centered over the selected cell.
    pub fn magnifier_popup(&self) -> Option<CharMapMagnifier> {
        if !self.magnifier_active {
            return None;
        }
        let cp = self.selected_codepoint()?;
        let abs_row = self.selected_index / CHARMAP_GRID_COLS;
        let col = self.selected_index % CHARMAP_GRID_COLS;
        if abs_row < self.scroll_row || abs_row >= self.scroll_row + CHARMAP_GRID_ROWS {
            return None;
        }
        let vis_row = abs_row - self.scroll_row;
        let grid = self.grid_rect();
        let cell_cx = grid.x + (col as i32) * CHARMAP_CELL_W + CHARMAP_CELL_W / 2;
        let cell_cy = grid.y + (vis_row as i32) * CHARMAP_CELL_H + CHARMAP_CELL_H / 2;
        let mag_w = CHARMAP_CELL_W * 2;
        let mag_h = CHARMAP_CELL_H * 2;
        let px = (cell_cx - mag_w / 2).clamp(grid.x, grid.right() - mag_w);
        let py = (cell_cy - mag_h / 2).clamp(grid.y, grid.bottom() - mag_h);
        Some(CharMapMagnifier {
            visible: true,
            codepoint: cp,
            cell_col: col,
            cell_row: vis_row,
            popup_rect: Rect::new(px, py, mag_w, mag_h),
        })
    }

    /// `Select` button (`ID_SELECT`): appends selected character to `Characters to copy`.
    pub fn select_current(&mut self) -> Option<char> {
        let cp = self.selected_codepoint()?;
        let ch = char::from_u32(cp)?;
        self.copy_buffer.push(ch);
        Some(ch)
    }

    /// `Copy` button (`ID_COPY`): copies `Characters to copy` buffer to clipboard.
    /// If buffer is empty, copies the currently selected character (NT 5.1 behavior).
    pub fn copy_to_clipboard(&mut self) -> &str {
        if self.copy_buffer.is_empty() {
            if let Some(cp) = self.selected_codepoint() {
                if let Some(ch) = char::from_u32(cp) {
                    self.clipboard.clear();
                    self.clipboard.push(ch);
                    return &self.clipboard;
                }
            }
        }
        self.clipboard = self.copy_buffer.clone();
        &self.clipboard
    }

    /// Status bar text in exact NT 5.1 format: `U+XXXX: <Unicode Name>`.
    pub fn status_bar_text(&self) -> String {
        let Some(cp) = self.selected_codepoint() else {
            return String::new();
        };
        let name = if self.font.is_symbol_font() {
            wingdings_symbol_name(cp)
        } else {
            unicode_char_name(cp)
        };
        format!("U+{cp:04X}: {name}")
    }

    /// Right-pane keystroke hint (`Keystroke: Alt+0NNN`) for ANSI/Latin-1 codepoints.
    pub fn keystroke_hint(&self) -> Option<String> {
        let cp = self.selected_codepoint()?;
        if (0x00A0..=0x00FF).contains(&cp) {
            Some(format!("Keystroke: Alt+0{cp}"))
        } else if cp == 0x0020 {
            Some(String::from("Keystroke: Spacebar"))
        } else {
            None
        }
    }
}

/// Descriptive Unicode name for `U+XXXX: <name>` status bar.
pub fn unicode_char_name(cp: u32) -> String {
    let known = match cp {
        0x0020 => Some("Space"),
        0x0021 => Some("Exclamation Mark"),
        0x0022 => Some("Quotation Mark"),
        0x0023 => Some("Number Sign"),
        0x0024 => Some("Dollar Sign"),
        0x0025 => Some("Percent Sign"),
        0x0026 => Some("Ampersand"),
        0x0027 => Some("Apostrophe"),
        0x0028 => Some("Left Parenthesis"),
        0x0029 => Some("Right Parenthesis"),
        0x002A => Some("Asterisk"),
        0x002B => Some("Plus Sign"),
        0x002C => Some("Comma"),
        0x002D => Some("Hyphen-Minus"),
        0x002E => Some("Full Stop"),
        0x002F => Some("Solidus"),
        0x003A => Some("Colon"),
        0x003B => Some("Semicolon"),
        0x003C => Some("Less-Than Sign"),
        0x003D => Some("Equals Sign"),
        0x003E => Some("Greater-Than Sign"),
        0x003F => Some("Question Mark"),
        0x0040 => Some("Commercial At"),
        0x00A0 => Some("No-Break Space"),
        0x00A1 => Some("Inverted Exclamation Mark"),
        0x00A2 => Some("Cent Sign"),
        0x00A3 => Some("Pound Sign"),
        0x00A4 => Some("Currency Sign"),
        0x00A5 => Some("Yen Sign"),
        0x00A9 => Some("Copyright Sign"),
        0x00AE => Some("Registered Sign"),
        0x00B0 => Some("Degree Sign"),
        0x00B1 => Some("Plus-Minus Sign"),
        0x00B5 => Some("Micro Sign"),
        0x00D7 => Some("Multiplication Sign"),
        0x00F7 => Some("Division Sign"),
        0x03B1 => Some("Greek Small Letter Alpha"),
        0x03B2 => Some("Greek Small Letter Beta"),
        0x03C0 => Some("Greek Small Letter Pi"),
        0x03A9 => Some("Greek Capital Letter Omega"),
        0x20AC => Some("Euro Sign"),
        0x2122 => Some("Trade Mark Sign"),
        0x2190 => Some("Leftwards Arrow"),
        0x2191 => Some("Upwards Arrow"),
        0x2192 => Some("Rightwards Arrow"),
        0x2193 => Some("Downwards Arrow"),
        0x221A => Some("Square Root"),
        0x221E => Some("Infinity"),
        0x2248 => Some("Almost Equal To"),
        0x2260 => Some("Not Equal To"),
        0x2264 => Some("Less-Than Or Equal To"),
        0x2265 => Some("Greater-Than Or Equal To"),
        0x2500 => Some("Box Drawings Light Horizontal"),
        0x2502 => Some("Box Drawings Light Vertical"),
        0x25A0 => Some("Black Square"),
        0x2713 => Some("Check Mark"),
        _ => None,
    };
    if let Some(name) = known {
        return name.to_string();
    }
    if (0x0030..=0x0039).contains(&cp) {
        return format!("Digit {}", (cp - 0x0030));
    }
    if (0x0041..=0x005A).contains(&cp) {
        return format!("Latin Capital Letter {}", (cp as u8) as char);
    }
    if (0x0061..=0x007A).contains(&cp) {
        return format!("Latin Small Letter {}", ((cp - 32) as u8) as char);
    }
    for subset in CHARMAP_SUBSETS {
        if cp >= subset.begin && cp <= subset.end {
            return format!("{} Character", subset.name);
        }
    }
    String::from("Unicode Character")
}

fn wingdings_symbol_name(cp: u32) -> String {
    match cp {
        0x0021 => String::from("Pencil"),
        0x0022 => String::from("Upper Blade Scissors"),
        0x0023 => String::from("Black Scissors"),
        0x0026 => String::from("Open Book"),
        0x0028 => String::from("Black Telephone"),
        0x002A => String::from("Envelope"),
        0x003C => String::from("Floppy Disk"),
        0x004A => String::from("Smiling Face"),
        0x004B => String::from("Neutral Face"),
        0x004C => String::from("Frowning Face"),
        0x004D => String::from("Bomb"),
        0x004E => String::from("Skull And Crossbones"),
        0x004F => String::from("White Flag"),
        0x0050 => String::from("Black Pennant"),
        0x0051 => String::from("Airplane"),
        0x0052 => String::from("Sun"),
        0x00FC => String::from("Check Mark"),
        0x00FB => String::from("Ballot X"),
        _ => format!("Wingdings Symbol 0x{cp:02X}"),
    }
}

// ============================================================================
// 3. NT 5.1 Sound Recorder (`sndrec32.exe` / `soundrec.rc` / `wavedisp.c` / `edit.c`)
// ============================================================================

/// Exact NT 5.1 Sound Recorder constants from `edit.c` and `wavedisp.c`.
pub const SNDREC_INCREASE_VOL_PCT: i32 = 25;
pub const SNDREC_DECREASE_VOL_PCT: i32 = 20;
pub const SNDREC_ECHO_VOLUME_PCT: i32 = 25;
pub const SNDREC_ECHO_DELAY_MS: u32 = 150;
pub const SNDREC_MAX_TRIGGER_SEARCH: usize = 200;
pub const SNDREC_MIN_TRIG16_SAMPLE: i16 = -1024;
pub const SNDREC_MAX_TRIG16_SAMPLE: i16 = 1024;

/// Sound Recorder transport state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SoundRecTransportState {
    Stopped,
    Playing,
    Recording,
}

/// Transport button identifiers in exact NT 5.1 left-to-right order (`soundrec.rc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SoundRecButton {
    SeekStart,
    SeekEnd,
    Play,
    Stop,
    Record,
}

impl SoundRecButton {
    pub const ALL: [SoundRecButton; 5] = [
        SoundRecButton::SeekStart,
        SoundRecButton::SeekEnd,
        SoundRecButton::Play,
        SoundRecButton::Stop,
        SoundRecButton::Record,
    ];

    pub const fn tooltip(self) -> &'static str {
        match self {
            SoundRecButton::SeekStart => "Seek To Start",
            SoundRecButton::SeekEnd => "Seek To End",
            SoundRecButton::Play => "Play",
            SoundRecButton::Stop => "Stop",
            SoundRecButton::Record => "Record",
        }
    }
}

/// `Effects` menu commands from `soundrec.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SoundRecEffect {
    IncreaseVolume,
    DecreaseVolume,
    IncreaseSpeed,
    DecreaseSpeed,
    AddEcho,
    Reverse,
}

impl SoundRecEffect {
    pub const ALL: [SoundRecEffect; 6] = [
        SoundRecEffect::IncreaseVolume,
        SoundRecEffect::DecreaseVolume,
        SoundRecEffect::IncreaseSpeed,
        SoundRecEffect::DecreaseSpeed,
        SoundRecEffect::AddEcho,
        SoundRecEffect::Reverse,
    ];

    pub const fn menu_label(self) -> &'static str {
        match self {
            SoundRecEffect::IncreaseVolume => "Increase Volume (by 25%)",
            SoundRecEffect::DecreaseVolume => "Decrease Volume",
            SoundRecEffect::IncreaseSpeed => "Increase Speed (by 100%)",
            SoundRecEffect::DecreaseSpeed => "Decrease Speed",
            SoundRecEffect::AddEcho => "Add Echo",
            SoundRecEffect::Reverse => "Reverse",
        }
    }
}

/// Exact `IDD_SOUNDRECBOX` layout in client pixels (scaled from `180x66` DLU).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SoundRecLayout {
    pub window: Rect,
    pub position_box: Rect,
    pub wave_display: Rect,
    pub length_box: Rect,
    pub position_slider: Rect,
    pub buttons: [(SoundRecButton, Rect); 5],
}

impl SoundRecLayout {
    pub const fn nt51_default() -> Self {
        Self {
            window: Rect::new(0, 0, 270, 108),
            position_box: Rect::new(9, 7, 60, 38),
            wave_display: Rect::new(78, 7, 114, 38),
            length_box: Rect::new(201, 7, 60, 38),
            position_slider: Rect::new(9, 49, 252, 26),
            buttons: [
                (SoundRecButton::SeekStart, Rect::new(9, 78, 48, 24)),
                (SoundRecButton::SeekEnd, Rect::new(60, 78, 48, 24)),
                (SoundRecButton::Play, Rect::new(111, 78, 48, 24)),
                (SoundRecButton::Stop, Rect::new(162, 78, 48, 24)),
                (SoundRecButton::Record, Rect::new(213, 78, 48, 24)),
            ],
        }
    }
}

/// Complete NT 5.1 Sound Recorder (`sndrec32.exe`) engine and oscilloscope model.
#[derive(Debug, Clone)]
pub struct Nt51SoundRecorder {
    pub sample_rate: u32,
    pub samples: Vec<i16>,
    pub position: usize,
    pub state: SoundRecTransportState,
    pub dirty: bool,
    pub document_name: String,
    pub layout: SoundRecLayout,
}

impl Default for Nt51SoundRecorder {
    fn default() -> Self {
        Self::new(22_050)
    }
}

impl Nt51SoundRecorder {
    pub fn new(sample_rate: u32) -> Self {
        Self {
            sample_rate: sample_rate.max(1),
            samples: Vec::new(),
            position: 0,
            state: SoundRecTransportState::Stopped,
            dirty: false,
            document_name: String::from("Sound"),
            layout: SoundRecLayout::nt51_default(),
        }
    }

    /// Load a 16-bit mono PCM buffer.
    pub fn load_samples(&mut self, samples: Vec<i16>, name: &str) {
        self.samples = samples;
        self.position = 0;
        self.state = SoundRecTransportState::Stopped;
        self.dirty = false;
        self.document_name = name.to_string();
    }

    pub fn length_samples(&self) -> usize {
        self.samples.len()
    }

    pub fn position_seconds(&self) -> f64 {
        (self.position as f64) / (self.sample_rate as f64)
    }

    pub fn length_seconds(&self) -> f64 {
        (self.samples.len() as f64) / (self.sample_rate as f64)
    }

    /// Exact `IDS_POSITIONFORMAT` readout (`"1.25 sec."`).
    pub fn position_text(&self) -> String {
        format_sndrec_seconds(self.position, self.sample_rate)
    }

    /// Exact `ID_FILELENTXT` readout (`"4.00 sec."`).
    pub fn length_text(&self) -> String {
        format_sndrec_seconds(self.samples.len(), self.sample_rate)
    }

    /// Exact NT 5.1 button enabled state.
    pub fn is_button_enabled(&self, button: SoundRecButton) -> bool {
        let has_audio = !self.samples.is_empty();
        match self.state {
            SoundRecTransportState::Stopped => match button {
                SoundRecButton::SeekStart => has_audio && self.position > 0,
                SoundRecButton::SeekEnd => has_audio && self.position < self.samples.len(),
                SoundRecButton::Play => has_audio,
                SoundRecButton::Stop => false,
                SoundRecButton::Record => true,
            },
            SoundRecTransportState::Playing | SoundRecTransportState::Recording => {
                button == SoundRecButton::Stop
            }
        }
    }

    pub fn seek_start(&mut self) {
        self.position = 0;
        if self.state != SoundRecTransportState::Stopped {
            self.state = SoundRecTransportState::Stopped;
        }
    }

    pub fn seek_end(&mut self) {
        self.position = self.samples.len();
        if self.state != SoundRecTransportState::Stopped {
            self.state = SoundRecTransportState::Stopped;
        }
    }

    /// Set playback position from the trackbar slider (`0..=1000` normalized or sample index).
    pub fn set_slider_position(&mut self, pos_samples: usize) {
        self.position = pos_samples.min(self.samples.len());
    }

    pub fn play(&mut self) -> bool {
        if self.samples.is_empty() {
            return false;
        }
        if self.position >= self.samples.len() {
            self.position = 0;
        }
        self.state = SoundRecTransportState::Playing;
        true
    }

    pub fn stop(&mut self) {
        self.state = SoundRecTransportState::Stopped;
    }

    pub fn record(&mut self) {
        self.state = SoundRecTransportState::Recording;
    }

    /// Advance playback by `delta_samples`, stopping automatically at end of buffer.
    pub fn advance_playback(&mut self, delta_samples: usize) {
        if self.state != SoundRecTransportState::Playing {
            return;
        }
        self.position = (self.position + delta_samples).min(self.samples.len());
        if self.position >= self.samples.len() {
            self.state = SoundRecTransportState::Stopped;
        }
    }

    /// Append/overwrite incoming microphone samples while in `Recording` state.
    pub fn feed_recording_samples(&mut self, input: &[i16]) {
        if self.state != SoundRecTransportState::Recording {
            return;
        }
        let end = self.position + input.len();
        if end > self.samples.len() {
            self.samples.resize(end, 0);
        }
        self.samples[self.position..end].copy_from_slice(input);
        self.position = end;
        self.dirty = true;
    }

    /// Exact NT 5.1 `UpdateWaveDisplayString()` oscilloscope column heights (`0..=15`)
    /// matching `wavedisp.c` (`abs(sample) / 2048` + trigger search during motion).
    pub fn oscilloscope_columns(&self, width_px: usize) -> Vec<u8> {
        let mut cols = vec![0u8; width_px];
        if width_px == 0 || self.samples.is_empty() {
            return cols;
        }
        let in_motion = self.state != SoundRecTransportState::Stopped;
        let mut start = if in_motion {
            let back = width_px + SNDREC_MAX_TRIGGER_SEARCH;
            let mut s = self.position.saturating_sub(back);
            let end = self.position.min(self.samples.len());
            let mut trig_limit = SNDREC_MAX_TRIGGER_SEARCH.min(end.saturating_sub(s));
            // Phase 1: find silent region (between -1024 and 1024).
            while trig_limit > 0 && s < end {
                let v = self.samples[s];
                if v > SNDREC_MIN_TRIG16_SAMPLE && v < SNDREC_MAX_TRIG16_SAMPLE {
                    break;
                }
                s += 1;
                trig_limit -= 1;
            }
            // Phase 2: find non-silent trigger edge.
            while trig_limit > 0 && s < end {
                let v = self.samples[s];
                if v <= SNDREC_MIN_TRIG16_SAMPLE || v >= SNDREC_MAX_TRIG16_SAMPLE {
                    break;
                }
                s += 1;
                trig_limit -= 1;
            }
            s
        } else {
            self.position.min(self.samples.len())
        };

        for col in cols.iter_mut() {
            if start >= self.samples.len() {
                break;
            }
            let amp = (self.samples[start] as i32).abs();
            *col = ((amp / 2048).min(15)) as u8;
            start += 1;
        }
        cols
    }

    /// Apply any `Effects` menu transform from `sndrec32/soundrec/edit.c`.
    pub fn apply_effect(&mut self, effect: SoundRecEffect) {
        if self.samples.is_empty() {
            return;
        }
        match effect {
            SoundRecEffect::IncreaseVolume => {
                let factor = 100 + SNDREC_INCREASE_VOL_PCT;
                for s in &mut self.samples {
                    let v = ((*s as i32) * factor) / 100;
                    *s = v.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                }
            }
            SoundRecEffect::DecreaseVolume => {
                let factor = 100 - SNDREC_DECREASE_VOL_PCT;
                for s in &mut self.samples {
                    let v = ((*s as i32) * factor) / 100;
                    *s = v.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                }
            }
            SoundRecEffect::IncreaseSpeed => {
                let new_len = self.samples.len() / 2;
                let mut out = Vec::with_capacity(new_len);
                for i in 0..new_len {
                    out.push(self.samples[i * 2]);
                }
                self.samples = out;
                self.position /= 2;
            }
            SoundRecEffect::DecreaseSpeed => {
                let mut out = Vec::with_capacity(self.samples.len() * 2);
                for i in 0..self.samples.len() {
                    let cur = self.samples[i];
                    let next = if i + 1 < self.samples.len() {
                        self.samples[i + 1]
                    } else {
                        cur
                    };
                    out.push(cur);
                    out.push((((cur as i32) + (next as i32)) / 2) as i16);
                }
                self.samples = out;
                self.position = (self.position * 2).min(self.samples.len());
            }
            SoundRecEffect::AddEcho => {
                let delay_samples =
                    ((SNDREC_ECHO_DELAY_MS as u64 * self.sample_rate as u64) / 1000) as usize;
                if delay_samples == 0 || delay_samples >= self.samples.len() {
                    return;
                }
                // Iterate backwards matching `AddEcho()` in `edit.c` to avoid recursive feedback.
                for dst in (delay_samples..self.samples.len()).rev() {
                    let src_val = self.samples[dst - delay_samples] as i32;
                    let dst_val = self.samples[dst] as i32;
                    let mixed = dst_val + (src_val * SNDREC_ECHO_VOLUME_PCT) / 100;
                    self.samples[dst] = mixed.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                }
            }
            SoundRecEffect::Reverse => {
                self.samples.reverse();
                self.position = self.samples.len().saturating_sub(self.position);
            }
        }
        self.dirty = true;
    }

    /// `Edit -> Delete Before Current Position` (`DeleteBefore` in `edit.c`).
    pub fn delete_before_position(&mut self) {
        if self.position == 0 {
            return;
        }
        self.samples.drain(0..self.position);
        self.position = 0;
        self.dirty = true;
    }

    /// `Edit -> Delete After Current Position` (`DeleteAfter` in `edit.c`).
    pub fn delete_after_position(&mut self) {
        if self.position >= self.samples.len() {
            return;
        }
        self.samples.truncate(self.position);
        self.dirty = true;
    }
}

fn format_sndrec_seconds(samples: usize, sample_rate: u32) -> String {
    let millis = ((samples as u64) * 1000) / (sample_rate as u64);
    let secs = millis / 1000;
    let hundredths = (millis / 10) % 100;
    format!("{secs}.{hundredths:02} sec.")
}

// ============================================================================
// 4. NT 5.1 Volume Control (`sndvol32.exe` / `volume.rc` / `volids.h`)
// ============================================================================

/// Exact NT 5.1 `sndvol32.exe` channel strip dimensions (pixels scaled from `90x150` / `70x150` DLU).
pub const SNDVOL_MASTER_STRIP_W: i32 = 104;
pub const SNDVOL_SOURCE_STRIP_W: i32 = 88;
pub const SNDVOL_STRIP_HEIGHT: i32 = 248;
pub const SNDVOL_MAX_VOLUME: u16 = 65_535;

/// Mixer mode selected in `Options -> Properties` (`IDD_PROPERTIES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MixerMode {
    Playback,
    Recording,
    Other,
}

/// Standard NT 5.1 Volume Control channel identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MixerChannelId {
    VolumeControl,
    Wave,
    SwSynth,
    CdPlayer,
    LineIn,
    Microphone,
    PcSpeaker,
}

impl MixerChannelId {
    pub const DEFAULT_PLAYBACK_VISIBLE: [MixerChannelId; 5] = [
        MixerChannelId::VolumeControl,
        MixerChannelId::Wave,
        MixerChannelId::SwSynth,
        MixerChannelId::CdPlayer,
        MixerChannelId::LineIn,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            MixerChannelId::VolumeControl => "Volume Control",
            MixerChannelId::Wave => "Wave",
            MixerChannelId::SwSynth => "SW Synth",
            MixerChannelId::CdPlayer => "CD Player",
            MixerChannelId::LineIn => "Line In",
            MixerChannelId::Microphone => "Microphone",
            MixerChannelId::PcSpeaker => "PC Speaker",
        }
    }

    pub const fn is_master(self) -> bool {
        matches!(self, MixerChannelId::VolumeControl)
    }
}

/// Single vertical channel strip in `sndvol32.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MixerChannelStrip {
    pub id: MixerChannelId,
    pub label: String,
    pub visible: bool,
    /// Volume slider `0..=65535` (top = 65535, bottom = 0).
    pub volume: u16,
    /// Balance slider `-100..=100` (`-100` full left, `0` center, `+100` full right).
    pub balance: i8,
    /// `Mute all` on master, `Mute` on playback sources, `Select` on recording sources.
    pub muted: bool,
    /// VU meter level `0..=100`.
    pub vu_level: u8,
}

impl MixerChannelStrip {
    pub fn new(id: MixerChannelId, visible: bool, volume: u16) -> Self {
        Self {
            id,
            label: id.label().to_string(),
            visible,
            volume,
            balance: 0,
            muted: false,
            vu_level: 0,
        }
    }

    /// Checkbox caption: `"Mute all"` for Master, `"Mute"` for Playback sources, `"Select"` for Recording.
    pub const fn switch_caption(&self, mode: MixerMode) -> &'static str {
        if self.id.is_master() {
            "Mute all"
        } else if matches!(mode, MixerMode::Recording) {
            "Select"
        } else {
            "Mute"
        }
    }

    /// Compute stereo `(left, right)` linear gain in `0.0..=1.0` for this channel alone.
    pub fn stereo_gain(&self) -> (f64, f64) {
        if self.muted {
            return (0.0, 0.0);
        }
        let base = (self.volume as f64) / (SNDVOL_MAX_VOLUME as f64);
        let b = (self.balance.clamp(-100, 100) as f64) / 100.0;
        let (l_scale, r_scale) = if b < 0.0 {
            (1.0, 1.0 + b)
        } else {
            (1.0 - b, 1.0)
        };
        (base * l_scale, base * r_scale)
    }
}

/// Positioned channel strip rectangles inside `sndvol32.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MixerStripLayout {
    pub id: MixerChannelId,
    pub strip_rect: Rect,
    pub balance_slider: Rect,
    pub volume_slider: Rect,
    pub vu_meter: Rect,
    pub mute_checkbox: Rect,
}

/// `Options -> Properties` dialog state (`IDD_PROPERTIES`, `224x250` DLU).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MixerPropertiesDialog {
    pub open: bool,
    pub devices: Vec<String>,
    pub selected_device: usize,
    pub pending_mode: MixerMode,
    pub pending_visibility: Vec<(MixerChannelId, bool)>,
}

/// `Options -> Advanced Controls` dialog state (`IDD_ADVANCED`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MixerAdvancedControls {
    pub visible: bool,
    pub bass: u8,
    pub treble: u8,
    pub switch1_boost: bool,
    pub switch2_alt: bool,
}

impl Default for MixerAdvancedControls {
    fn default() -> Self {
        Self {
            visible: false,
            bass: 50,
            treble: 50,
            switch1_boost: false,
            switch2_alt: false,
        }
    }
}

/// Complete NT 5.1 Volume Control (`sndvol32.exe`) mixer state.
#[derive(Debug, Clone)]
pub struct Nt51VolumeControl {
    pub device_name: String,
    pub mode: MixerMode,
    pub small_mode: bool,
    pub channels: Vec<MixerChannelStrip>,
    pub properties_dialog: MixerPropertiesDialog,
    pub advanced: MixerAdvancedControls,
}

impl Default for Nt51VolumeControl {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51VolumeControl {
    pub fn new() -> Self {
        let channels = vec![
            MixerChannelStrip::new(MixerChannelId::VolumeControl, true, 52_428),
            MixerChannelStrip::new(MixerChannelId::Wave, true, 52_428),
            MixerChannelStrip::new(MixerChannelId::SwSynth, true, 45_875),
            MixerChannelStrip::new(MixerChannelId::CdPlayer, true, 45_875),
            MixerChannelStrip::new(MixerChannelId::LineIn, true, 32_768),
            MixerChannelStrip::new(MixerChannelId::Microphone, false, 32_768),
            MixerChannelStrip::new(MixerChannelId::PcSpeaker, false, 32_768),
        ];
        let pending_visibility = channels.iter().map(|c| (c.id, c.visible)).collect();
        Self {
            device_name: String::from("SoundMAX Digital Audio"),
            mode: MixerMode::Playback,
            small_mode: false,
            channels,
            properties_dialog: MixerPropertiesDialog {
                open: false,
                devices: vec![String::from("SoundMAX Digital Audio")],
                selected_device: 0,
                pending_mode: MixerMode::Playback,
                pending_visibility,
            },
            advanced: MixerAdvancedControls::default(),
        }
    }

    pub fn visible_channels(&self) -> Vec<&MixerChannelStrip> {
        self.channels.iter().filter(|c| c.visible).collect()
    }

    /// Compute exact multi-channel strip geometry and total window size.
    pub fn layout(&self) -> (Rect, Vec<MixerStripLayout>) {
        let mut x = 0;
        let mut strips = Vec::new();
        for ch in self.channels.iter().filter(|c| c.visible) {
            let w = if ch.id.is_master() {
                SNDVOL_MASTER_STRIP_W
            } else {
                SNDVOL_SOURCE_STRIP_W
            };
            let strip_rect = Rect::new(x, 0, w, SNDVOL_STRIP_HEIGHT);
            let balance_slider = Rect::new(x + 22, 54, w - 44, 24);
            let volume_slider = Rect::new(x + (w / 2) - 18, 102, 32, 92);
            let vu_meter = Rect::new(x + (w / 2) + 16, 108, 12, 80);
            let mute_checkbox = Rect::new(x + 8, 206, w - 16, 20);
            strips.push(MixerStripLayout {
                id: ch.id,
                strip_rect,
                balance_slider,
                volume_slider,
                vu_meter,
                mute_checkbox,
            });
            x += w;
        }
        (Rect::new(0, 0, x.max(SNDVOL_MASTER_STRIP_W), SNDVOL_STRIP_HEIGHT), strips)
    }

    pub fn channel(&self, id: MixerChannelId) -> Option<&MixerChannelStrip> {
        self.channels.iter().find(|c| c.id == id)
    }

    pub fn channel_mut(&mut self, id: MixerChannelId) -> Option<&mut MixerChannelStrip> {
        self.channels.iter_mut().find(|c| c.id == id)
    }

    pub fn set_volume(&mut self, id: MixerChannelId, volume: u16) {
        if let Some(ch) = self.channel_mut(id) {
            ch.volume = volume;
        }
    }

    pub fn set_balance(&mut self, id: MixerChannelId, balance: i8) {
        if let Some(ch) = self.channel_mut(id) {
            ch.balance = balance.clamp(-100, 100);
        }
    }

    pub fn set_mute(&mut self, id: MixerChannelId, muted: bool) {
        if self.mode == MixerMode::Recording && !id.is_master() && muted {
            // In Recording mode, the switch acts as mutually exclusive `Select`.
            for ch in &mut self.channels {
                if !ch.id.is_master() {
                    ch.muted = ch.id == id;
                }
            }
            return;
        }
        if let Some(ch) = self.channel_mut(id) {
            ch.muted = muted;
        }
    }

    /// Effective stereo gain `(left, right)` for a playback source channel after
    /// combining its own volume/balance/mute with Master `Volume Control` and `Mute all`.
    pub fn effective_stereo_gain(&self, id: MixerChannelId) -> (f64, f64) {
        let Some(master) = self.channel(MixerChannelId::VolumeControl) else {
            return (0.0, 0.0);
        };
        let (ml, mr) = master.stereo_gain();
        if id == MixerChannelId::VolumeControl {
            return (ml, mr);
        }
        let Some(src) = self.channel(id) else {
            return (0.0, 0.0);
        };
        let (sl, sr) = src.stereo_gain();
        (ml * sl, mr * sr)
    }

    /// `Options -> Properties`: open the modal `Properties` dialog prefilled with live state.
    pub fn open_properties(&mut self) {
        self.properties_dialog.open = true;
        self.properties_dialog.pending_mode = self.mode;
        self.properties_dialog.pending_visibility =
            self.channels.iter().map(|c| (c.id, c.visible)).collect();
    }

    /// Toggle a channel checkbox inside `Options -> Properties` (`IDC_PROP_VOLUMELIST`).
    pub fn set_property_channel_visible(&mut self, id: MixerChannelId, visible: bool) {
        for (cid, vis) in &mut self.properties_dialog.pending_visibility {
            if *cid == id {
                *vis = visible;
            }
        }
    }

    /// Apply `Options -> Properties` (`OK` button).
    pub fn apply_properties(&mut self) {
        self.mode = self.properties_dialog.pending_mode;
        for &(cid, vis) in &self.properties_dialog.pending_visibility {
            if let Some(ch) = self.channels.iter_mut().find(|c| c.id == cid) {
                ch.visible = vis;
            }
        }
        if let Some(dev) = self
            .properties_dialog
            .devices
            .get(self.properties_dialog.selected_device)
        {
            self.device_name = dev.clone();
        }
        self.properties_dialog.open = false;
    }

    /// Cancel `Options -> Properties` without applying changes.
    pub fn cancel_properties(&mut self) {
        self.properties_dialog.open = false;
    }

    /// Toggle `Options -> Advanced Controls`.
    pub fn toggle_advanced_controls(&mut self) {
        self.advanced.visible = !self.advanced.visible;
    }

    /// Toggle Small Mode (`Ctrl+S`, `IDM_SMALLMODESWITCH`).
    pub fn toggle_small_mode(&mut self) {
        self.small_mode = !self.small_mode;
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    // ---- 1. Calculator tests ----

    #[test]
    fn calc_exact_window_dimensions_and_non_overlapping_buttons() {
        assert_eq!(CalcViewMode::Standard.window_size(), (260, 252));
        assert_eq!(CalcViewMode::Scientific.window_size(), (484, 322));

        let std_layout = calc_standard_layout();
        assert_eq!(std_layout.len(), 29);
        for (i, a) in std_layout.iter().enumerate() {
            assert!(a.px_rect.x >= 0 && a.px_rect.right() <= CALC_STANDARD_WIDTH);
            assert!(a.px_rect.y >= 0 && a.px_rect.bottom() <= CALC_STANDARD_HEIGHT);
            for b in &std_layout[i + 1..] {
                assert!(
                    !a.px_rect.intersects(b.px_rect),
                    "Standard controls overlap: {} and {}",
                    a.label,
                    b.label
                );
            }
        }

        for radix in [CalcRadix::Dec, CalcRadix::Hex] {
            let sci_layout = calc_scientific_layout(radix);
            let expected_count = if radix == CalcRadix::Dec { 70 } else { 71 };
            assert_eq!(sci_layout.len(), expected_count);
            for (i, a) in sci_layout.iter().enumerate() {
                assert!(a.px_rect.x >= 0 && a.px_rect.right() <= CALC_SCIENTIFIC_WIDTH);
                assert!(a.px_rect.y >= 0 && a.px_rect.bottom() <= CALC_SCIENTIFIC_HEIGHT);
                for b in &sci_layout[i + 1..] {
                    assert!(
                        !a.px_rect.intersects(b.px_rect),
                        "Scientific controls overlap ({radix:?}): {} and {}",
                        a.label,
                        b.label
                    );
                }
            }
        }
    }

    #[test]
    fn calc_radix_word_size_and_enable_rules() {
        let mut calc = Nt51Calculator::new();
        calc.set_view_mode(CalcViewMode::Scientific);

        // Enter 0x1FF in Hex (Qword) -> 511
        calc.set_radix(CalcRadix::Hex);
        assert!(calc.is_control_enabled(calc_ids::IDC_F));
        assert!(!calc.is_control_enabled(calc_ids::IDC_PNT));
        calc.press_digit(1);
        calc.press_digit(15);
        calc.press_digit(15);
        assert_eq!(calc.display_text(), "1FF");

        // Switch to Byte -> masks to 0xFF
        calc.set_word_size(CalcWordSize::Byte);
        assert_eq!(calc.display_text(), "FF");

        // Switch to Oct -> 377, digit 8/9 disabled
        calc.set_radix(CalcRadix::Oct);
        assert_eq!(calc.display_text(), "377");
        assert!(!calc.is_control_enabled(calc_ids::IDC_8));
        assert!(calc.is_control_enabled(calc_ids::IDC_7));

        // Switch to Bin -> 11111111, with digit grouping -> 1111 1111
        calc.set_radix(CalcRadix::Bin);
        assert_eq!(calc.display_text(), "11111111");
        assert!(!calc.is_control_enabled(calc_ids::IDC_2));
        calc.toggle_digit_grouping();
        assert_eq!(calc.display_text(), "1111 1111");
    }

    #[test]
    fn calc_angles_inv_hyp_fe_and_digit_grouping() {
        let mut calc = Nt51Calculator::new();
        calc.set_view_mode(CalcViewMode::Scientific);

        // sin(30 deg) == 0.5
        calc.set_angle_unit(CalcAngleUnit::Degrees);
        calc.press_digit(3);
        calc.press_digit(0);
        calc.press_unary(CalcUnaryOp::Sin);
        assert!((calc.current - 0.5).abs() < 1e-10);

        // Inv + sin(0.5) in Grads == 33.3333...
        calc.set_angle_unit(CalcAngleUnit::Grads);
        calc.inv = true;
        calc.press_unary(CalcUnaryOp::Sin);
        assert!(!calc.inv);
        assert!((calc.current - (100.0 / 3.0)).abs() < 1e-9);

        // Hyp + cos(0) == 1.0; Inv + Hyp + sinh(sinh(1.5)) == 1.5
        calc.clear_all();
        calc.press_digit(1);
        calc.press_decimal_point();
        calc.press_digit(5);
        calc.hyp = true;
        calc.press_unary(CalcUnaryOp::Sin);
        calc.inv = true;
        calc.hyp = true;
        calc.press_unary(CalcUnaryOp::Sin);
        assert!((calc.current - 1.5).abs() < 1e-10);

        // Digit grouping & F-E scientific notation
        calc.clear_all();
        for d in [1, 2, 3, 4, 5, 6, 7] {
            calc.press_digit(d);
        }
        calc.toggle_digit_grouping();
        assert_eq!(calc.display_text(), "1,234,567");
        calc.toggle_fe();
        assert_eq!(calc.display_text(), "1.234567e+6");
    }

    #[test]
    fn calc_statistics_box_sta_ave_sum_s_dat() {
        let mut calc = Nt51Calculator::new();
        calc.set_view_mode(CalcViewMode::Scientific);
        assert!(!calc.is_control_enabled(calc_ids::IDC_DATA));

        calc.press_sta();
        assert!(calc.is_control_enabled(calc_ids::IDC_DATA));
        for n in [2u8, 4, 4, 4, 5, 5, 7, 9] {
            calc.clear_entry();
            calc.press_digit(n);
            calc.press_dat();
        }
        assert_eq!(calc.stats.count(), 8);

        calc.press_sum();
        assert!((calc.current - 40.0).abs() < 1e-10);

        calc.press_ave();
        assert!((calc.current - 5.0).abs() < 1e-10);

        // Population std dev (Inv + s) of [2,4,4,4,5,5,7,9] is 2.0
        calc.inv = true;
        calc.press_std_dev();
        assert!((calc.current - 2.0).abs() < 1e-10);

        // Sample std dev (s) is sqrt(32 / 7)
        calc.press_std_dev();
        assert!((calc.current - core_math::sqrt(32.0 / 7.0)).abs() < 1e-10);

        calc.stats.clear_all();
        assert_eq!(calc.stats.count(), 0);
        calc.close_stats_box();
        assert!(!calc.is_control_enabled(calc_ids::IDC_AVE));
    }

    // ---- 2. Character Map tests ----

    #[test]
    fn charmap_20x10_grid_fonts_magnifier_copy_and_status() {
        let mut cm = Nt51CharMap::new();
        assert_eq!(CharMapFont::ALL.len(), 5);
        assert_eq!(cm.font, CharMapFont::Tahoma);

        let grid = cm.visible_grid();
        assert_eq!(grid.len(), 10);
        assert_eq!(grid[0].len(), 20);
        assert_eq!(grid[0][0], Some(0x0020));

        // Click 'A' (0x0041 -> index 33 -> row 1, col 13)
        let clicked = cm.click_cell(13, 1);
        assert_eq!(clicked, Some(0x0041));
        assert_eq!(cm.status_bar_text(), "U+0041: Latin Capital Letter A");

        let mag = cm.magnifier_popup().expect("magnifier popup visible");
        assert_eq!(mag.codepoint, 0x0041);
        assert_eq!(mag.popup_rect.w, CHARMAP_CELL_W * 2);
        assert_eq!(mag.popup_rect.h, CHARMAP_CELL_H * 2);
        assert!(mag.popup_rect.x >= cm.grid_rect().x);
        assert!(mag.popup_rect.right() <= cm.grid_rect().right());

        // Select & Copy
        assert_eq!(cm.select_current(), Some('A'));
        cm.move_selection(1, 0); // 'B'
        assert_eq!(cm.select_current(), Some('B'));
        assert_eq!(cm.copy_buffer, "AB");
        assert_eq!(cm.copy_to_clipboard(), "AB");

        // Switch to Wingdings and Currency Symbols in Segoe UI
        cm.set_font(CharMapFont::Wingdings);
        cm.click_cell(0, 0);
        assert!(cm.status_bar_text().contains("Pencil"));

        cm.set_font(CharMapFont::SegoeUi);
        cm.set_subset(7); // Currency Symbols (0x20A0..0x20CF)
        let euro_idx = (0x20AC - 0x20A0) as usize;
        cm.click_cell(euro_idx % 20, euro_idx / 20);
        assert_eq!(cm.status_bar_text(), "U+20AC: Euro Sign");
    }

    // ---- 3. Sound Recorder tests ----

    #[test]
    fn sound_recorder_transport_oscilloscope_and_all_effects() {
        let mut sr = Nt51SoundRecorder::new(1000);
        assert!(!sr.is_button_enabled(SoundRecButton::Play));
        assert!(sr.is_button_enabled(SoundRecButton::Record));

        // Record 500 samples (0.50 sec) of a clean wave
        sr.record();
        assert!(sr.is_button_enabled(SoundRecButton::Stop));
        let mut wave = Vec::with_capacity(500);
        for i in 0..500 {
            let v = if i % 20 < 10 { 8000i16 } else { -8000i16 };
            wave.push(v);
        }
        sr.feed_recording_samples(&wave);
        sr.stop();

        assert_eq!(sr.length_text(), "0.50 sec.");
        assert_eq!(sr.position_text(), "0.50 sec.");
        sr.seek_start();
        assert_eq!(sr.position_text(), "0.00 sec.");
        assert!(sr.is_button_enabled(SoundRecButton::Play));
        assert!(sr.is_button_enabled(SoundRecButton::SeekEnd));

        // Oscilloscope columns: |8000| / 2048 == 3
        let cols = sr.oscilloscope_columns(32);
        assert_eq!(cols.len(), 32);
        assert_eq!(cols[0], 3);

        // Increase Volume (+25%): 8000 -> 10000
        sr.apply_effect(SoundRecEffect::IncreaseVolume);
        assert_eq!(sr.samples[0], 10_000);

        // Decrease Volume (-20%): 10000 -> 8000
        sr.apply_effect(SoundRecEffect::DecreaseVolume);
        assert_eq!(sr.samples[0], 8000);

        // Add Echo (150 ms at 1000 Hz = 150 samples, 25% mix)
        let before_200 = sr.samples[200] as i32;
        let src_50 = sr.samples[50] as i32;
        sr.apply_effect(SoundRecEffect::AddEcho);
        assert_eq!(sr.samples[200] as i32, before_200 + (src_50 * 25) / 100);

        // Increase Speed (halves sample count)
        sr.apply_effect(SoundRecEffect::IncreaseSpeed);
        assert_eq!(sr.length_samples(), 250);

        // Decrease Speed (doubles sample count)
        sr.apply_effect(SoundRecEffect::DecreaseSpeed);
        assert_eq!(sr.length_samples(), 500);

        // Reverse
        let first = sr.samples[0];
        let last = *sr.samples.last().unwrap();
        sr.apply_effect(SoundRecEffect::Reverse);
        assert_eq!(sr.samples[0], last);
        assert_eq!(*sr.samples.last().unwrap(), first);
    }

    // ---- 4. Volume Control tests ----

    #[test]
    fn volume_control_multichannel_balance_mute_and_properties() {
        let mut vc = Nt51VolumeControl::new();
        let visible_ids: Vec<MixerChannelId> =
            vc.visible_channels().into_iter().map(|c| c.id).collect();
        assert_eq!(visible_ids, MixerChannelId::DEFAULT_PLAYBACK_VISIBLE);

        let (win_rect, strips) = vc.layout();
        assert_eq!(strips.len(), 5);
        assert_eq!(
            win_rect.w,
            SNDVOL_MASTER_STRIP_W + 4 * SNDVOL_SOURCE_STRIP_W
        );
        assert_eq!(
            vc.channel(MixerChannelId::VolumeControl)
                .unwrap()
                .switch_caption(vc.mode),
            "Mute all"
        );
        assert_eq!(
            vc.channel(MixerChannelId::Wave)
                .unwrap()
                .switch_caption(vc.mode),
            "Mute"
        );

        // Full volume + full left balance on Wave -> right channel attenuated to 0.0
        vc.set_volume(MixerChannelId::VolumeControl, SNDVOL_MAX_VOLUME);
        vc.set_volume(MixerChannelId::Wave, SNDVOL_MAX_VOLUME);
        vc.set_balance(MixerChannelId::Wave, -100);
        let (l, r) = vc.effective_stereo_gain(MixerChannelId::Wave);
        assert!((l - 1.0).abs() < 1e-9);
        assert!(r.abs() < 1e-9);

        // Mute all silences every playback channel
        vc.set_mute(MixerChannelId::VolumeControl, true);
        assert_eq!(vc.effective_stereo_gain(MixerChannelId::Wave), (0.0, 0.0));
        vc.set_mute(MixerChannelId::VolumeControl, false);

        // Per-channel Mute silences only Wave
        vc.set_mute(MixerChannelId::Wave, true);
        assert_eq!(vc.effective_stereo_gain(MixerChannelId::Wave), (0.0, 0.0));
        assert!(vc.effective_stereo_gain(MixerChannelId::SwSynth).0 > 0.5);

        // Options -> Properties: enable Microphone and verify window widens
        vc.open_properties();
        assert!(vc.properties_dialog.open);
        vc.set_property_channel_visible(MixerChannelId::Microphone, true);
        vc.apply_properties();
        assert!(!vc.properties_dialog.open);
        assert_eq!(vc.visible_channels().len(), 6);
        let (new_win, _) = vc.layout();
        assert_eq!(new_win.w, win_rect.w + SNDVOL_SOURCE_STRIP_W);
    }
}
