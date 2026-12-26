//! Windows CE Touch 5-point least-squares affine calibration matrix,
//! config-unit conversion (`touchutil.h`), and gesture classifier (`touchgesture.h`).

pub const GESTURE_NONE: u32 = 0;
pub const GESTURE_TAP: u32 = 1;
pub const GESTURE_SWIPE_LEFT: u32 = 2;
pub const GESTURE_SWIPE_RIGHT: u32 = 3;
pub const GESTURE_SWIPE_UP: u32 = 4;
pub const GESTURE_SWIPE_DOWN: u32 = 5;

/// Affine coefficients:
/// `x_scr = (an * x_raw + bn * y_raw + cn) / divider`
/// `y_scr = (dn * x_raw + en * y_raw + fn_) / divider`
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TouchCalibration {
    pub an: i64,
    pub bn: i64,
    pub cn: i64,
    pub dn: i64,
    pub en: i64,
    pub fn_: i64,
    pub divider: i64,
    pub valid: bool,
}

impl TouchCalibration {
    pub const fn identity() -> Self {
        Self {
            an: 1,
            bn: 0,
            cn: 0,
            dn: 0,
            en: 1,
            fn_: 0,
            divider: 1,
            valid: true,
        }
    }

    /// Solve the 5-point least-squares affine calibration matrix using exact integer math.
    pub fn solve_5point(screen: &[(i32, i32); 5], raw: &[(i32, i32); 5]) -> Option<Self> {
        // Accumulate normal equations for [x_raw, y_raw, 1].
        let mut sx = 0i64;
        let mut sy = 0i64;
        let mut sxx = 0i64;
        let mut syy = 0i64;
        let mut sxy = 0i64;
        let mut sxd = 0i64;
        let mut syd = 0i64;
        let mut sdx = 0i64;
        let mut sxdy = 0i64;
        let mut sydy = 0i64;
        let mut sdy = 0i64;

        let n = 5i64;
        let mut i = 0;
        while i < 5 {
            let rx = raw[i].0 as i64;
            let ry = raw[i].1 as i64;
            let dx = screen[i].0 as i64;
            let dy = screen[i].1 as i64;

            sx += rx;
            sy += ry;
            sxx += rx * rx;
            syy += ry * ry;
            sxy += rx * ry;

            sxd += rx * dx;
            syd += ry * dx;
            sdx += dx;

            sxdy += rx * dy;
            sydy += ry * dy;
            sdy += dy;
            i += 1;
        }

        // Determinant of 3x3 normal matrix:
        // [ sxx, sxy, sx ]
        // [ sxy, syy, sy ]
        // [ sx,  sy,  n  ]
        let det = sxx * (syy * n - sy * sy) - sxy * (sxy * n - sy * sx) + sx * (sxy * sy - syy * sx);
        if det == 0 {
            return None;
        }

        // Cramer's rule for X coefficients (an, bn, cn)
        let an = sxd * (syy * n - sy * sy) - sxy * (syd * n - sy * sdx) + sx * (syd * sy - syy * sdx);
        let bn = sxx * (syd * n - sy * sdx) - sxd * (sxy * n - sy * sx) + sx * (sxy * sdx - syd * sx);
        let cn = sxx * (syy * sdx - syd * sy) - sxy * (sxy * sdx - syd * sx) + sxd * (sxy * sy - syy * sx);

        // Cramer's rule for Y coefficients (dn, en, fn_)
        let dn = sxdy * (syy * n - sy * sy) - sxy * (sydy * n - sy * sdy) + sx * (sydy * sy - syy * sdy);
        let en = sxx * (sydy * n - sy * sdy) - sxdy * (sxy * n - sy * sx) + sx * (sxy * sdy - sydy * sx);
        let fn_ = sxx * (syy * sdy - sydy * sy) - sxy * (sxy * sdy - sydy * sx) + sxdy * (sxy * sy - syy * sx);

        Some(Self {
            an,
            bn,
            cn,
            dn,
            en,
            fn_,
            divider: det,
            valid: true,
        })
    }

    pub fn calibrate_point(&self, raw_x: i32, raw_y: i32) -> (i32, i32) {
        if !self.valid || self.divider == 0 {
            return (raw_x, raw_y);
        }
        let rx = raw_x as i64;
        let ry = raw_y as i64;
        let d = self.divider;
        // Rounded integer division
        let x_num = self.an * rx + self.bn * ry + self.cn;
        let y_num = self.dn * rx + self.en * ry + self.fn_;
        let sx = (x_num + if (x_num >= 0) == (d >= 0) { d / 2 } else { -d / 2 }) / d;
        let sy = (y_num + if (y_num >= 0) == (d >= 0) { d / 2 } else { -d / 2 }) / d;
        (sx as i32, sy as i32)
    }
}

/// Convert WinCE config units (1/1000 inch) to pixels at `dpi` (default 96).
pub fn config_units_to_pixels(config_units: u32, dpi: u32) -> u32 {
    let d = if dpi == 0 { 96 } else { dpi };
    (config_units.saturating_mul(d) + 500) / 1000
}

/// Convert pixels to WinCE config units (1/1000 inch) at `dpi` (default 96).
pub fn pixels_to_config_units(pixels: u32, dpi: u32) -> u32 {
    let d = if dpi == 0 { 96 } else { dpi };
    (pixels.saturating_mul(1000) + d / 2) / d
}

/// Classify a touch stroke into tap or directional swipe.
pub fn classify_gesture(x0: i32, y0: i32, x1: i32, y1: i32, swipe_threshold: i32) -> u32 {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let adx = dx.abs();
    let ady = dy.abs();
    let thresh = if swipe_threshold <= 0 { 24 } else { swipe_threshold };
    if adx < thresh && ady < thresh {
        return GESTURE_TAP;
    }
    if adx >= ady {
        if dx > 0 { GESTURE_SWIPE_RIGHT } else { GESTURE_SWIPE_LEFT }
    } else if dy > 0 {
        GESTURE_SWIPE_DOWN
    } else {
        GESTURE_SWIPE_UP
    }
}
